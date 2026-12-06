package app.picturd

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The gallery: Picturd's own web page in a WebView, signed in with the app's token.
 * The page shows a "Phone backup" menu item that opens the native backup screen.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var prefs: Prefs
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var fullscreen: View? = null
    private var lastReload = 0L

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(pickedUris(r.resultCode, r.data))
        fileCallback = null
    }

    /**
     * The files the picker returned. FileChooserParams.parseResult only reads Intent.data, but
     * pickers that allow several files (the Android photo picker, Google Photos, Files) return
     * them in ClipData and leave data empty, even for a single file. Reading only data dropped
     * the pick, so the page never saw a file.
     */
    private fun pickedUris(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != RESULT_OK || data == null) return null
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add) }
        data.data?.let { if (it !in uris) uris.add(it) }
        return if (uris.isEmpty()) null else uris.toTypedArray()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        if (!prefs.signedIn) { toLogin(); return }

        root = FrameLayout(this)
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // Keep the page clear of the status and navigation bars.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.updatePadding(left = bars.left, top = bars.top, right = bars.right, bottom = bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        setSessionCookie()

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = true
            userAgentString = "$userAgentString PicturdAndroid/${BuildConfig.VERSION_NAME}"
        }
        web.addJavascriptInterface(Bridge(), "PicturdApp")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val home = Uri.parse(prefs.server)
                if (url.host == home.host && url.port == home.port) return false
                // Links to other sites open in the browser.
                try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (e: ActivityNotFoundException) { }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val intent = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                return try { pickFiles.launch(Intent.createChooser(intent, "Choose photos or videos")); true }
                catch (e: ActivityNotFoundException) { fileCallback = null; false }
            }
            // Full-screen video.
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                fullscreen = view
                root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
            override fun onHideCustomView() {
                fullscreen?.let { root.removeView(it) }
                fullscreen = null
            }
        }
        web.setDownloadListener { url, _, disposition, mime, _ -> download(url, disposition, mime) }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    fullscreen != null -> web.webChromeClient?.onHideCustomView()
                    web.canGoBack() -> web.goBack()
                    else -> { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
                }
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(prefs.server + "/")
        // When an upload from the upload page finishes, show the new photos.
        lifecycleScope.launch {
            var wasRunning = Uploads.state.value.running
            Uploads.state.collect { st ->
                if (wasRunning && !st.running) web.evaluateJavascript("window.picturdRefresh && window.picturdRefresh()", null)
                wasRunning = st.running
            }
        }
        Backup.schedule(this)
        // First time: go straight to backup setup.
        if (savedInstanceState == null && !prefs.configured) startActivity(Intent(this, BackupActivity::class.java))
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::web.isInitialized) web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        if (!Prefs(this).signedIn) toLogin()
    }

    /** The app's token doubles as the web page's session cookie. */
    private fun setSessionCookie() {
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setCookie(prefs.server, "picturd_session=${prefs.token}; Path=/; Max-Age=31536000")
        cookies.flush()
    }

    private fun toLogin() {
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    /** Hands a download to Android's download manager, with the sign-in cookie. */
    private fun download(url: String, disposition: String?, mime: String?) {
        try {
            val name = URLUtil.guessFileName(url, disposition, mime)
            val req = DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                .addRequestHeader("Authorization", "Bearer ${prefs.token}")
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            getSystemService(DownloadManager::class.java).enqueue(req)
            Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, "Couldn't download: ${e.message}", Toast.LENGTH_LONG).show()
        }
    }

    /** Called from the web page (window.PicturdApp). */
    inner class Bridge {
        @JavascriptInterface fun openBackup() = runOnUiThread { startActivity(Intent(this@MainActivity, BackupActivity::class.java)) }
        /** The page's Upload button: open the native upload page, which starts with the photo picker. */
        @JavascriptInterface fun upload(albumId: String) = runOnUiThread {
            startActivity(Intent(this@MainActivity, UploadActivity::class.java)
                .setAction(UploadActivity.ACTION_UPLOAD)
                .putExtra(UploadActivity.EXTRA_ALBUM, albumId.toLongOrNull() ?: 0L))
        }
        @JavascriptInterface fun download(url: String) = runOnUiThread {
            if (url.startsWith(prefs.server + "/")) download(url, null, "application/zip")
        }
        /**
         * The page shows its sign-in form: it signed out, or the token stopped working.
         * Check with the server first, so a hiccup doesn't stop the backups.
         */
        @JavascriptInterface fun signedOut() {
            lifecycleScope.launch {
                val gone = withContext(Dispatchers.IO) { Api.tokenRevoked(prefs) }
                if (gone) {
                    prefs.signOut()
                    Backup.cancelAll(this@MainActivity)
                    CookieManager.getInstance().removeAllCookies(null)
                    toLogin()
                } else if (System.currentTimeMillis() - lastReload > 15_000) {
                    lastReload = System.currentTimeMillis()
                    setSessionCookie()
                    web.reload()
                }
            }
        }
    }
}
