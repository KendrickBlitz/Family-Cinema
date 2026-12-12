use std::{
    collections::VecDeque,
    io,
    net::{IpAddr, Ipv4Addr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use crate::sys::cookies::{self, Platform, domain_matches};
use anyhow::{Context, Result, bail};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header::*},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use reqwest::{Client, Url};
use serde::Deserialize;
use tokio::net::TcpListener;
use tower_http::services::ServeDir;
use uuid::Uuid;

#[derive(Clone)]
pub struct Loopback {
    pub origin: String,
    pub media_origin: String,
    pub token: String,
    pub client: Client,
    pub update_client: Client,
    media_token: String,
    lan_media_client: Client,
    rules: Arc<Mutex<Rules>>,
    timeshift: Arc<tokio::sync::Semaphore>,
    hls_dvr: crate::hls_dvr::HlsDvrManager,
}

pub fn is_private_lan_host(host: &str) -> bool {
    let name = host.to_ascii_lowercase();
    if name == "localhost" || (name.len() > 6 && name.ends_with(".local")) {
        return true;
    }
    match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback(),
        _ => false,
    }
}

pub fn http_url(raw: &str) -> Result<Url> {
    if !raw
        .get(..7)
        .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
        && !raw
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
    {
        bail!("Expected an absolute HTTP(S) URL");
    }
    let url = Url::parse(raw)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        bail!("Expected an HTTP(S) URL without embedded credentials");
    }
    Ok(url)
}

#[derive(Default)]
struct Rules(VecDeque<(String, Url)>);

impl Rules {
    fn set(&mut self, host: String, referer: Option<Url>) {
        self.0.retain(|(name, _)| name != &host);
        if let Some(url) = referer {
            self.0.push_front((host, url));
            self.0.truncate(16);
        }
    }

    fn lookup(&mut self, host: &str) -> Option<Url> {
        let index = self
            .0
            .iter()
            .enumerate()
            .filter(|(_, (name, _))| {
                host == name || host.strip_suffix(name).is_some_and(|s| s.ends_with('.'))
            })
            .max_by_key(|(_, (name, _))| name.len())?
            .0;
        let rule = self.0.remove(index)?;
        let url = rule.1.clone();
        self.0.push_front(rule);
        Some(url)
    }
}

async fn bind_ui() -> io::Result<TcpListener> {
    for port in 17321..=u16::MAX {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => return Ok(listener),
            // Winsock reports WSAEACCES for excluded ports and exclusive listeners.
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied
                ) =>
            {
                continue;
            }
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AddrInUse.into())
}

pub async fn start(dist: PathBuf) -> Result<Loopback> {
    let ui = bind_ui().await?;
    let media = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let ui_host = ui.local_addr()?.to_string();
    let media_host = media.local_addr()?.to_string();
    let client = || {
        Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(USER_AGENT_VALUE)
    };
    let app = Loopback {
        origin: format!("http://{ui_host}"),
        media_origin: format!("http://{media_host}"),
        token: Uuid::new_v4().simple().to_string(),
        client: client().build()?,
        update_client: crate::updater::http_client()?,
        // Redirects are handled one hop at a time below. Only a private LAN
        // destination can ever receive a request through the LAN TLS client.
        lan_media_client: client()
            .no_proxy()
            .danger_accept_invalid_certs(true)
            .build()?,
        media_token: Uuid::new_v4().simple().to_string(),
        rules: Default::default(),
        timeshift: Arc::new(tokio::sync::Semaphore::new(2)),
        hls_dvr: crate::hls_dvr::HlsDvrManager::new(),
    };
    let ui_app = Router::new()
        .route("/__internal/referer", post(set_rule))
        .fallback_service(ServeDir::new(dist))
        .layer(DefaultBodyLimit::max(32 * 1024))
        .layer(middleware::from_fn(move |req: Request, next: Next| {
            let host = ui_host.clone();
            async move {
                let entry_page = matches!(req.uri().path(), "/" | "/index.html");
                let mut response = check_host(host, req, next).await;
                if entry_page {
                    // Updates replace web-dist, including the filenames referenced by the entry page.
                    response
                        .headers_mut()
                        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
                }
                response
            }
        }))
        .with_state(app.clone());
    let media_app = Router::new()
        .route(
            "/media/{token}",
            get(media_request).options(media_preflight),
        )
        .route(
            "/media/{token}/timeshift",
            get(timeshift_request).options(media_preflight),
        )
        .route(
            "/media/{token}/hls-dvr/index.m3u8",
            get(hls_dvr_playlist).options(media_preflight),
        )
        .route(
            "/media/{token}/hls-dvr/seg/{session_id}/{seq}",
            get(hls_dvr_segment).options(media_preflight),
        )
        .route(
            "/media/{token}/hls-dvr/init/{session_id}/{init_id}",
            get(hls_dvr_init).options(media_preflight),
        )
        .layer(middleware::from_fn(move |req, next| {
            check_host(media_host.clone(), req, next)
        }))
        .with_state(app.clone());
    tokio::spawn(async move {
        let _ = axum::serve(ui, ui_app).await;
    });
    tokio::spawn(async move {
        let _ = axum::serve(media, media_app).await;
    });
    Ok(app)
}

