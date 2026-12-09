use super::{EncodedFrame, FrameCryptor};
use anyhow::{Context, Result, ensure};
use std::time::Instant;
use str0m::{Rtc, format::Codec, media::Mid, rtp::RtpWrite};

// Small enough for the negotiated header extensions and SRTP on an IPv6 path.
const MAX_PAYLOAD: usize = 1150;

pub struct HevcSender {
    sequence: u64,
    clock_offset: u32,
}
impl Default for HevcSender {
    fn default() -> Self {
        let random = uuid::Uuid::new_v4().as_u128();
        Self {
            sequence: u64::from(random as u16),
            clock_offset: (random >> 16) as u32,
        }
    }
}
impl HevcSender {
    pub fn send(
        &mut self,
        rtc: &mut Rtc,
        mid: Mid,
        now: Instant,
        frame: EncodedFrame,
        key: Option<&mut FrameCryptor>,
    ) -> Result<()> {
        let negotiated = rtc.media(mid).context("Missing video media")?.remote_pts();
        let pt = rtc
            .codec_config()
            .find(|p| p.spec().codec == Codec::H265 && negotiated.contains(&p.pt()))
            .context("Publisher has no negotiated HEVC payload type")?
            .pt();
        let time = u64::try_from(frame.time_100ns).context("Negative HEVC timestamp")?;
        let timestamp = self.clock_offset.wrapping_add((time * 9 / 1000) as u32);
        let bits = match key {
            Some(key) => key.encrypt(&frame.annex_b)?,
            None => frame.annex_b,
        };
        let packets = packetize(&bits)?;
        let last = packets.len() - 1;
        let mut api = rtc.direct_api();
        let stream = api
            .stream_tx_by_mid(mid, None)
            .context("Missing outbound RTP stream")?;
        for (index, packet) in packets.into_iter().enumerate() {
            stream.write_rtp(
                RtpWrite::new(pt, self.sequence.into(), timestamp, now, packet)
                    .marker(index == last)
                    .nackable(true),
            );
            self.sequence += 1;
        }
        Ok(())
    }
}

// RFC 7798 single-NAL packets and FUs. Preserve parameter sets and their order
// byte-for-byte, including when they form part of the SDK cryptor's clear AAD.
fn packetize(frame: &[u8]) -> Result<Vec<Vec<u8>>> {
    let mut starts = Vec::new();
    let mut offset = 0;
    while let Some(pos) = frame[offset..].windows(3).position(|b| b == [0, 0, 1]) {
        let pos = offset + pos;
        let prefix = pos - usize::from(pos > offset && frame[pos - 1] == 0);
        starts.push((prefix, pos + 3));
        offset = pos + 3;
    }
    ensure!(
        starts
            .first()
            .is_some_and(|&(prefix, _)| frame[..prefix].iter().all(|&b| b == 0)),
        "Expected Annex B access unit"
    );
    let mut packets = Vec::new();
    for (i, &(_, start)) in starts.iter().enumerate() {
        let end = starts.get(i + 1).map_or(frame.len(), |&(prefix, _)| prefix);
        let nal = &frame[start..end];
        ensure!(
            nal.len() >= 2 && nal[0] & 0x80 == 0 && nal[1] & 7 != 0,
            "Invalid HEVC NAL header"
        );
        let kind = (nal[0] >> 1) & 63;
        ensure!(kind < 48, "Unexpected non-elementary HEVC NAL");
        if nal.len() <= MAX_PAYLOAD {
            packets.push(nal.to_vec());
        } else {
            let mut fragments = nal[2..].chunks(MAX_PAYLOAD - 3).peekable();
            let mut first = true;
            while let Some(body) = fragments.next() {
                let flags = (u8::from(first) << 7) | (u8::from(fragments.peek().is_none()) << 6);
                let mut packet = Vec::with_capacity(body.len() + 3);
                packet.extend_from_slice(&[(nal[0] & 0x81) | (49 << 1), nal[1], flags | kind]);
                packet.extend_from_slice(body);
                packets.push(packet);
                first = false;
            }
        }
    }
    Ok(packets)
}

#[test]
fn parameter_sets_precede_fu_start_and_end() {
    let mut frame = vec![0, 0, 0, 1, 0x40, 1, 42, 0, 0, 1, 0x26, 1];
    frame.resize(2400, 7);
    let packets = packetize(&frame).unwrap();
    assert_eq!(packets[0], [0x40, 1, 42]);
    assert_eq!(&packets[1][..3], &[98, 1, 0x80 | 19]);
    assert_eq!(&packets.last().unwrap()[..3], &[98, 1, 0x40 | 19]);
    assert!(packets.iter().all(|p| p.len() <= MAX_PAYLOAD));
}
