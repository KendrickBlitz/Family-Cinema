use super::Video;
use anyhow::{Context, Result, ensure};
use std::mem::ManuallyDrop;
use windows::{
    Win32::{
        Foundation::HMODULE,
        Graphics::{
            Direct3D::*,
            Direct3D11::*,
            Dxgi::{Common::*, IDXGIAdapter},
        },
    },
    core::Interface,
};

pub struct Device {
    pub device: ID3D11Device,
    pub context: ID3D11DeviceContext,
}

impl Device {
    pub fn new(adapter: Option<&IDXGIAdapter>) -> Result<Self> {
        unsafe {
            let (mut device, mut context) = (None, None);
            D3D11CreateDevice(
                adapter,
                if adapter.is_some() {
                    D3D_DRIVER_TYPE_UNKNOWN
                } else {
                    D3D_DRIVER_TYPE_HARDWARE
                },
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            Ok(Self {
                device: device.context("D3D11 device")?,
                context: context.context("D3D11 context")?,
            })
        }
    }
    pub(super) fn texture(&self, desc: &D3D11_TEXTURE2D_DESC) -> Result<ID3D11Texture2D> {
        let mut tex = None;
        unsafe { self.device.CreateTexture2D(desc, None, Some(&mut tex))? };
        tex.context("Missing D3D11 texture")
    }
}

pub struct Processor {
    pub input_size: (u32, u32),
    pub output_size: (u32, u32),
    vd: ID3D11VideoDevice,
    vc: ID3D11VideoContext,
    context: ID3D11DeviceContext,
    enumerator: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    output: ID3D11VideoProcessorOutputView,
    nv12: ID3D11Texture2D,
    // Some duplication drivers return a surface that cannot be bound as a VP input.
    // In that case reuse one compatible GPU texture and view for this input size.
    copy_input: Option<(ID3D11Texture2D, ID3D11VideoProcessorInputView)>,
    staging: Option<ID3D11Texture2D>,
    config: Video,
}

impl Processor {
    pub fn new(
        gpu: &Device,
        input_size: (u32, u32),
        config: Video,
        rotation: D3D11_VIDEO_PROCESSOR_ROTATION,
    ) -> Result<Self> {
        unsafe {
            let vd = gpu.device.cast::<ID3D11VideoDevice>()?;
            let vc = gpu.context.cast::<ID3D11VideoContext>()?;
            let rate = DXGI_RATIONAL {
                Numerator: config.fps,
                Denominator: 1,
            };
            let enumerator =
                vd.CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: rate,
                    OutputFrameRate: rate,
                    InputWidth: input_size.0,
                    InputHeight: input_size.1,
                    OutputWidth: config.width,
                    OutputHeight: config.height,
                    Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                })?;
            let processor = vd.CreateVideoProcessor(&enumerator, 0)?;
            vc.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            if rotation != D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY {
                vc.VideoProcessorSetStreamRotation(&processor, 0, true, rotation);
            }
            // Explicit full-range RGB input and BT.709 studio-range NV12 output.
            let vc1 = vc.cast::<ID3D11VideoContext1>()?;
            vc1.VideoProcessorSetStreamColorSpace1(
                &processor,
                0,
                DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            );
            vc1.VideoProcessorSetOutputColorSpace1(
                &processor,
                DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
            );
            let desc = D3D11_TEXTURE2D_DESC {
                Width: config.width,
                Height: config.height,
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
            let nv12 = gpu.texture(&desc)?;
            let mut output = None;
            vd.CreateVideoProcessorOutputView(
                &nv12,
                &enumerator,
                &D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut output),
            )?;
            Ok(Self {
                input_size,
                output_size: (config.width, config.height),
                vd,
                vc,
                context: gpu.context.clone(),
                enumerator,
                processor,
                output: output.context("NV12 output view")?,
                nv12,
                copy_input: None,
                staging: None,
                config,
            })
        }
    }
    pub fn render_nv12(&mut self, source: &ID3D11Texture2D) -> Result<&ID3D11Texture2D> {
        unsafe {
            let mut input = None;
            let view_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                ..Default::default()
            };
            if self.copy_input.is_none()
                && self
                    .vd
                    .CreateVideoProcessorInputView(
                        source,
                        &self.enumerator,
                        &view_desc,
                        Some(&mut input),
                    )
                    .is_err()
            {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                source.GetDesc(&mut desc);
                let source_format = desc.Format;
                // Duplication may expose the BGRA typeless resource underlying a
                // swap chain. A processor view has no field for a typed format.
                desc.Format = match desc.Format {
                    DXGI_FORMAT_B8G8R8A8_TYPELESS | DXGI_FORMAT_B8G8R8A8_UNORM_SRGB => {
                        DXGI_FORMAT_B8G8R8A8_UNORM
                    }
                    DXGI_FORMAT_R8G8B8A8_TYPELESS | DXGI_FORMAT_R8G8B8A8_UNORM_SRGB => {
                        DXGI_FORMAT_R8G8B8A8_UNORM
                    }
                    format => format,
                };
                desc.BindFlags = (D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).0 as u32;
                desc.Usage = D3D11_USAGE_DEFAULT;
                desc.CPUAccessFlags = 0;
                desc.MiscFlags = 0;
                let mut copy = None;
                self.context
                    .GetDevice()?
                    .CreateTexture2D(&desc, None, Some(&mut copy))
                    .context("Allocate duplication input texture")?;
                let copy = copy.context("Missing duplication input")?;
                self.vd
                    .CreateVideoProcessorInputView(
                        &copy,
                        &self.enumerator,
                        &view_desc,
                        Some(&mut input),
                    )
                    .with_context(|| {
                        format!("Bind duplication input {source_format:?} as {desc:?}")
                    })?;
                self.copy_input = Some((
                    copy,
                    input.take().context("Missing duplication input view")?,
                ));
            }
            if let Some((texture, view)) = &self.copy_input {
                self.context.CopyResource(texture, source);
                input = Some(view.clone());
            }
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: ManuallyDrop::new(input),
                ..Default::default()
            };
            let blt = self.vc.VideoProcessorBlt(
                &self.processor,
                &self.output,
                0,
                std::slice::from_ref(&stream),
            );
            ManuallyDrop::drop(&mut stream.pInputSurface);
            blt.context("VideoProcessorBlt BGRA to NV12")?;
            Ok(&self.nv12)
        }
    }
    pub fn convert(&mut self, source: &ID3D11Texture2D, bytes: &mut [u8]) -> Result<()> {
        self.render_nv12(source)?;
        unsafe {
            if self.staging.is_none() {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                self.nv12.GetDesc(&mut desc);
                desc.BindFlags = 0;
                desc.Usage = D3D11_USAGE_STAGING;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                self.context
                    .GetDevice()?
                    .CreateTexture2D(&desc, None, Some(&mut self.staging))?;
            }
            let staging = self
                .staging
                .as_ref()
                .context("Missing NV12 staging surface")?;
            self.context.CopyResource(staging, &self.nv12);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let width = self.config.width as usize;
            let pitch = map.RowPitch as usize;
            let result = copy_nv12(
                map.pData.cast(),
                pitch,
                width,
                self.config.height as usize,
                bytes,
            );
            self.context.Unmap(staging, 0);
            result
        }
    }
}

