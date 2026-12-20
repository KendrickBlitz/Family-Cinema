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
const PRODUCTION: &str = "https://cinema.superbingbing.cn:12443/lab";
const LOCAL: &str = "http://127.0.0.1:3407";

fn store(origin: &str) -> Result<PathBuf> {
    // The caller can never redirect an installed credential to a custom server.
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

#[cfg(test)]
mod tests {
    use super::*;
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
