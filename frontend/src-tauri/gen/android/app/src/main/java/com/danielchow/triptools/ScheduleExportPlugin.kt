package com.danielchow.triptools

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException

@TauriPlugin
class ScheduleExportPlugin(private val host: Activity) : Plugin(host) {
    @Command
    fun save(invoke: Invoke) = host.runOnUiThread {
        val args = invoke.getArgs()
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = args.getString("mime")
            putExtra(Intent.EXTRA_TITLE, File(args.getString("file")).name)
        }
        try {
            startActivityForResult(invoke, intent, "copyExport")
        } catch (_: Exception) {
            invoke.reject("Could not open the system save dialog.")
        }
    }

    @ActivityCallback
    fun copyExport(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_CANCELED) {
            invoke.resolve()
            return
        }
        val destination = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || destination == null) {
            invoke.reject("The system did not return a save location.")
            return
        }
        Thread {
            try {
                val source = File(invoke.getArgs().getString("file"))
                val output = host.contentResolver.openOutputStream(destination, "wt")
                    ?: throw IOException("The selected file could not be opened.")
                output.use { stream -> source.inputStream().use { it.copyTo(stream) } }
                invoke.resolve()
            } catch (_: Exception) {
                invoke.reject("Could not write the export to the selected location.")
            }
        }.start()
    }
}
