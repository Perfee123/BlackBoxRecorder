use crate::commands::Workspace;
use std::sync::atomic::Ordering;
use tauri::{
    AppHandle, Manager,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_notification::NotificationExt;

pub fn install(app: &mut tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open BlackBox Recorder", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", "Stop desktop recording", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Stop and quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &stop, &quit])?;
    app.manage(stop);
    TrayIconBuilder::with_id("recorder")
        .icon(
            app.default_window_icon()
                .ok_or_else(|| std::io::Error::other("Missing tray icon"))?
                .clone(),
        )
        .tooltip("BlackBox Recorder · Idle")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "stop" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some((_, stop)) = app.state::<Workspace>().owned.lock().await.as_ref() {
                        stop.cancel()
                    }
                });
            }
            "quit" => quit_app(app.clone()),
            _ => (),
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show(tray.app_handle())
            }
        })
        .build(app)?;
    Ok(())
}
fn show(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}
pub fn update(app: &AppHandle, active: bool) {
    let text = if active { "Recording" } else { "Idle" };
    let _ = app.state::<MenuItem<tauri::Wry>>().set_enabled(active);
    if let Some(icon) = app.tray_by_id("recorder") {
        let _ = icon.set_tooltip(Some(format!("BlackBox Recorder · {text}")));
        let _ = icon.set_title(Some(text));
    }
    if app
        .state::<Workspace>()
        .notifications
        .load(Ordering::Acquire)
    {
        let _ = app
            .notification()
            .builder()
            .title("BlackBox Recorder")
            .body(if active {
                "Recording started"
            } else {
                "Recording ended"
            })
            .show();
    }
}
pub fn close(win: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let state = win.state::<Workspace>();
        if state.active.load(Ordering::Acquire) && state.background.load(Ordering::Acquire) {
            let _ = win.hide();
        } else {
            quit_app(win.app_handle().clone())
        }
    }
}
fn quit_app(app: AppHandle) {
    if app
        .state::<Workspace>()
        .exiting
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Workspace>();
        // Let in-flight recovery, migration and recorder startup finish.
        let _guard = state.operations.write().await;
        if let Some((_, stop)) = state.gateway.lock().await.as_ref() {
            stop.cancel()
        }
        if let Some((_, stop)) = state.owned.lock().await.as_ref() {
            stop.cancel()
        }
        while state.active.load(Ordering::Acquire) || state.gateway.lock().await.is_some() {
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        }
        app.exit(0)
    });
}
