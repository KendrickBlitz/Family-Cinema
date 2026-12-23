use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Result, anyhow, ensure};
use futures_util::TryStreamExt;
use reqwest::{
    Client, Url,
    header::{COOKIE, REFERER},
};
use serde_json::{Value, json};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Mutex,
    time::timeout,
};
use tokio_util::io::StreamReader;

use crate::{
    relay::http_url,
    sys::cookies::{self, Platform},
};

pub(crate) mod native;
pub(crate) mod discovery;

const BILI_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const YTDLP_RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YTDLP_DOWNLOAD_ERROR: &str =
    "无法下载 yt-dlp.exe，请检查网络或 GitHub 访问权限后重试，也可使用离线完整包。";
static YTDLP_DOWNLOAD: Mutex<()> = Mutex::const_new(());

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

fn quality_name(qn: u64) -> Option<&'static str> {
    match qn {
        120 => Some("4K"),
        116 => Some("1080p60"),
        112 => Some("1080p+"),
        80 => Some("1080p"),
        64 => Some("720p"),
        32 => Some("480p"),
        16 => Some("360p"),
        _ => None,
    }
}
fn detect_proto(url: &str, ext: &str) -> &'static str {
    let path = Url::parse(url)
        .map(|parsed| parsed.path().to_ascii_lowercase())
        .unwrap_or_else(|_| {
            url.split(['?', '#'])
                .next()
                .unwrap_or(url)
                .to_ascii_lowercase()
        });
    let ext = ext.to_ascii_lowercase();
    for (suffix, name) in [("m3u8", "hls"), ("flv", "flv"), ("mp4", "mp4")] {
        if path.ends_with(&format!(".{suffix}")) || suffix == ext {
            return name;
        }
    }
    "other"
}

pub(crate) fn room_input(raw: &str) -> Result<Url> {
    let raw = raw.trim();
    if let Some((key, id)) = raw.split_once(':') {
        let key = if key.eq_ignore_ascii_case("bili") {
            "bilibili".into()
        } else {
            key.to_ascii_lowercase()
        };
        if matches!(
            key.as_str(),
            "bilibili" | "huya" | "douyu" | "douyin" | "twitch"
        ) {
            ensure!(
                !id.is_empty()
                    && id.len() <= 100
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')),
                "Invalid room shortcut"
            );
            ensure!(
                key != "bilibili" || id.bytes().all(|byte| byte.is_ascii_digit()),
                "Invalid Bilibili room ID"
            );
            return http_url(&format!("{}/{id}", Platform::parse(&key)?.origin()));
        }
    }
    http_url(raw)
}

pub(crate) fn room_segment(url: &Url) -> Option<String> {
    let mut parts = url.path_segments()?.filter(|part| !part.is_empty());
    match parts.next()? {
        "topic" => url
            .query_pairs()
            .find(|(key, value)| key == "rid" && !value.trim().is_empty())
            .map(|(_, value)| value.trim().to_owned())
            .or_else(|| parts.next_back().map(str::to_owned)),
        first => Some(first.to_owned()),
    }
}

pub async fn resolve(client: &Client, raw: &str, cookie: &str) -> Result<Value> {
    resolve_inner(client, raw, Some(cookie), false).await
}

pub async fn resolve_local(client: &Client, raw: &str, cookie: Option<&str>) -> Result<Value> {
    resolve_inner(client, raw, cookie, true).await
}

