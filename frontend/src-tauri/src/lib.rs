mod schedule_export;
mod speech;

#[tauri::command]
fn app_update_platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(any(target_os = "windows", target_os = "macos")) {
        "desktop"
    } else {
        "unsupported"
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            app_update_platform,
            schedule_export::native_schedule_export_available,
            schedule_export::save_schedule_file,
            speech::native_speech_available,
            speech::recognize_native_speech,
            speech::finish_native_speech
        ])
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                app.handle().plugin(tauri_plugin_opener::init())?;
                app.handle().plugin(speech::android_plugin())?;
                app.handle().plugin(schedule_export::android_plugin())?;
            }
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
