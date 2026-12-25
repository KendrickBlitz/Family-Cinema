mod livekit_api;
mod nas_library;
mod room_store;
#[cfg(test)]
mod route_tests;
mod socket_events;
mod soundboard;
mod turn_signal;
mod turn_tcp;
mod types;

use anyhow::{Result, bail, ensure};
use axum::{
    Json, Router,
    body::Body,
    extract::{
        ConnectInfo, DefaultBodyLimit, Multipart, Path, Query, Request, State,
        multipart::MultipartRejection,
    },
    http::{HeaderMap, Method, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    serve::ListenerExt,
};
use futures_util::StreamExt;
use livekit_api::LiveKit;
use nas_library::{NasLibrary, is_lan_address};
use reqwest::{Client, Url};
use room_store::RoomStore;
use serde::Serialize;
use serde_json::{Value, json};
use socketioxide::SocketIo;
use soundboard::{SoundboardStore, Upload};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinHandle, time::timeout};
use tokio_util::sync::CancellationToken;
use tower_http::{
    cors::{AllowHeaders, AllowOrigin, CorsLayer},
    services::ServeDir,
};
use types::*;

pub struct Settings {
    pub port: u16,
    pub public_mode: bool,
    pub deploy_mode: String,
    pub host_password: String,
    pub jwt_secret: String,
    pub movies: PathBuf,
    pub data: PathBuf,
    pub dist: PathBuf,
    pub assets: Option<PathBuf>,
    pub livekit: LiveKit,
}

pub struct Server {
    io: SocketIo,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

impl Server {
    pub fn running(&self) -> bool {
        !self.task.is_finished()
    }

