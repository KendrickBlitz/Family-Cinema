use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use axum::{body::Bytes, http::{HeaderMap, Method}};
use reqwest::Url;
use tokio::sync::Notify;
use uuid::Uuid;

use crate::relay::{Loopback, http_url, media_upstream};

const MAX_DVR_SECONDS: f64 = 150.0;
const MAX_SESSION_BYTES: usize = 160 * 1024 * 1024;
const MAX_SEGMENT_BYTES: usize = 24 * 1024 * 1024;
const MAX_PLAYLIST_BYTES: usize = 4 * 1024 * 1024;
const MAX_SESSIONS: usize = 4;
const IDLE_EXPIRE: Duration = Duration::from_secs(35);

#[derive(Clone, Debug, PartialEq)]
struct ParsedSegment {
    uri: String,
    duration: f64,
    discontinuity: bool,
    map_uri: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
enum ParsedPlaylist {
    Master { variant_uri: String },
    Media {
        target_duration: u64,
        segments: Vec<ParsedSegment>,
    },
}

struct CachedSegment {
    seq: u64,
    duration: f64,
    discontinuity: bool,
    init_id: Option<u64>,
    content_type: String,
    bytes: Bytes,
}

struct CachedInit {
    content_type: String,
    bytes: Bytes,
}

struct SessionInner {
    id: String,
    key: (String, Option<String>),
    last_access: Instant,
    target_duration: u64,
    next_seq: u64,
    discontinuity_seq: u64,
    total_duration: f64,
    total_bytes: usize,
    segments: VecDeque<CachedSegment>,
    seen_uris: HashSet<String>,
    seen_order: VecDeque<String>,
    init_by_uri: HashMap<String, u64>,
    inits: HashMap<u64, CachedInit>,
    next_init_id: u64,
    last_error: Option<String>,
    ready_once: bool,
    stopped: bool,
}

impl SessionInner {
    fn new(id: String, key: (String, Option<String>)) -> Self {
        Self {
            id,
            key,
            last_access: Instant::now(),
            target_duration: 4,
            next_seq: 1,
            discontinuity_seq: 0,
            total_duration: 0.0,
            total_bytes: 0,
            segments: VecDeque::new(),
            seen_uris: HashSet::new(),
            seen_order: VecDeque::new(),
            init_by_uri: HashMap::new(),
            inits: HashMap::new(),
            next_init_id: 1,
            last_error: None,
            ready_once: false,
            stopped: false,
        }
    }

    fn push_segment(
        &mut self,
        uri: String,
        duration: f64,
        discontinuity: bool,
        init_id: Option<u64>,
        content_type: String,
        bytes: Bytes,
    ) {
        let seq = self.next_seq;
        self.next_seq += 1;
        let len = bytes.len();
        self.total_duration += duration.max(0.1);
        self.total_bytes += len;
        self.segments.push_back(CachedSegment {
            seq,
            duration: duration.max(0.1),
            discontinuity,
            init_id,
            content_type,
            bytes,
        });
        self.seen_uris.insert(uri.clone());
        self.seen_order.push_back(uri);
        while self.seen_order.len() > 400 {
            if let Some(old) = self.seen_order.pop_front() {
                self.seen_uris.remove(&old);
            }
        }
        self.evict_old();
        self.ready_once = true;
        self.last_error = None;
    }

    fn evict_old(&mut self) {
        while self.segments.len() > 2
            && (self.total_duration > MAX_DVR_SECONDS || self.total_bytes > MAX_SESSION_BYTES)
        {
            if let Some(removed) = self.segments.pop_front() {
                self.total_duration = (self.total_duration - removed.duration).max(0.0);
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                // RFC 8216 §6.2.1: 当带 #EXT-X-DISCONTINUITY 标记的段晋升为 idx==0 时，不再输出段前标记，立即递增 discontinuity_seq
                if let Some(front) = self.segments.front_mut()
                    && front.discontinuity
                {
                    self.discontinuity_seq += 1;
                    front.discontinuity = false;
                }
            }
        }
        // Drop unreferenced init segments if any.
        if self.inits.len() > 4 {
            let referenced: HashSet<u64> = self
                .segments
                .iter()
                .filter_map(|seg| seg.init_id)
                .collect();
            self.inits.retain(|id, _| referenced.contains(id));
            self.init_by_uri.retain(|_, id| referenced.contains(id));
        }
    }

