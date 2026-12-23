use axum::body::{Body, Bytes};
use futures_util::{TryStreamExt, stream};
use std::{collections::VecDeque, io, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    sync::{OwnedSemaphorePermit, mpsc},
    time::{Instant, timeout},
};
use tokio_util::{io::StreamReader, task::AbortOnDropHandle};

const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_WINDOW_MS: u64 = 95_000;
const MAX_PAYLOAD: usize = 8 * 1024 * 1024;
const IDLE: Duration = Duration::from_secs(20);

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn u24(bytes: &[u8]) -> u32 {
    u32::from_be_bytes([0, bytes[0], bytes[1], bytes[2]])
}

async fn read_header(reader: &mut (impl AsyncRead + Unpin)) -> io::Result<(Vec<u8>, bool)> {
    let mut header = vec![0; 9];
    reader.read_exact(&mut header).await?;
    let offset = u32::from_be_bytes(header[5..9].try_into().unwrap()) as usize;
    if &header[..4] != b"FLV\x01" || !(9..=64 * 1024).contains(&offset) {
        return Err(invalid("Invalid FLV header"));
    }
    header.resize(offset + 4, 0);
    reader.read_exact(&mut header[9..]).await?;
    if header[offset..] != [0; 4] {
        return Err(invalid("Invalid PreviousTagSize0"));
    }
    let video = header[4] & 1 != 0;
    Ok((header, video))
}

#[derive(Clone, Debug)]
struct Tag {
    bytes: Vec<u8>,
    time: u64,
}

impl Tag {
    fn timestamp(&self) -> u32 {
        (u32::from(self.bytes[7]) << 24) | u24(&self.bytes[4..7])
    }
    fn payload(&self) -> &[u8] {
        &self.bytes[11..self.bytes.len() - 4]
    }
    fn config(&self) -> Option<usize> {
        match (self.bytes[0], self.payload()) {
            (18, payload)
                if payload.starts_with(b"\x02\x00\x0aonMetaData")
                    || payload.starts_with(b"\x02\x00\x0d@setDataFrame\x02\x00\x0aonMetaData") =>
            {
                Some(0)
            }
            (9, [flags, 0, ..]) if matches!(flags & 15, 7 | 12) => Some(1),
            // Enhanced-RTMP/FLV (IsExHeader = 0x80): low 4 bits == 0 indicates PacketTypeSequenceStart (bytes 1..5 are FourCC)
            (9, [flags, ..]) if flags & 0x80 != 0 && (flags & 15) == 0 => Some(1),
            (8, [flags, 0, ..]) if flags >> 4 == 10 => Some(2),
            _ => None,
        }
    }
    fn boundary(&self, video: bool) -> bool {
        if !video {
            return self.bytes[0] == 8 && self.config().is_none();
        }
        self.bytes[0] == 9
            && self.payload().first().is_some_and(|flags| {
                if flags & 0x80 != 0 {
                    flags & 0x70 == 0x10 && matches!(flags & 15, 1 | 3)
                } else {
                    flags >> 4 == 1
                        && (!matches!(flags & 15, 7 | 12) || self.payload().get(1) == Some(&1))
                }
            })
    }
    fn output(mut self, timestamp: u64) -> Bytes {
        let raw = (timestamp as u32).to_be_bytes();
        self.bytes[4..7].copy_from_slice(&raw[1..]);
        self.bytes[7] = raw[0];
        self.bytes.into()
    }
    fn cost(&self) -> usize {
        self.bytes.capacity() + size_of::<Self>() * 2
    }
}

async fn read_tag(reader: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Tag>> {
    let mut header = [0; 11];
    if reader.read(&mut header[..1]).await? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut header[1..]).await?;
    let size = u24(&header[1..4]) as usize;
    if size > MAX_PAYLOAD || header[8..] != [0; 3] || !matches!(header[0], 8 | 9 | 18) {
        return Err(invalid("Invalid or unsupported FLV tag"));
    }
    let mut bytes = vec![0; 15 + size];
    bytes[..11].copy_from_slice(&header);
    reader.read_exact(&mut bytes[11..]).await?;
    if u32::from_be_bytes(bytes[11 + size..].try_into().unwrap()) as usize != size + 11 {
        return Err(invalid("Invalid FLV PreviousTagSize"));
    }
    Ok(Some(Tag { bytes, time: 0 }))
}

