use super::{err, require_main, Host};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{
    webview::{NewWindowFeatures, NewWindowResponse},
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Wry,
};

const PREFIX: &str = "argon-overlay-";

fn valid(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|suffix| {
        suffix.len() == 36
            && suffix.bytes().enumerate().all(|(i, b)| match i {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_hexdigit(),
            })
    })
}

pub fn popup_id(url: &tauri::Url) -> Option<&str> {
    // On macOS use a path, not a fragment, to survive WebKit's conversion to a
    // navigation request. Only the exact app origin and overlay label are allowed.
    let prefix = if cfg!(target_os = "macos") {
        "tauri://localhost/"
    } else {
        "about:blank#"
    };
    url.as_str().strip_prefix(prefix).filter(|id| valid(id))
}

pub fn open(app: &AppHandle, id: &str, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    if cfg!(target_os = "linux") || app.webview_windows().len() >= 4 {
        return NewWindowResponse::Deny;
    }
    // Retain the opener's initial, same-origin blank document. No page, scripts
    // or navigation are needed in a portal target.
    let result = WebviewWindowBuilder::new(
        app,
        id,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .window_features(features)
    .title("Argonium")
    .inner_size(120., 104.)
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .resizable(false)
    .skip_taskbar(true)
    .accept_first_mouse(true)
    .visible(false)
    .focused(false)
    .focusable(false)
    .incognito(app.state::<Host>().smoke)
    .disable_drag_drop_handler()
    .on_navigation(|_| false)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .build();
    match result {
        Ok(window) => {
            #[cfg(windows)]
            let _ = window.hide_menu();
            NewWindowResponse::Create { window }
        }
        Err(error) => {
            eprintln!("Could not create overlay: {error}");
            NewWindowResponse::Deny
        }
    }
}

pub fn close_all(app: &AppHandle) {
    for (id, window) in app.webview_windows() {
        if valid(&id) {
            let _ = window.destroy();
        }
    }
}

fn target(window: &WebviewWindow, id: &str) -> Result<WebviewWindow, String> {
    require_main(window)?;
    if !valid(id) {
        return Err("Invalid overlay".into());
    }
    window
        .get_webview_window(id)
        .ok_or_else(|| "Missing overlay".into())
}

#[tauri::command]
pub fn overlay_close(window: WebviewWindow, id: String) -> Result<(), String> {
    target(&window, &id)?.destroy().map_err(err)
}

fn monitor_id(monitor: &Monitor) -> String {
    let p = monitor.position();
    format!("{}:{}", p.x, p.y)
}

fn display(window: &WebviewWindow, monitor: Option<&str>) -> Result<Monitor, String> {
    if let Some(id) = monitor {
        if let Some(found) = window
            .available_monitors()
            .map_err(err)?
            .into_iter()
            .find(|m| monitor_id(m) == id)
        {
            return Ok(found);
        }
    }
    window
        .primary_monitor()
        .map_err(err)?
        .ok_or_else(|| "No display".into())
}

// Tao reports macOS cursor positions at the primary display's scale, but
// monitor_from_point takes global Cocoa points. Windows uses physical pixels.
fn cursor_scale(window: &WebviewWindow) -> Result<f64, String> {
    if cfg!(target_os = "macos") {
        return Ok(display(window, None)?.scale_factor());
    }
    Ok(1.)
}

fn relative(point: f64, origin: i32, scale: f64, cursor_scale: f64) -> f64 {
    let divisor = if cfg!(target_os = "macos") {
        cursor_scale
    } else {
        scale
    };
    point / divisor - origin as f64 / scale
}

#[tauri::command]
pub fn overlay_area(
    window: WebviewWindow,
    monitor: Option<String>,
    follow_cursor: bool,
) -> Result<Value, String> {
    require_main(&window)?;
    let cursor = window.cursor_position().map_err(err)?;
    let factor = cursor_scale(&window)?;
    let current = if follow_cursor {
        window
            .monitor_from_point(cursor.x / factor, cursor.y / factor)
            .map_err(err)?
    } else {
        None
    };
    let screen = match current {
        Some(screen) => screen,
        None => display(&window, monitor.as_deref())?,
    };
    let area = screen.work_area();
    let scale = screen.scale_factor();
    Ok(json!({
        "monitor": monitor_id(&screen),
        "width": area.size.width as f64 / scale,
        "height": area.size.height as f64 / scale,
        "cursorX": relative(cursor.x, area.position.x, scale, factor),
        "cursorY": relative(cursor.y, area.position.y, scale, factor)
    }))
}

#[derive(Deserialize)]
pub struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn axis(offset: f64, length: f64, origin: i32, span: u32, scale: f64) -> (i32, u32) {
    let size = ((length * scale).round() as u32).min(span);
    let start = ((offset * scale).round() as u32).min(span - size);
    (origin.saturating_add_unsigned(start), size)
}

#[tauri::command]
pub fn overlay_bounds(
    window: WebviewWindow,
    id: String,
    monitor: Option<String>,
    bounds: Option<Rect>,
    aspect: Option<f64>,
) -> Result<(), String> {
    let view = target(&window, &id)?;
    #[cfg(not(feature = "experimental"))]
    if aspect.is_some() {
        return Err("Unsupported overlay bounds".into());
    }
    #[cfg(feature = "experimental")]
    if let Some(aspect) = aspect {
        super::require_managed(&window)?;
        // A capture track does not identify a Tauri monitor. Never guess which
        // screen to annotate. Use the full display, not the pet's work area.
        let screens = window.available_monitors().map_err(err)?;
        let [screen] = screens.as_slice() else {
            return Err("Expected one screen".into());
        };
        let size = *screen.size();
        let ratio = size.width as f64 / size.height as f64;
        if !aspect.is_finite() || (aspect / ratio - 1.).abs() > 0.005 {
            return Err("Display geometry mismatch".into());
        }
        view.set_ignore_cursor_events(true).map_err(err)?;
        view.set_focusable(false).map_err(err)?;
        view.set_size(size).map_err(err)?;
        view.set_position(*screen.position()).map_err(err)?;
        if !window.state::<Host>().smoke {
            view.show().map_err(err)?;
        }
        return Ok(());
    }
    let bounds = bounds.ok_or("Missing bounds")?;
    let screen = display(&window, monitor.as_deref())?;
    let scale = screen.scale_factor();
    let area = screen.work_area();
    let (x, width) = axis(
        bounds.x,
        bounds.width.clamp(24., 480.),
        area.position.x,
        area.size.width,
        scale,
    );
    let (y, height) = axis(
        bounds.y,
        bounds.height.clamp(24., 560.),
        area.position.y,
        area.size.height,
        scale,
    );
    let size = PhysicalSize::new(width, height);
    let position = PhysicalPosition::new(x, y);
    // On a Retina / non-Retina boundary the window can still have its old scale.
    if cfg!(target_os = "macos") && view.scale_factor().map_err(err)? != scale {
        view.set_position(position.to_logical::<f64>(scale))
            .map_err(err)?;
        view.set_size(size.to_logical::<f64>(scale)).map_err(err)?;
    } else {
        if view.inner_size().map_err(err)? != size {
            view.set_size(size).map_err(err)?;
        }
        view.set_position(position).map_err(err)?;
    }
    if !view.is_visible().map_err(err)? && !window.state::<Host>().smoke {
        // Showing a focusable NSWindow would steal focus from the main editor.
        view.show().map_err(err)?;
        view.set_focusable(true).map_err(err)?;
    }
    Ok(())
}

// Tauri doesn't forward mouse moves after ignoring the cursor. Only sample while the
// cursor is over a transparent gap; no polling when idle or outside the overlay.
#[tauri::command]
pub async fn overlay_pass_through(
    window: WebviewWindow,
    id: String,
    hits: Vec<Rect>,
) -> Result<(), String> {
    let view = target(&window, &id)?;
    if hits.is_empty() || hits.len() > 128 {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let origin = view.inner_position().map_err(err)?;
        let size = view.inner_size().map_err(err)?;
        let scale = view.scale_factor().map_err(err)?;
        let factor = cursor_scale(&view)?;
        view.set_ignore_cursor_events(true).map_err(err)?;
        while let Ok(p) = view.cursor_position() {
            let x = relative(p.x, origin.x, scale, factor);
            let y = relative(p.y, origin.y, scale, factor);
            if x < 0.
                || y < 0.
                || x * scale >= size.width as f64
                || y * scale >= size.height as f64
                || hits
                    .iter()
                    .any(|r| x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
                || view.inner_position().ok() != Some(origin)
                || view.inner_size().ok() != Some(size)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(24));
        }
        view.set_ignore_cursor_events(false).map_err(err)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_platform_overlay_targets_are_accepted() {
        let id = "argon-overlay-e113de33-f195-4fe1-937e-4b40e43c0efe";
        let target = if cfg!(target_os = "macos") {
            format!("tauri://localhost/{id}")
        } else {
            format!("about:blank#{id}")
        };
        assert_eq!(popup_id(&target.parse().unwrap()), Some(id));
        for bad in [
            format!("{target}/more"),
            format!("{target}?query"),
            format!("{target}#fragment"),
            target.replace("e113de33-", "e113de33a"),
            format!("tauri://elsewhere/{id}"),
            format!("tauri://localhost:80/{id}"),
            format!("tauri://user@localhost/{id}"),
            format!("https://localhost/{id}"),
        ] {
            assert!(popup_id(&bad.parse().unwrap()).is_none(), "{bad}");
        }
        for url in [
            "about:blank",
            "about:blank#main",
            "about:blank#argon-overlay-",
            "https://example.org/",
        ] {
            assert!(popup_id(&url.parse().unwrap()).is_none());
        }
    }

    #[test]
    fn scales_and_clamps_to_the_work_area() {
        assert_eq!(axis(20., 36., -2048, 2048, 2.), (-2008, 72));
        assert_eq!(axis(2000., 300., -2048, 2048, 1.5), (-450, 450));
        assert_eq!(axis(-400., 480., 32, 320, 1.), (32, 320));
    }
}
