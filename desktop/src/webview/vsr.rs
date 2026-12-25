//! One bounded pipe to an isolated RTX, Gaming SR or HDR decoder process.
//! One in-flight GPU texture pair, or the original mapped RGBA pair on fallback.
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

pub(super) enum Job {
    Cpu(String, u8),
    Decode(String, u8, u64),
    Gpu(u8, [u64; 2]),
}
pub(super) struct Session {
    gpu: Option<super::texture::Bridge>,
    key: String,
    tx: mpsc::SyncSender<Job>,
    process: Arc<Mutex<Child>>,
}
impl Session {
    pub(super) fn present(&self, key: &str) {
        if self.key == key
            && let Some(gpu) = &self.gpu
            && let Err(e) = gpu.present()
        {
            eprintln!("Present texture: {e:#}");
        }
    }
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
    match status[0] {
        42 => bail!("RTX_VSR_INACTIVE"),
        43 => bail!("RTX_HDR_INACTIVE"),
        _ => (),
    }
    ensure!(status[0] == 0, "Video SR error {}", status[0]);
    Ok(())
}

fn backend(name: &str) -> Result<(&'static str, &'static str, &'static str)> {
    match name {
        "gaming" => Ok((
            "gaming",
            "SyncStageGamingSR.exe",
            "Microsoft.Windows.AI.Video.dll",
        )),
        _ => bail!("Unknown reconstruction engine"),
    }
}

fn components(
    root: &std::path::Path,
    name: &str,
) -> Result<(std::path::PathBuf, std::path::PathBuf)> {
    let (folder, program, dll) = backend(name)?;
    let dir = root.join("resources/bin").join(folder);
    let exe = dir.join(program);
    ensure!(
        exe.is_file() && dir.join(dll).is_file(),
        "{name} component missing"
    );
    if name == "gaming" {
        for file in [
            "PerceptiveStreaming.dll",
            "Microsoft.Graphics.Imaging.dll",
            "NPUDetect.dll",
        ] {
            ensure!(dir.join(file).is_file(), "Missing {file}");
        }
    }
    Ok((dir, exe))
}

fn inspect(root: &std::path::Path, name: &str) -> serde_json::Value {
    let Ok((dir, _)) = components(root, name) else {
        return serde_json::Value::Null;
    };
    let file = dir.join("component.json");
    let info = match std::fs::read(file) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)),
        _ => Some(serde_json::Value::Null),
    };
    // The inventory is a local corruption check, not an authority for executable paths.
    let verified = info.as_ref().map(|meta| {
        use sha2::{Digest, Sha256};
        let Some(files) = meta["files"].as_object() else {
            return false;
        };
        let Ok((_, exe, dll)) = backend(name) else {
            return false;
        };
        files.contains_key(exe)
            && files.contains_key(dll)
            && files.iter().all(|(file, hash)| {
                if file.starts_with('.')
                    || !file
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                {
                    return false;
                }
                let Ok(mut src) = std::fs::File::open(dir.join(file)) else {
                    return false;
                };
                let mut sha = Sha256::new();
                std::io::copy(&mut src, &mut sha).is_ok()
                    && hash.as_str() == Some(format!("{:X}", sha.finalize()).as_str())
            })
    });
    json!({"version":info.as_ref().and_then(|v|v["version"].as_str()),"verified":verified})
}

