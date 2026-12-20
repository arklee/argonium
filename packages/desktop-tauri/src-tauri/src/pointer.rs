use super::{err, require_main, Host};
use serde::Deserialize;
use std::{
    ffi::c_void,
    ptr,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Point {
    x: f64,
    y: f64,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn CGGetOnlineDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    fn CGMainDisplayID() -> u32;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    fn CGEventCreateMouseEvent(
        source: *const c_void,
        kind: u32,
        point: Point,
        button: u32,
    ) -> *const c_void;
    fn CGEventSetFlags(event: *const c_void, flags: u64);
    fn CGEventPost(tap: u32, event: *const c_void);
    fn CFRelease(object: *const c_void);
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Move,
    Click,
}

#[derive(Clone, Copy, PartialEq)]
struct Screen {
    id: u32,
    scale: f64,
    width: f64,
    height: f64,
    start: Point,
    end: Point,
}

fn screen(window: &WebviewWindow) -> Result<Screen, String> {
    super::require_managed(window)?;
    if window.state::<Host>().smoke {
        return Err("Local gateway required".into());
    }
    // Unlike AXIsProcessTrustedWithOptions this never prompts.
    if !unsafe { AXIsProcessTrusted() } {
        return Err("macOS Accessibility permission required".into());
    }
    let mut count = 0;
    let mut ids = [0; 2];
    let monitors = window.available_monitors().map_err(err)?;
    if unsafe { CGGetOnlineDisplayList(2, ids.as_mut_ptr(), &mut count) } != 0
        || count != 1
        || ids[0] != unsafe { CGMainDisplayID() }
        || monitors.len() != 1
    {
        return Err("Exactly one display required".into());
    }
    // Quartz uses top-left logical points, not Retina backing pixels.
    let monitor = &monitors[0];
    let scale = monitor.scale_factor();
    let size = monitor.size().to_logical::<f64>(scale);
    let area = monitor.work_area();
    let pos = area.position.to_logical::<f64>(scale);
    let visible = area.size.to_logical::<f64>(scale);
    Ok(Screen {
        id: ids[0],
        scale,
        width: size.width,
        height: size.height,
        start: Point { x: pos.x, y: pos.y },
        end: Point {
            x: pos.x + visible.width,
            y: pos.y + visible.height,
        },
    })
}

impl Screen {
    fn target(self, x: f64, y: f64, aspect: f64) -> Result<Point, String> {
        if !(0.0..=1.0).contains(&x)
            || !(0.0..=1.0).contains(&y)
            || !(0.25..=4.0).contains(&aspect)
            || (aspect * self.height / self.width - 1.).abs() > 0.01
        {
            return Err("Invalid pointer coordinates or display aspect".into());
        }
        let point = Point {
            x: (x * self.width).floor(),
            y: (y * self.height).floor(),
        };
        // Reject, never redirect a click to the nearest permitted control.
        if point.x >= self.start.x.max(0.) + 8.
            && point.y >= self.start.y.max(0.) + 8.
            && point.x < self.end.x.min(self.width) - 8.
            && point.y < self.end.y.min(self.height) - 8.
        {
            Ok(point)
        } else {
            Err("Outside the safe visible work area".into())
        }
    }
}

const TTL: Duration = Duration::from_secs(2);

struct Approval {
    token: String,
    issued: Instant,
    screen: Screen,
    point: Point,
    action: Action,
}

#[derive(Default)]
enum Slot {
    #[default]
    Idle,
    Prompting,
    Cancelled,
    Ready(Approval),
}

impl Slot {
    fn begin(&mut self) -> Result<(), String> {
        match self {
            Self::Idle => (),
            Self::Ready(a) if a.issued.elapsed() >= TTL => (),
            _ => return Err("Another pointer request is pending".into()),
        }
        *self = Self::Prompting;
        Ok(())
    }

    fn cancel(&mut self) {
        *self = match self {
            Self::Prompting | Self::Cancelled => Self::Cancelled,
            _ => Self::Idle,
        };
    }

    fn finish(&mut self, result: Result<Approval, String>) -> Result<String, String> {
        if !matches!(std::mem::take(self), Self::Prompting) {
            return Err("Pointer request cancelled".into());
        }
        let approval = result?;
        let token = approval.token.clone();
        *self = Self::Ready(approval);
        Ok(token)
    }

    fn consume(&mut self, token: &str, screen: Screen) -> Result<Approval, String> {
        if matches!(self, Self::Ready(a) if a.token == token) {
            if let Self::Ready(a) = std::mem::take(self) {
                if a.screen == screen && a.issued.elapsed() < TTL {
                    return Ok(a);
                }
            }
        }
        Err("Missing, stale or invalid pointer approval".into())
    }
}

static SLOT: Mutex<Slot> = Mutex::new(Slot::Idle);

pub fn invalidate() {
    SLOT.lock().unwrap().cancel();
}

#[tauri::command]
pub fn skydive_pointer_cancel(window: WebviewWindow) -> Result<(), String> {
    require_main(&window)?;
    invalidate();
    Ok(())
}

#[tauri::command]
pub async fn skydive_pointer(
    window: WebviewWindow,
    action: Action,
    x: f64,
    y: f64,
    aspect: f64,
    chinese: bool,
) -> Result<String, String> {
    let screen = screen(&window)?;
    let point = screen.target(x, y, aspect)?;
    SLOT.lock().unwrap().begin()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let description = match (action, chinese) {
            (Action::Move, true) => "移动鼠标",
            (Action::Click, true) => "单击鼠标左键",
            (Action::Move, false) => "Move the pointer",
            (Action::Click, false) => "Left-click once",
        };
        let (title, deny, allow, cancel, message) = if chinese {
            (
                "Argonium — 屏幕共享",
                "拒绝",
                "仅允许一次",
                "取消",
                format!(
                    "允许在桌面位置 ({}, {}) {description}吗？\n距左侧 {:.1}%，距顶部 {:.1}%。\n\
                     操作将作用于此对话框关闭后位于该位置的应用。",
                    point.x, point.y, x * 100., y * 100.
                ),
            )
        } else {
            (
                "Argonium — Shared screen",
                "Deny",
                "Allow once",
                "Cancel",
                format!(
                    "{description} at ({}, {}) on the desktop?\n{:.1}% from left, {:.1}% from top.\n\
                     This affects whichever app is at that position after this dialog closes.",
                    point.x, point.y, x * 100., y * 100.
                ),
            )
        };
        let result = window
            .dialog()
            .message(message)
            .title(title)
            // Return denies. The plugin also maps dismissal to the last (Cancel) label.
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                deny.into(),
                allow.into(),
                cancel.into(),
            ))
            .blocking_show_with_result();
        if result != MessageDialogResult::Custom(allow.into()) {
            return Err("Pointer request denied".into());
        }
        let mut nonce = 0u128;
        unsafe { libc::arc4random_buf(ptr::addr_of_mut!(nonce).cast(), 16) };
        Ok(Approval {
            token: format!("{nonce:032x}"),
            issued: Instant::now(),
            screen,
            point,
            action,
        })
    })
    .await
    .map_err(err)
    .and_then(|r| r);
    SLOT.lock().unwrap().finish(result)
}

