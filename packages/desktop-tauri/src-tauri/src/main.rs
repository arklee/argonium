#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod downloads;
mod files;
mod gateway;
#[cfg(target_os = "linux")]
mod linux;
mod overlays;
#[cfg(all(feature = "experimental", target_os = "macos"))]
mod pointer;
#[cfg(feature = "bundled-gateway")]
mod tray;

use gateway::{err, Gateway};
use serde_json::{json, Value};
use std::{
    env,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, Submenu},
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;

struct Host {
    gateway: Mutex<Gateway>,
    closing: AtomicBool,
    hiding: AtomicBool,
    local: AtomicBool,
    keep_during_transition: AtomicBool,
    settings: PathBuf,
    smoke: bool,
}

// The foreground connection may be remote while other devices still use our child.
fn sync_residence(app: &AppHandle, host: &Host, gateway: &mut Gateway) {
    let owned = gateway.owns_running();
    let keep = gateway.settings.keep_running;
    host.keep_during_transition
        .store(keep && owned, Ordering::Release);
    #[cfg(feature = "bundled-gateway")]
    if !host.smoke {
        tray::sync(app, owned, keep);
    }
    #[cfg(not(feature = "bundled-gateway"))]
    let _ = app;
}

#[tauri::command]
async fn bootstrap(
    window: WebviewWindow,
    remote: bool,
    active: Option<String>,
) -> Result<Value, String> {
    require_main(&window)?;
    #[cfg(all(feature = "experimental", target_os = "macos"))]
    pointer::invalidate();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let host = app.state::<Host>();
        let mut gateway = host.gateway.lock().unwrap();
        host.local.store(false, Ordering::Release);
        let local = gateway.url();
        let mut result = json!({
            "local": local, "smoke": host.smoke, "chrome": window_chrome(),
            "edition": if gateway.runtime.is_some() { "desktop" } else { "client" },
        });
        #[cfg(target_os = "linux")]
        {
            result["systemTitleBar"] = json!(gateway.settings.system_title_bar);
        }
        if let Some(fragment) = gateway.fragment.take() {
            result["fragment"] = json!(fragment);
        } else if gateway.runtime.is_some()
            && !remote
            && active.as_deref().is_none_or(|url| url == local)
        {
            match gateway.ensure(&host.closing) {
                Ok(token) => {
                    host.local.store(true, Ordering::Release);
                    result["token"] = json!(token);
                    result["managed"] = json!(gateway.owns_running());
                }
                Err(e) => {
                    result["error"] = json!(e);
                }
            }
        }
        sync_residence(&app, &host, &mut gateway);
        result
    })
    .await
    .map_err(err)
}

#[tauri::command]
fn theme(app: AppHandle, theme: &str) -> tauri::Result<()> {
    app.set_theme(match theme {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    });
    Ok(())
}

// Packaged .app bundles get their Dock icon from Assets.car / icon.icns; bare `cargo run` binaries do not.
#[cfg(all(target_os = "macos", debug_assertions))]
fn set_dev_dock_icon() {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    if env::current_exe()
        .ok()
        .is_some_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
    {
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let bytes = include_bytes!("../icons/icon.icns");
    if let Some(icon) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes)) {
        // SAFETY: AppKit receives a non-nil NSImage on the main thread.
        unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&icon)) };
    }
}

fn notification_clicked(response: &notify_rust::NotificationResponse) -> bool {
    use notify_rust::NotificationResponse::{Action, Default};
    matches!(response, Default | Action(_))
}

