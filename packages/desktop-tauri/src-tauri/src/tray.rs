#[cfg(windows)]
mod windows;

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

// Menu and icon operations must not block a worker holding the gateway lock.
pub fn sync(app: &AppHandle, owned: bool, keep: bool) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        if let Err(error) = update(&handle, owned, keep) {
            eprintln!("Could not update gateway tray: {error}");
        }
    }) {
        eprintln!("Could not schedule gateway tray update: {error}");
    }
}

struct KeepItem(CheckMenuItem<tauri::Wry>);

fn update(app: &AppHandle, owned: bool, keep: bool) -> tauri::Result<()> {
    if let Some(icon) = app.tray_by_id("gateway") {
        app.state::<KeepItem>().0.set_checked(keep)?;
        return icon.set_visible(owned);
    }
    if !owned {
        return Ok(());
    }
    let open = MenuItem::with_id(app, "tray-open", "Open Argonium", true, None::<&str>)?;
    let toggle = CheckMenuItem::with_id(
        app,
        "keep",
        "Keep Gateway Running After Closing the Window",
        true,
        keep,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        "Quit Argonium and Stop Local Gateway",
        true,
        None::<&str>,
    )?;
    let menu = Menu::with_items(app, &[&open, &toggle, &quit])?;
    let builder = TrayIconBuilder::with_id("gateway")
        .tooltip("Argonium — Local Gateway")
        .menu(&menu);
    // AppKit tints the mask for the actual menu bar, independent of the window theme.
    #[cfg(target_os = "macos")]
    let builder = builder.icon_templated(tauri::include_image!("icons/tray-template.png"));
    // Linux panels don't expose a common background color; keep the contrasting tile.
    #[cfg(target_os = "linux")]
    let builder = builder.icon(tauri::include_image!("icons/32x32.png"));
    #[cfg(windows)]
    let builder = builder
        .icon(windows::icon())
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                super::focus(tray.app_handle());
            }
        });
    builder.build(app)?;
    app.manage(KeepItem(toggle));
    #[cfg(windows)]
    windows::watch(app);
    Ok(())
}