// The renderer must recheck the same live share before committing and cancel on stop.
#[tauri::command]
pub fn skydive_pointer_commit(window: WebviewWindow, token: String) -> Result<(), String> {
    let current = screen(&window)?;
    let mut slot = SLOT.lock().unwrap();
    let approval = slot.consume(&token, current)?;
    // Serialize posting with cancellation. Allocate both halves before any mouse-down.
    unsafe {
        if (0..=2).any(|button| CGEventSourceButtonState(0, button)) {
            return Err("Mouse button already pressed".into());
        }
        let kinds: &[u32] = match approval.action {
            Action::Move => &[5],     // kCGEventMouseMoved
            Action::Click => &[1, 2], // kCGEventLeftMouseDown / Up
        };
        let events: Vec<_> = kinds
            .iter()
            .map(|&kind| CGEventCreateMouseEvent(ptr::null(), kind, approval.point, 0))
            .collect();
        let ok = events.iter().all(|event| !event.is_null());
        for event in events {
            if ok {
                CGEventSetFlags(event, 0);
                CGEventPost(0, event);
            }
            if !event.is_null() {
                CFRelease(event);
            }
        }
        if !ok {
            return Err("Could not create pointer event".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DISPLAY: Screen = Screen {
        id: 1,
        scale: 2.,
        width: 1600.,
        height: 1000.,
        start: Point { x: 0., y: 30. },
        end: Point { x: 1600., y: 930. },
    };

    #[test]
    fn full_display_mapping_rejects_edges_and_bad_input() {
        assert_eq!(
            DISPLAY.target(0.5, 0.5, 1.6).unwrap(),
            Point { x: 800., y: 500. }
        );
        for x in [-1., 0., 1., 2., f64::NAN] {
            assert!(DISPLAY.target(x, 0.5, 1.6).is_err());
        }
        for y in [0.03, 0.95, f64::INFINITY] {
            assert!(DISPLAY.target(0.5, y, 1.6).is_err());
        }
        for aspect in [0., 1.64, f64::NAN, f64::INFINITY] {
            assert!(DISPLAY.target(0.5, 0.5, aspect).is_err());
        }
    }

    #[test]
    fn only_fresh_single_use_approval_for_unchanged_display() {
        let mut slot = Slot::Idle;
        let grant = |age| {
            Ok(Approval {
                token: "one".into(),
                issued: Instant::now() - age,
                screen: DISPLAY,
                point: Point { x: 800., y: 500. },
                action: Action::Move,
            })
        };
        slot.begin().unwrap();
        slot.cancel();
        assert!(slot.begin().is_err());
        assert!(slot.finish(grant(Duration::ZERO)).is_err());
        slot.begin().unwrap();
        assert!(slot.finish(Err("denied".into())).is_err());
        for case in 0..4 {
            slot.begin().unwrap();
            slot.finish(grant(if case == 0 { TTL } else { Duration::ZERO }))
                .unwrap();
            if case == 1 {
                slot.cancel();
            }
            let mut display = DISPLAY;
            if case == 2 {
                display.id = 2;
            }
            assert!(slot.consume("wrong", display).is_err());
            assert_eq!(slot.consume("one", display).is_ok(), case == 3);
            assert!(slot.consume("one", DISPLAY).is_err());
        }
    }
}
