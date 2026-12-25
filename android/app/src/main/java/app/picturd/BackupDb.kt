package app.picturd

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * Which phone items are already backed up, per target ("drive:3" or "library").
 * A changed file (new size or date) counts as new.
 */
class BackupDb(context: Context) : SQLiteOpenHelper(context, "backup.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE done (target TEXT NOT NULL, media_id INTEGER NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (target, media_id))")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

    /** media_id -> "size:modified" for everything already handled for this target. */
    fun doneKeys(target: String): Map<Long, String> {
        val out = HashMap<Long, String>()
        readableDatabase.rawQuery("SELECT media_id, size, modified FROM done WHERE target = ?", arrayOf(target)).use { c ->
            while (c.moveToNext()) out[c.getLong(0)] = "${c.getLong(1)}:${c.getLong(2)}"
        }
        return out
    }

    fun markDone(target: String, item: MediaItem, status: String) {
        val v = ContentValues().apply {
            put("target", target); put("media_id", item.id); put("size", item.size); put("modified", item.modified)
            put("status", status); put("at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("done", null, v, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun count(target: String): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM done WHERE target = ?", arrayOf(target)).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    fun forget() { writableDatabase.delete("done", null, null) }

    /** Forget the items the server refused (like HEIC before Picturd 0.16), so they are tried again. Returns how many. */
    fun forgetRefused(): Int = writableDatabase.delete("done", "status = ?", arrayOf("unsupported"))
}
