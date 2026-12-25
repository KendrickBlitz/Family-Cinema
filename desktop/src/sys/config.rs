use anyhow::{Context, Result, ensure};
use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tokio::{net::TcpStream, task::JoinSet, time::timeout};
use windows::Win32::{
    Foundation::ERROR_BUFFER_OVERFLOW, NetworkManagement::IpHelper::*, Security::Cryptography::*,
};

static CONFIG_LOCK: Mutex<()> = Mutex::new(());
static PUBLIC_IP: Mutex<String> = Mutex::new(String::new());

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub port: u16,
    pub host_password: String,
    pub movies_dir: String,
    pub deploy_mode: String,
    pub public_mode: bool,
    pub custom_public_host: String,
    pub data_dir: PathBuf,
    pub jwt_secret: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
}

pub(super) fn random_hex(size: usize) -> Result<String> {
    let mut bytes = vec![0; size];
    unsafe {
        BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).ok()?;
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn load(opts: &Value) -> Result<Config> {
    let dir = directory()?;
    let _guard = CONFIG_LOCK.lock().unwrap();
    load_from(&dir, opts)
}

pub fn directory() -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("APPDATA").context("APPDATA unavailable")?)
            .join("SyncStage3D"),
    )
}

fn load_from(dir: &Path, opts: &Value) -> Result<Config> {
    let path = dir.join("local-server-config.json");
    let data = dir.join("server-data");
    let default_movies = data.join("nas_movies");
    for folder in [&default_movies, &data.join("clips"), &data.join("sounds")] {
        fs::create_dir_all(folder)?;
    }
    let mut value: Value = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).context("Invalid local-server-config.json")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.into()),
    };
    ensure!(value.is_object(), "Invalid local-server-config.json");
    let old = value.clone();
    for key in ["hostPassword", "deployMode", "customPublicHost"] {
        if let Some(s) = opts[key].as_str()
            && (key == "customPublicHost" || !s.trim().is_empty())
        {
            value[key] = json!(s.trim());
        }
    }
    if let Some(on) = opts["publicMode"].as_bool() {
        value["publicMode"] = json!(on);
    }
    if let Some(port) = parse_port(&opts["port"]) {
        value["port"] = json!(port);
    }
    value["dataDir"] = json!(data);
    let port = parse_port(&value["port"]).unwrap_or(3001);
    value["port"] = json!(port);
    for (key, prefix, bytes) in [
        ("hostPassword", "host_", 4),
        ("jwtSecret", "", 24),
        ("livekitApiKey", "API", 8),
        ("livekitApiSecret", "", 24),
    ] {
        if value[key].as_str().unwrap_or_default().is_empty() {
            value[key] = json!(format!("{prefix}{}", random_hex(bytes)?));
        }
    }
    if let Some(folder) = opts["moviesDir"].as_str().filter(|p| Path::new(p).is_dir()) {
        value["moviesDir"] = json!(folder);
    } else if !value["moviesDir"]
        .as_str()
        .is_some_and(|p| Path::new(p).is_dir())
    {
        value["moviesDir"] = json!(default_movies);
    }
    if value["deployMode"].as_str().unwrap_or_default().is_empty() {
        value["deployMode"] = json!("home_hybrid");
    }
    if !value["publicMode"].is_boolean() {
        value["publicMode"] = json!(false);
    }
    if !value["customPublicHost"].is_string() {
        value["customPublicHost"] = json!("");
    }
    let config = serde_json::from_value(value.clone())?;
    if old != value {
        let temp = path.with_extension("json.tmp");
        fs::write(&temp, serde_json::to_vec_pretty(&value)?)?;
        fs::rename(temp, path)?;
    }
    Ok(config)
}

fn parse_port(value: &Value) -> Option<u16> {
    value
        .as_u64()
        .and_then(|n| u16::try_from(n).ok())
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| *n != 0)
}

