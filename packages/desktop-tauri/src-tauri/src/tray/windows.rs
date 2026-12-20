use std::ptr::null_mut;
use windows_sys::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::ERROR_SUCCESS,
        System::Registry::{
            RegCloseKey, RegGetValueW, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY_CURRENT_USER,
            KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET, RRF_RT_REG_DWORD,
        },
    },
};

const PERSONALIZE: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");

pub(super) fn icon() -> tauri::image::Image<'static> {
    let mut light = 0u32;
    let mut size = std::mem::size_of_val(&light) as u32;
    // SAFETY: The strings are nul-terminated and the output buffer holds one DWORD.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PERSONALIZE,
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut light as *mut u32).cast(),
            &mut size,
        )
    };
    if status == ERROR_SUCCESS && light != 0 {
        tauri::include_image!("icons/tray-black.png")
    } else {
        tauri::include_image!("icons/tray-white.png")
    }
}

pub(super) fn watch(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut key = null_mut();
        // SAFETY: This thread owns the opened key until RegCloseKey below.
        let status =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, PERSONALIZE, 0, KEY_NOTIFY, &mut key) };
        if status != ERROR_SUCCESS {
            eprintln!("Could not watch Windows taskbar theme: {status}");
            return;
        }
        loop {
            // SAFETY: The key remains open and synchronous notification needs no event.
            let status = unsafe {
                RegNotifyChangeKeyValue(key, 0, REG_NOTIFY_CHANGE_LAST_SET, null_mut(), 0)
            };
            if status != ERROR_SUCCESS {
                eprintln!("Windows taskbar theme watch stopped: {status}");
                break;
            }
            let handle = app.clone();
            if app
                .run_on_main_thread(move || {
                    if let Some(tray) = handle.tray_by_id("gateway") {
                        if let Err(error) = tray.set_icon(Some(icon())) {
                            eprintln!("Could not update gateway tray icon: {error}");
                        }
                    }
                })
                .is_err()
            {
                break;
            }
        }
        unsafe { RegCloseKey(key) };
    });
}
