package app.picturd

import android.content.ContentResolver
import android.net.Uri
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val code: Int, message: String) : IOException(message)

data class Drive(val id: Long, val name: String)

/** The few Picturd server calls the app makes itself. The gallery is the server's own web page. */
object Api {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(2, TimeUnit.MINUTES)
        // The server makes thumbnails (and video previews) before it answers an upload.
        .readTimeout(10, TimeUnit.MINUTES)
        .build()

    /** "photos.example.com" -> "https://photos.example.com", and no trailing slash. */
    fun normalize(input: String): String? {
        var s = input.trim().trimEnd('/')
        if (s.isEmpty()) return null
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
        return s.toHttpUrlOrNull()?.toString()?.trimEnd('/')
    }

    private fun parse(code: Int, body: String): JSONObject {
        val json = try { JSONObject(body) } catch (e: Exception) { null }
        if (code !in 200..299) {
            val msg = json?.optString("error")?.takeIf { it.isNotEmpty() }
                ?: if (code == 404) "That doesn't look like a Picturd server" else "The server answered $code"
            throw ApiException(code, msg)
        }
        return json ?: throw ApiException(code, "That doesn't look like a Picturd server")
    }

    private fun call(req: Request): JSONObject = http.newCall(req).execute().use { r -> parse(r.code, r.body?.string() ?: "") }

    data class Login(val token: String, val username: String)

    fun login(server: String, username: String, password: String, device: String): Login {
        val body = JSONObject().put("username", username).put("password", password).put("device", device)
            .toString().toRequestBody("application/json".toMediaTypeOrNull())
        val j = call(Request.Builder().url("$server/api/auth/device").post(body).build())
        return Login(j.getString("token"), j.getJSONObject("user").getString("username"))
    }

    private fun authed(prefs: Prefs, path: String) =
        Request.Builder().url(prefs.server + path).header("Authorization", "Bearer ${prefs.token}")

    /** True only when the server says the token is no longer valid (not when it can't be reached). */
    fun tokenRevoked(prefs: Prefs): Boolean = try {
        http.newCall(authed(prefs, "/api/me").build()).execute().use { it.code == 401 }
    } catch (e: IOException) { false }

    /** Ends the token on the server too. */
    fun signOut(server: String, token: String) {
        Thread {
            try {
                http.newCall(Request.Builder().url("$server/api/auth/logout").header("Authorization", "Bearer $token")
                    .post(ByteArray(0).toRequestBody()).build()).execute().close()
            } catch (e: Exception) { }
        }.start()
    }

    /** Drives this person can save onto. */
    fun uploadDrives(prefs: Prefs): List<Drive> {
        val arr = call(authed(prefs, "/api/me/drives").build()).getJSONArray("drives")
        return (0 until arr.length()).map { arr.getJSONObject(it) }
            .filter { it.optBoolean("uploads") }
            .map { Drive(it.getLong("id"), it.getString("name")) }
    }

    /** Streams one file from the phone. Returns the server's status: added, duplicate, saved, unsupported or error. */
    fun upload(prefs: Prefs, driveId: Long, cr: ContentResolver, uri: Uri, name: String, mime: String?, lastModified: Long, onBytes: (Long) -> Unit): Pair<String, String?> {
        val file = object : RequestBody() {
            override fun contentType() = (mime ?: "application/octet-stream").toMediaTypeOrNull()
            override fun contentLength() = -1L // the stream's length can differ from what MediaStore says
            override fun writeTo(sink: BufferedSink) {
                val input = cr.openInputStream(uri) ?: throw IOException("Can't open $name")
                input.source().use { src ->
                    var total = 0L
                    while (true) {
                        val n = src.read(sink.buffer, 256 * 1024)
                        if (n == -1L) break
                        sink.emitCompleteSegments()
                        total += n
                        onBytes(total)
                    }
                }
            }
        }
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("backup", "1")
            .addFormDataPart("lastModified", lastModified.toString())
        if (driveId > 0) form.addFormDataPart("driveId", driveId.toString())
        form.addFormDataPart("files", name, file)
        val j = call(authed(prefs, "/api/photos").post(form.build()).build())
        val r = j.getJSONArray("results").getJSONObject(0)
        return r.getString("status") to r.optString("error").takeIf { it.isNotEmpty() }
    }
}