    fn render_playlist(&self) -> Option<String> {
        let first = self.segments.front()?;
        let max_dur = self
            .segments
            .iter()
            .map(|s| s.duration.ceil() as u64)
            .max()
            .unwrap_or(self.target_duration)
            .max(self.target_duration)
            .max(1);
        let has_init = self.segments.iter().any(|s| s.init_id.is_some());
        let mut out = String::with_capacity(self.segments.len() * 64 + 160);
        out.push_str("#EXTM3U\n");
        out.push_str(if has_init {
            "#EXT-X-VERSION:7\n"
        } else {
            "#EXT-X-VERSION:3\n"
        });
        out.push_str(&format!("#EXT-X-TARGETDURATION:{max_dur}\n"));
        out.push_str(&format!("#EXT-X-MEDIA-SEQUENCE:{}\n", first.seq));
        if self.discontinuity_seq > 0 {
            out.push_str(&format!(
                "#EXT-X-DISCONTINUITY-SEQUENCE:{}\n",
                self.discontinuity_seq
            ));
        }
        let mut active_init: Option<u64> = None;
        for (idx, seg) in self.segments.iter().enumerate() {
            if idx > 0 && seg.discontinuity {
                out.push_str("#EXT-X-DISCONTINUITY\n");
            }
            if seg.init_id != active_init {
                active_init = seg.init_id;
                if let Some(init_id) = active_init {
                    out.push_str(&format!(
                        "#EXT-X-MAP:URI=\"init/{}/{init_id}\"\n",
                        self.id
                    ));
                }
            }
            out.push_str(&format!("#EXTINF:{:.3},\n", seg.duration));
            out.push_str(&format!("seg/{}/{}\n", self.id, seg.seq));
        }
        Some(out)
    }
}

struct DvrSession {
    id: String,
    inner: Mutex<SessionInner>,
    ready: Notify,
}

#[derive(Default)]
struct ManagerState {
    by_id: HashMap<String, Arc<DvrSession>>,
    by_key: HashMap<(String, Option<String>), String>,
}

#[derive(Clone, Default)]
pub struct HlsDvrManager {
    state: Arc<Mutex<ManagerState>>,
}

impl HlsDvrManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn playlist(
        &self,
        app: &Loopback,
        upstream: Url,
        referer: Option<Url>,
    ) -> Result<String> {
        let key = (
            upstream.as_str().to_string(),
            referer.as_ref().map(|u| u.as_str().to_string()),
        );
        let (session, spawned) = {
            let mut guard = self.state.lock().unwrap();
            if let Some(id) = guard.by_key.get(&key).cloned()
                && let Some(existing) = guard.by_id.get(&id).cloned()
            {
                let mut inner = existing.inner.lock().unwrap();
                if !inner.stopped {
                    inner.last_access = Instant::now();
                    drop(inner);
                    (existing, false)
                } else {
                    drop(inner);
                    guard.by_id.remove(&id);
                    guard.by_key.remove(&key);
                    self.create_session(&mut guard, key)
                }
            } else {
                self.create_session(&mut guard, key)
            }
        };

        if spawned {
            let app_clone = app.clone();
            let mgr_clone = self.clone();
            let sess_clone = session.clone();
            tokio::spawn(async move {
                poll_loop(app_clone, mgr_clone, sess_clone, upstream, referer).await;
            });
        }

        // Wait up to 8s for initial segments if the session just started.
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            let (playlist, err, stopped) = {
                let mut inner = session.inner.lock().unwrap();
                inner.last_access = Instant::now();
                (
                    inner.render_playlist(),
                    inner.last_error.clone(),
                    inner.stopped,
                )
            };
            if let Some(body) = playlist {
                return Ok(body);
            }
            if stopped {
                bail!("{}", err.unwrap_or_else(|| "HLS DVR session stopped".into()));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                bail!(
                    "{}",
                    err.unwrap_or_else(|| "Timed out waiting for initial HLS segments".into())
                );
            }
            let _ = tokio::time::timeout(remaining.min(Duration::from_millis(500)), session.ready.notified()).await;
        }
    }

    pub fn segment(&self, session_id: &str, seq: u64) -> Option<(String, Bytes)> {
        let session = {
            let guard = self.state.lock().unwrap();
            guard.by_id.get(session_id).cloned()?
        };
        let mut inner = session.inner.lock().unwrap();
        inner.last_access = Instant::now();
        let seg = inner.segments.iter().find(|s| s.seq == seq)?;
        Some((seg.content_type.clone(), seg.bytes.clone()))
    }

    pub fn init_segment(&self, session_id: &str, init_id: u64) -> Option<(String, Bytes)> {
        let session = {
            let guard = self.state.lock().unwrap();
            guard.by_id.get(session_id).cloned()?
        };
        let mut inner = session.inner.lock().unwrap();
        inner.last_access = Instant::now();
        let init = inner.inits.get(&init_id)?;
        Some((init.content_type.clone(), init.bytes.clone()))
    }

    fn create_session(
        &self,
        guard: &mut ManagerState,
        key: (String, Option<String>),
    ) -> (Arc<DvrSession>, bool) {
        if guard.by_id.len() >= MAX_SESSIONS {
            if let Some(oldest_id) = guard
                .by_id
                .iter()
                .min_by_key(|(_, sess)| sess.inner.lock().unwrap().last_access)
                .map(|(id, _)| id.clone())
            {
                if let Some(evicted) = guard.by_id.remove(&oldest_id) {
                    let mut inner = evicted.inner.lock().unwrap();
                    inner.stopped = true;
                    guard.by_key.remove(&inner.key);
                }
            }
        }
        let id = Uuid::new_v4().simple().to_string();
        let session = Arc::new(DvrSession {
            id: id.clone(),
            inner: Mutex::new(SessionInner::new(id.clone(), key.clone())),
            ready: Notify::new(),
        });
        guard.by_id.insert(id.clone(), session.clone());
        guard.by_key.insert(key, id);
        (session, true)
    }

    fn remove_session(&self, session: &DvrSession) {
        let mut guard = self.state.lock().unwrap();
        let key = {
            let mut inner = session.inner.lock().unwrap();
            inner.stopped = true;
            inner.key.clone()
        };
        if guard.by_key.get(&key).map(String::as_str) == Some(session.id.as_str()) {
            guard.by_key.remove(&key);
        }
        guard.by_id.remove(&session.id);
        session.ready.notify_waiters();
    }
}

