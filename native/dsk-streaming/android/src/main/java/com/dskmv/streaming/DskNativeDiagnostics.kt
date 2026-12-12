package com.dskmv.streaming

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.os.Process
import java.io.File
import java.io.RandomAccessFile
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.system.exitProcess

internal object DskNativeDiagnostics {
    private const val FILE_NAME = "dsk-native-diagnostics.log"
    private const val PREVIOUS_FILE_NAME = "$FILE_NAME.previous"
    private const val MAX_LOG_BYTES = 120_000L
    private val lock = Any()
    private var installed = false
    val observedAt = System.currentTimeMillis()
    var previousPid = 0
        private set
    var previousObservedAt = 0L
        private set

    // Capacitor reloads the plugin on Activity recreation. A process-wide handler
    // must never capture a plugin, its Bridge, the Activity or the WebView.
    @Synchronized
    fun install(context: Context) {
        if (installed) return
        installed = true
        val app = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                append(app, "FATAL", "Exception non interceptée sur le thread ${thread.name}", error)
            } finally {
                if (previous != null) {
                    previous.uncaughtException(thread, error)
                } else {
                    Process.killProcess(Process.myPid())
                    exitProcess(10)
                }
            }
        }

        // Keep the last host process independently of the rolling WebView log.
        try {
            val prefs = app.getSharedPreferences("dsk-runtime", Context.MODE_PRIVATE)
            previousPid = prefs.getInt("pid", 0)
            previousObservedAt = prefs.getLong("observedAt", 0L)
            prefs.edit().putInt("pid", Process.myPid()).putLong("observedAt", observedAt).apply()
        } catch (error: Exception) {
            append(app, "WARNING", "Historique du processus indisponible", error)
        }

        // The LIVE foreground service is not necessarily running during mixing.
        app.registerComponentCallbacks(object : ComponentCallbacks2 {
            override fun onConfigurationChanged(newConfig: Configuration) = Unit
            override fun onLowMemory() = append(app, "WARNING", "Application.onLowMemory")
            override fun onTrimMemory(level: Int) = append(app, "INFO", "Application.onTrimMemory level=$level")
        })
    }

    fun append(context: Context, level: String, message: String, error: Throwable? = null) {
        synchronized(lock) {
            try {
                val file = File(context.filesDir, FILE_NAME)
                // Rotate by renaming, never read the old log during a crash/low-memory callback.
                if (file.length() >= MAX_LOG_BYTES) file.renameTo(File(context.filesDir, PREVIOUS_FILE_NAME))
                val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US).format(Date())
                val stack = error?.stackTraceToString()?.take(24_000)
                file.appendText(buildString {
                    append(timestamp).append(" [").append(level).append("] pid=").append(Process.myPid())
                    append(' ').append(message).append('\n')
                    if (stack != null) append(stack).append('\n')
                    append("---\n")
                })
            } catch (_: Throwable) {
                // Diagnostics must never cause or worsen an application failure.
            }
        }
    }

    private fun tail(file: File, limit: Long): String = RandomAccessFile(file, "r").use { input ->
        val start = (input.length() - limit).coerceAtLeast(0L)
        input.seek(start)
        val bytes = ByteArray((input.length() - start).toInt())
        input.readFully(bytes)
        val text = String(bytes, Charsets.UTF_8)
        if (start == 0L) text else text.substringAfter('\n')
    }

    fun read(context: Context): String = synchronized(lock) {
        val file = File(context.filesDir, FILE_NAME)
        val previous = File(context.filesDir, PREVIOUS_FILE_NAME)
        val remaining = MAX_LOG_BYTES - file.length()
        val prefix = if (remaining > 0 && previous.exists()) tail(previous, remaining) else ""
        prefix + if (file.exists()) tail(file, MAX_LOG_BYTES) else ""
    }

    fun clear(context: Context): Boolean = synchronized(lock) {
        val file = File(context.filesDir, FILE_NAME)
        val previous = File(context.filesDir, PREVIOUS_FILE_NAME)
        (!previous.exists() || previous.delete()) && (!file.exists() || file.delete())
    }
}
