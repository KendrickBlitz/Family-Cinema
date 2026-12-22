use super::{Video, VideoSink, gpu::Device};
use anyhow::{Context, Result, ensure};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use windows::{
    Foundation::{TimeSpan, TypedEventHandler},
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Win32::{
        Foundation::HWND,
        Graphics::{Direct3D11::*, Dxgi::IDXGIDevice},
        System::WinRT::{Direct3D11::*, Graphics::Capture::*},
        UI::WindowsAndMessaging::IsWindow,
    },
    core::{Interface, factory},
};

// WGC relies on desktop composition even when the sender is in the
// background. Keep the display idle timer from expiring only on this
// dedicated capture thread. No power plan changes or system sleep override.
struct DisplayLease(u32);
impl DisplayLease {
    fn active() -> Self {
        const ES_CONTINUOUS: u32 = 0x80000000;
        const ES_DISPLAY_REQUIRED: u32 = 2;
        Self(unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED) })
    }
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetThreadExecutionState(state: u32) -> u32;
}
impl Drop for DisplayLease {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                SetThreadExecutionState(self.0 | 0x80000000);
            }
        }
    }
}

pub fn run(handle: usize, config: Video, sink: &mut impl VideoSink) -> Result<()> {
    let item: GraphicsCaptureItem = unsafe {
        factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?
            .CreateForWindow(HWND(handle as _))
            .map_err(|e| {
                if e.code() == windows::Win32::Foundation::E_ACCESSDENIED {
                    anyhow::anyhow!("系统拒绝访问此窗口，请检查捕获权限或选择其他窗口")
                } else {
                    anyhow::anyhow!("窗口已关闭或不支持直接采集，请重新选择或使用系统选择器（{e}）")
                }
            })?
    };
    capture(item, Some(handle), config, sink)
}
pub fn run_picked(id: usize, config: Video, sink: &mut impl VideoSink) -> Result<()> {
    capture(super::enumerate::picked(id)?, None, config, sink)
}
fn capture(
    item: GraphicsCaptureItem,
    handle: Option<usize>,
    config: Video,
    sink: &mut impl VideoSink,
) -> Result<()> {
    let gpu = Device::new(None)?;
    let device: IDirect3DDevice = unsafe {
        CreateDirect3D11DeviceFromDXGIDevice(&gpu.device.cast::<IDXGIDevice>()?)?.cast()?
    };
    let closed = Arc::new(AtomicBool::new(false));
    let ended = closed.clone();
    let token = item.Closed(&TypedEventHandler::new(move |_, _| {
        ended.store(true, Ordering::Release);
        Ok(())
    }))?;
    let mut size = item.Size().context("Read captured window size")?;
    let sdr = DirectXPixelFormat::B8G8R8A8UIntNormalized;
    let fp16 = DirectXPixelFormat::R16G16B16A16Float;
    let mut white = super::hdr::desktop_white(handle, None);
    let mut format = if white.is_some() { fp16 } else { sdr };
    let mut rejected = false;
    let mut hdr = None;
    let mut check = Instant::now() + Duration::from_millis(900);
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, format, 2, size)
        .or_else(|e| {
            if format == sdr {
                return Err(e);
            }
            rejected = true;
            format = sdr;
            Direct3D11CaptureFramePool::CreateFreeThreaded(&device, sdr, 2, size)
        })
        .with_context(|| format!("Create WGC frame pool {}x{}", size.Width, size.Height))?;
    let (tx, rx) = mpsc::sync_channel(1);
    let arrived = pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
        let _ = tx.try_send(());
        Ok(())
    }))?;
    let session = pool.CreateCaptureSession(&item)?;
    let _ = session.SetMinUpdateInterval(TimeSpan {
        // WGC rounds this minimum up to a display refresh. Give its frame pool
        // headroom (e.g. 280 Hz / 5 is only 56 FPS). pace() clocks the output.
        Duration: 5_000_000 / i64::from(config.fps),
    });
    let result = (|| -> Result<()> {
        session.StartCapture().context("Start WGC session")?;
        let start = Instant::now();
        let mut deadline = start;
        let mut processor = None;
        let mut display = Some(DisplayLease::active());
        let mut dormant = false;
        let mut latest = None;
        let mut received = false;
        while !sink.stopped() {
            ensure!(
                !closed.load(Ordering::Acquire)
                    && handle.is_none_or(|handle| unsafe {
                        IsWindow(Some(HWND(handle as _))).as_bool()
                    }),
                "采集源已关闭或重建，请重新选择窗口"
            );
            let paused = sink.paused();
            if paused != dormant {
                dormant = paused;
                if paused {
                    display.take();
                } else {
                    display = Some(DisplayLease::active());
                    deadline = Instant::now();
                }
                let _ = session.SetMinUpdateInterval(TimeSpan {
                    Duration: if paused {
                        2_500_000
                    } else {
                        5_000_000 / i64::from(config.fps)
                    },
                });
            }
            if rx.recv_timeout(Duration::from_millis(40)).is_err() && latest.is_none() {
                if paused {
                    continue;
                }
                ensure!(
                    received || start.elapsed() < Duration::from_secs(7),
                    "窗口未返回画面，请确认窗口可见、允许采集，或使用系统选择器"
                );
                sink.idle(start)?;
                continue;
            }
            // Drain the bounded frame pool at each tick so stale frames never build up.
            for _ in 0..2 {
                if let Ok(frame) = pool.TryGetNextFrame() {
                    latest = Some(frame)
                } else {
                    break;
                }
            }
            // Keep one current surface for a static window, without conversion or encoding.
            if paused {
                std::thread::sleep(Duration::from_millis(30));
                continue;
            }
            let Some(frame) = latest.take() else { continue };
            received = true;
            let current = frame.ContentSize()?;
            let mut next = format;
            if !rejected && Instant::now() >= check {
                white = super::hdr::desktop_white(handle, None);
                next = if white.is_some() { fp16 } else { sdr };
                check = Instant::now() + Duration::from_millis(900);
            }
            if current != size || format != next {
                frame.Close()?;
                if current.Width > 0 && current.Height > 0 {
                    if let Err(e) = pool.Recreate(&device, next, 2, current) {
                        if next == sdr {
                            return Err(e.into());
                        }
                        pool.Recreate(&device, sdr, 2, current)?;
                        rejected = true;
                        next = sdr;
                    }
                    format = next;
                    hdr = None;
                    processor = None;
                    size = current;
                }
                continue;
            }
            let access = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?;
            let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
            let texture = if format == fp16 {
                if let Some(w) = white
                    && sink.fp16(&gpu, &texture, config, start, w)?
                {
                    frame.Close()?;
                    sink.pacing(config).pace(&mut deadline);
                    continue;
                }
                match super::hdr::Hdr::normalize(&gpu, &mut hdr, texture, white.unwrap_or(80.)) {
                    Ok(t) => t,
                    Err(_) => {
                        frame.Close()?;
                        pool.Recreate(&device, sdr, 2, size)?;
                        rejected = true;
                        format = sdr;
                        hdr = None;
                        continue;
                    }
                }
            } else {
                texture
            };
            sink.video(
                &gpu,
                &mut processor,
                &texture,
                config,
                D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
                start,
            )?;
            frame.Close()?;
            sink.pacing(config).pace(&mut deadline);
        }
        Ok(())
    })();
    let _ = session.Close();
    let _ = pool.RemoveFrameArrived(arrived);
    let _ = pool.Close();
    let _ = item.RemoveClosed(token);
    result
}
