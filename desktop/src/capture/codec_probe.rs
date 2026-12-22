//! Off the capture thread. Never open a duplication session or sample a live window.
use super::*;
use std::sync::OnceLock;
use windows::Win32::Graphics::Dxgi::{Common::DXGI_FORMAT_NV12, IDXGIDevice};

fn dimensions(params: &Value) -> Result<Video> {
    let v: Video = serde_json::from_value(params.clone())?;
    ensure!(
        matches!(
            (v.width, v.height),
            (1280, 720) | (1920, 1080) | (2560, 1440)
        ) && (1..=60).contains(&v.fps),
        "Invalid probe dimensions"
    );
    Ok(v)
}

pub(super) fn measure(p: &Value) -> Result<Value> {
    let v = dimensions(p)?;
    let gpu = match Source::parse(p["sourceId"].as_str().unwrap_or(""))? {
        Source::Screen(handle) => dxgi_screen::probe_device(handle)?,
        Source::Window(_) | Source::Picked(_) => gpu::Device::new(None)?,
    };
    let desc = unsafe { gpu.device.cast::<IDXGIDevice>()?.GetAdapter()?.GetDesc()? };
    let key = (
        desc.AdapterLuid.HighPart,
        desc.AdapterLuid.LowPart,
        v.width,
        v.height,
        v.fps,
    );
    type Cache = HashMap<(i32, u32, u32, u32, u32), (Instant, Value)>;
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    let mut cache = CACHE
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| anyhow::anyhow!("Probe cache unavailable"))?;
    if let Some((at, report)) = cache.get(&key) {
        if at.elapsed() < Duration::from_secs(600) {
            let mut hit = report.clone();
            hit["cached"] = json!(true);
            return Ok(hit);
        }
    }
    let name = String::from_utf16_lossy(&desc.Description);
    let mut report = json!({"adapter":name.trim_end_matches('\0'),"cached":false,"encodeMs":{}});
    // Two immutable NV12 patterns. Warm up once, then time seven complete
    // submit-to-output round trips. A timeout excludes a transform for this run.
    let mut surfaces = Vec::new();
    for phase in [0, 61] {
        let n = (v.width * v.height) as usize;
        let mut bytes = vec![128u8; n * 3 / 2];
        for (y, row) in bytes[..n].chunks_exact_mut(v.width as usize).enumerate() {
            for (x, block) in row.chunks_mut(24).enumerate() {
                block.fill((16 + (x * 13 + y / 8 + phase) % 218) as u8)
            }
        }
        let mut tex = None;
        unsafe {
            gpu.device.CreateTexture2D(
                &D3D11_TEXTURE2D_DESC {
                    Width: v.width,
                    Height: v.height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_NV12,
                    SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                    ..Default::default()
                },
                Some(&D3D11_SUBRESOURCE_DATA {
                    pSysMem: bytes.as_ptr().cast(),
                    SysMemPitch: v.width,
                    ..Default::default()
                }),
                Some(&mut tex),
            )?;
        }
        surfaces.push(tex.context("probe surface")?);
    }
    let mut valid = 0;
    for (id, codec, q) in [
        ("h264", MFVideoFormat_H264, 35),
        ("av1", MFVideoFormat_AV1, 65),
        ("hevc", MFVideoFormat_HEVC, 35),
    ] {
        let trial = || -> Result<(String, f64)> {
            let mut enc = HardwareEncoder::open_tuned(
                &gpu.device,
                codec,
                v.width,
                v.height,
                v.fps,
                5_000_000,
                Some(q),
            )?;
            let mut times = Vec::new();
            let start = Instant::now();
            for i in 0..8 {
                while !enc.needs_input() {
                    ensure!(
                        start.elapsed() < Duration::from_millis(450),
                        "input timeout"
                    );
                    enc.poll()?;
                    if !enc.needs_input() {
                        std::thread::sleep(Duration::from_millis(1))
                    }
                }
                let t = Instant::now();
                enc.submit(
                    surfaces[i % 2].clone(),
                    i as i64 * 10_000_000 / v.fps as i64,
                )?;
                let frame = enc
                    .wait_output(Duration::from_millis(180))?
                    .context("no low latency output")?;
                ensure!(
                    !frame.annex_b.is_empty() && (i > 0 || frame.keyframe),
                    "invalid access unit"
                );
                if i > 0 {
                    times.push(t.elapsed().as_micros())
                }
            }
            times.sort_unstable();
            Ok((enc.name().to_owned(), times[3] as f64 / 1000.))
        };
        if let Ok((encoder, ms)) = trial() {
            report[id] = json!(encoder);
            report["encodeMs"][id] = json!(ms);
            valid += 1;
        } else {
            report[id] = Value::Null;
        }
    }
    if valid > 0 {
        if cache.len() >= 24 {
            cache.clear()
        }
        cache.insert(key, (Instant::now(), report.clone()));
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn probe_only_accepts_bounded_display_modes() {
        for (w, h, fps, ok) in [
            (1920, 1080, 60, true),
            (2560, 1440, 30, true),
            (1280, 720, 60, true),
            (3840, 2160, 60, false),
            (1920, 1080, 0, false),
            (1920, 1080, 120, false),
        ] {
            assert_eq!(
                dimensions(&json!({"width":w,"height":h,"fps":fps})).is_ok(),
                ok
            );
        }
    }
}

