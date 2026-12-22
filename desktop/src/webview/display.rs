//! Read-only per-window output capability. Never toggle the OS display mode.
use serde_json::{Value, json};
use windows::Win32::{
    Devices::Display::*,
    Foundation::*,
    Graphics::{
        Dxgi::{Common::DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, *},
        Gdi::*,
    },
};
use windows_core::Interface;
#[path = "display_probe.rs"]
mod probe;

// Only query the two known package families for this Windows user.
// Registration is a hint for troubleshooting, never a playback prerequisite.
pub(crate) fn video_extensions() -> Value {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetPackagesByPackageFamily(
            family: *const u16,
            count: *mut u32,
            names: *mut *mut u16,
            length: *mut u32,
            buffer: *mut u16,
        ) -> i32;
    }
    let installed = |family: &str| {
        let name: Vec<u16> = family.encode_utf16().chain([0]).collect();
        let (mut count, mut length) = (0, 0);
        let rc = unsafe {
            GetPackagesByPackageFamily(
                name.as_ptr(),
                &mut count,
                std::ptr::null_mut(),
                &mut length,
                std::ptr::null_mut(),
            )
        };
        if rc == 0 || rc == ERROR_INSUFFICIENT_BUFFER.0 as i32 {
            Some(count > 0)
        } else {
            None
        }
    };
    json!({
        "av1":installed("Microsoft.AV1VideoExtension_8wekyb3d8bbwe"),
        "h265":installed("Microsoft.HEVCVideoExtension_8wekyb3d8bbwe")
    })
}

fn active_path(name: &[u16; 32]) -> Option<DISPLAYCONFIG_PATH_INFO> {
    unsafe {
        let flags = QDC_ONLY_ACTIVE_PATHS;
        let (mut n, mut m) = (0, 0);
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
        for p in &paths[..n as usize] {
            let mut src = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            src.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                size: std::mem::size_of_val(&src) as u32,
                adapterId: p.sourceInfo.adapterId,
                id: p.sourceInfo.id,
            };
            if DisplayConfigGetDeviceInfo(&mut src.header) != 0 || src.viewGdiDeviceName != *name {
                continue;
            }
            if paths[..n as usize]
                .iter()
                .filter(|other| {
                    other.sourceInfo.adapterId == p.sourceInfo.adapterId
                        && other.sourceInfo.id == p.sourceInfo.id
                })
                .count()
                != 1
            {
                return None; // A cloned desktop has no unique physical target.
            }
            return Some(*p);
        }
        None
    }
}
pub(crate) fn current(window: usize) -> Option<Value> {
    let monitor = unsafe { MonitorFromWindow(HWND(window as _), MONITOR_DEFAULTTONEAREST) };
    monitor_info(monitor.0 as usize)
}
pub(crate) fn monitor_info(handle: usize) -> Option<Value> {
    let monitor = HMONITOR(handle as _);
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        for a in 0..16 {
            let Ok(adapter) = factory.EnumAdapters1(a) else {
                break;
            };
            for i in 0..32 {
                let Ok(output) = adapter.EnumOutputs(i) else {
                    break;
                };
                let Ok(out) = output.cast::<IDXGIOutput6>() else {
                    continue;
                };
                let Ok(desc) = out.GetDesc1() else { continue };
                if desc.Monitor != monitor {
                    continue;
                }
                let active = desc.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;
                let adapter_desc = adapter.GetDesc1().ok()?;
                let name = String::from_utf16_lossy(&adapter_desc.Description);
                let driver = adapter.CheckInterfaceSupport(&IDXGIDevice::IID).ok();
                let mut info = json!({
                    "active":active,"peak":desc.MaxLuminance,"white":if active {None} else {Some(80.)},
                    "bits":desc.BitsPerColor,"sustained":desc.MaxFullFrameLuminance,
                    "minimum":desc.MinLuminance,
                    "gpu":name.trim_end_matches(char::from(0)),
                    "device":format!("{}-{}-{}-{}-{:?}",adapter_desc.VendorId,adapter_desc.DeviceId,
                        adapter_desc.AdapterLuid.LowPart,i,driver)
                });
                if let Some(path) = active_path(&desc.DeviceName) {
                    probe::attach(
                        &mut info,
                        &path,
                        &desc.DeviceName,
                        handle,
                        adapter_desc.VendorId,
                    );
                }
                return Some(info);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "read current Windows primary display and DDC capabilities"]
    fn read_active_output() {
        let initial = super::current(0).unwrap();
        let mut info = initial.clone();
        for _ in 0..60 {
            if !info["ddc"].is_null() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(125));
            info = super::current(0).unwrap();
        }
        assert_eq!(initial["displayId"], info["displayId"]);
        assert!(info["panelHdr"].is_null());
        for field in ["displayId", "device", "gpu"] {
            info.as_object_mut().unwrap().remove(field);
        }
        println!("{info}");
    }
}
