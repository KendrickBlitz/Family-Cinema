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
        return Ok(
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("缺少本机应用目录")?)
                .join("SyncStage3D")
                .join(format!("host-device-pilot-{}.dat", pilot_key(origin))),
        );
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
                origin == PRODUCTION
                    || (cfg!(debug_assertions) && origin == LOCAL)
                    || pilot(origin),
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
        .post(format!("{origin}/api/rooms"))
        .header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"))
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
pub(super) async fn chat_login(origin: &str) -> Result<(PathBuf, String)> {
    ensure!(
        origin == PRODUCTION || (cfg!(debug_assertions) && origin == LOCAL) || pilot(origin),
        "不支持此私聊节点"
    );
    let session = account_file(&store(origin)?, origin);
    let token = session_read(&session, &*ACCOUNT_LOCK.lock().await)?.context("请先登录影院账号")?;
    Ok((session, token))
}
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
    clear(path)?;
    clear(&path.with_extension("rotation"))?;
    clear(&path.with_extension("appearance"))
}
fn offline_profile(session: &Path, token: &str) -> Option<Value> {
    let data = fs::read(session.with_extension("appearance")).ok()?;
    let item: Value = serde_json::from_slice(&cookies::dpapi(&data, false).ok()?).ok()?;
    if item["bound"] != pilot_key(token) {
        return None;
    }
    Some(item["profile"].clone())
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

fn friend_body(args: &Value) -> Result<Value> {
    let op = args["op"].as_str().unwrap_or("");
    ensure!(
        matches!(
            op,
            "count"
                | "list"
                | "lookup"
                | "send"
                | "accept"
                | "decline"
                | "withdraw"
                | "remove"
                | "block"
                | "unblock"
                | "invite"
                | "ignore"
                | "retract"
                | "prepareInvite"
                | "bindInvite"
                | "blockInviter"
        ),
        "未知好友请求"
    );
    let mut body = json!({"action":"friends","op":op});
    if matches!(op, "list" | "count") {
        body["social"] = json!(true);
    }
    for (field, max) in [
        ("stage", 32),
        ("socketId", 64),
        ("joinKey", 88),
        ("viewer", 24),
        ("handle", 24),
        ("ref", 32),
        ("revision", 64),
    ] {
        if let Some(value) = args.get(field) {
            ensure!(
                value.as_str().is_some_and(|s| s.len() <= max),
                "好友参数无效"
            );
            body[field] = value.clone();
        }
    }
    Ok(body)
}

pub async fn friends(args: &Value) -> Result<Value> {
    let origin = args["origin"].as_str().unwrap_or("");
    ensure!(
        origin == PRODUCTION || (cfg!(debug_assertions) && origin == LOCAL) || pilot(origin),
        "此节点不支持影院好友"
    );
    let body = friend_body(args)?;
    let session = account_file(&store(origin)?, origin);
    // Never keep the account lock across a background network request.
    let Some(token) = session_read(&session, &*ACCOUNT_LOCK.lock().await)? else {
        return Ok(json!({"expired":true}));
    };
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()?
        .post(format!("{origin}/api/account"))
        .header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"))
        .bearer_auth(&token)
        .json(&body)
        .send()
        .await
        .context("好友服务连接中断")?;
    let status = response.status().as_u16();
    let reply: Value = response.json().await.context("好友服务响应异常")?;
    if session_read(&session, &*ACCOUNT_LOCK.lock().await)?.as_ref() != Some(&token) {
        return Ok(json!({"changed":true}));
    }
    if status == 401 {
        // Only the normal account refresh may dismiss or rotate the login.
        return Ok(json!({"expired":true}));
    }
    if status != 200 {
        return Ok(
            json!({"status":status,"error":reply["error"].as_str().unwrap_or("好友服务暂不可用")}),
        );
    }
    ensure!(reply["friends"].is_object(), "未收到好友资料");
    Ok(reply["friends"].clone())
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

fn wardrobe_body(args: &Value) -> Result<Value> {
    let op = args["op"].as_str().unwrap_or("");
    ensure!(matches!(op, "list" | "save" | "delete"), "未知存档操作");
    let mut body = json!({"action":"wardrobe","op":op,"viewer":args["viewer"]});
    if args["guarded"] == true {
        body["action"] = json!("wardrobeSync");
        body["epoch"] = args["epoch"].clone();
    }
    if op == "list" {
        body["since"] = args["since"].clone();
    } else {
        body["slot"] = args["slot"].clone();
        body["revision"] = args["revision"].clone();
        if op == "save" {
            body["label"] = args["label"].clone();
            body["avatar"] = args["avatar"].clone();
        }
    }
    Ok(body)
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
        "wardrobe" | "policy" | "login" | "me" | "profile" | "logout" | "dismiss" | "dismissOthers"
        | "password" | "link" | "unlink" | "resume" | "sendCode" | "emailLogin"
        | "recoverEmail" | "changeEmail" | "recoveryKey" | "keyLogin" | "keyAdd" | "keyRename"
        | "keyDelete" => (),
        _ => bail!("未知账号请求"),
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()?;
    let mut request = client
        .post(format!("{origin}/api/account"))
        .header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"));
    let public = matches!(
        op,
        "keyLogin" | "login" | "policy" | "emailLogin" | "recoverEmail"
    ) || (op == "sendCode"
        && matches!(
            args["purpose"].as_str(),
            Some("emailLogin" | "recoverEmail")
        ));
    let mut rotation = None;
    let pending = session.with_extension("rotation");
    if !public {
        let Some(token) = session_read(session, memory)
            .map_err(|_| anyhow::anyhow!("本机登录记录不可用，请清除后重试"))?
        else {
            return Ok(json!({"signedOut":true}));
        };
        if op == "resume" && memory.is_none() {
            // Save the nonce first, so a lost rotation response is recoverable.
            let nonce = match read(&pending)? {
                Some(value) => value,
                None => {
                    let value = config::random_hex(32)?;
                    save(&pending, &value)?;
                    value
                }
            };
            let next = pilot_key(&format!("syncstage-resume-v1:{token}:{nonce}"));
            rotation = Some((nonce, next));
        }
        request = request.bearer_auth(token);
    }
    let mut body = json!({"action":op});
    if op == "resume" {
        // Older servers understand me and ignore rotate.
        body = json!({"action":"me","rotate":true});
        if let Some((nonce, _)) = &rotation {
            body["rotationNonce"] = json!(nonce)
        }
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
        "signature",
        "privacy",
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
    if matches!(
        op,
        "login"
            | "keyLogin"
            | "emailLogin"
            | "recoverEmail"
            | "password"
            | "changeEmail"
            | "recoveryKey"
    ) {
        let marker = session.with_extension("installation");
        let tag = read(&marker).ok().flatten().or_else(|| {
            let fresh = config::random_hex(32).ok()?;
            save(&marker, &fresh).ok()?;
            Some(fresh)
        });
        body["clientTag"] = json!(tag);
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
    if op == "wardrobe" {
        body = wardrobe_body(args)?;
    } else if op == "profile" && args["guarded"] == true {
        // An old server must reject this verb rather than truncating a write.
        body["action"] = json!("profileSync");
        body["epoch"] = args["epoch"].clone();
        body["viewer"] = args["viewer"].clone();
    }
    let offline = || {
        json!({"offline":true,"error":"账号服务连接中断，请稍后重试",
        "offlineProfile":if op=="resume" {read(session).ok().flatten().and_then(|t|offline_profile(session,&t))} else {None}})
    };
    let Ok(mut response) = request.json(&body).send().await else {
        return Ok(offline());
    };
    let mut recovered = None;
    if response.status().as_u16() == 401
        && let Some((_, next)) = &rotation
    {
        // Check only the replacement for this exact local session.
        let Ok(check) = client
            .post(format!("{origin}/api/account"))
            .header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"))
            .bearer_auth(next)
            .json(&json!({"action":"me"}))
            .send()
            .await
        else {
            return Ok(offline());
        };
        response = check;
        recovered = Some(next);
    }
    let status = response.status().as_u16();
    if status >= 500 {
        return Ok(offline());
    }
    ensure!(status != 404, "此节点尚未启用账号服务，仍可使用游客模式");
    let Ok(mut reply) = response.json::<Value>().await else {
        return Ok(offline());
    };
    if status == 401 && !public && reply["error"].is_string() {
        session_clear(session, memory)?;
        return Ok(json!({"signedOut":true,"expired":true}));
    }
    if let Some(next) = recovered {
        reply["token"] = json!(next)
    }
    if status != 200 {
        return Ok(
            json!({"error":reply["error"].as_str().unwrap_or("账号请求失败"), "status":status}),
        );
    }
    if op == "wardrobe" {
        ensure!(reply["wardrobe"].is_object(), "存档服务未返回数据");
        return Ok(json!({"wardrobe":reply["wardrobe"]}));
    }
    if op == "sendCode" {
        return Ok(json!({"ok":true}));
    }
    if op == "policy" {
        return Ok(
            json!({"ticket":reply["ticket"],"passkeys":reply["passkeys"],"mailEnabled":reply["mailEnabled"],"registration":reply["registration"], "authorized":matches!(read(device),Ok(Some(_)))}),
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
    if reply["token"].is_string() {
        let _ = clear(&pending);
    }
    if memory.is_none()
        && let Ok(Some(token)) = read(session)
    {
        let profile = &reply["account"]["profile"];
        if profile["avatar"].is_object() {
            let cache = json!({"bound":pilot_key(&token),"profile":{
                "avatar":profile["avatar"],"nickname":profile["nickname"],"teamId":profile["teamId"]}});
            if offline_profile(session, &token).as_ref() != Some(&cache["profile"]) {
                let _ = save(&session.with_extension("appearance"), &cache.to_string());
            }
        }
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
    fn wardrobe_only_forwards_scoped_fields() {
        let args = json!({"action":"login","op":"list","viewer":"a","since":3,"avatar":{},"token":"bad"});
        assert_eq!(wardrobe_body(&args).unwrap(), json!({"action":"wardrobe","op":"list","viewer":"a","since":3}));
        assert!(wardrobe_body(&json!({"op":"other"})).is_err());
        let remove = wardrobe_body(&json!({"op":"delete","viewer":"a","slot":2,"revision":4,"avatar":{}})).unwrap();
        assert!(remove.get("avatar").is_none());
        assert_eq!(remove["revision"], 4);
        let guarded = wardrobe_body(&json!({"op":"list","guarded":true,"epoch":"a","since":3,"token":"bad"})).unwrap();
        assert_eq!(guarded["action"], "wardrobeSync");
        assert_eq!(guarded["epoch"], "a");
        assert!(guarded.get("token").is_none());
    }

    #[test]
    fn friend_bridge_limits_operations_and_fields() {
        let body = friend_body(
            &json!({"op":"list","action":"logout","token":"bad","viewer":"guest","id":"x"}),
        )
        .unwrap();
        assert_eq!(
            body,
            json!({"action":"friends","viewer":"guest","op":"list","social":true})
        );
        assert!(friend_body(&json!({"op":"me"})).is_err());
        assert!(friend_body(&json!({"op":"lookup","handle":"x".repeat(25)})).is_err());
        assert!(friend_body(&json!({"op":"bindInvite","joinKey":"x".repeat(89)})).is_err());
    }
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
