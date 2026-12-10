#[tauri::command]
pub fn native_schedule_export_available() -> bool {
    cfg!(mobile)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn save_schedule_file(
    app: tauri::AppHandle,
    filename: String,
    encoded: String,
) -> Result<(), String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use tauri::Manager;

    static EXPORT: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
    let _export = EXPORT
        .try_lock()
        .map_err(|_| "Finish the open save dialog first.")?;
    let mime = if filename.ends_with(".pdf") {
        "application/pdf"
    } else if filename.ends_with(".csv") {
        "text/csv"
    } else {
        return Err("Only PDF and CSV exports are supported.".into());
    };
    if filename.contains(['/', '\\', ':']) || filename.chars().any(char::is_control) {
        return Err("Invalid export filename.".into());
    }

    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid export contents.")?;
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let staging = tempfile::tempdir_in(cache).map_err(|e| e.to_string())?;
    let file = staging.path().join(filename);
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;

    #[cfg(target_os = "android")]
    return app
        .state::<AndroidExport>()
        .0
        .run_mobile_plugin_async("save", serde_json::json!({ "file": file, "mime": mime }))
        .await
        .map_err(|error| error.to_string());

    #[cfg(target_os = "ios")]
    {
        let _ = mime;
        apple::save(&file).await
    }
}

#[cfg(target_os = "android")]
struct AndroidExport(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(not(mobile))]
#[tauri::command]
pub fn save_schedule_file() -> Result<(), String> {
    Err("Use the browser download on this platform.".into())
}

#[cfg(target_os = "android")]
pub fn android_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::new("schedule-export")
        .setup(|app, api| {
            app.manage(AndroidExport(api.register_android_plugin(
                "com.danielchow.triptools",
                "ScheduleExportPlugin",
            )?));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "ios")]
mod apple {
    use std::ffi::{CString, c_char, c_void};
    use std::path::Path;
    use tauri::async_runtime::{Sender, channel};

    unsafe extern "C" {
        fn trip_export_schedule(
            path: *const c_char,
            context: *mut c_void,
            complete: extern "C" fn(*mut c_void, bool),
        );
    }

    extern "C" fn complete(context: *mut c_void, success: bool) {
        let sender = unsafe { Box::from_raw(context.cast::<Sender<bool>>()) };
        let _ = sender.try_send(success);
    }

    pub async fn save(path: &Path) -> Result<(), String> {
        let path = CString::new(path.as_os_str().as_encoded_bytes())
            .map_err(|_| "Invalid export path.")?;
        let (sender, mut receiver) = channel(1);
        unsafe {
            trip_export_schedule(
                path.as_ptr(),
                Box::into_raw(Box::new(sender)).cast(),
                complete,
            );
        }
        match receiver.recv().await {
            Some(true) => Ok(()),
            _ => Err("Could not open the system save dialog.".into()),
        }
    }
}
