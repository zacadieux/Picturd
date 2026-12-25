package app.picturd

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

/** Everything the app remembers: the server, the sign-in token and the backup settings. */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.getSharedPreferences("picturd", Context.MODE_PRIVATE)

    /** The Picturd server. Starts as Zac's server; the sign-in screen can change it. */
    var server: String
        get() = p.getString("server", null) ?: DEFAULT_SERVER
        set(v) = p.edit().putString("server", v).apply()
    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v).apply()
    var username: String
        get() = p.getString("username", "") ?: ""
        set(v) = p.edit().putString("username", v).apply()
    val signedIn get() = server.isNotEmpty() && token.isNotEmpty()

    var backupOn: Boolean
        get() = p.getBoolean("backup_on", false)
        set(v) = p.edit().putBoolean("backup_on", v).apply()
    /**
     * Where each phone folder (MediaStore bucket) backs up: folder name -> drive id, or 0 for the
     * person's own library. Folders not listed aren't backed up.
     */
    var folderTargets: Map<String, Long>
        get() {
            val raw = p.getString("folder_targets", null)
            if (raw == null) {
                // Before per-folder drives: one drive for every chosen folder.
                val old = p.getLong("drive_id", -1)
                if (old < 0) return emptyMap()
                return (p.getStringSet("folders", null) ?: setOf("Camera")).associateWith { old }
            }
            val j = JSONObject(raw)
            return j.keys().asSequence().associateWith { j.getLong(it) }
        }
        set(v) = p.edit().putString("folder_targets", JSONObject(v as Map<*, *>).toString()).apply()
    /** Drive names seen last time, so a drive that's offline still shows by name. */
    var driveNames: Map<Long, String>
        get() {
            val j = JSONObject(p.getString("drive_names", "{}") ?: "{}")
            return j.keys().asSequence().associate { it.toLong() to j.getString(it) }
        }
        set(v) = p.edit().putString("drive_names", JSONObject(v.mapKeys { it.key.toString() } as Map<*, *>).toString()).apply()
    val configured get() = folderTargets.isNotEmpty()
    var videos: Boolean
        get() = p.getBoolean("videos", true)
        set(v) = p.edit().putBoolean("videos", v).apply()
    var wifiOnly: Boolean
        get() = p.getBoolean("wifi_only", true)
        set(v) = p.edit().putBoolean("wifi_only", v).apply()
    var chargingOnly: Boolean
        get() = p.getBoolean("charging_only", false)
        set(v) = p.edit().putBoolean("charging_only", v).apply()
    /** Only items added to the phone after this time (seconds). 0 means everything already on the phone too. */
    var since: Long
        get() = p.getLong("since", 0)
        set(v) = p.edit().putLong("since", v).apply()

    /** Where "Share > Picturd" sent files last time: 0 = library, else a drive id. */
    var lastUploadTarget: Long
        get() = p.getLong("last_upload_target", 0)
        set(v) = p.edit().putLong("last_upload_target", v).apply()

    // Status shown on the backup screen.
    var lastRun: Long
        get() = p.getLong("last_run", 0)
        set(v) = p.edit().putLong("last_run", v).apply()
    var lastMessage: String
        get() = p.getString("last_message", "") ?: ""
        set(v) = p.edit().putString("last_message", v).apply()

    // Built-in updater: when it last looked, and a version the person chose to skip.
    var lastUpdateCheck: Long
        get() = p.getLong("last_update_check", 0)
        set(v) = p.edit().putLong("last_update_check", v).apply()
    var skippedBuild: Int
        get() = p.getInt("skipped_build", 0)
        set(v) = p.edit().putInt("skipped_build", v).apply()

    /** The server version for which files it refused were last tried again (see BackupWorker). */
    var refusedRetriedFor: String
        get() = p.getString("refused_retried_for", "") ?: ""
        set(v) = p.edit().putString("refused_retried_for", v).apply()

    fun signOut() {
        p.edit().remove("token").putBoolean("backup_on", false).apply()
    }

    companion object {
        const val DEFAULT_SERVER = "https://photos.cadicloud.com"
    }
}
