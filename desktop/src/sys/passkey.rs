use anyhow::{Context, Result, bail, ensure};
use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    response::Html,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{oneshot, watch},
};

struct CancelState {
    attempt: u64,
    cancelled_gen: u64,
    active: Option<(u64, watch::Sender<bool>)>,
}

impl CancelState {
    const fn new() -> Self {
        Self {
            attempt: 0,
            cancelled_gen: 0,
            active: None,
        }
    }
    fn begin(&mut self) -> u64 {
        self.cancel();
        self.attempt += 1;
        self.attempt
    }
    fn cancel(&mut self) {
        self.cancelled_gen = self.attempt;
        if let Some((_, tx)) = self.active.as_ref() {
            let _ = tx.send(true);
        }
    }
    fn is_cancelled(&self, id: u64) -> bool {
        self.cancelled_gen >= id
    }
    fn install(&mut self, id: u64, tx: watch::Sender<bool>) -> bool {
        if self.is_cancelled(id) {
            return false;
        }
        self.active = Some((id, tx));
        true
    }
    fn clear(&mut self, id: u64) {
        if self.active.as_ref().is_some_and(|(active, _)| *active == id) {
            self.active = None;
        }
    }
}

static CANCEL: Mutex<CancelState> = Mutex::new(CancelState::new());

struct CancelGuard(u64);
impl Drop for CancelGuard {
    fn drop(&mut self) {
        CANCEL.lock().unwrap().clear(self.0);
    }
}

pub fn cancel() {
    CANCEL.lock().unwrap().cancel();
}

fn valid(v: &str) -> bool {
    v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())
}

fn browser(origin: &str, id: &str, port: u16, state: &str) -> Result<String> {
    ensure!(valid(id) && valid(state) && port > 1023, "通行密钥请求无效");
    let site = match origin {
        super::device_access::PRODUCTION => origin,
        _ if super::device_access::pilot(origin) => origin,
        #[cfg(debug_assertions)]
        super::device_access::LOCAL => "http://localhost:3407",
        _ => bail!("未授权的验证地址"),
    };
    Ok(format!("{site}/passkey#{id}.{port}.{state}"))
}