pub const USER_AGENT_VALUE: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

impl Loopback {
    pub fn timeshift_url(&self, raw: &str, delay: u64, referer: Option<&str>) -> Result<Url> {
        anyhow::ensure!(delay <= 90, "Timeshift delay must be 0–90 seconds");
        let url = http_url(raw)?;
        let mut target = Url::parse(&format!(
            "{}/media/{}/timeshift",
            self.media_origin, self.media_token
        ))?;
        target
            .query_pairs_mut()
            .append_pair("url", url.as_str())
            .append_pair("delay", &delay.to_string());
        if let Some(referer) = referer.filter(|value| !value.is_empty()) {
            target
                .query_pairs_mut()
                .append_pair("referer", http_url(referer)?.as_str());
        }
        Ok(target)
    }

    pub fn media_base(&self) -> String {
        format!("{}/media/{}", self.media_origin, self.media_token)
    }

    pub fn media_redirect(&self, url: &Url, media_element: bool) -> Option<Url> {
        // The room and LiveKit can share a hostname with media hosted on a NAS.
        // Their API requests must keep their own authorization and CORS headers.
        let path = url.path();
        let origin = url.origin().ascii_serialization();
        if origin == self.origin
            || origin == self.media_origin
            || path.starts_with("/api/")
            || path.starts_with("/uploads/")
            || path.starts_with("/socket.io/")
            || path == "/rtc"
            || path.starts_with("/rtc/")
            || path.starts_with("/livekit/")
        {
            return None;
        }
        let ext = url
            .path()
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase());
        let lower_full = url.as_str().to_ascii_lowercase();
        let is_media = matches!(
            ext.as_deref(),
            Some("m3u8" | "ts" | "flv" | "mp4" | "m4s" | "m4a" | "webm" | "mp3" | "aac")
        ) || lower_full.contains(".m3u8")
            || lower_full.contains(".flv")
            || lower_full.contains("videoplayback")
            || lower_full.contains("bilivideo.");
        if !media_element
            && !is_media
            && !known_media_host(url.host_str()?)
            && self.rules.lock().unwrap().lookup(url.host_str()?).is_none()
        {
            return None;
        }
        let mut target =
            Url::parse(&format!("{}/media/{}", self.media_origin, self.media_token)).ok()?;
        target.query_pairs_mut().append_pair("url", url.as_str());
        Some(target)
    }
}

async fn check_host(host: String, req: Request, next: Next) -> Response {
    if req.headers().get(HOST).and_then(|h| h.to_str().ok()) != Some(&host) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"),
    );
    response
}

#[derive(Deserialize)]
struct Rule {
    url: String,
    referer: String,
}

async fn set_rule(
    State(app): State<Loopback>,
    headers: HeaderMap,
    Json(rule): Json<Rule>,
) -> StatusCode {
    if headers.get(ORIGIN).and_then(|v| v.to_str().ok()) != Some(&app.origin)
        || headers
            .get("x-syncstage-token")
            .and_then(|v| v.to_str().ok())
            != Some(&app.token)
    {
        return StatusCode::FORBIDDEN;
    }
    let Ok(target) = http_url(&rule.url) else {
        return StatusCode::BAD_REQUEST;
    };
    let referer = if rule.referer.trim().is_empty() {
        None
    } else {
        let Ok(url) = http_url(rule.referer.trim()) else {
            return StatusCode::BAD_REQUEST;
        };
        Some(url)
    };
    app.rules
        .lock()
        .unwrap()
        .set(target.host_str().unwrap().into(), referer);
    StatusCode::NO_CONTENT
}

#[derive(Deserialize)]
struct MediaQuery {
    url: String,
    referer: Option<String>,
    #[serde(default)]
    delay: u64,
}

