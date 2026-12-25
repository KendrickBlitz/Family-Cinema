use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU32, Ordering};
use windows::{
    Win32::{
        Foundation::*,
        System::{DataExchange::*, Memory::*, Registry::*},
        UI::WindowsAndMessaging::WM_APP,
    },
    core::{PCWSTR, w},
};

pub const WAKE: u32 = WM_APP + 72;
pub static PENDING: AtomicU32 = AtomicU32::new(0);
fn parse(raw: &str) -> Option<u32> {
    let path = raw.strip_prefix("syncstage://join/")?;
    let code = path.strip_suffix('/').unwrap_or(path);
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    code.parse().ok().filter(|n| *n >= 100000)
}
pub fn startup() -> Option<u32> {
    let mut args = std::env::args_os().skip(1);
    let arg = args.next()?;
    if args.next().is_some() {
        return None;
    }
    parse(arg.to_str()?)
}

const ROOT: PCWSTR = w!(r"Software\Classes\syncstage");
const COMMAND: PCWSTR = w!(r"Software\Classes\syncstage\shell\open\command");
fn write(key: PCWSTR, name: PCWSTR, value: &str) -> Result<()> {
    let wide: Vec<_> = value.encode_utf16().chain([0]).collect();
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            REG_SZ.0,
            Some(wide.as_ptr().cast()),
            (wide.len() * 2) as u32,
        )
        .ok()?;
    }
    Ok(())
}
fn registration(op: &str) -> Result<Value> {
    let exe = std::env::current_exe()?;
    let command = format!(r#""{}" "%1""#, exe.display());
    let mut buf = [0u16; 4096];
    let mut size = std::mem::size_of_val(&buf) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            COMMAND,
            PCWSTR::null(),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    let previous =
        String::from_utf16_lossy(&buf[..(size as usize / 2).saturating_sub(1).min(buf.len())]);
    let own = result.is_ok() && previous.eq_ignore_ascii_case(&command);
    match op {
        "enable" => {
            ensure!(
                own || result == ERROR_FILE_NOT_FOUND
                    || (result.is_ok()
                        && previous
                            .to_ascii_lowercase()
                            .ends_with(r#"\syncstage3d.exe" "%1""#)),
                "协议已被其他应用使用"
            );
            write(ROOT, PCWSTR::null(), "URL:SyncStage 3D")?;
            write(ROOT, w!("URL Protocol"), "")?;
            write(COMMAND, PCWSTR::null(), &command)?;
            Ok(json!({"enabled":true}))
        }
        "disable" if own => {
            unsafe {
                RegDeleteTreeW(HKEY_CURRENT_USER, ROOT).ok()?;
            }
            Ok(json!({"enabled":false}))
        }
        _ => Ok(json!({"enabled":own})),
    }
}

// Only return a complete SyncStage invitation to the trusted lobby. Never send
// unrelated clipboard data across the WebView bridge or to a remote endpoint.
fn invite_text(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if parse(raw).is_some() {
        return Some(raw.to_owned());
    }
    let value = raw.strip_prefix("https://cinema.superbingbing.cn:12443/lab/?room=")?;
    let (room, secret) = value.split_once("#e2ee=").unwrap_or((value, ""));
    if room.len() != 6
        || room.starts_with('0')
        || !room.bytes().all(|b| b.is_ascii_digit())
        || (secret.is_empty() && value != room)
        || secret.len() > 1536
        || !secret
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.*+%".contains(&b))
    {
        return None;
    }
    Some(raw.to_owned())
}
fn clipboard() -> Option<String> {
    unsafe {
        OpenClipboard(None).ok()?;
        let value = (|| {
            let handle = HGLOBAL(GetClipboardData(13).ok()?.0);
            let len = GlobalSize(handle) / 2;
            if !(1..=4096).contains(&len) {
                return None;
            }
            let ptr = GlobalLock(handle).cast::<u16>();
            if ptr.is_null() {
                return None;
            }
            let units = std::slice::from_raw_parts(ptr, len);
            let text = units
                .iter()
                .position(|&c| c == 0)
                .and_then(|end| String::from_utf16(&units[..end]).ok());
            let _ = GlobalUnlock(handle);
            text.and_then(|raw| invite_text(&raw))
        })();
        let _ = CloseClipboard();
        value
    }
}
pub fn handle(params: &Value) -> Result<Value> {
    match params["action"].as_str().unwrap_or("") {
        "take" => Ok(json!({"code":PENDING.swap(0,Ordering::AcqRel)})),
        "clipboard" => Ok(json!({"invite":clipboard()})),
        op => registration(op),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_room_invites() {
        let room = "https://cinema.superbingbing.cn:12443/lab/?room=123456";
        assert!(invite_text(room).is_some());
        for extra in ["#e2ee=", "#abc", "&extra=1", "?room=234567"] {
            assert!(invite_text(&format!("{room}{extra}")).is_none());
        }
        assert_eq!(parse("syncstage://join/123456"), Some(123456));
        for s in [
            "123456",
            "syncstage://join/123456?x=1",
            "syncstage://join/123456#private",
            "syncstage://join/+12345",
            "syncstage://other/123456",
            "https://example.com/?room=123456#e2ee=abc",
            "secret",
        ] {
            assert!(invite_text(s).is_none());
        }
        assert!(
            invite_text("https://cinema.superbingbing.cn:12443/lab/?room=123456#e2ee=abc123")
                .is_some()
        );
    }
}
