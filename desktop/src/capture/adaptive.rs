//! Smart native shares only. The network controller owns the ceiling.
//! Decisions use monotonic media time, never frame count or the game clock.
use super::*;
use windows::core::GUID;

const W: usize = 96;
const H: usize = 54;
type Luma = [u8; W * H];

struct Probe {
    vp: gpu::Processor,
    read: ID3D11Texture2D,
    pending: bool,
    prev: Option<Luma>,
}
impl Probe {
    fn new(gpu: &gpu::Device, size: (u32, u32)) -> Result<Self> {
        let vp = gpu::Processor::new(
            gpu,
            size,
            Video {
                width: W as u32,
                height: H as u32,
                fps: 30,
            },
            D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
        )?;
        let read = gpu.texture(&D3D11_TEXTURE2D_DESC {
            Width: W as u32,
            Height: H as u32,
            ArraySize: 1,
            MipLevels: 1,
            Format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_NV12,
            SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..Default::default()
        })?;
        Ok(Self {
            vp,
            read,
            pending: false,
            prev: None,
        })
    }
    fn sample(&mut self, gpu: &gpu::Device, tex: &ID3D11Texture2D) -> Result<Option<(u32, u32)>> {
        let mut result = None;
        if self.pending {
            let mut data = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                if let Err(e) = gpu.context.Map(
                    &self.read,
                    0,
                    D3D11_MAP_READ,
                    D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32,
                    Some(&mut data),
                ) {
                    if e.code() == windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING {
                        return Ok(None);
                    }
                    return Err(e.into());
                }
                let mut y = [0; W * H];
                for (row, dest) in y.chunks_exact_mut(W).enumerate() {
                    dest.copy_from_slice(std::slice::from_raw_parts(
                        data.pData.cast::<u8>().add(row * data.RowPitch as usize),
                        W,
                    ));
                }
                gpu.context.Unmap(&self.read, 0);
                if let Some(old) = self.prev.replace(y) {
                    let mut moved = 0;
                    let mut edges = 0;
                    for i in 0..y.len() {
                        moved += u32::from(y[i].abs_diff(old[i]) > 5);
                        edges += u32::from(i % W != 0 && y[i].abs_diff(y[i - 1]) > 22);
                    }
                    result = Some((moved, edges));
                }
            }
        }
        unsafe {
            gpu.context
                .CopyResource(&self.read, self.vp.render_nv12(tex)?)
        };
        self.pending = true;
        Ok(result)
    }
}

