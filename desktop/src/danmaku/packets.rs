use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use std::io::Read;

pub(super) enum Signal {
    Ready,
    Notice(Notice),
}

pub(super) struct Notice {
    pub author: String,
    pub text: String,
    pub color: String,
    pub kind: &'static str,
}

fn notice(author: &str, text: &str, color: u64, kind: &'static str) -> Signal {
    Signal::Notice(Notice {
        author: author.chars().take(128).collect(),
        text: text.chars().take(2048).collect(),
        color: format!("#{:06x}", color & 0xffffff),
        kind,
    })
}

pub(super) fn bili_packet(op: u32, version: u16, body: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(16 + body.len());
    bytes.extend_from_slice(&((16 + body.len()) as u32).to_be_bytes());
    bytes.extend_from_slice(&16u16.to_be_bytes());
    bytes.extend_from_slice(&version.to_be_bytes());
    bytes.extend_from_slice(&op.to_be_bytes());
    bytes.extend_from_slice(&1u32.to_be_bytes());
    bytes.extend_from_slice(body);
    bytes
}

fn bili_notice(value: &Value) -> Option<Signal> {
    let data = &value["data"];
    let str_value = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    match value["cmd"].as_str()?.split(':').next()? {
        "DANMU_MSG" => {
            let info = &value["info"];
            Some(notice(
                info[2][1].as_str().unwrap_or_default(),
                info[1].as_str()?,
                info[0][3].as_u64().unwrap_or(0xffffff),
                "chat",
            ))
        }
        "SUPER_CHAT_MESSAGE" => Some(notice(
            data["user_info"]["uname"].as_str().unwrap_or_default(),
            data["message"].as_str()?,
            0xffcb65,
            "superchat",
        )),
        "SEND_GIFT" => {
            let name = data["giftName"].as_str()?;
            let count = data["num"].as_u64().unwrap_or(1);
            Some(notice(
                &str_value(&data["uname"]),
                &format!("{name} ×{count}"),
                0xffd69d,
                "gift",
            ))
        }
        _ => None,
    }
}

pub(super) fn bili(raw: &[u8]) -> Result<Vec<Signal>> {
    let mut result = Vec::new();
    bili_packets(raw, 0, &mut (8 * 1024 * 1024), &mut result)?;
    Ok(result)
}

fn bili_packets(
    mut raw: &[u8],
    depth: usize,
    remaining: &mut usize,
    out: &mut Vec<Signal>,
) -> Result<()> {
    ensure!(
        depth < 4,
        "Bilibili packet compression is nested too deeply"
    );
    while !raw.is_empty() {
        ensure!(raw.len() >= 16, "Truncated Bilibili packet");
        let len = u32::from_be_bytes(raw[..4].try_into()?) as usize;
        let header = u16::from_be_bytes(raw[4..6].try_into()?) as usize;
        let version = u16::from_be_bytes(raw[6..8].try_into()?);
        let op = u32::from_be_bytes(raw[8..12].try_into()?);
        ensure!(
            (16..=len).contains(&header) && len <= raw.len(),
            "Invalid Bilibili packet length"
        );
        let body = &raw[header..len];
        match (op, version) {
            (5, 2) => {
                let mut inflated = Vec::new();
                flate2::read::ZlibDecoder::new(body)
                    .take(*remaining as u64 + 1)
                    .read_to_end(&mut inflated)?;
                ensure!(
                    inflated.len() <= *remaining,
                    "Bilibili decompression limit exceeded"
                );
                *remaining -= inflated.len();
                bili_packets(&inflated, depth + 1, remaining, out)?;
            }
            (5, 0 | 1) if out.len() < 256 => {
                if let Ok(value) = serde_json::from_slice(body)
                    && let Some(notice) = bili_notice(&value)
                {
                    out.push(notice);
                }
            }
            (8, 0 | 1) => {
                let response: Value = serde_json::from_slice(body)?;
                ensure!(
                    response["code"] == 0,
                    "Bilibili danmaku authentication failed; check your platform login"
                );
                out.push(Signal::Ready);
            }
            _ => {}
        }
        raw = &raw[len..];
    }
    Ok(())
}

pub(super) fn douyu_packet(stt: &str) -> Vec<u8> {
    let mut data = Vec::with_capacity(stt.len() + 13);
    let length = ((stt.len() + 9) as u32).to_le_bytes();
    data.extend_from_slice(&length);
    data.extend_from_slice(&length);
    data.extend_from_slice(&689u32.to_le_bytes());
    data.extend_from_slice(stt.as_bytes());
    data.push(0);
    data
}

