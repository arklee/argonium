use super::{err, gateway, Host};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    webview::{PermissionKind, PermissionResponse},
    Manager, Webview, WebviewWindow,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[tauri::command]
pub async fn notifications_supported() -> bool {
    tauri::async_runtime::spawn_blocking(|| notify_rust::get_capabilities().is_ok())
        .await
        .unwrap_or(false)
}

#[derive(Default)]
pub struct Microphone(AtomicBool);

fn embedded(url: &tauri::Url) -> bool {
    url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
}

// WebKitGTK silently denies unhandled capture requests. Its Tauri callback is
// synchronous, so ask before opening the stream, off the GTK event loop.
#[tauri::command]
pub async fn request_microphone(window: WebviewWindow, chinese: bool) -> Result<bool, String> {
    if window.label() != "main" || !embedded(&window.url().map_err(err)?) {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let microphone = window.state::<Microphone>();
        if microphone.0.load(Ordering::Acquire) {
            return true;
        }
        let (message, allow, cancel) = if chinese {
            ("允许 Argonium 在本次运行期间使用麦克风吗？\n开始听写或语音通话时，音频会发送给你选择的语音服务。", "允许", "不允许")
        } else {
            ("Allow Argonium to use the microphone until you quit?\nDictation and voice calls send audio to your selected voice service.", "Allow", "Don’t allow")
        };
        let granted = window.dialog().message(message).parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom(allow.into(), cancel.into()))
            .blocking_show();
        if granted {
            microphone.0.store(true, Ordering::Release);
        }
        granted
    }).await.map_err(err)
}

fn decision(kind: PermissionKind, authorized: bool) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone if authorized => PermissionResponse::Allow,
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => {
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

pub fn permission(view: Webview, kind: PermissionKind) -> PermissionResponse {
    decision(
        kind,
        kind == PermissionKind::Microphone
            && view.label() == "main"
            && view.state::<Microphone>().0.load(Ordering::Acquire)
            && view.url().is_ok_and(|url| embedded(&url)),
    )
}

#[tauri::command]
pub async fn set_system_title_bar(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    let host = window.state::<Host>();
    let mut gateway = host.gateway.lock().unwrap();
    let previous = gateway.settings.system_title_bar;
    if previous == enabled {
        return Ok(());
    }
    window.set_decorations(enabled).map_err(err)?;
    let settings = gateway::Settings {
        system_title_bar: enabled,
        ..gateway.settings
    };
    if let Err(error) = gateway::save_settings(&host.settings, settings) {
        let _ = window.set_decorations(previous);
        return Err(err(error));
    }
    gateway.settings = settings;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_embedded_app_gets_microphone_consent() {
        assert!(embedded(&"tauri://localhost/index.html".parse().unwrap()));
        for url in [
            "tauri://localhost:443",
            "tauri://localhost.example",
            "https://localhost",
            "http://tauri.localhost",
        ] {
            assert!(!embedded(&url.parse().unwrap()));
        }
        assert_eq!(
            decision(PermissionKind::Microphone, false),
            PermissionResponse::Deny
        );
        assert_eq!(
            decision(PermissionKind::Microphone, true),
            PermissionResponse::Allow
        );
        for kind in [PermissionKind::Camera, PermissionKind::DisplayCapture] {
            assert_eq!(decision(kind, true), PermissionResponse::Deny);
        }
        assert_eq!(
            decision(PermissionKind::Notifications, true),
            PermissionResponse::Default
        );
    }

    #[test]
    fn existing_profiles_get_integrated_controls_and_keep_gateway_preferences() {
        let mut settings: gateway::Settings =
            serde_json::from_str(r#"{"share":true,"keep_running":true}"#).unwrap();
        assert!(!settings.system_title_bar);
        settings.system_title_bar = true;
        let saved: gateway::Settings =
            serde_json::from_value(serde_json::to_value(settings).unwrap()).unwrap();
        assert!(saved.share && saved.keep_running && saved.system_title_bar);
    }
}