struct Ring {
    tags: VecDeque<Tag>,
    config: [Option<Tag>; 3],
    bytes: usize,
    max_bytes: usize,
    max_window: u64,
    last_raw: Option<u32>,
    latest: u64,
    video: bool,
    started: bool,
}

impl Ring {
    fn new(video: bool) -> Self {
        Self {
            tags: VecDeque::new(),
            config: Default::default(),
            bytes: 0,
            max_bytes: MAX_BYTES,
            max_window: MAX_WINDOW_MS,
            last_raw: None,
            latest: 0,
            video,
            started: false,
        }
    }

    fn pop(&mut self, remember: bool) -> Option<Tag> {
        let tag = self.tags.pop_front()?;
        self.bytes -= tag.cost();
        if remember && let Some(index) = tag.config() {
            self.config[index] = Some(tag);
            return None;
        }
        Some(tag)
    }

    fn push(&mut self, mut tag: Tag) -> bool {
        let raw = tag.timestamp();
        // CDNs may re-inject timestamp=0 metadata or sequence headers mid-stream; avoid jumping the timeline.
        let is_midstream_zero_config =
            raw == 0 && self.latest > 0 && (tag.bytes[0] == 18 || tag.config().is_some());
        if !is_midstream_zero_config {
            if let Some(previous) = self.last_raw {
                let step = raw.wrapping_sub(previous) as i32;
                if step >= 0 {
                    self.latest += step as u64;
                }
                if step >= 0 || step < -1000 {
                    self.last_raw = Some(raw);
                }
            } else {
                self.last_raw = Some(raw);
            }
        }
        tag.time = self.latest;
        self.bytes += tag.cost();
        self.tags.push_back(tag);
        let mut evicted = false;
        loop {
            let cached: usize = self.config.iter().flatten().map(Tag::cost).sum();
            let Some(front) = self.tags.front() else {
                break;
            };
            if self.bytes + cached <= self.max_bytes && self.latest - front.time <= self.max_window
            {
                break;
            }
            evicted = true;
            self.pop(true);
            while self
                .tags
                .front()
                .is_some_and(|tag| !tag.boundary(self.video))
            {
                self.pop(true);
            }
        }
        if !self.started {
            while self
                .tags
                .front()
                .is_some_and(|tag| !tag.boundary(self.video))
            {
                self.pop(true);
            }
        }
        evicted
    }

    fn anchor(&mut self, delay: u64) -> Option<u64> {
        let first = self.tags.front()?.time;
        if self.latest - first < delay {
            return None;
        }
        let target = self.latest - delay;
        let (index, timestamp) = self
            .tags
            .iter()
            .enumerate()
            .filter(|(_, tag)| tag.boundary(self.video))
            .min_by_key(|(_, tag)| tag.time.abs_diff(target))
            .map(|(index, tag)| (index, tag.time))?;
        for _ in 0..index {
            self.pop(true);
        }
        self.started = true;
        Some(timestamp)
    }
}

struct Playback {
    rx: mpsc::Receiver<io::Result<Tag>>,
    _reader: AbortOnDropHandle<()>,
    _permit: OwnedSemaphorePermit,
    ring: Ring,
    delay: u64,
    startup: Instant,
    clock: Option<(Instant, u64)>,
    prelude: VecDeque<Bytes>,
    ended: bool,
    upstream_error: Option<io::Error>,
}

