//! Foreground-only seat camera. The window thread owns both Win32 resources.
use super::bridge::{Event, Queue};
use serde_json::json;
use std::{
    cell::RefCell,
    mem::size_of,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT},
    Graphics::Gdi::ClientToScreen,
    UI::{Input::*, WindowsAndMessaging::*},
};

pub(super) const TIMER: usize = 0x5345;
// Stay below one 240 Hz refresh while coalescing high-polling mice.
// WM_TIMER only drains a final partial batch and checks the foreground lease.
const MOTION_INTERVAL: Duration = Duration::from_millis(3);
const LEASE: Duration = Duration::from_secs(2);
const DEVICE_SIZE: u32 = size_of::<RAWINPUTDEVICE>() as u32;

#[derive(Default)]
struct Motion {
    x: i32,
    y: i32,
}

impl Motion {
    fn add(&mut self, mouse: RAWMOUSE) {
        if mouse.usFlags.0 & MOUSE_MOVE_ABSOLUTE.0 != 0 {
            return;
        }
        self.x = self.x.saturating_add(mouse.lLastX);
        self.y = self.y.saturating_add(mouse.lLastY);
    }

    fn take(&mut self) -> Option<(i32, i32)> {
        if self.x == 0 && self.y == 0 {
            return None;
        }
        let motion = std::mem::take(self);
        Some((motion.x, motion.y))
    }
}

struct Session {
    queue: Queue,
    id: String,
    clip: RECT,
    motion: Motion,
    sent: Option<Instant>,
    renewed: Instant,
}

thread_local! {
    static ACTIVE: RefCell<Option<Session>> = const { RefCell::new(None) };
}

fn foreground(hwnd: HWND) -> bool {
    unsafe {
        GetForegroundWindow() == hwnd
            && !IsIconic(hwnd).as_bool()
            && IsWindowVisible(hwnd).as_bool()
    }
}

fn device(hwnd: HWND, flags: RAWINPUTDEVICE_FLAGS) -> RAWINPUTDEVICE {
    RAWINPUTDEVICE {
        usUsagePage: 1,
        usUsage: 2,
        dwFlags: flags,
        hwndTarget: hwnd,
    }
}

// Don't replace another mouse registration in this process.
fn mouse_available() -> bool {
    let mut devices = [RAWINPUTDEVICE::default(); 32];
    let mut count = devices.len() as u32;
    let n = unsafe {
        GetRegisteredRawInputDevices(Some(devices.as_mut_ptr()), &mut count, DEVICE_SIZE)
    };
    devices.get(..n as usize).is_some_and(|entries| {
        !entries
            .iter()
            .any(|d| d.usUsagePage == 1 && matches!(d.usUsage, 0 | 2))
    })
}