async fn resolve_inner(
    client: &Client,
    raw: &str,
    explicit: Option<&str>,
    local: bool,
) -> Result<Value> {
    let original = room_input(raw).context("Invalid live room or HTTP(S) URL")?;
    let raw = original.as_str();
    let platform = original.host_str().and_then(Platform::detect);
    let name = original
        .path_segments()
        .and_then(|mut parts| parts.next_back())
        .unwrap_or("");
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if ["m3u8", "flv", "ts", "mp4", "webm", "mp3", "aac"].contains(&ext.as_str()) {
        let proto = detect_proto(raw, &ext);
        let title = percent_encoding::percent_decode_str(name)
            .decode_utf8_lossy()
            .into_owned();
        let result = json!({"platform":"Direct Stream","title":title,"isLive":matches!(proto,"hls"|"flv"),
            "options":[{"id":"direct_0","label":format!("直链原画 ({})", proto.to_ascii_uppercase()),"qualityLabel":"Source","url":raw,"protocol":proto}]});
        return Ok(decorate(result, &original, None));
    }
    if let Some(cookie) = explicit {
        cookies::validate_header(cookie)?;
    }
    let saved = if local && explicit.is_none() {
        platform.map(cookies::get).transpose()?.flatten()
    } else {
        None
    };
    let cookie = explicit.or(saved.as_deref()).unwrap_or("").trim();
    let mut native_error = None;
    if let Some(platform) = platform
        .filter(|platform| matches!(platform.key(), "bilibili" | "huya" | "douyu" | "douyin"))
    {
        match timeout(Duration::from_secs(18), async {
            if platform.key() == "bilibili" {
                bilibili(client, &original, cookie).await
            } else {
                native::resolve(client, platform, &original, cookie).await
            }
        })
        .await
        {
            Ok(Ok(value)) => return Ok(decorate(value, &original, Some(platform))),
            Ok(Err(error)) => native_error = Some(error),
            Err(_) => native_error = Some(anyhow!("Native platform resolver timed out")),
        }
    }
    let exe = std::env::current_exe()?;
    let binary = if platform.is_some_and(|platform| platform.key() == "bilibili") {
        crate::find_ytdlp(&exe, ytdlp_cache().as_deref())
            .context("Bilibili native resolution failed and yt-dlp is not installed")?
    } else {
        ensure_ytdlp(&exe).await?
    };
    let fallback_url = if original.host_str() == Some("youtu.be") {
        room_segment(&original)
            .filter(|id| {
                id.bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
            .and_then(|id| http_url(&format!("https://www.youtube.com/watch?v={id}")).ok())
    } else {
        None
    };
    let target = fallback_url.as_ref().unwrap_or(&original);
    let fallback_cookie =
        if saved.is_some() && !platform.is_some_and(|platform| platform.permits_cookie(target)) {
            ""
        } else {
            cookie
        };
    let result = ytdlp(binary, target.as_str(), fallback_cookie).await;
    if let (Err(error), Some(cause)) = (&result, native_error) {
        return Err(anyhow!(
            "原生解析失败（{cause}），备用 yt-dlp 解析也失败（{error}）"
        ));
    }
    Ok(decorate(result?, &original, platform))
}

fn decorate(mut result: Value, original: &Url, platform: Option<Platform>) -> Value {
    result["originalUrl"] = json!(original.as_str());
    result["platformKey"] = json!(platform.map_or("direct", Platform::key));
    if result["roomId"].is_null()
        || platform.is_some_and(|platform| platform.key() == "twitch" && original.path() != "/")
    {
        let id = match platform.map(Platform::key) {
            Some("youtube") if original.path() == "/watch" => original
                .query_pairs()
                .find(|(key, _)| key == "v")
                .map(|(_, value)| value.into_owned()),
            Some(_) => room_segment(original),
            None => None,
        };
        result["roomId"] = json!(id);
    }
    let referer = nonempty(&result["referer"])
        .map(str::to_owned)
        .unwrap_or_else(|| original.origin().ascii_serialization() + "/");
    result["referer"] = json!(referer);
    if let Some(options) = result["options"].as_array_mut() {
        for option in options {
            if option["referer"].is_null() {
                option["referer"] = json!(referer);
            }
            if option["qualityLabel"].is_null() {
                option["qualityLabel"] = option["label"].clone();
            }
            if option["lineName"].is_null() {
                option["lineName"] = json!("主线");
            }
        }
    }
    result
}

fn ytdlp_cache() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .filter(|dir| !dir.is_empty())
        .map(|dir| PathBuf::from(dir).join("SyncStage3D/bin/yt-dlp.exe"))
}

async fn ensure_ytdlp(exe: &Path) -> Result<PathBuf> {
    let cache = ytdlp_cache();
    if let Some(binary) = crate::find_ytdlp(exe, cache.as_deref()) {
        return Ok(binary);
    }

    let download = YTDLP_DOWNLOAD.lock().await;
    if let Some(binary) = crate::find_ytdlp(exe, cache.as_deref()) {
        return Ok(binary);
    }
    let cache = cache.context(YTDLP_DOWNLOAD_ERROR)?;
    // Keep the lock through publication even if the original resolver is cancelled.
    tokio::spawn(async move {
        let _download = download;
        download_ytdlp(&cache).await.context(YTDLP_DOWNLOAD_ERROR)?;
        Ok(cache)
    })
    .await
    .context(YTDLP_DOWNLOAD_ERROR)?
}

async fn download_ytdlp(path: &Path) -> Result<()> {
    let url = std::env::var("SYNCSTAGE_YTDLP_DOWNLOAD_URL")
        .ok()
        .filter(|url| !url.is_empty())
        .unwrap_or_else(|| YTDLP_RELEASE.to_owned());
    // GitHub redirects release downloads to its asset CDN.
    let response = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()?
        .get(http_url(&url)?)
        .send()
        .await?
        .error_for_status()?;
    let mut body = StreamReader::new(response.bytes_stream().map_err(std::io::Error::other));
    let mut signature = [0; 2];
    body.read_exact(&mut signature).await?;
    ensure!(signature == *b"MZ", "Invalid yt-dlp.exe PE signature");

    fs::create_dir_all(path.parent().context("Missing yt-dlp cache directory")?).await?;
    let temp = path.with_extension("exe.tmp");
    let result = async {
        let mut file = fs::File::create(&temp).await?;
        file.write_all(&signature).await?;
        tokio::io::copy(&mut body, &mut file).await?;
        file.flush().await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&temp, path).await?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&temp).await;
    }
    result
}

