use super::turn_tcp::SIGNAL_DOMAIN;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        Message,
        protocol::{Role, WebSocketConfig},
    },
};

pub(super) async fn forward<D, U>(downstream: D, upstream: U, turn_url: &str)
where
    D: AsyncRead + AsyncWrite + Unpin,
    U: AsyncRead + AsyncWrite + Unpin,
{
    let limits = WebSocketConfig::default()
        .max_frame_size(Some(4 * 1024 * 1024))
        .max_message_size(Some(4 * 1024 * 1024));
    let (downstream, upstream) = tokio::join!(
        WebSocketStream::from_raw_socket(downstream, Role::Server, Some(limits)),
        WebSocketStream::from_raw_socket(upstream, Role::Client, Some(limits)),
    );
    let (mut to_client, mut from_client) = downstream.split();
    let (mut to_livekit, mut from_livekit) = upstream.split();
    let requests = async {
        while let Some(Ok(message)) = from_client.next().await {
            let close = message.is_close();
            if (message.is_text() || message.is_binary() || close)
                && to_livekit.send(message).await.is_err()
            {
                break;
            }
            if close {
                break;
            }
        }
    };
    let responses = async {
        while let Some(Ok(message)) = from_livekit.next().await {
            let edited = match &message {
                Message::Binary(data) => {
                    edit_proto(data, turn_url).map(|data| Message::Binary(data.into()))
                }
                Message::Text(data) => {
                    edit_json(data.as_str(), turn_url).map(|data| Message::Text(data.into()))
                }
                Message::Close(_) => {
                    let _ = to_client.send(message).await;
                    break;
                }
                _ => continue,
            };
            if to_client.send(edited.unwrap_or(message)).await.is_err() {
                break;
            }
        }
    };
    tokio::select! { _ = requests => {}, _ = responses => {} }
}

fn embedded_url(url: &str) -> bool {
    url.strip_prefix("turns:")
        .and_then(|authority| authority.split_once(':'))
        .is_some_and(|(host, _)| host == SIGNAL_DOMAIN)
}

fn edit_json(data: &str, turn_url: &str) -> Option<String> {
    let mut signal: Value = serde_json::from_str(data).ok()?;
    let key = if signal.get("join").is_some() {
        "join"
    } else {
        "reconnect"
    };
    let ice = signal.get_mut(key)?.get_mut("iceServers")?.as_array_mut()?;
    let mut changed = false;
    for server in ice {
        if let Some(urls) = server.get_mut("urls").and_then(Value::as_array_mut) {
            for url in urls {
                if url.as_str().is_some_and(embedded_url) {
                    *url = Value::String(turn_url.into());
                    changed = true;
                }
            }
        }
    }
    changed.then(|| signal.to_string())
}

fn edit_proto(input: &[u8], turn_url: &str) -> Option<Vec<u8>> {
    // LiveKit SignalResponse: join=1, reconnect=19. Their ice_servers
    // fields are 5 and 1 respectively. ICEServer.urls is field 1.
    // Preserve the credentials and other fields, including future additions.
    edit_length_field(input, |response, data| {
        let ice_field = match response {
            1 => 5,
            19 => 1,
            _ => return None,
        };
        edit_length_field(data, |field, server| {
            if field != ice_field {
                return None;
            }
            edit_length_field(server, |field, url| {
                (field == 1 && embedded_url(std::str::from_utf8(url).ok()?))
                    .then(|| turn_url.as_bytes().to_vec())
            })
        })
    })
}

fn edit_length_field(
    input: &[u8],
    edit: impl Fn(u64, &[u8]) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    let mut rest = input;
    let mut out: Option<Vec<u8>> = None;
    let mut copied = 0usize;
    while !rest.is_empty() {
        let key = take_varint(&mut rest)?;
        let field = key >> 3;
        match key & 7 {
            0 => {
                take_varint(&mut rest)?;
            }
            1 => rest = rest.get(8..)?,
            5 => rest = rest.get(4..)?,
            2 => {
                let start = input.len() - rest.len();
                let len = usize::try_from(take_varint(&mut rest)?).ok()?;
                let (payload, suffix) = rest.split_at_checked(len)?;
                if let Some(changed) = edit(field, payload) {
                    let result = out.get_or_insert_with(Vec::new);
                    result.extend_from_slice(&input[copied..start]);
                    put_varint(changed.len() as u64, result);
                    result.extend_from_slice(&changed);
                    copied = input.len() - suffix.len();
                }
                rest = suffix;
            }
            _ => return None,
        }
    }
    if let Some(mut result) = out {
        result.extend_from_slice(&input[copied..]);
        Some(result)
    } else {
        None
    }
}

