package app.picturd

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.PickVisualMediaRequest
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
import com.google.android.material.button.MaterialButton
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The upload page. Opened by "Share > Picturd", or by the gallery's Upload button (ACTION_UPLOAD),
 * which first opens the phone's photo picker here. The person picks where the photos and videos
 * go (their library or a drive, and optionally an album), then watches each file upload.
 */
class UploadActivity : AppCompatActivity() {
    companion object {
        const val ACTION_UPLOAD = "app.picturd.action.UPLOAD"
        /** Album to preselect, when Upload was tapped inside an album. */
        const val EXTRA_ALBUM = "album"
    }
    private var presetAlbum = 0L
    // The phone's own photo picker. Older phones get the documents picker instead.
    private val pickMedia = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        if (uris.isEmpty()) { if (Uploads.state.value.items.isEmpty()) finish() } else take(uris)
    }

    private lateinit var prefs: Prefs
    private var files: List<SharedFile> = emptyList()
    private var skipped = 0
    private var drives: List<Drive> = emptyList()
    private var albums: List<Album> = emptyList()
    private val rows = mutableListOf<View>()

    private lateinit var pickBox: View
    private lateinit var progressBox: View
    private lateinit var targets: RadioGroup
    private lateinit var albumSpinner: Spinner
    private lateinit var primary: MaterialButton
    private lateinit var secondary: MaterialButton

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_upload)
        prefs = Prefs(this)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.root)) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.updatePadding(left = bars.left, top = bars.top, right = bars.right, bottom = bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { leave() }
        pickBox = findViewById(R.id.pickBox)
        progressBox = findViewById(R.id.progressBox)
        targets = findViewById(R.id.targets)
        albumSpinner = findViewById(R.id.album)
        primary = findViewById(R.id.primary)
        secondary = findViewById(R.id.secondary)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = leave()
        })

        // Watch the upload while the screen is open.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) { Uploads.state.collect { if (it.items.isNotEmpty()) showProgress(it) } }
        }
        // Coming back after Android recreated the screen: the picker's answer still arrives, so don't open it twice.
        if (savedInstanceState == null || intent.action != ACTION_UPLOAD) handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent) {
        if (intent.action == ACTION_UPLOAD) {
            presetAlbum = intent.getLongExtra(EXTRA_ALBUM, 0L)
            if (Uploads.state.value.running) {
                Toast.makeText(this, "Wait for the current upload to finish, then upload again.", Toast.LENGTH_LONG).show()
                return
            }
            Uploads.clear()
            pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
            return
        }
        presetAlbum = 0L
        val shared = sharedUris(intent)
        // Opened from the notification, or shared again while an upload runs: show the upload.
        if (shared.isEmpty() || Uploads.state.value.running) {
            if (shared.isNotEmpty()) Toast.makeText(this, "Wait for the current upload to finish, then share again.", Toast.LENGTH_LONG).show()
            if (Uploads.state.value.items.isEmpty()) finish()
            return
        }
        Uploads.clear()
        if (!prefs.signedIn) {
            AlertDialog.Builder(this)
                .setMessage("Sign in to Picturd first, then share again.")
                .setPositiveButton("Open Picturd") { _, _ -> startActivity(Intent(this, LoginActivity::class.java)); finish() }
                .setNegativeButton("Cancel") { _, _ -> finish() }
                .setOnCancelListener { finish() }
                .show()
            return
        }
        take(shared)
    }

    /** Files to upload, from a share or the picker: next, ask where they go. */
    private fun take(uris: List<Uri>) {
        val all = Uploads.describe(this, uris)
        files = all.filter { f -> f.mime?.let { it.startsWith("image/") || it.startsWith("video/") } ?: true }
        skipped = all.size - files.size
        if (files.isEmpty()) {
            Toast.makeText(this, "Picturd only takes photos and videos.", Toast.LENGTH_LONG).show()
            finish(); return
        }
        showPicker()
    }

    @Suppress("DEPRECATION")
    private fun sharedUris(intent: Intent): List<Uri> = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(
            if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra(Intent.EXTRA_STREAM)
        )
        Intent.ACTION_SEND_MULTIPLE -> (
            if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
        ).orEmpty()
        else -> emptyList()
    }

    // ---------- Step 1: where to ----------

    private fun showPicker() {
        rows.clear(); findViewById<LinearLayout>(R.id.files).removeAllViews()
        pickBox.visibility = View.VISIBLE
        progressBox.visibility = View.GONE
        val bytes = files.sumOf { it.size.coerceAtLeast(0) }
        findViewById<TextView>(R.id.summary).text = buildString {
            append(if (files.size == 1) files[0].name else "${files.size} files")
            if (bytes > 0) append(" · ${Uploads.size(bytes)}")
            if (skipped > 0) append("\n$skipped left out (not a photo or video)")
        }
        primary.text = "Upload"; primary.isEnabled = false
        secondary.text = "Cancel"; secondary.visibility = View.VISIBLE
        secondary.setOnClickListener { finish() }
        primary.setOnClickListener { startUpload() }

        val note = findViewById<TextView>(R.id.targetsNote)
        note.text = "Loading drives and albums…"
        lifecycleScope.launch {
            val d = withContext(Dispatchers.IO) { runCatching { Api.drives(prefs) } }
            val a = withContext(Dispatchers.IO) { runCatching { Api.albums(prefs) } }
            drives = d.getOrDefault(emptyList()); albums = a.getOrDefault(emptyList())
            buildTargets()
            buildAlbums()
            val usable = drives.count { it.uploads }
            note.text = listOfNotNull(
                d.exceptionOrNull()?.let { "Couldn't load drives: ${it.message}" },
                a.exceptionOrNull()?.let { "Couldn't load albums: ${it.message}" },
                if (usable > 0) "On a drive, files go into \"Picturd uploads/${prefs.username}\" by month." else null,
                if (drives.size > usable) "Drives that don't take uploads are greyed out. An admin can switch on \"Allow uploads\" in Picturd's Settings > Drives." else null,
            ).joinToString("\n")
            primary.isEnabled = true
        }
    }

    private fun buildTargets() {
        targets.removeAllViews()
        val last = prefs.lastUploadTarget
        fun add(id: Long, label: String, enabled: Boolean) {
            targets.addView(RadioButton(this).apply {
                this.id = View.generateViewId()
                tag = id
                text = label
                isEnabled = enabled
                minHeight = (48 * resources.displayMetrics.density).toInt()
                textSize = 15f
            }, RadioGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        add(0, "My Picturd library (private to you)", true)
        for (d in drives) add(d.id, when {
            d.uploads -> d.name
            d.writable == false -> "${d.name} (read-only)"
            d.access == false -> "${d.name} (not set up)"
            else -> "${d.name} (uploads off)"
        }, d.uploads)
        val pick = (0 until targets.childCount).map { targets.getChildAt(it) as RadioButton }
            .firstOrNull { it.tag == last && it.isEnabled } ?: targets.getChildAt(0) as RadioButton
        targets.check(pick.id)
    }

    private fun buildAlbums() {
        val labels = listOf("No album") + albums.map { a -> a.sharedBy?.let { "${a.name} (shared by $it)" } ?: a.name } + "New album…"
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels)
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        albumSpinner.adapter = adapter
        albums.indexOfFirst { it.id == presetAlbum }.takeIf { it >= 0 }?.let { albumSpinner.setSelection(it + 1) }
        val box = findViewById<TextInputLayout>(R.id.newAlbumBox)
        albumSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                box.visibility = if (position == labels.size - 1) View.VISIBLE else View.GONE
                if (box.visibility == View.VISIBLE) findViewById<TextInputEditText>(R.id.newAlbum).requestFocus()
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
    }

    private fun startUpload() {
        val checked = targets.findViewById<RadioButton>(targets.checkedRadioButtonId)
        val driveId = (checked?.tag as? Long) ?: 0L
        val targetName = if (driveId > 0) drives.firstOrNull { it.id == driveId }?.name ?: "a drive" else "My library"
        val pos = albumSpinner.selectedItemPosition
        val newAlbum = pos == albums.size + 1
        val newName = findViewById<TextInputEditText>(R.id.newAlbum).text?.toString()?.trim().orEmpty()
        if (newAlbum && newName.isEmpty()) {
            findViewById<TextInputLayout>(R.id.newAlbumBox).error = "Give the album a name"
            return
        }
        primary.isEnabled = false
        lifecycleScope.launch {
            val album: Album? = when {
                newAlbum -> withContext(Dispatchers.IO) { runCatching { Api.createAlbum(prefs, newName) } }.getOrElse {
                    primary.isEnabled = true
                    Toast.makeText(this@UploadActivity, "Couldn't create the album: ${it.message}", Toast.LENGTH_LONG).show()
                    return@launch
                }
                pos in 1..albums.size -> albums[pos - 1]
                else -> null
            }
            prefs.lastUploadTarget = driveId
            val label = targetName + (album?.let { ", album \"${it.name}\"" } ?: "")
            Uploads.start(this@UploadActivity, files, driveId, album?.id ?: 0, label)
        }
    }

    // ---------- Step 2: progress ----------

    private fun showProgress(s: Uploads.State) {
        pickBox.visibility = View.GONE
        progressBox.visibility = View.VISIBLE
        val pct = if (s.total > 0) s.sent * 100.0 / s.total else 0.0
        findViewById<TextView>(R.id.progressTitle).text = when {
            s.running -> "Uploading ${s.items.size} ${if (s.items.size == 1) "file" else "files"} · ${pct.toInt()}%"
            s.cancelled -> "Upload cancelled"
            s.count(Uploads.Status.FAILED) > 0 -> "Upload finished with errors"
            else -> "Upload complete"
        }
        findViewById<TextView>(R.id.progressTarget).text = "To ${s.target}"
        val bar = findViewById<LinearProgressIndicator>(R.id.overall)
        bar.setBusy(s.running && s.total <= 0)
        if (!bar.isIndeterminate) bar.setProgressCompat((pct * 10).toInt(), true)
        findViewById<TextView>(R.id.progressLine).text = if (s.running)
            listOf("${s.finished} of ${s.items.size} files", if (s.total > 0) "${Uploads.size(s.sent)} of ${Uploads.size(s.total)}" else "", Uploads.rate(s.rate), Uploads.eta(s))
                .filter { it.isNotEmpty() }.joinToString(" · ")
        else "${Uploads.size(s.total)} in ${s.items.size} ${if (s.items.size == 1) "file" else "files"}"
        findViewById<TextView>(R.id.progressCounts).text = Uploads.summary(s)

        val list = findViewById<LinearLayout>(R.id.files)
        if (rows.size != s.items.size) {
            list.removeAllViews(); rows.clear()
            s.items.forEach { item -> rows += fileRow(item).also { list.addView(it) } }
        }
        s.items.forEachIndexed { i, item -> bindRow(rows[i], item) }

        secondary.visibility = if (s.running) View.VISIBLE else View.GONE
        secondary.text = "Cancel upload"
        secondary.setOnClickListener {
            AlertDialog.Builder(this)
                .setMessage("Cancel the upload? Files that already finished stay. The rest are not uploaded.")
                .setPositiveButton("Cancel upload") { _, _ -> Uploads.cancel() }
                .setNegativeButton("Keep uploading", null)
                .show()
        }
        primary.isEnabled = true
        primary.text = if (s.running) "Hide" else "Done"
        primary.setOnClickListener { leave() }
    }

    private fun fileRow(item: Uploads.Item): View {
        val pad = (6 * resources.displayMetrics.density).toInt()
        val row = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, pad, 0, pad) }
        val line = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        line.addView(TextView(this).apply {
            text = item.file.name; textSize = 14f; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        line.addView(TextView(this).apply { textSize = 13f; setPadding(pad * 2, 0, 0, 0); tag = currentTextColor })
        row.addView(line)
        row.addView(LinearProgressIndicator(this).apply { max = 1000; trackThickness = (3 * resources.displayMetrics.density).toInt() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = pad / 2 })
        return row
    }

    private fun bindRow(row: View, item: Uploads.Item) {
        val line = (row as LinearLayout).getChildAt(0) as LinearLayout
        val status = line.getChildAt(1) as TextView
        val bar = row.getChildAt(1) as LinearProgressIndicator
        val size = item.file.size
        val part = if (size > 0) (item.sent * 1000 / size).toInt().coerceIn(0, 1000) else 0
        status.text = when (item.status) {
            Uploads.Status.WAITING -> "Waiting"
            Uploads.Status.UPLOADING -> if (size > 0) "${part / 10}%" else Uploads.size(item.sent)
            Uploads.Status.PROCESSING -> "Processing…"
            Uploads.Status.ADDED -> "Added"
            Uploads.Status.DUPLICATE -> "Already there"
            Uploads.Status.SAVED -> "Saved on drive"
            Uploads.Status.UNSUPPORTED -> "Not supported"
            Uploads.Status.FAILED -> "Failed: ${item.error ?: "error"}"
            Uploads.Status.CANCELLED -> "Cancelled"
        }
        val failed = item.status == Uploads.Status.FAILED || item.status == Uploads.Status.CANCELLED
        status.setTextColor(if (failed) 0xFFC2453D.toInt() else status.tag as Int)
        val color = when (item.status) {
            Uploads.Status.ADDED, Uploads.Status.SAVED -> 0xFF2E9D6A.toInt()
            Uploads.Status.FAILED, Uploads.Status.CANCELLED -> 0xFFC2453D.toInt()
            Uploads.Status.DUPLICATE, Uploads.Status.UNSUPPORTED -> 0xFF8A9499.toInt()
            else -> null
        }
        if (color != null) bar.setIndicatorColor(color)
        val busyUnknown = item.status == Uploads.Status.UPLOADING && size <= 0 || item.status == Uploads.Status.PROCESSING
        bar.setBusy(busyUnknown)
        if (!busyUnknown) bar.progress = when (item.status) {
            Uploads.Status.WAITING -> 0
            Uploads.Status.UPLOADING -> part
            else -> 1000
        }
    }

    /** Leaving while it uploads: keep going in the background (the notification shows it). */
    private fun leave() {
        if (Uploads.state.value.running) {
            Toast.makeText(this, "Still uploading. The notification shows how it's going.", Toast.LENGTH_SHORT).show()
            moveTaskToBack(true)
        } else {
            Uploads.clear()
            finish()
        }
    }
}
