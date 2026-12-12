package app.picturd

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import android.view.View
import com.google.android.material.progressindicator.LinearProgressIndicator
import kotlinx.coroutines.launch
import java.io.IOException

/** One file shared to Picturd from another app. */
data class SharedFile(val uri: Uri, val name: String, val mime: String?, val size: Long, val modified: Long)

/**
 * Files shared to Picturd ("Share > Picturd" in the phone's gallery), uploaded one at a time
 * to the place the person picked. Lives as long as the app's process, so the upload screen
 * can close and reopen while it runs; a notification shows the progress meanwhile.
 */
object Uploads {
    const val CHANNEL = "uploads"
    private const val NOTIFY = 10

    enum class Status { WAITING, UPLOADING, PROCESSING, ADDED, DUPLICATE, SAVED, UNSUPPORTED, FAILED, CANCELLED }

    data class Item(val file: SharedFile, val status: Status = Status.WAITING, val sent: Long = 0, val error: String? = null)

    data class State(
        val items: List<Item> = emptyList(),
        val target: String = "",
        val running: Boolean = false,
        val cancelled: Boolean = false,
        /** Bytes per second over the last few seconds. */
        val rate: Double = 0.0,
    ) {
        val total get() = items.sumOf { it.file.size.coerceAtLeast(0) }
        val sent get() = items.sumOf { if (it.status.ordinal > Status.UPLOADING.ordinal) it.file.size.coerceAtLeast(0) else it.sent }
        val finished get() = items.count { it.status.ordinal > Status.PROCESSING.ordinal }
        fun count(s: Status) = items.count { it.status == s }
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    @Volatile private var stop = false

    /** Name, size and date of each shared item, as far as the app that shared it tells. */
    fun describe(context: Context, uris: List<Uri>): List<SharedFile> = uris.distinct().map { uri ->
        var name: String? = null; var size = -1L
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !c.isNull(it) }?.let { name = c.getString(it) }
                    c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
                }
            }
        } catch (e: Exception) { }
        val mime = context.contentResolver.getType(uri)
        val fallback = "shared-${System.currentTimeMillis()}" + when {
            mime?.startsWith("video/") == true -> ".mp4"
            mime == "image/png" -> ".png"
            else -> ".jpg"
        }
        SharedFile(uri, name ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { '.' in it } ?: fallback, mime, size, System.currentTimeMillis())
    }

    fun start(context: Context, files: List<SharedFile>, driveId: Long, albumId: Long, targetLabel: String) {
        if (_state.value.running) return
        val app = context.applicationContext
        stop = false
        _state.value = State(files.map { Item(it) }, targetLabel, running = true)
        job = scope.launch { run(app, driveId, albumId) }
    }

    fun cancel() {
        stop = true
        _state.update { it.copy(cancelled = true) }
    }

    /** Forget a finished upload, so the next share starts fresh. */
    fun clear() { if (!_state.value.running) _state.value = State() }

    private fun update(i: Int, f: (Item) -> Item) =
        _state.update { s -> s.copy(items = s.items.toMutableList().also { it[i] = f(it[i]) }) }

    private suspend fun run(context: Context, driveId: Long, albumId: Long) {
        val prefs = Prefs(context)
        val samples = ArrayDeque<Pair<Long, Long>>()
        var lastNotify = 0L
        fun tick(force: Boolean = false) {
            val now = System.currentTimeMillis()
            val s = _state.value
            samples.addLast(now to s.sent)
            while (samples.size > 2 && now - samples.first().first > 6000) samples.removeFirst()
            val (t0, b0) = samples.first()
            val rate = if (now - t0 > 800) (s.sent - b0) * 1000.0 / (now - t0) else s.rate
            _state.update { it.copy(rate = rate) }
            if (force || now - lastNotify > 1000) { lastNotify = now; notifyProgress(context) }
        }
        try {
            for (i in _state.value.items.indices) {
                if (stop) break
                val f = _state.value.items[i].file
                update(i) { it.copy(status = Status.UPLOADING) }
                tick(true)
                try {
                    val (status, error) = Api.upload(prefs, driveId, context.contentResolver, f.uri, f.name, f.mime, f.modified, albumId) { n ->
                        if (stop) throw IOException("Cancelled")
                        update(i) { it.copy(sent = n, status = if (f.size in 1..n) Status.PROCESSING else Status.UPLOADING) }
                        tick()
                    }
                    val st = when (status) {
                        "added", "restored" -> Status.ADDED
                        "duplicate" -> Status.DUPLICATE
                        "saved" -> Status.SAVED
                        "unsupported" -> Status.UNSUPPORTED
                        else -> Status.FAILED
                    }
                    update(i) { it.copy(status = st, error = error) }
                } catch (e: Exception) {
                    if (stop) { update(i) { it.copy(status = Status.CANCELLED) }; break }
                    val why = when {
                        e is ApiException && e.code == 413 -> "Too big for the server"
                        e is SecurityException -> "No permission to read it"
                        else -> e.message ?: "Upload failed"
                    }
                    update(i) { it.copy(status = Status.FAILED, error = why) }
                    // Signed out: the rest would fail the same way.
                    if (e is ApiException && e.code == 401) break
                }
                tick(true)
            }
        } finally {
            _state.update { s -> s.copy(running = false, rate = 0.0, items = s.items.map {
                if (it.status == Status.WAITING || it.status == Status.UPLOADING || it.status == Status.PROCESSING) it.copy(status = Status.CANCELLED) else it
            }) }
            notifyDone(context)
        }
    }

    // ---------- Notifications ----------

    fun channel(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        context.getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Uploads", NotificationManager.IMPORTANCE_LOW))
    }

    private fun openScreen(context: Context) = PendingIntent.getActivity(
        context, 1, Intent(context, UploadActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun post(context: Context, b: NotificationCompat.Builder) {
        try { NotificationManagerCompat.from(context).notify(NOTIFY, b.build()) } catch (e: SecurityException) { /* notifications not allowed */ }
    }

    private fun notifyProgress(context: Context) {
        val s = _state.value
        val pct = if (s.total > 0) (s.sent * 100 / s.total).toInt() else 0
        post(context, NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle("Uploading ${(s.finished + 1).coerceAtMost(s.items.size)} of ${s.items.size} to ${s.target}")
            .setContentText(listOf("${size(s.sent)} of ${size(s.total)}", rate(s.rate), eta(s)).filter { it.isNotEmpty() }.joinToString(" · "))
            .setProgress(100, pct, s.total <= 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openScreen(context)))
    }

    private fun notifyDone(context: Context) {
        val s = _state.value
        post(context, NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(if (s.cancelled) "Upload cancelled" else if (s.count(Status.FAILED) > 0) "Upload finished with errors" else "Upload complete")
            .setContentText(summary(s))
            .setAutoCancel(true)
            .setContentIntent(openScreen(context)))
    }

    fun summary(s: State): String {
        val parts = mutableListOf("${s.count(Status.ADDED)} added")
        s.count(Status.SAVED).takeIf { it > 0 }?.let { parts += "$it saved on drive" }
        s.count(Status.DUPLICATE).takeIf { it > 0 }?.let { parts += "$it already there" }
        s.count(Status.UNSUPPORTED).takeIf { it > 0 }?.let { parts += "$it not supported" }
        s.count(Status.FAILED).takeIf { it > 0 }?.let { parts += "$it failed" }
        s.count(Status.CANCELLED).takeIf { it > 0 }?.let { parts += "$it cancelled" }
        return parts.joinToString(" · ")
    }

    fun size(b: Long): String = when {
        b <= 0 -> "0 KB"
        b >= 1_000_000_000 -> String.format("%.2f GB", b / 1e9)
        b >= 1_000_000 -> String.format("%.1f MB", b / 1e6)
        else -> "${(b / 1000).coerceAtLeast(1)} KB"
    }

    fun rate(bps: Double) = if (bps > 0) "${size(bps.toLong())}/s" else ""

    fun eta(s: State): String {
        if (s.rate <= 0 || s.total <= 0) return ""
        val sec = (s.total - s.sent) / s.rate
        return when {
            sec <= 0 -> ""
            sec < 60 -> "about ${maxOf(1, (sec / 5).toInt() * 5)} s left"
            sec < 3600 -> "about ${(sec / 60).toInt()} min left"
            else -> String.format("about %.1f h left", sec / 3600)
        }
    }
}

/** Switch between "busy" and a real percentage. Hidden for the switch, which older Material versions insist on. */
fun LinearProgressIndicator.setBusy(busy: Boolean) {
    if (isIndeterminate == busy) return
    val v = visibility
    visibility = View.INVISIBLE
    isIndeterminate = busy
    visibility = v
}
