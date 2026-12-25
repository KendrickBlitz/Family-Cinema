//! Isolated, opt-in FP16 capture -> BT.2020 PQ -> P010 -> NVENC.
use super::*;
use std::ffi::c_void;
use syncstage_desktop::hevc::EncodedFrame;
use windows::Win32::Graphics::{Direct3D::D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST, Dxgi::Common::*};

unsafe extern "C" {
    fn syncstage_pq_open(
        device: *mut c_void,
        tex: *mut c_void,
        fps: u32,
        bps: u32,
        hevc: u32,
    ) -> *mut c_void;
    fn syncstage_pq_encode(
        enc: *mut c_void,
        data: *mut u8,
        cap: u32,
        len: *mut u32,
        force: u32,
        key: *mut u32,
    ) -> i32;
    fn syncstage_pq_bitrate(enc: *mut c_void, rate: u32) -> i32;
    fn syncstage_pq_close(enc: *mut c_void);
}
pub struct Sender {
    enc: *mut c_void,
    pub device: ID3D11Device,
    pub size: (u32, u32),
    pub output: (u32, u32),
    pub bitrate: u32,
    pub input: ID3D11Texture2D,
    _p010: ID3D11Texture2D,
    source: ID3D11ShaderResourceView,
    vertex: ID3D11VertexShader,
    planes: [(ID3D11PixelShader, ID3D11RenderTargetView); 2],
    sampler: ID3D11SamplerState,
    dimensions: ID3D11Buffer,
    first: bool,
}
impl Drop for Sender {
    fn drop(&mut self) {
        unsafe { syncstage_pq_close(self.enc) }
    }
}
impl Sender {
    pub fn new(
        gpu: &gpu::Device,
        mut desc: D3D11_TEXTURE2D_DESC,
        video: Video,
        bps: u32,
        hevc: bool,
    ) -> Result<Self> {
        ensure!(
            desc.Format == DXGI_FORMAT_R16G16B16A16_FLOAT
                && desc.ArraySize == 1
                && desc.MipLevels == 1
                && desc.SampleDesc.Count == 1,
            "FP16 input"
        );
        let device = gpu.device.clone();
        let size = (desc.Width, desc.Height);
        let (w, h) = (video.width, video.height);
        ensure!(w >= 128 && h >= 128 && (w | h) & 1 == 0, "P010 dimensions");
        unsafe {
            desc.Usage = D3D11_USAGE_DEFAULT;
            desc.CPUAccessFlags = 0;
            desc.MiscFlags = 0;
            desc.BindFlags = D3D11_BIND_SHADER_RESOURCE.0 as u32;
            let input = gpu.texture(&desc)?;
            let mut source = None;
            device.CreateShaderResourceView(&input, None, Some(&mut source))?;
            let source = source.context("scRGB view")?;
            desc.Width = w;
            desc.Height = h;
            desc.BindFlags = D3D11_BIND_RENDER_TARGET.0 as u32;
            desc.Format = DXGI_FORMAT_P010;
            let p010 = gpu.texture(&desc)?;
            let mut vertex = None;
            device.CreateVertexShader(
                include_bytes!(concat!(env!("OUT_DIR"), "/vertex.cso")),
                None,
                Some(&mut vertex),
            )?;
            let vertex = vertex.context("vertex")?;
            let plane = |format, code: &[u8]| -> Result<_> {
                let mut rtv = None;
                device.CreateRenderTargetView(
                    &p010,
                    Some(&D3D11_RENDER_TARGET_VIEW_DESC {
                        Format: format,
                        ViewDimension: D3D11_RTV_DIMENSION_TEXTURE2D,
                        ..Default::default()
                    }),
                    Some(&mut rtv),
                )?;
                let mut pixel = None;
                device.CreatePixelShader(code, None, Some(&mut pixel))?;
                Ok((pixel.context("shader")?, rtv.context("target")?))
            };
            let planes = [
                plane(
                    DXGI_FORMAT_R16_UNORM,
                    include_bytes!(concat!(env!("OUT_DIR"), "/pq_y.cso")),
                )?,
                plane(
                    DXGI_FORMAT_R16G16_UNORM,
                    include_bytes!(concat!(env!("OUT_DIR"), "/pq_uv.cso")),
                )?,
            ];
            let mut sampler = None;
            device.CreateSamplerState(
                &D3D11_SAMPLER_DESC {
                    Filter: D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT,
                    AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                    ComparisonFunc: D3D11_COMPARISON_NEVER,
                    MaxAnisotropy: 1,
                    ..Default::default()
                },
                Some(&mut sampler),
            )?;
            let sampler = sampler.context("sampler")?;
            let mut dimensions = None;
            let values = [1.0 / w as f32, 1.0 / h as f32, 0., 0.];
            device.CreateBuffer(
                &D3D11_BUFFER_DESC {
                    ByteWidth: 16,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    ..Default::default()
                },
                Some(&D3D11_SUBRESOURCE_DATA {
                    pSysMem: values.as_ptr().cast(),
                    ..Default::default()
                }),
                Some(&mut dimensions),
            )?;
            let dimensions = dimensions.context("PQ dimensions")?;
            let enc =
                syncstage_pq_open(device.as_raw(), p010.as_raw(), video.fps, bps, hevc as u32);
            ensure!(!enc.is_null(), "NVENC Main10 unavailable");
            Ok(Self {
                enc,
                device,
                size,
                output: (w, h),
                bitrate: bps,
                input,
                _p010: p010,
                source,
                vertex,
                planes,
                sampler,
                dimensions,
                first: true,
            })
        }
    }
    pub fn set_bitrate(&mut self, bps: u32) -> Result<()> {
        ensure!((100_000..=100_000_000).contains(&bps), "Invalid PQ bitrate");
        if bps == self.bitrate {
            return Ok(());
        }
        let rc = unsafe { syncstage_pq_bitrate(self.enc, bps) };
        ensure!(rc == 0, "P010 bitrate reconfigure failed {rc}");
        self.bitrate = bps;
        Ok(())
    }
    pub fn submit(
        &mut self,
        gpu: &gpu::Device,
        source: &ID3D11Texture2D,
        force: bool,
        time: i64,
    ) -> Result<EncodedFrame> {
        unsafe {
            let ctx = &gpu.context;
            if self.input != *source {
                ctx.CopyResource(&self.input, source);
            }
            ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            ctx.VSSetShader(&self.vertex, None);
            ctx.PSSetConstantBuffers(1, Some(&[Some(self.dimensions.clone())]));
            ctx.PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
            ctx.PSSetShaderResources(0, Some(&[Some(self.source.clone())]));
            for (i, (pixel, target)) in self.planes.iter().enumerate() {
                ctx.PSSetShader(pixel, None);
                ctx.RSSetViewports(Some(&[D3D11_VIEWPORT {
                    Width: (self.output.0 >> i) as f32,
                    Height: (self.output.1 >> i) as f32,
                    MaxDepth: 1.,
                    ..Default::default()
                }]));
                ctx.OMSetRenderTargets(Some(&[Some(target.clone())]), None);
                ctx.Draw(3, 0);
                ctx.OMSetRenderTargets(None, None);
            }
            ctx.PSSetShaderResources(0, Some(&[None]));
            ctx.PSSetSamplers(0, Some(&[None]));
            ctx.PSSetConstantBuffers(1, Some(&[None]));
            let mut data = Vec::<u8>::with_capacity(native_share::MAX_FRAME);
            let (mut n, mut key) = (0, 0);
            let rc = syncstage_pq_encode(
                self.enc,
                data.as_mut_ptr(),
                data.capacity() as u32,
                &mut n,
                force as u32,
                &mut key,
            );
            ensure!(
                rc == 0 && n > 0 && (n as usize) <= data.capacity(),
                "P010 encoding failed {rc}"
            );
            data.set_len(n as usize);
            ensure!(!self.first || key != 0, "missing HDR boundary");
            self.first = false;
            Ok(EncodedFrame {
                annex_b: data,
                time_100ns: time,
                keyframe: key != 0,
            })
        }
    }
}

