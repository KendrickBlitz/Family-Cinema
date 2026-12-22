use super::gpu::Device;
use anyhow::{Context, Result};
use windows::Win32::Graphics::{
    Direct3D::D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST, Direct3D11::*, Dxgi::Common::*,
};

// Refresh only off the hot path. A picker may not expose the HWND, so
// never guess the display of a picked window in a multi-monitor setup.
pub fn desktop_white(window: Option<usize>, monitor: Option<usize>) -> Option<f32> {
    use crate::webview::display;
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CMONITORS};
    let info = match (window, monitor) {
        (_, Some(m)) => display::monitor_info(m),
        (Some(w), _) => display::current(w),
        _ if unsafe { GetSystemMetrics(SM_CMONITORS) } == 1 => display::current(0),
        _ => None,
    }?;
    if !info["active"].as_bool()? {
        return None;
    }
    let white = info["white"].as_f64()?;
    (60.0..=600.0).contains(&white).then_some(white as f32)
}

pub struct Hdr {
    constants: ID3D11Buffer,
    white: f32,
    size: (u32, u32),
    input: ID3D11Texture2D,
    srv: ID3D11ShaderResourceView,
    bgra: ID3D11Texture2D,
    target: ID3D11RenderTargetView,
    vertex: ID3D11VertexShader,
    pixel: ID3D11PixelShader,
}
impl Hdr {
    fn new(gpu: &Device, mut desc: D3D11_TEXTURE2D_DESC) -> Result<Self> {
        unsafe {
            desc.Usage = D3D11_USAGE_DEFAULT;
            desc.CPUAccessFlags = 0;
            desc.MiscFlags = 0;
            desc.BindFlags = D3D11_BIND_SHADER_RESOURCE.0 as u32;
            let input = gpu.texture(&desc)?;
            let mut srv = None;
            gpu.device
                .CreateShaderResourceView(&input, None, Some(&mut srv))?;
            desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
            desc.BindFlags = D3D11_BIND_RENDER_TARGET.0 as u32;
            let bgra = gpu.texture(&desc)?;
            let mut target = None;
            gpu.device
                .CreateRenderTargetView(&bgra, None, Some(&mut target))?;
            let (mut vertex, mut pixel) = (None, None);
            gpu.device.CreateVertexShader(
                include_bytes!(concat!(env!("OUT_DIR"), "/vertex.cso")),
                None,
                Some(&mut vertex),
            )?;
            gpu.device.CreatePixelShader(
                include_bytes!(concat!(env!("OUT_DIR"), "/pixel.cso")),
                None,
                Some(&mut pixel),
            )?;
            let mut constants = None;
            gpu.device.CreateBuffer(
                &D3D11_BUFFER_DESC {
                    ByteWidth: 16,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    ..Default::default()
                },
                None,
                Some(&mut constants),
            )?;
            Ok(Self {
                constants: constants.context("HDR display constants")?,
                white: 0.0,
                size: (desc.Width, desc.Height),
                input,
                srv: srv.context("HDR shader input")?,
                bgra,
                target: target.context("SDR render target")?,
                vertex: vertex.context("HDR vertex shader")?,
                pixel: pixel.context("HDR pixel shader")?,
            })
        }
    }
    pub fn normalize(
        gpu: &Device,
        state: &mut Option<Hdr>,
        source: ID3D11Texture2D,
        white: f32,
    ) -> Result<ID3D11Texture2D> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            source.GetDesc(&mut desc);
            if desc.Format != DXGI_FORMAT_R16G16B16A16_FLOAT {
                return Ok(source);
            }
            if state
                .as_ref()
                .is_none_or(|s| s.size != (desc.Width, desc.Height))
            {
                *state = Some(Self::new(gpu, desc)?);
            }
            let hdr = state.as_mut().unwrap();
            let ctx = &gpu.context;
            if white != hdr.white {
                let data = [white, 0., 0., 0.];
                ctx.UpdateSubresource(&hdr.constants, 0, None, data.as_ptr().cast(), 0, 0);
                hdr.white = white;
            }
            ctx.PSSetConstantBuffers(0, Some(&[Some(hdr.constants.clone())]));
            ctx.CopyResource(&hdr.input, &source);
            ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            ctx.VSSetShader(&hdr.vertex, None);
            ctx.PSSetShader(&hdr.pixel, None);
            ctx.RSSetViewports(Some(&[D3D11_VIEWPORT {
                Width: desc.Width as f32,
                Height: desc.Height as f32,
                MaxDepth: 1.,
                ..Default::default()
            }]));
            ctx.PSSetShaderResources(0, Some(&[Some(hdr.srv.clone())]));
            ctx.OMSetRenderTargets(Some(&[Some(hdr.target.clone())]), None);
            ctx.Draw(3, 0);
            ctx.OMSetRenderTargets(None, None);
            ctx.PSSetShaderResources(0, Some(&[None]));
            ctx.PSSetConstantBuffers(0, Some(&[None]));
            Ok(hdr.bgra.clone())
        }
    }
}