const COMPLETE: &str = r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><title>SyncStage · 通行密钥</title>
<style>body{font:16px system-ui;display:grid;place-content:center;height:90vh;background:#15181e;color:#e9eef6;text-align:center}small{letter-spacing:.2em;color:#aec3cd}</style>
<small>SYNCSTAGE</small><p>正在返回影院…</p>
<script>
const [state,ticket]=location.hash.slice(1).split('.');
history.replaceState(null,'',location.pathname);
fetch('/handoff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({state,ticket})})
.then(r=>{if(!r.ok)throw Error(); document.querySelector('p').textContent='请返回影院查看结果。可以关闭此页面。'})
.catch(()=>document.querySelector('p').textContent='请回到影院确认状态，或重新发起验证。')
</script></html>"#;

async fn wait_for(
    origin: &str,
    id: &str,
    attempt: u64,
    open: impl FnOnce(&str) -> Result<()> + Send,
) -> Result<String> {
    if CANCEL.lock().unwrap().is_cancelled(attempt) {
        bail!("已取消通行密钥验证");
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let host = format!("127.0.0.1:{port}");
    let state = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let url = browser(origin, id, port, &state)?;
    let (tx, rx) = oneshot::channel::<String>();
    let slot = Arc::new(Mutex::new(Some(tx)));
    let page = || async {
        let policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";
        (
            [
                ("cache-control", "no-store"),
                ("content-security-policy", policy),
            ],
            Html(COMPLETE),
        )
    };
    let source = format!("http://{host}");
    let handoff = move |headers: HeaderMap, Json(v): Json<Value>| {
        let slot = slot.clone();
        let ok = headers.get("host").is_some_and(|v| v == host.as_str())
            && headers.get("origin").is_some_and(|v| v == source.as_str())
            && v["state"] == state;
        async move {
            let ticket = v["ticket"].as_str().unwrap_or("");
            if !ok || (!valid(ticket) && ticket != "cancel") {
                return StatusCode::FORBIDDEN;
            }
            if let Some(tx) = slot.lock().unwrap().take() {
                let _ = tx.send(ticket.to_owned());
                return StatusCode::OK;
            }
            StatusCode::GONE
        }
    };
    let app = Router::new()
        .route("/complete", get(page))
        .route("/handoff", post(handoff))
        .layer(axum::extract::DefaultBodyLimit::max(512));
    let (tx, mut stop) = watch::channel(false);
    if !CANCEL.lock().unwrap().install(attempt, tx) {
        bail!("已取消通行密钥验证");
    }
    let _cancel_guard = CancelGuard(attempt);
    open(&url).map_err(|_| anyhow::anyhow!("无法打开默认浏览器，请检查浏览器设置"))?;
    let (end, done) = oneshot::channel::<()>();
    let serve = axum::serve(listener, app).with_graceful_shutdown(async {
        let _ = done.await;
    });
    let mut serve = std::pin::pin!(std::future::IntoFuture::into_future(serve));
    let result = tokio::select! {
        _=stop.changed()=>bail!("已取消通行密钥验证"),
        _=tokio::time::sleep(Duration::from_secs(145))=>bail!("验证超时，请重新发起"),
        _=&mut serve=>bail!("本机验证通道已关闭"),
        r=rx=>r.context("验证未完成")?,
    };
    let _ = end.send(());
    let _ = tokio::time::timeout(Duration::from_millis(350), serve).await;
    ensure!(result != "cancel", "已取消通行密钥验证");
    Ok(result)
}

// The verifier stays inside Rust. The browser receives only a public challenge handle.
pub async fn confirm(
    req: &reqwest::RequestBuilder,
    origin: &str,
    body: &mut Value,
) -> Result<Option<Value>> {
    let attempt = CANCEL.lock().unwrap().begin();
    let response = req
        .try_clone()
        .context("无法开始验证")?
        .json(&json!({
            "action":"keyBegin","purpose":body["action"],"code":body["code"],"id":body["id"]
        }))
        .send()
        .await
        .context("无法连接验证服务")?;
    let status = response.status().as_u16();
    let data: Value = response.json().await.context("未收到验证信息")?;
    if status != 200 {
        return Ok(Some(
            json!({"error":data["error"].as_str().unwrap_or("请重新登录后再试"),"status":status}),
        ));
    }
    if CANCEL.lock().unwrap().is_cancelled(attempt) {
        bail!("已取消通行密钥验证");
    }
    let id = data["id"].as_str().context("通行密钥请求无效")?;
    let secret = data["verifier"]
        .as_str()
        .filter(|v| valid(v))
        .context("请求无效")?;
    #[cfg(not(test))]
    let ticket = wait_for(origin, id, attempt, super::dialogs::open_url).await?;
    #[cfg(test)]
    let ticket = wait_for(origin, id, attempt, |url| {
        ensure!(
            origin == super::device_access::LOCAL,
            "isolated origin required"
        );
        println!("TEST_BROWSER {url}");
        Ok(())
    })
    .await?;
    ensure!(!CANCEL.lock().unwrap().is_cancelled(attempt), "已取消通行密钥验证");
    body["ticket"] = json!(ticket);
    body["verifier"] = json!(secret);
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    // Invoked by server/tests/passkeyBrowser.mjs with an isolated profile and virtual authenticator.
    #[tokio::test]
    #[ignore]
    async fn edge_roundtrip() {
        use super::super::device_access::{LOCAL, account};
        let uid = std::env::var("SS_VIRTUAL_UID").expect("run passkeyBrowser.mjs");
        let res = account(&json!({"action":"keyLogin","origin":LOCAL}))
            .await
            .unwrap();
        assert!(res["account"]["id"] == uid);
        for name in ["token", "verifier", "ticket"] {
            assert!(res.get(name).is_none());
        }
        let me = account(&json!({"action":"me","origin":LOCAL}))
            .await
            .unwrap();
        assert!(me["account"]["id"] == uid);
        account(&json!({"action":"logout","origin":LOCAL}))
            .await
            .unwrap();
        let cancel = account(&json!({"action":"keyLogin","origin":LOCAL}))
            .await
            .unwrap_err();
        assert!(cancel.to_string().contains("已取消"));
        assert!(
            account(&json!({"action":"resume","origin":LOCAL}))
                .await
                .unwrap()["signedOut"]
                == true
        );
    }

    #[tokio::test]
    async fn browser_return_is_local_bound_and_single_use() {
        let handle = "e".repeat(64);
        assert!(browser("https://example.org", &handle, 3407, &handle).is_err());
        let attempt = CANCEL.lock().unwrap().begin();
        let result = wait_for(super::super::device_access::LOCAL, &handle, attempt, |url| {
            let url = reqwest::Url::parse(url)?;
            let info = url.fragment().unwrap().split('.').collect::<Vec<_>>();
            let origin = format!("http://127.0.0.1:{}", info[1]);
            let state = info[2].to_string();
            tokio::spawn(async move {
                let client = reqwest::Client::builder().no_proxy().build().unwrap();
                let uri = format!("{origin}/handoff");
                for (source, key, expected) in [
                    ("null", &state, 403),
                    (&origin, &String::new(), 403),
                    (&origin, &state, 200),
                ] {
                    let res = client
                        .post(&uri)
                        .header("origin", source)
                        .json(&json!({"ticket":"c".repeat(64),"state":key}))
                        .send()
                        .await
                        .unwrap();
                    assert_eq!(res.status(), expected);
                }
            });
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(result, "c".repeat(64));
    }

    #[test]
    fn cancel_generation_blocks_open_and_clears_active_slot() {
        let mut state = CancelState::new();
        let gen1 = state.begin();
        state.cancel();
        let (tx1, _rx1) = watch::channel(false);
        assert!(state.is_cancelled(gen1));
        assert!(!state.install(gen1, tx1));
        assert!(state.active.is_none());

        let gen2 = state.begin();
        assert!(!state.is_cancelled(gen2));
        let (tx2, rx2) = watch::channel(false);
        assert!(state.install(gen2, tx2));
        state.clear(gen1);
        assert!(state.active.is_some());
        state.cancel();
        assert!(*rx2.borrow());
        state.clear(gen2);
        assert!(state.active.is_none());
    }
}