pub(crate) async fn api(
    client: &Client,
    url: String,
    referer: &str,
    cookie: &str,
) -> Result<Value> {
    let mut request = client
        .get(url)
        .header(REFERER, referer)
        .header("User-Agent", BILI_USER_AGENT);
    if !cookie.is_empty() {
        request = request.header(COOKIE, cookie);
    }
    let v: Value = request.send().await?.error_for_status()?.json().await?;
    ensure!(v["code"] == 0, "Bilibili API error");
    Ok(v["data"].clone())
}

fn bili_login_response(status: reqwest::StatusCode, data: &Value) -> Option<bool> {
    // A redirect, network sign-in page or rate limit cannot prove sign-out.
    if status != reqwest::StatusCode::OK {
        return None;
    }
    match data["code"].as_i64()? {
        0 => data["data"]["isLogin"].as_bool(),
        -101 => Some(false),
        _ => None,
    }
}

// Only an explicit response from the platform confirms a session. A network
// error is not a logout. Never return account metadata or a request URL.
pub(crate) async fn bili_session(client: &Client, cookie: &str) -> Option<bool> {
    if !cookie.split(';').any(|pair| {
        pair.trim().strip_prefix("SESSDATA=").is_some_and(|v| !v.trim().is_empty())
    }) {
        return Some(false);
    }
    let response = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header(REFERER, "https://www.bilibili.com/")
        .header("User-Agent", BILI_USER_AGENT)
        .header(COOKIE, cookie)
        .timeout(Duration::from_secs(5))
        .send().await.ok()?;
    bili_login_response(response.status(), &response.json().await.ok()?)
}

async fn bilibili(client: &Client, original: &Url, cookie: &str) -> Result<Value> {
    let mut url = original.clone();
    for _ in 0..4 {
        if url.host_str() != Some("b23.tv") {
            break;
        }
        let response = client.get(url.clone()).send().await?;
        ensure!(response.status().is_redirection(), "Invalid short link");
        url = http_url(
            url.join(
                response
                    .headers()
                    .get("location")
                    .context("Missing redirect")?
                    .to_str()?,
            )?
            .as_str(),
        )?;
    }
    if url.host_str() == Some("live.bilibili.com") {
        let id = url
            .path_segments()
            .into_iter()
            .flatten()
            .find(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            .context("Missing room ID")?;
        return live(client, id, cookie).await;
    }
    ensure!(
        matches!(
            url.host_str(),
            Some("www.bilibili.com" | "bilibili.com" | "m.bilibili.com")
        ),
        "Other platform"
    );
    let id = url
        .path()
        .strip_prefix("/video/")
        .and_then(|p| p.split('/').next())
        .context("Missing video ID")?;
    let query = if id.starts_with("BV") && id.bytes().all(|c| c.is_ascii_alphanumeric()) {
        format!("bvid={id}")
    } else {
        format!(
            "aid={}",
            id.strip_prefix("av")
                .context("Invalid video ID")?
                .parse::<u64>()?
        )
    };
    let referer = format!("https://www.bilibili.com/video/{id}");
    let view = api(
        client,
        format!("https://api.bilibili.com/x/web-interface/view?{query}"),
        &referer,
        cookie,
    )
    .await?;
    let page = url
        .query_pairs()
        .find(|(key, _)| key == "p")
        .and_then(|(_, s)| s.parse::<u64>().ok())
        .unwrap_or(1)
        .max(1);
    let part = list(&view["pages"])
        .iter()
        .find(|p| p["page"] == page)
        .or(list(&view["pages"]).first());
    let cid = part
        .and_then(|p| p["cid"].as_u64())
        .or(view["cid"].as_u64())
        .context("Missing cid")?;
    let bvid = nonempty(&view["bvid"])
        .or_else(|| id.starts_with("BV").then_some(id))
        .unwrap_or("");
    let query = if bvid.is_empty() {
        query
    } else {
        format!("bvid={bvid}")
    };
    let base = format!("https://api.bilibili.com/x/player/playurl?{query}&cid={cid}");
    let (mux, dash) = tokio::join!(
        api(
            client,
            format!("{base}&fnval=1&qn=80&platform=html5&high_quality=1"),
            &referer,
            cookie
        ),
        api(client, format!("{base}&fnval=144&fourk=1&qn=120"), &referer, cookie)
    );
    let mut options = Vec::new();
    if let Ok(mux) = mux
        && let Some(url) = cdn(client, &referer, &mux["durl"][0], "url", "backup_url").await
    {
        let qn = mux["quality"].as_u64().filter(|&n| n != 0).unwrap_or(64);
        let quality = quality_name(qn)
            .map(str::to_owned)
            .unwrap_or_else(|| qn.to_string());
        let height = if qn >= 80 {
            1080
        } else if qn >= 64 {
            720
        } else {
            480
        };
        options.push(json!({"id":format!("bili_muxed_{qn}"),"label":format!("{quality} · 音画合一直出 (MP4 · 推荐)"),
            "url":url,"referer":referer,"protocol":"mp4","height":height,"userAgent":BILI_USER_AGENT}));
    }
    if let Ok(data) = dash {
        let dash = &data["dash"];
        let audio = list(&dash["audio"])
            .iter()
            .max_by_key(|a| a["bandwidth"].as_u64());
        if let Some(audio) = audio
            && let Some(audio) = cdn(client, &referer, audio, "baseUrl", "backupUrl").await
        {
            let mut videos = list(&dash["video"]).to_vec();
            videos.sort_by_key(|v| {
                std::cmp::Reverse(
                    v["height"].as_u64().unwrap_or_default().saturating_mul(10)
                        + if string(&v["codecs"]).starts_with("avc") {
                            500
                        } else {
                            0
                        },
                )
            });
            videos.truncate(8 - options.len());
            let probes = videos
                .iter()
                .map(|v| cdn(client, &referer, v, "baseUrl", "backupUrl"));
            let urls = futures_util::future::join_all(probes).await;
            let mut seen = HashSet::new();
            for (v, url) in videos.iter().zip(urls) {
                if let Some(url) = url.filter(|url| seen.insert(url.clone())) {
                    let name = string(&v["codecs"]);
                    let codec = if name.starts_with("avc") {
                        "H264"
                    } else if name.starts_with("hev") || name.starts_with("hvc") {
                        "HEVC"
                    } else {
                        "AV1"
                    };
                    let quality = v["id"]
                        .as_u64()
                        .and_then(quality_name)
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("{}p", v["height"].as_u64().unwrap_or(720)));
                    let bitrate = v["bandwidth"]
                        .as_f64()
                        .filter(|&v| v != 0.)
                        .map_or_else(String::new, |value| {
                            format!(" · {:.1}Mbps", value / 1_000_000.)
                        });
                    let mut option = json!({"id":format!("bili_dash_{}_{codec}",v.get("id").map_or_else(|| "undefined".into(), Value::to_string)),
                        "label":format!("{quality} [官方双轨] ({codec}){bitrate}"), "url":url,
                        "audioUrl":audio,"protocol":"mp4","referer":referer,"userAgent":BILI_USER_AGENT});
                    for key in ["width", "height"] {
                        if let Some(value) = v.get(key) {
                            option[key] = value.clone();
                        }
                    }
                    options.push(option);
                }
            }
        }
    }
    ensure!(!options.is_empty(), "No Bilibili streams");
    let title = if let Some(part) = part
        .filter(|_| page > 1)
        .and_then(|part| nonempty(&part["part"]))
    {
        format!(
            "{} - P{page} {part}",
            nonempty(&view["title"]).unwrap_or("B站视频")
        )
    } else {
        nonempty(&view["title"])
            .map(str::to_owned)
            .unwrap_or_else(|| format!("B站视频 {bvid}"))
    };
    let mut result = json!({"platform":"Bilibili Video","title":title,"isLive":false,"referer":referer,"options":options});
    if let Some(author) = view["owner"].get("name") {
        result["author"] = author.clone();
    }
    Ok(result)
}

