//! Only the separate worker changes the target. It already holds a handle to
//! the host before enabling HDR, so a host crash cannot lose the restore request.
use super::bridge::{Event, Queue};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    mem::size_of,
    os::windows::process::CommandExt,
    process::{Child, Command},
    sync::{OnceLock, mpsc},
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Devices::Display::*, Foundation::*, Graphics::Gdi::*, System::Threading::*,
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, Owned},
};

#[derive(Clone)]
struct Target {
    luid: LUID,
    id: u32,
    key: String,
}
impl Target {
    fn header<T>(&self, kind: i32) -> DISPLAYCONFIG_DEVICE_INFO_HEADER {
        DISPLAYCONFIG_DEVICE_INFO_HEADER {
            adapterId: self.luid,
            id: self.id,
            r#type: DISPLAYCONFIG_DEVICE_INFO_TYPE(kind),
            size: size_of::<T>() as u32,
        }
    }
    fn query(&self) -> Option<Color> {
        // SDK 26100 DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2 and older SDK
        // DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO share this prefix. A 10-bit
        // WCG desktop does not imply HDR. Never use the legacy setter on WCG.
        #[repr(C)]
        struct Info {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
            flags: u32,
            encoding: u32,
            bits: u32,
            mode: u32,
        }
        let mut p = Info {
            header: self.header::<Info>(15),
            flags: 0,
            encoding: 0,
            bits: 0,
            mode: 0,
        };
        unsafe {
            if DisplayConfigGetDeviceInfo(&mut p.header) == 0 {
                return Some(Color::decode(p.flags, true));
            }
            p.header.r#type = DISPLAYCONFIG_DEVICE_INFO_TYPE(9);
            p.header.size -= 4;
            if DisplayConfigGetDeviceInfo(&mut p.header) == 0 {
                return Some(Color::decode(p.flags, false));
            }
        }
        None
    }
    fn set(&self, legacy: bool, enable: bool) -> bool {
        #[repr(C)]
        struct Set {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
            enable: u32,
        }
        let p = Set {
            header: self.header::<Set>(if legacy { 10 } else { 16 }),
            enable: u32::from(enable),
        };
        unsafe { DisplayConfigSetDeviceInfo(&p.header) == 0 }
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
struct Color {
    supported: bool,
    enabled: bool,
    legacy: bool,
}
impl Color {
    fn decode(flags: u32, modern: bool) -> Self {
        if modern {
            Self {
                supported: flags & 16 != 0 && flags & 8 == 0,
                enabled: flags & 32 != 0,
                legacy: false,
            }
        } else {
            Self {
                supported: flags & 13 == 1,
                enabled: flags & 2 != 0,
                legacy: true,
            }
        }
    }
}
fn screen(hwnd: usize) -> Option<Target> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    unsafe {
        let mon = MonitorFromWindow(HWND(hwnd as _), MONITOR_DEFAULTTONULL);
        if mon.is_invalid() || !GetMonitorInfoW(mon, &mut info.monitorInfo).as_bool() {
            return None;
        }
    }
    target(Some(&info.szDevice), None)
}
fn target(name: Option<&[u16; 32]>, key: Option<&str>) -> Option<Target> {
    unsafe {
        let (mut n, mut m) = (0, 0);
        let flags = QDC_ONLY_ACTIVE_PATHS;
        GetDisplayConfigBufferSizes(flags, &mut n, &mut m)
            .ok()
            .ok()?;
        if n == 0 || n > 128 || m > 512 {
            return None;
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); n as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); m as usize];
        QueryDisplayConfig(
            flags,
            &mut n,
            paths.as_mut_ptr(),
            &mut m,
            modes.as_mut_ptr(),
            None,
        )
        .ok()
        .ok()?;
        let mut found = None;
        for path in &paths[..n as usize] {
            let mut src = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            src.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
                adapterId: path.sourceInfo.adapterId,
                id: path.sourceInfo.id,
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
            };
            if DisplayConfigGetDeviceInfo(&mut src.header) != 0 {
                continue;
            }
            if name.is_some_and(|s| *s != src.viewGdiDeviceName) {
                continue;
            }
            // A cloned desktop can have multiple physical outputs. Do not guess.
            if paths[..n as usize]
                .iter()
                .filter(|p| {
                    p.sourceInfo.id == path.sourceInfo.id
                        && p.sourceInfo.adapterId == path.sourceInfo.adapterId
                })
                .count()
                != 1
            {
                if name.is_some() {
                    return None;
                }
                continue;
            }
            let mut t = Target {
                luid: path.targetInfo.adapterId,
                id: path.targetInfo.id,
                key: String::new(),
            };
            let mut dst = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            dst.header = t.header::<DISPLAYCONFIG_TARGET_DEVICE_NAME>(2);
            if DisplayConfigGetDeviceInfo(&mut dst.header) != 0 || dst.monitorDevicePath[0] == 0 {
                continue;
            }
            let path = String::from_utf16_lossy(&dst.monitorDevicePath);
            t.key = format!("{:x}", Sha256::digest(path.as_bytes()));
            if key.is_some_and(|s| s != t.key) {
                continue;
            }
            if found.is_some() {
                return None;
            }
            found = Some(t);
        }
        found
    }
}

