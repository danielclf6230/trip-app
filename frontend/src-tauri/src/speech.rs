#[tauri::command]
pub fn native_speech_available() -> bool {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    return apple::available();
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    return cfg!(target_os = "android");
}

#[tauri::command]
pub async fn recognize_native_speech(
    _app: tauri::AppHandle,
    id: u64,
    locale: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        _app.state::<tauri::plugin::PluginHandle<tauri::Wry>>()
            .run_mobile_plugin_async(
                "recognize",
                serde_json::json!({ "id": id, "locale": locale }),
            )
            .await
            .map_err(|error| error.to_string())
    }
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        apple::recognize(id, locale).await
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos")))]
    {
        let _ = (id, locale);
        Err("Native speech recognition is unavailable on this device.".into())
    }
}

#[tauri::command]
pub async fn finish_native_speech(
    _app: tauri::AppHandle,
    id: u64,
    cancel: bool,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        _app.state::<tauri::plugin::PluginHandle<tauri::Wry>>()
            .run_mobile_plugin_async("finish", serde_json::json!({ "id": id, "cancel": cancel }))
            .await
            .map_err(|error| error.to_string())
    }
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        apple::finish(id, cancel);
        Ok(())
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos")))]
    {
        let _ = (id, cancel);
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub fn android_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::new("trip-speech")
        .setup(|app, api| {
            app.manage(api.register_android_plugin("com.danielchow.triptools", "SpeechPlugin")?);
            Ok(())
        })
        .build()
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple {
    use std::ffi::{CStr, CString, c_char, c_void};
    use tauri::async_runtime::{Sender, channel};

    type SpeechResult = Result<String, String>;

    unsafe extern "C" {
        fn trip_speech_available() -> bool;
        fn trip_recognize_speech(
            id: u64,
            locale: *const c_char,
            context: *mut c_void,
            completion: extern "C" fn(*mut c_void, *const c_char, *const c_char),
        );
        fn trip_finish_speech(id: u64, cancel: bool);
    }

    pub fn available() -> bool {
        unsafe { trip_speech_available() }
    }

    extern "C" fn complete(context: *mut c_void, text: *const c_char, error: *const c_char) {
        // The native code calls this once. Its strings are valid for this call.
        let sender = unsafe { Box::from_raw(context.cast::<Sender<SpeechResult>>()) };
        let result = if error.is_null() {
            Ok(unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned())
        } else {
            Err(unsafe { CStr::from_ptr(error) }
                .to_string_lossy()
                .into_owned())
        };
        let _ = sender.try_send(result);
    }

    pub async fn recognize(id: u64, locale: String) -> SpeechResult {
        let locale = CString::new(locale).map_err(|_| "Invalid speech language.")?;
        let (sender, mut receiver) = channel(1);
        unsafe {
            trip_recognize_speech(
                id,
                locale.as_ptr(),
                Box::into_raw(Box::new(sender)).cast(),
                complete,
            );
        }
        receiver
            .recv()
            .await
            .ok_or_else(|| "Speech recognition ended unexpectedly.".to_owned())?
    }

    pub fn finish(id: u64, cancel: bool) {
        unsafe { trip_finish_speech(id, cancel) }
    }
}