pub(crate) fn lan_ips() -> Vec<Ipv4Addr> {
    let mut ranked = Vec::new();
    let mut size = 0;
    // The linked lists returned by IP Helper point into this single aligned allocation.
    unsafe {
        let mut code = GetAdaptersInfo(None, &mut size);
        while code == ERROR_BUFFER_OVERFLOW.0 {
            let mut buffer = vec![
                IP_ADAPTER_INFO::default();
                (size as usize).div_ceil(size_of::<IP_ADAPTER_INFO>())
            ];
            let mut adapter = buffer.as_mut_ptr();
            code = GetAdaptersInfo(Some(adapter), &mut size);
            if code != 0 {
                continue;
            }
            while let Some(info) = adapter.as_ref() {
                let name = std::ffi::CStr::from_ptr(info.Description.as_ptr())
                    .to_string_lossy()
                    .to_ascii_lowercase();
                let virtual_adapter = [
                    "virtual",
                    "wsl",
                    "docker",
                    "vmware",
                    "clash",
                    "mihomo",
                    "sing-box",
                    "tun",
                    "tap",
                    "tailscale",
                    "zerotier",
                    "hyper-v",
                ]
                .iter()
                .any(|s| name.contains(s));
                let mut addr: *const IP_ADDR_STRING = &info.IpAddressList;
                while let Some(item) = addr.as_ref() {
                    let text = std::ffi::CStr::from_ptr(item.IpAddress.String.as_ptr());
                    if let Some(ip) = text.to_str().ok().and_then(|s| s.parse::<Ipv4Addr>().ok())
                        && !ip.is_unspecified()
                        && !ip.is_loopback()
                        && !ip.is_link_local()
                        && !ip.octets().starts_with(&[198, 18])
                    {
                        let priority = if virtual_adapter || !ip.is_private() {
                            2
                        } else if ip.octets().starts_with(&[192, 168]) {
                            0
                        } else {
                            1
                        };
                        ranked.push((priority, ip));
                    }
                    addr = item.Next;
                }
                adapter = info.Next;
            }
        }
    }
    ranked.sort_by_key(|(priority, _)| *priority);
    let mut seen = HashSet::new();
    let mut ips: Vec<_> = ranked
        .into_iter()
        .map(|(_, ip)| ip)
        .filter(|ip| seen.insert(*ip))
        .collect();
    if ips.is_empty() {
        ips.push(Ipv4Addr::LOCALHOST);
    }
    ips
}

pub fn is_valid_public_ipv4(input: &str) -> bool {
    let Ok(ip) = input.trim().parse::<Ipv4Addr>() else {
        return false;
    };
    let [a, b, _, _] = ip.octets();
    !ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && a != 0
        && a < 224
        && !(a == 100 && (64..=127).contains(&b))
        && !(a == 198 && matches!(b, 18 | 19))
}

async fn small_get(
    client: &Client,
    url: &str,
    deadline: Duration,
    limit: usize,
) -> Result<Vec<u8>> {
    let mut response = client
        .get(url)
        .timeout(deadline)
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= limit,
            "Probe response too large"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn detect_public_ip(client: &Client) -> String {
    let mut probes = JoinSet::new();
    for url in [
        "https://api.ipify.org",
        "https://ipv4.icanhazip.com",
        "https://ifconfig.me/ip",
        "http://members.3322.org/dyndns/getip",
    ] {
        let client = client.clone();
        probes.spawn(async move {
            let body = small_get(&client, url, Duration::from_millis(3500), 1024)
                .await
                .ok()?;
            let ip = std::str::from_utf8(&body).ok()?.split_whitespace().next()?;
            is_valid_public_ipv4(ip).then(|| ip.to_owned())
        });
    }
    while let Some(result) = probes.join_next().await {
        if let Ok(Some(ip)) = result {
            *PUBLIC_IP.lock().unwrap() = ip.clone();
            return ip;
        }
    }
    PUBLIC_IP.lock().unwrap().clone()
}

pub fn public_ip() -> String {
    PUBLIC_IP.lock().unwrap().clone()
}

pub async fn external(client: &Client, port: u16) -> bool {
    let health_url = format!("http://127.0.0.1:{port}/api/health");
    small_get(client, &health_url, Duration::from_millis(900), 64 * 1024)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|v| v["status"] == "ok" && v["service"] == "SyncStage-3D")
}

