#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod gateway;

use gateway::{err, Gateway};
use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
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
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

struct Host {
    gateway: Mutex<Gateway>,
    closing: AtomicBool,
    local: AtomicBool,
    keep_during_transition: AtomicBool,
    settings: PathBuf,
    smoke: bool,
}

#[tauri::command]
async fn bootstrap(app: AppHandle, remote: bool, active: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = app.state::<Host>();
        let mut gateway = host.gateway.lock().unwrap();
        host.local.store(false, Ordering::Release);
        let local = gateway.url();
        let mut result = json!({"local":local,"smoke":host.smoke,"chrome":window_chrome()});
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
                }
                Err(e) => {
                    result["error"] = json!(e);
                }
            }
        }
        host.keep_during_transition.store(
            gateway.settings.keep_running && gateway.owns_running(),
            Ordering::Release,
        );
        result
    })
    .await
    .map_err(err)
}

#[tauri::command]
fn theme(app: AppHandle, theme: &str) {
    app.set_theme(match theme {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    });
}

#[tauri::command]
async fn files(
    app: AppHandle,
    action: String,
    path: Option<String>,
) -> Result<Option<String>, String> {
    if !app.state::<Host>().local.load(Ordering::Acquire) {
        return Err("Local gateway required".into());
    }
    if action == "pick" {
        let mut dialog = app.dialog().file();
        if let Some(dir) = path.filter(|p| Path::new(p).is_absolute() && Path::new(p).is_dir()) {
            dialog = dialog.set_directory(dir);
        }
        return Ok(dialog.blocking_pick_folder().map(|p| p.to_string()));
    }
    let path = path
        .filter(|p| Path::new(p).is_absolute() && Path::new(p).exists())
        .ok_or("Invalid local path")?;
    match action.as_str() {
        "open" => app.opener().open_path(path, None::<String>).map_err(err)?,
        "reveal" => app.opener().reveal_item_in_dir(path).map_err(err)?,
        "trash" => trash::delete(path).map_err(err)?,
        _ => return Err("Unknown file action".into()),
    }
    Ok(None)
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
    #[cfg(target_os = "linux")]
    if silent {
        notice.hint(notify_rust::Hint::SoundName(String::new()));
    }
    #[cfg(not(target_os = "linux"))]
    if !silent {
        notice.sound_name("default");
    }
    notice.action("default", "Open");
    let handle = notice.show().map_err(err)?;
    std::thread::spawn(move || {
        handle.wait_for_action(|action| {
            let clicked = action != "__closed";
            let detail = json!({"id":id,"clicked":clicked});
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('argon-notification',{{detail:{detail}}}))"
            ));
        })
    });
    Ok(())
}

#[tauri::command]
fn smoke_result(app: AppHandle, result: Value) {
    if app.state::<Host>().smoke {
        println!("ARGONIUM_SMOKE {result}");
        let expected_local =
            cfg!(feature = "bundled-gateway") && env::var_os("ARGONIUM_OPEN_FRAGMENT").is_none();
        let ok = result["local"] == expected_local
            && result["denied"] == !expected_local
            && result["rendered"] == true
            && result["nativeBackdrop"] == false
            && result["crypto"] == true
            && (!(expected_local || env::var_os("ARGONIUM_OPEN_FRAGMENT").is_some())
                || result["connected"] == true);
        app.exit(if ok { 0 } else { 1 });
    }
}

#[tauri::command]
fn focus_main(app: AppHandle) {
    focus(&app);
}

// Use the same layout hints as the Web header. Keep the system frame on Linux.
fn window_chrome() -> Option<&'static str> {
    match env::consts::OS {
        "macos" => Some("darwin"),
        "windows" => Some("win32"),
        _ => None,
    }
}

#[tauri::command]
fn show_window_menu(window: WebviewWindow) -> Result<(), String> {
    let menu = window.menu().ok_or("No window menu")?;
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
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http", Some("tauri.localhost"), None)
    )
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
    sub.append(&item("update", "Check for Updates…")?)?;
    menu.insert(&sub, 1)?;
    Ok(menu)
}