fn take_varint(input: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..=63).step_by(7) {
        let (&byte, next) = input.split_first()?;
        if shift == 63 && byte > 1 {
            return None;
        }
        *input = next;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(value);
        }
    }
    None
}

fn put_varint(mut value: u64, out: &mut Vec<u8>) {
    while value >= 0x80 {
        out.push((value as u8 & 0x7f) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

#[cfg(test)]
mod tests {
    use super::*;
    const MARKER: &str = "turns:syncstage.invalid:443?transport=tcp";
    const URL: &str = "turn:room.example:3001?transport=tcp";

    fn field(number: u64, bytes: &[u8], into: &mut Vec<u8>) {
        put_varint(number << 3 | 2, into);
        put_varint(bytes.len() as u64, into);
        into.extend_from_slice(bytes);
    }

    #[test]
    fn proxies_only_embedded_turn_on_join_and_resume() {
        for (response, ice_field) in [(1, 5), (19, 1)] {
            let build = |url: &str| {
                let mut ice = vec![];
                field(1, b"turn:room.example:3478?transport=udp", &mut ice);
                field(1, url.as_bytes(), &mut ice);
                field(2, b"participant-specific", &mut ice);
                field(3, b"credential", &mut ice);
                let mut body = vec![];
                field(ice_field, &ice, &mut body);
                field(128, b"new field", &mut body);
                let mut envelope = vec![];
                field(response, &body, &mut envelope);
                envelope
            };
            assert_eq!(edit_proto(&build(MARKER), URL), Some(build(URL)));
            assert!(edit_proto(&build("turns:other.example:443?transport=tcp"), URL).is_none());
        }
        let text =
            serde_json::json!({"join":{"iceServers":[{"urls":[MARKER],"credential":"keep"}]}});
        let result: Value =
            serde_json::from_str(&edit_json(&text.to_string(), URL).unwrap()).unwrap();
        assert_eq!(result["join"]["iceServers"][0]["urls"][0], URL);
        assert_eq!(result["join"]["iceServers"][0]["credential"], "keep");
        assert!(edit_proto(&[0x0a, 0xff], URL).is_none());
    }

    #[test]
    fn rewrites_all_matching_embedded_turn_urls() {
        let text = serde_json::json!({
            "join": {
                "iceServers": [
                    {"urls": [MARKER, "turn:other.example:3478?transport=udp", MARKER], "credential": "c1"},
                    {"urls": [MARKER], "credential": "c2"}
                ]
            }
        });
        let result: Value =
            serde_json::from_str(&edit_json(&text.to_string(), URL).unwrap()).unwrap();
        assert_eq!(result["join"]["iceServers"][0]["urls"][0], URL);
        assert_eq!(
            result["join"]["iceServers"][0]["urls"][1],
            "turn:other.example:3478?transport=udp"
        );
        assert_eq!(result["join"]["iceServers"][0]["urls"][2], URL);
        assert_eq!(result["join"]["iceServers"][1]["urls"][0], URL);

        let build = |url: &str| {
            let mut ice1 = vec![];
            field(1, url.as_bytes(), &mut ice1);
            field(1, b"turn:other.example:3478?transport=udp", &mut ice1);
            field(1, url.as_bytes(), &mut ice1);
            let mut ice2 = vec![];
            field(1, url.as_bytes(), &mut ice2);
            field(3, b"cred2", &mut ice2);
            let mut body = vec![];
            field(5, &ice1, &mut body);
            field(5, &ice2, &mut body);
            let mut envelope = vec![];
            field(1, &body, &mut envelope);
            envelope
        };
        assert_eq!(edit_proto(&build(MARKER), URL), Some(build(URL)));
    }
}
