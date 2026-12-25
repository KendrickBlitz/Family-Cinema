use super::*;
use windows::core::GUID;

pub(super) const MAX_FRAME: usize = 2 * 1024 * 1024;

#[test]
fn submitted_frame_metrics_expire_after_delayed_or_missing_outputs() {
    let mut pending = HashMap::new();
    let start = Instant::now();
    for n in 0..1000 {
        record_submitted(&mut pending, n, start + Duration::from_millis(n as u64 * 10));
    }
    assert_eq!(pending.len(), 201);
    assert!(pending.contains_key(&999));
    assert!(!pending.contains_key(&0));
}

struct Resize {
    worker: switch_encoder::Worker,
    vp: gpu::Processor,
    at: Instant,
}
fn convert(
    gpu: &gpu::Device,
    vp: &mut gpu::Processor,
    tex: &ID3D11Texture2D,
) -> Result<ID3D11Texture2D> {
    let surface = vp.render_nv12(tex)?;
    snapshot(gpu, surface)
}
fn snapshot(gpu: &gpu::Device, surface: &ID3D11Texture2D) -> Result<ID3D11Texture2D> {
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    unsafe { surface.GetDesc(&mut desc) };
    let owned = gpu.texture(&desc)?;
    unsafe { gpu.context.CopyResource(&owned, surface) };
    Ok(owned)
}
fn record_submitted(submitted: &mut HashMap<i64, Instant>, time: i64, now: Instant) {
    submitted.retain(|_, ts| now.duration_since(*ts) <= Duration::from_secs(2));
    submitted.insert(time, now);
}
struct Capture<'a> {
    sink: &'a mut Sink,
    codec: GUID,
    bitrate: u32,
    low_uplink: bool,
    keyframe: Arc<AtomicBool>,
    target: Arc<AtomicU32>,
    encoder: Option<HardwareEncoder>,
    switch: Arc<AtomicU32>,
    pq_requested: Arc<AtomicBool>,
    pq: Option<(pq::Sender, f32)>,
    pq_failed: bool,
    pq_seen_requested: bool,
    active: Option<switch_encoder::Worker>,
    pending: Option<(switch_encoder::Worker, Instant)>,
    guard: gpu_guard::Guard,
    control: Option<adaptive::Control>,
    resizing: Option<Resize>,
    budget: u32,
    base_size: (u32, u32),
    fps: u32,
    last_surface: Option<ID3D11Texture2D>,
    output_size: (u32, u32),
    pending_surface: bool,
    deferred: Option<(gpu::Device, ID3D11Texture2D)>,
    submitted: HashMap<i64, Instant>,
    frame_id: u32,
    total_ms: f64,
    timed_frames: u32,
    last_report: Instant,
    captured: u32,
    count: u32,
    bytes: u64,
    rejected: bool,
}
pub(super) fn run(
    source: Source,
    video: Video,
    codec: GUID,
    bitrate: u32,
    low_uplink: bool,
    keyframe: Arc<AtomicBool>,
    target: Arc<AtomicU32>,
    switch: Arc<AtomicU32>,
    pq_requested: Arc<AtomicBool>,
    policy: Option<bool>,
    sink: &mut Sink,
) -> Result<()> {
    let mut capture = Capture {
        sink,
        codec,
        bitrate,
        low_uplink,
        keyframe,
        target,
        rejected: false,
        bytes: 0,
        encoder: None,
        switch,
        pq_requested,
        pq: None,
        pq_failed: false,
        pq_seen_requested: false,
        active: None,
        pending: None,
        guard: Default::default(),
        fps: video.fps,
        control: policy.map(|detail| {
            let mut c = adaptive::Control::default();
            c.detail = detail;
            c
        }),
        resizing: None,
        budget: bitrate,
        base_size: (0, 0),
        submitted: HashMap::new(),
        last_surface: None,
        pending_surface: false,
        deferred: None,
        output_size: (0, 0),
        frame_id: 0,
        total_ms: 0.,
        timed_frames: 0,
        last_report: Instant::now(),
        captured: 0,
        count: 0,
    };
    match source {
        Source::Screen(h) => dxgi_screen::run(h, video, &mut capture),
        Source::Window(h) => wgc_window::run(h, video, &mut capture),
        Source::Picked(id) => wgc_window::run_picked(id, video, &mut capture),
    }
}