fn check_updates(app: &AppHandle, quiet: bool) -> Result<(), String> {
    let Ok(feed) = env::var("ARGONIUM_UPDATE_FEED") else {
        return Err("Set ARGONIUM_UPDATE_FEED to the release feed URL.".into());
    };
    let mut response = ureq::get(feed)
        .config()
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .call()
        .map_err(err)?;
    let body: Value = response.body_mut().read_json().map_err(err)?;
    let latest = semver::Version::parse(
        body["version"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches('v'),
    )
    .map_err(err)?;
    if latest <= app.package_info().version {
        if !quiet {
            app.dialog().message("Argonium is up to date").show(|_| {});
        }
        return Ok(());
    }
    let msg = app.dialog().message(format!(
        "Argonium {latest} is available\n{}",
        body["notes"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(2000)
            .collect::<String>()
    ));
    if let Some(url) = body["url"]
        .as_str()
        .filter(|url| url.starts_with("https://"))
    {
        if msg
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Download".into(),
                "Later".into(),
            ))
            .blocking_show()
        {
            app.opener().open_url(url, None::<String>).map_err(err)?;
        }
    } else {
        msg.show(|_| {});
    }
    Ok(())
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
    host.keep_during_transition
        .store(settings.keep_running && g.owns_running(), Ordering::Release);
    let saved = gateway::save_settings(&host.settings, settings).map_err(err);
    drop(g);
    app.set_menu(menu(app, settings).map_err(err)?)
        .map_err(err)?;
    result.and(saved)
}

fn setup(app: &mut tauri::App, smoke: bool) -> Result<(), Box<dyn std::error::Error>> {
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
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "https" | "http") && !trusted(&url) {
                let _ = handle.opener().open_url(url.as_str(), None::<String>);
            }
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // This inset centers the native buttons on the 48pt header.
        .traffic_light_position(tauri::LogicalPosition::new(12., 26.));
    #[cfg(windows)]
    let builder = builder.decorations(false);
    let _window = builder.build()?;
    #[cfg(windows)]
    _window.hide_menu()?;
    let handle = app.handle().clone();
    if smoke {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(32));
            eprintln!("WebView smoke timed out");
            handle.exit(2);
        });
    } else if env::var_os("ARGONIUM_UPDATE_FEED").is_some() {
        std::thread::spawn(move || {
            let _ = check_updates(&handle, true);
        });
    }
    Ok(())
}

fn on_menu(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let action = event.id().as_ref().to_owned();
    match action.as_str() {
        "local" | "remote" => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval(format!(
                    "window.dispatchEvent(new CustomEvent('argon-gateway',{{detail:'{action}'}}))"
                ));
                focus(app);
            }
        }
        "share" | "keep" | "update" => {
            let app = app.clone();
            std::thread::spawn(move || {
                let result = if action == "update" {
                    check_updates(&app, false)
                } else {
                    change_setting(&app, action == "share")
                };
                if let Err(e) = result {
                    app.dialog().message(e).show(|_| {});
                }
            });
        }
        _ => {}
    }
}

fn main() {
    let smoke = env::args().any(|arg| arg == "--smoke");
    let mut builder = tauri::Builder::default();
    if !smoke {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| focus(app)));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            theme,
            files,
            notify,
            focus_main,
            show_window_menu,
            smoke_result
        ])
        .setup(move |app| setup(app, smoke))
        .on_menu_event(on_menu)
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let host = window.state::<Host>();
                let keep = host.gateway.try_lock().map_or_else(
                    |_| host.keep_during_transition.load(Ordering::Acquire),
                    |mut g| g.settings.keep_running && g.owns_running(),
                );
                if keep {
                    api.prevent_close();
                    let _ = window.hide();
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
    fn navigation_stays_inside_the_embedded_app() {
        for url in ["tauri://localhost/index.html", "http://tauri.localhost/"] {
            assert!(trusted(&url.parse().unwrap()));
        }
        for url in [
            "https://example.org",
            "http://tauri.localhost.attacker.test/",
            "http://tauri.localhost:7979",
            "http://127.0.0.1:7979",
            "file:///tmp/page.html",
        ] {
            assert!(!trusted(&url.parse().unwrap()));
        }
    }
}