impl Playback {
    async fn next(&mut self) -> io::Result<Option<Bytes>> {
        loop {
            if let Some(bytes) = self.prelude.pop_front() {
                return Ok(Some(bytes));
            }
            if let Some((start, base)) = self.clock {
                let elapsed = start.elapsed().as_millis() as u64;
                if let Some(tag) = self.ring.tags.front() {
                    let offset = tag.time.saturating_sub(base);
                    if offset <= elapsed {
                        return Ok(self.ring.pop(false).map(|tag| tag.output(offset)));
                    }
                    let ahead = self.ring.latest.saturating_sub(base + elapsed);
                    if self.ended
                        || ahead >= self.delay + 3000
                        || self.ring.bytes >= MAX_BYTES - MAX_PAYLOAD - 1024
                    {
                        tokio::time::sleep_until(start + Duration::from_millis(offset)).await;
                        continue;
                    }
                    tokio::select! {
                        biased;
                        _ = tokio::time::sleep_until(start + Duration::from_millis(offset)) => continue,
                        tag = self.rx.recv() => self.receive(tag)?,
                    }
                } else if self.ended {
                    return self.upstream_error.take().map_or(Ok(None), Err);
                } else {
                    let tag = self.rx.recv().await;
                    self.receive(tag)?;
                }
            } else if let Some(base) = self.ring.anchor(self.delay) {
                self.clock = Some((Instant::now(), base));
                self.prelude.extend(
                    self.ring
                        .config
                        .iter_mut()
                        .filter_map(Option::take)
                        .map(|tag| tag.output(0)),
                );
            } else if self.ended {
                return Err(self.upstream_error.take().unwrap_or_else(|| {
                    invalid("FLV ended before the requested delay was buffered")
                }));
            } else {
                let tag = tokio::time::timeout_at(self.startup, self.rx.recv())
                    .await
                    .map_err(|_| {
                        io::Error::new(
                            io::ErrorKind::TimedOut,
                            "Could not buffer the requested FLV delay",
                        )
                    })?;
                self.receive(tag)?;
            }
        }
    }

    fn receive(&mut self, tag: Option<io::Result<Tag>>) -> io::Result<()> {
        match tag {
            Some(Ok(tag)) => {
                if self.ring.push(tag) && self.clock.is_some() {
                    return Err(invalid("FLV timeshift buffer fell behind"));
                }
            }
            Some(Err(error)) => {
                self.ended = true;
                self.upstream_error = Some(error);
            }
            None => self.ended = true,
        }
        Ok(())
    }
}

