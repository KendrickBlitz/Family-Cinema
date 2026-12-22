//! Per-window, read-only monitor diagnostics. No private vendor commands or
//! mode changes. Keep unverified panel state separate from Windows output.
#[path = "display_metadata.rs"]
mod metadata;
use super::*;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::{CString, c_void},
    io::Read,
    path::PathBuf,
    sync::{LazyLock, Mutex, OnceLock},
    time::{Duration, Instant},
};
use windows::{
    Win32::System::{LibraryLoader::*, Registry::*, SystemInformation::GetSystemDirectoryW},
    core::{HSTRING, PWSTR, s, w},
};

fn header<T>(
    path: &DISPLAYCONFIG_PATH_INFO,
    kind: DISPLAYCONFIG_DEVICE_INFO_TYPE,
) -> DISPLAYCONFIG_DEVICE_INFO_HEADER {
    DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: kind,
        size: size_of::<T>() as u32,
        adapterId: path.targetInfo.adapterId,
        id: path.targetInfo.id,
    }
}

fn windows_state(path: &DISPLAYCONFIG_PATH_INFO, info: &mut Value) {
    // SDK 26100 DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2. Bit 5 is only
    // user intent. activeColorMode distinguishes actual HDR from WCG.
    #[repr(C)]
    struct Color {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        flags: u32,
        encoding: u32,
        bits: u32,
        mode: u32,
    }
    let mut color = Color {
        header: header::<Color>(path, DISPLAYCONFIG_DEVICE_INFO_TYPE(15)),
        flags: 0,
        encoding: 0,
        bits: 0,
        mode: 0,
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut color.header) } == 0 {
        info["windowsHdr"] = json!(color.mode == 2);
        info["hdrSupported"] = json!(color.flags & 16 != 0 && color.flags & 8 == 0);
    }
    if info["active"] == true {
        let mut white = DISPLAYCONFIG_SDR_WHITE_LEVEL {
            header: header::<DISPLAYCONFIG_SDR_WHITE_LEVEL>(
                path,
                DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
            ),
            SDRWhiteLevel: 0,
        };
        if unsafe { DisplayConfigGetDeviceInfo(&mut white.header) } == 0 && white.SDRWhiteLevel > 0
        {
            info["white"] = json!(white.SDRWhiteLevel as f32 * 0.08);
        }
    }
}

fn edid(path: &str) -> Option<Value> {
    let mut parts = path.strip_prefix(r"\\?\DISPLAY#")?.split('#');
    let (model, instance) = (parts.next()?, parts.next()?);
    if [model, instance]
        .iter()
        .any(|s| s.is_empty() || s.contains(['\\', '/']))
    {
        return None;
    }
    let key = HSTRING::from(format!(
        r"SYSTEM\CurrentControlSet\Enum\DISPLAY\{model}\{instance}\Device Parameters"
    ));
    let mut bytes = vec![0u8; 128 * 256];
    let mut len = bytes.len() as u32;
    unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            &key,
            w!("EDID"),
            RRF_RT_REG_BINARY,
            None,
            Some(bytes.as_mut_ptr().cast()),
            Some(&mut len),
        )
        .ok()
        .ok()?
    };
    metadata::edid(bytes.get(..len as usize)?)
}

