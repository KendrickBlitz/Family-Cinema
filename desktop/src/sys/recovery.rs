//! Only UI preferences and local guest looks. No account tokens, chat or browser profile.
use super::cookies::dpapi;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

const LIMIT: usize = 512 * 1024;
static ACCESS: Mutex<()> = Mutex::new(());

fn validate(values: &Value) -> Result<()> {
    let allowed: Vec<&str> =
        serde_json::from_str(include_str!("../../../web/src/utils/upgradeFields.json"))?;
    let map = values.as_object().context("备份格式无效")?;
    ensure!(
        map.iter()
            .all(|(k, v)| allowed.contains(&k.as_str()) && v.is_string()),
        "不支持的备份字段"
    );
    ensure!(
        serde_json::to_vec(values)?.len() <= LIMIT,
        "本机偏好与造型备份超出上限"
    );
    Ok(())
}
fn scope(origin: &str) -> Result<(PathBuf, String)> {
    let root =
        PathBuf::from(env::var_os("LOCALAPPDATA").context("无法定位本机资料")?).join("SyncStage3D");
    let profile = env::var_os("WEBVIEW2_USER_DATA_FOLDER")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("WebView2"));
    let id = format!(
        "{:x}",
        Sha256::digest(format!(
            "{}\n{origin}",
            profile.to_string_lossy().to_lowercase()
        ))
    );
    Ok((root.join("recovery").join(&id), id))
}
fn read(file: &Path, id: &str) -> Result<Value> {
    ensure!(
        file.metadata()?.len() <= LIMIT as u64 + 65536,
        "备份文件异常"
    );
    let value: Value = serde_json::from_slice(&dpapi(&fs::read(file)?, false)?)?;
    ensure!(
        value["format"] == 1 && value["scope"] == id,
        "备份来源或版本不匹配"
    );
    validate(&value["values"])?;
    Ok(value)
}
fn save(dir: &Path, id: &str, kind: &str, values: &Value) -> Result<Value> {
    validate(values)?;
    fs::create_dir_all(dir)?;
    let target = dir.join(kind);
    let data = json!({"format":1,"scope":id,"version":env!("CARGO_PKG_VERSION"),"values":values});
    // A migration retry must not rotate a partial state over its original checkpoint.
    if kind == "migration" && target.try_exists()? {
        read(&target, id)?;
        return Ok(Value::Null);
    }
    let bytes = dpapi(&serde_json::to_vec(&data)?, true)?;
    crate::updater::require_space(dir, bytes.len() as u64)?;
    let temp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut f = fs::File::create_new(&temp)?;
    let result = (|| -> Result<Value> {
        f.write_all(&bytes)?;
        f.sync_all()?;
        drop(f);
        ensure!(read(&temp, id)? == data, "备份回读校验失败");
        fs::rename(&temp, target)?;
        Ok(Value::Null)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
pub(crate) fn handle(origin: &str, action: &str, values: &Value) -> Result<Value> {
    let _guard = ACCESS.lock().map_err(|_| anyhow::anyhow!("备份暂不可用"))?;
    let (dir, id) = scope(origin)?;
    match action {
        "migration" | "install" => {
            save(&dir, &id, action, values).context("未能保存偏好与造型，请检查磁盘空间和写入权限")
        }
        "read" => {
            for kind in ["install", "migration"] {
                let path = dir.join(kind);
                if path.try_exists()? {
                    let value = read(&path, &id).context("备份校验失败，未修改当前资料")?;
                    return Ok(json!({"values":value["values"],"version":value["version"]}));
                }
            }
            bail!("当前用户和配置下没有可用的升级备份")
        }
        _ => bail!("未知恢复操作"),
    }
}

#[test]
fn checkpoint_is_private_verified_and_retry_safe() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("migration");
    let values = json!({"syncstage_nick":"demo-guest-789"});
    save(dir.path(), "a", "migration", &values)?;
    save(dir.path(), "a", "migration", &json!({}))?;
    assert_eq!(read(&path, "a")?["values"], values);
    assert!(!String::from_utf8_lossy(&fs::read(&path)?).contains("demo-guest-789"));
    assert!(read(&path, "b").is_err());
    assert!(validate(&json!({"token":"test"})).is_err());
    fs::write(&path, b"bad")?;
    assert!(read(&path, "a").is_err());
    assert!(save(dir.path(), "a", "migration", &values).is_err());
    Ok(())
}
