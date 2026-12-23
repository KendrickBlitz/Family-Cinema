use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use windows::{
    Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::*,
    },
    core::PCWSTR,
};

pub const PLATFORMS: [&str; 6] = ["bilibili", "huya", "douyu", "douyin", "youtube", "twitch"];
const DOMAINS: [&str; 6] = [
    "bilibili.com",
    "huya.com",
    "douyu.com",
    "douyin.com",
    "youtube.com",
    "twitch.tv",
];
const ORIGINS: [&str; 6] = [
    "https://live.bilibili.com",
    "https://www.huya.com",
    "https://www.douyu.com",
    "https://live.douyin.com",
    "https://www.youtube.com",
    "https://www.twitch.tv",
];
const NAMES: [&str; 6] = ["Bilibili", "Huya", "Douyu", "Douyin", "YouTube", "Twitch"];
const MAX_HEADER: usize = 16 * 1024;
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Platform(usize);

impl Platform {
    pub fn parse(key: &str) -> Result<Self> {
        PLATFORMS
            .iter()
            .position(|name| *name == key)
            .map(Self)
            .context("Unsupported platform")
    }
    pub fn key(self) -> &'static str {
        PLATFORMS[self.0]
    }
    pub fn name(self) -> &'static str {
        NAMES[self.0]
    }
    pub fn origin(self) -> &'static str {
        ORIGINS[self.0]
    }
    pub fn domain(self) -> &'static str {
        DOMAINS[self.0]
    }
    pub fn detect(host: &str) -> Option<Self> {
        DOMAINS
            .iter()
            .position(|domain| domain_matches(host, domain))
            .map(Self)
            .or_else(|| {
                [("b23.tv", 0), ("youtu.be", 4)]
                    .into_iter()
                    .find(|(name, _)| *name == host)
                    .map(|(_, index)| Self(index))
            })
    }
    pub fn permits_cookie(self, url: &reqwest::Url) -> bool {
        url.scheme() == "https"
            && url.port_or_known_default() == Some(443)
            && url
                .host_str()
                .is_some_and(|host| domain_matches(host, self.domain()))
    }
    fn owns_domain(self, domain: &str) -> bool {
        domain_matches(
            &domain.trim_start_matches('.').to_ascii_lowercase(),
            self.domain(),
        )
    }
}

pub fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Deserialize, Serialize)]
struct Entry {
    cookie: String,
    updated_at: u64,
    // Index by pair position, since different paths can have the same cookie name.
    // Existing encrypted stores do not have expiration metadata.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    expires: BTreeMap<usize, u64>,
}
type Store = BTreeMap<String, Entry>;

impl Entry {
    fn active(&self, now: u64) -> String {
        if self.expires.is_empty() {
            return self.cookie.clone();
        }
        self.cookie
            .split("; ")
            .enumerate()
            .filter_map(|(i, pair)| {
                self.expires
                    .get(&i)
                    .is_none_or(|&until| until > now)
                    .then_some(pair)
            })
            .collect::<Vec<_>>()
            .join("; ")
    }
}

// Cache only the outcome for this exact session, never a plaintext credential.
// A timeout must not invalidate a saved login. A manual recheck bypasses the TTL
// unless another caller already ran the same check while we were waiting.
#[derive(Clone, Copy)]
struct Check {
    fingerprint: [u8; 32],
    valid: Option<bool>,
    checked_at: u64,
    completed: Instant,
}

impl Check {
    fn new(header: &str, valid: Option<bool>) -> Self {
        Self {
            fingerprint: Sha256::digest(header).into(),
            valid,
            checked_at: now_ms(),
            completed: Instant::now(),
        }
    }
    fn matches(&self, header: &str) -> bool {
        self.fingerprint == <[u8; 32]>::from(Sha256::digest(header))
    }
    fn fresh(&self) -> bool {
        self.completed.elapsed()
            < Duration::from_secs(match self.valid {
                Some(true) => 180,
                Some(false) => 60,
                None => 15,
            })
    }
}

struct Verification {
    gate: tokio::sync::Mutex<()>,
    last: Mutex<Option<Check>>,
}
impl Verification {
    const fn new() -> Self {
        Self {
            gate: tokio::sync::Mutex::const_new(()),
            last: Mutex::new(None),
        }
    }
}
static BILI: Verification = Verification::new();