pub(super) fn douyu(mut raw: &[u8]) -> Result<Vec<Signal>> {
    let mut result = Vec::new();
    while !raw.is_empty() {
        ensure!(raw.len() >= 13, "Truncated Douyu packet");
        let length = u32::from_le_bytes(raw[..4].try_into()?) as usize;
        ensure!(
            (9..=raw.len() - 4).contains(&length) && raw[..4] == raw[4..8] && raw[length + 3] == 0,
            "Invalid Douyu packet length"
        );
        let fields = std::str::from_utf8(&raw[12..length + 3])?;
        let get = |key| {
            fields
                .split('/')
                .filter_map(|field| field.split_once("@="))
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value)
        };
        match get("type") {
            Some("loginres") => result.push(Signal::Ready),
            Some("error") => bail!("Douyu danmaku registration rejected"),
            Some("chatmsg") if result.len() < 256 => {
                let author = get("nn")
                    .unwrap_or_default()
                    .replace("@S", "/")
                    .replace("@A", "@");
                let text = get("txt")
                    .unwrap_or_default()
                    .replace("@S", "/")
                    .replace("@A", "@");
                let color = match get("col") {
                    Some("1") => 0xff2e2e,
                    Some("2") => 0x1e87ff,
                    Some("3") => 0x7ac84b,
                    Some("4") => 0xff7f00,
                    Some("5") => 0xf23fff,
                    Some("6") => 0xfce300,
                    _ => 0xffffff,
                };
                if !text.is_empty() {
                    result.push(notice(&author, &text, color, "chat"));
                }
            }
            _ => {}
        }
        raw = &raw[length + 4..];
    }
    Ok(result)
}

pub(super) fn huya_command(command: u8, payload: &[u8]) -> Vec<u8> {
    debug_assert!(payload.len() < 128);
    let mut packet = vec![0, command, 0x1d, 0, 0, payload.len() as u8];
    packet.extend_from_slice(payload);
    packet
}

pub(super) fn huya_register(channel: u64) -> Vec<u8> {
    let mut group = vec![9, 0, 2];
    for name in [format!("live:{channel}"), format!("chat:{channel}")] {
        group.extend_from_slice(&[6, name.len() as u8]);
        group.extend_from_slice(name.as_bytes());
    }
    group.extend_from_slice(&[0x16, 0]);
    huya_command(16, &group)
}

#[derive(Clone, Copy)]
enum Field<'a> {
    Int(u64),
    Text(&'a [u8]),
    Bytes(&'a [u8]),
    Struct(&'a [u8]),
    List(&'a [u8]),
    Other,
}

fn take<'a>(raw: &mut &'a [u8], count: usize) -> Result<&'a [u8]> {
    let (head, tail) = raw
        .split_at_checked(count)
        .context("Truncated Huya Tars field")?;
    *raw = tail;
    Ok(head)
}

fn tars_field<'a>(raw: &mut &'a [u8], depth: usize) -> Result<(u8, Field<'a>)> {
    ensure!(depth < 16, "Huya Tars nesting limit exceeded");
    let head = take(raw, 1)?[0];
    let tag = if head >> 4 == 15 {
        take(raw, 1)?[0]
    } else {
        head >> 4
    };
    let field = match head & 15 {
        kind @ 0..=3 => Field::Int(
            take(raw, 1 << kind)?
                .iter()
                .fold(0, |out, byte| (out << 8) | u64::from(*byte)),
        ),
        4 | 5 => {
            take(raw, if head & 15 == 4 { 4 } else { 8 })?;
            Field::Other
        }
        6 | 7 => {
            let count = if head & 15 == 6 {
                take(raw, 1)?[0] as usize
            } else {
                u32::from_be_bytes(take(raw, 4)?.try_into()?) as usize
            };
            Field::Text(take(raw, count)?)
        }
        kind @ (8 | 9 | 13) => {
            if kind == 13 {
                ensure!(take(raw, 1)?[0] == 0, "Invalid Huya Tars byte list");
            }
            let (_, Field::Int(count)) = tars_field(raw, depth + 1)? else {
                bail!("Invalid Huya Tars length");
            };
            if kind == 13 {
                Field::Bytes(take(raw, count.try_into()?)?)
            } else {
                ensure!(count <= 4096, "Huya Tars collection too large");
                let start = *raw;
                for _ in 0..count * if kind == 8 { 2 } else { 1 } {
                    tars_field(raw, depth + 1)?;
                }
                if kind == 9 {
                    Field::List(&start[..start.len() - raw.len()])
                } else {
                    Field::Other
                }
            }
        }
        10 => {
            let start = *raw;
            loop {
                let before = raw.len();
                if raw.first().is_some_and(|byte| byte & 15 == 11) {
                    tars_field(raw, depth + 1)?;
                    break Field::Struct(&start[..start.len() - before]);
                }
                tars_field(raw, depth + 1)?;
            }
        }
        11 => Field::Other,
        12 => Field::Int(0),
        _ => bail!("Unsupported Huya Tars field"),
    };
    Ok((tag, field))
}

fn tars_find(mut raw: &[u8], wanted: u8) -> Result<Option<Field<'_>>> {
    while !raw.is_empty() {
        let (tag, field) = tars_field(&mut raw, 0)?;
        if tag == wanted {
            return Ok(Some(field));
        }
    }
    Ok(None)
}