impl VideoSink for Capture<'_> {
    fn fp16(
        &mut self,
        gpu: &gpu::Device,
        tex: &ID3D11Texture2D,
        config: Video,
        start: Instant,
        white: f32,
    ) -> Result<bool> {
        let requested = self.sync_pq_request();
        if !requested
            || self.pq_failed
            || self.low_uplink
            || self.switch.load(Ordering::Acquire) != 0
        {
            return Ok(false);
        }
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { tex.GetDesc(&mut desc) };
        let fitted = config.fit(
            desc.Width,
            desc.Height,
            D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
        );
        if fitted.width < 128 || fitted.height < 128 {
            self.pq = None;
            return Ok(false);
        }
        let next = self.target.load(Ordering::Acquire);
        let desired = if next != 0 && !self.rejected {
            next
        } else {
            self.bitrate
        };
        let submitted = Instant::now();
        let time = (start.elapsed().as_nanos() / 100) as i64;
        let mut reopened = false;
        let mut new_rate = None;
        let mut rate_rejected = false;
        let result = (|| -> Result<_> {
            if self.pq.as_ref().is_none_or(|(p, _)| {
                p.device != gpu.device
                    || p.size != (desc.Width, desc.Height)
                    || p.output != (fitted.width, fitted.height)
            }) {
                self.pq = None;
                let enc = pq::Sender::new(
                    gpu,
                    desc,
                    fitted,
                    desired,
                    self.codec == MFVideoFormat_HEVC,
                )?;
                self.pq = Some((enc, white));
                reopened = true;
            }
            let (p, w) = self.pq.as_mut().unwrap();
            if !reopened && next != 0 && next != p.bitrate && !self.rejected {
                if p.set_bitrate(next).is_ok() {
                    new_rate = Some(next);
                } else {
                    rate_rejected = true;
                }
            }
            *w = white;
            p.submit(gpu, tex, self.keyframe.swap(false, Ordering::AcqRel), time)
        })();
        let Ok(frame) = result else {
            self.pq_failed = true;
            self.pq = None;
            self.keyframe.store(true, Ordering::Release);
            return Ok(false);
        };
        if reopened {
            self.bitrate = desired;
            self.rejected = false;
        } else if let Some(rate) = new_rate {
            self.bitrate = rate;
        } else if rate_rejected {
            self.rejected = true;
        }
        self.encoder = None;
        self.last_surface = None;
        self.base_size = (0, 0);
        self.output_size = (fitted.width, fitted.height);
        self.captured += 1;
        self.submitted.clear();
        self.submitted.insert(time, submitted);
        self.publish(vec![frame])?;
        Ok(true)
    }
    fn reset_device(&mut self) {
        self.encoder = None;
        self.active = None;
        self.pending = None;
        self.resizing = None;
        self.pq = None;
        self.pq_failed = false;
        self.last_surface = None;
        self.pending_surface = false;
        self.deferred = None;
        self.base_size = (0, 0);
        self.submitted.clear();
        self.output_size = (0, 0);
        self.rejected = false;
        self.keyframe.store(true, Ordering::Release);
    }
    fn pacing(&self, mut config: Video) -> Video {
        if self.guard.cap > 0 {
            config.fps = config.fps.min(self.guard.cap)
        }
        config
    }
    fn paused(&self) -> bool {
        self.sink.paused()
    }
    fn idle(&mut self, start: Instant) -> Result<()> {
        // A static FP16 window still has to answer keyframe requests and
        // recover to SDR when an incompatible viewer joins.
        if let Some((p, w)) = self.pq.as_ref() {
            if !self.keyframe.load(Ordering::Acquire) {
                return Ok(());
            }
            let gpu = gpu::Device {
                device: p.device.clone(),
                context: unsafe { p.device.GetImmediateContext()? },
            };
            let source = p.input.clone();
            let white = *w;
            let config = Video {
                width: p.output.0,
                height: p.output.1,
                fps: self.fps,
            };
            if self.fp16(&gpu, &source, config, start, white)? {
                return Ok(());
            }
            let tex = hdr::Hdr::normalize(&gpu, &mut None, source, white)?;
            return self.video(
                &gpu,
                &mut None,
                &tex,
                config,
                D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY,
                start,
            );
        }
        // An event-driven source may stop after a single tiny change.
        // Flush its last surface even when the content gate skipped that tick.
        if let Some((gpu, surface)) = self.deferred.take() {
            self.last_surface = Some(snapshot(&gpu, &surface)?);
            self.pending_surface = true;
        }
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
        let _ = self.sync_pq_request();
        if self.pq.take().is_some() {
            self.keyframe.store(true, Ordering::Release);
        }
        // Count only fresh frames handed to the pipeline, before adaptive
        // skipping. Encoder drains and repeats of the last surface don't count.
        self.captured += 1;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { tex.GetDesc(&mut desc) };
        let size = (desc.Width, desc.Height);
        let fitted = config.fit(desc.Width, desc.Height, rotation);
        let out_size = (fitted.width, fitted.height);
        let t = start.elapsed().as_millis() as u64;
        if processor.as_ref().is_none_or(|p| p.input_size != size) || self.base_size != out_size {
            self.base_size = out_size;
            self.pending = None;
            self.resizing = None;
            if let Some(c) = &mut self.control {
                c.reset_source(fitted.height)
            }
            *processor = Some(gpu::Processor::new(gpu, size, fitted, rotation)?);
            let open = |preset| {
                HardwareEncoder::open_tuned(
                    &gpu.device,
                    self.codec,
                    fitted.width,
                    fitted.height,
                    fitted.fps,
                    self.bitrate,
                    preset,
                )
            };
            if self.active.is_some()
                || (self.encoder.is_none() && self.switch.load(Ordering::Acquire) == 4)
            {
                if let Ok(mt) = gpu.device.cast::<ID3D11Multithread>() {
                    unsafe {
                        let _ = mt.SetMultithreadProtected(true);
                    }
                }
                let mut worker = switch_encoder::Worker::open(
                    &gpu.device,
                    self.codec,
                    fitted,
                    self.bitrate,
                    None,
                )?;
                worker.wait_open()?;
                self.active = Some(worker);
                self.guard.attach(&gpu.device);
            } else {
                self.encoder = Some(if self.low_uplink {
                    open(Some(if self.codec == MFVideoFormat_AV1 {
                        65
                    } else {
                        35
                    }))
                    .or_else(|_| open(None))?
                } else {
                    open(None)?
                });
            }
            self.rejected = false;
            self.submitted.clear();
            self.output_size = out_size;
            self.keyframe.store(true, Ordering::Release);
        }
        // Keep the most recent immutable GPU surface for refresh requests while the source is static.
        let target = self.switch.load(Ordering::Acquire);
        let changing = switch_encoder::format(target).is_some();
        self.deferred = None;
        if let Some(c) = &mut self.control {
            let ceiling = self.target.load(Ordering::Acquire);
            if ceiling > 0 && !self.rejected {
                self.budget = ceiling
            }
            let force =
                changing || self.resizing.is_some() || self.keyframe.load(Ordering::Acquire);
            if c.skip(gpu, tex, size, t, force) {
                // Keep the processor's reusable GPU output until the next frame.
                // No per-skip texture allocation, staging read or encoder submit.
                let surface = processor.as_mut().unwrap().render_nv12(tex)?;
                self.deferred = Some((
                    gpu::Device {
                        device: gpu.device.clone(),
                        context: gpu.context.clone(),
                    },
                    surface.clone(),
                ));
                return Ok(());
            }
            if changing || self.rejected {
                self.resizing = None;
                c.changed(t, false);
            } else if let Some(mut r) = self.resizing.take() {
                let height = r.vp.output_size.1;
                if c.resize(t, self.codec, fitted, self.output_size.1, self.budget)
                    .is_some_and(|v| v.height == height)
                {
                    match r.worker.ready() {
                        Ok(false) if r.at.elapsed() < Duration::from_secs(3) => {
                            self.resizing = Some(r)
                        }
                        Ok(true) => {
                            let pts = (start.elapsed().as_nanos() / 100) as i64;
                            let sent = Instant::now();
                            let commit = convert(gpu, &mut r.vp, tex).and_then(|surface| {
                                let ticket = r.worker.frame(
                                    surface.clone(),
                                    pts,
                                    true,
                                    c.rate(self.budget),
                                    true,
                                )?;
                                Ok((surface, ticket))
                            });
                            if let Ok((surface, ticket)) = commit {
                                self.output_size = r.vp.output_size;
                                *processor = Some(r.vp);
                                self.active = Some(r.worker);
                                self.last_surface = Some(surface);
                                self.bitrate = ticket.bps;
                                self.rejected = false;
                                self.pending_surface = false;
                                c.changed(t, false);
                                record_submitted(&mut self.submitted, pts, sent);
                                return self.publish(vec![ticket.frame]);
                            }
                            c.changed(t, true);
                        }
                        _ => c.changed(t, true),
                    }
                }
            } else if let Some(v) = c.resize(t, self.codec, fitted, self.output_size.1, self.budget)
            {
                let open = || -> Result<Resize> {
                    let mut vp = gpu::Processor::new(gpu, size, v, rotation)?;
                    let warm = convert(gpu, &mut vp, tex)?;
                    let worker = switch_encoder::Worker::open(
                        &gpu.device,
                        self.codec,
                        v,
                        self.budget,
                        Some(warm),
                    )?;
                    Ok(Resize {
                        worker,
                        vp,
                        at: Instant::now(),
                    })
                };
                match open() {
                    Ok(r) => self.resizing = Some(r),
                    Err(_) => c.changed(t, true),
                }
            }
        }
        self.last_surface = Some(convert(gpu, processor.as_mut().unwrap(), tex)?);
        self.pending_surface = true;
        self.encode(start)
    }
}

