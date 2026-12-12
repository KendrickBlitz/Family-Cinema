use super::{Video, VideoSink, gpu::Device};
use anyhow::{Context, Result, bail};
use std::time::{Duration, Instant};
use windows::{
    Win32::Graphics::{
        Direct3D11::*,
        Dxgi::{Common::*, *},
    },
    core::Interface,
};

fn output(monitor: usize) -> Result<(Device, IDXGIOutputDuplication)> {
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        let mut i = 0;
        while let Ok(adapter) = factory.EnumAdapters1(i) {
            i += 1;
            let mut j = 0;
            while let Ok(output) = adapter.EnumOutputs(j) {
                j += 1;
                let desc = output.GetDesc()?;
                if desc.AttachedToDesktop.as_bool() && desc.Monitor.0 as usize == monitor {
                    let gpu = Device::new(Some(&adapter.cast()?))
                        .context("Create D3D11 device on selected display adapter")?;
                    let dup = match output.cast::<IDXGIOutput5>() {
                        Ok(output5) => {
                            output5.DuplicateOutput1(&gpu.device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM])
                        }
                        Err(_) => output.cast::<IDXGIOutput1>()?.DuplicateOutput(&gpu.device),
                    }
                    .context("Duplicate selected output")?;
                    return Ok((gpu, dup));
                }
            }
        }
    }
    bail!("Selected monitor disconnected")
}

pub fn run(handle: usize, config: Video, sink: &mut impl VideoSink) -> Result<()> {
    let (mut gpu, mut dup) = output(handle)?;
    let mut processor = None;
    let mut hdr = None;
    let start = Instant::now();
    let mut deadline = start;
    while !sink.stopped() {
        unsafe {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource = None;
            match dup.AcquireNextFrame(20, &mut info, &mut resource) {
                Ok(()) => {
                    if info.LastPresentTime == 0 && info.AccumulatedFrames == 0 {
                        let release = dup.ReleaseFrame();
                        if let Err(err) = release
                            && err.code() != DXGI_ERROR_ACCESS_LOST
                        {
                            return Err(err.into());
                        }
                        sink.idle(start)?;
                        continue;
                    }
                    let result = (|| -> Result<()> {
                        let texture: ID3D11Texture2D =
                            resource.context("Missing desktop surface")?.cast()?;
                        let texture = super::hdr::Hdr::normalize(&gpu, &mut hdr, texture)?;
                        let rotation = match dup.GetDesc().Rotation {
                            DXGI_MODE_ROTATION_ROTATE90 => D3D11_VIDEO_PROCESSOR_ROTATION_90,
                            DXGI_MODE_ROTATION_ROTATE180 => D3D11_VIDEO_PROCESSOR_ROTATION_180,
                            DXGI_MODE_ROTATION_ROTATE270 => D3D11_VIDEO_PROCESSOR_ROTATION_270,
                            _ => D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
                        };
                        sink.video(&gpu, &mut processor, &texture, config, rotation, start)
                    })();
                    let release = dup.ReleaseFrame();
                    result?;
                    if let Err(err) = release
                        && err.code() != DXGI_ERROR_ACCESS_LOST
                    {
                        return Err(err.into());
                    }
                    config.pace(&mut deadline);
                }
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => sink.idle(start)?,
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                    drop(dup);
                    processor = None;
                    hdr = None;
                    sink.reset_device();
                    let mut tries = 0;
                    loop {
                        if sink.stopped() {
                            return Ok(());
                        }
                        match output(handle) {
                            Ok(pair) => {
                                (gpu, dup) = pair;
                                break;
                            }
                            Err(e) if tries >= 10 => return Err(e),
                            Err(_) => {
                                tries += 1;
                                std::thread::sleep(Duration::from_millis(100));
                            }
                        }
                    }
                }
                Err(e) => return Err(e.into()),
            }
        }
    }
    Ok(())
}
