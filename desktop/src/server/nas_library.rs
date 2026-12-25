use super::{livekit_api, types::*};
use anyhow::{Context, Result, ensure};
use axum::{
    body::Body,
    http::{HeaderValue, StatusCode, header},
    response::Response,
};
use futures_util::StreamExt;
use hmac::Mac;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr},
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    fs::{self, File},
    io::{AsyncRead, AsyncReadExt, AsyncSeekExt},
    process::{Child, Command},
    time::timeout,
};
use tokio_util::io::ReaderStream;

const VIDEOS: &[&str] = &["mp4", "mkv", "webm", "mov", "avi", "ts", "m2ts", "m4v"];
const SUBS: &[&str] = &["srt", "vtt", "ass"];
const BROWSER_AUDIO: &[&str] = &["aac", "mp3", "opus", "vorbis", "flac"];

fn clean_ip(raw: &str) -> &str {
    let value = raw.split(',').next().unwrap_or("").trim();
    value.strip_prefix("::ffff:").unwrap_or(value)
}

pub fn is_lan_address(raw: &str) -> bool {
    let clean = clean_ip(raw);
    if clean == "localhost" {
        return true;
    }
    match clean
        .split('%')
        .next()
        .and_then(|s| s.parse::<IpAddr>().ok())
    {
        Some(IpAddr::V4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        Some(IpAddr::V6(ip)) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
        None => false,
    }
}

pub fn mask_ip(raw: &str) -> String {
    let clean = clean_ip(raw);
    if clean.is_empty() {
        return "unknown".into();
    }
    if let Ok(ip) = clean.parse::<Ipv4Addr>() {
        let [a, b, _, _] = ip.octets();
        return format!("{a}.{b}.*.*");
    }
    format!("{}***", text_limit(clean, 10))
}

#[derive(Default)]
pub struct WanEgressMeter(Mutex<MeterState>);

#[derive(Default)]
struct MeterState {
    buckets: [(u64, u64); 4],
    active: usize,
}

impl MeterState {
    fn record(&mut self, sec: u64, bytes: u64) {
        let bucket = &mut self.buckets[(sec % 4) as usize];
        if bucket.0 != sec {
            *bucket = (sec, 0);
        }
        bucket.1 += bytes;
    }

    fn stats(&self, sec: u64) -> (f64, usize) {
        let bytes: u64 = self
            .buckets
            .iter()
            .filter(|&&(s, _)| s < sec && sec - s <= 3)
            .map(|&(_, b)| b)
            .sum();
        ((bytes as f64 * 8. / 30_000.).round() / 100., self.active)
    }
}

impl WanEgressMeter {
    pub fn stats(&self) -> (f64, usize) {
        self.0.lock().unwrap().stats(now() / 1000)
    }
}

struct Metered(Arc<WanEgressMeter>);
impl Metered {
    fn new(meter: Arc<WanEgressMeter>) -> Self {
        meter.0.lock().unwrap().active += 1;
        Self(meter)
    }

    fn record(&self, bytes: usize) {
        self.0.0.lock().unwrap().record(now() / 1000, bytes as u64);
    }
}
impl Drop for Metered {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().active -= 1;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    rel_path: String,
    filename: String,
    size_bytes: u64,
    duration_sec: f64,
    video_codec: String,
    audio_tracks: Vec<Value>,
    embedded_sub_count: usize,
    external_sub_rel_path: Option<String>,
    needs_audio_remux: bool,
}

struct Ticket {
    probe: Probe,
    audio_track: i64,
}

pub struct NasLibrary {
    root: PathBuf,
    secret: String,
    active: Mutex<Option<(String, Arc<Ticket>)>>,
    pub meter: Arc<WanEgressMeter>,
}

pub fn command(tool: &str) -> Command {
    let exe = format!("{tool}.exe");
    let mut command = Command::new(crate::find_binary(&exe).unwrap_or_else(|| PathBuf::from(exe)));
    command
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .stdin(Stdio::null());
    command
}

fn ext(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn rel_string(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

impl NasLibrary {
    pub async fn new(root: &Path, fallback: &Path, secret: &str, sample: bool) -> Result<Self> {
        fs::create_dir_all(fallback).await?;
        let fallback = fs::canonicalize(fallback).await?;
        let root = if fs::metadata(root).await.is_ok_and(|m| m.is_dir()) {
            fs::canonicalize(root).await?
        } else {
            fallback.clone()
        };
        let lib = Self {
            root,
            secret: secret.into(),
            active: Mutex::new(None),
            meter: Arc::default(),
        };
        if sample
            && lib.root == fallback
            && lib
                .browse("")
                .await
                .is_ok_and(|v| v["items"].as_array().is_some_and(Vec::is_empty))
        {
            let path = fallback.join("sample_nas_demo.mp4");
            let temp = fallback.join(format!(".{}.mp4", id("sample_", 6)));
            let mut ffmpeg = command("ffmpeg");
            ffmpeg
                .args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=duration=6:size=1280x720:rate=30",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=523.25:duration=6",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-shortest",
                ])
                .arg(&temp);
            if timeout(Duration::from_secs(20), ffmpeg.output())
                .await
                .is_ok_and(|r| r.is_ok_and(|o| o.status.success()))
            {
                let _ = fs::rename(&temp, path).await;
            }
            let _ = fs::remove_file(temp).await;
        }
        Ok(lib)
    }

    async fn safe(&self, input: &str) -> Result<PathBuf> {
        let relative = Path::new(input.trim_start_matches(['/', '\\']));
        ensure!(
            relative.components().all(|c| match c {
                Component::Normal(part) => !part.to_string_lossy().contains(':'),
                Component::CurDir => true,
                _ => false,
            }),
            "非法路径访问已拦截"
        );
        let full = fs::canonicalize(self.root.join(relative)).await?;
        ensure!(full.starts_with(&self.root), "非法路径访问已拦截");
        Ok(full)
    }

    fn relative(&self, path: &Path) -> String {
        rel_string(path.strip_prefix(&self.root).expect("NAS path inside root"))
    }

    pub async fn browse(&self, input: &str) -> Result<Value> {
        let dir = self.safe(input).await?;
        let mut reader = fs::read_dir(&dir).await?;
        let mut files = Vec::new();
        let mut names = HashSet::new();
        while let Some(entry) = reader.next_entry().await? {
            let name = entry.file_name().to_string_lossy().into_owned();
            names.insert(name.clone());
            if name.starts_with('.') {
                continue;
            }
            let ty = entry.file_type().await?;
            let path = entry.path();
            let extension = ext(&path);
            if ty.is_dir() || (ty.is_file() && VIDEOS.contains(&extension.as_str())) {
                files.push((name, entry, ty.is_dir(), extension));
            }
        }
        files.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| chinese_order(&a.0, &b.0)));
        let mut items = Vec::with_capacity(files.len());
        for (name, entry, is_dir, extension) in files {
            let path = entry.path();
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            let has_sub = !is_dir && SUBS.iter().any(|s| names.contains(&format!("{stem}.{s}")));
            let size = if is_dir {
                0
            } else {
                entry.metadata().await.map_or(0, |m| m.len())
            };
            items.push(
                json!({"name":name,"relPath":self.relative(&path),"isDir":is_dir,
                "sizeBytes":size,"ext":if is_dir { String::new() } else { format!(".{extension}") },
                "hasExternalSub":has_sub}),
            );
        }
        Ok(json!({"currentPath":self.relative(&dir),"items":items}))
    }

    pub async fn probe(&self, input: &str) -> Result<Probe> {
        let path = self.safe(input).await?;
        let stat = fs::metadata(&path).await?;
        ensure!(stat.is_file(), "目标不是有效的媒体文件");
        let mut result = Probe {
            rel_path: input.into(),
            filename: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            size_bytes: stat.len(),
            duration_sec: 0.,
            video_codec: "h264".into(),
            audio_tracks: Vec::new(),
            embedded_sub_count: 0,
            external_sub_rel_path: None,
            needs_audio_remux: false,
        };
        for sub in SUBS {
            let rel = self.relative(&path.with_extension(sub));
            if self.safe(&rel).await.is_ok_and(|file| file.is_file()) {
                result.external_sub_rel_path = Some(rel);
                break;
            }
        }
        let mut ffprobe = command("ffprobe");
        ffprobe
            .args([
                "-v",
                "quiet",
                "-protocol_whitelist",
                "file,pipe",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
            ])
            .arg(&path);
        if let Ok(Ok(out)) = timeout(Duration::from_secs(15), ffprobe.output()).await
            && out.status.success()
            && let Ok(probe) = serde_json::from_slice::<Value>(&out.stdout)
        {
            result.duration_sec = number(&probe["format"]["duration"], 0.);
            let mut has_primary_video = false;
            for stream in probe["streams"].as_array().into_iter().flatten() {
                match str_value(&stream["codec_type"]) {
                    "video" if !has_primary_video => {
                        let codec = nonempty(&stream["codec_name"], "h264").to_ascii_lowercase();
                        if stream["disposition"]["attached_pic"] != 1 {
                            result.video_codec = codec;
                            has_primary_video = true;
                        }
                    }
                    "subtitle" => result.embedded_sub_count += 1,
                    "audio" => {
                        let mut track = json!({"index":result.audio_tracks.len(),
                            "codec":nonempty(&stream["codec_name"],"unknown").to_ascii_lowercase()});
                        for key in ["language", "title"] {
                            if let Some(field) = stream["tags"].get(key) {
                                track[key] = field.clone();
                            }
                        }
                        result.audio_tracks.push(track);
                    }
                    _ => {}
                }
            }
        }
        let audio = result
            .audio_tracks
            .first()
            .map_or("aac", |a| nonempty(&a["codec"], "aac"));
        result.needs_audio_remux =
            !matches!(ext(&path).as_str(), "mp4" | "webm") || !BROWSER_AUDIO.contains(&audio);
        Ok(result)
    }

    pub fn issue(&self, probe: Probe, wan: &str, audio: i64) -> NasMovie {
        let audio = if audio >= 0 && (audio as usize) < probe.audio_tracks.len() { audio } else { 0 };
        let raw = format!("{}|{}|{audio}", probe.rel_path, id("", 8));
        let signature: String = livekit_api::mac(&self.secret, raw.as_bytes())
            .finalize()
            .into_bytes()
            .iter()
            .take(12)
            .map(|b| format!("{b:02x}"))
            .collect();
        let ticket = format!("nas_{signature}");
        let movie = NasMovie {
            ticket: ticket.clone(),
            filename: probe.filename.clone(),
            duration_sec: probe.duration_sec,
            wan_profile: wan.into(),
            needs_remux: probe.needs_audio_remux || audio != 0,
            has_subtitle: probe.external_sub_rel_path.is_some() || probe.embedded_sub_count > 0,
            audio_track_index: audio,
        };
        *self.active.lock().unwrap() = Some((
            ticket,
            Arc::new(Ticket {
                probe,
                audio_track: audio,
            }),
        ));
        movie
    }

    fn ticket(&self, key: &str) -> Option<Arc<Ticket>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(id, _)| id == key)
            .map(|(_, t)| t.clone())
    }

    pub async fn stream(
        &self,
        key: &str,
        wan: &str,
        start: f64,
        lan: bool,
        range: Option<&HeaderValue>,
    ) -> Result<Response> {
        let Some(ticket) = self.ticket(key) else {
            return Ok(super::error(
                StatusCode::NOT_FOUND,
                "NAS 放映票据已过期或不存在",
            ));
        };
        let path = self.safe(&ticket.probe.rel_path).await?;
        let meter = (!lan).then(|| self.meter.clone());
        if !ticket.probe.needs_audio_remux
            && ticket.audio_track == 0
            && start <= 0.5
            && (lan || wan == "original")
        {
            let mut file = File::open(&path).await?;
            let size = file.metadata().await?.len();
            let mut builder = Response::builder()
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(
                    header::CONTENT_TYPE,
                    if ext(&path) == "webm" {
                        "video/webm"
                    } else {
                        "video/mp4"
                    },
                );
            let (offset, length) = if let Some(range) = range {
                let Some((from, to)) = range.to_str().ok().and_then(|s| parse_range(s, size))
                else {
                    return Ok(builder
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                        .body(Body::empty())?);
                };
                file.seek(std::io::SeekFrom::Start(from)).await?;
                builder = builder
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_RANGE, format!("bytes {from}-{to}/{size}"));
                (from, to - from + 1)
            } else {
                (0, size)
            };
            debug_assert!(offset + length <= size);
            return Ok(builder
                .header(header::CONTENT_LENGTH, length)
                .body(stream_body(file.take(length), meter, None))?);
        }

        let mut ffmpeg = command("ffmpeg");
        ffmpeg.args(["-loglevel", "error", "-protocol_whitelist", "file,pipe"]);
        if start > 0.5 {
            ffmpeg.args(["-ss", &format!("{start:.2}")]);
        }
        ffmpeg.arg("-i").arg(path).args([
            "-map",
            "0:V:0",
            "-map",
            &format!("0:a:{}?", ticket.audio_track),
        ]);
        if lan || wan == "original" {
            ffmpeg.args(["-c:v", "copy"]);
        } else {
            let (br, buf, height) = match wan {
                "wan_8m" => ("8000k", "14000k", 1080),
                "wan_2m" => ("2400k", "4800k", 720),
                _ => ("4000k", "7500k", 1080),
            };
            ffmpeg.args([
                "-vf",
                &format!("scale=-2:'min({height},ih)'"),
                "-c:v",
                "libx264",
                "-preset",
                "superfast",
                "-tune",
                "zerolatency",
                "-pix_fmt",
                "yuv420p",
                "-maxrate",
                br,
                "-bufsize",
                buf,
            ]);
        }
        ffmpeg.args([
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-b:a",
            "192k",
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]);
        pipe(ffmpeg, "video/mp4", meter)
    }

    pub async fn subtitle(&self, key: &str) -> Result<Response> {
        let Some(ticket) = self.ticket(key) else {
            return Ok(Response::builder()
                .status(StatusCode::NOT_FOUND)
                .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(Body::from("Not found"))?);
        };
        let ty = "text/vtt; charset=utf-8";
        let probe = &ticket.probe;
        let body = if let Some(sub) = &probe.external_sub_rel_path {
            let path = self.safe(sub).await?;
            if ext(&path) != "vtt" {
                return subtitle_pipe(&path, ty);
            }
            stream_body(File::open(path).await?, None, None)
        } else if probe.embedded_sub_count > 0 {
            return subtitle_pipe(&self.safe(&probe.rel_path).await?, ty);
        } else {
            Body::from("WEBVTT\n\n")
        };
        Ok(Response::builder()
            .header(header::CONTENT_TYPE, ty)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(body)?)
    }
}