fn media_platform(host: &str) -> Option<Platform> {
    let key = [
        (
            "bilibili",
            &[
                "bilivideo.com",
                "bilivideo.cn",
                "biliapi.net",
                "biliapi.com",
            ][..],
        ),
        ("huya", &["huya.com", "msstatic.com", "huyacdn.com"]),
        (
            "douyu",
            &[
                "douyucdn.cn",
                "douyucdn2.cn",
                "douyucdn.com",
                "douyuscdn.com",
                "douyu.tv",
                "edgesrv.com",
                "akmcdn.org",
            ],
        ),
        (
            "douyin",
            &[
                "douyincdn.com",
                "douyinliving.com",
                "douyinpull.com",
                "douyinlive.com",
            ],
        ),
    ]
    .into_iter()
    .find(|(_, domains)| domains.iter().any(|domain| domain_matches(host, domain)))?
    .0;
    Platform::parse(key).ok()
}

fn known_media_host(host: &str) -> bool {
    media_platform(host).is_some_and(|platform| {
        Platform::detect(host) != Some(platform) || host.contains(".flv.") || host.contains(".hls.")
    })
}

fn media_authorized(app: &Loopback, token: &str, headers: &HeaderMap) -> bool {
    let origin = headers.get(ORIGIN).and_then(|v| v.to_str().ok());
    token == app.media_token && (origin.is_none() || origin == Some(app.origin.as_str()))
}