fn start(view: &ICoreWebView2, queue: Queue, call: &Call, origin: &str) -> Result<Session> {
    let p = &call.params;
    let key = p["key"].as_str().context("session")?.to_string();
    ensure!(uuid::Uuid::parse_str(&key).is_ok(), "session");
    let [w, h, x, y]: [u32; 4] = serde_json::from_value(p["size"].clone())?;
    let name = p["engine"].as_str().unwrap_or("rtx");
    let independent = matches!(name, "av1-d3d11va" | "hevc-d3d11va");
    ensure!(independent == (p["independent"] == true), "decoder slot");
    let decoder = independent || matches!(name, "av1-p010" | "hevc-p010");
    let true_hdr = name == "rtx-hdr";
    let driver = name == "rtx" || true_hdr;
    let peak = p["peak"].as_u64().unwrap_or_default();
    if true_hdr {
        // This worker accepts only SDR RGBA8 and returns full-resolution
        // FP16 scRGB. Texture transport currently negotiates SDR NV12 only.
        ensure!(
            p["texture"] != true && (400..=2000).contains(&peak),
            "unsupported TrueHDR settings"
        );
    }
    ensure!(
        w >= 128
            && h >= 128
            && w <= x
            && h <= y
            && x <= 2560
            && y <= 2560
            && (decoder || w * h <= 2073600)
            && x * y <= 3686400
            && x <= w * 2
            && y <= h * 2,
        "unsupported dimensions"
    );
    let app = std::env::current_exe()?;
    let root = app.parent().context("app directory")?;
    let mut texture_decode = false;
    let (dir, exe) = if driver {
        ensure!((w | h | x | y) & 1 == 0, "driver dimensions");
        ensure!(
            super::texture::rtx_adapter(view).unwrap_or(false),
            "RTX adapter unavailable"
        );
        (root.to_path_buf(), app.clone())
    } else if decoder {
        ensure!(x == w && y == h && (w | h) & 1 == 0, "decoder dimensions");
        if independent {
            let dir = crate::codec::locate(root).context("D3D11VA component unavailable")?;
            texture_decode = p["texture"] == true;
            let exe = dir.join("SyncStageDecode.exe");
            (dir, exe)
        } else {
            (root.to_path_buf(), app.clone())
        }
    } else {
        components(root, name)?
    };
    let mut mapping = HANDLE::default();
    let shared = !decoder && p["texture"].as_bool() == Some(true);
    let buffer = if shared {
        None
    } else {
        unsafe {
            let env = view
                .cast::<ICoreWebView2_2>()?
                .Environment()?
                .cast::<ICoreWebView2Environment12>()?;
            let bytes = if decoder {
                16 + 2 * 1024 * 1024 + 3 * w * h
            } else if true_hdr {
                w * h * 4 + x * y * 8
            } else {
                (w * h + x * y) * 4
            };
            let buffer = env.CreateSharedBuffer(u64::from(bytes))?;
            buffer.FileMappingHandle(&mut mapping)?;
            view.cast::<ICoreWebView2_17>()?.PostSharedBufferToScript(
                &buffer,
                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
                &HSTRING::from(json!({"vsr":key}).to_string()),
            )?;
            Some(buffer)
        }
    };
    let mut command = Command::new(exe);
    if driver {
        command.arg("--rtx-driver-worker");
    } else if decoder && !independent {
        command.arg("--hdr-decode-worker");
    }
    let mut child = command
        .current_dir(dir)
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut remote = HANDLE::default();
    let transfer = if shared {
        Ok(())
    } else {
        unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                mapping,
                HANDLE(child.as_raw_handle()),
                &mut remote,
                0,
                false,
                DUPLICATE_SAME_ACCESS,
            )
        }
    };
    drop(buffer);
    if let Err(e) = transfer {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.into());
    }
    let mut input = child.stdin.take().context("input pipe")?;
    let mut output = child.stdout.take().context("output pipe")?;
    let (tx, rx) = mpsc::sync_channel::<Job>(1);
    let gpu = if shared || texture_decode {
        match super::texture::Bridge::open(
            view,
            origin,
            &key,
            HANDLE(child.as_raw_handle()),
            [w, h, x, y],
            tx.clone(),
            queue.clone(),
        ) {
            Ok(s) => Some(s),
            Err(_) if texture_decode => None,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
    } else {
        None
    };
    let process = Arc::new(Mutex::new(child));
    let worker = process.clone();
    let stream_id = key.clone();
    let mut id = call.id.clone();
    let mut config = Vec::from((remote.0 as u64).to_le_bytes());
    let config_words = match name {
        "rtx-hdr" => [w, h, x | 0x8000_0000, y],
        "av1-p010" | "av1-d3d11va" => [w, h, 1, 0],
        "hevc-p010" | "hevc-d3d11va" => [w, h, 2, 0],
        _ => [w, h, x, y],
    };
    for value in config_words {
        config.extend(value.to_le_bytes());
    }
    let texture_ready = texture_decode && gpu.is_some();
    let session = Session {
        key,
        tx,
        process,
        gpu,
    };
    std::thread::Builder::new()
        .name("rtx-video".into())
        .spawn(move || {
            let run = (|| -> Result<()> {
                input.write_all(&config)?;
                ack(&mut output)?;
                queue.send(Event::Reply(
                    json!({"id":id,"result":if independent { texture_ready } else { true }}),
                ));
                while let Ok(job) = rx.recv() {
                    let (next, level) = match job {
                        Job::Decode(next, level, handle) => {
                            id = next;
                            let mut cmd = [0u8; 9];
                            cmd[0] = level | 0x80;
                            cmd[1..].copy_from_slice(&handle.to_le_bytes());
                            input.write_all(&cmd)?;
                            let mut status = [0u8];
                            output.read_exact(&mut status)?;
                            ensure!(status[0] <= 1, "invalid texture response");
                            if status[0] == 1 {
                                queue.send(Event::VsrPresent(stream_id.clone()));
                            }
                            queue.send(Event::Reply(json!({"id":id,"result":status[0]==1})));
                            continue;
                        }
                        Job::Gpu(level, handles) => {
                            id.clear();
                            let mut cmd = [0u8; 17];
                            cmd[0] = level;
                            cmd[1..9].copy_from_slice(&handles[0].to_le_bytes());
                            cmd[9..].copy_from_slice(&handles[1].to_le_bytes());
                            input.write_all(&cmd)?;
                            ack(&mut output)?;
                            queue.send(Event::VsrPresent(stream_id.clone()));
                            continue;
                        }
                        Job::Cpu(id, level) => (id, level),
                    };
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
                if id.is_empty() {
                    queue.send(Event::Reply(
                        json!({"kind":"vsrError","key":stream_id,"error":e.to_string()}),
                    ));
                } else {
                    queue.send(Event::Reply(json!({"id":id,"error":e.to_string()})));
                }
            }
            drop(input);
            if let Ok(mut child) = worker.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        })?;
    Ok(session)
}

pub(super) fn handle(
    slot: &mut Option<Session>,
    view: &ICoreWebView2,
    queue: &Queue,
    call: &Call,
    origin: &str,
) {
    let run = (|| -> Result<()> {
        if call.method == "vsrInfo" {
            let app = std::env::current_exe()?;
            let root = app.parent().context("app directory")?.to_path_buf();
            let adapter = super::texture::rtx_adapter(view).ok();
            let queue = queue.clone();
            let id = call.id.clone();
            std::thread::spawn(move || {
                let native = (adapter == Some(true)).then(|| {
                    json!({
                        "version":"NVIDIA 驱动","verified":true,"driver":true
                    })
                });
                queue.send(Event::Reply(json!({"id":id,"result":{
                    "d3d11va":crate::codec::locate(&root).is_some(),
                    "driverVideo":true,"rtxAdapter":adapter,
                    "rtx":native,"gaming":inspect(&root,"gaming"),
                    "rtx-hdr":native
                }})));
            });
            return Ok(());
        }
        if call.method == "vsrOpen" {
            drop(slot.take());
            *slot = Some(start(view, queue.clone(), call, origin)?);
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
                if let Some(gpu) = &session.gpu {
                    if call.params["independent"] != true {
                        gpu.level(level as u8);
                        return Ok(());
                    }
                    if call.params["texture"] == true
                        && let Ok(handle) = gpu.decoder_target()
                    {
                        if session
                            .tx
                            .try_send(Job::Decode(call.id.clone(), level as u8, handle))
                            .is_err()
                        {
                            gpu.close_remote(handle);
                            bail!("busy");
                        }
                        return Ok(());
                    }
                }
                session
                    .tx
                    .try_send(Job::Cpu(call.id.clone(), level as u8))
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_engines_and_local_inventory() {
        assert!(backend("../rtx").is_err());
        assert!(backend("rtx-hdr").is_err());
        assert!(backend("rtx").is_err());
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        assert!(inspect(root, "gaming").is_null());
        assert!(inspect(root, "rtx-hdr").is_null());
        let rtx = root.join("resources/bin/rtx");
        std::fs::create_dir_all(&rtx).unwrap();
        for f in ["SyncStageVsr.exe", "nvngx_vsr.dll"] {
            std::fs::write(rtx.join(f), []).unwrap();
        }
        assert!(inspect(root, "rtx").is_null());
        let gaming = root.join("resources/bin/gaming");
        std::fs::create_dir_all(&gaming).unwrap();
        for f in [
            "SyncStageGamingSR.exe",
            "Microsoft.Windows.AI.Video.dll",
            "PerceptiveStreaming.dll",
            "Microsoft.Graphics.Imaging.dll",
            "NPUDetect.dll",
        ] {
            std::fs::write(gaming.join(f), []).unwrap();
        }
        std::fs::write(gaming.join("component.json"), b"{").unwrap();
        assert_eq!(inspect(root, "gaming")["verified"], false);
        let sha = "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855";
        let meta = json!({"version":"test","files":{"SyncStageGamingSR.exe":sha,"Microsoft.Windows.AI.Video.dll":sha}});
        std::fs::write(gaming.join("component.json"), meta.to_string()).unwrap();
        assert_eq!(inspect(root, "gaming")["verified"], true);
        std::fs::write(gaming.join("Microsoft.Windows.AI.Video.dll"), b"changed").unwrap();
        assert_eq!(inspect(root, "gaming")["verified"], false);
    }
}
