package com.aeroshutter.storage

import android.content.Context
import java.io.File

/**
 * Returns the unified application Photos directory.
 * Falls back to context.filesDir/Photos if external files directory is not available.
 */
fun photosDir(context: Context): File {
    val dir = File(context.getExternalFilesDir(null) ?: context.filesDir, "Photos")
    if (!dir.exists()) {
        dir.mkdirs()
    }
    return dir
}
