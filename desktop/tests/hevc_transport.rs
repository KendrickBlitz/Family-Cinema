use anyhow::{Context, Result, ensure};
use std::{
    io::Write,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use str0m::{
    Candidate, Event, Input, Output, Rtc,
    media::{Direction, MediaKind},
    net::Receive,
};
use syncstage_desktop::hevc::{EncodedFrame, FrameCryptor, HevcSender};

fn peer(now: Instant, addr: &str) -> Result<Rtc> {
    let mut rtc = Rtc::builder().clear_codecs().enable_h265(true).build(now);
    rtc.add_local_candidate(Candidate::host(addr.parse()?, "udp")?)
        .context("Invalid test candidate")?;
    Ok(rtc)
}

fn deliver(from: &mut Rtc, to: &mut Rtc, now: Instant, received: &mut Vec<Vec<u8>>) -> Result<()> {
    from.handle_input(Input::Timeout(now))?;
    loop {
        match from.poll_output()? {
            Output::Timeout(_) => return Ok(()),
            Output::Transmit(tx) => {
                let rx = Receive {
                    proto: tx.proto,
                    source: tx.source,
                    destination: tx.destination,
                    contents: (&tx.contents[..]).try_into()?,
                };
                to.handle_input(Input::Receive(now, rx))?;
            }
            Output::Event(Event::MediaData(m)) => received.push(m.data.to_vec()),
            Output::Event(_) => (),
        }
    }
}

#[test]
fn single_nal_and_fragmented_encrypted_nal_survive_rtp() -> Result<()> {
    let start = Instant::now();
    let mut tx = peer(start, "127.0.0.1:40001")?;
    let mut rx = peer(start, "127.0.0.1:40002")?;
    let mut change = tx.sdp_api();
    let mid = change.add_media(MediaKind::Video, Direction::SendOnly, None, None, None);
    let (offer, pending) = change.apply().context("Missing SDP offer")?;
    let answer = rx.sdp_api().accept_offer(offer)?;
    tx.sdp_api().accept_answer(pending, answer)?;

    let small = vec![0, 0, 0, 1, 2, 1, 0xaa, 0xbb];
    let mut large = small.clone();
    large.resize(8192, 0xac);
    let mut key = FrameCryptor::new("test phrase")?;
    let mut sender = HevcSender::default();
    let mut sent = false;
    let mut received = Vec::new();
    for ms in 0..10_000 {
        let now = start + Duration::from_millis(ms);
        deliver(&mut tx, &mut rx, now, &mut received)?;
        deliver(&mut rx, &mut tx, now, &mut received)?;
        if tx.is_connected() && rx.is_connected() && !sent {
            sender.send(
                &mut tx,
                mid,
                now,
                EncodedFrame {
                    keyframe: true,
                    annex_b: small.clone(),
                    time_100ns: 0,
                },
                None,
            )?;
            sender.send(
                &mut tx,
                mid,
                now,
                EncodedFrame {
                    keyframe: true,
                    annex_b: large.clone(),
                    time_100ns: 166_667,
                },
                Some(&mut key),
            )?;
            sent = true;
        }
        if received.len() == 2 {
            break;
        }
    }
    ensure!(
        received.len() == 2,
        "Expected two HEVC frames, got {}",
        received.len()
    );
    assert_eq!(received[0], small);
    assert_ne!(received[1], large);
    // Verify the actual packaged browser worker can authenticate the reassembled
    // encrypted NAL. A sender/receiver round trip with our own crypto could mask
    // incompatible key derivation, NAL escaping, AAD, or trailer layout.
    let mut worker = Command::new("node")
        .args(["tests/hevc-e2ee-interop.cjs", "--decrypt-native"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let hex: String = received[1]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    worker
        .stdin
        .take()
        .context("Worker stdin")?
        .write_all(hex.as_bytes())?;
    let decoded = worker.wait_with_output()?;
    ensure!(decoded.status.success(), "SDK worker failed");
    assert_eq!(decoded.stdout, large);
    Ok(())
}
