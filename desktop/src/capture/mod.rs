mod dxgi_screen;
pub mod enumerate;
mod gpu;
mod hdr;
mod pq;

mod adaptive;
mod codec_probe;
mod gpu_guard;
pub(crate) use gpu_guard::viewer_gpu;
mod native_share;
mod switch_encoder;
use syncstage_desktop::hevc::HardwareEncoder;
use windows::Win32::Media::MediaFoundation::{
    MFVideoFormat_AV1, MFVideoFormat_H264, MFVideoFormat_HEVC,
};

#[cfg(test)]
mod turn_relay;
mod wasapi;
mod wgc_window;

use crate::webview::bridge::{Event, Queue};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::{Duration, Instant},
};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::{
    Win32::{
        Foundation::HANDLE,
        Graphics::Direct3D11::*,
        System::{Memory::*, WinRT::*},
    },
    core::{HSTRING, Interface},
};

#[derive(Debug, PartialEq, Clone, Copy)]
enum Source {
    Screen(usize),
    Window(usize),
    Picked(usize),
}
impl Source {
    fn parse(id: &str) -> Result<Self> {
        let mut parts = id.split(':');
        let kind = parts.next();
        let handle = parts.next().context("Missing capture handle")?;
        ensure!(
            handle.bytes().all(|b| b.is_ascii_digit()),
            "Invalid capture handle"
        );
        let number = handle.parse::<usize>()?;
        let suffix = parts.next().context("Missing capture identity")?;
        ensure!(number != 0 && parts.next().is_none(), "Invalid source ID");
        if let (Some("window"), Some(owner)) = (kind, suffix.strip_prefix('p')) {
            enumerate::validate(number, owner.parse()?)?;
        } else {
            ensure!(suffix == "0", "Invalid source ID");
        }
        match kind {
            Some("screen") => Ok(Self::Screen(number)),
            Some("window") => Ok(Self::Window(number)),
            Some("picked") => Ok(Self::Picked(number)),
            _ => bail!("Unknown capture source"),
        }
    }
}
#[derive(Clone, Copy, Deserialize)]
struct Video {
    width: u32,
    height: u32,
    fps: u32,
}
impl Video {
    pub(super) fn fit(
        self,
        src_w: u32,
        src_h: u32,
        rotation: D3D11_VIDEO_PROCESSOR_ROTATION,
    ) -> Self {
        let (eff_w, eff_h) = match rotation {
            D3D11_VIDEO_PROCESSOR_ROTATION_90 | D3D11_VIDEO_PROCESSOR_ROTATION_270 => {
                (src_h, src_w)
            }
            _ => (src_w, src_h),
        };
        if eff_w < 2 || eff_h < 2 {
            return self;
        }
        let scale = (self.width as f64 / eff_w as f64)
            .min(self.height as f64 / eff_h as f64)
            .min(1.0);
        let out_w = (((eff_w as f64 * scale).floor() as u32) & !1).clamp(2, self.width);
        let out_h = (((eff_h as f64 * scale).floor() as u32) & !1).clamp(2, self.height);
        Self {
            width: out_w,
            height: out_h,
            fps: self.fps,
        }
    }
    fn bytes(self) -> Result<usize> {
        ensure!(
            (2..=3840).contains(&self.width)
                && (2..=3840).contains(&self.height)
                && self.width % 2 == 0
                && self.height % 2 == 0
                && (1..=60).contains(&self.fps),
            "Invalid NV12 dimensions or frame rate"
        );
        Ok(self.width as usize * self.height as usize * 3 / 2)
    }
    fn pace(self, deadline: &mut Instant) {
        let interval = Duration::from_secs_f64(1. / self.fps as f64);
        *deadline += interval;
        let now = Instant::now();
        if *deadline > now {
            std::thread::sleep(*deadline - now)
        } else if now - *deadline >= interval {
            *deadline = now;
        }
    }
}

