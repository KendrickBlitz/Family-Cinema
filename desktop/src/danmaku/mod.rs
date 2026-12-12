mod packets;

use crate::{
    relay::USER_AGENT_VALUE,
    stream_resolver::{self, native},
    sys::cookies::{self, Platform, now_ms},
    webview::bridge::{Event, Queue},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use md5::{Digest, Md5};
use packets::{Notice, Signal};
use reqwest::{Client, Url};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    runtime::Handle,
    time::{Instant, MissedTickBehavior, interval_at, timeout},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, client::IntoClientRequest, protocol::WebSocketConfig},
};
use tokio_util::task::AbortOnDropHandle;

#[derive(Default)]
pub(crate) struct Subscriptions(RefCell<[Option<Running>; 2]>);

struct Running {
    active: Arc<Mutex<bool>>,
    _task: AbortOnDropHandle<()>,
}

fn slot(raw: &Value) -> Result<(usize, &'static str)> {
    match raw.as_str() {
        Some("primary") => Ok((0, "primary")),
        Some("secondary") => Ok((1, "secondary")),
        _ => bail!("Invalid danmaku slot"),
    }
}

impl Subscriptions {
    pub(crate) fn start(
        &self,
        params: &Value,
        queue: Queue,
        client: Client,
        runtime: &Handle,
    ) -> Result<Value> {
        let (index, slot) = slot(&params["slot"])?;
        let platform = Platform::parse(params["platform"].as_str().unwrap_or(""))?;
        let url = params["url"]
            .as_str()
            .and_then(|url| stream_resolver::room_input(url).ok());
        let room = params["roomId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .or_else(|| params["roomId"].as_u64().map(|id| id.to_string()))
            .or_else(|| {
                url.as_ref()
                    .filter(|url| url.host_str().and_then(Platform::detect) == Some(platform))
                    .and_then(stream_resolver::room_segment)
                    .map(str::to_owned)
            });
        let supported = matches!(platform.key(), "bilibili" | "douyu" | "huya");
        let room = if supported {
            let room = room.context("Missing danmaku room ID")?;
            ensure!(
                room.len() <= 100
                    && room
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')),
                "Invalid danmaku room ID"
            );
            ensure!(
                platform.key() == "huya" || room.bytes().all(|byte| byte.is_ascii_digit()),
                "Expected a numeric danmaku room ID"
            );
            room
        } else {
            String::new()
        };
        self.cancel(index);
        let active = Arc::new(Mutex::new(true));
        let sink = Sink {
            queue,
            active: active.clone(),
            slot,
            platform,
        };
        if !supported {
            let message = if platform.key() == "douyin" {
                "Douyin danmaku requires a signed protobuf connection and is not available"
            } else {
                "Native danmaku is not available for this platform"
            };
            sink.status("unsupported", Some(message));
            return Ok(json!({"ok":false,"slot":slot,"status":"unsupported"}));
        }
        sink.status("connecting", None);
        let task = runtime.spawn(async move {
            let result = subscribe(&client, &sink, &room).await;
            if let Err(error) = result {
                sink.status("error", Some(&error.to_string()));
            } else {
                sink.status("disconnected", None);
            }
        });
        self.0.borrow_mut()[index] = Some(Running {
            active,
            _task: AbortOnDropHandle::new(task),
        });
        Ok(json!({"ok":true,"slot":slot,"status":"connecting"}))
    }

    fn cancel(&self, index: usize) {
        if let Some(running) = self.0.borrow_mut()[index].take() {
            *running.active.lock().unwrap() = false;
        }
    }

    pub(crate) fn stop(&self, raw: &Value, queue: &Queue) -> Result<Value> {
        let (index, slot) = slot(raw)?;
        self.cancel(index);
        queue.send(Event::Reply(
            json!({"kind":"liveDanmakuStatus","slot":slot,"status":"stopped"}),
        ));
        Ok(json!({"ok":true,"slot":slot,"status":"stopped"}))
    }
}

struct Sink {
    queue: Queue,
    active: Arc<Mutex<bool>>,
    slot: &'static str,
    platform: Platform,
}

impl Sink {
    fn send(&self, value: Value) {
        let active = self.active.lock().unwrap();
        if *active {
            self.queue.send(Event::Reply(value));
        }
    }
    fn status(&self, status: &str, message: Option<&str>) {
        self.send(json!({"kind":"liveDanmakuStatus","slot":self.slot,"platform":self.platform.key(),"status":status,"message":message}));
    }
    fn notice(&self, item: Notice) -> Value {
        json!({
            "id":uuid::Uuid::new_v4().simple().to_string(),"platform":self.platform.key(),"author":item.author,
            "text":item.text,"color":item.color,"kind":item.kind,"receivedAtMs":now_ms()
        })
    }
}

struct Connection {
    url: &'static str,
    auth: Vec<Vec<u8>>,
    join: Option<Vec<u8>>,
    heartbeat: Message,
    period: Duration,
    decode: fn(&[u8]) -> Result<Vec<Signal>>,
}

fn cookie_value<'a>(cookie: &'a str, key: &str) -> Option<&'a str> {
    cookie
        .split(';')
        .filter_map(|item| item.trim().split_once('='))
        .find(|(name, _)| *name == key)
        .map(|(_, value)| value)
}

