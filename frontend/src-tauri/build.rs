fn main() {
    if matches!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("macos" | "ios")
    ) {
        println!("cargo:rerun-if-changed=src/apple_speech.m");
        for framework in ["Foundation", "AVFoundation"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
            println!("cargo:rustc-link-arg=-Wl,-weak_framework,Speech");
        } else {
            println!("cargo:rustc-link-lib=framework=Speech");
        }
        cc::Build::new()
            .file("src/apple_speech.m")
            .flag("-fobjc-arc")
            .compile("trip_speech");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=src/apple_schedule_export.m");
        println!("cargo:rustc-link-lib=framework=UIKit");
        cc::Build::new()
            .file("src/apple_schedule_export.m")
            .flag("-fobjc-arc")
            .compile("trip_schedule_export");
    }
    tauri_build::build();
}