    pub async fn stop(mut self) {
        // Closing the embedded service can bypass the host UI entirely.
        if let Some(room) = self.io.of("/") {
            if !room.clone().sockets().is_empty() {
                let _ = room.emit("room:closed", &json!({"reason":"房主已结束放映"})).await;
                tokio::time::sleep(Duration::from_millis(120)).await;
            }
        }
        self.stop.cancel();
        if timeout(Duration::from_secs(2), &mut self.task)
            .await
            .is_err()
        {
            self.task.abort();
            let _ = (&mut self.task).await;
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

type App = Arc<Shared>;
type Params = HashMap<String, String>;

// Client pools must not reuse a connection established under a more permissive policy.
struct ProxyClients {
    public: Client,
    lan: Client,
    local: Client,
}

impl ProxyClients {
    fn build() -> Result<Self> {
        let make = |policy| {
            Client::builder()
                .no_proxy()
                .connect_timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .dns_resolver(Arc::new(policy))
                .build()
        };
        Ok(Self {
            public: make(ProxyDns::Public)?,
            lan: make(ProxyDns::Lan)?,
            local: make(ProxyDns::Local)?,
        })
    }

    fn select(&self, policy: ProxyDns) -> &Client {
        match policy {
            ProxyDns::Public => &self.public,
            ProxyDns::Lan => &self.lan,
            ProxyDns::Local => &self.local,
        }
    }
}

struct Shared {
    cfg: Settings,
    e2ee: bool,
    limit: f64,
    sound_limit: usize,
    sound_cooldown: u64,
    client: Client,
    proxy_clients: ProxyClients,
    room: Mutex<RoomStore>,
    nas: NasLibrary,
    sounds: SoundboardStore,
    io: SocketIo,
    stop: CancellationToken,
}

pub use livekit_api::LiveKit as LiveKitSettings;
pub(crate) use turn_tcp::{
    PORT as LIVEKIT_TURN_TCP_PORT, SIGNAL_DOMAIN as LIVEKIT_TURN_SIGNAL_DOMAIN,
};

fn setting<T: std::str::FromStr>(key: &str, default: T) -> T {
    std::env::var(key)
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(default)
}

pub async fn start(listener: TcpListener, cfg: Settings, client: Client) -> Result<Server> {
    let e2ee = std::env::var("CLOUD_FORCE_E2EE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map_or(cfg.deploy_mode == "cloud", |value| value.trim() == "true");
    let limit = setting("HOME_UPLOAD_LIMIT_MBPS", 30.);
    let sound_limit = setting("MAX_SOUND_SIZE_MB", 15_usize).clamp(1, 15) * 1024 * 1024;
    let (layer, io) = SocketIo::builder().max_payload(512 * 1024).build_layer();
    let fallback_nas = cfg.data.join("nas_movies");
    let nas = NasLibrary::new(
        &cfg.movies,
        &fallback_nas,
        &cfg.jwt_secret,
        cfg.deploy_mode != "cloud",
    );
    let sounds = SoundboardStore::new(&cfg.data, cfg.assets.as_deref());
    let (nas, sounds) = tokio::try_join!(nas, sounds)?;
    let mut room = RoomStore::new(
        &cfg.deploy_mode,
        e2ee,
        limit,
        setting("RECONNECT_GRACE_SEC", 60),
    );
    room.state.public_mode = cfg.public_mode;
    let stop = CancellationToken::new();
    let app = Arc::new(Shared {
        cfg,
        e2ee,
        limit,
        sound_limit,
        client,
        room: Mutex::new(room),
        nas,
        sounds,
        io,
        stop: stop.clone(),
        proxy_clients: ProxyClients::build()?,
        sound_cooldown: setting("SOUND_COOLDOWN_MS", 3000),
    });
    socket_events::register(&app);

    let requests = stop.clone();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::mirror_request())
        .allow_credentials(true)
        .allow_methods([Method::GET, Method::HEAD, Method::POST, Method::DELETE])
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
        ]);
    let routes = Router::new()
        .route("/api/health", get(health))
        .route("/livekit/rtc", get(livekit_signal))
        .route("/livekit/rtc/v1", get(livekit_signal))
        .route("/livekit/rtc/validate", get(livekit_signal))
        .route("/livekit/rtc/v1/validate", get(livekit_signal))
        .route("/api/auth/host", post(auth_host))
        .route("/api/nas/browse", get(nas_browse))
        .route("/api/nas/probe", get(nas_probe))
        .route("/api/nas/select", post(nas_select))
        .route("/api/nas/stream/{ticket}", get(nas_stream))
        .route("/api/nas/subtitle/{ticket}", get(nas_subtitle))
        .route("/api/stream/resolve", post(resolve))
        .route("/api/stream/proxy", get(proxy))
        .route("/api/sounds", get(sounds_list))
        .route("/api/sounds/upload", post(sounds_upload).layer(DefaultBodyLimit::max(app.sound_limit + 1024 * 1024)))
        .route("/api/sounds/{id}", delete(sounds_remove))
        .nest_service("/uploads/sounds", ServeDir::new(app.cfg.data.join("sounds")))
        .fallback_service(ServeDir::new(&app.cfg.dist))
        .layer(middleware::from_fn(move |request, next: middleware::Next| {
            let stop = requests.clone();
            async move {
                let response = tokio::select! {
                    biased;
                    _ = stop.cancelled() => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
                    res = next.run(request) => res,
                };
                if response.status() == StatusCode::SWITCHING_PROTOCOLS {
                    return response;
                }
                let (parts, body) = response.into_parts();
                let stream = body.into_data_stream().take_until(stop.cancelled_owned());
                Response::from_parts(parts, Body::from_stream(stream))
            }
        }))
        .layer(layer)
        .layer(cors)
        .layer(middleware::from_fn(|mut request: Request, next: middleware::Next| async move {
            let trusted = request.extensions().get::<ConnectInfo<SocketAddr>>()
                .is_some_and(|peer| trusted_proxies().contains(&peer.0.ip().to_canonical()));
            if !trusted {
                request.headers_mut().remove("x-forwarded-proto");
            }
            next.run(request).await
        }))
        .with_state(app.clone());

    let io = app.io.clone();
    let shutdown = stop.clone();
    let listener =
        turn_tcp::RoomListener::new(listener, app.cfg.public_mode, stop.clone()).tap_io(|stream| {
            let _ = stream.set_nodelay(true);
        });
    let task = tokio::spawn(async move {
        let ticks = tokio::spawn(socket_events::ticks(app.clone(), shutdown.clone()));
        let _ = axum::serve(
            listener,
            routes.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            shutdown.cancelled().await;
            app.io.close().await;
            ticks.abort();
        })
        .await;
    });
    Ok(Server { io, stop, task })
}

impl Shared {
    fn snapshot(&self) -> RoomSnapshot {
        self.room.lock().unwrap().snapshot(self.nas.meter.stats())
    }

    async fn emit(&self, event: &str, value: &(impl Serialize + ?Sized)) {
        if let Some(room) = self.io.of("/") {
            let _ = room.emit(event, value).await;
        }
    }