// Each guard owns one physical screen. A separate profile may observe its
// output but cannot take it over. Only process-local random events cross IPC.
const MANUAL: i32 = 21;
const BUSY: i32 = 22;
const FAILED: i32 = 23;
const EXTERNAL: i32 = 24;
fn event_name(nonce: &str, suffix: &str) -> HSTRING {
    HSTRING::from(format!("Local\\SyncStage3D.HDR.{nonce}.{suffix}"))
}
fn guard() -> Result<i32> {
    let mut args = std::env::args().skip(2);
    let pid = args.next().context("pid")?.parse::<u32>()?;
    let hwnd = args.next().context("window")?.parse::<usize>()?;
    let nonce = args.next().context("nonce")?;
    let key = args.next().context("display")?;
    ensure!(
        uuid::Uuid::parse_str(&nonce).is_ok() && key.len() == 64,
        "guard arguments"
    );
    let mut actual = 0;
    let (host, stop, ready, _lock) = unsafe {
        let host = Owned::new(OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )?);
        GetWindowThreadProcessId(HWND(hwnd as _), Some(&mut actual));
        let mut image = [0u16; 32768];
        let mut len = image.len() as u32;
        QueryFullProcessImageNameW(
            *host,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(image.as_mut_ptr()),
            &mut len,
        )?;
        use std::os::windows::ffi::OsStringExt;
        ensure!(
            actual == pid
                && std::env::current_exe()?.as_os_str()
                    == std::ffi::OsString::from_wide(&image[..len as usize]),
            "owner"
        );
        let stop = Owned::new(OpenEventW(
            SYNCHRONIZATION_SYNCHRONIZE,
            false,
            &event_name(&nonce, "stop"),
        )?);
        let ready = Owned::new(OpenEventW(
            EVENT_MODIFY_STATE,
            false,
            &event_name(&nonce, "ready"),
        )?);
        let lock = Owned::new(CreateMutexW(None, false, &event_name(&key, "owner"))?);
        if GetLastError() == ERROR_ALREADY_EXISTS {
            return Ok(BUSY);
        }
        (host, stop, ready, lock)
    };
    let ended = |ms| unsafe { WaitForMultipleObjects(&[*host, *stop], false, ms) != WAIT_TIMEOUT };
    let t = screen(hwnd)
        .filter(|t| t.key == key)
        .context("display moved")?;
    let initial = t.query().context("display query")?;
    if initial.enabled {
        return Ok(EXTERNAL);
    }
    ensure!(initial.supported && !ended(0), "not eligible");
    ensure!(t.set(initial.legacy, true), "enable failed");
    // From this point on every exit must go through restore or acknowledge
    // that the user already turned it off. Never toggle on an unknown target.
    let deadline = Instant::now() + Duration::from_secs(6);
    let mut activated = false;
    let mut off_since = None;
    loop {
        if let Some(state) = t.query() {
            if state.enabled {
                off_since = None;
                if !activated {
                    if unsafe { SetEvent(*ready) }.is_err() {
                        break;
                    }
                    activated = true;
                }
            } else if activated
                && off_since.get_or_insert_with(Instant::now).elapsed() > Duration::from_millis(250)
            {
                return Ok(MANUAL);
            }
        }
        if ended(if activated { 200 } else { 50 }) || (!activated && Instant::now() > deadline) {
            break;
        }
    }
    let mut changed = false;
    for _ in 0..35 {
        // Re-resolve by monitor device path. Never address the new occupant
        // of a disconnected output using stale adapter coordinates.
        if let Some(t) = target(None, Some(&key))
            && let Some(state) = t.query()
        {
            if !state.enabled {
                if activated || changed {
                    return Ok(0);
                }
            } else if !changed && state.legacy == initial.legacy {
                changed = t.set(initial.legacy, false);
            }
        }
        thread::sleep(Duration::from_millis(150));
    }
    Ok(FAILED)
}
pub(crate) fn run_guard() -> i32 {
    guard().unwrap_or(FAILED)
}

