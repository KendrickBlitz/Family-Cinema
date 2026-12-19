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

pub fn run(handle: usize, config: Video, sink: &mut impl VideoSink) -> Result<()> {
    let gpu = Device::new(None)?;
    let device: IDirect3DDevice = unsafe {
        CreateDirect3D11DeviceFromDXGIDevice(&gpu.device.cast::<IDXGIDevice>()?)?.cast()?
    };
    let item: GraphicsCaptureItem = unsafe {
        factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?
            .CreateForWindow(HWND(handle as _))
            .context("Create WGC item for selected window")?
    };
    let closed = Arc::new(AtomicBool::new(false));
    let ended = closed.clone();
    let token = item.Closed(&TypedEventHandler::new(move |_, _| {
        ended.store(true, Ordering::Release);
        Ok(())
    }))?;
    let mut size = item.Size().context("Read captured window size")?;
    let format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, format, 2, size)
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
        let mut dormant = false;
        let mut latest = None;
        while !sink.stopped() {
            ensure!(
                !closed.load(Ordering::Acquire)
                    && unsafe { IsWindow(Some(HWND(handle as _))).as_bool() },
                "Target window closed"
            );
            let paused = sink.paused();
            if paused != dormant {
                dormant = paused;
                let _ = session.SetMinUpdateInterval(TimeSpan {
                    Duration: if paused { 2_500_000 } else { 5_000_000 / i64::from(config.fps) },
                });
            }
            if rx.recv_timeout(Duration::from_millis(40)).is_err() && latest.is_none() {
                if paused {
                    continue;
                }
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
            let current = frame.ContentSize()?;
            if current != size {
                frame.Close()?;
                if current.Width > 0 && current.Height > 0 {
                    pool.Recreate(&device, format, 2, current)?;
                    size = current;
                }
                continue;
            }
            let access = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?;
            let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
            sink.video(
                &gpu,
                &mut processor,
                &texture,
                config,
                D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
                start,
            )?;
            frame.Close()?;
            config.pace(&mut deadline);
        }
        Ok(())
    })();
    let _ = session.Close();
    let _ = pool.RemoveFrameArrived(arrived);
    let _ = pool.Close();
    let _ = item.RemoveClosed(token);
    result
}
