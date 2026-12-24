package app.picturd

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.google.android.material.progressindicator.LinearProgressIndicator
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/**
 * Built-in updater, like the one in Zac's other apps: CI publishes latest.json next to picturd.apk on
 * the android-latest release ({ build, version, notes, sha256, size, signer }). The app checks it when
 * it opens (at most twice a day) and from "Check for updates", shows what's new, downloads the APK,
 * checks its SHA-256 and hands it to Android's package installer, which asks the person to confirm.
 */
object AppUpdater {
    private const val BASE = "https://github.com/zacadieux/Picturd/releases/download/android-latest"
    const val MANIFEST_URL = "$BASE/latest.json"
    const val APK_URL = "$BASE/picturd.apk"
    private const val CHECK_EVERY_MS = 12 * 3600_000L
    const val ACTION_INSTALLED = "app.picturd.UPDATE_STATUS"

    data class Release(
        val build: Int, val version: String, val notes: String,
        val apk: String, val sha256: String, val size: Long,
        /** SHA-256 of the signing certificate, or null if the manifest doesn't say. */
        val signer: String?,
        /** Signed with Picturd's permanent key (false: a throwaway CI debug key; null: not said). */
        val releaseKey: Boolean? = null,
    )

    /** Messages from the installer for the screen that's open (null when there's nothing to show). */
    val events = MutableStateFlow<String?>(null)

    val currentBuild get() = BuildConfig.VERSION_CODE