fn chinese_order(a: &str, b: &str) -> std::cmp::Ordering {
    use windows::{
        Win32::Globalization::{COMPARE_STRING_FLAGS, CompareStringEx},
        core::w,
    };
    let a: Vec<_> = a.encode_utf16().collect();
    let b: Vec<_> = b.encode_utf16().collect();
    // Windows supplies the Chinese collation data without bundling an ICU DLL.
    unsafe {
        CompareStringEx(
            w!("zh-CN"),
            COMPARE_STRING_FLAGS(0),
            &a,
            &b,
            None,
            None,
            None,
        )
    }
    .0
    .cmp(&2)
}

fn parse_range(range: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = range.strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        return (suffix > 0).then_some((size.saturating_sub(suffix), last));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        end.parse::<u64>().ok()?.min(last)
    };
    (start <= end).then_some((start, end))
}

fn stream_body(
    reader: impl AsyncRead + Send + 'static,
    meter: Option<Arc<WanEgressMeter>>,
    child: Option<Child>,
) -> Body {
    let tap = meter.map(Metered::new);
    Body::from_stream(
        ReaderStream::with_capacity(reader, 64 * 1024).map(move |chunk| {
            // Keep the process tied to this response. Dropping it cancels a transcode.
            let _child = &child;
            if let (Some(tap), Ok(bytes)) = (&tap, &chunk) {
                tap.record(bytes.len());
            }
            chunk
        }),
    )
}