    async fn state(&self) {
        self.emit("room:state", &self.snapshot()).await;
    }

    fn auth_response(&self, session: &Session, headers: &HeaderMap) -> Value {
        json!({"token":livekit_api::room_token(&self.cfg.jwt_secret, session),
            "user":session.user,
            "livekitUrl":livekit_url(self.cfg.port, headers),
            "livekitToken":self.cfg.livekit.participant_token(session)})
    }

    fn claim(&self, token: &str) -> std::result::Result<Session, &'static str> {
        let claim =
            livekit_api::verify(&self.cfg.jwt_secret, token).map_err(|_| "INVALID_TOKEN")?;
        self.room
            .lock()
            .unwrap()
            .session(&claim.session_id)
            .ok_or("SESSION_EXPIRED_REKNOCK_REQUIRED")
            .and_then(|s| {
                if s.user.user_id == claim.user_id && s.user.role == claim.role {
                    Ok(s)
                } else {
                    Err("INVALID_TOKEN")
                }
            })
    }

    fn authorize(
        &self,
        headers: &HeaderMap,
        query: &Params,
        host_only: Option<&str>,
    ) -> ApiResult<Session> {
        let token = request_token(headers, query);
        if token.is_empty() {
            return Err(ApiError(
                StatusCode::UNAUTHORIZED,
                "需要房主审批入场后方可访问".into(),
            ));
        }
        let session = self.claim(token).map_err(|why| {
            ApiError(
                StatusCode::UNAUTHORIZED,
                if why == "INVALID_TOKEN" {
                    "无效的认证凭证"
                } else {
                    "入场许可已失效，请重新敲门申请入场"
                }
                .into(),
            )
        })?;
        if let Some(message) = host_only
            && !session.host()
        {
            return Err(ApiError(StatusCode::FORBIDDEN, message.into()));
        }
        Ok(session)
    }
}

fn header_text(headers: &HeaderMap, name: impl axum::http::header::AsHeaderName) -> &str {
    headers
        .get(name)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
}

fn request_token<'a>(headers: &'a HeaderMap, query: &'a Params) -> &'a str {
    let token = header_text(headers, header::AUTHORIZATION);
    if token.is_empty() {
        return param(query, "token");
    }
    if token
        .get(..6)
        .is_some_and(|s| s.eq_ignore_ascii_case("bearer"))
        && token[6..].starts_with(char::is_whitespace)
    {
        return token[6..].trim_start();
    }
    token
}

fn param<'a>(query: &'a Params, field: &str) -> &'a str {
    query.get(field).map(String::as_str).unwrap_or_default()
}

fn trusted_proxies() -> &'static [IpAddr] {
    static PROXIES: std::sync::OnceLock<Vec<IpAddr>> = std::sync::OnceLock::new();
    PROXIES.get_or_init(|| {
        std::env::var("SYNCSTAGE_TRUSTED_PROXIES").unwrap_or_default().split(',')
            .filter_map(|v| v.trim().parse::<IpAddr>().ok()).map(|ip| ip.to_canonical()).collect()
    })
}

fn raw_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> String {
    client_ip(headers, peer, trusted_proxies())
}

fn client_ip(headers: &HeaderMap, peer: Option<SocketAddr>, trusted: &[IpAddr]) -> String {
    let Some(peer) = peer else { return String::new() };
    let ip = peer.ip().to_canonical();
    if !trusted.contains(&ip) {
        return if headers.contains_key("x-forwarded-for") { String::new() } else { ip.to_string() };
    }
    // One trusted hop. Never take a caller-supplied prefix from the chain.
    headers.get_all("x-forwarded-for").iter().last()
        .and_then(|v| v.to_str().ok()?.rsplit(',').next()?.trim().parse::<IpAddr>().ok())
        .map(|v| v.to_canonical().to_string()).unwrap_or_default()
}

