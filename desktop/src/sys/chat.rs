#[cfg(test)]
mod tests;
mod vault;
use super::device_access::chat_login;
use anyhow::{Context, Result, ensure};
use futures_util::{SinkExt, StreamExt, stream::SplitSink};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    net::TcpStream,
    sync::{Mutex, Notify, mpsc},
    time::timeout,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, client_async_tls,
    tungstenite::{Message, client::IntoClientRequest},
};
use vault::Vault;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
static WAKE: Notify = Notify::const_new();
static STATE: Mutex<Option<Client>> = Mutex::const_new(None);
#[derive(Default)]
struct LiveInbox {
    drained: Option<Instant>,
    pushed: Arc<AtomicBool>,
}
impl LiveInbox {
    fn begin(&mut self) -> bool {
        let pushed = self.pushed.swap(false, Ordering::Relaxed);
        // A reconnect, failed sync, unfinished page or long sleep must
        // establish a clean baseline before accepting new wake-ups.
        self.drained
            .take()
            .is_some_and(|at| at.elapsed() < Duration::from_secs(30))
            && pushed
    }
}

struct Link {
    inbox: LiveInbox,
    send: SplitSink<Socket, Message>,
    replies: mpsc::Receiver<Value>,
    reader: tokio::task::JoinHandle<()>,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.reader.abort()
    }
}
impl Link {
    async fn open(origin: &str, token: &str, viewer: &str, sid: &str) -> Result<Self> {
        let address = origin.replacen("http", "ws", 1) + "/api/chat";
        let mut req = address.into_client_request()?;
        req.headers_mut()
            .insert("authorization", format!("Bearer {token}").parse()?);
        req.headers_mut()
            .insert("x-syncstage-version", env!("CARGO_PKG_VERSION").parse()?);
        // No redirects with the account bearer header.
        let uri = req.uri();
        let host = uri.host().context("missing host")?;
        let port = uri
            .port_u16()
            .unwrap_or(if uri.scheme_str() == Some("wss") {
                443
            } else {
                80
            });
        let tcp = TcpStream::connect((host, port)).await?;
        tcp.set_nodelay(true)?;
        let (mut ws, _) = client_async_tls(req, tcp).await?;
        let hello: Value = serde_json::from_str(ws.next().await.context("closed")??.to_text()?)?;
        ensure!(
            hello["viewer"] == viewer && hello["sid"] == sid,
            "account changed"
        );
        let (send, mut read) = ws.split();
        let (tx, replies) = mpsc::channel(2);
        let inbox = LiveInbox::default();
        let pushed = inbox.pushed.clone();
        let reader = tokio::spawn(async move {
            while let Some(Ok(msg)) = read.next().await {
                match msg {
                    Message::Text(t) if t == "!" => {
                        pushed.store(true, Ordering::Relaxed);
                        WAKE.notify_one();
                    }
                    Message::Text(t) if t.len() < 512 * 1024 => {
                        let Ok(v) = serde_json::from_str(&t) else {
                            break;
                        };
                        if tx.try_send(v).is_err() {
                            break;
                        }
                    }
                    Message::Ping(_) | Message::Pong(_) => {}
                    _ => break,
                }
            }
            WAKE.notify_one()
        });
        Ok(Self {
            inbox,
            send,
            replies,
            reader,
        })
    }
    async fn exchange(&mut self, data: Value) -> Result<Value> {
        self.send
            .send(Message::Text(data.to_string().into()))
            .await?;
        self.replies.recv().await.context("disconnected")
    }
}
struct Client {
    tag: String,
    sid: String,
    db: Vault,
    link: Option<Link>,
    enabled: bool,
    other: Value,
    cursor: i64,
    candidates: Vec<(String, String)>,
    showing: Option<(String, String, Instant)>,
}
impl Client {
    async fn request(&mut self, mut req: Value) -> Result<Value> {
        req["viewer"] = json!(self.db.viewer);
        req["curve"] = json!(self.db.curve);
        let link = self.link.as_mut().context("offline")?;
        let r = timeout(Duration::from_secs(6), link.exchange(req)).await??;
        if r["status"] == 401 {
            self.enabled = false;
        }
        Ok(r)
    }
    async fn sync(&mut self, join: bool) -> Result<Value> {
        let live = self.link.as_mut().is_some_and(|link| link.inbox.begin()) && self.cursor == 0;
        let mut warning = Value::Null;
        for refill in [false, true] {
            let registration = self.db.register(&self.sid, join, refill)?;
            let r = self.request(registration).await?;
            if r["other"] == true {
                self.other = json!({"code":r["code"]});
                self.enabled = false;
                return Ok(Value::Null);
            }
            if !r["error"].is_null() {
                return Ok(r["error"].clone());
            }
            self.db.published()?;
            self.other = Value::Null;
            self.enabled = true;
            if r["remaining"].as_i64().unwrap_or_default() >= 20 {
                break;
            }
        }
        let mut after = self.cursor;
        for page in 0..4 {
            let r = self.request(json!({"op":"sync","after":after})).await?;
            if !r["error"].is_null() {
                return Ok(r["error"].clone());
            }
            if page == 0 {
                self.db.directory(&r)?;
                if !self.db.own_verified()? {
                    return Ok(Value::Null);
                }
            }
            let mut ids = Vec::new();
            for m in r["messages"].as_array().context("missing inbox")? {
                match self.db.receive(m) {
                    Ok(incoming) => {
                        ids.push(m["seq"].clone());
                        if live && incoming {
                            if let (Some(peer), Some(mid)) =
                                (m["handle"].as_str(), m["mid"].as_str())
                            {
                                self.candidates.push((peer.to_owned(), mid.to_owned()));
                            }
                        }
                    }
                    Err(_) => {
                        warning = json!("有消息尚未解密，请检查对方的设备身份。");
                    }
                }
            }
            if !ids.is_empty() {
                let ack = self.request(json!({"op":"ack","ids":ids})).await?;
                if ack["ok"] != true {
                    return Ok(ack["error"].clone());
                }
            }
            after = r["next"].as_i64().unwrap_or(0);
            self.cursor = after;
            if after == 0 {
                break;
            }
            if page == 3 && warning.is_null() {
                WAKE.notify_one()
            }
        }
        let pending = self.db.pending()?;
        'send: for (seq, handle) in &pending {
            let mut claims = json!({});
            let packet = loop {
                let Ok(packet) = self.db.prepare(*seq, handle, &claims) else {
                    self.db.status(*seq, "failed")?;
                    warning = json!("设备或好友关系已变化，请核对后重新发送。");
                    continue 'send;
                };
                if packet["op"] != "claim" {
                    break packet;
                }
                let target = packet["target"]
                    .as_str()
                    .context("missing target")?
                    .to_owned();
                let key = self.request(packet).await?;
                if !key["error"].is_null() {
                    if key["status"] == 403 {
                        self.db.status(*seq, "failed")?
                    }
                    warning = key["error"].clone();
                    continue 'send;
                }
                claims[target] = key;
            };
            let result = self.request(packet).await?;
            if result["ok"] == true {
                self.db.status(*seq, "sent")?;
            } else {
                warning = result["error"].clone();
                if result["status"] == 403 || result["status"] == 400 || result["status"] == 409 {
                    self.db.status(*seq, "failed")?
                } else {
                    break;
                }
            }
        }
        if pending.len() == 24 && warning.is_null() {
            WAKE.notify_one()
        }
        if warning.is_null() && self.cursor == 0 {
            if let Some(link) = self.link.as_mut() {
                link.inbox.drained = Some(Instant::now());
            }
        } else {
            self.candidates.clear();
        }
        Ok(warning)
    }
}
fn database(path: &Path, viewer: &str) -> Result<Vault> {
    let name = format!(
        "{}-{:x}.sqlite",
        path.file_stem().unwrap_or_default().to_string_lossy(),
        Sha256::digest(viewer.as_bytes())
    );
    std::fs::create_dir_all(path.parent().context("missing folder")?)?;
    Vault::open(&path.with_file_name(name), viewer)
}