// Resolve optional Windows APIs dynamically to avoid a startup dependency
// on new versions of mscms.dll. Function handles live until process exit.
type Scope = unsafe extern "system" fn(LUID, u32, *mut u32) -> i32;
type DefaultProfile = unsafe extern "system" fn(u32, LUID, u32, u32, u32, *mut PWSTR) -> i32;
fn profile_file(adapter: LUID, source: u32) -> Option<PathBuf> {
    static API: OnceLock<Option<(Scope, DefaultProfile)>> = OnceLock::new();
    unsafe {
        let (scope, default) = (*API.get_or_init(|| {
            let dll = LoadLibraryExW(w!("mscms.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
            Some((
                std::mem::transmute::<_, Scope>(GetProcAddress(
                    dll,
                    s!("ColorProfileGetDisplayUserScope"),
                )?),
                std::mem::transmute::<_, DefaultProfile>(GetProcAddress(
                    dll,
                    s!("ColorProfileGetDisplayDefault"),
                )?),
            ))
        }))?;
        let mut user = 0;
        let mut name = PWSTR::null();
        // CPT_ICC, CPST_EXTENDED_DISPLAY_COLOR_MODE. Never substitute an SDR profile.
        if scope(adapter, source, &mut user) < 0
            || default(user, adapter, source, 0, 8, &mut name) < 0
            || name.is_null()
        {
            return None;
        }
        let result = name.to_string();
        LocalFree(Some(HLOCAL(name.0.cast())));
        let file = PathBuf::from(result.ok()?);
        let mut dir = [0u16; 512];
        let len = GetSystemDirectoryW(Some(&mut dir)) as usize;
        if len == 0 || len >= dir.len() {
            return None;
        }
        let dir = PathBuf::from(String::from_utf16(&dir[..len]).ok()?);
        let name = file.file_name()?;
        if name.to_string_lossy().contains(':') {
            return None;
        }
        Some(dir.join(r"spool\drivers\color").join(name))
    }
}

fn icc(adapter: LUID, source: u32) -> Option<Value> {
    let mut buf = Vec::new();
    let f = std::fs::File::open(profile_file(adapter, source)?).ok()?;
    const LIMIT: u64 = 8 * 1024 * 1024;
    if f.metadata().ok()?.len() > LIMIT {
        return None;
    }
    f.take(LIMIT).read_to_end(&mut buf).ok()?;
    metadata::icc(&buf)
}

fn ddc(handle: usize) -> Option<Value> {
    unsafe {
        let mon = HMONITOR(handle as _);
        let mut n = 0;
        GetNumberOfPhysicalMonitorsFromHMONITOR(mon, &mut n).ok()?;
        if n != 1 {
            return None;
        }
        let mut list = [PHYSICAL_MONITOR::default()];
        GetPhysicalMonitorsFromHMONITOR(mon, &mut list).ok()?;
        let target = list[0].hPhysicalMonitor;
        let mut len = 0;
        let mut caps = Vec::new();
        let supported =
            GetCapabilitiesStringLength(target, &mut len) != 0 && (1..=8192).contains(&len) && {
                caps.resize(len as usize, 0);
                CapabilitiesRequestAndCapabilitiesReply(target, &mut caps) != 0
            };
        let _ = DestroyPhysicalMonitors(&list);
        let mccs = std::str::from_utf8(&caps)
            .ok()
            .and_then(|s| s.split_once("mccs_ver(")?.1.split_once(')').map(|p| p.0))
            .filter(|s| s.len() <= 8 && s.bytes().all(|b| b.is_ascii_digit() || b == b'.'));
        Some(json!({"supported":supported,"mccs":mccs}))
    }
}

// NVAPI's documented NV_COLOR_DATA_V5. Only GET is used, and the driver
// display id must correspond to the window's GDI source, never the primary.
#[cfg(target_arch = "x86_64")]
fn signal(device: &str) -> Option<Value> {
    type Query = unsafe extern "C" fn(u32) -> *const c_void;
    type Init = unsafe extern "C" fn() -> i32;
    type Resolve = unsafe extern "C" fn(*const i8, *mut u32) -> i32;
    type Read = unsafe extern "C" fn(u32, *mut Color) -> i32;
    #[repr(C)]
    #[derive(Default)]
    struct Color {
        version: u32,
        size: u16,
        cmd: u8,
        pad: u8,
        format: u8,
        colorimetry: u8,
        range: u8,
        reserved: u8,
        bpc: u32,
        policy: u32,
        depth: u32,
    }
    const _: () = assert!(size_of::<Color>() == 24);
    static API: OnceLock<Option<(Resolve, Read)>> = OnceLock::new();
    unsafe {
        let (resolve, read) = (*API.get_or_init(|| {
            let dll = LoadLibraryExW(w!("nvapi64.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
            let query =
                std::mem::transmute::<_, Query>(GetProcAddress(dll, s!("nvapi_QueryInterface"))?);
            let init = query(0x0150e828);
            let lookup = query(0xae457190);
            let get = query(0x92f9d80d);
            if init.is_null()
                || lookup.is_null()
                || get.is_null()
                || std::mem::transmute::<_, Init>(init)() != 0
            {
                return None;
            }
            Some((
                std::mem::transmute::<_, Resolve>(lookup),
                std::mem::transmute::<_, Read>(get),
            ))
        }))?;
        let device = CString::new(device).ok()?;
        let mut id = 0;
        let mut color = Color {
            version: 24 | (5 << 16),
            size: 24,
            cmd: 1,
            ..Default::default()
        };
        if resolve(device.as_ptr(), &mut id) != 0 || read(id, &mut color) != 0 {
            return None;
        }
        let format = match color.format {
            0 => "RGB",
            1 => "YCbCr422",
            2 => "YCbCr444",
            3 => "YCbCr420",
            _ => "unknown",
        };
        let range = match color.range {
            0 => "full",
            1 => "limited",
            _ => "unknown",
        };
        let bits = [0, 6, 8, 10, 12, 16]
            .get(color.bpc as usize)
            .copied()
            .filter(|&b| b != 0);
        Some(json!({"format":format,"range":range,"bits":bits}))
    }
}

#[cfg(not(target_arch = "x86_64"))]
fn signal(_: &str) -> Option<Value> {
    None
}

#[derive(Default)]
struct Device {
    metadata: Option<(Instant, Value, Value)>,
    driver: Option<(Instant, bool, Value)>,
    ddc: Option<Value>,
    busy: bool,
}
static CACHE: LazyLock<Mutex<HashMap<String, Device>>> = LazyLock::new(Default::default);

pub(super) fn attach(
    info: &mut Value,
    path: &DISPLAYCONFIG_PATH_INFO,
    name: &[u16; 32],
    handle: usize,
    vendor: u32,
) {
    windows_state(path, info);
    let mut dst = DISPLAYCONFIG_TARGET_DEVICE_NAME {
        header: header::<DISPLAYCONFIG_TARGET_DEVICE_NAME>(
            path,
            DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
        ),
        ..Default::default()
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut dst.header) } != 0 || dst.monitorDevicePath[0] == 0
    {
        return;
    }
    let target = String::from_utf16_lossy(&dst.monitorDevicePath)
        .trim_end_matches('\0')
        .to_ascii_uppercase();
    let id = format!("display-{:x}", Sha256::digest(target.as_bytes()));
    info["displayId"] = json!(&id);
    // No standardized active panel HDR bit exists in MCCS 2.1. Never
    // reinterpret display presets, vendor codes or PQ output as confirmation.
    info["panelHdr"] = Value::Null;
    let source = String::from_utf16_lossy(name)
        .trim_end_matches('\0')
        .to_owned();
    let active = info["active"] == true;
    let cache_key = format!("{id}/{source}/{handle}/{vendor}");
    let Ok(mut cache) = CACHE.lock() else { return };
    if cache.len() >= 32 && !cache.contains_key(&cache_key) {
        cache.retain(|_, dev| dev.busy);
        if cache.len() >= 32 {
            return;
        }
    }
    let entry = cache.entry(cache_key.clone()).or_default();
    // Atomic updates on this small entry only. No locks during display I/O.
    let refresh = match &entry.metadata {
        Some((stamp, raw, profile)) if stamp.elapsed() < Duration::from_secs(3) => {
            info["edid"] = raw.clone();
            info["icc"] = profile.clone();
            false
        }
        _ => true,
    };
    let mut launch = false;
    let need_ddc = entry.ddc.is_none();
    info["ddc"] = entry.ddc.clone().unwrap_or_default();
    if let Some((stamp, mode, report)) = &entry.driver
        && *mode == active
        && stamp.elapsed() < Duration::from_secs(15)
    {
        info["signal"] = report.clone();
    } else if !entry.busy {
        entry.busy = true;
        launch = true;
    }
    drop(cache);
    if launch {
        // Some monitors take seconds to answer DDC. The next display poll
        // receives the result. There is no render-thread wait or frame I/O.
        let key = cache_key.clone();
        let task = std::thread::Builder::new()
            .name("display-probe".into())
            .spawn(move || {
                let report = if vendor == 0x10de {
                    signal(&source)
                } else {
                    None
                };
                let ddc = if need_ddc { ddc(handle) } else { None };
                if let Ok(mut cache) = CACHE.lock()
                    && let Some(entry) = cache.get_mut(&key)
                {
                    entry.driver = Some((Instant::now(), active, report.unwrap_or_default()));
                    if need_ddc {
                        entry.ddc = Some(ddc.unwrap_or_default());
                    }
                    entry.busy = false;
                }
            });
        if task.is_err()
            && let Ok(mut cache) = CACHE.lock()
            && let Some(entry) = cache.get_mut(&cache_key)
        {
            entry.busy = false;
        }
    }
    if refresh {
        let raw = edid(&target).unwrap_or_default();
        let profile = icc(path.targetInfo.adapterId, path.sourceInfo.id).unwrap_or_default();
        if let Ok(mut cache) = CACHE.lock()
            && let Some(entry) = cache.get_mut(&cache_key)
        {
            entry.metadata = Some((Instant::now(), raw.clone(), profile.clone()));
        }
        info["edid"] = raw;
        info["icc"] = profile;
    }
}