impl Capture<'_> {
    fn sync_pq_request(&mut self) -> bool {
        let requested = self.pq_requested.load(Ordering::Acquire);
        if requested && !self.pq_seen_requested {
            self.pq_failed = false;
        }
        self.pq_seen_requested = requested;
        requested
    }
    fn prepare_switch(&mut self) {
        let target = self.switch.load(Ordering::Acquire);
        if let Some(next) = switch_encoder::format(target) {
            let fitted = Video {
                width: self.output_size.0,
                height: self.output_size.1,
                fps: self.fps,
            };

            if next == self.codec {
                let _ =
                    self.switch
                        .compare_exchange(target, 4, Ordering::AcqRel, Ordering::Acquire);
                self.pending = None
            } else if self.pending.as_ref().is_none_or(|(w, _)| w.codec != next) {
                // Keep ordinary captures on their original encoder until a viewer
                // actually needs AVC. Also run here for a static, idle window.
                let Ok(device) = (unsafe { self.last_surface.as_ref().unwrap().GetDevice() })
                else {
                    self.switch.store(4, Ordering::Release);
                    return;
                };
                if self.active.is_none() {
                    if let Ok(mt) = device.cast::<ID3D11Multithread>() {
                        unsafe {
                            let _ = mt.SetMultithreadProtected(true);
                        }
                    }
                }
                match switch_encoder::Worker::open(
                    &device,
                    next,
                    fitted,
                    self.bitrate,
                    self.last_surface.clone(),
                ) {
                    Ok(w) => self.pending = Some((w, Instant::now())),
                    Err(_) => {
                        let _ = self.switch.compare_exchange(
                            target,
                            4,
                            Ordering::AcqRel,
                            Ordering::Acquire,
                        );
                    }
                }
            }
        }
    }
    fn try_boundary(&mut self, time: i64, bps: u32) -> Option<(switch_encoder::Ticket, Instant)> {
        let surface = self.last_surface.as_ref().unwrap();
        let mut boundary = None;
        if let Some((mut worker, at)) = self.pending.take() {
            let requested = self.switch.load(Ordering::Acquire);
            if switch_encoder::format(requested) == Some(worker.codec) {
                match worker.ready() {
                    Ok(false) if at.elapsed() < Duration::from_secs(3) => {
                        self.pending = Some((worker, at))
                    }
                    ready => {
                        let _ = self.switch.compare_exchange(
                            requested,
                            4,
                            Ordering::AcqRel,
                            Ordering::Acquire,
                        );
                        // Only commit a real IDR at the current timestamp. If it misses
                        // the budget, use the same surface on the old transform.
                        if matches!(ready, Ok(true)) {
                            let sent = Instant::now();
                            let device = unsafe { surface.GetDevice() }.ok();
                            if let Ok(ticket) = worker.frame(surface.clone(), time, true, bps, true)
                            {
                                self.codec = worker.codec;
                                self.active = Some(worker);
                                self.rejected = false;
                                if let Some(device) = device {
                                    self.guard.attach(&device);
                                }
                                boundary = Some((ticket, sent));
                            }
                        }
                    }
                }
            }
        }
        boundary
    }
    fn dynamic_frames(
        &mut self,
        start: Instant,
    ) -> Result<Vec<syncstage_desktop::hevc::EncodedFrame>> {
        if self.pending.is_none() && !self.pending_surface && !self.keyframe.load(Ordering::Acquire)
        {
            return Ok(Vec::new());
        }
        let key = self.keyframe.swap(false, Ordering::AcqRel);
        let time = (start.elapsed().as_nanos() / 100) as i64;
        let next = self.target.load(Ordering::Acquire);
        if next != 0 && !self.rejected {
            self.budget = next
        }
        let bps = if self.rejected {
            self.bitrate
        } else {
            self.control
                .as_ref()
                .map_or(self.budget, |c| c.rate(self.budget))
        };
        let boundary = self.try_boundary(time, bps);
        let surface = self.last_surface.as_ref().unwrap();
        let (ticket, sent) = if let Some(done) = boundary {
            done
        } else {
            let sent = Instant::now();
            (
                self.active
                    .as_ref()
                    .unwrap()
                    .frame(surface.clone(), time, key, bps, false)?,
                sent,
            )
        };
        record_submitted(&mut self.submitted, time, sent);
        self.pending_surface = false;
        self.bitrate = ticket.bps;
        self.rejected |= ticket.rejected;
        Ok(vec![ticket.frame])
    }
    fn encode(&mut self, start: Instant) -> Result<()> {
        self.prepare_switch();
        let output = if self.active.is_some() {
            self.dynamic_frames(start)?
        } else {
            if self.pending.is_some() {
                let time = (start.elapsed().as_nanos() / 100) as i64;
                if let Some((ticket, sent)) = self.try_boundary(time, self.bitrate) {
                    self.encoder = None;
                    self.submitted.clear();
                    self.submitted.insert(time, sent);
                    self.pending_surface = false;
                    self.bitrate = ticket.bps;
                    return self.publish(vec![ticket.frame]);
                }
            }
            let encoder = self
                .encoder
                .as_mut()
                .context("Encoder initialization failed")?;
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
                    // Some MFTs only supply periodic keyframes.
                    let _ = encoder.request_keyframe();
                }
                let time = (start.elapsed().as_nanos() / 100) as i64;
                record_submitted(&mut self.submitted, time, Instant::now());
                encoder
                    .submit(self.last_surface.as_ref().unwrap().clone(), time)
                    .context("Submit NV12 surface")?;
                self.pending_surface = false;
                if output.is_empty() {
                    output.extend(encoder.wait_output(Duration::from_millis(10))?);
                }
            }
            output
        };
        self.publish(output)
    }
    fn publish(&mut self, output: Vec<syncstage_desktop::hevc::EncodedFrame>) -> Result<()> {
        let out_size = self.output_size;
        for frame in output {
            let submitted = self.submitted.remove(&frame.time_100ns);
            let length = frame.annex_b.len();
            if length > MAX_FRAME {
                self.keyframe.store(true, Ordering::Release);
                continue;
            }
            if let Some(sent) = submitted {
                self.total_ms += sent.elapsed().as_secs_f64() * 1000.;
                self.timed_frames += 1;
            }
            self.count += 1;
            self.frame_id = self.frame_id.wrapping_add(1);
            self.bytes += length as u64;
            let mut ring = self.sink.ring.lock().unwrap();
            if let Some(slot) = ring.occupied.iter().position(|used| !*used) {
                ring.occupied[slot] = true;
                ring.encoded[slot] = (
                    length,
                    frame.keyframe,
                    self.frame_id,
                    switch_encoder::label(self.codec),
                    self.pq.is_some(),
                );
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
            if let Some(c) = &mut self.control {
                c.observe(self.bytes as f64 * 8. / duration, self.bitrate)
            }
            self.guard.observe(
                self.fps,
                self.total_ms / f64::from(self.timed_frames.max(1)),
                f64::from(self.count) / duration,
            );
            let name = self
                .active
                .as_ref()
                .map(|w| w.name.as_str())
                .or_else(|| self.encoder.as_ref().map(|e| e.name()));
            self.sink.queue.send(Event::Reply(json!({
                "kind": "encodedStats",
                "sessionId": self.sink.id,
                "codec": if self.codec == MFVideoFormat_AV1 { "AV1" } else if self.codec == MFVideoFormat_H264 { "H264" } else { "H265" },
                "width": out_size.0, "height": out_size.1,
                "fps": (f64::from(self.count) / duration).round(),
                "captureFps": (f64::from(self.captured) / duration).round(),
                "encoder": if self.pq.is_some(){Some("NVENC P010")}else{name},
                "pq":self.pq.is_some(),"pqFailed":self.pq_failed,
                "gpu3d":self.guard.load,"gpuProtected":self.guard.protected,"paceCap":self.guard.cap,
                "adaptiveVideo": self.control.as_ref().map(|c| json!({
                    "baseHeight":c.base,"cadence":c.cadence,"motionPermille":c.motion,"edgePermille":c.edges,
                    "budget":self.budget,"pressure":c.pressure,"failed":c.failures,"preparing":self.resizing.is_some()
                })),
                "targetBps": self.bitrate,
                "encodedBps": (self.bytes as f64 * 8. / duration).round(),
                "rateRejected": self.rejected,
                "encodeMs": (10. * self.total_ms / f64::from(self.timed_frames.max(1))).round() / 10.
            })));
            self.last_report = Instant::now();
            self.count = 0;
            self.timed_frames = 0;
            self.captured = 0;
            self.bytes = 0;
            self.total_ms = 0.;
        }
        Ok(())
    }
}
