package com.danielchow.triptools

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.appcompat.app.AppCompatActivity
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")])
class SpeechPlugin(private val host: Activity) : Plugin(host) {
    private val handler = Handler(Looper.getMainLooper())
    private var pending: Invoke? = null
    private var recognizer: SpeechRecognizer? = null
    private var lastId = 0L
    private var stopping = false
    private val noSpeech = "No speech was heard. Try again."
    private val microphoneDenied = "Allow microphone access for Trip Tools in Android settings and try again."

    @Command
    fun recognize(invoke: Invoke) = host.runOnUiThread {
        val id = invoke.getArgs().getLong("id")
        if (id <= lastId) {
            invoke.resolveObject("")
            return@runOnUiThread
        }
        lastId = id
        complete()
        if (!SpeechRecognizer.isRecognitionAvailable(host)) {
            invoke.reject("Enable a speech recognition service in Android settings, or use keyboard dictation.")
            return@runOnUiThread
        }
        pending = invoke
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            startListening(invoke)
        } else {
            requestPermissionForAlias("microphone", invoke, "microphonePermission")
        }
    }

    @PermissionCallback
    fun microphonePermission(invoke: Invoke) = host.runOnUiThread {
        if (pending !== invoke) return@runOnUiThread
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            startListening(invoke)
        } else {
            complete(error = microphoneDenied)
        }
    }

    private fun startListening(invoke: Invoke) {
        try {
            val session = SpeechRecognizer.createSpeechRecognizer(host)
            recognizer = session
            session.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle) {
                    if (pending !== invoke) return
                    val text = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                    if (text.isNullOrBlank()) complete(error = noSpeech) else complete(text)
                }

                override fun onError(error: Int) {
                    if (pending !== invoke) return
                    complete(error = when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> microphoneDenied
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> noSpeech
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                            "Speech recognition is unavailable for this language on your device."
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                            "Android speech recognition couldn’t connect. Try again."
                        SpeechRecognizer.ERROR_AUDIO -> "Android couldn’t access the microphone."
                        else -> "Android couldn’t recognize speech. Try again."
                    })
                }

                override fun onReadyForSpeech(params: Bundle) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle) {}
                override fun onEvent(eventType: Int, params: Bundle) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, invoke.getArgs().getString("locale"))
            session.startListening(intent)
            handler.postDelayed({ if (pending === invoke) stopListening(invoke) }, 20000)
        } catch (_: Exception) {
            complete(error = "Android couldn’t start speech recognition. Try again.")
        }
    }

    @Command
    fun finish(invoke: Invoke) = host.runOnUiThread {
        val args = invoke.getArgs()
        val id = args.getLong("id")
        val session = pending
        if (id > lastId) lastId = id
        if (session?.getArgs()?.getLong("id") == id) {
            if (args.getBoolean("cancel") || recognizer == null) complete()
            else stopListening(session)
        }
        invoke.resolve()
    }

    private fun stopListening(invoke: Invoke) {
        if (stopping) return
        stopping = true
        try {
            recognizer?.stopListening()
            handler.postDelayed({ if (pending === invoke) complete(error = noSpeech) }, 4000)
        } catch (_: Exception) {
            complete(error = "Android couldn’t finish speech recognition. Try again.")
        }
    }

    override fun onStop(activity: AppCompatActivity) {
        if (recognizer != null) complete()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        complete()
    }

    private fun complete(text: String = "", error: String? = null) {
        val invoke = pending
        pending = null
        stopping = false
        handler.removeCallbacksAndMessages(null)
        recognizer?.destroy()
        recognizer = null
        if (error == null) invoke?.resolveObject(text) else invoke?.reject(error)
    }
}
