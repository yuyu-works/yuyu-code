package com.anzhiyu.yuyucode.android.app

import android.content.Context
import java.io.File

/** Where the server in use keeps what may be deleted at any time, kept in sync by [AppModel]. */
internal object ServerCache {
    @Volatile
    private var root: File? = null

    fun attach(folder: File) {
        root = folder
    }

    fun folder(context: Context): File = root ?: context.cacheDir
}

/**
 * The folder for copies of a computer's files. It belongs to the server in use and goes with it, so
 * only what belongs to no server is kept in [Context.getCacheDir].
 */
internal val Context.serverCacheDir: File
    // Android may have deleted it to free some space.
    get() = ServerCache.folder(this).apply { mkdirs() }