async fn fetch_bytes(
    app: &Loopback,
    url: Url,
    referer: Option<Url>,
    max_bytes: usize,
) -> Result<(Bytes, String, Url)> {
    let (mut response, final_url, _) =
        media_upstream(app, &Method::GET, url, &HeaderMap::new(), referer).await?;
    response = response.error_for_status()?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if buf.len() + chunk.len() > max_bytes {
            bail!("HLS upstream payload exceeded limit");
        }
        buf.extend_from_slice(&chunk);
    }
    Ok((Bytes::from(buf), content_type, final_url))
}

async fn poll_loop(
    app: Loopback,
    manager: HlsDvrManager,
    session: Arc<DvrSession>,
    mut playlist_url: Url,
    referer: Option<Url>,
) {
    let mut consecutive_errors = 0u32;
    loop {
        let (stopped, idle) = {
            let inner = session.inner.lock().unwrap();
            (inner.stopped, inner.last_access.elapsed() > IDLE_EXPIRE)
        };
        if stopped || idle {
            break;
        }

        match poll_once(&app, &session, &mut playlist_url, referer.clone()).await {
            Ok(sleep_for) => {
                consecutive_errors = 0;
                tokio::time::sleep(sleep_for).await;
            }
            Err(err) => {
                consecutive_errors += 1;
                let has_data = {
                    let mut inner = session.inner.lock().unwrap();
                    inner.last_error = Some(err.to_string());
                    inner.ready_once
                };
                session.ready.notify_waiters();
                if (!has_data && consecutive_errors >= 3) || consecutive_errors >= 12 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(800)).await;
            }
        }
    }
    manager.remove_session(&session);
}