pub(super) fn huya(raw: &[u8]) -> Result<Vec<Signal>> {
    fn chat(push: &[u8], uri_tag: u8, message_tag: u8) -> Result<Option<Signal>> {
        if !matches!(tars_find(push, uri_tag)?, Some(Field::Int(1400))) {
            return Ok(None);
        }
        let Some(Field::Bytes(chat)) = tars_find(push, message_tag)? else {
            return Ok(None);
        };
        let Some(Field::Struct(user)) = tars_find(chat, 0)? else {
            return Ok(None);
        };
        let Some(Field::Text(name)) = tars_find(user, 2)? else {
            return Ok(None);
        };
        let Some(Field::Text(text)) = tars_find(chat, 3)? else {
            return Ok(None);
        };
        let color = match tars_find(chat, 6)? {
            Some(Field::Struct(format)) => match tars_find(format, 0)? {
                Some(Field::Int(color)) if (1..=0xffffff).contains(&color) => color,
                _ => 0xffffff,
            },
            _ => 0xffffff,
        };
        Ok(Some(notice(
            &String::from_utf8_lossy(name),
            &String::from_utf8_lossy(text),
            color,
            "chat",
        )))
    }
    let mut notices = Vec::new();
    let _ = (|| -> Result<()> {
        let command = tars_find(raw, 0)?;
        if matches!(command, Some(Field::Int(2 | 17))) {
            notices.push(Signal::Ready);
            return Ok(());
        }
        let Some(Field::Bytes(payload)) = tars_find(raw, 1)? else {
            return Ok(());
        };
        match command {
            Some(Field::Int(7)) => notices.extend(chat(payload, 1, 2)?),
            Some(Field::Int(22)) => {
                if let Some(Field::List(mut items)) = tars_find(payload, 1)? {
                    while !items.is_empty() && notices.len() < 256 {
                        if let (_, Field::Struct(item)) = tars_field(&mut items, 0)? {
                            notices.extend(chat(item, 0, 1).ok().flatten());
                        }
                    }
                }
            }
            _ => {}
        }
        Ok(())
    })();
    Ok(notices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn bili_nested_zlib_chat_and_gifts() {
        let message = bili_packet(
            5,
            0,
            br#"{"cmd":"DANMU_MSG:4","info":[[0,0,0,16711680],"hi",[1,"alice"]]}"#,
        );
        let gift = bili_packet(
            5,
            0,
            br#"{"cmd":"SEND_GIFT","data":{"uname":"alice","giftName":"flower","num":2}}"#,
        );
        let superchat = bili_packet(5, 0, br#"{"cmd":"SUPER_CHAT_MESSAGE","data":{"user_info":{"uname":"alice"},"message":"hello"}}"#);
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder
            .write_all(&[message, gift, superchat].concat())
            .unwrap();
        let mut data = bili_packet(5, 2, &encoder.finish().unwrap());
        data.extend(bili_packet(8, 1, br#"{"code":0}"#));
        let events = bili(&data).unwrap();
        assert!(
            matches!(&events[0], Signal::Notice(item) if item.author == "alice" && item.text == "hi" && item.color == "#ff0000")
        );
        assert!(matches!(&events[1], Signal::Notice(item) if item.kind == "gift"));
        assert!(matches!(&events[2], Signal::Notice(item) if item.kind == "superchat"));
        assert!(matches!(&events[3], Signal::Ready));
        assert!(bili(&data[..10]).is_err());
        assert!(bili(&bili_packet(8, 1, br#"{"code":-1}"#)).is_err());
    }

    #[test]
    fn douyu_stt_escaping_and_packet_boundaries() {
        let mut bytes = douyu_packet("type@=loginres/");
        bytes.extend(douyu_packet(
            "type@=chatmsg/nn@=a@Ab/txt@=hello@Sworld/col@=1/",
        ));
        let events = douyu(&bytes).unwrap();
        assert!(matches!(events[0], Signal::Ready));
        assert!(
            matches!(&events[1], Signal::Notice(item) if item.author == "a@b" && item.text == "hello/world")
        );
        assert!(douyu(&bytes[..bytes.len() - 1]).is_err());
    }

    #[test]
    fn huya_tars_notice_and_truncation() {
        let chat = [0x0a, 0x26, 1, b'a', 0x0b, 0x36, 2, b'h', b'i'];
        let mut push = vec![0x11, 5, 120, 0x2d, 0, 0, chat.len() as u8];
        push.extend(chat);
        let mut frame = vec![0, 7, 0x1d, 0, 0, push.len() as u8];
        frame.extend(push);
        let events = huya(&frame).unwrap();
        assert!(
            matches!(&events[0], Signal::Notice(item) if item.author == "a" && item.text == "hi")
        );
        assert!(huya(&frame[..frame.len() - 1]).unwrap().is_empty());
        assert!(matches!(&huya(&[0, 2]).unwrap()[0], Signal::Ready));
        let mut batch = vec![0x19, 0, 1, 0x0a, 1, 5, 120, 0x1d, 0, 0, chat.len() as u8];
        batch.extend(chat);
        batch.push(0x0b);
        let notices = huya(&huya_command(22, &batch)).unwrap();
        assert!(matches!(&notices[0], Signal::Notice(item) if item.text == "hi"));
        assert!(
            huya_register(42)
                .windows(7)
                .any(|bytes| bytes == b"live:42")
        );
    }
}
