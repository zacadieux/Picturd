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
    companion object {
        /** The backup notification opens the timeline with Phone backup on top, so the task always starts at the timeline. */
        const val EXTRA_OPEN_BACKUP = "open_backup"
    }

    private lateinit var prefs: Prefs
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var fullscreen: View? = null
    private var lastReload = 0L

    /** The upload page: the phone's photo picker, then where the files go, then their progress. */
    private fun openUpload(albumId: Long) {
        startActivity(Intent(this, UploadActivity::class.java)
            .setAction(UploadActivity.ACTION_UPLOAD)
            .putExtra(UploadActivity.EXTRA_ALBUM, albumId))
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
            // Any file input on the page (an older server's Upload button) opens the app's upload page instead.
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                callback.onReceiveValue(null)
                openUpload(0L)
                return true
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
        // Built-in updater: offer a new version of the app now and then, and show what the installer says.
        if (savedInstanceState == null) AppUpdater.checkQuietly(this, this)
        lifecycleScope.launch {
            AppUpdater.events.collect { msg ->
                if (msg == null) return@collect
                AppUpdater.events.value = null
                androidx.appcompat.app.AlertDialog.Builder(this@MainActivity).setMessage(msg)
                    .setPositiveButton("Download") { _, _ -> AppUpdater.openLink(this@MainActivity, AppUpdater.APK_URL) }
                    .setNegativeButton("Close", null).show()
            }
        }
        if (savedInstanceState == null) openBackupIfAsked(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openBackupIfAsked(intent)
    }

    private fun openBackupIfAsked(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN_BACKUP, false) != true) return
        intent.removeExtra(EXTRA_OPEN_BACKUP)
        startActivity(Intent(this, BackupActivity::class.java))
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
            openUpload(albumId.toLongOrNull() ?: 0L)
        }
        /** The page's "App updates" menu item. */
        @JavascriptInterface fun checkForUpdate() = runOnUiThread { AppUpdater.checkNow(this@MainActivity, this@MainActivity) }
        @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME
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
