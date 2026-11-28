package app.picturd

import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.core.content.ContextCompat

data class MediaItem(
    val id: Long, val uri: Uri, val name: String, val mime: String?, val size: Long,
    /** seconds, from MediaStore */
    val modified: Long, val takenMs: Long, val bucket: String, val video: Boolean,
)

/** Reads the phone's photos and videos from MediaStore. */
object MediaScan {
    private val FILES: Uri = MediaStore.Files.getContentUri("external")

    fun hasPermission(context: Context): Boolean {
        val perms = if (Build.VERSION.SDK_INT >= 33) listOf(android.Manifest.permission.READ_MEDIA_IMAGES)
        else listOf(android.Manifest.permission.READ_EXTERNAL_STORAGE)
        val full = perms.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
        // Android 14 "Allow limited access": only the photos the person picked.
        val partial = Build.VERSION.SDK_INT >= 34 && ContextCompat.checkSelfPermission(context, android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
        return full || partial
    }

    fun permissionsToAsk(): Array<String> = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(android.Manifest.permission.READ_MEDIA_IMAGES, android.Manifest.permission.READ_MEDIA_VIDEO, android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, android.Manifest.permission.ACCESS_MEDIA_LOCATION, android.Manifest.permission.POST_NOTIFICATIONS)
        Build.VERSION.SDK_INT >= 33 -> arrayOf(android.Manifest.permission.READ_MEDIA_IMAGES, android.Manifest.permission.READ_MEDIA_VIDEO, android.Manifest.permission.ACCESS_MEDIA_LOCATION, android.Manifest.permission.POST_NOTIFICATIONS)
        Build.VERSION.SDK_INT >= 29 -> arrayOf(android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.ACCESS_MEDIA_LOCATION)
        else -> arrayOf(android.Manifest.permission.READ_EXTERNAL_STORAGE)
    }

    private fun selection(videos: Boolean): Pair<String, Array<String>> {
        val types = if (videos) "(${MediaStore.Files.FileColumns.MEDIA_TYPE} IN (?, ?))" else "(${MediaStore.Files.FileColumns.MEDIA_TYPE} = ?)"
        val args = if (videos) arrayOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE.toString(), MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO.toString())
        else arrayOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE.toString())
        val pending = if (Build.VERSION.SDK_INT >= 29) " AND ${MediaStore.MediaColumns.IS_PENDING} = 0" else ""
        return "$types$pending" to args
    }

    /** Folder name -> number of photos and videos in it, biggest first. */
    fun folders(context: Context): List<Pair<String, Int>> {
        val counts = HashMap<String, Int>()
        val (sel, args) = selection(true)
        context.contentResolver.query(FILES, arrayOf(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME), sel, args, null)?.use { c ->
            while (c.moveToNext()) {
                val b = c.getString(0) ?: continue
                counts[b] = (counts[b] ?: 0) + 1
            }
        }
        return counts.entries.sortedByDescending { it.value }.map { it.key to it.value }
    }

    /** The items to back up, oldest first. */
    fun items(context: Context, folders: Set<String>, videos: Boolean, sinceSec: Long): List<MediaItem> {
        val out = ArrayList<MediaItem>()
        val (sel0, args0) = selection(videos)
        var sel = sel0
        val args = args0.toMutableList()
        if (sinceSec > 0) { sel += " AND ${MediaStore.MediaColumns.DATE_ADDED} >= ?"; args += sinceSec.toString() }
        val cols = arrayOf(
            MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.DATE_TAKEN,
            MediaStore.MediaColumns.BUCKET_DISPLAY_NAME, MediaStore.Files.FileColumns.MEDIA_TYPE,
        )
        val locationOk = Build.VERSION.SDK_INT >= 29 &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED
        context.contentResolver.query(FILES, cols, sel, args.toTypedArray(), "${MediaStore.MediaColumns.DATE_ADDED} ASC")?.use { c ->
            while (c.moveToNext()) {
                val bucket = c.getString(6) ?: ""
                if (folders.isNotEmpty() && bucket !in folders) continue
                val id = c.getLong(0)
                val video = c.getInt(7) == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
                var uri = ContentUris.withAppendedId(if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
                // Without this Android strips the GPS location out of the photo we read.
                if (!video && locationOk) uri = try { MediaStore.setRequireOriginal(uri) } catch (e: Exception) { uri }
                val modified = c.getLong(4)
                val taken = if (c.isNull(5)) 0L else c.getLong(5)
                out += MediaItem(
                    id = id, uri = uri, name = c.getString(1) ?: "item-$id", mime = c.getString(2), size = c.getLong(3),
                    modified = modified, takenMs = if (taken > 0) taken else modified * 1000, bucket = bucket, video = video,
                )
            }
        }
        return out
    }
}
