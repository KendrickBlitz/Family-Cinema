//! Synthetic motion only. Read target bps on stdin, emit measured access units on stdout.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    io::{self, BufRead},
    process::Command,
    sync::mpsc,
    time::Instant,
};
use syncstage_desktop::hevc::HardwareEncoder;
use windows::Win32::{
    Foundation::HMODULE,
    Graphics::{Direct3D::*, Direct3D11::*, Dxgi::Common::*},
    Media::MediaFoundation::*,
    System::WinRT::*,
};

fn main() -> Result<()> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let r = probe();
    unsafe { RoUninitialize() };
    r
}
fn probe() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let codec = match args[1].as_str() {
        "av1" => MFVideoFormat_AV1,
        "h264" => MFVideoFormat_H264,
        "h265" => MFVideoFormat_HEVC,
        _ => anyhow::bail!("codec"),
    };
    let n: usize = args[2].parse()?;
    let mut device = None;
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?
    };
    let device = device.context("device")?;
    let raw = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1920x1080:rate=60",
            "-frames:v",
            "60",
            "-pix_fmt",
            "nv12",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .output()?;
    ensure!(
        raw.status.success() && raw.stdout.len() == 1920 * 1080 * 90,
        "ffmpeg fixture"
    );
    let mut textures = Vec::new();
    for data in raw.stdout.chunks_exact(1920 * 1080 * 3 / 2) {
        let mut surface = None;
        let desc = D3D11_TEXTURE2D_DESC {
            Width: 1920,
            Height: 1080,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_NV12,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            ..Default::default()
        };
        unsafe {
            device.CreateTexture2D(
                &desc,
                Some(&D3D11_SUBRESOURCE_DATA {
                    pSysMem: data.as_ptr().cast(),
                    SysMemPitch: 1920,
                    SysMemSlicePitch: 0,
                }),
                Some(&mut surface),
            )?
        };
        textures.push(surface.context("NV12")?);
    }
    drop(raw);
    let mut rate = args
        .get(4)
        .map(|s| s.parse::<u32>())
        .transpose()?
        .unwrap_or(8_000_000);
    let quality = args.get(5).map(|s| s.parse::<u32>()).transpose()?;
    let mut enc = HardwareEncoder::open_tuned(&device, codec, 1920, 1080, 60, rate, quality)?;
    eprintln!("{}", enc.name());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(r) = line.parse::<u32>() {
                let _ = tx.send(r);
            }
        }
    });
    let mut sent = 0;
    let mut count = 0;
    let start = Instant::now();
    let stream = args.get(3).is_some_and(|s| s == "stream");
    let mut times = Vec::new();
    while count < n {
        ensure!(
            start.elapsed().as_secs_f64() < n as f64 / 60. + 8.,
            "encoder timeout"
        );
        for frame in enc.poll()? {
            let idx = ((frame.time_100ns * 60 + 5000000) / 10000000) as usize;
            ensure!(idx == count, "out of order");
            let delay = Instant::now().duration_since(times[idx]).as_micros();
            println!(
                "{} {} {} {} {} {}",
                idx,
                rate,
                frame.annex_b.len(),
                delay,
                frame.keyframe as u8,
                if stream {
                    STANDARD.encode(&frame.annex_b)
                } else {
                    String::new()
                }
            );
            count += 1;
            if count == n {
                break;
            }
        }
        if enc.needs_input() && start.elapsed().as_secs_f64() >= sent as f64 / 60. {
            let next = if stream {
                rx.try_iter().last()
            } else {
                match sent {
                    120 => Some(2400000),
                    300 => Some(8000000),
                    _ => None,
                }
            };
            if let Some(r) = next {
                if r == 0 {
                    enc.request_keyframe()?
                } else {
                    let t = Instant::now();
                    enc.set_bitrate(r)?;
                    eprintln!("frame {sent} set {r} in {} us", t.elapsed().as_micros());
                    rate = r;
                }
            }
            times.push(Instant::now());
            enc.submit(textures[sent % 60].clone(), (sent * 10000000 / 60) as i64)?;
            sent += 1;
        } else {
            std::thread::sleep(std::time::Duration::from_micros(300))
        }
    }
    Ok(())
}