    @Throws(IOException::class)
    fun fetch(): Release {
        val req = Request.Builder().url(MANIFEST_URL).header("Cache-Control", "no-cache").build()
        val body = Api.http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IOException("The update server answered ${r.code}")
            r.body?.string() ?: ""
        }
        val j = try { JSONObject(body) } catch (e: Exception) { throw IOException("The update information is not valid") }
        val apk = j.optString("apk", "picturd.apk")
        return Release(
            build = j.optInt("build", 0),
            version = j.optString("version", ""),
            notes = j.optString("notes", ""),
            apk = if (apk.startsWith("https://")) apk else "$BASE/$apk",
            sha256 = j.optString("sha256", "").lowercase(),
            size = j.optLong("size", 0),
            signer = j.optString("signer", "").lowercase().replace(":", "").takeIf { it.length == 64 },
            releaseKey = if (j.has("release_key")) j.optBoolean("release_key") else null,
        )
    }

    /** SHA-256 of this app's own signing certificate, lowercase hex. */
    @Suppress("DEPRECATION")
    fun ownSigner(ctx: Context): String? = try {
        val pm = ctx.packageManager
        val cert = if (Build.VERSION.SDK_INT >= 28) {
            val info: PackageInfo = pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            info.signingInfo?.apkContentsSigners?.firstOrNull()
        } else {
            pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNATURES).signatures?.firstOrNull()
        }
        cert?.let { hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray())) }
    } catch (e: Exception) { null }

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    /** Android only installs an update signed with the same key as the installed app. */
    fun sameSigner(ctx: Context, r: Release): Boolean {
        val mine = ownSigner(ctx) ?: return true
        return r.signer == null || r.signer == mine
    }

    /** Downloads the APK into the app's cache and checks its SHA-256. */
    @Throws(IOException::class)
    fun download(ctx: Context, r: Release, progress: (Long, Long) -> Unit): File {
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, "picturd-${r.build}.apk")
        val md = MessageDigest.getInstance("SHA-256")
        Api.http.newCall(Request.Builder().url(r.apk).build()).execute().use { res ->
            if (!res.isSuccessful) throw IOException("The download answered ${res.code}")
            val body = res.body ?: throw IOException("The download was empty")
            val total = body.contentLength().takeIf { it > 0 } ?: r.size
            var done = 0L
            var last = 0L
            body.byteStream().use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n); md.update(buf, 0, n); done += n
                        val now = System.currentTimeMillis()
                        if (now - last > 150) { last = now; progress(done, total) }
                    }
                }
            }
            progress(done, total)
        }
        if (r.sha256.isNotEmpty() && hex(md.digest()) != r.sha256) {
            file.delete()
            throw IOException("The download was damaged. Try again.")
        }
        return file
    }

    /** Hands the APK to the package installer. Android shows its own "Update this app?" prompt. */
    fun install(ctx: Context, apk: File) {
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { s ->
            apk.inputStream().use { input -> s.openWrite("picturd.apk", 0, apk.length()).use { out -> input.copyTo(out); s.fsync(out) } }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val intent = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_INSTALLED)
            s.commit(PendingIntent.getBroadcast(ctx, id, intent, flags).intentSender)
        }
    }

    /** Called when the gallery opens: checks now and then, and offers a new version once. */
    fun checkQuietly(activity: Activity, owner: LifecycleOwner) {
        val prefs = Prefs(activity)
        if (System.currentTimeMillis() - prefs.lastUpdateCheck < CHECK_EVERY_MS) return
        owner.lifecycleScope.launch {
            val r = withContext(Dispatchers.IO) { try { fetch() } catch (e: IOException) { null } } ?: return@launch
            prefs.lastUpdateCheck = System.currentTimeMillis()
            if (r.build > currentBuild && r.build != prefs.skippedBuild && !activity.isFinishing) offer(activity, owner, r, manual = false)
        }
    }

    /** "Check for updates": always says what it found. */
    fun checkNow(activity: Activity, owner: LifecycleOwner) {
        Toast.makeText(activity, "Checking for updates…", Toast.LENGTH_SHORT).show()
        owner.lifecycleScope.launch {
            val r = try { withContext(Dispatchers.IO) { fetch() } } catch (e: IOException) {
                Toast.makeText(activity, "Couldn't check for updates: ${e.message}", Toast.LENGTH_LONG).show(); return@launch
            }
            Prefs(activity).lastUpdateCheck = System.currentTimeMillis()
            if (activity.isFinishing) return@launch
            if (r.build > currentBuild) offer(activity, owner, r, manual = true)
            else AlertDialog.Builder(activity).setTitle("Picturd is up to date")
                .setMessage("You have the newest version (${BuildConfig.VERSION_NAME}).")
                .setPositiveButton("OK", null).show()
        }
    }

    private fun offer(activity: Activity, owner: LifecycleOwner, r: Release, manual: Boolean) {
        val notes = r.notes.ifBlank { "Bug fixes and improvements." }
        if (!sameSigner(activity, r)) {
            // A build signed with another key (the CI's throwaway debug key): Android refuses to install it over this app.
            val why = if (r.releaseKey == true)
                "This version uses Picturd's permanent signing key, and the app on your phone doesn't yet, so Android can't install it as an update. " +
                    "Reinstall once: uninstall Picturd, then install the new version from the download link. After that, updates install from inside the app."
            else
                "This version is signed differently from the one on your phone, so it can't be installed as an update. " +
                    "Uninstall Picturd, then install the new version from the download link."
            AlertDialog.Builder(activity).setTitle("Picturd ${r.version} is available")
                .setMessage("$notes\n\n$why Your photos are safe on the server; you'll sign in again.")
                .setPositiveButton("Download") { _, _ -> openLink(activity, APK_URL) }
                .setNegativeButton("Later") { _, _ -> if (!manual) Prefs(activity).skippedBuild = r.build }
                .show()
            return
        }
        AlertDialog.Builder(activity).setTitle("Picturd ${r.version} is available")
            .setMessage(notes)
            .setPositiveButton("Update") { _, _ -> start(activity, owner, r) }
            .setNegativeButton(if (manual) "Later" else "Skip this version") { _, _ -> if (!manual) Prefs(activity).skippedBuild = r.build }
            .show()
    }

    private fun start(activity: Activity, owner: LifecycleOwner, r: Release) {
        // Android asks once whether Picturd may install apps (updates to itself).
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(activity).setTitle("Allow updates")
                .setMessage("To install updates, allow Picturd to install apps on the next screen, then come back and tap Update again.")
                .setPositiveButton("Open settings") { _, _ ->
                    activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
                }
                .setNegativeButton("Cancel", null).show()
            return
        }
        val bar = LinearProgressIndicator(activity).apply { isIndeterminate = true; max = 1000 }
        val pad = (20 * activity.resources.displayMetrics.density).toInt()
        val box = android.widget.FrameLayout(activity).apply { setPadding(pad, pad / 2, pad, 0); addView(bar) }
        val dlg = AlertDialog.Builder(activity).setTitle("Downloading Picturd ${r.version}").setView(box).setCancelable(false).show()
        owner.lifecycleScope.launch {
            try {
                val file = withContext(Dispatchers.IO) {
                    download(activity, r) { done, total ->
                        activity.runOnUiThread {
                            if (total > 0) { bar.isIndeterminate = false; bar.setProgressCompat((done * 1000 / total).toInt(), true) }
                        }
                    }
                }
                dlg.setTitle("Installing…")
                withContext(Dispatchers.IO) { install(activity, file) }
                dlg.dismiss()
            } catch (e: Exception) {
                dlg.dismiss()
                AlertDialog.Builder(activity).setTitle("Update didn't work").setMessage(e.message ?: "Unknown error")
                    .setPositiveButton("Download instead") { _, _ -> openLink(activity, APK_URL) }
                    .setNegativeButton("Close", null).show()
            }
        }
    }

    fun openLink(ctx: Context, url: String) {
        try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
    }
}

/** Results from the package installer: ask the person to confirm, or report why it failed. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    else intent.getParcelableExtra(Intent.EXTRA_INTENT)
                confirm?.let { ctx.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // Android closes the app to replace it; it opens on the new version
            PackageInstaller.STATUS_FAILURE_ABORTED -> AppUpdater.events.value = "The update was cancelled."
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                AppUpdater.events.value = "Android couldn't install this update over the app on your phone (it's signed differently). " +
                    "Uninstall Picturd, then install it again from the download link."
            else -> AppUpdater.events.value = "The update didn't install: " +
                (intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "error $status")
        }
    }
}