#[derive(Clone, Copy)]
enum Input {
    Video(Source, Video),
    Encoded(Source, Video, windows::core::GUID, u32, Option<u32>),
    Audio { pid: u32, window: Option<usize> },
}
#[derive(Default)]
struct Ring {
    occupied: [bool; 3],
    pending: VecDeque<(usize, u64)>,
    posted: [Option<u64>; 3],
    dims: [(u32, u32); 3],
    encoded: [(usize, bool, u32, &'static str, bool); 3],
    wake: bool,
    sequence: u64,
}
impl Ring {
    fn reserve(&mut self) -> Option<usize> {
        let slot = self
            .occupied
            .iter()
            .position(|used| !*used)
            .or_else(|| self.pending.pop_front().map(|p| p.0))?;
        self.occupied[slot] = true;
        Some(slot)
    }
    fn publish(&mut self, slot: usize, time: u64, video: bool) -> bool {
        if video {
            for (old, _) in self.pending.drain(..) {
                self.occupied[old] = false;
            }
        }
        self.pending.push_back((slot, time));
        if self.wake || (video && self.posted.iter().any(Option::is_some)) {
            return false;
        }
        self.wake = true;
        true
    }
    fn take(&mut self) -> Option<(usize, u64, u64)> {
        self.wake = false;
        let (slot, time) = self.pending.pop_front()?;
        self.sequence += 1;
        self.posted[slot] = Some(self.sequence);
        Some((slot, time, self.sequence))
    }
    fn ack(&mut self, slot: usize, sequence: u64) -> bool {
        if self.posted.get(slot) != Some(&Some(sequence)) {
            return false;
        }
        self.posted[slot] = None;
        self.occupied[slot] = false;
        !self.pending.is_empty()
    }
}

struct Mapping(MEMORY_MAPPED_VIEW_ADDRESS);
// A separate mapped view owns its pages independently of the STA's COM object.
// Only the worker writes, and only to reserved slots that JS has released.
unsafe impl Send for Mapping {}
impl Drop for Mapping {
    fn drop(&mut self) {
        unsafe {
            let _ = UnmapViewOfFile(self.0);
        }
    }
}
pub(crate) enum Notice {
    Ready,
    Data,
    Ended(String),
}
struct Sink {
    id: String,
    queue: Queue,
    mapping: Mapping,
    size: usize,
    stopped: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    ring: Arc<Mutex<Ring>>,
    initialized: bool,
}
impl Sink {
    fn notify(&self, event: Notice) {
        self.queue.send(Event::Capture(self.id.clone(), event))
    }
    fn ready(&mut self) {
        if !self.initialized {
            self.initialized = true;
            self.notify(Notice::Ready)
        }
    }
    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }
    fn slot(&mut self, slot: usize) -> &mut [u8] {
        unsafe {
            std::slice::from_raw_parts_mut(
                self.mapping.0.Value.cast::<u8>().add(slot * self.size),
                self.size,
            )
        }
    }
    fn publish(&self, slot: usize, time: u64, video: bool) {
        if self.ring.lock().unwrap().publish(slot, time, video) {
            self.notify(Notice::Data)
        }
    }
    fn audio(&mut self, bytes: &[u8]) {
        let slot = self.ring.lock().unwrap().reserve();
        if let Some(slot) = slot {
            self.slot(slot).copy_from_slice(bytes);
            self.publish(slot, 0, false);
        }
    }
}

trait VideoSink {
    fn fp16(
        &mut self,
        _gpu: &gpu::Device,
        _tex: &ID3D11Texture2D,
        _config: Video,
        _start: Instant,
        _white: f32,
    ) -> Result<bool> {
        Ok(false)
    }
    fn pacing(&self, config: Video) -> Video {
        config
    }
    fn idle(&mut self, _start: Instant) -> Result<()> {
        Ok(())
    }
    fn reset_device(&mut self) {}
    fn paused(&self) -> bool;
    fn stopped(&self) -> bool;
    fn video(
        &mut self,
        gpu: &gpu::Device,
        processor: &mut Option<gpu::Processor>,
        texture: &ID3D11Texture2D,
        config: Video,
        rotation: D3D11_VIDEO_PROCESSOR_ROTATION,
        start: Instant,
    ) -> Result<()>;
}

impl VideoSink for Sink {
    fn paused(&self) -> bool {
        self.initialized && self.paused.load(Ordering::Acquire)
    }
    fn stopped(&self) -> bool {
        Sink::stopped(self)
    }
    fn video(
        &mut self,
        gpu: &gpu::Device,
        processor: &mut Option<gpu::Processor>,
        texture: &ID3D11Texture2D,
        config: Video,
        rotation: D3D11_VIDEO_PROCESSOR_ROTATION,
        start: Instant,
    ) -> Result<()> {
        let slot = self.ring.lock().unwrap().reserve();
        let Some(slot) = slot else { return Ok(()) };
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { texture.GetDesc(&mut desc) };
        let size = (desc.Width, desc.Height);
        let fitted = config.fit(desc.Width, desc.Height, rotation);
        let out_size = (fitted.width, fitted.height);
        if processor
            .as_ref()
            .is_none_or(|p| p.input_size != size || p.output_size != out_size)
        {
            *processor = Some(gpu::Processor::new(gpu, size, fitted, rotation)?);
        }
        let timestamp = start.elapsed().as_micros() as u64;
        let frame_bytes = fitted.bytes()?;
        processor
            .as_mut()
            .unwrap()
            .convert(texture, &mut self.slot(slot)[..frame_bytes])?;
        self.ring.lock().unwrap().dims[slot] = out_size;
        self.ready();
        self.publish(slot, timestamp, true);
        Ok(())
    }
}
struct Session {
    input: Input,
    stopped: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    ring: Arc<Mutex<Ring>>,
    keyframe: Arc<AtomicBool>,
    target: Arc<AtomicU32>,
    switch: Arc<AtomicU32>,
    pq: Arc<AtomicBool>,
    request: Option<String>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}
#[derive(Default)]
pub(crate) struct Sessions {
    active: HashMap<String, Session>,