pub(super) fn dpapi(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )?;
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )?;
        }
        let result = if output.cbData == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
        };
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(result)
    }
}

fn read(path: &Path) -> Result<Store> {
    match fs::read(path) {
        Ok(ciphertext) => Ok(serde_json::from_slice(&dpapi(&ciphertext, false)?)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Store::new()),
        Err(error) => Err(error.into()),
    }
}

fn update(path: &Path, change: impl FnOnce(&mut Store)) -> Result<()> {
    let _guard = LOCK.lock().unwrap();
    let mut store = match read(path) {
        Ok(store) => store,
        Err(error) if error.downcast_ref::<std::io::Error>().is_none() => {
            eprintln!("Recovering corrupt cookie store: {error:#}");
            Store::new()
        }
        Err(error) => return Err(error),
    };
    change(&mut store);
    let ciphertext = dpapi(&serde_json::to_vec(&store)?, true)?;
    let dir = path.parent().context("Missing cookie store directory")?;
    fs::create_dir_all(dir)?;
    let temp = dir.join(format!("login-cookies-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(&ciphertext)?;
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

fn path() -> Result<std::path::PathBuf> {
    Ok(super::config::directory()?.join("login-cookies.dat"))
}

fn snapshot(path: &Path) -> Result<Store> {
    let _guard = LOCK.lock().unwrap();
    read(path)
}

fn has_session(platform: Platform, header: &str) -> bool {
    // Do not let closing a fresh anonymous WebView replace the user's previous
    // login with analytics/preferences. Presence is NOT proof of authentication.
    header.split("; ").any(|pair| {
        let Some((key, value)) = pair.split_once('=') else {
            return false;
        };
        !value.is_empty()
            && match platform.key() {
                "bilibili" => key == "SESSDATA",
                "youtube" => matches!(key, "SID" | "__Secure-1PSID" | "__Secure-3PSID"),
                "douyu" => matches!(key, "acf_auth" | "acf_stk"),
                "huya" => matches!(key, "udb_passdata" | "udb_oar" | "udb_l"),
                "douyin" => matches!(key, "sessionid" | "sessionid_ss"),
                "twitch" => key == "auth-token",
                _ => false,
            }
    })
}

fn usable(platform: Platform, entry: &Entry, now: u64) -> Option<String> {
    let active = entry.active(now);
    if active.is_empty()
        || (has_session(platform, &entry.cookie) && !has_session(platform, &active))
    {
        return None;
    }
    Some(active)
}

pub fn get(platform: Platform) -> Result<Option<String>> {
    get_at(&path()?, &BILI, platform)
}

fn get_at(path: &Path, cache: &Verification, platform: Platform) -> Result<Option<String>> {
    let Some(entry) = snapshot(path)?.remove(platform.key()) else {
        return Ok(None);
    };
    let active = usable(platform, &entry, now_ms());
    if platform.key() == "bilibili"
        && active.as_deref().is_some_and(|header| {
            cache
                .last
                .lock()
                .unwrap()
                .is_some_and(|c| c.valid == Some(false) && c.fresh() && c.matches(header))
        })
    {
        return Ok(None);
    }
    Ok(active)
}

fn describe(store: &Store, check: Option<Check>, now: u64) -> Value {
    Value::Object(PLATFORMS.into_iter().enumerate().map(|(i,key)| {
        let entry = store.get(key);
        let active = entry.and_then(|e| usable(Platform(i), e, now));
        let current = check.filter(|c| key == "bilibili" && active.as_deref().is_some_and(|v| c.matches(v)));
        let state = match (entry,active,current) {
            (None,..) => "none",
            (_,None,_) => "invalid",
            (_,_,Some(c)) => match c.valid {
                Some(true) => "verified",
                Some(false) => "invalid",
                None => "unknown",
            },
            _ => "saved",
        };
        (key.to_owned(), json!({
            "verification":state, "loggedIn":state == "verified",
            "updatedAt":entry.map(|e| e.updated_at), "checkedAt":current.map(|c| c.checked_at),
        }))
    }).collect())
}

async fn status_at(
    path: &Path,
    cache: &Verification,
    force: bool,
    probe: impl AsyncFnOnce(&str) -> Option<bool>,
) -> Result<Value> {
    let started = Instant::now();
    let _probe_guard = cache.gate.lock().await;
    let store = snapshot(path)?;
    let now = now_ms();
    let Some(header) = store
        .get("bilibili")
        .and_then(|e| usable(Platform(0), e, now))
    else {
        return Ok(describe(&store, None, now));
    };
    let previous = *cache.last.lock().unwrap();
    if let Some(check) =
        previous.filter(|c| c.matches(&header) && c.fresh() && (!force || c.completed >= started))
    {
        return Ok(describe(&store, Some(check), now));
    }
    // Do not block local playback, saving or sign-out on a network probe. Re-read
    // the store so a late response cannot resurrect a cleared/switched account.
    drop(store);
    let result = Check::new(&header, probe(&header).await);
    let _guard = LOCK.lock().unwrap();
    let latest = read(path)?;
    let now = now_ms();
    let mut last = cache.last.lock().unwrap();
    if latest
        .get("bilibili")
        .and_then(|e| usable(Platform(0), e, now))
        .as_deref()
        == Some(&header)
        && last.is_none_or(|c| c.completed < started)
    {
        *last = Some(result);
    }
    Ok(describe(&latest, *last, now))
}

pub async fn status(client: &reqwest::Client, force: bool) -> Result<Value> {
    status_at(&path()?, &BILI, force, async |header: &str| {
        crate::stream_resolver::bili_session(client, header).await
    })
    .await
}

pub fn clear(platform: Platform) -> Result<Value> {
    clear_at(&path()?, &BILI, platform)
}

fn clear_at(path: &Path, cache: &Verification, platform: Platform) -> Result<Value> {
    update(path, |store| {
        store.remove(platform.key());
    })?;
    if platform.key() == "bilibili" {
        *cache.last.lock().unwrap() = None;
    }
    Ok(
        json!({"ok":true,"platform":platform.key(),"loggedIn":false,"verification":"none","saved":false}),
    )
}

pub async fn save(client: &reqwest::Client, platform: Platform, value: &Value) -> Result<Value> {
    save_at(
        &path()?,
        &BILI,
        platform,
        value,
        false,
        async |header: &str| crate::stream_resolver::bili_session(client, header).await,
    )
    .await
}

pub async fn save_window(
    client: &reqwest::Client,
    platform: Platform,
    value: &Value,
) -> Result<Value> {
    save_at(
        &path()?,
        &BILI,
        platform,
        value,
        true,
        async |header: &str| crate::stream_resolver::bili_session(client, header).await,
    )
    .await
}

async fn save_at(
    path: &Path,
    cache: &Verification,
    platform: Platform,
    value: &Value,
    from_window: bool,
    probe: impl AsyncFnOnce(&str) -> Option<bool>,
) -> Result<Value> {
    let (cookie, count, expires) = normalize(platform, value)?;
    let verified = platform.key() == "bilibili";
    if verified {
        match probe(&cookie).await {
            Some(true) => {}
            Some(false) => {
                anyhow::bail!("未确认 B 站登录，请确认头像出现后再关闭登录窗口。原登录信息已保留。")
            }
            None => anyhow::bail!("暂时无法向 B 站验证登录，原登录信息已保留。请稍后重试。"),
        }
    } else if from_window {
        ensure!(
            has_session(platform, &cookie),
            "未检测到登录信息，请在平台完成登录后关闭窗口。原记录已保留。"
        );
    }
    let check = verified.then(|| Check::new(&cookie, Some(true)));
    update(path, |store| {
        store.insert(
            platform.key().into(),
            Entry {
                cookie,
                updated_at: now_ms(),
                expires,
            },
        );
    })?;
    if verified {
        *cache.last.lock().unwrap() = check;
    }
    Ok(
        json!({"ok":true,"platform":platform.key(),"saved":true,"loggedIn":verified,
        "verification":if verified {"verified"} else {"saved"},"cookieCount":count}),
    )
}

pub fn validate_header(value: &str) -> Result<()> {
    ensure!(
        value.len() <= MAX_HEADER && value.bytes().all(|byte| (32..127).contains(&byte)),
        "Invalid Cookie header"
    );
    Ok(())
}

fn normalize(platform: Platform, value: &Value) -> Result<(String, usize, BTreeMap<usize, u64>)> {
    let mut pairs = Vec::new();
    let mut expires = BTreeMap::new();
    let mut add = |name: &str, value: &str, until_ms: u64| -> Result<()> {
        ensure!(
            !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)),
            "Invalid cookie name"
        );
        ensure!(
            value
                .bytes()
                .all(|byte| (32..127).contains(&byte) && byte != b';'),
            "Invalid cookie value"
        );
        if until_ms > 0 {
            expires.insert(pairs.len(), until_ms);
        }
        pairs.push(format!("{name}={value}"));
        Ok(())
    };
    let parsed;
    let mut value = value;
    if let Some(text) = value
        .as_str()
        .filter(|text| text.trim_start().starts_with('['))
    {
        parsed =
            serde_json::from_str(text).map_err(|_| anyhow::anyhow!("Invalid JSON cookie array"))?;
        value = &parsed;
    }
    let now = now_ms();
    if let Some(entries) = value.as_array() {
        let mut total_len = 0usize;
        for entry in entries {
            let expiry = (entry["expirationDate"].as_f64().unwrap_or(0.) * 1000.) as u64;
            if entry.get("domain").is_some_and(|domain| {
                !domain
                    .as_str()
                    .is_some_and(|domain| platform.owns_domain(domain))
            }) || (expiry > 0 && expiry <= now)
            {
                continue;
            }
            let (Some(name), Some(val)) = (entry["name"].as_str(), entry["value"].as_str()) else {
                continue;
            };
            let added_len = name.len() + 1 + val.len() + if total_len == 0 { 0 } else { 2 };
            if total_len + added_len > MAX_HEADER {
                continue;
            }
            if add(name, val, expiry).is_ok() {
                total_len += added_len;
            }
        }
    } else {
        let text = value
            .as_str()
            .context("Expected a cookie header or cookie array")?
            .trim();
        if text.contains('\t') || text.starts_with('#') {
            for line in text.lines().filter(|line| !line.trim().is_empty()) {
                let line = match line.strip_prefix("#HttpOnly_") {
                    Some(line) => line,
                    None if line.starts_with('#') => continue,
                    None => line,
                };
                let fields: Vec<_> = line.split('\t').collect();
                ensure!(fields.len() == 7, "Invalid Netscape cookie row");
                let expiry: u64 = fields[4].parse().context("Invalid cookie expiration")?;
                if platform.owns_domain(fields[0]) && (expiry == 0 || expiry > now / 1000) {
                    add(fields[5], fields[6], expiry.saturating_mul(1000))?;
                }
            }
        } else {
            validate_header(text)?;
            let text = if text.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("cookie:")) {
                text[7..].trim_start()
            } else {
                text
            };
            for pair in text
                .split(';')
                .map(str::trim)
                .filter(|pair| !pair.is_empty())
            {
                let (name, value) = pair
                    .split_once('=')
                    .context("Expected name=value cookie pairs")?;
                add(name, value, 0)?;
            }
        }
    }
    ensure!(!pairs.is_empty(), "No valid cookies for this platform");
    let header = pairs.join("; ");
    validate_header(&header)?;
    Ok((header, pairs.len(), expires))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_store_roundtrip_and_replacement() {
        let dir = std::env::temp_dir().join(format!("syncstage-cookies-{}", uuid::Uuid::new_v4()));
        let path = dir.join("login-cookies.dat");
        update(&path, |store| {
            store.insert(
                "bilibili".into(),
                Entry {
                    cookie: "test=private-value".into(),
                    updated_at: 10,
                    expires: BTreeMap::new(),
                },
            );
        })
        .unwrap();
        assert!(
            !fs::read(&path)
                .unwrap()
                .windows(13)
                .any(|part| part == b"private-value")
        );
        assert_eq!(
            read(&path).unwrap()["bilibili"].cookie,
            "test=private-value"
        );
        update(&path, Store::clear).unwrap();
        assert!(read(&path).unwrap().is_empty());
        fs::remove_file(&path).unwrap();
        fs::remove_dir(&dir).unwrap();
    }

    async fn no_request(_: &str) -> Option<bool> {
        panic!("unexpected network request")
    }

    #[tokio::test]
    async fn legacy_store_and_per_cookie_expiration() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("legacy.dat");
        let cache = Verification::new();
        let legacy = json!({"twitch":{"cookie":"opaque=test","updated_at":10}});
        fs::write(&path, dpapi(&serde_json::to_vec(&legacy)?, true)?)?;
        let status = status_at(&path, &cache, false, no_request).await?;
        assert_eq!(status["twitch"]["verification"], "saved");
        assert_eq!(status["twitch"]["loggedIn"], false);
        assert_eq!(status["twitch"]["updatedAt"], 10);
        assert_eq!(status["bilibili"]["verification"], "none");
        assert!(!status.to_string().contains("opaque"));

        let until = now_ms() / 1000 + 60;
        let imported = json!([
            {"name":"pref","value":"1","expirationDate":until,"domain":".youtube.com"},
            {"name":"SID","value":"example","expirationDate":until+60,"domain":"youtube.com"},
            {"name":"other","value":"x","domain":"youtube.com","session":true}
        ]);
        let youtube = Platform::parse("youtube")?;
        let result = save_at(&path, &cache, youtube, &imported, true, no_request).await?;
        assert_eq!(result["verification"], "saved");
        assert_eq!(result["saved"], true);
        let store = read(&path)?;
        let entry = &store["youtube"];
        assert_eq!(
            usable(youtube, entry, until * 1000).as_deref(),
            Some("SID=example; other=x")
        );
        let later = (until + 60) * 1000;
        assert!(usable(youtube, entry, later).is_none());
        assert_eq!(
            describe(&store, None, later)["youtube"]["verification"],
            "invalid"
        );
        clear_at(&path, &cache, youtube)?;
        assert_eq!(
            get_at(&path, &cache, Platform::parse("twitch")?)?.as_deref(),
            Some("opaque=test")
        );
        Ok(())
    }

    #[tokio::test]
    async fn cancelled_window_and_failed_replacement_preserve_saved_session() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("window.dat");
        let cache = Verification::new();
        let platform = Platform::parse("bilibili")?;
        let original = json!("SESSDATA=original");
        save_at(&path, &cache, platform, &original, true, async |_| {
            Some(true)
        })
        .await?;
        let before = fs::read(&path)?;
        for outcome in [Some(false), None] {
            assert!(
                save_at(
                    &path,
                    &cache,
                    platform,
                    &json!("SESSDATA=new"),
                    true,
                    async |_| outcome
                )
                .await
                .is_err()
            );
            assert_eq!(before, fs::read(&path)?);
        }
        for key in &PLATFORMS[1..] {
            assert!(
                save_at(
                    &path,
                    &cache,
                    Platform::parse(key)?,
                    &json!("preference=x"),
                    true,
                    no_request
                )
                .await
                .is_err()
            );
        }
        assert_eq!(
            get_at(&path, &cache, platform)?.as_deref(),
            original.as_str()
        );
        assert_eq!(
            status_at(&path, &cache, false, no_request).await?["bilibili"]["verification"],
            "verified"
        );
        Ok(())
    }

    #[tokio::test]
    async fn timeout_invalid_recovery_and_clear() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("state.dat");
        let cache = Verification::new();
        let platform = Platform::parse("bilibili")?;
        let header = json!("SESSDATA=temporary");
        save_at(&path, &cache, platform, &header, false, async |_| {
            Some(true)
        })
        .await?;
        let before = fs::read(&path)?;
        for (answer, state, usable) in [
            (None, "unknown", true),
            (Some(false), "invalid", false),
            (Some(true), "verified", true),
        ] {
            let status = status_at(&path, &cache, true, async |_| answer).await?;
            assert_eq!(status["bilibili"]["verification"], state);
            assert_eq!(status["bilibili"]["loggedIn"], state == "verified");
            assert!(status["bilibili"]["checkedAt"].is_number());
            assert_eq!(status_at(&path, &cache, false, no_request).await?, status);
            assert_eq!(get_at(&path, &cache, platform)?.is_some(), usable);
            assert_eq!(fs::read(&path)?, before);
        }
        cache.last.lock().unwrap().as_mut().unwrap().completed -= Duration::from_secs(181);
        let status = status_at(&path, &cache, false, async |_| None).await?;
        assert_eq!(status["bilibili"]["verification"], "unknown");
        clear_at(&path, &cache, platform)?;
        assert!(get_at(&path, &cache, platform)?.is_none());
        assert!(cache.last.lock().unwrap().is_none());
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_checks_share_probe_and_ignore_late_results() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("races.dat");
        let cache = Verification::new();
        let platform = Platform::parse("bilibili")?;
        save_at(
            &path,
            &cache,
            platform,
            &json!("SESSDATA=first"),
            true,
            async |_| Some(true),
        )
        .await?;
        let (first, second) = tokio::join!(biased;
            status_at(&path,&cache,true,async |_| {tokio::task::yield_now().await;Some(true)}),
            status_at(&path,&cache,true,no_request),
        );
        assert_eq!(first?, second?);
        let changed = status_at(&path, &cache, true, async |_| {
            save_at(
                &path,
                &cache,
                platform,
                &json!("SESSDATA=second"),
                true,
                async |_| Some(true),
            )
            .await
            .unwrap();
            Some(false)
        })
        .await?;
        assert_eq!(changed["bilibili"]["verification"], "verified");
        assert_eq!(
            get_at(&path, &cache, platform)?.as_deref(),
            Some("SESSDATA=second")
        );
        let cleared = status_at(&path, &cache, true, async |_| {
            clear_at(&path, &cache, platform).unwrap();
            Some(true)
        })
        .await?;
        assert_eq!(cleared["bilibili"]["verification"], "none");
        assert!(cache.last.lock().unwrap().is_none());
        Ok(())
    }

    #[test]
    fn imports_cookie_formats_and_filters_domains() {
        let platform = Platform::parse("bilibili").unwrap();
        assert_eq!(
            normalize(platform, &json!("cookie=a=b; other=ok;"))
                .unwrap()
                .1,
            2
        );
        assert_eq!(normalize(platform, &json!([{"name":"cookie","value":"ok","domain":".bilibili.com"},{"name":"bad","value":"no","domain":"evilbilibili.com"}])).unwrap().0, "cookie=ok");
        assert_eq!(normalize(platform, &json!("# Netscape HTTP Cookie File\n#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t0\tcookie\tok")).unwrap().0, "cookie=ok");
        assert_eq!(
            normalize(platform, &json!("cookie: SESSDATA=abc; bili_jct=xyz"))
                .unwrap()
                .0,
            "SESSDATA=abc; bili_jct=xyz"
        );
        let big = "x".repeat(MAX_HEADER + 10);
        assert_eq!(
            normalize(
                platform,
                &json!([
                    {"name":"missing_value","domain":".bilibili.com"},
                    {"name":"oversized","value":big,"domain":".bilibili.com"},
                    {"name":"SESSDATA","value":"kept","domain":".bilibili.com"}
                ])
            )
            .unwrap()
            .0,
            "SESSDATA=kept"
        );
        assert!(normalize(platform, &json!("a=b\r\nX=bad")).is_err());
    }

    #[test]
    fn update_recovers_from_corrupt_store() {
        let dir = std::env::temp_dir().join(format!("syncstage-cookies-recover-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("login-cookies.bin");
        fs::write(&path, b"corrupt-dpapi-bytes").unwrap();
        update(&path, |store| {
            store.insert(
                "bilibili".into(),
                Entry {
                    cookie: "SESSDATA=ok".into(),
                    updated_at: now_ms(),
                    expires: BTreeMap::new(),
                },
            );
        })
        .unwrap();
        assert_eq!(
            read(&path).unwrap()["bilibili"].cookie,
            "SESSDATA=ok"
        );
        // Transient/real IO errors (e.g. reading a directory) must propagate instead of wiping state.
        assert!(update(&dir, |_| {}).is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
