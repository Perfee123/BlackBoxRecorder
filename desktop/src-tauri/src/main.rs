#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod commands;
mod discovery;
mod tray;
use tauri::Manager;
use tauri_plugin_window_state::StateFlags;
fn main() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(commands::Workspace::default())
        .setup(|app| {
            tray::install(app)?;
            Ok(())
        })
        .on_window_event(tray::close)
        .invoke_handler(tauri::generate_handler![commands::workspace])
        .run(tauri::generate_context!());
    if let Err(err) = result {
        let reason = match err {
            tauri::Error::Runtime(_) => {
                "The window or WebView2 runtime could not initialize. Repair Microsoft Edge WebView2 Runtime and reopen the app."
            }
            tauri::Error::AssetNotFound(_) => {
                "The bundled interface is missing. Reinstall using the BlackBox Recorder setup file."
            }
            tauri::Error::PluginInitialization(_, _) => {
                "A desktop integration could not initialize. Close any other recorder window and retry."
            }
            tauri::Error::Setup(_) => {
                "The system tray could not initialize. Check that the Windows desktop is available."
            }
            _ => {
                "Desktop initialization failed. Run bbr doctor with the same recording directory to check local storage."
            }
        };
        let dir = std::env::var_os("BLACKBOX_DATA_DIR")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("LOCALAPPDATA")
                    .map(|p| std::path::PathBuf::from(p).join("BlackBoxRecorder"))
            });
        if let Some(dir) = dir
            && std::fs::create_dir_all(&dir).is_ok()
        {
            use std::io::Write;
            if let Ok(mut file) = std::fs::File::create_new(dir.join("startup.log")) {
                let _ = writeln!(file, "{reason}");
            }
        }
        rfd::MessageDialog::new()
            .set_title("BlackBox Recorder")
            .set_description(reason)
            .set_level(rfd::MessageLevel::Error)
            .show();
        std::process::exit(1);
    }
}