// The mapped NV12 UV plane starts after height full-pitch luma rows.
unsafe fn copy_nv12(
    src: *const u8,
    pitch: usize,
    width: usize,
    height: usize,
    dest: &mut [u8],
) -> Result<()> {
    ensure!(
        pitch >= width && dest.len() == width * (height + height / 2),
        "Invalid NV12 row pitch or slot size"
    );
    if pitch == width {
        unsafe {
            std::ptr::copy_nonoverlapping(src, dest.as_mut_ptr(), dest.len());
        }
    } else {
        for (row, line) in dest.chunks_exact_mut(width).enumerate() {
            unsafe {
                std::ptr::copy_nonoverlapping(src.add(row * pitch), line.as_mut_ptr(), width);
            }
        }
    }
    Ok(())
}

#[test]
fn packed_nv12_removes_padding_from_both_planes() {
    let src = [1, 2, 0, 0, 3, 4, 0, 0, 5, 6, 0, 0];
    let mut dst = [0; 6];
    unsafe { copy_nv12(src.as_ptr(), 4, 2, 2, &mut dst).unwrap() };
    assert_eq!(dst, [1, 2, 3, 4, 5, 6]);
}

#[test]
#[ignore = "requires D3D11 video processing and a hardware HEVC MFT"]
fn gpu_surface_to_hardware_hevc() -> Result<()> {
    use std::time::{Duration, Instant};
    use syncstage_desktop::hevc::HardwareEncoder;
    use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let run = || -> Result<()> {
        let gpu = Device::new(None)?;
        for (width, height) in [(1920, 1080), (2560, 1440)] {
            let config = Video {
                width,
                height,
                fps: 60,
            };
            let mut processor = Processor::new(
                &gpu,
                (width, height),
                config,
                D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
            )?;
            let rgb = gpu.texture(&D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                ArraySize: 1,
                MipLevels: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..Default::default()
            })?;
            unsafe {
                let mut view = None;
                gpu.device
                    .CreateRenderTargetView(&rgb, None, Some(&mut view))?;
                gpu.context.ClearRenderTargetView(
                    &view.context("RGB render target")?,
                    &[0.5, 0.25, 0.75, 1.0],
                );
            }
            let surface = processor.render_nv12(&rgb)?.clone();
            let mut encoder = HardwareEncoder::open(&gpu.device, width, height, 60, 8_000_000)?;
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut submitted = 0;
            loop {
                if let Some(first) = encoder.poll()?.into_iter().next() {
                    ensure!(
                        first.annex_b.windows(3).any(|s| s == [0, 0, 1]),
                        "No Annex B NALs"
                    );
                    assert_eq!(first.time_100ns, 0);
                    // Independently decode the MFT output, including VPS/SPS/PPS.
                    // The hardware test uses the same FFmpeg as the capture fixture.
                    use std::{
                        io::Write,
                        process::{Command, Stdio},
                    };
                    let mut decoder = Command::new("ffmpeg")
                        .args([
                            "-v",
                            "error",
                            "-xerror",
                            "-f",
                            "hevc",
                            "-i",
                            "pipe:0",
                            "-frames:v",
                            "1",
                            "-f",
                            "framemd5",
                            "pipe:1",
                        ])
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .spawn()?;
                    decoder.stdin.take().unwrap().write_all(&first.annex_b)?;
                    let result = decoder.wait_with_output()?;
                    let decoded = String::from_utf8(result.stdout)?;
                    ensure!(
                        result.status.success()
                            && decoded.contains(&format!("{width}x{height}"))
                            && decoded.lines().any(|line| line.starts_with("0,")),
                        "Incomplete decoded HEVC picture"
                    );
                    eprintln!(
                        "{}: {}x{}, {} compressed bytes",
                        encoder.name(),
                        width,
                        height,
                        first.annex_b.len()
                    );
                    break;
                }
                if encoder.needs_input() && submitted < 32 {
                    encoder.submit(surface.clone(), submitted * 10_000_000 / 60)?;
                    submitted += 1;
                }
                ensure!(
                    Instant::now() < deadline,
                    "Timed out waiting for HEVC output after {submitted} inputs"
                );
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(processor.staging.is_none());
        }
        Ok(())
    };
    let result = run();
    unsafe { RoUninitialize() };
    result
}