#[derive(Default)]
pub(super) struct Control {
    pub detail: bool,
    probe: Option<Probe>,
    disabled: bool,
    next: u64,
    last_sample: u64,
    last_sent: u64,
    quiet_since: Option<u64>,
    slow_since: Option<u64>,
    pub cadence: u32,
    pub motion: u32,
    pub edges: u32,
    activity: u32,
    pub pressure: u32,
    candidate: Option<(u32, u64)>,
    hold: u64,
    pub base: u32,
    pub failures: u32,
}
impl Control {
    pub fn reset_source(&mut self, h: u32) {
        *self = Self {
            detail: self.detail,
            base: h,
            ..Default::default()
        };
    }
    fn update(&mut self, t: u64, changed: u32, edges: u32) {
        self.last_sample = t;
        self.motion = changed * 1000 / (W * H) as u32;
        self.activity = (self.activity * 7 + self.motion) / 8;
        self.edges = edges * 1000 / (W * H) as u32;
        if changed > 1 {
            self.quiet_since = None
        }
        if self.motion >= 15 {
            self.slow_since = None
        }
        let quiet = changed <= 1 && t - *self.quiet_since.get_or_insert(t) >= 700;
        let slow = self.motion < 15 && t - *self.slow_since.get_or_insert(t) >= 1200;
        self.cadence = if quiet {
            12
        } else if self.detail && slow {
            30
        } else {
            0
        };
    }
    pub fn skip(
        &mut self,
        gpu: &gpu::Device,
        tex: &ID3D11Texture2D,
        size: (u32, u32),
        t: u64,
        force: bool,
    ) -> bool {
        if self.disabled {
            return false;
        }
        if t.saturating_sub(self.last_sample) > 350 {
            self.cadence = 0;
            self.quiet_since = None;
            self.slow_since = None;
        }
        if t >= self.next {
            let result = (|| {
                if self.probe.is_none() {
                    self.probe = Some(Probe::new(gpu, size)?)
                }
                self.probe.as_mut().unwrap().sample(gpu, tex)
            })();
            match result {
                Ok(Some((m, e))) => self.update(t, m, e),
                Ok(None) => {}
                Err(_) => {
                    self.disabled = true;
                    self.probe = None;
                    self.cadence = 0;
                    return false;
                }
            }
            self.next = t + if self.cadence > 0 { 0 } else { 85 };
        }
        if !force && self.cadence > 0 && (t - self.last_sent + 2) * u64::from(self.cadence) < 1000 {
            return true;
        }
        self.last_sent = t;
        false
    }
    pub fn rate(&self, network: u32) -> u32 {
        // Never raise the path ceiling or compound discounts. Restore the full
        // budget immediately on motion. Preserve a text-quality floor.
        if self.cadence == 12 {
            network.min(900_000)
        } else if self.cadence == 30 {
            network.min(4_000_000)
        } else {
            network
        }
    }
    pub fn observe(&mut self, actual: f64, rate: u32) {
        self.pressure = (actual * 100. / f64::from(rate.max(1))).clamp(0., 200.) as u32;
    }
    pub fn changed(&mut self, t: u64, failed: bool) {
        self.candidate = None;
        self.failures += u32::from(failed);
        self.hold = t + if failed { 30_000 } else { 3500 };
    }
    pub fn resize(
        &mut self,
        t: u64,
        codec: GUID,
        v: Video,
        current: u32,
        bps: u32,
    ) -> Option<Video> {
        if t < self.hold
            || self.disabled
            || self.base <= 540
            || t.saturating_sub(self.last_sample) > 350
        {
            self.candidate = None;
            return None;
        }
        // 1080p60 AV1 reference budget. Normalize by actual aspect, fps and codec.
        let cost = if codec == MFVideoFormat_AV1 {
            1.
        } else if codec == MFVideoFormat_HEVC {
            1.2
        } else {
            1.45
        };
        let capacity = bps as f64
            / (cost
                * (v.fps as f64 / 60.).sqrt()
                * (v.width as f64 / v.height as f64 * 9. / 16.).clamp(0.65, 2.));
        let enough = |height: u32| match height {
            720 => 1_450_000.,
            _ => 3_000_000. * (height as f64 / 1080.).powf(1.85),
        };
        let target = |margin: f64| {
            [self.base, 1440, 1080, 900, 720]
                .into_iter()
                .find(|&h| h <= self.base && capacity >= enough(h) * margin)
                .unwrap_or(540)
        };
        // Flat graphics and sparse motion lose more to resampling than they gain
        // from extra bits per pixel. Use a moving average, not a single cut.
        let text = self.activity < 100 || self.detail && (self.cadence > 0 || self.edges > 80);
        let desired = if text {
            self.base
        } else if target(1.) < current {
            if self.pressure < 65 || self.cadence > 0 {
                current
            } else {
                target(1.)
            }
        } else {
            target(1.20).max(current)
        };
        if current == desired {
            self.candidate = None;
            return None;
        }
        let since = match self.candidate {
            // A link oscillating between two low budgets is still constrained.
            Some((h, since)) if h == desired || (h < current && desired < current) => since,
            _ => {
                self.candidate = Some((desired, t));
                t
            }
        };
        if t - since < if desired < current { 4000 } else { 12000 } {
            return None;
        }
        let width = ((u64::from(v.width) * desired as u64 / v.height as u64) as u32 & !1).max(2);
        Some(Video {
            width,
            height: desired,
            fps: v.fps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detail_keeps_text_and_wakes_fast() {
        let mut c = Control {
            detail: true,
            ..Default::default()
        };
        c.update(0, 0, 850);
        c.update(1700, 0, 850);
        assert_eq!(c.cadence, 12);
        assert_eq!(c.rate(8_000_000), 900_000);
        c.update(1720, 20, 850);
        assert_eq!(c.cadence, 30);
        c.update(1740, 500, 800);
        assert_eq!(c.cadence, 0);
        assert_eq!(c.rate(1_300_000), 1_300_000);
    }
    #[test]
    fn sparse_graphics_keep_resolution_even_on_a_constrained_link() {
        let mut c = Control {
            base: 1080,
            pressure: 95,
            ..Default::default()
        };
        for t in (0..20000).step_by(100) {
            c.update(t, 260, 160);
            assert!(
                c.resize(
                    t,
                    MFVideoFormat_AV1,
                    Video {
                        width: 1920,
                        height: 1080,
                        fps: 60
                    },
                    1080,
                    2_000_000
                )
                .is_none()
            );
        }
        assert_eq!(c.cadence, 0);
    }
    #[test]
    fn hysteresis_cooldown_and_aspect() {
        let mut c = Control {
            base: 1080,
            pressure: 90,
            activity: 500,
            ..Default::default()
        };
        let mut step = |t, h, b| {
            c.last_sample = t;
            c.resize(
                t,
                MFVideoFormat_AV1,
                Video {
                    width: 1920,
                    height: 1080,
                    fps: 60,
                },
                h,
                b,
            )
        };
        assert!(step(0, 1080, 3_350_000).is_none());
        assert!(step(5000, 1080, 3_350_000).is_none());
        // Restart this clock for the sustained-downlink sequence.
        assert!(step(0, 1080, 2_000_000).is_none());
        assert!(step(2500, 1080, 6_000_000).is_none());
        assert!(step(3000, 1080, 2_000_000).is_none());
        let v = step(7100, 1080, 2_000_000).unwrap();
        assert_eq!((v.width, v.height), (1280, 720));
        assert!(step(7200, 720, 3_300_000).is_none());
        assert!(step(8200, 720, 6_000_000).is_none());
        assert!(step(19000, 720, 6_000_000).is_none());
        assert_eq!(step(20200, 720, 6_000_000).unwrap().height, 1080);
        c.changed(20200, true);
        c.last_sample = 40000;
        assert!(
            c.resize(40000, MFVideoFormat_AV1, v, 720, 1_000_000)
                .is_none()
        );
        assert!(c.candidate.is_none());
    }
}
