use super::*;
use std::sync::Mutex;
use uuid::Uuid;

pub(crate) fn channel() -> &'static str {
    match env::var("SYNCSTAGE_UPDATE_CHANNEL").as_deref() {
        Ok("preview") => "preview",
        Ok("pilot") => "pilot",
        _ => "stable",
    }
}

fn bucket(dir: &Path, channel: &str) -> Result<u8> {
    let seed = dir.join("cohort");
    if !seed.try_exists()? {
        fs::create_dir_all(dir)?;
        // A concurrent process may win. Never overwrite its grouping seed.
        match File::create_new(&seed) {
            Ok(mut file) => std::io::Write::write_all(&mut file, Uuid::new_v4().as_bytes())?,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
    }
    let value = fs::read(seed)?;
    ensure!(value.len() == 16, "本机更新分组信息异常");
    let bytes = Sha256::new()
        .chain_update(channel)
        .chain_update(value)
        .finalize();
    Ok((u16::from_le_bytes([bytes[0], bytes[1]]) % 100) as u8)
}

fn remember(path: &Path, revision: u64) -> Result<()> {
    static GUARD: Mutex<()> = Mutex::new(());
    let _guard = GUARD.lock().unwrap();
    ensure!(revision > 0, "无效的渠道修订号");
    if path.try_exists()? {
        let last = fs::read_to_string(path)?.parse::<u64>()?;
        ensure!(revision >= last, "渠道状态过旧，请稍后再试");
        if revision == last {
            return Ok(());
        }
    }
    let tmp = path.with_extension(Uuid::new_v4().to_string());
    fs::write(&tmp, revision.to_string())?;
    fs::rename(tmp, path)?;
    Ok(())
}

type Decision = std::result::Result<Update, &'static str>;

pub(super) fn select(lane: &Value, bucket: u8) -> Result<Decision> {
    if lane["paused"].as_bool().context("渠道状态无效")? {
        return Ok(Err("此渠道已暂停更新，请稍后再试"));
    }
    let percent = lane["percent"]
        .as_u64()
        .filter(|p| (1..=100).contains(p))
        .context("更新比例无效")?;
    let ticket = if u64::from(bucket) < percent {
        lane["target"].clone()
    } else if lane["previous"].is_null() {
        return Ok(Err("暂未轮到本机更新"));
    } else {
        lane["previous"].clone()
    };
    let version = ticket["version"].as_str().context("缺少版本号")?;
    Version::parse(version)?;
    let url = Url::parse(MANIFEST_URLS[0])?.join(&format!("SyncStage3D-patch-{version}.zip"))?;
    let manifest = serde_json::from_value(json!({
        "version":ticket["version"],"minSupportedVersion":ticket["minSupportedVersion"],
        "policySignature":ticket["policySignature"],"publishedAt":"",
        "notes":"分批发布的已签名更新。观影结束后可安装。",
        "patch":{"url":url.as_str(),"size":ticket["patch"]["size"],"sha256":ticket["patch"]["sha256"],"signature":ticket["patch"]["signature"]}
    }))?;
    let offer = validate_manifest(manifest, MANIFEST_URLS[0], false)?;
    ensure!(
        offer.manifest.policy_signature.is_some(),
        "缺少发布策略签名"
    );
    let mut digest = [0u8; 32];
    for (i, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&offer.package.sha256[i * 2..i * 2 + 2], 16)?;
    }
    verify_package(&offer.package, &digest)?;
    Ok(Ok(offer))
}

pub(super) async fn lookup(client: &Client) -> Result<Option<Decision>> {
    let dir = updates_dir()?;
    let channel = channel();
    let marker = dir.join(format!("revision-{channel}"));
    let nonce = Uuid::new_v4().simple().to_string();
    let url =
        Url::parse(MANIFEST_URLS[0])?.join(&format!("/lab/api/updates/{channel}?nonce={nonce}"))?;
    let response = client.get(url).timeout(Duration::from_secs(5)).send().await;
    // Only installations that have never received a managed stable response
    // may use the old dual feed during initial server migration.
    if channel == "stable"
        && (response.is_err() || matches!(&response,Ok(r) if matches!(r.status().as_u16(),204|404)))
        && !marker.try_exists()?
    {
        return Ok(None);
    }
    let mut response = response.context("无法联系更新渠道")?;
    ensure!(response.status().as_u16() == 200, "更新渠道暂不可用");
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= 8192, "渠道清单过大");
        bytes.extend_from_slice(&chunk);
    }
    let lane: Value = serde_json::from_slice(&bytes)?;
    ensure!(
        lane["nonce"] == nonce && lane["channel"] == channel,
        "渠道响应已过期"
    );
    let revision = lane["revision"].as_u64().context("缺少渠道修订号")?;
    fs::create_dir_all(&dir)?;
    remember(&marker, revision)?;
    Ok(Some(select(&lane, bucket(&dir, channel)?)?))
}

pub(crate) async fn report(client: &Client, p: &Value) -> Result<Value> {
    let version = p["version"].as_str().context("缺少版本号")?;
    Version::parse(version)?;
    ensure!(
        p["result"] == "failed" || (p["result"] == "ok" && version == CURRENT_VERSION),
        "无效的更新结果"
    );
    let url = Url::parse(MANIFEST_URLS[0])?.join("/lab/api/update-result")?;
    client
        .post(url)
        .timeout(Duration::from_secs(4))
        .json(&json!({"channel":channel(),"version":version,"result":p["result"]}))
        .send()
        .await?
        .error_for_status()?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollout_guards() -> Result<()> {
        let dir = env::temp_dir().join(Uuid::new_v4().to_string());
        let b = bucket(&dir, "pilot")?;
        assert_eq!(b, bucket(&dir, "pilot")?);
        assert!(b < 100);
        let marker = dir.join("revision-pilot");
        remember(&marker, 3)?;
        remember(&marker, 4)?;
        assert!(remember(&marker, 3).is_err());
        assert!(select(&json!({"paused":true}), 0)?.is_err());
        assert!(select(&json!({"paused":false,"percent":1}), 1)?.is_err());
        assert!(select(&json!({"paused":false,"percent":101}), 0).is_err());
        fs::remove_dir_all(dir)?;
        for url in [
            "https://example.com/updates/a",
            "http://127.0.0.1/updates/a",
            "https://github.com/other/releases/x",
            "https://user@github.com/KendrickBlitz/Family-Cinema/releases/test",
        ] {
            assert!(update_url(url, false).is_err());
        }
        for url in MANIFEST_URLS {
            update_url(url, false)?;
        }
        Ok(())
    }
}
