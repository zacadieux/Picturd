package app.picturd

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

class LoginActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        val prefs = Prefs(this)
        val server = findViewById<EditText>(R.id.server)
        val user = findViewById<EditText>(R.id.username)
        val pass = findViewById<EditText>(R.id.password)
        val error = findViewById<TextView>(R.id.error)
        val btn = findViewById<Button>(R.id.signIn)
        server.setText(prefs.server.removePrefix("https://"))
        user.setText(prefs.username)
        if (prefs.server.isNotEmpty()) (if (prefs.username.isNotEmpty()) pass else user).requestFocus()

        fun submit() {
            val url = Api.normalize(server.text.toString())
            if (url == null) { error.text = "Enter your server's address"; error.visibility = View.VISIBLE; return }
            btn.isEnabled = false; btn.text = "Signing in…"; error.visibility = View.GONE
            val allowHttp = !server.text.toString().trim().startsWith("http")
            val device = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
            lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) {
                    try { Result.success(signIn(url, user.text.toString().trim(), pass.text.toString(), device, allowHttp)) }
                    catch (e: Exception) { Result.failure(e) }
                }
                result.onSuccess { (base, login) ->
                    if (base != prefs.server) BackupDb(this@LoginActivity).forget() // another server: start the backup over
                    prefs.server = base; prefs.token = login.token; prefs.username = login.username
                    startActivity(Intent(this@LoginActivity, MainActivity::class.java).putExtra(MainActivity.EXTRA_OFFER_BACKUP, true).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                }.onFailure { e ->
                    btn.isEnabled = true; btn.text = "Sign in"
                    error.text = when (e) {
                        is ApiException -> e.message
                        is IOException -> "Can't reach ${url.removePrefix("https://")}. Check the address, and that your phone is on the same network or VPN. (${e.message})"
                        else -> e.message ?: "Something went wrong"
                    }
                    error.visibility = View.VISIBLE
                }
            }
        }
        btn.setOnClickListener { submit() }
        pass.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_DONE) { submit(); true } else false }
    }

    /** Tries https first, and plain http if the person typed no scheme and https can't connect (a home server on a LAN). */
    private fun signIn(url: String, user: String, pass: String, device: String, allowHttp: Boolean): Pair<String, Api.Login> {
        return try {
            url to Api.login(url, user, pass, device)
        } catch (e: IOException) {
            if (e is ApiException || !allowHttp) throw e
            val http = "http://" + url.removePrefix("https://")
            http to Api.login(http, user, pass, device)
        }
    }
}