fn livekit_url(port: u16, headers: &HeaderMap) -> String {
    let host = header_text(headers, header::HOST);
    let origin = header_text(headers, header::ORIGIN);
    let local_port =
        |value: Option<u16>| value.is_some_and(|p| p == 3001 || p == 5173 || p == port);
    let parsed_host = Url::parse(&format!("http://{host}")).ok();
    let forwarded_https = header_text(headers, "x-forwarded-proto").eq_ignore_ascii_case("https");
    let basis = if host.is_empty() {
        Url::parse(origin).ok()
    } else {
        parsed_host
    };
    let Some(url) = basis else {
        return std::env::var("LIVEKIT_PUBLIC_WS_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("ws://localhost:{port}/livekit"));
    };
    let hostname = url.host_str().unwrap_or("localhost");
    let scheme = if forwarded_https || (origin.starts_with("https:") && !local_port(url.port())) {
        "wss"
    } else {
        "ws"
    };
    if let Some(port) = url.port() {
        format!("{scheme}://{hostname}:{port}/livekit")
    } else {
        format!("{scheme}://{hostname}/livekit")
    }
}

async fn livekit_signal(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
) -> Response {
    let Some(path) = request
        .uri()
        .path_and_query()
        .and_then(|path| path.as_str().strip_prefix("/livekit/"))
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let upstream_url = format!("{}/{path}", app.cfg.livekit.internal);
    let shared_turn = (app.cfg.public_mode
        && app.cfg.port != LIVEKIT_TURN_TCP_PORT
        && header_text(request.headers(), "x-forwarded-proto") != "https")
        .then(|| {
            header_text(request.headers(), header::HOST)
                .parse::<axum::http::uri::Authority>()
                .ok()
        })
        .flatten()
        .filter(|authority| authority.port_u16().unwrap_or(80) == app.cfg.port)
        .map(|authority| format!("turn:{}:{}?transport=tcp", authority.host(), app.cfg.port));
    let client = &app.cfg.livekit.client;
    let mut upstream = client
        .get(upstream_url)
        .header("x-forwarded-for", peer.ip().to_string());
    for name in [
        header::CONNECTION,
        header::UPGRADE,
        header::SEC_WEBSOCKET_KEY,
        header::SEC_WEBSOCKET_VERSION,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::SEC_WEBSOCKET_EXTENSIONS,
        header::AUTHORIZATION,
        header::ORIGIN,
    ] {
        // The message relay terminates WebSocket framing and does not negotiate compression.
        if shared_turn.is_some() && name == header::SEC_WEBSOCKET_EXTENSIONS {
            continue;
        }
        for value in request.headers().get_all(&name) {
            upstream = upstream.header(&name, value);
        }
    }
    let Ok(Ok(upstream)) = timeout(Duration::from_secs(5), upstream.send()).await else {
        return (StatusCode::BAD_GATEWAY, "本机 LiveKit 语音服务不可用").into_response();
    };
    let status = upstream.status();
    if status != StatusCode::SWITCHING_PROTOCOLS {
        let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
        let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
        if let Some(value) = content_type {
            response.headers_mut().insert(header::CONTENT_TYPE, value);
        }
        return response;
    }

    let mut response = status.into_response();
    for name in [
        header::CONNECTION,
        header::UPGRADE,
        header::SEC_WEBSOCKET_ACCEPT,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::SEC_WEBSOCKET_EXTENSIONS,
    ] {
        for value in upstream.headers().get_all(&name) {
            response.headers_mut().append(&name, value.clone());
        }
    }
    // In public rooms, publish the authenticated embedded TURN address through
    // the same port the viewer used for signalling.
    let downstream = hyper::upgrade::on(&mut request);
    let stop = app.stop.clone();
    tokio::spawn(async move {
        let forward = async {
            if let (Ok(downstream), Ok(mut upstream)) = tokio::join!(downstream, upstream.upgrade())
            {
                let mut downstream = hyper_util::rt::TokioIo::new(downstream);
                if let Some(turn_url) = shared_turn {
                    turn_signal::forward(downstream, upstream, &turn_url).await;
                } else {
                    let _ = tokio::io::copy_bidirectional(&mut downstream, &mut upstream).await;
                }
            }
        };
        tokio::select! {
            _ = stop.cancelled() => {},
            _ = forward => {},
        }
    });
    response
}

async fn health(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Json<Value> {
    Json(
        json!({"status":"ok","service":"SyncStage-3D","version":"5.0.0-e2ee","minSupportedVersion":crate::updater::minimum_client(),
        "deployMode":app.cfg.deploy_mode,"e2eeRequired":app.e2ee,"clientIsLan":is_lan_address(&raw_ip(&headers,Some(peer))),
        "approvalRequired":true,"hostOnline":app.room.lock().unwrap().host_online(),"time":now()}),
    )
}

static CLIENT_UPGRADE: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    format!("请先更新 SyncStage 至 {} 或更高版本，再进入影院。", crate::updater::minimum_client())
});

