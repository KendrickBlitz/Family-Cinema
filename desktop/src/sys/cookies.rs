use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, io::Write, path::Path, sync::Mutex, time::SystemTime};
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
}
type Store = BTreeMap<String, Entry>;

fn dpapi(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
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
        Err(error) => {
            eprintln!("Recovering unreadable cookie store: {error:#}");
            Store::new()
        }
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

pub fn get(platform: Platform) -> Result<Option<String>> {
    let _guard = LOCK.lock().unwrap();
    Ok(read(&path()?)?
        .remove(platform.key())
        .map(|entry| entry.cookie))
}

pub fn status() -> Result<Value> {
    let _guard = LOCK.lock().unwrap();
    let store = read(&path()?)?;
    Ok(Value::Object(PLATFORMS.into_iter().map(|key| {
        let entry = store.get(key);
        (key.to_owned(), json!({"loggedIn":entry.is_some(),"updatedAt":entry.map(|entry| entry.updated_at)}))
    }).collect()))
}

pub fn clear(platform: Platform) -> Result<Value> {
    update(&path()?, |store| {
        store.remove(platform.key());
    })?;
    Ok(json!({"ok":true,"platform":platform.key(),"loggedIn":false}))
}

pub fn save(platform: Platform, value: &Value) -> Result<Value> {
    let (cookie, count) = normalize(platform, value)?;
    update(&path()?, |store| {
        store.insert(
            platform.key().into(),
            Entry {
                cookie,
                updated_at: now_ms(),
            },
        );
    })?;
    Ok(json!({"ok":true,"platform":platform.key(),"loggedIn":true,"cookieCount":count}))
}

pub fn validate_header(value: &str) -> Result<()> {
    ensure!(
        value.len() <= MAX_HEADER && value.bytes().all(|byte| (32..127).contains(&byte)),
        "Invalid Cookie header"
    );
    Ok(())
}

fn normalize(platform: Platform, value: &Value) -> Result<(String, usize)> {
    let mut pairs = Vec::new();
    let mut add = |name: &str, value: &str| -> Result<()> {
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
    let now = now_ms() / 1000;
    if let Some(entries) = value.as_array() {
        let mut total_len = 0usize;
        for entry in entries {
            if entry.get("domain").is_some_and(|domain| {
                !domain
                    .as_str()
                    .is_some_and(|domain| platform.owns_domain(domain))
            }) || entry["expirationDate"]
                .as_f64()
                .is_some_and(|expiry| expiry > 0.0 && expiry <= now as f64)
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
            if add(name, val).is_ok() {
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
                if platform.owns_domain(fields[0]) && (expiry == 0 || expiry > now) {
                    add(fields[5], fields[6])?;
                }
            }
        } else {
            validate_header(text)?;
            let text = if text.len() >= 7 && text[..7].eq_ignore_ascii_case("cookie:") {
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
                add(name, value)?;
            }
        }
    }
    ensure!(!pairs.is_empty(), "No valid cookies for this platform");
    let header = pairs.join("; ");
    validate_header(&header)?;
    Ok((header, pairs.len()))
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
        assert!(normalize(platform, &json!("a=b\r\nX=bad")).is_err());
    }
}