    prepared: Option<Source>,
}
fn post(view: &ICoreWebView2, msg: Value) -> Result<()> {
    unsafe { view.PostWebMessageAsJson(&HSTRING::from(msg.to_string()))? };
    Ok(())
}
pub(crate) fn probe_hardware_codecs(params: &Value) -> Result<Value> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let result = (|| -> Result<Value> {
        if params["hdr"] == true {
            return codec_probe::measure_hdr();
        }
        if params["verify"] == true {
            return codec_probe::measure(params);
        }
        let gpu = gpu::Device::new(None)?;
        let probe = |subtype| {
            HardwareEncoder::open_codec(&gpu.device, subtype, 1920, 1080, 60, 8_000_000)
                .map(|encoder| encoder.name().to_owned())
                .ok()
        };
        Ok(
            json!({"hevc":probe(MFVideoFormat_HEVC),"av1":probe(MFVideoFormat_AV1),"h264":probe(MFVideoFormat_H264)}),
        )
    })();
    unsafe { RoUninitialize() };
    result
}
impl Sessions {
    pub fn clear(&mut self) {
        self.prepared = None;
        self.active.clear();
    }
    pub fn navigating(&mut self, view: &ICoreWebView2) {
        self.stop_all(view, "Navigation started");
    }
    pub fn stop_all(&mut self, view: &ICoreWebView2, reason: &str) {
        self.prepared = None;
        // A canceled navigation leaves the current JS document alive.
        while let Some(id) = self.active.keys().next().cloned() {
            let _ = self.end(view, &id, reason);
        }
    }
    pub fn handle(
        &mut self,
        view: &ICoreWebView2,
        queue: &Queue,
        method: &str,
        id: &str,
        p: &Value,
    ) -> Option<Result<()>> {
        let sid = p["sessionId"].as_str().unwrap_or("");
        match method {
            "setVideoStandby" => {
                if let Some(s) = self.active.get(sid)
                    && !matches!(s.input, Input::Audio { .. })
                    && let Some(paused) = p["paused"].as_bool()
                {
                    if !paused {
                        s.keyframe.store(true, Ordering::Release);
                    }
                    s.paused.store(paused, Ordering::Release);
                }
                Some(Ok(()))
            }
            "setCaptureHdr" => {
                if let Some(s) = self.active.get(sid)
                    && let Input::Encoded(_, _, codec, _, None) = s.input
                {
                    let allowed = p["enabled"] == true
                        && s.switch.load(Ordering::Acquire) == 0
                        && (codec == MFVideoFormat_HEVC || codec == MFVideoFormat_AV1)
                        && std::env::var("SYNCSTAGE_HDR_LAB").as_deref() == Ok("1");
                    if s.pq.swap(allowed, Ordering::AcqRel) != allowed {
                        s.keyframe.store(true, Ordering::Release)
                    }
                }
                Some(Ok(()))
            }
            "switchCaptureCodec" => {
                if let Some(s) = self.active.get(sid)
                    && matches!(s.input, Input::Encoded(..))
                    && (s.switch.load(Ordering::Acquire) != 0 || p["codec"] == "h264")
                {
                    let code = match p["codec"].as_str() {
                        Some("h264") => 1,
                        Some("h265") => 2,
                        Some("av1") => 3,
                        _ => return Some(Ok(())),
                    };
                    s.pq.store(false, Ordering::Release);
                    s.switch.store(code, Ordering::Release);
                    s.keyframe.store(true, Ordering::Release);
                }
                Some(Ok(()))
            }
            "setCaptureBitrate" => {
                if let Some(s) = self.active.get(sid)
                    && let Input::Encoded(_, _, _, ceiling, _) = s.input
                    && let Some(rate) = p["bps"].as_u64()
                    && (100_000..=u64::from(ceiling)).contains(&rate)
                {
                    s.target.store(rate as u32, Ordering::Release);
                }
                Some(Ok(()))
            }
            "requestKeyframe" => {
                if let Some(s) = self.active.get(sid) {
                    s.keyframe.store(true, Ordering::Release);
                }
                Some(Ok(()))
            }
            "prepareCapture" => {
                self.prepared = None;
                let result = match p["sourceId"].as_str().map(Source::parse).transpose() {
                    Ok(source) => {
                        self.prepared = source;
                        json!({"id":id,"result":{"ok":true,"wasapiAvailable":true}})
                    }
                    Err(e) => json!({"id":id,"error":e.to_string()}),
                };
                Some(post(view, result))
            }
            "startEncodedCapture" | "startVideoCapture" | "startWasapiCapture" => {
                let result = self.start(view, queue, method, id, p);
                Some(match result {
                    Err(e) => post(
                        view,
                        json!({"id":id,"result":{"ok":false,"error":format!("{e:#}")}}),
                    ),
                    Ok(()) => Ok(()),
                })
            }
            "releaseSlot" => Some((|| {
                if let Some(s) = self.active.get(sid)
                    && let (Some(slot), Some(seq)) = (p["slot"].as_u64(), p["sequence"].as_u64())
                {
                    let pending = s.ring.lock().unwrap().ack(slot as usize, seq);
                    if pending {
                        self.data(view, sid)?;
                    }
                }
                Ok(())
            })()),
            "stopVideoCapture" | "stopWasapiCapture" => Some((|| {
                self.end(view, sid, "Capture stopped")?;
                post(view, json!({"id":id,"result":{"ok":true}}))
            })()),
            _ => None,
        }
    }
    fn start(
        &mut self,
        view: &ICoreWebView2,
        queue: &Queue,
        method: &str,
        id: &str,
        p: &Value,
    ) -> Result<()> {
        let sid = p["sessionId"].as_str().context("Missing session ID")?;
        uuid::Uuid::parse_str(sid)?;
        ensure!(!self.active.contains_key(sid), "Duplicate capture session");
        let source = || Source::parse(p["sourceId"].as_str().unwrap_or(""));
        let (input, size) = if method != "startWasapiCapture" {
            let config: Video = serde_json::from_value(p.clone())?;
            let source = source()?;
            ensure!(
                self.prepared.take() == Some(source),
                "Prepare the selected capture source first"
            );
            let bytes = config.bytes()?;
            if method == "startEncodedCapture" {
                let codec = match p["codec"].as_str() {
                    Some("h264") => MFVideoFormat_H264,
                    Some("h265") => MFVideoFormat_HEVC,
                    Some("av1") => MFVideoFormat_AV1,
                    _ => bail!("Unknown encoded format"),
                };
                let bitrate = p["bitrate"]
                    .as_u64()
                    .filter(|n| (100_000..=100_000_000).contains(n))
                    .context("Invalid bitrate")? as u32;
                let start = (p["lowUplink"].as_bool() == Some(true)).then(|| {
                    p["initialBps"]
                        .as_u64()
                        .filter(|n| (100_000..=bitrate as u64).contains(n))
                        .map_or(bitrate, |n| n as u32)
                });
                (
                    Input::Encoded(source, config, codec, bitrate, start),
                    native_share::MAX_FRAME,
                )
            } else {
                (Input::Video(source, config), bytes)
            }
        } else {
            if let Some(previous) = self
                .active
                .iter()
                .find_map(|(id, s)| matches!(s.input, Input::Audio { .. }).then(|| id.clone()))
            {
                self.end(view, &previous, "Audio source changed")?;
            }
            let mut browser = 0;
            unsafe { view.BrowserProcessId(&mut browser)? };
            ensure!(browser != 0, "WebView2 browser process is unavailable");
            let (pid, window) = match p["mode"].as_str() {
                Some("window" | "include") => {
                    let Source::Window(h) = source()? else {
                        bail!("Process audio requires a window")
                    };
                    let audio = enumerate::audio_handle(h);
                    (wasapi::include_pid(audio, browser)?, Some(audio))
                }
                Some("system_no_self" | "exclude") => (browser, None),
                _ => bail!("Unknown audio mode"),
            };
            (Input::Audio { pid, window }, wasapi::CHUNK)
        };
        ensure!(self.active.len() < 3, "Stop an existing capture first");
        let mapping = unsafe {
            let env = view
                .cast::<ICoreWebView2_2>()?
                .Environment()?
                .cast::<ICoreWebView2Environment12>()?;
            let buffer = env.CreateSharedBuffer((size * 3) as u64)?;
            let mut handle = HANDLE::default();
            buffer.FileMappingHandle(&mut handle)?;
            let ptr = MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, size * 3);
            ensure!(!ptr.Value.is_null(), "Cannot map capture buffer");
            let mapping = Mapping(ptr);
            view.cast::<ICoreWebView2_17>()?.PostSharedBufferToScript(
                &buffer,
                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                &HSTRING::from(json!({"sessionId":sid,"slotBytes":size}).to_string()),
            )?;
            mapping
        };
        let session = Session {
            input,
            stopped: Default::default(),
            paused: Default::default(),
            ring: Default::default(),
            keyframe: Arc::new(AtomicBool::new(true)),
            pq: Default::default(),
            target: Default::default(),
            switch: Arc::new(AtomicU32::new(
                if p["smartSwitch"] == true && matches!(input, Input::Encoded(_, _, _, _, Some(_)))
                {
                    4
                } else {
                    0
                },
            )),
            request: Some(id.to_string()),
        };
        let mut sink = Sink {
            id: sid.to_string(),
            queue: queue.clone(),
            mapping,
            size,
            stopped: session.stopped.clone(),
            paused: session.paused.clone(),
            ring: session.ring.clone(),
            initialized: false,
        };
        let keyframe = session.keyframe.clone();
        let target = session.target.clone();
        let switch = session.switch.clone();
        let pq = session.pq.clone();
        let policy = (switch.load(Ordering::Acquire) != 0 && p["adaptiveVideo"] == true)
            .then_some(p["preferDetail"] == true);
        std::thread::Builder::new()
            .name("capture".into())
            .spawn(move || {
                let result = (|| -> Result<()> {
                    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
                    let result = match input {
                        Input::Video(Source::Screen(h), v) => dxgi_screen::run(h, v, &mut sink),
                        Input::Video(Source::Window(h), v) => wgc_window::run(h, v, &mut sink),
                        Input::Video(Source::Picked(id), v) => {
                            wgc_window::run_picked(id, v, &mut sink)
                        }
                        Input::Encoded(source, v, codec, bitrate, start) => native_share::run(
                            source,
                            v,
                            codec,
                            start.unwrap_or(bitrate),
                            start.is_some(),
                            keyframe,
                            target,
                            switch,
                            pq,
                            policy,
                            &mut sink,
                        ),
                        Input::Audio { pid, window } => wasapi::run(pid, window, &mut sink),
                    };
                    unsafe { RoUninitialize() };
                    result
                })();
                sink.notify(Notice::Ended(
                    result.err().map(|e| format!("{e:#}")).unwrap_or_default(),
                ));
            })?;
        self.active.insert(sid.to_string(), session);
        Ok(())
    }
    pub fn notice(&mut self, view: &ICoreWebView2, id: &str, notice: Notice) -> Result<()> {
        let Some(session) = self.active.get_mut(id) else {
            return Ok(());
        };
        match notice {
            Notice::Ready => {
                if let Some(call) = session.request.take() {
                    let mode = match session.input {
                        Input::Audio {
                            window: Some(_), ..
                        } => "include",
                        Input::Audio { .. } => "exclude",
                        _ => "video",
                    };
                    post(view, json!({"id":call,"result":{"ok":true,"mode":mode}}))?;
                }
                Ok(())
            }
            Notice::Data => self.data(view, id),
            Notice::Ended(reason) => self.end(view, id, &reason),
        }
    }
    fn data(&self, view: &ICoreWebView2, id: &str) -> Result<()> {
        let s = &self.active[id];
        let mut ring = s.ring.lock().unwrap();
        loop {
            if matches!(s.input, Input::Video(..)) && ring.posted.iter().any(Option::is_some) {
                break;
            }
            let Some((slot, time, sequence)) = ring.take() else {
                break;
            };
            let mut value = match s.input {
                Input::Video(_, v) => {
                    let (w, h) = match ring.dims[slot] {
                        (w, h) if w >= 2 && h >= 2 => (w, h),
                        _ => (v.width, v.height),
                    };
                    json!({"kind":"videoFrame","width":w,"height":h,"strideY":w,"strideUV":w,"timestampUs":time})
                }
                Input::Encoded(..) => {
                    let (width, height) = ring.dims[slot];
                    let (length, keyframe, frame_id, codec, pq) = ring.encoded[slot];
                    json!({"kind":"encodedFrame","pq":pq,"codec":codec,"width":width,"height":height,"length":length,"keyframe":keyframe,"frameId":frame_id,"timestampUs":time})
                }
                Input::Audio { .. } => json!({"kind":"audioPacket"}),
            };
            value["slot"] = json!(slot);
            value["sequence"] = json!(sequence);
            value["sessionId"] = json!(id);
            post(view, value)?;
        }
        Ok(())
    }
    fn end(&mut self, view: &ICoreWebView2, id: &str, reason: &str) -> Result<()> {
        if let Some(mut s) = self.active.remove(id) {
            if let Some(call) = s.request.take() {
                post(
                    view,
                    json!({"id":call,"result":{"ok":false,"error":reason}}),
                )?;
            }
            drop(s);
            post(
                view,
                json!({"kind":"captureEnded","sessionId":id,"reason":reason}),
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_require_exact_native_shape() {
        assert_eq!(Source::parse("screen:16:0").unwrap(), Source::Screen(16));
        assert_eq!(Source::parse("window:99:0").unwrap(), Source::Window(99));
        for id in [
            "screen:0:0",
            "window:-1:0",
            "window:12:1",
            "window:12:0:1",
            "screen:12",
            "camera:12:0",
            "window:+12:0",
        ] {
            assert!(Source::parse(id).is_err());
        }
    }
    #[test]
    fn slots_keep_latest_video_and_protect_posted_frames() {
        let mut r = Ring::default();
        let a = r.reserve().unwrap();
        assert!(r.publish(a, 10, true));
        let (_, _, seq) = r.take().unwrap();
        for t in 11..99 {
            let b = r.reserve().unwrap();
            assert_ne!(b, a);
            assert!(!r.publish(b, t, true));
        }
        assert!(!r.ack(a, seq + 1));
        assert!(r.ack(a, seq));
        assert_eq!(r.take().unwrap().1, 98);
        assert!(!r.ack(a, seq));
    }
    #[test]
    fn audio_never_overwrites_posted_slots() {
        let mut r = Ring::default();
        for i in 0..3 {
            let s = r.reserve().unwrap();
            r.publish(s, i, false);
            r.take();
        }
        assert!(r.reserve().is_none());
        r.ack(0, 1);
        assert_eq!(r.reserve(), Some(0));
    }
    #[test]
    fn clearing_sessions_cancels_workers_and_discards_preparation() {
        let stopped = Arc::new(AtomicBool::new(false));
        let mut sessions = Sessions {
            prepared: Some(Source::Window(7)),
            ..Default::default()
        };
        sessions.active.insert(
            "audio".into(),
            Session {
                stopped: stopped.clone(),
                paused: Default::default(),
                input: Input::Audio {
                    pid: 42,
                    window: None,
                },
                ring: Default::default(),
                keyframe: Default::default(),
                pq: Default::default(),
                target: Default::default(),
                switch: Default::default(),
                request: None,
            },
        );
        sessions.clear();
        assert!(stopped.load(Ordering::Acquire));
        assert!(sessions.active.is_empty() && sessions.prepared.is_none());
    }
    #[test]
    fn nv12_dimensions() {
        let mut v = Video {
            width: 1920,
            height: 1080,
            fps: 60,
        };
        assert_eq!(v.bytes().unwrap(), 3110400);
        // Portrait 600x1200 window fits inside 1920x1080 without stretching -> 540x1080
        let portrait = v.fit(600, 1200, D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY);
        assert_eq!((portrait.width, portrait.height), (540, 1080));
        // Smaller 4:3 window (800x600) keeps crisp native aspect without upscaling
        let small = v.fit(800, 600, D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY);
        assert_eq!((small.width, small.height), (800, 600));
        // Larger 21:9 window (3440x1440) scales proportionally inside 1920x1080 -> 1920x802
        let wide = v.fit(3440, 1440, D3D11_VIDEO_PROCESSOR_ROTATION_IDENTITY);
        assert_eq!(wide.width, 1920);
        assert_eq!(wide.height % 2, 0);
        assert!((wide.height as i32 - 804).abs() <= 2);
        v.height += 1;
        assert!(v.bytes().is_err());
    }
}
