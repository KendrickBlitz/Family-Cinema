use super::{config, cookies};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::Mutex;

static LOCK: Mutex<()> = Mutex::const_new(());
pub(super) const PRODUCTION: &str = "https://cinema.superbingbing.cn:12443/lab";
pub(super) const LOCAL: &str = "http://127.0.0.1:3407";

// Only a dedicated debug build can target its compile-time pilot. The renderer
// cannot choose a host or reuse the installed app's saved credentials.
pub(super) fn pilot(origin: &str) -> bool {
    cfg!(debug_assertions)
        && option_env!("SYNCSTAGE_PILOT_URL") == Some(origin)
        && reqwest::Url::parse(origin).is_ok_and(|url| {
            origin == format!("{}/lab", url.origin().ascii_serialization())
                && url.scheme() == "https"
                && url.host_str().is_some_and(|h| h.starts_with("pilot."))
        })
}

fn pilot_key(origin: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(origin.as_bytes()))
}

fn store(origin: &str) -> Result<PathBuf> {
    // The caller can never redirect an installed credential to a custom server.
    if cfg!(debug_assertions) && option_env!("SYNCSTAGE_PILOT_URL").is_some() {
        ensure!(pilot(origin), "试点客户端仅支持指定的独立节点");
        return Ok(PathBuf::from(std::env::var_os("LOCALAPPDATA").context("缺少本机应用目录")?)
            .join("SyncStage3D")
            .join(format!("host-device-pilot-{}.dat", pilot_key(origin))));
    }
    let name = match origin {
        PRODUCTION => "host-device.dat",
        LOCAL => "host-device-test.dat",
        _ => bail!("此节点不支持本机设备授权"),
    };
    Ok(
        PathBuf::from(std::env::var_os("LOCALAPPDATA").context("缺少本机应用目录")?)
            .join("SyncStage3D")
            .join(name),
    )
}