async fn cdn(
    client: &Client,
    referer: &str,
    item: &Value,
    base: &str,
    backups: &str,
) -> Option<String> {
    let mut urls: Vec<_> = list(&item[backups])
        .iter()
        .filter_map(Value::as_str)
        .chain(item[base].as_str())
        .filter_map(|s| http_url(s).ok())
        .collect();
    urls.sort_by_key(|u| {
        u.port().is_some()
            || ["mcdn.", "mountaintoys.", "szbdyd."]
                .iter()
                .any(|part| u.host_str().unwrap_or("").contains(part))
    });
    let origin = Url::parse(referer).ok()?.origin().ascii_serialization();
    for url in urls {
        // A syntactically valid CDN backup can return 403 on this network.
        // Probe with the same Referer, Origin and range semantics as the player.
        let response = client
            .get(url.clone())
            .header(REFERER, referer)
            .header("Origin", &origin)
            .header("Range", "bytes=0-0")
            .timeout(Duration::from_secs(2))
            .send()
            .await;
        if response.is_ok_and(|r| r.status().is_success() && anonymous_cdn(r.headers())) {
            return Some(url.into());
        }
    }
    None
}

// Some Bilibili nodes return 206 but require the Bilibili website as the
// credentialed origin. The relay preserves that policy, so try another CDN.
fn anonymous_cdn(headers: &reqwest::header::HeaderMap) -> bool {
    use reqwest::header::{ACCESS_CONTROL_ALLOW_CREDENTIALS, ACCESS_CONTROL_ALLOW_ORIGIN};
    !headers
        .get_all(ACCESS_CONTROL_ALLOW_CREDENTIALS)
        .iter()
        .any(|value| value.as_bytes().eq_ignore_ascii_case(b"true"))
        || headers
            .get(ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_some_and(|v| matches!(v.as_bytes(), b"*" | b"null"))
}

async fn live(client: &Client, id: &str, cookie: &str) -> Result<Value> {
    let info = api(
        client,
        format!("https://api.live.bilibili.com/room/v1/Room/get_info?room_id={id}"),
        &format!("https://live.bilibili.com/{id}"),
        cookie,
    )
    .await?;
    let room = info["room_id"].as_u64().context("Missing room ID")?;
    let referer = format!("https://live.bilibili.com/{room}");
    let title = nonempty(&info["title"])
        .map(str::to_owned)
        .unwrap_or_else(|| format!("B站直播间 {room}"));
    let mut result = json!({"platform":"Bilibili Live","roomId":room.to_string(),"title":title,"author":info["uname"],"referer":referer,"isLive":info["live_status"] == 1,"options":[]});
    if info["live_status"] != 1 {
        result["warning"] = json!("该 B 站直播间当前未开播");
        return Ok(result);
    }
    let request = |qn: u64| {
        api(
            client,
            format!(
                "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id={room}&protocol=0,1&format=0,1,2&codec=0,1&qn={qn}&platform=web&ptype=8"
            ),
            &referer,
            cookie,
        )
    };
    let data = request(10000).await?;
    let play = &data["playurl_info"]["playurl"];
    let mut accepted = HashSet::new();
    for stream in list(&play["stream"]) {
        for format in list(&stream["format"]) {
            for codec in list(&format["codec"]) {
                accepted.extend(list(&codec["accept_qn"]).iter().filter_map(Value::as_u64));
            }
        }
    }
    if !cookie.is_empty() {
        accepted.extend([80, 150, 250, 400, 401, 800, 10000, 20000, 30000]);
    }
    accepted.remove(&10000);
    let mut accepted: Vec<_> = accepted.into_iter().collect();
    accepted.sort_unstable_by(|left, right| right.cmp(left));
    accepted.truncate(16);
    let extra = futures_util::future::join_all(
        accepted
            .into_iter()
            .map(|qn| timeout(Duration::from_secs(6), request(qn))),
    )
    .await;
    let mut options = Vec::new();
    let mut seen = HashSet::new();
    for item in
        std::iter::once(data).chain(extra.into_iter().filter_map(|response| response.ok()?.ok()))
    {
        let play = &item["playurl_info"]["playurl"];
        for stream in list(&play["stream"]) {
            for fmt in list(&stream["format"]) {
                for codec in list(&fmt["codec"]) {
                    let name = nonempty(&codec["codec_name"])
                        .unwrap_or("avc")
                        .to_ascii_uppercase();
                    let format = nonempty(&fmt["format_name"])
                        .or_else(|| nonempty(&stream["protocol_name"]))
                        .unwrap_or("stream")
                        .to_ascii_uppercase();
                    let qn = &codec["current_qn"];
                    let quality = list(&play["g_qn_desc"])
                        .iter()
                        .find(|x| x["qn"] == *qn)
                        .and_then(|x| nonempty(&x["desc"]))
                        .or(match qn.as_u64() {
                            Some(30000) => Some("杜比"),
                            Some(20000 | 800) => Some("4K"),
                            Some(10000) => Some("原画"),
                            Some(401) => Some("杜比"),
                            Some(400) => Some("1080p60"),
                            Some(250) => Some("1080p+"),
                            Some(150) => Some("1080p"),
                            Some(80) => Some("720p"),
                            _ => None,
                        })
                        .map(str::to_owned)
                        .unwrap_or_else(|| {
                            format!(
                                "QN {}",
                                qn.as_u64()
                                    .filter(|&n| n != 0)
                                    .map(|n| n.to_string())
                                    .unwrap_or_default()
                            )
                        });
                    for (idx, line) in list(&codec["url_info"]).iter().enumerate() {
                        let url = format!(
                            "{}{}{}",
                            string(&line["host"]),
                            string(&codec["base_url"]),
                            string(&line["extra"])
                        );
                        if http_url(&url).is_err() || !seen.insert(url.clone()) {
                            continue;
                        }
                        let proto = if stream["protocol_name"] == "http_hls" {
                            "hls"
                        } else {
                            detect_proto(&url, string(&fmt["format_name"]))
                        };
                        let line_name = if idx == 0 {
                            "主线".into()
                        } else {
                            format!("备线 {idx}")
                        };
                        options.push(json!({"id":format!("bili_{}_{format}_{name}_{}", qn.as_u64().unwrap_or_default(), options.len()),"url":url,
                        "protocol":proto,"referer":referer,"userAgent":BILI_USER_AGENT,
                        "label":format!("{quality} · {format}/{name} · {line_name}"),"qualityLabel":quality,"lineName":line_name}));
                    }
                }
            }
        }
    }
    ensure!(!options.is_empty(), "No live streams");
    options.sort_by_key(|o| {
        let protocol = match string(&o["protocol"]) {
            "hls" => 20,
            "flv" => 10,
            _ => 0,
        };
        std::cmp::Reverse(
            protocol
                + if string(&o["label"]).contains("AVC") {
                    5
                } else {
                    0
                },
        )
    });
    result["options"] = json!(options);
    Ok(result)
}

async fn ytdlp(binary: PathBuf, url: &str, cookie: &str) -> Result<Value> {
    let mut cmd = Command::new(binary);
    cmd.args([
        "--ignore-config",
        "--dump-single-json",
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
    ]);
    if !cookie.is_empty() {
        cmd.args(["--config-locations", "-"]);
    }
    let mut child = cmd
        .arg("--")
        .arg(url)
        .kill_on_drop(true)
        .creation_flags(0x08000000)
        .stdin(if cookie.is_empty() {
            Stdio::null()
        } else {
            Stdio::piped()
        })
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .context("Unable to start yt-dlp.exe")?;
    let data = timeout(Duration::from_secs(22), async {
        if let Some(mut stdin) = child.stdin.take() {
            let cookie = cookie.replace('\'', "'\"'\"'");
            stdin
                .write_all(format!("--add-header 'Cookie: {cookie}'\n").as_bytes())
                .await?;
            stdin.shutdown().await?;
        }
        let mut output = Vec::new();
        const LIMIT: u64 = 12 * 1024 * 1024;
        child
            .stdout
            .take()
            .context("Missing yt-dlp output")?
            .take(LIMIT + 1)
            .read_to_end(&mut output)
            .await?;
        ensure!(output.len() <= LIMIT as usize, "yt-dlp output too large");
        ensure!(
            child.wait().await?.success(),
            "yt-dlp could not resolve this URL"
        );
        Ok::<_, anyhow::Error>(output)
    })
    .await
    .map_err(|_| anyhow!("yt-dlp timed out"))??;
    formats(&serde_json::from_slice(&data)?, url)
}

fn formats(data: &Value, original: &str) -> Result<Value> {
    let fmts = list(&data["formats"]);
    let valid = |v: &Value| v["url"].as_str().is_some_and(|s| http_url(s).is_ok());
    let audio_score = |f: &Value| {
        let aac = f["ext"] == "m4a" || string(&f["acodec"]).to_ascii_lowercase().contains("mp4a");
        f["tbr"].as_f64().unwrap_or_default() + if aac { 1000. } else { 0. }
    };
    let best_audio = fmts
        .iter()
        .filter(|f| {
            valid(f)
                && f["vcodec"] == "none"
                && nonempty(&f["acodec"]).is_some_and(|codec| codec != "none")
        })
        .reduce(|best, f| {
            if audio_score(f) > audio_score(best) {
                f
            } else {
                best
            }
        });

    let default_ref = header_referer(data).unwrap_or(original);
    let default_ua = nonempty(&data["http_headers"]["User-Agent"]);
    let mut options = Vec::new();
    let mut seen = HashSet::new();
    for f in fmts.iter().filter(|f| valid(f)) {
        let url = string(&f["url"]);
        if (f["vcodec"] == "none" && f["acodec"] == "none") || !seen.insert(url) {
            continue;
        }
        let proto = detect_proto(url, string(&f["ext"]));
        let audio_only = f["vcodec"] == "none";
        let video_only =
            f["acodec"] == "none" && nonempty(&f["vcodec"]).is_some_and(|codec| codec != "none");
        let paired = if video_only { best_audio } else { None };
        let codec = string(&f["vcodec"]).to_ascii_lowercase();
        let h264 = codec.starts_with("avc") || codec.contains("h264");
        let codec_tag = if h264 {
            " · H264"
        } else if codec.starts_with("hev") || codec.starts_with("hvc") {
            " · HEVC"
        } else if codec.starts_with("av01") {
            " · AV1"
        } else {
            ""
        };
        let tag = if audio_only {
            " [仅音频]"
        } else if paired.is_some() {
            " [音画双轨]"
        } else if video_only {
            " [无声纯画面]"
        } else {
            ""
        };
        let height = f["height"].as_f64().filter(|&h| h != 0.);
        let label = if let Some(height) = height {
            let fps = f["fps"]
                .as_f64()
                .filter(|&fps| fps >= 50.)
                .map(|fps| fps.round().to_string())
                .unwrap_or_default();
            format!("{height}p{fps}")
        } else {
            nonempty(&f["format_note"])
                .or_else(|| nonempty(&f["format_id"]))
                .unwrap_or("默认")
                .into()
        };
        let tbr = f["tbr"].as_f64().filter(|&v| v != 0.);
        let bitrate = tbr.map_or_else(String::new, |v| format!(" · {:.1}Mbps", v / 1000.));
        let container = nonempty(&f["ext"]).unwrap_or(proto).to_ascii_uppercase();
        let id = nonempty(&f["format_id"])
            .map(str::to_owned)
            .unwrap_or_else(|| format!("fmt_{}", options.len()));
        let mut option = json!({"id":id,"label":format!("{label}{tag} ({container}{codec_tag}){bitrate}"),
            "url":url,"protocol":proto,"referer":header_referer(f).unwrap_or(default_ref),"qualityLabel":label});
        for key in ["width", "height", "fps"] {
            if let Some(value) = f.get(key) {
                option[key] = value.clone();
            }
        }
        if let Some(v) = tbr {
            option["tbrKbps"] = json!((v + 0.5).floor());
        }
        if let Some(ua) = nonempty(&f["http_headers"]["User-Agent"]).or(default_ua) {
            option["userAgent"] = json!(ua);
        }
        if let Some(audio) = paired {
            option["audioUrl"] = audio["url"].clone();
        }
        let score = if audio_only {
            -10_000.
        } else if !video_only || paired.is_some() {
            20_000.
        } else {
            -5000.
        };
        let score = score
            + if !audio_only && !video_only { 500. } else { 0. }
            + if h264 { 350. } else { 0. }
            + height.unwrap_or_default() * 10.
            + tbr.unwrap_or_default() / 100.;
        options.push((score, option));
    }
    options.sort_by(|(a, _), (b, _)| b.total_cmp(a));
    let mut options: Vec<_> = options.into_iter().take(15).map(|(_, opt)| opt).collect();
    if options.is_empty() && valid(data) {
        let mut option = json!({"id":"best","label":"最佳可用画质","url":data["url"],
            "protocol":detect_proto(string(&data["url"]),""),"referer":default_ref});
        if let Some(ua) = default_ua {
            option["userAgent"] = json!(ua);
        }
        options.push(option);
    }
    let mut result = json!({
        "platform":nonempty(&data["extractor_key"]).unwrap_or("Web Stream"),
        "title":nonempty(&data["title"]).unwrap_or("在线直播/视频"),
        "isLive":data["is_live"].as_bool().unwrap_or(false),
        "originalUrl":original, "roomId":nonempty(&data["id"]), "referer":default_ref, "options":options
    });
    if let Some(author) = nonempty(&data["uploader"]).or_else(|| nonempty(&data["channel"])) {
        result["author"] = json!(author);
    }
    Ok(result)
}

fn header_referer(v: &Value) -> Option<&str> {
    nonempty(&v["http_headers"]["Referer"]).or_else(|| nonempty(&v["http_headers"]["referer"]))
}

#[cfg(test)]
mod tests {
    #[test]
    fn recognizes_only_confirmed_bili_login() {
        use reqwest::StatusCode;
        let yes = json!({"code":0,"data":{"isLogin":true}});
        let no = json!({"code":-101});
        assert_eq!(bili_login_response(StatusCode::OK, &yes), Some(true));
        assert_eq!(bili_login_response(StatusCode::OK, &no), Some(false));
        assert_eq!(bili_login_response(StatusCode::OK, &json!({"code":0,"data":{"isLogin":false}})), Some(false));
        for status in [StatusCode::FOUND, StatusCode::TOO_MANY_REQUESTS, StatusCode::BAD_GATEWAY] {
            assert_eq!(bili_login_response(status, &no), None);
            assert_eq!(bili_login_response(status, &yes), None);
        }
        for data in [json!({"code":0}), json!({"code":-412}), Value::Null] {
            assert_eq!(bili_login_response(StatusCode::OK, &data), None);
        }
    }

    #[tokio::test]
    async fn guest_cookies_do_not_make_a_login() {
        let client = Client::new();
        for cookie in ["", "guest=1", "notSESSDATA=1", "guest=1; SESSDATA="] {
            assert_eq!(bili_session(&client, cookie).await, Some(false));
        }
    }

    #[test]
    fn expands_live_room_shortcuts_and_rejects_path_injection() {
        for (input, url) in [
            ("bili:123", "https://live.bilibili.com/123"),
            ("bilibili:123", "https://live.bilibili.com/123"),
            ("huya:example_1", "https://www.huya.com/example_1"),
            ("douyu:345", "https://www.douyu.com/345"),
            ("douyin:678", "https://live.douyin.com/678"),
            ("twitch:some_channel", "https://www.twitch.tv/some_channel"),
            ("http://localhost/live.flv", "http://localhost/live.flv"),
        ] {
            assert_eq!(super::room_input(input).unwrap().as_str(), url);
        }
        for input in [
            "bilibili:test",
            "douyu:../evil",
            "huya:%2fexample",
            "twitch:foo?x=bar",
            "ftp://test/foo",
        ] {
            assert!(super::room_input(input).is_err(), "{input}");
        }
    }
    use super::*;

    #[tokio::test]
    async fn ytdlp_on_demand_download_is_atomic_and_single_flight() -> Result<()> {
        // Set process-wide lookup overrides only on an isolated test subprocess.
        const CHILD: &str = "SYNCSTAGE_YTDLP_TEST_CHILD";
        const PAYLOAD: &[u8] = b"MZ mock executable";
        if std::env::var_os(CHILD).is_some() {
            let root = PathBuf::from(std::env::var_os("APPDATA").unwrap());
            let exe = root.join("portable").join("SyncStage3D.exe");
            let cache = ytdlp_cache().unwrap();
            let bundled = exe
                .parent()
                .unwrap()
                .join("resources")
                .join("bin")
                .join("yt-dlp.exe");
            let custom = root.join("custom.exe");
            let on_path = root.join("path").join("yt-dlp.exe");
            for path in [&custom, &bundled, &cache, &on_path] {
                fs::create_dir_all(path.parent().unwrap()).await?;
                fs::write(path, b"local").await?;
            }
            for path in [custom, bundled, cache.clone(), on_path] {
                assert_eq!(ensure_ytdlp(&exe).await?, path);
                fs::remove_file(path).await?;
            }

            let error = ensure_ytdlp(&exe).await.unwrap_err();
            assert_eq!(error.to_string(), YTDLP_DOWNLOAD_ERROR);
            assert!(format!("{error:#}").contains("Invalid yt-dlp.exe PE signature"));
            assert!(!cache.exists());
            assert!(!cache.with_extension("exe.tmp").exists());

            let (first, second) = tokio::join!(ensure_ytdlp(&exe), ensure_ytdlp(&exe));
            assert_eq!(first?, cache);
            assert_eq!(second?, cache);
            assert_eq!(fs::read(&cache).await?, PAYLOAD);
            assert!(!cache.with_extension("exe.tmp").exists());
            return Ok(());
        }

        async fn accept_request(
            listener: &tokio::net::TcpListener,
        ) -> Result<tokio::io::BufReader<tokio::net::TcpStream>> {
            use tokio::io::AsyncBufReadExt;

            let (stream, _) = listener.accept().await?;
            let mut request = tokio::io::BufReader::new(stream);
            let mut line = String::new();
            request.read_line(&mut line).await?;
            assert_eq!(line, "GET /yt-dlp.exe HTTP/1.1\r\n");
            loop {
                line.clear();
                ensure!(
                    request.read_line(&mut line).await? > 0,
                    "Incomplete mock request"
                );
                if line == "\r\n" {
                    return Ok(request);
                }
            }
        }

        let root = std::env::temp_dir().join(format!("syncstage-ytdlp-{}", uuid::Uuid::new_v4()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let mut child = Command::new(std::env::current_exe()?)
            .args([
                "--exact",
                "stream_resolver::tests::ytdlp_on_demand_download_is_atomic_and_single_flight",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("APPDATA", &root)
            .env("PATH", root.join("path"))
            .env("YTDLP_PATH", root.join("custom.exe"))
            .env("NO_PROXY", "127.0.0.1")
            .env(
                "SYNCSTAGE_YTDLP_DOWNLOAD_URL",
                format!("http://{}/yt-dlp.exe", listener.local_addr()?),
            )
            .kill_on_drop(true)
            .spawn()?;
        let result = timeout(Duration::from_secs(10), async {
            let mut invalid = accept_request(&listener).await?;
            invalid
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nbad")
                .await?;
            drop(invalid);

            let mut valid = accept_request(&listener).await?;
            valid
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\nMZ mock",
                        PAYLOAD.len()
                    )
                    .as_bytes(),
                )
                .await?;
            let cache = root.join("SyncStage3D").join("bin").join("yt-dlp.exe");
            while !cache.with_extension("exe.tmp").is_file() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert!(!cache.exists(), "Download was published before completion");
            valid.write_all(&PAYLOAD[b"MZ mock".len()..]).await?;
            drop(valid);
            ensure!(
                child.wait().await?.success(),
                "yt-dlp test subprocess failed"
            );
            assert!(
                timeout(Duration::from_millis(50), listener.accept())
                    .await
                    .is_err()
            );
            Ok::<_, anyhow::Error>(())
        })
        .await;
        if child.try_wait()?.is_none() {
            child.kill().await?;
        }
        fs::remove_dir_all(root).await?;
        result?
    }

    #[test]
    fn reject_cdn_that_only_allows_bilibili_as_a_credentialed_origin() {
        use reqwest::header::*;
        let mut headers = HeaderMap::new();
        headers.insert(
            ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("https://www.bilibili.com"),
        );
        assert!(anonymous_cdn(&headers));
        headers.insert(
            ACCESS_CONTROL_ALLOW_CREDENTIALS,
            HeaderValue::from_static("true"),
        );
        assert!(!anonymous_cdn(&headers));
    }

    #[test]
    fn detect_proto_matches_url_or_extractor_extension() {
        for (url, ext, expected) in [
            ("https://cdn.test/A.M3U8?key=1", "", "hls"),
            ("https://cdn.test/play", "flv", "flv"),
            ("https://cdn.test/video.MP4", "", "mp4"),
            ("https://cdn.test/play", "m3u8", "hls"),
            ("https://cdn.test/playlist.m3u8", "mp4", "hls"),
            ("https://cdn.test/clip.webm", "", "other"),
            ("https://flv.cdn.test/video.mp4?format=.flv", "", "mp4"),
        ] {
            assert_eq!(detect_proto(url, ext), expected);
        }
        let douyu_topic = Url::parse("https://www.douyu.com/topic/CS2Major?rid=6657").unwrap();
        assert_eq!(room_segment(&douyu_topic).as_deref(), Some("6657"));
    }
}