#[tauri::command]
async fn notify(
    window: WebviewWindow,
    id: String,
    title: String,
    body: Option<String>,
    silent: bool,
) -> Result<(), String> {
    let mut notice = notify_rust::Notification::new();
    notice
        .appname("Argonium")
        .summary(&title)
        .body(body.as_deref().unwrap_or(""));
    // The Windows installer registers this identifier for the Start menu shortcut.
    #[cfg(all(windows, not(debug_assertions)))]
    notice.app_id(&window.app_handle().config().identifier);
    #[cfg(target_os = "linux")]
    if silent {
        notice.hint(notify_rust::Hint::SuppressSound(true));
    }
    #[cfg(not(target_os = "linux"))]
    if !silent {
        notice.sound_name("default");
    }
    notice.action("default", "Open");
    let handle = notice.show().map_err(err)?;
    std::thread::spawn(move || {
        // The legacy string callback conflates Windows body clicks and dismissals.
        let mut clicked = false;
        let _ = handle.wait_for_response(|response: &notify_rust::NotificationResponse| {
            clicked = notification_clicked(response);
        });
        let detail = json!({"id":id,"clicked":clicked});
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('argon-notification',{{detail:{detail}}}))"
        ));
    });
    Ok(())
}

#[tauri::command]
fn smoke_result(app: AppHandle, result: Value) {
    if app.state::<Host>().smoke {
        println!("ARGONIUM_SMOKE {result}");
        let expected_local =
            cfg!(feature = "bundled-gateway") && env::var_os("ARGONIUM_OPEN_FRAGMENT").is_none();
        let automation = cfg!(feature = "experimental") && result["managed"] == true;
        let skydive = automation && cfg!(any(target_os = "macos", windows));
        let ok = result["local"] == expected_local
            && result["managedBrowser"] == automation
            && result["skydiveOffer"] == skydive
            && result["skydiveLauncher"] == skydive
            && result["skydivePointer"] == (skydive && cfg!(target_os = "macos"))
            && result["denied"] == !expected_local
            && result["rendered"] == true
            && result["nativeBackdrop"] == false
            && result["crypto"] == true
            && result["chrome"] == json!(window_chrome())
            && result["controls"] == true
            && result["saveDialog"] == true
            && result["browser"] == true
            && result["overlay"] == true
            && result["paths"] == true
            && result["microphone"] == true
            && (!(expected_local || env::var_os("ARGONIUM_OPEN_FRAGMENT").is_some())
                || result["connected"] == true);
        app.exit(if ok { 0 } else { 1 });
    }
}

#[tauri::command]
fn focus_main(app: AppHandle) {
    focus(&app);
}

// Use the same layout hints as the Web header.
fn window_chrome() -> Option<&'static str> {
    match env::consts::OS {
        "macos" => Some("darwin"),
        "windows" => Some("win32"),
        "linux" => Some("linux"),
        _ => None,
    }
}

#[tauri::command]
fn show_window_menu(window: WebviewWindow, anchor: Option<(f64, f64)>) -> Result<(), String> {
    let menu = window.menu().ok_or("No window menu")?;
    // A Wayland popup needs a parent surface and window-relative coordinates.
    if let Some((x, y)) = anchor {
        return window
            .popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
            .map_err(err);
    }
    window.popup_menu(&menu).map_err(err)
}

fn focus(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn trusted(url: &tauri::Url) -> bool {
    let origin = if cfg!(windows) {
        ("http", "tauri.localhost")
    } else {
        ("tauri", "localhost")
    };
    (url.scheme(), url.host_str()) == (origin.0, Some(origin.1))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" && trusted(&window.url().map_err(err)?) {
        Ok(())
    } else {
        Err("Expected the embedded main window".into())
    }
}

fn require_local(window: &WebviewWindow) -> Result<(), String> {
    require_main(window)?;
    let host = window.state::<Host>();
    if host.local.load(Ordering::Acquire) && !host.closing.load(Ordering::Acquire) {
        Ok(())
    } else {
        Err("Local gateway required".into())
    }
}

// Local paths may belong to another local gateway. Desktop automation may not.
#[cfg(feature = "experimental")]
fn require_managed(window: &WebviewWindow) -> Result<(), String> {
    require_local(window)?;
    let host = window.state::<Host>();
    if !host.gateway.try_lock().is_ok_and(|mut g| g.owns_running()) {
        return Err("Desktop-managed gateway required".into());
    }
    Ok(())
}

// Both explicit actions and WebView popup requests use the same browser policy.
// Never include an authorization URL in an error returned to the page or a dialog.
fn external(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.host_str() != Some("tauri.localhost")
}

