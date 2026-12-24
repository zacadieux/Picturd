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
import android.widget.Spinner
import android.widget.ArrayAdapter
import android.widget.AdapterView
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
    private lateinit var progress: com.google.android.material.progressindicator.LinearProgressIndicator
    private lateinit var permissionBtn: Button
    private lateinit var enabled: CompoundButton
    private var pending: Int? = null
    private var drivesError: String? = null
    /** True while a screen this one opened (permission prompt, app settings) is in front. */
    private var awaitingChild = false

    private val askPermissionsLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        awaitingChild = false
        if (!MediaScan.hasPermission(this)) {
            // Asked before and refused: Android won't show the prompt again, so offer the app's settings.
            AlertDialog.Builder(this)
                .setMessage("Picturd needs access to your photos and videos to back them up.")
                .setPositiveButton("Open settings") { _, _ ->
                    awaitingChild = true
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
        progress = findViewById(R.id.progress)
        permissionBtn = findViewById(R.id.permission)
        permissionBtn.setOnClickListener { askPermissions() }

        enabled = findViewById(R.id.enabled)
        enabled.isChecked = prefs.backupOn
        enabled.setOnCheckedChangeListener { b, on ->
            if (on && !prefs.configured) {
                b.isChecked = false
                status.text = "Pick a drive for at least one folder first."
                return@setOnCheckedChangeListener
            }
            prefs.backupOn = on
            if (on && !MediaScan.hasPermission(this)) askPermissions()
            if (on) Backup.runNow(this) else Backup.cancelAll(this)
            settingsChanged()
        }
        findViewById<Button>(R.id.now).setOnClickListener {
            when {
                !prefs.configured -> status.text = "Pick a drive for at least one folder first."
                !MediaScan.hasPermission(this) -> askPermissions()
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
        findViewById<TextView>(R.id.appVersion).text = "Picturd for Android ${BuildConfig.VERSION_NAME}"
        findViewById<Button>(R.id.checkUpdate).setOnClickListener { AppUpdater.checkNow(this, this) }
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

        // Keep the status line current while the screen is open.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) { showStatus(); delay(if (Backup.lock.isLocked) 500 else 2000) }
            }
        }
        if (!MediaScan.hasPermission(this)) askPermissions()
    }

    private fun askPermissions() {
        awaitingChild = true
        askPermissionsLauncher.launch(MediaScan.permissionsToAsk())
    }

    override fun onRestart() {
        super.onRestart()
        awaitingChild = false // back from the app's settings or a full-screen permission picker
    }

    override fun onResume() {
        super.onResume()
        refreshAll()
    }

    /**
     * Leaving Phone backup (Home, another app, the screen turning off) closes it, so Picturd
     * always comes back on the timeline. Its own permission prompt and the app's settings page don't.
     */
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations && !awaitingChild && !isFinishing) finish()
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
        val live = Backup.live
        if (live != null) {
            // done/total files, plus how far the current file is.
            val part = if (live.size > 0) (live.sent.toDouble() / live.size).coerceIn(0.0, 1.0) else 0.0
            val pct = if (live.size > 0) " · ${(part * 100).toInt()}% of ${Uploads.size(live.size)}" else ""
            lines += "Backing up ${live.done + 1} of ${live.total}: ${live.name}$pct"
            progress.visibility = View.VISIBLE
            progress.setBusy(false)
            progress.setProgressCompat((((live.done + part) / live.total.coerceAtLeast(1)) * 1000).toInt(), true)
        } else if (Backup.lock.isLocked) {
            lines += "Backing up now…"
            progress.visibility = View.VISIBLE
            progress.setBusy(true)
        } else {
            progress.visibility = View.GONE
            if (!prefs.backupOn) lines += "Automatic backup is off."
        }
        pending?.let { if (it > 0) lines += "$it waiting to back up" else if (prefs.configured) lines += "Everything chosen is backed up" }
        if (prefs.lastRun > 0) lines += "Last run ${DateUtils.getRelativeTimeSpanString(prefs.lastRun)}: ${prefs.lastMessage}"
        drivesError?.let { lines += it }
        status.text = lines.joinToString("\n")
    }

    private fun countPending() {
        if (!MediaScan.hasPermission(this)) { pending = null; return }
        lifecycleScope.launch {
            pending = withContext(Dispatchers.IO) { Backup.pending(this@BackupActivity, prefs).size }
            showStatus()
        }
    }

    /** Drives this person can save onto, loaded once per visit. */
    private var drives: List<Drive>? = null

    /**
     * One row per phone folder, each with where it goes: not backed up, the person's own
     * library, or a drive that allows uploads.
     */
    private fun loadFolders() {
        val box = findViewById<LinearLayout>(R.id.folders)
        val note = findViewById<TextView>(R.id.targetsNote)
        if (!MediaScan.hasPermission(this)) {
            box.removeAllViews()
            box.addView(TextView(this).apply { text = "Allow access to photos to choose folders." })
            return
        }
        lifecycleScope.launch {
            if (drives == null) {
                note.text = "Loading drives…"
                val r = withContext(Dispatchers.IO) { try { Result.success(Api.drives(prefs)) } catch (e: Exception) { Result.failure(e) } }
                r.onSuccess { list ->
                    drives = list; drivesError = null
                    prefs.driveNames = prefs.driveNames + list.associate { it.id to it.name }
                }
                r.onFailure { e -> drivesError = "Couldn't load drives: ${e.message}" }
            }
            val found = withContext(Dispatchers.IO) { MediaScan.folders(this@BackupActivity) }
            val targets = prefs.folderTargets
            // Choices: not backed up, my library, the drives, plus any chosen drive that's offline now.
            val options = mutableListOf(Drive(-1, "Don't back up"), Drive(0, "My Picturd library"))
            options += drives.orEmpty()
            val names = prefs.driveNames
            targets.values.filter { id -> id > 0 && options.none { it.id == id } }.toSet()
                .forEach { id -> options += Drive(id, names[id] ?: "Drive $id") }

            box.removeAllViews()
            // Folders chosen earlier that are empty now still show, so they can be changed.
            val all = found + targets.keys.filter { c -> found.none { it.first == c } }.map { it to 0 }
            if (all.isEmpty()) box.addView(TextView(this@BackupActivity).apply { text = "No photos or videos on this phone yet." })
            for ((name, count) in all) box.addView(folderRow(name, count, options, targets[name] ?: -1))
            note.text = when {
                drives == null -> drivesError ?: ""
                drives!!.isEmpty() -> "No drives show for your account. A drive only shows here once your account has access to it: in Picturd's Settings > Drives, edit the drive and tick your name under who can see it. Updating the server to the newest version lets admins set drives up from here."
                drives!!.none { it.uploads } -> "None of your drives takes uploads yet. Pick one to see how to switch it on. On a drive, photos go into \"Picturd uploads/${prefs.username}\" by month."
                else -> "On a drive, photos go into \"Picturd uploads/${prefs.username}\" by month."
            }
        }
    }

    private fun folderRow(name: String, count: Int, options: List<Drive>, current: Long): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            minimumHeight = (48 * resources.displayMetrics.density).toInt()
        }
        val label = TextView(this).apply {
            text = "$name  ·  $count"
            textSize = 15f
        }
        row.addView(label, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val spinner = Spinner(this)
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, options.map { optionLabel(it) })
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        spinner.adapter = adapter
        spinner.setSelection(options.indexOfFirst { it.id == current }.coerceAtLeast(0), false)
        spinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val drive = options[position]
                val chosen = drive.id
                val now = prefs.folderTargets.toMutableMap()
                if ((now[name] ?: -1L) == chosen) return
                if (chosen > 0 && !drive.uploads) {
                    // Can't back up there yet: put the menu back and explain (or offer to switch uploads on).
                    spinner.setSelection(options.indexOfFirst { it.id == (now[name] ?: -1L) }.coerceAtLeast(0), false)
                    driveNotReady(drive, name)
                    return
                }
                if (chosen < 0) now.remove(name) else now[name] = chosen
                prefs.folderTargets = now
                if (now.isEmpty() && prefs.backupOn) { prefs.backupOn = false; enabled.isChecked = false }
                settingsChanged()
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        row.addView(spinner, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        return row
    }

    private fun optionLabel(d: Drive) = when {
        d.id <= 0 || d.uploads -> d.name
        d.writable == false -> "${d.name} (read-only)"
        d.access == false -> "${d.name} (not set up)"
        else -> "${d.name} (uploads off)"
    }

    /** The person picked a drive that doesn't take uploads yet. */
    private fun driveNotReady(d: Drive, folder: String) {
        val readOnly = d.writable == false
        val msg = if (readOnly)
            "\"${d.name}\" is mounted read-only, so Picturd can't save onto it. In Portainer, remove \":ro\" from that drive's volume in the stack and redeploy, then try again."
        else if (d.access == false)
            "You haven't given your own account access to \"${d.name}\" yet, and backups need that and \"Allow uploads\". Set it up now?"
        else
            "\"${d.name}\" doesn't take uploads yet. An admin can switch on \"Allow uploads\" for it in Picturd's Settings > Drives. The drive also must not be mounted read-only."
        val dlg = AlertDialog.Builder(this).setTitle("Can't back up to ${d.name} yet").setMessage(msg)
        if (!readOnly) {
            dlg.setPositiveButton(if (d.access == false) "Set up" else "Turn on uploads") { _, _ ->
                lifecycleScope.launch {
                    val r = withContext(Dispatchers.IO) {
                        try { Api.enableUploads(prefs, d.id); Result.success(Api.drives(prefs)) } catch (e: Exception) { Result.failure(e) }
                    }
                    r.onSuccess { list ->
                        drives = list
                        val now = list.firstOrNull { it.id == d.id }
                        if (now?.uploads == true) {
                            prefs.folderTargets = prefs.folderTargets + (folder to d.id)
                            prefs.driveNames = prefs.driveNames + (d.id to d.name)
                            settingsChanged()
                            android.widget.Toast.makeText(this@BackupActivity, "$folder now backs up to ${d.name}", android.widget.Toast.LENGTH_SHORT).show()
                        } else {
                            AlertDialog.Builder(this@BackupActivity)
                                .setMessage("Uploads are on, but \"${d.name}\" is mounted read-only, so Picturd still can't save onto it. In Portainer, remove \":ro\" from that drive's volume and redeploy.")
                                .setPositiveButton("OK", null).show()
                        }
                        loadFolders()
                    }
                    r.onFailure { e ->
                        val why = if (e is ApiException && e.code == 403) "Only an admin can switch on uploads. Ask the person who runs your Picturd server." else "Couldn't switch on uploads: ${e.message}"
                        AlertDialog.Builder(this@BackupActivity).setMessage(why).setPositiveButton("OK", null).show()
                    }
                }
            }
            dlg.setNegativeButton("Cancel", null)
        } else {
            dlg.setPositiveButton("OK", null)
        }
        dlg.show()
    }
}