pub async fn body(
    upstream: reqwest::Response,
    delay: u64,
    permit: OwnedSemaphorePermit,
) -> io::Result<Body> {
    let mut source = StreamReader::new(upstream.bytes_stream().map_err(io::Error::other));
    let (header, video) = timeout(IDLE, read_header(&mut source)).await??;
    let (sender, rx) = mpsc::channel(1);
    let reader = AbortOnDropHandle::new(tokio::spawn(async move {
        loop {
            let Ok(slot) = sender.reserve().await else {
                break;
            };
            match timeout(IDLE, read_tag(&mut source)).await {
                Ok(Ok(Some(tag))) => slot.send(Ok(tag)),
                Ok(Ok(None)) => break,
                Ok(Err(error)) => {
                    slot.send(Err(error));
                    break;
                }
                Err(error) => {
                    slot.send(Err(error.into()));
                    break;
                }
            }
        }
    }));
    let playback = Playback {
        rx,
        _reader: reader,
        _permit: permit,
        ring: Ring::new(video),
        delay: delay * 1000,
        startup: Instant::now() + Duration::from_secs(120),
        clock: None,
        prelude: VecDeque::from([Bytes::from(header)]),
        ended: false,
        upstream_error: None,
    };
    Ok(Body::from_stream(stream::unfold(
        Some(playback),
        |playback| async {
            let mut playback = playback?;
            match playback.next().await {
                Ok(Some(bytes)) => Some((Ok(bytes), Some(playback))),
                Ok(None) => None,
                Err(error) => Some((Err(error), None)),
            }
        },
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(kind: u8, timestamp: u32, payload: &[u8]) -> Tag {
        let mut bytes = vec![kind, 0, 0, payload.len() as u8, 0, 0, 0, 0, 0, 0, 0];
        bytes.extend_from_slice(payload);
        bytes.extend_from_slice(&((11 + payload.len()) as u32).to_be_bytes());
        Tag {
            bytes: Tag { bytes, time: 0 }.output(timestamp.into()).to_vec(),
            time: 0,
        }
    }

    #[tokio::test]
    async fn parses_flv_and_rejects_bad_or_truncated_tags() {
        let header = b"FLV\x01\x05\0\0\0\x09\0\0\0\0";
        assert_eq!(
            read_header(&mut header.as_slice()).await.unwrap(),
            (header.to_vec(), true)
        );
        assert!(read_header(&mut &header[..10]).await.is_err());
        let tag = tag(9, 0xab123456, &[0x17, 1, 0, 0, 2]);
        let mut reader = tag.bytes.as_slice();
        let parsed = read_tag(&mut reader).await.unwrap().unwrap();
        assert_eq!(parsed.timestamp(), 0xab123456);
        assert_eq!(parsed.payload(), tag.payload());
        assert!(read_tag(&mut reader).await.unwrap().is_none());
        assert!(read_tag(&mut &tag.bytes[..15]).await.is_err());
        let mut bad = tag.bytes;
        *bad.last_mut().unwrap() = 0;
        assert!(read_tag(&mut bad.as_slice()).await.is_err());
    }

    #[test]
    fn aligns_with_keyframes_and_caches_historical_headers() {
        let mut ring = Ring::new(true);
        ring.push(tag(18, 0, b"\x02\x00\x0aonMetaData"));
        ring.push(tag(9, 0, &[0x17, 0, 1]));
        ring.push(tag(8, 0, &[0xaf, 0, 1]));
        ring.push(tag(9, 100, &[0x17, 1, 2]));
        ring.push(tag(9, 490, &[0x27, 1, 2]));
        ring.push(tag(9, 500, &[0x17, 1, 3]));
        ring.push(tag(9, 900, &[0x1c, 0, 4]));
        ring.push(tag(9, 1000, &[0x1c, 1, 4]));
        assert_eq!(ring.anchor(951), None);
        assert_eq!(ring.anchor(499), Some(500));
        assert_eq!(ring.config[0].as_ref().unwrap().bytes[0], 18);
        assert_eq!(ring.config[1].as_ref().unwrap().payload(), &[0x17, 0, 1]);
        assert_eq!(ring.config[2].as_ref().unwrap().payload(), &[0xaf, 0, 1]);
        assert_eq!(ring.tags.front().unwrap().timestamp(), 500);
        let next = ring.pop(false).unwrap().output(0x01010203);
        assert_eq!(&next[4..8], &[1, 2, 3, 1]);
        assert_eq!(&next[11..14], &[0x17, 1, 3]);
    }

    #[test]
    fn limits_time_and_memory_without_retaining_partial_gops() {
        for by_bytes in [false, true] {
            let mut ring = Ring::new(true);
            if by_bytes {
                ring.max_bytes = tag(9, 0, &[0x17, 1]).cost() * 3;
            } else {
                ring.max_window = 12;
            }
            for (time, flags) in [(0, 0x17), (5, 0x27), (10, 0x27), (15, 0x17), (20, 0x27)] {
                ring.push(tag(9, time, &[flags, 1]));
            }
            assert_eq!(ring.tags.front().unwrap().time, 15);
            assert!(ring.bytes <= ring.max_bytes);
            assert_eq!(ring.tags.len(), 2);
        }
        let mut ring = Ring::new(false);
        ring.push(tag(8, u32::MAX - 1, &[0xaf, 1]));
        ring.push(tag(8, 3, &[0xaf, 1]));
        assert_eq!(ring.latest, 5);
        assert_eq!(ring.anchor(0), Some(5));
    }

    #[test]
    fn preserves_enhanced_rtmp_headers_and_ignores_midstream_zero_metadata_timestamps() {
        let mut ring = Ring::new(true);
        ring.push(tag(18, 0, b"\x02\x00\x0aonMetaData"));
        // Enhanced-RTMP HEVC sequence start (IsExHeader=1, FrameType=1 keyframe, PacketType=0)
        ring.push(tag(9, 0, &[0x90, b'h', b'v', b'c', b'1', 0x01]));
        ring.push(tag(9, 1000, &[0x91, b'h', b'v', b'c', b'1', 0x02]));
        // Mid-stream script metadata tag arriving with timestamp=0 must not jump latest or reset wrap tracking.
        ring.push(tag(18, 0, b"\x02\x00\x0aonMetaData"));
        // Enhanced-RTMP inter-frame (IsExHeader=1, FrameType=2 inter, PacketType=1 coded frames)
        ring.push(tag(9, 2000, &[0xa1, b'h', b'v', b'c', b'1', 0x03]));
        assert_eq!(ring.latest, 2000);
        assert_eq!(ring.anchor(0), Some(1000));
        assert_eq!(
            ring.config[1].as_ref().unwrap().payload(),
            &[0x90, b'h', b'v', b'c', b'1', 0x01]
        );
    }
}