async fn auth_host(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let version = headers.get("x-syncstage-version").and_then(|v| v.to_str().ok()).unwrap_or_default();
    if !crate::updater::supports_client_version(version) {
        return Err(ApiError(StatusCode::UPGRADE_REQUIRED, CLIENT_UPGRADE.to_string()));
    }
    let nickname = text_limit(str_value(&body["nickname"]).trim(), 24);
    if nickname.is_empty() {
        return Err(bad("请输入房主昵称"));
    }
    if str_value(&body["hostPassword"]) != app.cfg.host_password {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "房主管理口令错误".into(),
        ));
    }
    let session = app.room.lock().unwrap().create(
        nickname,
        Role::Host,
        true,
        is_lan_address(&raw_ip(&headers, Some(peer))),
        &body["avatar"],
    );
    Ok(Json(app.auth_response(&session, &headers)))
}

async fn nas_browse(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
) -> ApiResult<Json<Value>> {
    app.authorize(&headers, &query, Some("仅房主可浏览 NAS 媒体目录"))?;
    Ok(Json(
        app.nas
            .browse(param(&query, "subpath"))
            .await
            .map_err(bad)?,
    ))
}

async fn nas_probe(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
) -> ApiResult<Json<nas_library::Probe>> {
    app.authorize(&headers, &query, Some("仅房主可探测 NAS 影片"))?;
    Ok(Json(
        app.nas.probe(param(&query, "relPath")).await.map_err(bad)?,
    ))
}

async fn nas_select(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    app.authorize(&headers, &query, Some("仅房主可切换放映影片"))?;
    let probe = app
        .nas
        .probe(str_value(&body["relPath"]))
        .await
        .map_err(bad)?;
    let movie = {
        let mut room = app.room.lock().unwrap();
        let movie = app.nas.issue(
            probe,
            nonempty(&body["wanProfile"], "wan_4m"),
            number(&body["audioTrackIndex"], 0.) as i64,
        );
        room.movie(movie.clone());
        movie
    };
    app.state().await;
    Ok(Json(json!({"ok":true,"movie":movie})))
}

async fn nas_stream(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(ticket): Path<String>,
    Query(query): Query<Params>,
) -> ApiResult<Response> {
    app.authorize(&headers, &query, None)?;
    let wan = app
        .room
        .lock()
        .unwrap()
        .state
        .nas_movie
        .as_ref()
        .map_or_else(|| "wan_4m".into(), |m| m.wan_profile.clone());
    let start = param(&query, "start")
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .unwrap_or_default()
        .max(0.);
    let lan = is_lan_address(&raw_ip(&headers, Some(peer)));
    app.nas
        .stream(&ticket, &wan, start, lan, headers.get(header::RANGE))
        .await
        .map_err(internal)
}

async fn nas_subtitle(
    State(app): State<App>,
    headers: HeaderMap,
    Path(ticket): Path<String>,
    Query(query): Query<Params>,
) -> ApiResult<Response> {
    app.authorize(&headers, &query, None)?;
    app.nas.subtitle(&ticket).await.map_err(internal)
}

async fn resolve(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    app.authorize(&headers, &query, Some("仅房主可解析外部直播间/点播源"))?;
    if app.e2ee {
        return Err(bad(
            "云服务器零知识模式下禁止向云端提交明文直播间地址，请使用桌面端本地解析",
        ));
    }
    Ok(Json(
        crate::stream_resolver::resolve(
            &app.client,
            str_value(&body["url"]),
            str_value(&body["cookie"]),
        )
        .await
        .map_err(bad)?,
    ))
}

#[derive(Clone, Copy, PartialEq)]
enum ProxyDns {
    Public,
    Lan,
    Local,
}

impl ProxyDns {
    fn for_url(self, url: &Url) -> Self {
        if url.port_or_known_default() == Some(7880) { Self::Public } else { self }
    }

    fn allowed(self, ip: IpAddr) -> bool {
        let ip = ip.to_canonical();
        if ip.is_loopback() {
            return self == Self::Local;
        }
        if ip.is_unspecified() || ip.is_multicast() {
            return false;
        }
        match ip {
            IpAddr::V4(v4) => {
                let [a, b, ..] = v4.octets();
                if a == 0 || a >= 240 || v4.is_link_local() {
                    return false;
                }
                self != Self::Public || !(v4.is_private() || (a == 100 && (64..=127).contains(&b)))
            }
            IpAddr::V6(v6) => {
                !v6.is_unicast_link_local() && (self != Self::Public || !v6.is_unique_local())
            }
        }
    }

