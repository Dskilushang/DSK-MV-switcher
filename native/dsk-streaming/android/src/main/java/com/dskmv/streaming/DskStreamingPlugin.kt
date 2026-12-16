package com.dskmv.streaming

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Debug
import android.os.Environment
import android.os.Process
import android.provider.MediaStore
import android.util.Base64
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.OutputStream

@CapacitorPlugin(
    name = "DskStreaming",
    permissions = [
        Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
        Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO])
    ]
)
class DskStreamingPlugin : Plugin() {
    private val videoRecordingLock = Any()
    private var videoRecordingUri: Uri? = null
    private var videoRecordingOutput: OutputStream? = null
    private var videoRecordingFilename: String? = null
    private var videoRecordingBytes: Long = 0L

    private var rendererListener: WebViewListener? = null

    override fun load() {
        super.load()
        DskNativeDiagnostics.install(context)
        DskNativeDiagnostics.append(context, "INFO", "Plugin natif DSK-MV chargé")
    }

    override fun handleOnStart() {
        super.handleOnStart()
        // Capacitor 6 replaces the listener list after plugin.load(), before onStart.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && rendererListener == null) {
            val app = context.applicationContext
            val listener = object : WebViewListener() {
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    DskNativeDiagnostics.append(app, "ERROR", "WebView.onRenderProcessGone " +
                        "didCrash=${detail.didCrash()} rendererPriorityAtExit=${detail.rendererPriorityAtExit()}")
                    // The dead WebView cannot be reused. Do not report recovery or
                    // silently reload a production session; leave handling to the host.
                    return false
                }
            }
            bridge.addWebViewListener(listener)
            rendererListener = listener
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        DskNativeDiagnostics.append(context, "INFO", "Activity.onResume")
    }

    override fun handleOnPause() {
        DskNativeDiagnostics.append(context, "INFO", "Activity.onPause")
        super.handleOnPause()
    }

    override fun handleOnStop() {
        DskNativeDiagnostics.append(context, "INFO", "Activity.onStop finishing=${(context as? Activity)?.isFinishing}")
        super.handleOnStop()
    }

    override fun handleOnDestroy() {
        rendererListener?.let { bridge.removeWebViewListener(it) }
        rendererListener = null
        DskNativeDiagnostics.append(context, "INFO", "Activity.onDestroy changingConfig=${(context as? Activity)?.isChangingConfigurations}")
        super.handleOnDestroy()
    }

    // Read only. Available devices are not proof of the route used by WebView.
    // Never force speakerphone, change Android volume or request another mic.
    private fun audioState(): JSObject {
        val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        fun volume(stream: Int): JSObject = JSObject().apply {
            put("value", manager.getStreamVolume(stream))
            put("max", manager.getStreamMaxVolume(stream))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) put("muted", manager.isStreamMute(stream))
        }
        return JSObject().apply {
            put("recordPermission", ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            put("micMuted", manager.isMicrophoneMute)
            put("mode", manager.mode)
            put("music", volume(AudioManager.STREAM_MUSIC))
            put("voiceCall", volume(AudioManager.STREAM_VOICE_CALL))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val types = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }.distinct()
                put("availableOutputTypes", org.json.JSONArray(types))
            }
        }
    }

    /** Request both runtime permissions from the user gesture that starts CAM1. */
    @PluginMethod
    fun requestCam1Permissions(call: PluginCall) {
        val missing = arrayOf("camera", "microphone").filterNot { alias ->
            getPermissionState(alias) == com.getcapacitor.PermissionState.GRANTED
        }
        if (missing.isEmpty()) {
            call.resolve(cam1PermissionResult())
        } else {
            DskNativeDiagnostics.append(context, "INFO", "Demande runtime CAM1 lancée aliases=${missing.joinToString()}")
            requestPermissionForAliases(missing.toTypedArray(), call, "cam1PermissionCallback")
        }
    }

    @PermissionCallback
    private fun cam1PermissionCallback(call: PluginCall) {
        val result = cam1PermissionResult()
        DskNativeDiagnostics.append(
            context, "INFO",
            "Résultat runtime CAM1 caméra=${getPermissionState("camera")} microphone=${getPermissionState("microphone")}"
        )
        call.resolve(result)
    }

    private fun cam1PermissionResult(): JSObject = JSObject().apply {
        put("cameraGranted", getPermissionState("camera") == com.getcapacitor.PermissionState.GRANTED)
        put("microphoneGranted", getPermissionState("microphone") == com.getcapacitor.PermissionState.GRANTED)
    }

    @PluginMethod
    fun getRuntimeDiagnostics(call: PluginCall) {
        try {
            val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val systemMemory = ActivityManager.MemoryInfo()
            activityManager.getMemoryInfo(systemMemory)

            val processMemory = Debug.MemoryInfo()
            Debug.getMemoryInfo(processMemory)

            val runtime = Runtime.getRuntime()
            val runningServices = try {
                activityManager.getRunningServices(Int.MAX_VALUE)
                    .any { it.service.className == DskStreamingService::class.java.name && it.pid == Process.myPid() }
            } catch (_: Exception) { false }
            val response = JSObject()
                .put("cameraPermission", ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
                .put("microphonePermission", ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
                .put("streamingServiceRunning", runningServices || DskStreamingService.isRunning)
                .put("pid", Process.myPid())
                .put("processName", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) Application.getProcessName() else context.packageName)
                .put("processObservedAt", DskNativeDiagnostics.observedAt)
                .put("previousPid", DskNativeDiagnostics.previousPid)
                .put("previousObservedAt", DskNativeDiagnostics.previousObservedAt)
                .put("sdkInt", Build.VERSION.SDK_INT)
                .put("processPssKb", processMemory.totalPss)
                .put("dalvikPssKb", processMemory.dalvikPss)
                .put("nativePssKb", processMemory.nativePss)
                .put("otherPssKb", processMemory.otherPss)
                .put("privateDirtyKb", processMemory.totalPrivateDirty)
                .put("javaHeapUsedBytes", runtime.totalMemory() - runtime.freeMemory())
                .put("javaHeapTotalBytes", runtime.totalMemory())
                .put("javaHeapMaxBytes", runtime.maxMemory())
                .put("systemTotalMemoryBytes", systemMemory.totalMem)
                .put("systemAvailableMemoryBytes", systemMemory.availMem)
                .put("systemLowMemory", systemMemory.lowMemory)
                .put("systemThresholdBytes", systemMemory.threshold)
            try {
                response.put("audio", audioState())
            } catch (_: RuntimeException) {
                // A vendor restriction on audio queries must not break process diagnostics.
                response.put("audioReadFailed", true)
            }
            val historicalExits = org.json.JSONArray()
            val exitInfoAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            if (exitInfoAvailable) {
                try {
                    val exits = activityManager.getHistoricalProcessExitReasons(context.packageName, 0, 8)
                    exits.forEach { exit ->
                        val exitTrace = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) readExitTrace(exit) else ""
                        val reasonLabel = when (exit.reason) {
                            ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
                            ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
                            ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
                            ApplicationExitInfo.REASON_CRASH -> "JAVA_CRASH"
                            ApplicationExitInfo.REASON_CRASH_NATIVE -> "NATIVE_CRASH"
                            ApplicationExitInfo.REASON_ANR -> "ANR"
                            ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
                            ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
                            ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
                            ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
                            ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
                            ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
                            ApplicationExitInfo.REASON_FREEZER -> "FREEZER"
                            ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE -> "PACKAGE_STATE_CHANGE"
                            ApplicationExitInfo.REASON_PACKAGE_UPDATED -> "PACKAGE_UPDATED"
                            ApplicationExitInfo.REASON_UNKNOWN -> "UNKNOWN"
                            else -> "OTHER"
                        }
                        historicalExits.put(
                            org.json.JSONObject()
                                .put("timestamp", exit.timestamp)
                                .put("pid", exit.pid)
                                .put("processName", exit.processName)
                                .put("reasonCode", exit.reason)
                                .put("reason", reasonLabel)
                                .put("status", exit.status)
                                .put("importance", exit.importance)
                                .put("pssKb", exit.pss)
                                .put("rssKb", exit.rss)
                                .put("description", exit.description ?: "")
                                .put("traceAvailable", exitTrace.isNotBlank())
                                .put("stackTrace", exitTrace)
                        )
                    }
                } catch (exitError: Exception) {
                    response.put("historicalProcessExitReadFailed", true)
                    DskNativeDiagnostics.append(context, "WARNING", "Lecture d’ApplicationExitInfo impossible", exitError)
                }
            }
            response.put("historicalProcessExitInfoAvailable", exitInfoAvailable)
            response.put("historicalProcessExits", historicalExits)
            call.resolve(response)
        } catch (error: Exception) {
            DskNativeDiagnostics.append(context, "ERROR", "Lecture de la mémoire Android impossible", error)
            call.reject("Impossible de mesurer la mémoire du processus Android.", error)
        }
    }

    /** Read Android's tombstone/ANR trace for one historical exit, bounded to 24 KiB. */
    private fun readExitTrace(exit: ApplicationExitInfo): String {
        return try {
            exit.traceInputStream?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(2048)
                var remaining = 24 * 1024
                while (remaining > 0) {
                    val count = input.read(buffer, 0, minOf(buffer.size, remaining))
                    if (count <= 0) break
                    output.write(buffer, 0, count)
                    remaining -= count
                }
                String(output.toByteArray(), Charsets.UTF_8)
            } ?: ""
        } catch (error: Exception) {
            DskNativeDiagnostics.append(context, "WARNING", "Lecture de la stack trace Android impossible", error)
            ""
        }
    }

    @PluginMethod
    fun saveDiagnosticsReport(call: PluginCall) {
        val filename = call.getString("filename")?.replace(Regex("[^A-Za-z0-9._-]"), "_")
            ?.take(100)?.takeIf { it.endsWith(".json") } ?: "DSK-MV-diagnostics.json"
        val content = call.getString("content")
        if (content.isNullOrBlank()) {
            call.reject("Le rapport de diagnostic est vide.")
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("L’export direct vers Téléchargements nécessite Android 10 ou supérieur.")
            return
        }
        try {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/json")
                put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/DSK-MV")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Android n’a pas créé le fichier dans Téléchargements.")
            try {
                val stream: OutputStream = resolver.openOutputStream(uri)
                    ?: throw IllegalStateException("Impossible d’ouvrir le fichier de rapport.")
                stream.use { it.write(content.toByteArray(Charsets.UTF_8)) }
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (error: Exception) {
                resolver.delete(uri, null, null)
                throw error
            }
            call.resolve(JSObject().put("saved", true).put("uri", uri.toString()).put("filename", filename))
        } catch (error: Exception) {
            call.reject("Échec de l’enregistrement du rapport JSON dans Téléchargements/DSK-MV.", error)
        }
    }

    /**
     * Creates a pending MediaStore video and keeps its output stream open.
     * MediaRecorder chunks are appended incrementally to avoid holding the full
     * recording (or a full-file base64 copy) in the WebView heap.
     */
    @PluginMethod
    fun beginVideoRecording(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("La sauvegarde vidéo native nécessite Android 10 ou supérieur.")
            return
        }
        val filename = call.getString("filename")
            ?.replace(Regex("[^A-Za-z0-9._-]"), "_")
            ?.take(100)
            ?.takeIf { it.endsWith(".webm", ignoreCase = true) }
            ?: "DSK-MV-${System.currentTimeMillis()}.webm"
        val mimeType = call.getString("mimeType")
            ?.takeIf { it.startsWith("video/webm", ignoreCase = true) }
            ?: "video/webm"

        Thread({
            var createdUri: Uri? = null
            try {
                synchronized(videoRecordingLock) {
                    if (videoRecordingOutput != null || videoRecordingUri != null) {
                        throw IllegalStateException("Un enregistrement REC natif est déjà en cours.")
                    }
                }
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                    put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/DSK-MV")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                createdUri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("Android n’a pas créé le fichier vidéo dans Movies/DSK-MV.")
                val output = resolver.openOutputStream(createdUri, "w")
                    ?: throw IllegalStateException("Impossible d’ouvrir le fichier vidéo MediaStore.")
                synchronized(videoRecordingLock) {
                    videoRecordingUri = createdUri
                    videoRecordingOutput = output
                    videoRecordingFilename = filename
                    videoRecordingBytes = 0L
                }
                DskNativeDiagnostics.append(context, "INFO", "Fichier REC MediaStore préparé : $filename")
                call.resolve(JSObject().put("started", true).put("filename", filename))
            } catch (error: Exception) {
                createdUri?.let { context.contentResolver.delete(it, null, null) }
                DskNativeDiagnostics.append(context, "ERROR", "Préparation du fichier REC impossible", error)
                call.reject("Impossible de préparer le fichier REC dans Movies/DSK-MV.", error)
            }
        }, "DSK-REC-Begin").start()
    }

    @PluginMethod
    fun appendVideoRecordingChunk(call: PluginCall) {
        val encoded = call.getString("base64")
        if (encoded.isNullOrEmpty()) {
            call.reject("Le bloc vidéo REC est vide.")
            return
        }
        Thread({
            try {
                val bytes = Base64.decode(encoded, Base64.DEFAULT)
                if (bytes.isEmpty()) throw IllegalArgumentException("Le bloc vidéo décodé est vide.")
                synchronized(videoRecordingLock) {
                    val output = videoRecordingOutput
                        ?: throw IllegalStateException("Aucun fichier REC natif ouvert.")
                    output.write(bytes)
                    videoRecordingBytes += bytes.size
                }
                call.resolve(JSObject().put("written", bytes.size))
            } catch (error: Exception) {
                DskNativeDiagnostics.append(context, "ERROR", "Écriture d’un bloc REC impossible", error)
                call.reject("Échec d’écriture d’un bloc vidéo REC.", error)
            }
        }, "DSK-REC-Append").start()
    }

    @PluginMethod
    fun finishVideoRecording(call: PluginCall) {
        Thread({
            var uri: Uri? = null
            var filename = "DSK-MV-recording.webm"
            var bytesWritten = 0L
            try {
                synchronized(videoRecordingLock) {
                    uri = videoRecordingUri ?: throw IllegalStateException("Aucun fichier REC à finaliser.")
                    filename = videoRecordingFilename ?: filename
                    bytesWritten = videoRecordingBytes
                    val output = videoRecordingOutput ?: throw IllegalStateException("Flux de sortie REC indisponible.")
                    output.flush()
                    output.close()
                    videoRecordingOutput = null
                    videoRecordingUri = null
                    videoRecordingFilename = null
                    videoRecordingBytes = 0L
                }

                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                val resolver = context.contentResolver
                val updated = resolver.update(uri!!, values, null, null)
                if (updated <= 0) throw IllegalStateException("Android n’a pas publié le fichier REC dans MediaStore.")

                var persistedBytes = 0L
                resolver.query(uri!!, arrayOf(MediaStore.MediaColumns.SIZE), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val index = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
                        if (index >= 0) persistedBytes = cursor.getLong(index)
                    }
                }
                if (persistedBytes <= 0L || bytesWritten <= 0L) {
                    throw IllegalStateException("Le fichier REC publié est vide ou sa taille n’a pas pu être vérifiée.")
                }

                DskNativeDiagnostics.append(context, "INFO", "Fichier REC sauvegardé : $filename ($persistedBytes octets)")
                call.resolve(
                    JSObject()
                        .put("saved", true)
                        .put("uri", uri.toString())
                        .put("filename", filename)
                        .put("bytes", persistedBytes)
                )
            } catch (error: Exception) {
                uri?.let { context.contentResolver.delete(it, null, null) }
                synchronized(videoRecordingLock) {
                    try { videoRecordingOutput?.close() } catch (_: Exception) {}
                    videoRecordingOutput = null
                    videoRecordingUri = null
                    videoRecordingFilename = null
                    videoRecordingBytes = 0L
                }
                DskNativeDiagnostics.append(context, "ERROR", "Finalisation du fichier REC impossible", error)
                call.reject("Échec de finalisation du fichier REC dans Movies/DSK-MV.", error)
            }
        }, "DSK-REC-Finish").start()
    }

    @PluginMethod
    fun abortVideoRecording(call: PluginCall) {
        Thread({
            var uri: Uri? = null
            try {
                synchronized(videoRecordingLock) {
                    uri = videoRecordingUri
                    try { videoRecordingOutput?.close() } catch (_: Exception) {}
                    videoRecordingOutput = null
                    videoRecordingUri = null
                    videoRecordingFilename = null
                    videoRecordingBytes = 0L
                }
                uri?.let { context.contentResolver.delete(it, null, null) }
                DskNativeDiagnostics.append(context, "WARNING", "Fichier REC temporaire annulé")
                call.resolve(JSObject().put("aborted", true))
            } catch (error: Exception) {
                DskNativeDiagnostics.append(context, "ERROR", "Nettoyage du fichier REC temporaire impossible", error)
                call.reject("Impossible de supprimer le fichier REC temporaire.", error)
            }
        }, "DSK-REC-Abort").start()
    }

    @PluginMethod
    fun getNativeCrashLog(call: PluginCall) {
        try {
            call.resolve(JSObject().put("content", DskNativeDiagnostics.read(context)))
        } catch (error: Exception) {
            call.reject("Lecture du journal natif impossible", error)
        }
    }

    @PluginMethod
    fun clearNativeCrashLog(call: PluginCall) {
        try {
            if (DskNativeDiagnostics.clear(context)) call.resolve(JSObject().put("cleared", true))
            else call.reject("Effacement du journal natif impossible")
        } catch (error: Exception) {
            call.reject("Effacement du journal natif impossible", error)
        }
    }
    @PluginMethod
    fun startBackgroundService(call: PluginCall) {
        val title = call.getString("title") ?: DskStreamingService.DEFAULT_TITLE
        val text = call.getString("text") ?: DskStreamingService.DEFAULT_TEXT
        val cameraActive = call.getBoolean("cameraActive") ?: false
        val mediaPlaybackActive = call.getBoolean("mediaPlaybackActive") ?: false
        val liveActive = call.getBoolean("liveActive") ?: false
        val cameraGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val microphoneGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (cameraActive && !cameraGranted) {
            DskNativeDiagnostics.append(context, "WARNING", "Service caméra refusé : permission CAMERA absente")
            call.resolve(JSObject().put("started", false).put("cameraPermission", false).put("microphonePermission", microphoneGranted))
            return
        }
        val intent = Intent(context, DskStreamingService::class.java).apply {
            putExtra(DskStreamingService.EXTRA_TITLE, title)
            putExtra(DskStreamingService.EXTRA_TEXT, text)
            putExtra(DskStreamingService.EXTRA_CAMERA_ACTIVE, cameraActive)
            putExtra(DskStreamingService.EXTRA_MEDIA_PLAYBACK_ACTIVE, mediaPlaybackActive)
            putExtra(DskStreamingService.EXTRA_LIVE_ACTIVE, liveActive)
        }

        try {
            if (DskStreamingService.isRunning) {
                context.startService(intent)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
            call.resolve(JSObject().put("started", true).put("cameraPermission", cameraGranted).put("microphonePermission", microphoneGranted))
        } catch (error: Exception) {
            DskNativeDiagnostics.append(context, "ERROR", "Refus du démarrage/mise à jour du service LIVE", error)
            call.reject("Impossible de démarrer le service de production Android", error)
        }
    }

    @PluginMethod
    fun stopBackgroundService(call: PluginCall) {
        try {
            context.stopService(Intent(context, DskStreamingService::class.java))
            call.resolve(JSObject().put("stopped", true))
        } catch (error: Exception) {
            call.reject("Impossible d'arrêter le service LIVE", error)
        }
    }

    @PluginMethod
    fun getBackgroundServiceStatus(call: PluginCall) {
        call.resolve(JSObject().put("running", DskStreamingService.isRunning))
    }

    /**
     * Checks H.264 Surface-input encoder availability without starting a stream.
     * The probe runs off the UI thread because codec discovery/configuration can block.
     */
    @PluginMethod
    fun probeH264SurfaceEncoder(call: PluginCall) {
        val width = call.getInt("width") ?: 1280
        val height = call.getInt("height") ?: 720
        val frameRate = call.getInt("frameRate") ?: 30
        val bitRate = call.getInt("bitRate") ?: 4_000_000

        if (width !in 320..3840 || height !in 240..2160 ||
            frameRate !in 1..60 || bitRate !in 100_000..30_000_000
        ) {
            call.reject("Paramètres encodeur hors limites.")
            return
        }

        Thread({
            try {
                val result = DskVideoEncoderProbe.run(width, height, frameRate, bitRate)
                val response = JSObject().apply {
                    put("supported", result.supported)
                    put("codecName", result.codecName)
                    put("hardwareAccelerated", result.hardwareAccelerated)
                    put("width", result.width)
                    put("height", result.height)
                    put("frameRate", result.frameRate)
                    put("inputSurfaceCreated", result.inputSurfaceCreated)
                    put("encodedFrameCount", result.encodedFrameCount)
                    put("encodedBytes", result.encodedBytes)
                    put("outputMimeType", result.outputMimeType)
                    put("detail", result.detail)
                }
                call.resolve(response)
            } catch (error: Exception) {
                call.reject("Échec du diagnostic de l'encodeur H.264.", error)
            }
        }, "DSK-H264-Encoder-Probe").start()
    }
}
