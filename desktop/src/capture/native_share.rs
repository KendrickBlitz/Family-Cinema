use super::*;
use windows::core::GUID;

pub(super) const MAX_FRAME: usize = 2 * 1024 * 1024;

struct Capture<'a> {
    sink: &'a mut Sink,
    codec: GUID,
    bitrate: u32,
    keyframe: Arc<AtomicBool>,
    target: Arc<AtomicU32>,
    encoder: Option<HardwareEncoder>,
    last_surface: Option<ID3D11Texture2D>,
    output_size: (u32, u32),
    pending_surface: bool,
    submitted: HashMap<i64, Instant>,
    frame_id: u32,
    total_ms: f64,
    last_report: Instant,
    count: u32,
    bytes: u64,
    rejected: bool,
}
pub(super) fn run(
    source: Source,
    video: Video,
    codec: GUID,
    bitrate: u32,
    keyframe: Arc<AtomicBool>,
    target: Arc<AtomicU32>,
    sink: &mut Sink,
) -> Result<()> {
    let mut capture = Capture {
        sink,
        codec,
        bitrate,
        keyframe,
        target,
        rejected: false,
        bytes: 0,
        encoder: None,
        submitted: HashMap::new(),
        last_surface: None,
        pending_surface: false,
        output_size: (0, 0),
        frame_id: 0,
        total_ms: 0.,
        last_report: Instant::now(),
        count: 0,
    };
    match source {
        Source::Screen(h) => dxgi_screen::run(h, video, &mut capture),
        Source::Window(h) => wgc_window::run(h, video, &mut capture),
    }
}

impl VideoSink for Capture<'_> {
    fn paused(&self) -> bool {
        self.sink.paused()
    }
    fn idle(&mut self, start: Instant) -> Result<()> {
        if self.last_surface.is_some() {
            self.encode(start)?;
        }
        Ok(())
    }
    fn stopped(&self) -> bool {
        self.sink.stopped()
    }
    fn video(
        &mut self,
        gpu: &gpu::Device,
        processor: &mut Option<gpu::Processor>,
        tex: &ID3D11Texture2D,
        config: Video,
        rotation: D3D11_VIDEO_PROCESSOR_ROTATION,
        start: Instant,
    ) -> Result<()> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { tex.GetDesc(&mut desc) };
        let size = (desc.Width, desc.Height);
        let fitted = config.fit(desc.Width, desc.Height, rotation);
        let out_size = (fitted.width, fitted.height);
        if processor
            .as_ref()
            .is_none_or(|p| p.input_size != size || p.output_size != out_size)
        {
            *processor = Some(gpu::Processor::new(gpu, size, fitted, rotation)?);
            self.encoder = Some(HardwareEncoder::open_codec(
                &gpu.device,
                self.codec,
                fitted.width,
                fitted.height,
                fitted.fps,
                self.bitrate,
            )?);
            self.submitted.clear();
            self.output_size = out_size;
            self.keyframe.store(true, Ordering::Release);
        }
        // Keep the most recent immutable GPU surface for refresh requests while the source is static.
        let surface = processor.as_mut().unwrap().render_nv12(tex)?;
        unsafe { surface.GetDesc(&mut desc) };
        let owned = gpu.texture(&desc)?;
        unsafe { gpu.context.CopyResource(&owned, surface) };
        self.last_surface = Some(owned);
        self.pending_surface = true;
        self.encode(start)
    }
}

impl Capture<'_> {
    fn encode(&mut self, start: Instant) -> Result<()> {
        let encoder = self
            .encoder
            .as_mut()
            .context("Encoder initialization failed")?;
        let out_size = self.output_size;
        let mut output = encoder.poll()?;
        if encoder.needs_input()
            && (self.pending_surface
                || self.keyframe.load(Ordering::Acquire)
                || !self.sink.initialized)
        {
            // Only the capture thread touches the MFT. A rejected rate must not end the share.
            let next = self.target.load(Ordering::Acquire);
            if next != 0 && next != self.bitrate && !self.rejected {
                if encoder.set_bitrate(next).is_ok() {
                    self.bitrate = next;
                } else {
                    self.rejected = true;
                }
            }
            if self.keyframe.swap(false, Ordering::AcqRel) {
                encoder
                    .request_keyframe()
                    .context("Request encoder keyframe")?;
            }
            let time = (start.elapsed().as_nanos() / 100) as i64;
            self.submitted.insert(time, Instant::now());
            encoder
                .submit(self.last_surface.as_ref().unwrap().clone(), time)
                .context("Submit NV12 surface")?;
            self.pending_surface = false;
            if output.is_empty() {
                output.extend(encoder.wait_output(Duration::from_millis(10))?);
            }
        }
        for frame in output {
            let submitted = self
                .submitted
                .remove(&frame.time_100ns)
                .context("Unknown MFT output timestamp")?;
            self.total_ms += submitted.elapsed().as_secs_f64() * 1000.;
            self.count += 1;
            self.frame_id = self.frame_id.wrapping_add(1);
            let length = frame.annex_b.len();
            self.bytes += length as u64;
            ensure!(
                length <= MAX_FRAME,
                "Encoded access unit exceeds shared slot"
            );
            let mut ring = self.sink.ring.lock().unwrap();
            if let Some(slot) = ring.occupied.iter().position(|used| !*used) {
                ring.occupied[slot] = true;
                ring.encoded[slot] = (length, frame.keyframe, self.frame_id);
                ring.dims[slot] = out_size;
                drop(ring);
                self.sink.slot(slot)[..length].copy_from_slice(&frame.annex_b);
                self.sink.ready();
                self.sink
                    .publish(slot, (frame.time_100ns / 10) as u64, false);
            } else {
                self.keyframe.store(true, Ordering::Release);
            }
        }
        let duration = self.last_report.elapsed().as_secs_f64();
        if duration >= 1. && self.count > 0 {
            self.sink.queue.send(Event::Reply(json!({
                "kind": "encodedStats",
                "sessionId": self.sink.id,
                "codec": if self.codec == MFVideoFormat_AV1 { "AV1" } else { "H265" },
                "width": out_size.0, "height": out_size.1,
                "fps": (f64::from(self.count) / duration).round(),
                "encoder": encoder.name(),
                "targetBps": self.bitrate,
                "encodedBps": (self.bytes as f64 * 8. / duration).round(),
                "rateRejected": self.rejected,
                "encodeMs": (10. * self.total_ms / f64::from(self.count)).round() / 10.
            })));
            self.last_report = Instant::now();
            self.count = 0;
            self.bytes = 0;
            self.total_ms = 0.;
        }
        Ok(())
    }
}