#[cfg(test)]
#[test]
#[ignore = "real shared P010 textures on the selected GPU"]
fn p010_shared_steps() -> Result<()> {
    unsafe extern "C" {
        fn syncstage_share_p010(d: *mut c_void, c: *mut c_void) -> i32;
    }
    let gpu = gpu::Device::new(None)?;
    assert_eq!(
        unsafe { syncstage_share_p010(gpu.device.as_raw(), gpu.context.as_raw()) },
        1
    );
    Ok(())
}

#[cfg(test)]
#[test]
#[ignore = "real D3D11/NVENC hardware"]
fn pq_gray_ramp() -> Result<()> {
    let gpu = gpu::Device::new(None)?;
    let video = Video {
        width: 1280,
        height: 720,
        fps: 60,
    };
    let desc = D3D11_TEXTURE2D_DESC {
        Width: 1280,
        Height: 720,
        Format: DXGI_FORMAT_R16G16B16A16_FLOAT,
        ArraySize: 1,
        MipLevels: 1,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
        ..Default::default()
    };
    let src = gpu.texture(&desc)?;
    let mut rgb = vec![0u16; 1280 * 720 * 4];
    for (i, p) in rgb.chunks_exact_mut(4).enumerate() {
        let gray = [0u16, 0x3400, 0x3800, 0x3c00, 0x4000, 0x4400, 0x4800, 0x4a40][(i % 1280) / 160];
        p.copy_from_slice(&[gray, gray, gray, 0x3c00]);
    }
    unsafe {
        gpu.context
            .UpdateSubresource(&src, 0, None, rgb.as_ptr().cast(), 1280 * 8, 0)
    }
    for hevc in [false, true] {
        let mut tx = Sender::new(&gpu, desc, video, 6_000_000, hevc)?;
        let mut data = Vec::new();
        for i in 0..10 {
            if i == 3 && std::env::var_os("SYNCSTAGE_PQ_RATE_TEST").is_some() {
                assert!(tx.set_bitrate(0).is_err());
                assert_eq!(tx.bitrate, 6_000_000);
                tx.set_bitrate(4_000_000)?;
                assert_eq!(tx.bitrate, 4_000_000);
            }
            let f = tx.submit(&gpu, &src, i % 5 == 0, i * 166667)?;
            if i % 5 == 0 {
                assert!(f.keyframe)
            }
            if i % 5 == 0 && std::env::var_os("SYNCSTAGE_PQ_DECODE_TEST").is_some() {
                unsafe extern "C" {
                    fn syncstage_pq_decode_test(data: *mut u8, codec: u32) -> i32;
                }
                let mut mailbox = vec![0u8; 16 + native_share::MAX_FRAME + 1280 * 720 * 3];
                mailbox[..4].copy_from_slice(&(f.annex_b.len() as u32).to_le_bytes());
                mailbox[16..16 + f.annex_b.len()].copy_from_slice(&f.annex_b);
                let rc = unsafe {
                    syncstage_pq_decode_test(mailbox.as_mut_ptr(), if hevc { 2 } else { 1 })
                };
                assert_eq!(rc, 0, "decode failed HEVC={hevc}");
                assert_eq!(mailbox[4], 1);
                assert_eq!(mailbox[5], 0);
                assert_eq!(
                    mailbox[7],
                    u8::from(std::env::var("SYNCSTAGE_HDR_SHARE_LAB").as_deref() == Ok("1"))
                );
                for (j, expected) in [64i32, 377, 431, 490, 551, 615, 680, 723]
                    .iter()
                    .enumerate()
                {
                    let at = 16 + native_share::MAX_FRAME + (360 * 1280 + 80 + j * 160) * 2;
                    let value = i32::from(u16::from_le_bytes([mailbox[at], mailbox[at + 1]]));
                    assert!((value - expected).abs() <= 2, "sample {j} = {value}");
                }
                println!(
                    "P010 decoded HEVC={hevc} shared={} 8 PQ samples verified",
                    mailbox[7]
                );
            }
            data.extend(f.annex_b);
        }
        if let Some(dest) = std::env::var_os("SYNCSTAGE_PQ_FIXTURES") {
            std::fs::write(
                std::path::Path::new(&dest).join(if hevc { "gray.hevc" } else { "gray.obu" }),
                data,
            )?;
        }
    }
    Ok(())
}