struct Lease {
    child: Child,
    stop: Owned<HANDLE>,
    key: String,
}
impl Lease {
    fn stop(&mut self) -> bool {
        unsafe {
            let _ = SetEvent(*self.stop);
        }
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            match self.child.try_wait() {
                Ok(Some(status)) => {
                    return status
                        .code()
                        .is_some_and(|code| matches!(code, 0 | MANUAL | EXTERNAL));
                }
                Ok(None) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(25));
                }
                _ => return false,
            }
        }
    }
    fn start(hwnd: usize, t: &Target) -> Result<Result<Self, i32>> {
        let nonce = uuid::Uuid::new_v4().to_string();
        let stop = unsafe {
            Owned::new(CreateEventW(
                None,
                true,
                false,
                &event_name(&nonce, "stop"),
            )?)
        };
        let ready = unsafe {
            Owned::new(CreateEventW(
                None,
                true,
                false,
                &event_name(&nonce, "ready"),
            )?)
        };
        let child = Command::new(std::env::current_exe()?)
            .creation_flags(CREATE_NO_WINDOW.0)
            .arg("--viewer-hdr-guard")
            .arg(std::process::id().to_string())
            .arg(hwnd.to_string())
            .arg(nonce)
            .arg(&t.key)
            .spawn()?;
        let mut lease = Self {
            child,
            stop,
            key: t.key.clone(),
        };
        let start = Instant::now();
        loop {
            if let Some(status) = lease.child.try_wait()? {
                return Ok(Err(status.code().unwrap_or(FAILED)));
            }
            if unsafe { WaitForSingleObject(*ready, 40) } == WAIT_OBJECT_0 {
                return Ok(Ok(lease));
            }
            if start.elapsed() > Duration::from_secs(8) {
                lease.stop();
                return Ok(Err(FAILED));
            }
        }
    }
}
#[derive(Default)]
struct Session {
    owner: Option<Lease>,
    manual: std::collections::HashSet<String>,
    external: std::collections::HashSet<String>,
}
impl Session {
    fn release(&mut self) -> bool {
        self.owner.take().is_none_or(|mut o| o.stop())
    }
    fn run(&mut self, hwnd: usize, action: &str) -> Value {
        let mut failure = None;
        if let Some(o) = &mut self.owner
            && let Ok(Some(status)) = o.child.try_wait()
        {
            if status.code() == Some(MANUAL) {
                self.manual.insert(o.key.clone());
            } else {
                failure = Some("failed")
            }
            self.owner = None;
        }
        if action == "release" {
            if !self.release() {
                failure = Some("failed")
            }
            self.manual.clear();
            self.external.clear();
        }
        let t = screen(hwnd);
        if action == "acquire"
            && let Some(o) = &self.owner
            && t.as_ref().is_some_and(|t| t.key != o.key)
        {
            if !self.release() {
                failure = Some("failed")
            }
        }
        if action == "acquire"
            && failure.is_none()
            && let Some(t) = &t
        {
            let current = t.query();
            if self.owner.is_none() && current.is_some_and(|c| c.enabled) {
                self.external.insert(t.key.clone());
            }
            if self.owner.is_none()
                && current.is_some_and(|c| c.supported && !c.enabled)
                && !self.manual.contains(&t.key)
                && !self.external.contains(&t.key)
            {
                match Lease::start(hwnd, t) {
                    Ok(Ok(lease)) => self.owner = Some(lease),
                    Ok(Err(BUSY)) => failure = Some("busy"),
                    Ok(Err(EXTERNAL)) => {
                        self.external.insert(t.key.clone());
                    }
                    _ => failure = Some("failed"),
                }
            }
        }
        let device = super::display::current(hwnd)
            .and_then(|v| v["device"].as_str().map(str::to_owned))
            .unwrap_or_default();
        let color = t.as_ref().and_then(Target::query);
        let enabled = color.is_some_and(|c| c.enabled);
        let supported = color.is_some_and(|c| c.supported);
        let owned = t
            .as_ref()
            .is_some_and(|t| self.owner.as_ref().is_some_and(|o| o.key == t.key));
        let manual = t.as_ref().is_some_and(|t| {
            self.manual.contains(&t.key) || self.external.contains(&t.key) && !enabled
        });
        let state = failure.unwrap_or(if manual {
            "manual"
        } else if enabled && owned {
            "owned"
        } else if enabled {
            "active"
        } else if !supported {
            "unavailable"
        } else {
            "idle"
        });
        json!({"state":state,"device":device,"enabled":enabled,"supported":supported,"owned":owned})
    }
}

type Request = (usize, String, Option<(Queue, String)>);
static CONTROL: OnceLock<mpsc::Sender<Request>> = OnceLock::new();
pub(super) fn request(hwnd: usize, op: &str, reply: Option<(Queue, String)>) {
    let channel = CONTROL.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Request>();
        thread::spawn(move || {
            let mut session = Session::default();
            for (hwnd, op, reply) in rx {
                let result = session.run(hwnd, &op);
                if let Some((queue, id)) = reply {
                    queue.send(Event::Reply(json!({"id":id,"result":result})));
                }
            }
        });
        tx
    });
    let _ = channel.send((hwnd, op.to_owned(), reply));
}
pub(super) fn cleanup(hwnd: usize) {
    if CONTROL.get().is_some() {
        request(hwnd, "release", None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_wcg_from_hdr() {
        assert_eq!(
            Color::decode(17, true),
            Color {
                enabled: false,
                supported: true,
                legacy: false
            }
        );
        assert!(Color::decode(51, true).enabled);
        assert!(!Color::decode(8 | 16, true).supported);
        assert!(!Color::decode(7, false).supported);
        assert!(Color::decode(1, false).supported);
        assert!(Color::decode(3, false).enabled);
    }
}
