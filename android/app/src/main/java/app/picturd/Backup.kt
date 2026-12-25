package app.picturd

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.concurrent.TimeUnit

/** When backups run: every hour, soon after a new photo is taken, and on "Back up now". */
object Backup {
    const val CHANNEL = "backup"
    const val CHANNEL_DONE = "backup_done"
    private const val PERIODIC = "backup-periodic"
    private const val ON_NEW_MEDIA = "backup-new-media"
    private const val NOW = "backup-now"
    const val NEW_MEDIA_TAG = "new-media"

    fun channels(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Backup in progress", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CHANNEL_DONE, "Backup problems", NotificationManager.IMPORTANCE_DEFAULT))
    }

    private fun constraints(prefs: Prefs, wantCharging: Boolean = prefs.chargingOnly) = Constraints.Builder()
        .setRequiredNetworkType(if (prefs.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
        .setRequiresCharging(wantCharging)
        .build()

    /**
     * Set up (or cancel) the background runs to match the settings.
     * settingsChanged: re-create the new-photo watcher with the new conditions.
     */
    fun schedule(context: Context, settingsChanged: Boolean = false) {
        val prefs = Prefs(context)
        val wm = WorkManager.getInstance(context)
        if (!prefs.backupOn || !prefs.signedIn || !prefs.configured) {
            wm.cancelUniqueWork(PERIODIC); wm.cancelUniqueWork(ON_NEW_MEDIA)
            return
        }
        val periodic = PeriodicWorkRequestBuilder<BackupWorker>(1, TimeUnit.HOURS)
            .setConstraints(constraints(prefs))
            .build()
        wm.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, periodic)
        watchForNewMedia(context, if (settingsChanged) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP)
    }

    /** A one-shot run that fires when MediaStore changes (a new photo or video). It re-arms itself after each run. */
    fun watchForNewMedia(context: Context, policy: ExistingWorkPolicy) {
        val prefs = Prefs(context)
        if (!prefs.backupOn || !prefs.signedIn) return
        val c = Constraints.Builder()
            .setRequiredNetworkType(if (prefs.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
            .setRequiresCharging(prefs.chargingOnly)
            .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
            .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
            .setTriggerContentUpdateDelay(30, TimeUnit.SECONDS)
            .setTriggerContentMaxDelay(5, TimeUnit.MINUTES)
            .build()
        val req = OneTimeWorkRequestBuilder<BackupWorker>().setConstraints(c).addTag(NEW_MEDIA_TAG).build()
        WorkManager.getInstance(context).enqueueUniqueWork(ON_NEW_MEDIA, policy, req)
    }

    /** "Back up now": still waits for Wi-Fi if that's switched on, but not for charging. */
    fun runNow(context: Context) {
        val prefs = Prefs(context)
        val req = OneTimeWorkRequestBuilder<BackupWorker>()
            .setConstraints(constraints(prefs, wantCharging = false))
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.KEEP, req)
    }

    fun cancelAll(context: Context) {
        val wm = WorkManager.getInstance(context)
        listOf(PERIODIC, ON_NEW_MEDIA, NOW).forEach { wm.cancelUniqueWork(it) }
    }

    fun target(driveId: Long) = if (driveId > 0) "drive:$driveId" else "library"

    /** The items still to back up, each with the drive its folder goes to. */
    fun pending(context: Context, prefs: Prefs): List<Pair<MediaItem, Long>> {
        val targets = prefs.folderTargets
        if (targets.isEmpty()) return emptyList()
        val db = BackupDb(context)
        val done = targets.values.toSet().associateWith { db.doneKeys(target(it)) }
        return MediaScan.items(context, targets.keys, prefs.videos, prefs.since)
            .map { it to targets.getValue(it.bucket) }
            .filter { (item, drive) -> done.getValue(drive)[item.id] != "${item.size}:${item.modified}" }
    }

    /** Only one backup at a time, whichever trigger started it. */
    val lock = Mutex()

    /** What the running backup is doing, for the backup screen. null when none is running. */
    data class Live(val done: Int, val total: Int, val name: String, val sent: Long, val size: Long)
    @Volatile var live: Live? = null
}

class BackupWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    private val prefs = Prefs(context)
    private val nm = NotificationManagerCompat.from(context)

    override suspend fun getForegroundInfo(): ForegroundInfo = foreground(progress("Checking for new photos", 0, 0))

    private fun foreground(n: android.app.Notification) =
        if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(NOTIFY_PROGRESS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(NOTIFY_PROGRESS, n)

    private fun openBackupScreen(): PendingIntent = PendingIntent.getActivity(
        applicationContext, 0,
        Intent(applicationContext, MainActivity::class.java).putExtra(MainActivity.EXTRA_OPEN_BACKUP, true),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun progress(text: String, done: Int, total: Int) = NotificationCompat.Builder(applicationContext, Backup.CHANNEL)
        .setSmallIcon(R.drawable.ic_notify)
        .setContentTitle(if (total > 0) "Backing up $done of $total" else "Picturd backup")
        .setContentText(text)
        .setProgress(total, done, total == 0)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(openBackupScreen())
        .build()

    private fun problem(text: String) {
        try {
            nm.notify(NOTIFY_PROBLEM, NotificationCompat.Builder(applicationContext, Backup.CHANNEL_DONE)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("Picturd backup stopped")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setContentIntent(openBackupScreen())
                .build())
        } catch (e: SecurityException) { /* notifications not allowed */ }
    }

    override suspend fun doWork(): Result {
        // The new-photo watcher fires once; queue the next one to wait for the next photo.
        if (Backup.NEW_MEDIA_TAG in tags) Backup.watchForNewMedia(applicationContext, ExistingWorkPolicy.APPEND_OR_REPLACE)
        if (!prefs.backupOn || !prefs.signedIn || !prefs.configured) return Result.success()
        if (!MediaScan.hasPermission(applicationContext)) {
            finish("Picturd can't see your photos. Open Phone backup to allow it.")
            return Result.success()
        }
        if (!Backup.lock.tryLock()) return Result.success() // another run is already going
        try {
            return withContext(Dispatchers.IO) { run() }
        } finally {
            Backup.lock.unlock()
        }
    }

    private fun finish(msg: String) {
        prefs.lastRun = System.currentTimeMillis()
        prefs.lastMessage = msg
    }

    private suspend fun run(): Result {
        val db = BackupDb(applicationContext)
        // Files the server refused (HEIC before Picturd 0.16, say) stay skipped until the server is
        // updated: then try them once more, since the new version may take them.
        Api.serverVersion(prefs)?.let { v ->
            if (v != prefs.refusedRetriedFor) { db.forgetRefused(); prefs.refusedRetriedFor = v }
        }
        val todo = Backup.pending(applicationContext, prefs)
        if (todo.isEmpty()) {
            finish("Up to date")
            return Result.success()
        }
        // Show progress and keep running while the app is closed. Android 12+ can refuse this
        // from the background; the backup still runs, just with less time.
        try { setForeground(foreground(progress("Starting", 0, todo.size))) } catch (e: Exception) { }

        try { return upload(db, todo) } finally { Backup.live = null }
    }

    private suspend fun upload(db: BackupDb, todo: List<Pair<MediaItem, Long>>): Result {
        var added = 0; var skipped = 0; var failed = 0
        val blocked = mutableSetOf<Long>()
        for ((i, pair) in todo.withIndex()) {
            val (item, driveId) = pair
            if (driveId in blocked) { failed++; continue }
            val target = Backup.target(driveId)
            if (isStopped) break
            val label = item.name
            try { setForeground(foreground(progress(label, i, todo.size))) } catch (e: Exception) { }
            Backup.live = Backup.Live(i, todo.size, label, 0, item.size)
            try {
                val (status, error) = Api.upload(prefs, driveId, applicationContext.contentResolver, item.uri, item.name, item.mime, item.takenMs) { n ->
                    Backup.live = Backup.Live(i, todo.size, label, n, item.size)
                }
                when (status) {
                    "added", "duplicate", "saved" -> { db.markDone(target, item, status); added++ }
                    // The private library can't take some types (like HEIC); a drive keeps them.
                    "unsupported" -> { db.markDone(target, item, status); skipped++ }
                    else -> { failed++; prefs.lastMessage = "$label: ${error ?: status}" }
                }
            } catch (e: ApiException) {
                when (e.code) {
                    401 -> {
                        prefs.signOut(); Backup.cancelAll(applicationContext)
                        finish("Signed out. Open Picturd and sign in again to keep backing up.")
                        problem("You were signed out of Picturd. Open the app and sign in again to keep backing up.")
                        return Result.success()
                    }
                    // That drive won't take uploads (switched off, or read-only): skip its folders, keep the others going.
                    403 -> {
                        blocked += driveId; failed++
                        prefs.lastMessage = e.message ?: "The server refused the upload"
                        problem(prefs.lastMessage)
                    }
                    413 -> { failed++; prefs.lastMessage = "$label is too big for the server" }
                    else -> { failed++; prefs.lastMessage = "$label: ${e.message}" }
                }
            } catch (e: IOException) {
                // Lost the connection or the server is down: try again later from where it stopped.
                finish("Paused: ${e.message ?: "can't reach the server"}. Backed up $added so far.")
                return Result.retry()
            } catch (e: SecurityException) {
                failed++; prefs.lastMessage = "$label: no permission to read it"
            }
        }
        val parts = mutableListOf("Backed up $added")
        if (skipped > 0) parts += "$skipped skipped (type not supported in your library)"
        if (failed > 0) parts += "$failed failed (${prefs.lastMessage})"
        if (isStopped) parts += "paused, will continue"
        finish(parts.joinToString(", "))
        return Result.success()
    }

    companion object {
        const val NOTIFY_PROGRESS = 1
        const val NOTIFY_PROBLEM = 2
    }
}