fn open_browser(url: &tauri::Url) -> Result<(), String> {
    if !external(url) {
        return Err("Invalid external URL".into());
    }
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
        .map_err(|_| "Could not open the system browser".into())
}

#[tauri::command]
async fn open_external(window: WebviewWindow, url: String) -> Result<(), String> {
    require_main(&window)?;
    open_browser(&url.parse().map_err(|_| "Invalid external URL")?)
}

fn menu(app: &AppHandle, settings: gateway::Settings) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let sub = Submenu::new(app, "Gateway", true)?;
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    if cfg!(feature = "bundled-gateway") {
        sub.append(&item("local", "Use This Computer")?)?;
        sub.append(&CheckMenuItem::with_id(
            app,
            "share",
            "Allow Other Devices to Connect",
            true,
            settings.share,
            None::<&str>,
        )?)?;
        sub.append(&CheckMenuItem::with_id(
            app,
            "keep",
            "Keep Gateway Running After Closing the Window",
            true,
            settings.keep_running,
            None::<&str>,
        )?)?;
    }
    sub.append(&item("remote", "Connect to Another Gateway…")?)?;
    // The default Linux menu omits File → Quit. Keep an explicit exit when close hides.
    #[cfg(target_os = "linux")]
    sub.append(&item("quit", "Quit Argonium")?)?;
    menu.insert(&sub, 1)?;
    Ok(menu)
}

fn change_setting(app: &AppHandle, share: bool) -> Result<(), String> {
    let host = app.state::<Host>();
    let mut g = host.gateway.lock().unwrap();
    let result = if share {
        let enabled = !g.settings.share;
        g.set_share(enabled, &host.closing)
    } else {
        g.settings.keep_running = !g.settings.keep_running;
        Ok(())
    };
    if host.closing.load(Ordering::Acquire) {
        return result;
    }
    let settings = g.settings;
    sync_residence(app, &host, &mut g);
    let saved = gateway::save_settings(&host.settings, settings).map_err(err);
    drop(g);
    app.set_menu(menu(app, settings).map_err(err)?)
        .map_err(err)?;
    // Replacing the application menu also installs a new visible menu bar.
    #[cfg(any(windows, target_os = "linux"))]
    app.hide_menu().map_err(err)?;
    result.and(saved)
}