async fn media_preflight(
    State(app): State<Loopback>,
    axum::extract::Path(token): axum::extract::Path<String>,
    headers: HeaderMap,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    (
        StatusCode::NO_CONTENT,
        [
            (ACCESS_CONTROL_ALLOW_ORIGIN, app.origin.as_str()),
            (ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD"),
            (
                ACCESS_CONTROL_ALLOW_HEADERS,
                "Range, If-Range, If-None-Match, If-Modified-Since, Accept",
            ),
        ],
    )
        .into_response()
}

async fn media_request(
    State(app): State<Loopback>,
    axum::extract::Path(token): axum::extract::Path<String>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<MediaQuery>,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(url) = http_url(&query.url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let inherited = query.referer.and_then(|s| http_url(&s).ok());
    relay(&app, method, url, &headers, inherited)
        .await
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

async fn timeshift_request(
    State(app): State<Loopback>,
    axum::extract::Path(token): axum::extract::Path<String>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<MediaQuery>,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let cors = [
        (ACCESS_CONTROL_ALLOW_ORIGIN, app.origin.as_str()),
        (CACHE_CONTROL, "no-store"),
    ];
    let Ok(url) = http_url(&query.url) else {
        return (StatusCode::BAD_REQUEST, cors).into_response();
    };
    if query.delay > 90 {
        return (StatusCode::BAD_REQUEST, cors).into_response();
    }
    if method == Method::HEAD {
        return (cors, [(CONTENT_TYPE, "video/x-flv")]).into_response();
    }
    let Ok(permit) = app.timeshift.clone().try_acquire_owned() else {
        return (StatusCode::SERVICE_UNAVAILABLE, cors).into_response();
    };
    let referer = query.referer.and_then(|raw| http_url(&raw).ok());
    let result = async {
        let (upstream, _, _) =
            media_upstream(&app, &Method::GET, url, &HeaderMap::new(), referer).await?;
        let upstream = upstream.error_for_status()?;
        Ok::<_, anyhow::Error>(crate::timeshift::body(upstream, query.delay, permit).await?)
    }
    .await;
    match result {
        Ok(body) => (cors, [(CONTENT_TYPE, "video/x-flv")], body).into_response(),
        Err(_) => (StatusCode::BAD_GATEWAY, cors).into_response(),
    }
}

async fn hls_dvr_playlist(
    State(app): State<Loopback>,
    axum::extract::Path(token): axum::extract::Path<String>,
    headers: HeaderMap,
    Query(query): Query<MediaQuery>,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let cors = [
        (ACCESS_CONTROL_ALLOW_ORIGIN, app.origin.as_str()),
        (CACHE_CONTROL, "no-store"),
    ];
    let Ok(url) = http_url(&query.url) else {
        return (StatusCode::BAD_REQUEST, cors).into_response();
    };
    let referer = query.referer.and_then(|raw| http_url(&raw).ok());
    match app.hls_dvr.playlist(&app, url, referer).await {
        Ok(body) => (
            cors,
            [(CONTENT_TYPE, "application/vnd.apple.mpegurl")],
            body,
        )
            .into_response(),
        Err(_) => (StatusCode::BAD_GATEWAY, cors).into_response(),
    }
}

async fn hls_dvr_segment(
    State(app): State<Loopback>,
    axum::extract::Path((token, session_id, seq)): axum::extract::Path<(String, String, u64)>,
    headers: HeaderMap,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let cors = [
        (ACCESS_CONTROL_ALLOW_ORIGIN, app.origin.as_str()),
        (CACHE_CONTROL, "public, max-age=300"),
    ];
    match app.hls_dvr.segment(&session_id, seq) {
        Some((ct, bytes)) => (
            cors,
            [(
                CONTENT_TYPE,
                HeaderValue::from_str(&ct).unwrap_or(HeaderValue::from_static("video/mp2t")),
            )],
            bytes,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, cors).into_response(),
    }
}

async fn hls_dvr_init(
    State(app): State<Loopback>,
    axum::extract::Path((token, session_id, init_id)): axum::extract::Path<(String, String, u64)>,
    headers: HeaderMap,
) -> Response {
    if !media_authorized(&app, &token, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let cors = [
        (ACCESS_CONTROL_ALLOW_ORIGIN, app.origin.as_str()),
        (CACHE_CONTROL, "public, max-age=300"),
    ];
    match app.hls_dvr.init_segment(&session_id, init_id) {
        Some((ct, bytes)) => (
            cors,
            [(
                CONTENT_TYPE,
                HeaderValue::from_str(&ct).unwrap_or(HeaderValue::from_static("video/mp4")),
            )],
            bytes,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, cors).into_response(),
    }
}

async fn relay(
    app: &Loopback,
    method: Method,
    url: Url,
    headers: &HeaderMap,
    inherited: Option<Url>,
) -> Result<Response> {
    let (mut upstream, url, referer) =
        media_upstream(app, &method, url, headers, inherited).await?;
    let status = upstream.status();
    let upstream_headers = upstream.headers();
    let has_credentials = upstream_headers
        .get_all(ACCESS_CONTROL_ALLOW_CREDENTIALS)
        .iter()
        .any(|v| v.as_bytes().eq_ignore_ascii_case(b"true"));
    let mut response = Response::builder().status(status);
    for name in [
        CONTENT_TYPE,
        CONTENT_LENGTH,
        CONTENT_RANGE,
        CONTENT_ENCODING,
        ACCEPT_RANGES,
        ETAG,
        LAST_MODIFIED,
        ACCESS_CONTROL_ALLOW_CREDENTIALS,
        ACCESS_CONTROL_ALLOW_ORIGIN,
        ACCESS_CONTROL_ALLOW_HEADERS,
        ACCESS_CONTROL_EXPOSE_HEADERS,
    ] {
        if let Some(value) = upstream_headers.get(&name) {
            response = response.header(name, value);
        }
    }
    let out = response.headers_mut().unwrap();
    let platform_media = url.host_str().is_some_and(known_media_host)
        || referer
            .as_ref()
            .and_then(Url::host_str)
            .and_then(Platform::detect)
            .is_some();
    if platform_media || (has_credentials && referer.is_some()) {
        out.remove(ACCESS_CONTROL_ALLOW_CREDENTIALS);
        out.insert(
            ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_str(&app.origin)?,
        );
        out.insert(
            ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Range, If-Range, If-None-Match, If-Modified-Since, Accept"),
        );
        out.insert(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Accept-Ranges, Content-Length, Content-Range"),
        );
    } else if !has_credentials {
        out.insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
        out.insert(ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("*"));
        out.insert(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Accept-Ranges, Content-Length, Content-Range"),
        );
    }
    out.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let playlist = url.path().to_ascii_lowercase().ends_with(".m3u8")
        || upstream_headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|t| t.to_ascii_lowercase().contains("mpegurl"));
    if playlist && method == Method::GET && status == StatusCode::OK {
        let mut bytes = Vec::new();
        while let Some(chunk) =
            tokio::time::timeout(Duration::from_secs(15), upstream.chunk()).await??
        {
            if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
                bail!("Playlist too large");
            }
            bytes.extend_from_slice(&chunk);
        }
        let body = rewrite_playlist(&String::from_utf8_lossy(&bytes), |path| {
            let target = url.join(path).ok()?;
            http_url(target.as_str()).ok()?;
            let mut relay_url =
                Url::parse(&format!("{}/media/{}", app.media_origin, app.media_token)).ok()?;
            relay_url
                .query_pairs_mut()
                .append_pair("url", target.as_str());
            if let Some(r) = &referer {
                relay_url
                    .query_pairs_mut()
                    .append_pair("referer", r.as_str());
            }
            Some(relay_url.into())
        });
        out.remove(CONTENT_LENGTH);
        out.remove(ETAG);
        return Ok(response.body(Body::from(body))?);
    }
    // Only read when the downstream consumer polls. A silent live source
    // should terminate the response so the player can invoke reconnect.
    let stream = futures_util::stream::try_unfold(upstream, |mut source| async move {
        let chunk = tokio::time::timeout(Duration::from_secs(30), source.chunk())
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Media source stalled"))?
            .map_err(io::Error::other)?;
        Ok::<_, io::Error>(chunk.map(|data| (data, source)))
    });
    Ok(response.body(Body::from_stream(stream))?)
}

pub(crate) async fn media_upstream(
    app: &Loopback,
    method: &Method,
    mut url: Url,
    headers: &HeaderMap,
    inherited: Option<Url>,
) -> Result<(reqwest::Response, Url, Option<Url>)> {
    let mut referer = inherited;
    let initial_host = url.host_str().unwrap();
    let platform = Platform::detect(initial_host).or_else(|| media_platform(initial_host));
    let cookie = platform.and_then(|platform| cookies::get(platform).ok().flatten());
    for _ in 0..=8 {
        let host = url.host_str().unwrap();
        let matched = app.rules.lock().unwrap().lookup(host);
        referer = matched.or(referer).or_else(|| {
            let platform = media_platform(host).or_else(|| Platform::detect(host))?;
            url.join(&format!("{}/", platform.origin())).ok()
        });
        let upstream_client = if is_private_lan_host(host) {
            &app.lan_media_client
        } else {
            &app.client
        };
        let mut request = upstream_client.request(method.clone(), url.clone());
        if let Some(referer) = &referer {
            request = request
                .header(REFERER, referer.as_str())
                .header(ORIGIN, referer.origin().ascii_serialization());
        } else {
            request = request.header(ORIGIN, &app.origin);
        }
        if platform.is_some_and(|platform| platform.permits_cookie(&url))
            && let Some(cookie) = &cookie
        {
            request = request.header(COOKIE, cookie);
        }
        for name in [RANGE, IF_RANGE, IF_NONE_MATCH, IF_MODIFIED_SINCE, ACCEPT] {
            if let Some(value) = headers.get(&name) {
                request = request.header(name, value);
            }
        }
        let upstream = tokio::time::timeout(Duration::from_secs(20), request.send()).await??;
        if matches!(upstream.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            url = http_url(
                url.join(
                    upstream
                        .headers()
                        .get(LOCATION)
                        .context("Missing Location")?
                        .to_str()?,
                )?
                .as_str(),
            )?;
        } else {
            return Ok((upstream, url, referer));
        }
    }
    bail!("Too many redirects")
}

pub(crate) fn rewrite_playlist(input: &str, rewrite: impl Fn(&str) -> Option<String>) -> String {
    let mut output = String::new();
    for (index, line) in input.split('\n').enumerate() {
        if index != 0 {
            output.push('\n');
        }
        let line = line.strip_suffix('\r').unwrap_or(line);
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            // HLS keys, maps, alternate renditions, I-frame and low-latency parts.
            let mut remaining = line;
            while let Some((prefix, rest)) = remaining.split_once("URI=\"") {
                let Some((uri, suffix)) = rest.split_once('"') else {
                    break;
                };
                output.push_str(prefix);
                output.push_str("URI=\"");
                output.push_str(&rewrite(uri).unwrap_or_else(|| uri.into()));
                output.push('"');
                remaining = suffix;
            }
            output.push_str(remaining);
        } else if trimmed.is_empty() {
            output.push_str(line);
        } else {
            output.push_str(&rewrite(trimmed).unwrap_or_else(|| line.into()));
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn desktop_entry_page_disables_caching() -> Result<()> {
        let dist = tempfile::tempdir()?;
        std::fs::write(
            dist.path().join("index.html"),
            "<script src=\"/app.js\"></script>",
        )?;
        std::fs::write(dist.path().join("app.js"), "console.log('app')")?;
        let app = start(dist.path().into()).await?;
        for path in ["/", "/index.html", "/?v=5.0.5"] {
            let response = app
                .client
                .get(format!("{}{path}", app.origin))
                .send()
                .await?;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
        }
        let script = app
            .client
            .get(format!("{}/app.js", app.origin))
            .send()
            .await?;
        assert_eq!(script.status(), StatusCode::OK);
        assert!(!script.headers().contains_key(CACHE_CONTROL));
        Ok(())
    }

    #[test]
    fn referer_rules_match_domain_labels_and_evict_the_least_recently_used() {
        let mut rules = Rules::default();
        let parent = http_url("https://example.org/").unwrap();
        let child = http_url("https://example.org/second").unwrap();
        rules.set("cdn.test".into(), Some(parent.clone()));
        rules.set("video.cdn.test".into(), Some(child.clone()));
        assert_eq!(rules.lookup("a.video.cdn.test"), Some(child));
        assert_eq!(rules.lookup("fakecdn.test"), None);
        for n in 0..14 {
            rules.set(format!("cdn{n}.test"), Some(parent.clone()));
        }
        assert_eq!(rules.lookup("audio.cdn.test"), Some(parent.clone()));
        rules.set("new.test".into(), Some(parent.clone()));
        assert_eq!(rules.lookup("video.cdn.test"), Some(parent));
        rules.set("cdn.test".into(), None);
        assert_eq!(rules.lookup("video.cdn.test"), None);
    }

    #[test]
    fn media_referer_host_allowlist_is_separate_from_account_cookie_scope() {
        let cdn = http_url("https://edge.bilivideo.com/live.flv").unwrap();
        let platform = media_platform(cdn.host_str().unwrap()).unwrap();
        assert_eq!(platform.key(), "bilibili");
        assert!(!platform.permits_cookie(&cdn));
        assert!(
            !platform.permits_cookie(&http_url("https://live.bilibili.com:444/live.flv").unwrap())
        );
        assert!(!platform.permits_cookie(&http_url("http://live.bilibili.com/live.flv").unwrap()));
        assert!(platform.permits_cookie(&http_url("https://live.bilibili.com/live.flv").unwrap()));
        assert!(media_platform("bilivideo.com.example.org").is_none());
    }

    #[tokio::test]
    async fn timeshift_route_validates_token_delay_and_relays_rebased_flv() {
        fn tag(timestamp: u32, flags: u8) -> Vec<u8> {
            let time = timestamp.to_be_bytes();
            vec![
                9, 0, 0, 2, time[1], time[2], time[3], time[0], 0, 0, 0, flags, 1, 0, 0, 0, 13,
            ]
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let url = format!("http://{}/source", listener.local_addr().unwrap());
        let mut body = b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec();
        body.extend(tag(42_000, 0x17));
        body.extend(tag(42_100, 0x27));
        body.extend(tag(43_000, 0x17));
        let upstream = Router::new().route(
            "/source",
            get(move |headers: HeaderMap| {
                let body = body.clone();
                async move {
                    assert_eq!(headers[REFERER], "https://live.bilibili.com/123");
                    assert_eq!(headers[ORIGIN], "https://live.bilibili.com");
                    assert_eq!(headers[USER_AGENT], USER_AGENT_VALUE);
                    assert!(!headers.contains_key(COOKIE));
                    body
                }
            }),
        );
        let _upstream = tokio_util::task::AbortOnDropHandle::new(tokio::spawn(async move {
            axum::serve(listener, upstream).await.unwrap()
        }));
        let app = start(PathBuf::from("resources")).await.unwrap();
        let mut target = app
            .timeshift_url(&url, 1, Some("https://live.bilibili.com/123"))
            .unwrap();
        let denied = app
            .client
            .get(target.clone())
            .header(ORIGIN, "https://example.org")
            .send()
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        let reply = app
            .client
            .get(target.clone())
            .header(ORIGIN, &app.origin)
            .send()
            .await
            .unwrap();
        assert_eq!(reply.status(), StatusCode::OK);
        assert_eq!(reply.headers()[CONTENT_TYPE], "video/x-flv");
        assert_eq!(reply.headers()[ACCESS_CONTROL_ALLOW_ORIGIN], app.origin);
        let bytes = tokio::time::timeout(Duration::from_secs(4), reply.bytes())
            .await
            .unwrap()
            .unwrap();
        let mut expected = b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec();
        expected.extend(tag(0, 0x17));
        expected.extend(tag(100, 0x27));
        expected.extend(tag(1000, 0x17));
        assert_eq!(bytes.as_ref(), expected);
        target.set_path("/media/invalid/timeshift");
        assert_eq!(
            app.client.get(target).send().await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        assert!(app.timeshift_url(&url, 91, None).is_err());
    }
}