// The frontend only chooses UI actions. Server commands, credentials, key
// material and pending packets never come from the renderer.
async fn command(args: &Value) -> Result<Value> {
    let op = args["op"].as_str().unwrap_or("");
    if op == "wait" {
        let _ = timeout(Duration::from_secs(20), WAKE.notified()).await;
        return Ok(Value::Null);
    }
    let viewer = args["viewer"].as_str().context("missing viewer")?;
    let sid = args["sid"].as_str().context("missing session")?;
    let origin = args["origin"].as_str().context("missing origin")?;
    let mut state = STATE.lock().await;
    if op == "close" {
        if state.as_ref().is_some_and(|c| c.sid == sid) {
            *state = None;
        }
        WAKE.notify_waiters();
        return Ok(Value::Null);
    }
    let (path, token) = chat_login(origin).await?;
    let tag = format!(
        "{:x}",
        Sha256::digest(format!("{origin}/{token}/{viewer}/{sid}"))
    );
    if state.as_ref().is_none_or(|c| c.tag != tag) {
        *state = None;
        let link = timeout(
            Duration::from_secs(7),
            Link::open(origin, &token, viewer, sid),
        )
        .await??;
        *state = Some(Client {
            tag,
            sid: sid.to_owned(),
            db: database(&path, viewer)?,
            link: Some(link),
            enabled: false,
            cursor: 0,
            candidates: Vec::new(),
            showing: None,
            other: Value::Null,
        });
    }
    let c = state.as_mut().context("no device")?;
    c.candidates.clear();
    let handle = args["handle"].as_str().unwrap_or("");
    let mut error = Value::Null;
    match op {
        "sync" | "join" | "approve" | "reject" | "revoke" | "preferences" => {
            if c.link.is_none() {
                c.link = timeout(
                    Duration::from_secs(7),
                    Link::open(origin, &token, viewer, sid),
                )
                .await
                .ok()
                .and_then(Result::ok);
            }
            let action = match op {
                "approve" | "reject" if c.enabled => {
                    Some(json!({"op":op,"ref":args["ref"],"code":args["code"]}))
                }
                "revoke" if c.enabled => Some(json!({"op":op,"target":args["target"]})),
                "preferences" if c.enabled => Some(
                    json!({"op":op,"accept":args["accept"],"offline":args["offline"],
                    "receipt":args["receipt"],"revision":args["revision"]}),
                ),
                "sync" | "join" => None,
                _ => anyhow::bail!("chat unavailable"),
            };
            let mut status = Value::Null;
            if let Some(req) = action {
                match c.request(req).await {
                    Ok(r) => status = r["error"].clone(),
                    Err(_) => {
                        c.link = None;
                        status = json!("操作未确认，请重连并核对设备或隐私设置。")
                    }
                }
            }
            match timeout(Duration::from_secs(12), c.sync(op == "join")).await {
                Ok(Ok(warning)) => error = if !status.is_null() { status } else { warning },
                _ => {
                    c.link = None;
                    error = json!("私聊连接中断，待发消息会在重连后重试。")
                }
            }
        }
        "mute" if c.enabled => {
            c.db.mute(handle, args["muted"].as_bool().context("mute")?)?
        }
        "local" if c.enabled => c.db.local(&args["local"])?,
        "recall" if c.enabled => {
            c.db.recall(handle, args["mid"].as_str().context("missing message")?)?;
            WAKE.notify_one()
        }
        "send" if c.enabled => {
            c.db.enqueue(
                handle,
                args["text"].as_str().context("missing text")?,
                &args["reply"],
            )?;
            WAKE.notify_one()
        }
        "verifyDevices" if c.enabled => {
            c.db.confirm_devices(args["identity"].as_str().context("missing device code")?)?;
            WAKE.notify_one()
        }
        "trust" if c.enabled => {
            c.db.trust(
                handle,
                args["identity"].as_str().context("missing identity")?,
            )?;
            WAKE.notify_one()
        }
        "read" if c.enabled => {
            c.db.read(handle)?;
            WAKE.notify_one();
        }
        "clear" if c.enabled => {
            c.db.db
                .execute("DELETE FROM lines WHERE peer=?", [handle])?;
        }
        "view" => {}
        _ => anyhow::bail!("chat unavailable"),
    }
    let mut result = if c.enabled {
        c.db.view(handle, args["offset"].as_i64().unwrap_or(0))?
    } else {
        json!({"cards":[],"lines":[],"other":c.other})
    };
    if c.enabled && error.is_null() && args["cinemaNotice"] == true {
        let permitted =
            |peer: &str, mid: &str| c.db.may_notify(peer, mid, handle, &result).unwrap_or(false);
        let fresh = op == "sync"
            && c.candidates.iter().rev().any(|(peer, mid)| {
                if !permitted(peer, mid) {
                    return false;
                }
                c.showing = Some((peer.clone(), mid.clone(), Instant::now()));
                true
            });
        let active = c.showing.as_ref().is_some_and(|(peer, mid, at)| {
            at.elapsed() < Duration::from_secs(6) && permitted(peer, mid)
        });
        if active {
            result["cinemaNotice"] = json!(if fresh { "new" } else { "active" });
        } else {
            c.showing = None;
        }
    } else {
        c.showing = None;
    }
    c.candidates.clear();
    result["error"] = error;
    result["enabled"] = json!(c.enabled);
    if chat_login(origin).await?.1 != token {
        *state = None;
        anyhow::bail!("login changed")
    }
    Ok(result)
}
pub async fn handle(args: &Value) -> Result<Value> {
    command(args)
        .await
        .map_err(|_| anyhow::anyhow!("私聊暂不可用，请检查连接和设备身份。"))
}