// NVIDIA's AV1 MFT can accept P010 during configuration and then reject
// ProcessInput. Use the driver's D3D11 path directly on the selected adapter.
fn nvenc_p010(device: &ID3D11Device, texture: &ID3D11Texture2D) -> Result<Vec<u8>> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn syncstage_av1_p010(
            device: *mut c_void,
            texture: *mut c_void,
            bytes: *mut u8,
            capacity: u32,
            length: *mut u32,
        ) -> i32;
    }
    let mut out = vec![0u8; 65536];
    let mut len = 0;
    // The device and input surface outlive the synchronous call. The driver
    // releases its mapping before returning. No external DLL search path.
    let status = unsafe {
        syncstage_av1_p010(
            device.as_raw(),
            texture.as_raw(),
            out.as_mut_ptr(),
            out.len() as u32,
            &mut len,
        )
    };
    ensure!(
        status == 0 && (1..=out.len()).contains(&(len as usize)),
        "NVENC AV1 P010: {status}"
    );
    out.truncate(len as usize);
    Ok(out)
}

// Probe on the default adapter without sampling the user's desktop. Return only
// synthetic access units so the caller can verify the actual bit depth in the
// sequence header. Accepting P010 alone does not prove 10-bit output.
pub(super) fn measure_hdr() -> Result<Value> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_P010, DXGI_SAMPLE_DESC};
    let gpu = gpu::Device::new(None)?;
    let desc = unsafe { gpu.device.cast::<IDXGIDevice>()?.GetAdapter()?.GetDesc()? };
    let name = String::from_utf16_lossy(&desc.Description);
    let mut report = json!({"gpu":name.trim_end_matches(char::from(0))});
    let mut data = vec![512u16 << 6; 1280 * 720 * 3 / 2];
    for (x, luma) in data[..1280 * 720].iter_mut().enumerate() {
        *luma = (480 + (x % 1280 / 128) as u16) << 6;
    }
    let mut surface = None;
    unsafe {
        gpu.device.CreateTexture2D(
            &D3D11_TEXTURE2D_DESC {
                Width: 1280,
                Height: 720,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_P010,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..Default::default()
            },
            Some(&D3D11_SUBRESOURCE_DATA {
                pSysMem: data.as_ptr().cast(),
                SysMemPitch: 2560,
                ..Default::default()
            }),
            Some(&mut surface),
        )?;
    }
    let tex = surface.context("P010 unavailable")?;
    for (key, codec) in [("av1", MFVideoFormat_AV1), ("h265", MFVideoFormat_HEVC)] {
        if codec == MFVideoFormat_AV1 && desc.VendorId == 0x10de {
            match nvenc_p010(&gpu.device, &tex) {
                Ok(bytes) => {
                    report[key] = json!(STANDARD.encode(bytes));
                    report["av1Backend"] = json!("NVENC");
                    continue;
                }
                Err(e) => report["nvencError"] = json!(e.to_string()),
            }
        }
        let trial = || -> Result<String> {
            let mut enc = HardwareEncoder::probe_p010(&gpu.device, codec)?;
            let start = Instant::now();
            while !enc.needs_input() {
                ensure!(
                    start.elapsed() < Duration::from_millis(450),
                    "P010 input timeout"
                );
                enc.poll()?;
                if !enc.needs_input() {
                    std::thread::sleep(Duration::from_millis(1))
                }
            }
            enc.submit(tex.clone(), 0)?;
            let frame = enc
                .wait_output(Duration::from_millis(350))?
                .context("no P010 output")?;
            ensure!(
                frame.keyframe && (1..=65536).contains(&frame.annex_b.len()),
                "invalid probe"
            );
            Ok(STANDARD.encode(frame.annex_b))
        };
        match trial() {
            Ok(bytes) => report[key] = json!(bytes),
            Err(err) => {
                report[key] = Value::Null;
                report[format!("{key}Error")] = json!(format!("{err:#}"));
            }
        }
    }
    Ok(report)
}
