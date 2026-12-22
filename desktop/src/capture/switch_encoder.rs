//! Each asynchronous transform lives and shuts down on its own MTA thread.
//! Only immutable D3D surfaces cross threads. No second capture or network feed.
use super::*;
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError};
use syncstage_desktop::hevc::EncodedFrame;
use windows::core::GUID;

pub(super) fn label(id: GUID) -> &'static str {
    if id == MFVideoFormat_AV1 {
        "av1"
    } else if id == MFVideoFormat_HEVC {
        "h265"
    } else {
        "h264"
    }
}
pub(super) fn format(code: u32) -> Option<GUID> {
    match code {
        1 => Some(MFVideoFormat_H264),
        2 => Some(MFVideoFormat_HEVC),
        3 => Some(MFVideoFormat_AV1),
        _ => None,
    }
}
struct Job {
    surface: ID3D11Texture2D,
    pts: i64,
    key: bool,
    bps: u32,
}
pub(super) struct Ticket {
    pub frame: EncodedFrame,
    pub bps: u32,
    pub rejected: bool,
}
pub(super) struct Worker {
    pub codec: GUID,
    pub name: String,
    opened: Receiver<Result<String>>,
    boundary_budget: Duration,
    input: SyncSender<Job>,
    output: Receiver<Result<Ticket>>,
}
fn process(enc: &mut HardwareEncoder, job: Job, rate: &mut u32) -> Result<Ticket> {
    let start = Instant::now();
    while !enc.needs_input() {
        ensure!(
            start.elapsed() < Duration::from_millis(180),
            "Encoder input timed out"
        );
        ensure!(enc.poll()?.is_empty(), "Unexpected pending frame");
        if !enc.needs_input() {
            std::thread::sleep(Duration::from_millis(1))
        }
    }
    if job.bps != *rate && enc.set_bitrate(job.bps).is_ok() {
        *rate = job.bps
    }
    if job.key {
        enc.request_keyframe()?
    }
    enc.submit(job.surface, job.pts)?;
    let frame = enc
        .wait_output(Duration::from_millis(180))?
        .context("Encoder did not return a low-latency frame")?;
    ensure!(
        frame.time_100ns == job.pts
            && !frame.annex_b.is_empty()
            && frame.annex_b.len() <= native_share::MAX_FRAME,
        "Unexpected encoder output"
    );
    Ok(Ticket {
        frame,
        bps: *rate,
        rejected: job.bps != *rate,
    })
}
impl Worker {
    pub fn open(
        device: &ID3D11Device,
        codec: GUID,
        v: Video,
        mut rate: u32,
        warm: Option<ID3D11Texture2D>,
    ) -> Result<Self> {
        let device = device.clone();
        let (ready, opened) = mpsc::channel();
        let (input, work) = mpsc::sync_channel(1);
        let (publish, output) = mpsc::channel();
        std::thread::Builder::new()
            .name("screen-mft".into())
            .spawn(move || {
                if let Err(e) = unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
                    let _ = ready.send(Err(e.into()));
                    return;
                }
                let run = || -> Result<()> {
                    let open = |q| {
                        HardwareEncoder::open_tuned(
                            &device, codec, v.width, v.height, v.fps, rate, q,
                        )
                    };
                    let mut enc = open(Some(if codec == MFVideoFormat_AV1 { 65 } else { 35 }))
                        .or_else(|_| open(None))?;
                    if let Some(surface) = warm {
                        let bps = rate;
                        let first = process(
                            &mut enc,
                            Job {
                                surface,
                                pts: 0,
                                key: true,
                                bps,
                            },
                            &mut rate,
                        )?;
                        ensure!(first.frame.keyframe, "Warmup did not produce IDR");
                    }
                    if ready.send(Ok(enc.name().to_owned())).is_err() {
                        return Ok(());
                    }
                    while let Ok(job) = work.recv() {
                        if publish.send(process(&mut enc, job, &mut rate)).is_err() {
                            break;
                        }
                    }
                    Ok(())
                };
                if let Err(error) = run() {
                    let _ = ready.send(Err(error));
                }
                unsafe { RoUninitialize() };
            })?;
        Ok(Self {
            boundary_budget: Duration::from_secs_f64((1.5 / f64::from(v.fps)).min(0.040)),
            codec,
            name: String::new(),
            input,
            output,
            opened,
        })
    }
    pub fn wait_open(&mut self) -> Result<()> {
        self.name = self.opened.recv_timeout(Duration::from_secs(4))??;
        Ok(())
    }
    pub fn ready(&mut self) -> Result<bool> {
        match self.opened.try_recv() {
            Ok(name) => {
                self.name = name?;
                Ok(true)
            }
            Err(TryRecvError::Empty) => Ok(false),
            Err(e) => Err(e.into()),
        }
    }
    pub fn frame(
        &self,
        surface: ID3D11Texture2D,
        pts: i64,
        key: bool,
        bps: u32,
        first: bool,
    ) -> Result<Ticket> {
        self.input
            .try_send(Job {
                surface,
                pts,
                key,
                bps,
            })
            .map_err(|_| anyhow::anyhow!("Encoder unavailable"))?;
        let result = self.output.recv_timeout(if first {
            self.boundary_budget
        } else {
            Duration::from_millis(220)
        })??;
        ensure!(
            !first || (result.frame.keyframe && !result.rejected),
            "No compatible boundary frame"
        );
        Ok(result)
    }
}
