package app.picturd

import android.app.Application

class PicturdApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Backup.channels(this)
        Uploads.channel(this)
    }
}
