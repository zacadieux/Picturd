package app.picturd

import android.content.Context
import android.content.SharedPreferences

/** Everything the app remembers: the server, the sign-in token and the backup settings. */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.getSharedPreferences("picturd", Context.MODE_PRIVATE)

    var server: String
        get() = p.getString("server", "") ?: ""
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
    /** Drive id to back up onto. 0 means the person's own library. */
    var driveId: Long
        get() = p.getLong("drive_id", -1)
        set(v) = p.edit().putLong("drive_id", v).apply()
    var driveName: String
        get() = p.getString("drive_name", "") ?: ""
        set(v) = p.edit().putString("drive_name", v).apply()
    /** Phone folders (MediaStore buckets) to back up. */
    var folders: Set<String>
        get() = p.getStringSet("folders", null) ?: setOf("Camera")
        set(v) = p.edit().putStringSet("folders", v).apply()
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

    // Status shown on the backup screen.
    var lastRun: Long
        get() = p.getLong("last_run", 0)
        set(v) = p.edit().putLong("last_run", v).apply()
    var lastMessage: String
        get() = p.getString("last_message", "") ?: ""
        set(v) = p.edit().putString("last_message", v).apply()

    fun signOut() {
        p.edit().remove("token").putBoolean("backup_on", false).apply()
    }
}