async fn poll_once(
    app: &Loopback,
    session: &Arc<DvrSession>,
    playlist_url: &mut Url,
    referer: Option<Url>,
) -> Result<Duration> {
    let (raw, _, final_url) = tokio::time::timeout(
        Duration::from_secs(12),
        fetch_bytes(app, playlist_url.clone(), referer.clone(), MAX_PLAYLIST_BYTES),
    )
    .await
    .context("HLS playlist fetch timed out")??;
    let text = String::from_utf8_lossy(&raw);
    let parsed = parse_playlist(&text, &final_url)?;
    let (target_duration, segments) = match parsed {
        ParsedPlaylist::Master { variant_uri } => {
            *playlist_url = http_url(&variant_uri)?;
            let (raw2, _, final_url2) = tokio::time::timeout(
                Duration::from_secs(12),
                fetch_bytes(app, playlist_url.clone(), referer.clone(), MAX_PLAYLIST_BYTES),
            )
            .await
            .context("HLS media playlist fetch timed out")??;
            let text2 = String::from_utf8_lossy(&raw2);
            match parse_playlist(&text2, &final_url2)? {
                ParsedPlaylist::Media {
                    target_duration,
                    segments,
                } => (target_duration, segments),
                ParsedPlaylist::Master { .. } => bail!("Nested master HLS playlist"),
            }
        }
        ParsedPlaylist::Media {
            target_duration,
            segments,
        } => (target_duration, segments),
    };

    let (ready_once, pending): (bool, Vec<ParsedSegment>) = {
        let mut inner = session.inner.lock().unwrap();
        inner.target_duration = target_duration.max(1);
        let unseen: Vec<ParsedSegment> = segments
            .into_iter()
            .filter(|seg| !inner.seen_uris.contains(&seg.uri))
            .collect();
        (inner.ready_once, unseen)
    };

    // On first attach, start near the live edge (last 3 segments) so playback begins immediately
    // while still keeping full history going forward.
    let to_fetch: Vec<ParsedSegment> = if !ready_once && pending.len() > 3 {
        let skip = pending.len() - 3;
        {
            let mut inner = session.inner.lock().unwrap();
            for old in &pending[..skip] {
                inner.seen_uris.insert(old.uri.clone());
                inner.seen_order.push_back(old.uri.clone());
            }
        }
        pending.into_iter().skip(skip).collect()
    } else {
        pending
    };

    let mut fetched_any = false;
    let mut last_seg_err: Option<String> = None;
    let total_to_fetch = to_fetch.len();

    for seg in to_fetch {
        if session.inner.lock().unwrap().stopped {
            break;
        }
        let init_id = if let Some(map_uri) = seg.map_uri {
            let existing = session.inner.lock().unwrap().init_by_uri.get(&map_uri).copied();
            if let Some(id) = existing {
                Some(id)
            } else {
                let map_url = http_url(&map_uri)?;
                let (bytes, ct, _) = tokio::time::timeout(
                    Duration::from_secs(12),
                    fetch_bytes(app, map_url, referer.clone(), MAX_SEGMENT_BYTES),
                )
                .await
                .context("HLS init segment fetch timed out")??;
                let mut inner = session.inner.lock().unwrap();
                let id = inner.next_init_id;
                inner.next_init_id += 1;
                inner.init_by_uri.insert(map_uri, id);
                inner.inits.insert(
                    id,
                    CachedInit {
                        content_type: ct,
                        bytes,
                    },
                );
                Some(id)
            }
        } else {
            None
        };

        let seg_url = http_url(&seg.uri)?;
        match tokio::time::timeout(
            Duration::from_secs(10),
            fetch_bytes(app, seg_url, referer.clone(), MAX_SEGMENT_BYTES),
        )
        .await
        {
            Ok(Ok((bytes, ct, _))) => {
                fetched_any = true;
                let content_type = if ct == "application/octet-stream" {
                    if seg.uri.to_ascii_lowercase().contains(".m4s") {
                        "video/iso.segment".into()
                    } else {
                        "video/mp2t".into()
                    }
                } else {
                    ct
                };
                session.inner.lock().unwrap().push_segment(
                    seg.uri,
                    seg.duration,
                    seg.discontinuity,
                    init_id,
                    content_type,
                    bytes,
                );
                session.ready.notify_waiters();
            }
            Ok(Err(err)) => {
                last_seg_err = Some(err.to_string());
                let mut inner = session.inner.lock().unwrap();
                if inner.ready_once {
                    inner.seen_uris.insert(seg.uri.clone());
                    inner.seen_order.push_back(seg.uri);
                    while inner.seen_order.len() > 400 {
                        if let Some(old) = inner.seen_order.pop_front() {
                            inner.seen_uris.remove(&old);
                        }
                    }
                }
            }
            Err(_) => {
                last_seg_err = Some("HLS segment fetch timed out".into());
                let mut inner = session.inner.lock().unwrap();
                if inner.ready_once {
                    inner.seen_uris.insert(seg.uri.clone());
                    inner.seen_order.push_back(seg.uri);
                    while inner.seen_order.len() > 400 {
                        if let Some(old) = inner.seen_order.pop_front() {
                            inner.seen_uris.remove(&old);
                        }
                    }
                }
            }
        }
    }

    if total_to_fetch > 0 && !fetched_any && !session.inner.lock().unwrap().ready_once {
        if let Some(err) = last_seg_err {
            bail!("{err}");
        }
    }

    let poll_ms = ((target_duration as u64).clamp(2, 6) * 500).clamp(800, 2000);
    Ok(Duration::from_millis(poll_ms))
}