fn save(path: &Path, token: &str) -> Result<()> {
    let cipher = cookies::dpapi(token.as_bytes(), true)?;
    fs::create_dir_all(path.parent().context("缺少授权目录")?)?;
    let temp = path.with_extension(uuid::Uuid::new_v4().to_string());
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(&cipher)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn read(path: &Path) -> Result<Option<String>> {
    let bytes = match fs::read(path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let token = String::from_utf8(cookies::dpapi(&bytes, false)?)?;
    ensure!(
        token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit()),
        "设备凭证损坏"
    );
    Ok(Some(token))
}

fn clear(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

// Keep device credentials out of JavaScript, browser storage and invite links.
pub async fn handle(args: &Value) -> Result<Value> {
    let origin = args["origin"].as_str().unwrap_or("");
    let path = store(origin)?;
    let pending = path.with_extension("pending");
    let _guard = LOCK.lock().await;
    match args["action"].as_str() {
        Some("forget") => {
            clear(&pending)?;
            clear(&path)?;
            return Ok(json!({"ready":false}));
        }
        Some("status") => {
            return Ok(match read(&path) {
                Ok(None) if matches!(read(&pending), Ok(Some(_))) => {
                    json!({"ready":false,"pending":true})
                }
                Ok(token) => json!({"ready":token.is_some()}),
                Err(_) => json!({"ready":false,"error":"本机授权不可用，请重新授权。"}),
            });
        }
        Some("createAccountRoom") => {
            ensure!(
                origin == PRODUCTION || (cfg!(debug_assertions) && origin == LOCAL) || pilot(origin),
                "不支持此账号节点"
            );
            let session = account_file(&path, origin);
            let guard = ACCOUNT_LOCK.lock().await;
            let token = session_read(&session, &guard)?.context("请先登录影院账号")?;
            let res=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10)).build()?
                .post(format!("{origin}/api/rooms")).header("X-SyncStage-Version", env!("CARGO_PKG_VERSION")).bearer_auth(token)
                .json(&json!({"nickname":args["nickname"],"avatar":args["avatar"],"keyCheck":args["keyCheck"]}))
                .send().await.context("无法连接智能开房服务")?;
            let ok = res.status().is_success();
            let reply: Value = res.json().await.context("智能开房服务响应异常")?;
            if !ok {
                return Ok(
                    json!({"reason":"account","error":reply["error"].as_str().unwrap_or("请检查账号开房权限")}),
                );
            }
            ensure!(
                reply["roomCode"].is_string() && reply["token"].is_string(),
                "房间信息不完整"
            );
            return Ok(reply);
        }
        Some("create") => (),
        _ => bail!("未知授权操作"),
    }
    let invite = args["invitation"].as_str().unwrap_or("").trim();
    let confirmed = read(&path).ok().flatten();
    let unconfirmed = confirmed.is_none();
    let token = match confirmed.or_else(|| read(&pending).ok().flatten()) {
        Some(token) => token,
        _ if !invite.is_empty() => {
            // Save before redemption. If the server commits but the network
            // drops the reply, retrying uses the same, already authorized key.
            let token = config::random_hex(32)?;
            save(&pending, &token).context("无法保存本机授权")?;
            token
        }
        _ => return Ok(json!({"reason":"authorization","error":"请先输入一次性设备邀请码。"})),
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    let response = client
        .post(format!("{origin}/api/rooms")).header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"))
        .json(&json!({
            "nickname":args["nickname"], "avatar":args["avatar"], "keyCheck":args["keyCheck"],
            "device":token, "invitation":invite
        }))
        .send()
        .await
        .context("无法连接智能开房服务，请检查网络")?;
    let status = response.status();
    let reply: Value = response.json().await.context("智能开房服务响应异常")?;
    if status.as_u16() == 403 && reply["reason"] == "authorization" {
        clear(&pending)?;
        clear(&path)?;
    }
    if !status.is_success() {
        return Ok(
            json!({"reason":reply["reason"],"error":reply["error"].as_str().unwrap_or("创建房间失败")}),
        );
    }
    ensure!(
        reply["roomCode"].is_string() && reply["token"].is_string(),
        "房间信息不完整"
    );
    if unconfirmed {
        fs::rename(&pending, &path).context("无法确认本机授权，请重试")?;
    }
    Ok(reply)
}

// The account session is separate from room admission and from host authorization.
// Untrusted sign-ins never leave this process. The preview and production origins
// have distinct paths even when opened under the same Windows account.
type Ephemeral = Option<(PathBuf, String)>;
static ACCOUNT_LOCK: Mutex<Ephemeral> = Mutex::const_new(None);
fn session_read(path: &Path, memory: &Ephemeral) -> Result<Option<String>> {
    if let Some((origin, token)) = memory {
        if origin == path {
            return Ok(Some(token.clone()));
        }
    }
    read(path)
}
fn session_clear(path: &Path, memory: &mut Ephemeral) -> Result<()> {
    if memory.as_ref().is_some_and(|(origin, _)| origin == path) {
        *memory = None;
    }
    clear(path)
}
fn session_save(path: &Path, memory: &mut Ephemeral, token: &str, trusted: bool) -> Result<()> {
    if trusted {
        save(path, token)?;
        *memory = None;
    } else {
        session_clear(path, memory)?;
        *memory = Some((path.to_owned(), token.to_owned()));
    }
    Ok(())
}

fn account_file(device: &Path, origin: &str) -> PathBuf {
    if pilot(origin) {
        return device.with_file_name(format!("cinema-account-pilot-{}.dat", pilot_key(origin)));
    }
    device.with_file_name(if origin == LOCAL {
        "cinema-account-test.dat"
    } else {
        "cinema-account.dat"
    })
}

pub async fn account(args: &Value) -> Result<Value> {
    let origin = args["origin"].as_str().unwrap_or("");
    ensure!(
        origin == PRODUCTION || (cfg!(debug_assertions) && origin == LOCAL) || pilot(origin),
        "此节点不支持影院账号"
    );
    let device = store(origin)?;
    if args["action"] == "keyCancel" {
        super::passkey::cancel();
        return Ok(json!({"ok":true}));
    }
    let session = account_file(&device, origin);
    let mut guard = ACCOUNT_LOCK.lock().await;
    account_at(args, origin, &device, &session, &mut guard).await
}

async fn account_at(
    args: &Value,
    origin: &str,
    device: &Path,
    session: &Path,
    memory: &mut Ephemeral,
) -> Result<Value> {
    let op = args["action"].as_str().unwrap_or("");
    match op {
        "forget" => {
            session_clear(session, memory)?;
            return Ok(json!({"ok":true}));
        }
        "policy" | "login" | "me" | "profile" | "logout" | "dismiss" | "password" | "link"
        | "unlink" | "resume" | "sendCode" | "emailLogin" | "recoverEmail" | "changeEmail"
        | "recoveryKey" | "keyLogin" | "keyAdd" | "keyRename" | "keyDelete" => (),
        _ => bail!("未知账号请求"),
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()?;
    let mut request = client.post(format!("{origin}/api/account")).header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"));
    let public = matches!(
        op,
        "keyLogin" | "login" | "policy" | "emailLogin" | "recoverEmail"
    ) || (op == "sendCode"
        && matches!(
            args["purpose"].as_str(),
            Some("emailLogin" | "recoverEmail")
        ));
    if !public {
        let Some(token) = session_read(session, memory)
            .map_err(|_| anyhow::anyhow!("本机登录记录不可用，请清除后重试"))?
        else {
            return Ok(json!({"signedOut":true}));
        };
        request = request.bearer_auth(token);
    }
    let mut body = json!({"action":op});
    if op == "resume" {
        // Older servers understand me and ignore rotate.
        body = json!({"action":"me","rotate":true});
    }
    for key in [
        "purpose",
        "email",
        "code",
        "name",
        "newCode",
        "recovery",
        "trusted",
        "invitation",
        "handle",
        "password",
        "next",
        "nickname",
        "teamId",
        "avatar",
        "revision",
        "label",
        "id",
    ] {
        if let Some(v) = args.get(key) {
            body[key] = v.clone();
        }
    }
    if matches!(op, "keyLogin" | "keyAdd" | "keyRename" | "keyDelete")
        || (args["useKey"] == true
            && matches!(op, "password" | "link" | "changeEmail" | "recoveryKey"))
    {
        if let Some(error) = super::passkey::confirm(&request, origin, &mut body).await? {
            return Ok(error);
        }
    }
    if op == "link" && args["invitation"].as_str().unwrap_or("").trim().is_empty() {
        body["device"] = json!(read(device)?.context("请先在这台电脑上完成开房授权")?);
    }
    let response = request
        .json(&body)
        .send()
        .await
        .context("无法连接影院账号服务")?;
    let status = response.status().as_u16();
    if status == 401 {
        session_clear(session, memory)?;
        return Ok(json!({"signedOut":true}));
    }
    ensure!(status != 404, "此节点尚未启用账号服务，仍可使用游客模式");
    let reply: Value = response.json().await.context("账号服务响应异常")?;
    if status != 200 {
        return Ok(
            json!({"error":reply["error"].as_str().unwrap_or("账号请求失败"), "status":status}),
        );
    }
    if op == "sendCode" {
        return Ok(json!({"ok":true}));
    }
    if op == "policy" {
        return Ok(
            json!({"passkeys":reply["passkeys"],"mailEnabled":reply["mailEnabled"],"registration":reply["registration"], "authorized":matches!(read(device),Ok(Some(_)))}),
        );
    }
    if op == "logout" {
        session_clear(session, memory)?;
        return Ok(json!({"ok":true}));
    }
    ensure!(reply["account"]["id"].is_string(), "未收到账号资料");
    if matches!(
        op,
        "keyLogin"
            | "login"
            | "password"
            | "emailLogin"
            | "recoverEmail"
            | "changeEmail"
            | "recoveryKey"
    ) || (op == "resume" && reply["token"].is_string())
    {
        let token = reply["token"].as_str().context("登录响应异常")?;
        ensure!(
            token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()),
            "登录响应异常"
        );
        session_save(
            session,
            memory,
            token,
            op == "resume" || args["trusted"] == true,
        )
        .context("无法保存登录记录，请检查磁盘空间并重新登录")?;
    }
    // Only newly issued recovery codes are shown once. Neither session nor host tokens cross the bridge.
    Ok(
        json!({"account":reply["account"],"recovery":reply["recovery"],"noticeFailed":reply["noticeFailed"]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_pc_keeps_login_only_in_process() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cinema-account.dat");
        let token = config::random_hex(32).unwrap();
        let mut state = None;
        session_save(&file, &mut state, &token, false).unwrap();
        assert!(!file.exists());
        assert_eq!(session_read(&file, &state).unwrap(), Some(token.clone()));
        assert!(session_read(&file, &None).unwrap().is_none());
        session_save(&file, &mut state, &token, true).unwrap();
        assert!(state.is_none() && file.exists());
        session_save(&file, &mut state, &token, false).unwrap();
        assert!(!file.exists());
        session_clear(&file, &mut state).unwrap();
        assert!(state.is_none());
    }
    #[test]
    fn separate_stores_and_encrypted_roundtrip() {
        assert!(store("https://example.com/lab").is_err());
        assert_ne!(store(PRODUCTION).unwrap(), store(LOCAL).unwrap());
        let path = std::env::temp_dir().join(format!("ss-device-{}", uuid::Uuid::new_v4()));
        let token = config::random_hex(32).unwrap();
        save(&path, &token).unwrap();
        assert!(
            !fs::read(&path)
                .unwrap()
                .windows(64)
                .any(|w| w == token.as_bytes())
        );
        assert_eq!(read(&path).unwrap(), Some(token));
        clear(&path).unwrap();
        assert_eq!(read(&path).unwrap(), None);
    }
}