fn wbi_mix(keys: &Value) -> Result<String> {
    const ORDER: [usize; 32] = [
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19,
        29, 28, 14, 39, 12, 38, 41, 13,
    ];
    let mut combined = String::new();
    for name in ["img_url", "sub_url"] {
        let url = Url::parse(
            keys[name]
                .as_str()
                .context("Missing Bilibili signing key")?,
        )?;
        let key = url
            .path()
            .rsplit('/')
            .next()
            .and_then(|name| name.split_once('.'))
            .map(|(stem, _)| stem)
            .context("Invalid Bilibili signing key")?;
        ensure!(
            key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_alphanumeric()),
            "Invalid Bilibili signing key"
        );
        combined.push_str(key);
    }
    Ok(ORDER
        .into_iter()
        .map(|index| char::from(combined.as_bytes()[index]))
        .collect())
}

async fn bilibili(client: &Client, room: &str, cookie: &str) -> Result<Connection> {
    let referer = format!("https://live.bilibili.com/{room}");
    let data = stream_resolver::api(
        client,
        format!("https://api.live.bilibili.com/room/v1/Room/room_init?id={room}"),
        &referer,
        cookie,
    )
    .await?;
    let room_id = data["room_id"]
        .as_u64()
        .context("Missing Bilibili canonical room ID")?;
    let uid = cookie_value(cookie, "DedeUserID")
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let mut cookie = cookie.to_owned();
    let buvid = match cookie_value(&cookie, "buvid3") {
        Some(buvid) => buvid.to_owned(),
        None => {
            let data = stream_resolver::api(
                client,
                "https://api.bilibili.com/x/frontend/finger/spi".into(),
                &referer,
                &cookie,
            )
            .await?;
            let buvid = data["b_3"]
                .as_str()
                .context("Bilibili did not issue a visitor ID")?;
            if !cookie.is_empty() {
                cookie.push_str("; ");
            }
            cookie.push_str(&format!("buvid3={buvid}"));
            buvid.to_owned()
        }
    };
    let nav: Value = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header("Referer", &referer)
        .header("Cookie", &cookie)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let key = wbi_mix(&nav["data"]["wbi_img"])?;
    let query = format!("id={room_id}&type=0&wts={}", now_ms() / 1000);
    let signature = format!("{:x}", Md5::digest(format!("{query}{key}").as_bytes()));
    let data = stream_resolver::api(client, format!("https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?{query}&w_rid={signature}"), &referer, &cookie).await?;
    let token = data["token"]
        .as_str()
        .filter(|token| !token.is_empty())
        .context("Bilibili did not issue a danmaku token")?;
    let auth = json!({"uid":uid,"roomid":room_id,"protover":2,"buvid":buvid,"key":token,"platform":"web","type":2});
    Ok(Connection {
        url: "wss://broadcastlv.chat.bilibili.com:443/sub",
        auth: vec![packets::bili_packet(7, 1, auth.to_string().as_bytes())],
        join: None,
        heartbeat: Message::Binary(packets::bili_packet(2, 1, b"[object Object]").into()),
        period: Duration::from_secs(30),
        decode: packets::bili,
    })
}