fn pipe(mut cmd: Command, ty: &str, meter: Option<Arc<WanEgressMeter>>) -> Result<Response> {
    let mut child = cmd.stderr(Stdio::null()).stdout(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().context("Missing ffmpeg output")?;
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, ty)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(stream_body(stdout, meter, Some(child)))?)
}

fn subtitle_pipe(path: &Path, ty: &str) -> Result<Response> {
    let mut ffmpeg = command("ffmpeg");
    ffmpeg
        .args([
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(path)
        .args(["-map", "0:s:0", "-f", "webvtt", "pipe:1"]);
    pipe(ffmpeg, ty, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_suffix_and_invalid_media_ranges() {
        assert_eq!(parse_range("bytes=-3", 7), Some((4, 6)));
        assert_eq!(parse_range("bytes=4-12", 7), Some((4, 6)));
        assert_eq!(parse_range("bytes=0-", 0), None);
        for range in ["bytes=8-", "bytes=3-2", "bytes=-0", "bytes=1-2,4-5"] {
            assert_eq!(parse_range(range, 7), None);
        }
    }

    #[test]
    fn local_and_private_addresses() {
        for ip in [
            "localhost",
            "::1",
            "::ffff:192.168.1.1, 8.8.8.8",
            "10.2.3.4",
            "127.5.2.1",
            "172.31.0.0",
            "169.254.0.1",
            "fd00::1",
            "fe80::1%12",
        ] {
            assert!(is_lan_address(ip), "{ip}");
        }
        for ip in [
            "",
            "8.8.8.8",
            "172.32.0.0",
            "100.64.0.1",
            "fd-bad",
            "192.168.1.999",
        ] {
            assert!(!is_lan_address(ip), "{ip}");
        }
    }

    #[test]
    fn meter_uses_last_three_complete_seconds() {
        let mut meter = MeterState::default();
        for second in 96..=101 {
            meter.record(second, 125_000);
        }
        // The ring stores current and three completed buckets.
        assert_eq!(meter.stats(101), (1., 0));
        assert_eq!(meter.stats(105), (0., 0));
    }

    #[tokio::test]
    async fn rejects_nas_traversal_and_windows_alternate_streams() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(id("nas-test-", 8));
        let root = base.join("movies");
        fs::create_dir_all(&root).await?;
        fs::write(root.join("allowed.mp4"), b"stub").await?;
        fs::write(base.join("private.mp4"), b"stub").await?;
        let lib = NasLibrary::new(&root, &root, "key", false).await?;
        assert!(lib.safe("/allowed.mp4").await.is_ok());
        for path in [
            "../private.mp4",
            "..\\private.mp4",
            "C:\\Windows\\win.ini",
            "allowed.mp4:secret",
        ] {
            assert!(lib.safe(path).await.is_err(), "{path}");
        }
        if std::os::windows::fs::symlink_file(base.join("private.mp4"), root.join("escape.mp4"))
            .is_ok()
        {
            assert!(lib.safe("escape.mp4").await.is_err());
        }
        fs::remove_dir_all(base).await?;
        Ok(())
    }
}