    fn permits(self, url: &Url) -> bool {
        let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']).trim_end_matches('.');
        if host.is_empty() || url.path().starts_with("/api/stream/proxy") {
            return false;
        }
        let policy = self.for_url(url);
        if host.eq_ignore_ascii_case("localhost") {
            return policy == Self::Local;
        }
        host.parse::<IpAddr>().map_or(true, |ip| policy.allowed(ip))
    }
}
impl reqwest::dns::Resolve for ProxyDns {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let policy = *self;
        Box::pin(async move {
            let addresses: Vec<_> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .collect();
            if addresses.is_empty() || !addresses.iter().all(|address| policy.allowed(address.ip())) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "禁止代理元数据、内网或 LiveKit 内部地址",
                )
                .into());
            }
            Ok(Box::new(addresses.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

async fn proxy(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<Params>,
) -> ApiResult<Response> {
    let session = app.authorize(&headers, &query, None)?;
    if app.e2ee {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "云服务器零知识模式下已禁用服务端流代理".into(),
        ));
    }
    let raw = param(&query, "url").trim();
    if !raw
        .get(..7)
        .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
        && !raw
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
    {
        return Err(bad("缺少有效代理目标地址"));
    }
    let ip = raw_ip(&headers, Some(peer));
    let policy = if session.host() && !headers.contains_key("x-forwarded-for")
        && ip.parse::<IpAddr>().is_ok_and(|p| p.is_loopback()) {
        ProxyDns::Local
    } else if is_lan_address(&ip) {
        ProxyDns::Lan
    } else {
        ProxyDns::Public
    };
    let url = crate::relay::http_url(raw).map_err(|_| bad("无效的代理目标 URL"))?;
    if !policy.permits(&url) {
        return Err(bad("禁止代理递归、元数据或内网地址"));
    }
    let referer = param(&query, "referer").trim();
    let token = request_token(&headers, &query);
    proxy_upstream(&app.proxy_clients, url, referer, token, &headers, policy)
        .await
        .map_err(|_| ApiError(StatusCode::BAD_GATEWAY, "上游流代理失败，请检查片源".into()))
}

async fn proxy_upstream(
    clients: &ProxyClients,
    mut url: Url,
    referer: &str,
    token: &str,
    headers: &HeaderMap,
    policy: ProxyDns,
) -> Result<Response> {
    for _ in 0..=20 {
        ensure!(
            policy.permits(&url),
            "禁止代理递归、元数据或内网地址"
        );
        let client = clients.select(policy.for_url(&url));
        let mut request = client.get(url.clone()).header(header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
        if !referer.is_empty() {
            request = request.header(header::REFERER, referer);
            if let Ok(u) = Url::parse(referer) {
                request = request.header(header::ORIGIN, u.origin().ascii_serialization());
            }
        }
        if let Some(range) = headers.get(header::RANGE) {
            request = request.header(header::RANGE, range);
        }
        let mut upstream = timeout(Duration::from_secs(20), request.send()).await??;
        if matches!(upstream.status().as_u16(), 301 | 302 | 303 | 307 | 308)
            && let Some(location) = upstream.headers().get(header::LOCATION)
        {
            url = crate::relay::http_url(url.join(location.to_str()?)?.as_str())?;
            continue;
        }
        let content_type = upstream
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|s| s.to_str().ok())
            .unwrap_or("application/octet-stream");
        let playlist_url = url.path().to_ascii_lowercase().ends_with(".m3u8");
        let mut response = Response::builder()
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-cache");
        if upstream.status().is_success()
            && (playlist_url || content_type.to_ascii_lowercase().contains("mpegurl"))
        {
            let bytes = timeout(Duration::from_secs(20), async {
                let mut bytes = Vec::new();
                while let Some(chunk) = upstream.chunk().await? {
                    ensure!(
                        bytes.len() + chunk.len() <= 4 * 1024 * 1024,
                        "Playlist too large"
                    );
                    bytes.extend_from_slice(&chunk);
                }
                Ok::<_, anyhow::Error>(bytes)
            })
            .await??;
            let body = crate::relay::rewrite_playlist(&String::from_utf8_lossy(&bytes), |path| {
                let target = url.join(path).ok()?;
                let mut out = Url::parse("http://localhost/api/stream/proxy").ok()?;
                out.query_pairs_mut()
                    .append_pair("url", target.as_str())
                    .append_pair("token", token);
                if !referer.is_empty() {
                    out.query_pairs_mut().append_pair("referer", referer);
                }
                Some(format!("{}?{}", out.path(), out.query()?))
            });
            return Ok(response
                .header(
                    header::CONTENT_TYPE,
                    "application/vnd.apple.mpegurl; charset=utf-8",
                )
                .body(Body::from(body))?);
        }

        response = response
            .status(upstream.status())
            .header(header::CONTENT_TYPE, content_type);
        for key in [
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
        ] {
            if let Some(value) = upstream.headers().get(&key) {
                response = response.header(key, value);
            }
        }
        return Ok(response.body(Body::from_stream(upstream.bytes_stream()))?);
    }
    bail!("Too many redirects")
}