fn setup(app: &mut tauri::App, smoke: bool) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(all(target_os = "macos", debug_assertions))]
    set_dev_dock_icon();
    // Avoid mac-notification-sys asking macOS to locate an app named "use_default".
    #[cfg(target_os = "macos")]
    if let Err(error) = notify_rust::set_application(&app.config().identifier) {
        eprintln!("Could not set notification application: {error}");
    }
    let home = env::var_os("ARGONIUM_HOME")
        .map(PathBuf::from)
        .unwrap_or(app.path().home_dir()?.join(".argonium"));
    if smoke && env::var_os("ARGONIUM_HOME").is_none() {
        return Err("Smoke tests require an isolated ARGONIUM_HOME".into());
    }
    let settings_path = if smoke {
        home.join("smoke.json")
    } else {
        app.path().app_config_dir()?.join("desktop.json")
    };
    let settings = gateway::read_settings(&settings_path);
    let runtime = if cfg!(feature = "bundled-gateway") {
        Some(if cfg!(debug_assertions) {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtime")
        } else {
            app.path().resource_dir()?.join("runtime")
        })
    } else {
        None
    };
    let port = env::var("ARGONIUM_PORT")
        .unwrap_or_else(|_| "7979".into())
        .parse::<u16>()?;
    if port == 0 {
        return Err("Invalid ARGONIUM_PORT".into());
    }
    app.manage(Host {
        closing: AtomicBool::new(false),
        hiding: AtomicBool::new(false),
        local: AtomicBool::new(false),
        keep_during_transition: AtomicBool::new(false),
        gateway: Mutex::new(Gateway {
            runtime,
            home,
            port,
            settings,
            child: None,
            fragment: env::var("ARGONIUM_OPEN_FRAGMENT").ok(),
        }),
        smoke,
        settings: settings_path,
    });
    app.set_menu(menu(app.handle(), settings)?)?;
    let handle = app.handle().clone();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(app.config().product_name.clone().unwrap_or_default())
        .inner_size(1280., 840.)
        .min_inner_size(380., 480.)
        .visible(!smoke)
        .incognito(smoke)
        .disable_drag_drop_handler()
        .on_navigation(trusted)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                #[cfg(all(feature = "experimental", target_os = "macos"))]
                pointer::invalidate();
                overlays::close_all(window.app_handle());
            }
        })
        .on_new_window(move |url, features| {
            let overlay = overlays::popup_id(&url);
            if smoke {
                eprintln!(
                    "Smoke popup: scheme={}, blank={}, fragment={}, overlay={}",
                    url.scheme(),
                    url.scheme() == "about" && url.path() == "blank",
                    url.fragment().is_some(),
                    overlay.is_some()
                );
            }
            if let Some(id) = overlay {
                return overlays::open(&handle, id, features);
            }
            if external(&url) {
                if let Err(error) = open_browser(&url) {
                    handle.dialog().message(error).show(|_| {});
                }
            }
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        // The main renderer also owns any visible desktop portals.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // This inset centers the native buttons on the 48pt header.
        .traffic_light_position(tauri::LogicalPosition::new(12., 26.));
    #[cfg(windows)]
    let builder = builder.decorations(false);
    #[cfg(target_os = "linux")]
    let builder = {
        app.manage(linux::Microphone::default());
        builder.on_permission_request(linux::permission)
    };
    let _window = builder.build()?;
    // Restoring a saved desktop pet has no user gesture. Keep the native
    // on_new_window allowlist above in charge of which popups may open.
    #[cfg(target_os = "macos")]
    _window.with_webview(move |webview| unsafe {
        // Tauri supplies the live WKWebView on the main thread for this callback.
        let view = &*webview.inner().cast::<objc2_web_kit::WKWebView>();
        let prefs = view.configuration().preferences();
        prefs.setJavaScriptCanOpenWindowsAutomatically(true);
    })?;
    #[cfg(any(windows, target_os = "linux"))]
    _window.hide_menu()?;
    #[cfg(target_os = "linux")]
    // Let GTK create the native header before hiding it. Building an undecorated
    // window on Wayland would leave an empty title widget when switching back.
    _window.set_decorations(settings.system_title_bar)?;
    if smoke {
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(32));
            eprintln!("WebView smoke timed out");
            handle.exit(2);
        });
    }
    Ok(())
}

fn on_menu(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let action = event.id().as_ref().to_owned();
    match action.as_str() {
        "quit" => app.exit(0),
        "tray-open" => focus(app),
        "local" | "remote" => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval(format!(
                    "window.dispatchEvent(new CustomEvent('argon-gateway',{{detail:'{action}'}}))"
                ));
                focus(app);
            }
        }
        "share" | "keep" => {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Err(e) = change_setting(&app, action == "share") {
                    app.dialog().message(e).show(|_| {});
                }
            });
        }
        _ => {}
    }
}

// Never wait on the UI thread. A queued eval alone need not run once a
// hidden WebView is suspended. Silence capture before hiding and require
// confirmation of cleanup, restoring the window on failure.
fn dispatch_hide_event(view: &WebviewWindow, event: &str) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    view.eval_with_callback(
        format!("window.dispatchEvent(new Event('{event}'))"),
        move |result| {
            let _ = tx.send(result);
        },
    )
    .map_err(err)?;
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(result) if result == "true" => Ok(()),
        _ => Err("Could not confirm audio cleanup. Please stop recording and try again.".into()),
    }
}

