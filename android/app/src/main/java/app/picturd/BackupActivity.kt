package app.picturd

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.format.DateUtils
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.CompoundButton
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.google.android.material.appbar.MaterialToolbar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class BackupActivity : AppCompatActivity() {
    private lateinit var prefs: Prefs
    private lateinit var status: TextView
    private lateinit var permissionBtn: Button
    private lateinit var enabled: CompoundButton
    private var pending: Int? = null
    private var drivesError: String? = null

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (!MediaScan.hasPermission(this)) {
            // Asked before and refused: Android won't show the prompt again, so offer the app's settings.
            AlertDialog.Builder(this)
                .setMessage("Picturd needs access to your photos and videos to back them up.")
                .setPositiveButton("Open settings") { _, _ ->
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                }
                .setNegativeButton("Not now", null)
                .show()
        }
        refreshAll()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_backup)
        prefs = Prefs(this)
        if (!prefs.signedIn) { finish(); return }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.root)) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.updatePadding(left = bars.left, top = bars.top, right = bars.right, bottom = bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }

        status = findViewById(R.id.status)
        permissionBtn = findViewById(R.id.permission)
        permissionBtn.setOnClickListener { askPermissions.launch(MediaScan.permissionsToAsk()) }

        enabled = findViewById(R.id.enabled)
        enabled.isChecked = prefs.backupOn
        enabled.setOnCheckedChangeListener { b, on ->
            if (on && prefs.driveId < 0) {
                b.isChecked = false
                status.text = "Choose where to save your photos first."
                return@setOnCheckedChangeListener
            }
            prefs.backupOn = on
            if (on && !MediaScan.hasPermission(this)) askPermissions.launch(MediaScan.permissionsToAsk())
            if (on) Backup.runNow(this) else Backup.cancelAll(this)
            settingsChanged()
        }
        findViewById<Button>(R.id.now).setOnClickListener {
            when {
                prefs.driveId < 0 -> status.text = "Choose where to save your photos first."
                !MediaScan.hasPermission(this) -> askPermissions.launch(MediaScan.permissionsToAsk())
                else -> {
                    Backup.runNow(this)
                    status.text = if (prefs.wifiOnly) "Starting. It waits for Wi-Fi if you're not on it." else "Starting…"
                }
            }
        }

        val sinceGroup = findViewById<RadioGroup>(R.id.since)
        sinceGroup.check(if (prefs.since > 0) R.id.sinceNew else R.id.sinceAll)
        sinceGroup.setOnCheckedChangeListener { _, id ->
            prefs.since = if (id == R.id.sinceNew) System.currentTimeMillis() / 1000 else 0
            settingsChanged()
        }
        bindSwitch(R.id.videos, prefs.videos) { prefs.videos = it }
        bindSwitch(R.id.wifi, prefs.wifiOnly) { prefs.wifiOnly = it }
        bindSwitch(R.id.charging, prefs.chargingOnly) { prefs.chargingOnly = it }

        findViewById<TextView>(R.id.account).text = "Signed in as ${prefs.username} on ${prefs.server.removePrefix("https://").removePrefix("http://")}"
        findViewById<Button>(R.id.signOut).setOnClickListener {
            AlertDialog.Builder(this)
                .setMessage("Sign out? Backups stop until you sign in again. Nothing on the server is deleted.")
                .setPositiveButton("Sign out") { _, _ ->
                    Api.signOut(prefs.server, prefs.token)
                    prefs.signOut()
                    Backup.cancelAll(this)
                    android.webkit.CookieManager.getInstance().removeAllCookies(null)
                    startActivity(Intent(this, LoginActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                }
                .setNegativeButton("Cancel", null)
                .show()
        }

        loadTargets()
        // Keep the status line current while the screen is open.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) { showStatus(); delay(2000) }
            }
        }
        if (!MediaScan.hasPermission(this)) askPermissions.launch(MediaScan.permissionsToAsk())
    }

    override fun onResume() {
        super.onResume()
        refreshAll()
    }

    private fun bindSwitch(id: Int, value: Boolean, set: (Boolean) -> Unit) {
        val s = findViewById<CompoundButton>(id)
        s.isChecked = value
        s.setOnCheckedChangeListener { _, on -> set(on); settingsChanged() }
    }

    private fun settingsChanged() {
        Backup.schedule(this, settingsChanged = true)
        countPending()
    }

    private fun refreshAll() {
        permissionBtn.visibility = if (MediaScan.hasPermission(this)) View.GONE else View.VISIBLE
        loadFolders()
        countPending()
    }

    private fun showStatus() {
        val lines = mutableListOf<String>()
        if (Backup.lock.isLocked) lines += "Backing up now…"
        else if (!prefs.backupOn) lines += "Automatic backup is off."
        pending?.let { if (it > 0) lines += "$it waiting to back up" else if (prefs.driveId >= 0) lines += "Everything chosen is backed up" }
        if (prefs.lastRun > 0) lines += "Last run ${DateUtils.getRelativeTimeSpanString(prefs.lastRun)}: ${prefs.lastMessage}"
        drivesError?.let { lines += it }
        status.text = lines.joinToString("\n")
    }

    private fun countPending() {
        if (!MediaScan.hasPermission(this)) { pending = null; return }
        val folders = prefs.folders; val videos = prefs.videos; val since = prefs.since; val target = Backup.target(prefs)
        lifecycleScope.launch {
            pending = withContext(Dispatchers.IO) {
                val done = BackupDb(this@BackupActivity).doneKeys(target)
                MediaScan.items(this@BackupActivity, folders, videos, since).count { done[it.id] != "${it.size}:${it.modified}" }
            }
            showStatus()
        }
    }

    /** "Save to": the person's own library, or a drive that allows uploads. */
    private fun loadTargets() {
        val group = findViewById<RadioGroup>(R.id.targets)
        val note = findViewById<TextView>(R.id.targetsNote)
        note.text = "Loading drives…"
        lifecycleScope.launch {
            val drives = withContext(Dispatchers.IO) { try { Result.success(Api.uploadDrives(prefs)) } catch (e: Exception) { Result.failure(e) } }
            group.removeAllViews()
            val options = mutableListOf(Drive(0, "My Picturd library"))
            drives.onSuccess { options += it }
            drives.onFailure { e -> drivesError = "Couldn't load drives: ${e.message}" }
            // A drive that was chosen but can't be reached now stays listed.
            if (prefs.driveId > 0 && options.none { it.id == prefs.driveId }) options += Drive(prefs.driveId, prefs.driveName.ifEmpty { "Drive ${prefs.driveId}" })
            for (d in options) {
                val rb = RadioButton(this@BackupActivity)
                rb.id = View.generateViewId()
                rb.text = if (d.id == 0L) d.name else "${d.name} (drive)"
                rb.tag = d
                group.addView(rb)
                if (d.id == prefs.driveId) rb.isChecked = true
            }
            group.setOnCheckedChangeListener { g, id ->
                val d = g.findViewById<RadioButton>(id)?.tag as? Drive ?: return@setOnCheckedChangeListener
                prefs.driveId = d.id; prefs.driveName = d.name
                settingsChanged()
            }
            note.text = when {
                drives.isFailure -> ""
                drives.getOrNull().isNullOrEmpty() -> "No drive takes uploads yet. To save onto one, an admin turns on \"Allow uploads\" for it in Picturd's Settings > Drives (the drive must not be mounted read-only)."
                else -> "Photos saved to a drive go into \"Picturd uploads/${prefs.username}\" on it, by month."
            }
        }
    }

    private fun loadFolders() {
        val box = findViewById<LinearLayout>(R.id.folders)
        if (!MediaScan.hasPermission(this)) {
            box.removeAllViews()
            box.addView(TextView(this).apply { text = "Allow access to photos to choose folders." })
            return
        }
        lifecycleScope.launch {
            val found = withContext(Dispatchers.IO) { MediaScan.folders(this@BackupActivity) }
            box.removeAllViews()
            val chosen = prefs.folders.toMutableSet()
            // Folders chosen earlier that are empty now still show, so they can be unticked.
            val all = found + chosen.filter { c -> found.none { it.first == c } }.map { it to 0 }
            if (all.isEmpty()) box.addView(TextView(this@BackupActivity).apply { text = "No photos or videos on this phone yet." })
            for ((name, count) in all) {
                val cb = CheckBox(this@BackupActivity)
                cb.text = "$name  ·  $count"
                cb.isChecked = name in chosen
                cb.setOnCheckedChangeListener { _, on ->
                    val now = prefs.folders.toMutableSet()
                    if (on) now += name else now -= name
                    prefs.folders = now
                    settingsChanged()
                }
                box.addView(cb)
            }
        }
    }
}
