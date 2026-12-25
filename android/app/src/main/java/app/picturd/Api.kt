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

/** A drive this person can see. uploads: the app can back up onto it right now. */
data class Drive(
    val id: Long, val name: String, val uploads: Boolean = true,
    /** null on servers older than 0.11.4, which only say "uploads". */
    val allowUploads: Boolean? = null, val writable: Boolean? = null,
    /** false: an admin's drive they haven't given themselves access to (servers 0.11.5+). */
    val access: Boolean? = null,
)

/** An album this person can add to (their own, or one shared with them that allows adding). */
data class Album(val id: Long, val name: String, val sharedBy: String? = null)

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

    /** The server's version (from /healthz), or null if it can't be reached. */
    fun serverVersion(prefs: Prefs): String? = try {
        call(Request.Builder().url("${prefs.server}/healthz").build()).optString("version").ifEmpty { null }
    } catch (e: Exception) { null }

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

    /** Every drive this person can see, with whether it takes uploads. */
    fun drives(prefs: Prefs): List<Drive> {
        val arr = call(authed(prefs, "/api/me/drives").build()).getJSONArray("drives")
        return (0 until arr.length()).map { arr.getJSONObject(it) }.map {
            Drive(
                it.getLong("id"), it.getString("name"), it.optBoolean("uploads"),
                if (it.has("allow_uploads")) it.getBoolean("allow_uploads") else null,
                if (it.has("writable")) it.getBoolean("writable") else null,
                if (it.has("access")) it.getBoolean("access") else null,
            )
        }
    }

    /** Admins only: give yourself access to a drive and switch on "Allow uploads" for it. */
    fun enableUploads(prefs: Prefs, driveId: Long) {
        try {
            call(authed(prefs, "/api/drives/$driveId/use-for-backup").post(ByteArray(0).toRequestBody()).build())
        } catch (e: ApiException) {
            if (e.code != 404) throw e
            // Servers before 0.11.5: only the switch.
            val body = JSONObject().put("allow_uploads", true).toString().toRequestBody("application/json".toMediaTypeOrNull())
            call(authed(prefs, "/api/drives/$driveId").patch(body).build())
        }
    }

    /** Albums this person can add to. */
    fun albums(prefs: Prefs): List<Album> {
        val arr = call(authed(prefs, "/api/albums").build()).getJSONArray("albums")
        return (0 until arr.length()).map { arr.getJSONObject(it) }
            .filter { it.optString("role", "owner") != "viewer" }
            .map { Album(it.getLong("id"), it.getString("name"), if (it.optString("role") == "contributor") it.optString("owner_name").ifEmpty { "someone" } else null) }
    }

    fun createAlbum(prefs: Prefs, name: String): Album {
        val body = JSONObject().put("name", name).toString().toRequestBody("application/json".toMediaTypeOrNull())
        val j = call(authed(prefs, "/api/albums").post(body).build())
        return Album(j.getLong("id"), j.getString("name"))
    }

    /** Streams one file from the phone. Returns the server's status: added, duplicate, saved, unsupported or error. */
    fun upload(prefs: Prefs, driveId: Long, cr: ContentResolver, uri: Uri, name: String, mime: String?, lastModified: Long, albumId: Long = 0, onBytes: (Long) -> Unit): Pair<String, String?> {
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
        if (albumId > 0) form.addFormDataPart("albumId", albumId.toString())
        form.addFormDataPart("files", name, file)
        val j = call(authed(prefs, "/api/photos").post(form.build()).build())
        val r = j.getJSONArray("results").getJSONObject(0)
        return r.getString("status") to r.optString("error").takeIf { it.isNotEmpty() }
    }
}