fn hide_resident(view: WebviewWindow) {
    if view.state::<Host>().hiding.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = dispatch_hide_event(&view, "argon-window-prepare-hide")
            .and_then(|()| view.hide().map_err(err))
            .and_then(|()| dispatch_hide_event(&view, "argon-window-hide"));
        if let Err(message) = result {
            focus(view.app_handle());
            let _ = view.eval("window.dispatchEvent(new Event('argon-window-hide-cancelled'))");
            view.dialog().message(message).show(|_| {});
        }
        view.state::<Host>().hiding.store(false, Ordering::Release);
    });
}

fn main() {
    let smoke = env::args().any(|arg| arg == "--smoke");
    let mut builder = tauri::Builder::default();
    if !smoke {
        use tauri_plugin_window_state::StateFlags;

        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _, _| focus(app)))
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_filter(|label| label == "main")
                    // A resident window may be hidden at exit; always reopen it visibly.
                    .with_state_flags(
                        StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED,
                    )
                    .build(),
            );
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            theme,
            open_external,
            files::files,
            downloads::save_file,
            notify,
            focus_main,
            #[cfg(all(feature = "experimental", target_os = "macos"))]
            pointer::skydive_pointer,
            #[cfg(all(feature = "experimental", target_os = "macos"))]
            pointer::skydive_pointer_commit,
            #[cfg(all(feature = "experimental", target_os = "macos"))]
            pointer::skydive_pointer_cancel,
            overlays::overlay_area,
            overlays::overlay_bounds,
            overlays::overlay_pass_through,
            overlays::overlay_close,
            show_window_menu,
            #[cfg(target_os = "linux")]
            linux::set_system_title_bar,
            #[cfg(target_os = "linux")]
            linux::request_microphone,
            #[cfg(target_os = "linux")]
            linux::notifications_supported,
            smoke_result
        ])
        .setup(move |app| setup(app, smoke))
        .on_menu_event(on_menu)
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                overlays::close_all(window.app_handle());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(all(feature = "experimental", target_os = "macos"))]
                pointer::invalidate();
                let host = window.state::<Host>();
                let keep = host.gateway.try_lock().map_or_else(
                    |_| host.keep_during_transition.load(Ordering::Acquire),
                    |mut g| g.settings.keep_running && g.owns_running(),
                );
                if keep {
                    api.prevent_close();
                    if let Some(view) = window.get_webview_window("main") {
                        hide_resident(view);
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Could not start Argonium");
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => focus(app),
        tauri::RunEvent::Exit => {
            let host = app.state::<Host>();
            host.closing.store(true, Ordering::Release);
            host.gateway.lock().unwrap().shutdown();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn activates_notifications_only_on_clicks() {
        use notify_rust::{CloseReason, NotificationResponse::*};
        assert!(notification_clicked(&Default));
        assert!(notification_clicked(&Action("default".into())));
        assert!(!notification_clicked(&Closed(CloseReason::Dismissed)));
        assert!(!notification_clicked(&Closed(CloseReason::Expired)));
    }

    #[test]
    fn navigation_stays_inside_the_embedded_app() {
        assert_eq!(
            trusted(&"tauri://localhost/index.html".parse().unwrap()),
            !cfg!(windows)
        );
        assert_eq!(
            trusted(&"http://tauri.localhost/".parse().unwrap()),
            cfg!(windows)
        );
        for url in [
            "https://example.org",
            "tauri://localhost.example",
            "tauri://localhost:443",
            "tauri://user@localhost/",
            "http://user@tauri.localhost/",
            "http://tauri.localhost.attacker.test/",
            "http://tauri.localhost:7979",
            "http://127.0.0.1:7979",
            "file:///tmp/page.html",
        ] {
            assert!(!trusted(&url.parse().unwrap()));
        }
    }

    #[test]
    fn the_browser_only_receives_external_web_urls() {
        for url in [
            "https://example.org/authorize?one=2#test",
            "http://127.0.0.1:7979/",
        ] {
            assert!(external(&url.parse().unwrap()));
        }
        for url in [
            "file:///tmp/test",
            "about:blank",
            "mailto:x@y",
            "tauri://localhost",
            "http://tauri.localhost/",
        ] {
            assert!(!external(&url.parse().unwrap()));
        }
    }
}
