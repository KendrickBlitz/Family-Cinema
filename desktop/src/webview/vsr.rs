//! One bounded pipe to an optional, isolated NVIDIA SDK process.
//! The WebView and worker alternate ownership of a single RGBA input/output pair.
use super::bridge::{Call, Event, Queue};
use anyhow::{Context, Result, bail, ensure};
use serde_json::json;
use std::{
    io::{Read, Write},
    os::windows::{io::AsRawHandle, process::CommandExt},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    time::Instant,
};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::{
    Win32::{
        Foundation::*,
        System::Threading::{CREATE_NO_WINDOW, GetCurrentProcess},
    },
    core::{HSTRING, Interface},
};

pub(super) struct Session {
    key: String,
    tx: mpsc::SyncSender<(String, u8)>,
    process: Arc<Mutex<Child>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        // A wedged GPU driver in the helper must never block the WebView thread.
        if let Ok(mut process) = self.process.try_lock() {
            let _ = process.kill();
        }
    }
}

fn ack(pipe: &mut impl Read) -> Result<()> {
    let mut status = [0];
    pipe.read_exact(&mut status)?;
    ensure!(status[0] == 0, "RTX Video error {}", status[0]);
    Ok(())
}

fn start(view: &ICoreWebView2, queue: Queue, call: &Call) -> Result<Session> {
    let p = &call.params;
    let key = p["key"].as_str().context("session")?.to_string();
    ensure!(uuid::Uuid::parse_str(&key).is_ok(), "session");
    let [w, h, x, y]: [u32; 4] = serde_json::from_value(p["size"].clone())?;
    ensure!(
        w >= 128
            && h >= 128
            && w <= x
            && h <= y
            && x <= 2560
            && y <= 2560
            && w * h <= 2073600
            && x * y <= 3686400
            && x <= w * 2
            && y <= h * 2,
        "unsupported dimensions"
    );
    let dir = std::env::current_exe()?
        .parent()
        .context("app directory")?
        .join("resources/bin/rtx");
    let exe = dir.join("SyncStageVsr.exe");
    ensure!(
        exe.is_file() && dir.join("nvngx_vsr.dll").is_file(),
        "RTX component missing"
    );
    let mut mapping = HANDLE::default();
    let buffer = unsafe {
        let env = view
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment12>()?;
        let buffer = env.CreateSharedBuffer(u64::from((w * h + x * y) * 4))?;
        buffer.FileMappingHandle(&mut mapping)?;
        view.cast::<ICoreWebView2_17>()?.PostSharedBufferToScript(
            &buffer,
            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
            &HSTRING::from(json!({"vsr":key}).to_string()),
        )?;
        buffer
    };
    let mut child = Command::new(exe)
        .current_dir(dir)
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut remote = HANDLE::default();
    let transfer = unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            mapping,
            HANDLE(child.as_raw_handle()),
            &mut remote,
            0,
            false,
            DUPLICATE_SAME_ACCESS,
        )
    };
    drop(buffer);
    if let Err(e) = transfer {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.into());
    }
    let mut input = child.stdin.take().context("input pipe")?;
    let mut output = child.stdout.take().context("output pipe")?;
    let process = Arc::new(Mutex::new(child));
    let worker = process.clone();
    let (tx, rx) = mpsc::sync_channel::<(String, u8)>(1);
    let mut id = call.id.clone();
    let mut config = Vec::from((remote.0 as u64).to_le_bytes());
    for value in [w, h, x, y] {
        config.extend(value.to_le_bytes());
    }
    let session = Session { key, tx, process };
    std::thread::Builder::new()
        .name("rtx-video".into())
        .spawn(move || {
            let run = (|| -> Result<()> {
                input.write_all(&config)?;
                ack(&mut output)?;
                queue.send(Event::Reply(json!({"id":id,"result":true})));
                while let Ok((next, level)) = rx.recv() {
                    id = next;
                    let start = Instant::now();
                    input.write_all(&[level])?;
                    ack(&mut output)?;
                    queue.send(Event::Reply(
                        json!({"id":id,"result":start.elapsed().as_secs_f64()*1000.0}),
                    ));
                }
                Ok(())
            })();
            if let Err(e) = run {
                queue.send(Event::Reply(json!({"id":id,"error":e.to_string()})));
            }
            drop(input);
            if let Ok(mut child) = worker.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        })?;
    Ok(session)
}

pub(super) fn handle(slot: &mut Option<Session>, view: &ICoreWebView2, queue: &Queue, call: &Call) {
    let run = (|| -> Result<()> {
        if call.method == "vsrOpen" {
            drop(slot.take());
            *slot = Some(start(view, queue.clone(), call)?);
            return Ok(());
        }
        let session = slot.as_ref().context("closed")?;
        ensure!(call.params["key"].as_str() == Some(&session.key), "expired");
        match call.method.as_str() {
            "vsrClose" => {
                drop(slot.take());
            }
            "vsrFrame" => {
                let level = call.params["level"].as_u64().context("level")?;
                ensure!((1..=4).contains(&level), "level");
                session
                    .tx
                    .try_send((call.id.clone(), level as u8))
                    .map_err(|_| anyhow::anyhow!("busy"))?;
            }
            _ => bail!("unknown method"),
        }
        Ok(())
    })();
    if let Err(e) = run
        && !call.id.is_empty()
    {
        queue.send(Event::Reply(json!({"id":call.id,"error":e.to_string()})));
    }
}