pub async fn livekit_open() -> bool {
    timeout(
        Duration::from_millis(350),
        TcpStream::connect((Ipv4Addr::LOCALHOST, 7880)),
    )
    .await
    .is_ok_and(|r| r.is_ok())
}

pub fn public_host(host: &str) -> Option<String> {
    let host = host.trim();
    let raw = if host.contains("://") {
        host.to_owned()
    } else {
        format!("http://{host}")
    };
    Url::parse(&raw).ok()?.host_str().map(str::to_owned)
}

pub fn status(
    cfg: &Config,
    running: bool,
    external: bool,
    livekit: bool,
    public_ip: &str,
) -> Value {
    let port = cfg.port;
    let ips = lan_ips();
    let ip = ips[0];
    let public_mode = cfg.public_mode && !external;
    let host = match cfg.custom_public_host.trim() {
        "" => public_ip,
        other => other,
    };
    let public_url = if public_mode {
        public_host(host)
            .map(|h| format!("http://{h}:{port}"))
            .unwrap_or_default()
    } else {
        String::new()
    };
    json!({
        "running":running || external, "starting":false, "external":external, "port":port,
        "localUrl":format!("http://127.0.0.1:{port}"), "lanUrl":format!("http://{ip}:{port}"), "lanIp":ip, "lanIps":ips,
        "publicMode":public_mode, "publicIp":public_ip, "customPublicHost":cfg.custom_public_host,
        "publicUrl":public_url, "upnpReport":null, "hostPassword":if external { "" } else { &cfg.host_password },
        "moviesDir":cfg.movies_dir, "deployMode":cfg.deploy_mode, "serverBundleAvailable":true,
        "livekitAvailable":crate::find_binary("livekit-server.exe").is_some(), "livekitRunning":livekit,
        "livekitNote":"", "lastError":"", "recentLogs":[]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_selection_preserves_electron_settings_and_secrets() -> Result<()> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("config-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir)?;
        let path = dir.join("local-server-config.json");
        let existing = json!({"port":"3011", "hostPassword":"preserved", "jwtSecret":"existing-jwt",
            "livekitApiKey":"existing-key", "livekitApiSecret":"existing-secret",
            "deployMode":"home_hybrid", "publicMode":true, "customPublicHost":"cinema.example",
            "extensionField":42});
        fs::write(&path, serde_json::to_vec(&existing)?)?;
        let folder = dir.join("影片");
        fs::create_dir(&folder)?;
        load_from(&dir, &json!({"moviesDir":folder}))?;
        let reloaded = load_from(&dir, &Value::Null)?;
        let persisted: Value = serde_json::from_slice(&fs::read(path)?)?;
        fs::remove_dir_all(&dir)?;
        assert_eq!(reloaded.port, 3011);
        assert_eq!(status(&reloaded, false, true, false, "")["hostPassword"], "");
        assert_eq!(status(&reloaded, true, false, false, "")["hostPassword"], "preserved");
        assert_eq!(Path::new(&reloaded.movies_dir), folder);
        for key in [
            "hostPassword",
            "jwtSecret",
            "livekitApiKey",
            "livekitApiSecret",
            "deployMode",
            "publicMode",
            "customPublicHost",
            "extensionField",
        ] {
            assert_eq!(persisted[key], existing[key], "{key}");
        }
        Ok(())
    }

    #[test]
    fn public_ips_exclude_private_cgnat_and_reserved_ranges() {
        for ip in [
            "0.1.2.3",
            "10.0.0.1",
            "127.2.3.4",
            "169.254.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "100.64.0.0",
            "100.127.255.255",
            "198.18.1.1",
            "198.19.255.255",
            "224.0.0.1",
            "255.255.255.255",
            "1.2.3.256",
            "localhost",
            "::1",
        ] {
            assert!(!is_valid_public_ipv4(ip), "{ip}");
        }
        for ip in [
            "8.8.8.8",
            " 1.1.1.1\n",
            "100.63.255.255",
            "100.128.0.0",
            "172.32.0.1",
        ] {
            assert!(is_valid_public_ipv4(ip), "{ip}");
        }
    }
}