async fn setup(client: &Client, platform: Platform, room: &str) -> Result<Connection> {
    let cookie = cookies::get(platform)?.unwrap_or_default();
    match platform.key() {
        "bilibili" => bilibili(client, room, &cookie).await,
        "douyu" => Ok(Connection {
            url: "wss://danmuproxy.douyu.com:8506/",
            auth: vec![packets::douyu_packet(&format!(
                "type@=loginreq/roomid@={room}/"
            ))],
            join: Some(packets::douyu_packet(&format!(
                "type@=joingroup/rid@={room}/gid@=-9999/"
            ))),
            heartbeat: Message::Binary(packets::douyu_packet("type@=mrkl/").into()),
            period: Duration::from_secs(45),
            decode: packets::douyu,
        }),
        "huya" => {
            let page =
                native::huya_page(client, &format!("https://www.huya.com/{room}"), &cookie).await?;
            let channel = if let Some(channel) = native::huya_channel(&page) {
                channel
            } else {
                let page =
                    native::huya_page(client, &format!("https://m.huya.com/{room}"), &cookie)
                        .await?;
                native::huya_channel(&page)
                    .context("Huya danmaku channel identifier unavailable")?
            };
            let heartbeat = packets::huya_command(20, &[]);
            Ok(Connection {
                url: "wss://wsapi.huya.com/",
                auth: vec![packets::huya_register(channel), heartbeat.clone()],
                join: None,
                heartbeat: Message::Binary(heartbeat.into()),
                period: Duration::from_secs(30),
                decode: packets::huya,
            })
        }
        _ => bail!("Unsupported danmaku platform"),
    }
}

async fn subscribe(client: &Client, sink: &Sink, room: &str) -> Result<()> {
    let mut connection = timeout(Duration::from_secs(18), setup(client, sink.platform, room))
        .await
        .context("Danmaku room lookup timed out")??;
    let mut request = connection.url.into_client_request()?;
    request
        .headers_mut()
        .insert("Origin", sink.platform.origin().parse()?);
    request
        .headers_mut()
        .insert("User-Agent", USER_AGENT_VALUE.parse()?);
    let config = WebSocketConfig::default()
        .max_message_size(Some(2 * 1024 * 1024))
        .max_frame_size(Some(2 * 1024 * 1024));
    let (mut socket, _) = timeout(
        Duration::from_secs(12),
        connect_async_with_config(request, Some(config), false),
    )
    .await
    .context("Danmaku WebSocket connection timed out")?
    .context("Could not connect to danmaku WebSocket")?;
    for auth in connection.auth {
        timeout(
            Duration::from_secs(10),
            socket.send(Message::Binary(auth.into())),
        )
        .await??;
    }
    let mut ticks = interval_at(Instant::now() + connection.period, connection.period);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut connected = false;
    // Bound the UI queue during bursts. Keep each message's original receipt
    // time for the delayed secondary commentary track.
    let mut batch = Vec::with_capacity(64);
    let mut flush = tokio::time::interval(Duration::from_millis(50));
    flush.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut deadline = Instant::now() + Duration::from_secs(15);
    loop {
        tokio::select! {
            _ = flush.tick(), if !batch.is_empty() => {
                sink.send(json!({"kind":"liveDanmakuBatch","slot":sink.slot,"items":batch}));
                batch.clear();
            }
            _ = tokio::time::sleep_until(deadline) => return Err(anyhow!(if connected { "Danmaku WebSocket stopped responding" } else { "Danmaku room registration timed out" })),
            _ = ticks.tick() => timeout(Duration::from_secs(10), socket.send(connection.heartbeat.clone())).await??,
            message = socket.next() => {
                let Some(message) = message else { return Ok(()); };
                let message = message.context("Danmaku WebSocket connection failed")?;
                if connected { deadline = Instant::now() + connection.period * 3; }
                let events = match message {
                    Message::Close(_) => return Ok(()),
                    Message::Ping(_) => { socket.flush().await?; continue; }
                    Message::Binary(data) => (connection.decode)(&data)?,
                    _ => continue,
                };
                for event in events {
                    if !connected && matches!(event, Signal::Ready | Signal::Notice(_)) {
                        if let Some(join) = connection.join.take() { timeout(Duration::from_secs(10), socket.send(Message::Binary(join.into()))).await??; }
                        connected = true;
                        deadline = Instant::now() + connection.period * 3;
                        sink.status("connected", None);
                    }
                    if let Signal::Notice(item) = event {
                        if batch.len() == 64 { batch.drain(..32); }
                        batch.push(sink.notice(item));
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_bilibili_wbi_key_from_nav_filenames() {
        let key = wbi_mix(&json!({
            "img_url":"https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
            "sub_url":"https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
        }))
        .unwrap();
        assert_eq!(key, "ea1db124af3c7062474693fa704f4ff8");
    }
}