fn parse_playlist(text: &str, base: &Url) -> Result<ParsedPlaylist> {
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    if !lines.iter().any(|l| l.starts_with("#EXTM3U")) {
        bail!("Not a valid HLS playlist");
    }

    // Check for master playlist first: pick highest-bandwidth variant.
    let mut best_variant: Option<(u64, String)> = None;
    let mut pending_bw: Option<u64> = None;
    for line in &lines {
        if let Some(rest) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = rest
                .split(',')
                .find_map(|part| {
                    part.trim()
                        .strip_prefix("BANDWIDTH=")
                        .and_then(|v| v.parse::<u64>().ok())
                })
                .unwrap_or(0);
            pending_bw = Some(bw);
        } else if !line.is_empty() && !line.starts_with('#')
            && let Some(bw) = pending_bw.take()
        {
            if let Ok(resolved) = base.join(line) {
                if best_variant.as_ref().is_none_or(|(best, _)| bw > *best) {
                    best_variant = Some((bw, resolved.to_string()));
                }
            }
        }
    }
    if let Some((_, variant_uri)) = best_variant {
        return Ok(ParsedPlaylist::Master { variant_uri });
    }

    let mut target_duration = 4u64;
    let mut segments = Vec::new();
    let mut next_duration: Option<f64> = None;
    let mut next_discontinuity = false;
    let mut current_map: Option<String> = None;

    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-TARGETDURATION:") {
            if let Ok(val) = rest.trim().parse::<u64>() {
                target_duration = val.max(1);
            }
            continue;
        }
        if line == "#EXT-X-DISCONTINUITY" {
            next_discontinuity = true;
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-MAP:") {
            if let Some(uri) = extract_quoted_attr(rest, "URI") {
                if let Ok(resolved) = base.join(uri) {
                    current_map = Some(resolved.to_string());
                }
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let dur_str = rest.split(',').next().unwrap_or("").trim();
            if let Ok(dur) = dur_str.parse::<f64>()
                && dur.is_finite()
                && dur > 0.0
            {
                next_duration = Some(dur);
            }
            continue;
        }
        if line.starts_with('#') {
            // Skip Twitch #EXT-X-PREFETCH and other metadata lines.
            continue;
        }
        if let Some(duration) = next_duration.take() {
            if let Ok(resolved) = base.join(line) {
                segments.push(ParsedSegment {
                    uri: resolved.to_string(),
                    duration,
                    discontinuity: std::mem::take(&mut next_discontinuity),
                    map_uri: current_map.clone(),
                });
            }
        }
    }

    Ok(ParsedPlaylist::Media {
        target_duration,
        segments,
    })
}