fn clip_area(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    let mut origin = POINT::default();
    unsafe {
        GetClientRect(hwnd, &mut rect).ok()?;
        if !ClientToScreen(hwnd, &mut origin).as_bool() {
            return None;
        }
    }
    let desktop = unsafe {
        let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        RECT {
            left,
            top,
            right: left + GetSystemMetrics(SM_CXVIRTUALSCREEN),
            bottom: top + GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    };
    // Never replace another owner's restriction, including one larger than this window.
    if current_clip() != Some(desktop) {
        return None;
    }
    let client = RECT {
        left: origin.x,
        top: origin.y,
        right: origin.x + rect.right,
        bottom: origin.y + rect.bottom,
    };
    visible_bounds(client, desktop)
}

fn current_clip() -> Option<RECT> {
    let mut rect = RECT::default();
    unsafe {
        GetClipCursor(&mut rect).ok()?;
    }
    Some(rect)
}

fn visible_bounds(client: RECT, desktop: RECT) -> Option<RECT> {
    let area = RECT {
        left: client.left.max(desktop.left) + 8,
        top: client.top.max(desktop.top) + 8,
        right: client.right.min(desktop.right) - 8,
        bottom: client.bottom.min(desktop.bottom) - 8,
    };
    (area.right - area.left >= 48 && area.bottom - area.top >= 48).then_some(area)
}

fn unregister() {
    unsafe {
        let _ = RegisterRawInputDevices(&[device(HWND::default(), RIDEV_REMOVE)], DEVICE_SIZE);
    }
}

fn begin(queue: &Queue, id: &str) -> bool {
    let hwnd = HWND(queue.hwnd as _);
    if !foreground(hwnd) || !mouse_available() || ACTIVE.with_borrow(Option::is_some) {
        return false;
    }
    let Some(clip) = clip_area(hwnd) else {
        return false;
    };
    unsafe {
        // Input focus belongs to the out-of-process WebView child. Target the
        // parent explicitly, checking its foreground identity before reading each packet.
        if RegisterRawInputDevices(&[device(hwnd, RIDEV_INPUTSINK)], DEVICE_SIZE).is_err() {
            return false;
        }
        if SetTimer(Some(hwnd), TIMER, 12, None) == 0
            || !foreground(hwnd)
            || ClipCursor(Some(&clip)).is_err()
        {
            let _ = KillTimer(Some(hwnd), TIMER);
            unregister();
            return false;
        }
    }
    let now = Instant::now();
    ACTIVE.set(Some(Session {
        queue: queue.clone(),
        id: id.to_owned(),
        clip,
        motion: Motion::default(),
        sent: None,
        renewed: now,
    }));
    true
}

pub(super) fn command(queue: &Queue, action: &str, id: &str) -> bool {
    if uuid::Uuid::parse_str(id).is_err() {
        return false;
    }
    match action {
        "start" => begin(queue, id),
        "renew" => ACTIVE.with_borrow_mut(|active| {
            if let Some(s) = active
                && s.id == id
                && s.renewed.elapsed() < LEASE
            {
                s.renewed = Instant::now();
                true
            } else {
                false
            }
        }),
        "stop" if ACTIVE.with_borrow(|a| a.as_ref().is_some_and(|s| s.id == id)) => {
            release();
            true
        }
        _ => false,
    }
}

pub(super) fn release() {
    let Some(s) = ACTIVE.take() else { return };
    unsafe {
        let _ = KillTimer(Some(HWND(s.queue.hwnd as _)), TIMER);
        if current_clip() == Some(s.clip) {
            let _ = ClipCursor(None);
        }
    }
    unregister();
    s.queue.send(Event::Reply(
        json!({"kind":"seatMouse","session":s.id,"closed":true}),
    ));
}

fn due(sent: Option<Instant>, now: Instant) -> bool {
    sent.is_none_or(|last| now.duration_since(last) >= MOTION_INTERVAL)
}

fn flush(s: &mut Session) {
    let now = Instant::now();
    if !due(s.sent, now) {
        return;
    }
    if let Some((dx, dy)) = s.motion.take() {
        s.sent = Some(now);
        s.queue.send(Event::Reply(
            json!({"kind":"seatMouse","session":s.id,"dx":dx,"dy":dy}),
        ));
    }
}

// Watchdog remains on the window thread if the page stalls or disappears.
pub(super) fn tick(hwnd: HWND) {
    if !foreground(hwnd)
        || ACTIVE.with_borrow(|a| {
            a.as_ref()
                .is_some_and(|s| s.renewed.elapsed() >= LEASE || current_clip() != Some(s.clip))
        })
    {
        release();
        return;
    }
    ACTIVE.with_borrow_mut(|active| {
        if let Some(s) = active {
            flush(s)
        }
    });
}

pub(super) fn input(hwnd: HWND, param: LPARAM) {
    if unsafe { GetForegroundWindow() } != hwnd
        || ACTIVE.with_borrow(|a| a.as_ref().is_some_and(|s| s.renewed.elapsed() >= LEASE))
    {
        release();
        return;
    }
    ACTIVE.with_borrow_mut(|active| {
        let Some(s) = active else { return };
        let mut packet = RAWINPUT::default();
        let mut bytes = size_of::<RAWINPUT>() as u32;
        // WM_INPUT supplies a handle. Only read the mouse union after checking the type and length.
        unsafe {
            let read = GetRawInputData(
                HRAWINPUT(param.0 as _),
                RID_INPUT,
                Some((&raw mut packet).cast()),
                &mut bytes,
                size_of::<RAWINPUTHEADER>() as u32,
            );
            if read as usize != size_of::<RAWINPUT>() || packet.header.dwType != RIM_TYPEMOUSE.0 {
                return;
            }
            s.motion.add(packet.data.mouse);
        }
        flush(s);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn relative(x: i32, y: i32) -> RAWMOUSE {
        RAWMOUSE {
            lLastX: x,
            lLastY: y,
            ..Default::default()
        }
    }
    #[test]
    fn coalesces_relative_packets_without_replaying_or_forwarding_absolute_coordinates() {
        let mut m = Motion::default();
        m.add(relative(11, -21));
        m.add(RAWMOUSE {
            usFlags: MOUSE_MOVE_ABSOLUTE,
            ..relative(65535, 65535)
        });
        m.add(relative(-5, 9));
        assert_eq!(m.take(), Some((6, -12)));
        assert_eq!(m.take(), None);
        m.add(relative(0, 0));
        assert_eq!(m.take(), None);
    }
    #[test]
    fn first_motion_is_immediate_and_high_rate_input_is_batched() {
        let now = Instant::now();
        assert!(due(None, now));
        assert!(!due(Some(now), now + Duration::from_millis(2)));
        assert!(due(Some(now), now + Duration::from_millis(3)));
    }

    #[test]
    fn clip_respects_partial_visibility_and_negative_monitors() {
        let desktop = RECT {
            left: -1920,
            right: 1920,
            top: 0,
            bottom: 1080,
        };
        let client = RECT {
            left: -2100,
            right: -300,
            top: 100,
            bottom: 900,
        };
        assert_eq!(
            visible_bounds(client, desktop),
            Some(RECT {
                left: -1912,
                right: -308,
                top: 108,
                bottom: 892
            })
        );
        assert!(
            visible_bounds(
                RECT {
                    right: -1900,
                    ..client
                },
                desktop
            )
            .is_none()
        );
        assert!(
            visible_bounds(
                RECT {
                    top: 1100,
                    bottom: 1500,
                    ..client
                },
                desktop
            )
            .is_none()
        );
    }
}