async fn sounds_list(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
) -> ApiResult<Json<Value>> {
    app.authorize(&headers, &query, None)?;
    Ok(Json(json!({"sounds":app.sounds.list().await})))
}

async fn sounds_upload(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
    parts: std::result::Result<Multipart, MultipartRejection>,
) -> ApiResult<Json<Value>> {
    let session = app.authorize(&headers, &query, None)?;
    let invalid_form = |_| bad("音频表单解析失败或超出大小限制");
    let mut parts = parts.map_err(invalid_form)?;
    let mut fields = HashMap::new();
    let mut file = None;
    let mut filename = "audio".into();
    while let Some(field) = parts
        .next_field()
        .await
        .map_err(|_| bad("音频表单解析失败或超出大小限制"))?
    {
        if let Some(name) = field.file_name() {
            filename = if name.is_empty() {
                "audio".into()
            } else {
                name.into()
            };
            let bytes = field
                .bytes()
                .await
                .map_err(|_| bad("音频表单解析失败或超出大小限制"))?;
            if bytes.len() > app.sound_limit {
                return Err(bad("音频表单解析失败或超出大小限制"));
            }
            file = Some(bytes);
        } else if let Some(name) = field.name().map(str::to_owned) {
            fields.insert(
                name,
                field
                    .text()
                    .await
                    .map_err(|_| bad("音频表单解析失败或超出大小限制"))?,
            );
        }
    }
    let upload = Upload {
        bytes: file.ok_or_else(|| bad("未检测到音频文件"))?,
        filename,
        fields,
    };
    if app.e2ee && !upload.encrypted() {
        return Err(bad(
            "云服务器零知识模式已开启，禁止上传未在客户端端到端加密的明文音频",
        ));
    }
    let item = app
        .sounds
        .add(upload, &session.user)
        .await
        .map_err(|_| internal("音频存储或转码失败"))?;
    app.emit(
        "sound:catalog_updated",
        &json!({"sounds":app.sounds.list().await}),
    )
    .await;
    Ok(Json(json!({"sound":item})))
}

async fn sounds_remove(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Params>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let session = app.authorize(&headers, &query, None)?;
    let item = app
        .sounds
        .get(&id)
        .await
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "未找到该自定义音频".into()))?;
    if item["builtin"] == true {
        return Err(bad("内置默认音效不可删除"));
    }
    if !session.host() && item["uploadedByUserId"] != session.user.user_id {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "仅房主或上传者本人可删除该自定义音频".into(),
        ));
    }
    if !app.sounds.remove(&id).await.map_err(internal)? {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "删除音频失败或已被移除".into(),
        ));
    }
    let clear_bgm = {
        let mut room = app.room.lock().unwrap();
        let clear = room.state.bgm_track["soundId"] == id;
        if clear {
            room.state.bgm_track = Value::Null;
        }
        clear
    };
    if clear_bgm {
        app.state().await;
    }
    app.emit(
        "sound:catalog_updated",
        &json!({"sounds":app.sounds.list().await}),
    )
    .await;
    Ok(Json(json!({"ok":true,"deletedId":id})))
}

type ApiResult<T> = std::result::Result<T, ApiError>;
struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        if self.0 == StatusCode::UPGRADE_REQUIRED {
            return (self.0, Json(json!({"error":self.1,"reason":"update",
                "minSupportedVersion":crate::updater::minimum_client()}))).into_response();
        }
        error(self.0, &self.1)
    }
}
fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error":message}))).into_response()
}
fn bad(err: impl ToString) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, err.to_string())
}
fn internal(err: impl ToString) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
}