fn extract_quoted_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    let prefix = format!("{key}=\"");
    let start = attrs.find(&prefix)? + prefix.len();
    let rest = &attrs[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_media_playlist_with_discontinuity_and_skips_prefetch() {
        let base = Url::parse("https://cdn.example/live/playlist.m3u8").unwrap();
        let body = "\
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:100
#EXTINF:2.000,
seg100.ts
#EXT-X-DISCONTINUITY
#EXTINF:2.000,
seg101.ts
#EXT-X-PREFETCH:https://cdn.example/live/seg102.ts
";
        let parsed = parse_playlist(body, &base).unwrap();
        assert_eq!(
            parsed,
            ParsedPlaylist::Media {
                target_duration: 2,
                segments: vec![
                    ParsedSegment {
                        uri: "https://cdn.example/live/seg100.ts".into(),
                        duration: 2.0,
                        discontinuity: false,
                        map_uri: None,
                    },
                    ParsedSegment {
                        uri: "https://cdn.example/live/seg101.ts".into(),
                        duration: 2.0,
                        discontinuity: true,
                        map_uri: None,
                    },
                ],
            }
        );
    }

    #[test]
    fn picks_highest_bandwidth_variant_from_master_playlist() {
        let base = Url::parse("https://usher.ttvnw.net/api/channel/hls/test.m3u8").unwrap();
        let body = "\
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
https://video-weaver.example/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
https://video-weaver.example/1080p60.m3u8
";
        assert_eq!(
            parse_playlist(body, &base).unwrap(),
            ParsedPlaylist::Master {
                variant_uri: "https://video-weaver.example/1080p60.m3u8".into(),
            }
        );
    }

    #[test]
    fn ring_buffer_evicts_oldest_and_advances_media_sequence() {
        let mut inner = SessionInner::new("abc".into(), ("http://x/a.m3u8".into(), None));
        for i in 0..90 {
            inner.push_segment(
                format!("http://x/seg{i}.ts"),
                2.0,
                i == 5,
                None,
                "video/mp2t".into(),
                Bytes::from_static(b"tsdata"),
            );
        }
        // 90 * 2s = 180s > 150s max => evicted 15 oldest segments (seq 1..=15), including discontinuity at i=5 (seq 6)
        assert!(inner.total_duration <= MAX_DVR_SECONDS + 0.01);
        assert_eq!(inner.segments.front().unwrap().seq, 16);
        assert_eq!(inner.discontinuity_seq, 1);
        let rendered = inner.render_playlist().unwrap();
        assert!(rendered.contains("#EXT-X-MEDIA-SEQUENCE:16\n"));
        assert!(rendered.contains("#EXT-X-DISCONTINUITY-SEQUENCE:1\n"));
        assert!(rendered.contains("seg/abc/16\n"));
        assert!(rendered.contains("seg/abc/90\n"));

        // RFC 8216 §6.2.1: when the evicted segment makes a discontinuity segment the new front,
        // discontinuity_seq must advance immediately and the front segment must drop its flag.
        let mut disc_front = SessionInner::new("def".into(), ("http://x/b.m3u8".into(), None));
        disc_front.push_segment(
            "http://x/s0.ts".into(),
            60.0,
            false,
            None,
            "video/mp2t".into(),
            Bytes::from_static(b"a"),
        );
        disc_front.push_segment(
            "http://x/s1.ts".into(),
            60.0,
            true,
            None,
            "video/mp2t".into(),
            Bytes::from_static(b"b"),
        );
        disc_front.push_segment(
            "http://x/s2.ts".into(),
            60.0,
            false,
            None,
            "video/mp2t".into(),
            Bytes::from_static(b"c"),
        );
        assert_eq!(disc_front.segments.len(), 2);
        assert_eq!(disc_front.discontinuity_seq, 1);
        assert!(!disc_front.segments.front().unwrap().discontinuity);

        // Master playlist parser must tolerate comments/blank lines between STREAM-INF and URI.
        let base = Url::parse("https://cdn.example/master.m3u8").unwrap();
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n# comment\n\nhigh.m3u8\n";
        assert_eq!(
            parse_playlist(master, &base).unwrap(),
            ParsedPlaylist::Master {
                variant_uri: "https://cdn.example/high.m3u8".into(),
            }
        );
    }

    #[tokio::test]
    async fn local_dvr_retains_segments_beyond_upstream_sliding_window() -> Result<()> {
        use axum::{Router, extract::Path as AxumPath, routing::get};
        use std::sync::atomic::{AtomicU64, Ordering};

        let seq_counter = Arc::new(AtomicU64::new(10));
        let seq_for_playlist = seq_counter.clone();
        let upstream_router = Router::new()
            .route(
                "/live.m3u8",
                get(move || {
                    let seq = seq_for_playlist.fetch_add(1, Ordering::SeqCst);
                    async move {
                        let body = format!(
                            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:{seq}\n#EXTINF:2.000,\nseg_{seq}.ts\n#EXTINF:2.000,\nseg_{}.ts\n#EXTINF:2.000,\nseg_{}.ts\n",
                            seq + 1,
                            seq + 2
                        );
                        (
                            [(
                                axum::http::header::CONTENT_TYPE,
                                "application/vnd.apple.mpegurl",
                            )],
                            body,
                        )
                    }
                }),
            )
            .route(
                "/seg/{name}",
                get(|AxumPath(name): AxumPath<String>| async move {
                    format!("TS-PAYLOAD-{name}")
                }),
            )
            .route(
                "/{name}",
                get(|AxumPath(name): AxumPath<String>| async move {
                    format!("TS-PAYLOAD-{name}")
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream_router).await;
        });

        let temp_dist = std::env::temp_dir().join(format!("syncstage-dvr-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&temp_dist).await?;
        let app = crate::relay::start(temp_dist.clone()).await?;

        let upstream_url = format!("http://{addr}/live.m3u8");
        let mut dvr_url = Url::parse(&format!("{}/hls-dvr/index.m3u8", app.media_base()))?;
        dvr_url.query_pairs_mut().append_pair("url", &upstream_url);

        let client = reqwest::Client::new();
        let first = client.get(dvr_url.clone()).send().await?.text().await?;
        assert!(first.contains("#EXTM3U"));
        assert!(first.contains("seg/"));

        // Wait ~2.5s so the background poller fetches newer sliding-window segments.
        tokio::time::sleep(Duration::from_millis(2600)).await;
        let second = client.get(dvr_url.clone()).send().await?;
        assert_eq!(
            second
                .headers()
                .get(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some(app.origin.as_str())
        );
        let playlist = second.text().await?;
        let seg_lines: Vec<&str> = playlist
            .lines()
            .filter(|l| l.starts_with("seg/"))
            .collect();
        // Upstream only ever exposed 3 segments at a time; local DVR must retain >= 4!
        assert!(
            seg_lines.len() >= 4,
            "Expected local DVR to retain >3 segments beyond upstream sliding window, got: {playlist}"
        );

        // Fetch the oldest retained segment directly from RAM.
        let oldest_seg_url = format!("{}/hls-dvr/{}", app.media_base(), seg_lines[0]);
        let seg_resp = client.get(oldest_seg_url).send().await?;
        assert!(seg_resp.status().is_success());
        let seg_body = seg_resp.text().await?;
        assert!(seg_body.starts_with("TS-PAYLOAD-seg_"));

        server.abort();
        let _ = tokio::fs::remove_dir_all(&temp_dist).await;
        Ok(())
    }
}
