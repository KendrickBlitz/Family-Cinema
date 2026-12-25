use super::{
    config::{self, Config},
    upnp::Mappings,
};
use crate::server::{self, LiveKitSettings, Server};
use anyhow::{Context, Result, bail};
use reqwest::Client;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io,
    net::Ipv4Addr,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    net::{TcpListener, lookup_host},
    sync::Mutex,
    time::{interval, sleep, timeout},
};
use windows::{
    Win32::{
        Foundation::*,
        System::{JobObjects::*, Threading::*},
    },
    core::{HSTRING, PCWSTR, PWSTR},
};

pub struct LocalManager {
    state: Mutex<Running>,
    starting: AtomicBool,
    closing: AtomicBool,
    client: Client,
    loopback: Client,
    dist: PathBuf,
}

#[derive(Default)]
struct Running {
    cfg: Option<Config>,
    server: Option<Server>,
    livekit: Option<LiveKitProcess>,
    // The application job is inherited atomically during process creation.
    // The instance job lets us replace just LiveKit on a mode change.
    app_job: Option<OwnedHandle>,
    mappings: Option<Mappings>,
    public_ip: String,
    livekit_note: String,
    error: String,
    logs: VecDeque<String>,
}

impl Running {
    fn running(&self) -> bool {
        self.server.as_ref().is_some_and(Server::running)
    }

    fn log(&mut self, message: String) {
        if self.logs.len() == 10 {
            self.logs.pop_front();
        }
        self.logs.push_back(message);
    }

    async fn stop_server(&mut self) {
        if let Some(server) = self.server.take() {
            server.stop().await;
        }
    }

    async fn clear_mappings(&mut self) {
        if let Some(mappings) = self.mappings.take() {
            mappings.clear().await;
        }
    }

    async fn stop(&mut self) {
        self.stop_server().await;
        self.stop_livekit().await;
        self.clear_mappings().await;
        self.cfg = None;
        self.livekit_note.clear();
    }

    async fn stop_livekit(&mut self) {
        if let Some(process) = self.livekit.take() {
            process.stop().await;
        }
    }

    fn snapshot(&self, cfg: &Config, external: bool, lk: bool) -> Value {
        let mut status = config::status(cfg, self.running(), external, lk, &self.public_ip);
        status["upnpReport"] = json!(self.mappings.as_ref().map(|m| &m.report));
        status["livekitNote"] = json!(self.livekit_note);
        status["lastError"] = json!(self.error);
        status["recentLogs"] = json!(self.logs);
        status
    }
}

impl LocalManager {
    pub fn new(client: Client, dist: PathBuf) -> Result<Arc<Self>> {
        Ok(Arc::new(Self {
            state: Mutex::default(),
            starting: false.into(),
            closing: false.into(),
            client,
            loopback: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            dist,
        }))
    }

    pub fn monitor(self: &Arc<Self>, runtime: &tokio::runtime::Handle) {
        let manager = Arc::downgrade(self);
        runtime.spawn(async move {
            let mut tick = interval(Duration::from_secs(60));
            tick.tick().await;
            loop {
                tick.tick().await;
                let Some(manager) = manager.upgrade() else {
                    break;
                };
                let mut state = manager.state.lock().await;
                if manager.closing.load(Ordering::Acquire) {
                    break;
                }
                let Some(cfg) = state.cfg.clone().filter(|_| state.running()) else {
                    continue;
                };
                let node = manager.public_node(&mut state, &cfg).await;
                manager.ensure_livekit(&mut state, &cfg, &node).await;
            }
        });
    }

    pub async fn status(&self) -> Result<Value> {
        let cfg = config::load(&Value::Null)?;
        if self.starting.load(Ordering::Acquire) {
            if let Ok(state) = self.state.try_lock() {
                return self.status_locked(&state, &cfg).await;
            }
            let mut status = config::status(&cfg, false, false, false, &config::public_ip());
            status["starting"] = json!(true);
            return Ok(status);
        }
        self.status_locked(&*self.state.lock().await, &cfg).await
    }

    async fn status_locked(&self, state: &Running, cfg: &Config) -> Result<Value> {
        let probe_external =
            async { !state.running() && config::external(&self.loopback, cfg.port).await };
        let (external, lk) = tokio::join!(probe_external, config::livekit_open());
        let mut status = state.snapshot(cfg, external, lk);
        if state.public_ip.is_empty() {
            let public_ip = config::public_ip();
            status["publicIp"] = json!(public_ip);
        }
        Ok(status)
    }

    pub async fn start(&self, opts: &Value) -> Result<Value> {
        let mut state = self.state.lock().await;
        if self.closing.load(Ordering::Acquire) {
            bail!("Desktop is closing");
        }
        let cfg = config::load(opts)?;
        self.start_locked(&mut state, &cfg).await
    }

    async fn start_locked(&self, state: &mut Running, cfg: &Config) -> Result<Value> {
        self.starting.store(true, Ordering::Release);
        state.error.clear();
        if let Err(err) = self.start_inner(state, cfg).await {
            state.stop().await;
            state.error = format!("启动失败: {err:#}");
            state.log(state.error.clone());
        }
        self.starting.store(false, Ordering::Release);
        self.status_locked(state, cfg).await
    }

    async fn start_inner(&self, state: &mut Running, cfg: &Config) -> Result<()> {
        let changed = state.cfg.as_ref() != Some(cfg);
        let (old_port, old_public, old_host) =
            state.cfg.as_ref().map_or((None, false, ""), |old| {
                (
                    Some(old.port),
                    old.public_mode,
                    old.custom_public_host.as_str(),
                )
            });
        let remap = old_port != Some(cfg.port)
            || old_public != cfg.public_mode
            || old_host != cfg.custom_public_host;
        if changed || !state.running() {
            state.stop_server().await;
            if remap {
                state.clear_mappings().await;
            }
            if config::external(&self.loopback, cfg.port).await {
                state.stop().await;
                return Ok(());
            }
            let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, cfg.port))
                .await
                .with_context(|| format!("无法监听端口 {}", cfg.port))?;
            let settings = server::Settings {
                port: cfg.port,
                public_mode: cfg.public_mode,
                deploy_mode: cfg.deploy_mode.clone(),
                host_password: cfg.host_password.clone(),
                jwt_secret: cfg.jwt_secret.clone(),
                movies: PathBuf::from(&cfg.movies_dir),
                data: cfg.data_dir.clone(),
                dist: self.dist.clone(),
                assets: builtin_assets(),
                livekit: LiveKitSettings {
                    key: cfg.livekit_api_key.clone(),
                    secret: cfg.livekit_api_secret.clone(),
                    internal: "http://127.0.0.1:7880".into(),
                    client: self.loopback.clone(),
                },
            };
            state.server = Some(server::start(listener, settings, self.client.clone()).await?);
            state.cfg = Some(cfg.clone());
            state.log(format!("本地服务已启动 (TCP {})", cfg.port));
        }
        if cfg.public_mode && state.mappings.is_none() {
            state.mappings = Some(Mappings::create(config::lan_ips()[0], cfg.port).await);
        }
        let node = self.public_node(state, cfg).await;
        self.ensure_livekit(state, cfg, &node).await;
        Ok(())
    }

    async fn public_node(&self, state: &mut Running, cfg: &Config) -> String {
        if !cfg.public_mode {
            return String::new();
        }
        let custom = config::public_host(&cfg.custom_public_host);
        let (_, detected, custom_ip) = tokio::join!(
            async {
                if let Some(mappings) = &mut state.mappings {
                    mappings.refresh_ip().await;
                }
            },
            config::detect_public_ip(&self.client),
            async {
                let host = custom.as_deref()?;
                timeout(Duration::from_secs(3), lookup_host((host, 0)))
                    .await
                    .ok()?
                    .ok()?
                    .find_map(|addr| match addr.ip() {
                        std::net::IpAddr::V4(ip) => Some(ip.to_string()),
                        _ => None,
                    })
            }
        );
        let router = state
            .mappings
            .as_ref()
            .map_or("", |m| m.report.router_wan_ip.as_str());
        state.public_ip = if config::is_valid_public_ipv4(router) {
            router.into()
        } else {
            detected
        };
        if let Some(ip) = custom_ip
            .as_ref()
            .filter(|ip| config::is_valid_public_ipv4(ip))
        {
            return ip.clone();
        }
        if !state.public_ip.is_empty() {
            return state.public_ip.clone();
        }
        custom_ip.unwrap_or_default()
    }

    async fn ensure_livekit(&self, state: &mut Running, cfg: &Config, node: &str) {
        let executable = crate::find_binary("livekit-server.exe");
        let turn = config::public_host(&cfg.custom_public_host).unwrap_or_else(|| node.into());
        let yaml = livekit_yaml(cfg, node, &turn);
        if let Some(process) = &state.livekit
            && (process.yaml != yaml || !process.alive())
        {
            state.stop_livekit().await;
        }
        let note = if node.is_empty() {
            "LiveKit 语音与 1080p60 投屏引擎运行中".into()
        } else {
            format!("LiveKit 公网双向投屏引擎运行中 (公网节点 {node})")
        };
        if config::livekit_open().await {
            state.livekit_note = note;
            return;
        }
        let Some(executable) = executable else {
            state.livekit_note =
                "未内置 livekit-server.exe（影厅同步、本地影库、弹幕均正常；语音/投屏需 LiveKit）"
                    .into();
            return;
        };
        if state.livekit.is_none() {
            match launch_livekit(&mut state.app_job, &executable, yaml) {
                Ok(child) => state.livekit = Some(child),
                Err(err) => {
                    state.livekit_note = format!("LiveKit 启动失败: {err:#}");
                    state.log(state.livekit_note.clone());
                    return;
                }
            }
        }
        for _ in 0..15 {
            if config::livekit_open().await {
                state.livekit_note = note;
                state.log(state.livekit_note.clone());
                return;
            }
            if state.livekit.as_ref().is_some_and(|p| !p.alive()) {
                let code = state
                    .livekit
                    .as_ref()
                    .and_then(LiveKitProcess::exit_code)
                    .unwrap_or(u32::MAX);
                state.stop_livekit().await;
                state.livekit_note = format!("LiveKit 引擎已退出 (code={code})");
                state.log(state.livekit_note.clone());
                return;
            }
            sleep(Duration::from_millis(200)).await;
        }
        state.livekit_note = "LiveKit 正在后台初始化".into();
    }

    pub async fn detect_public_ip(&self) -> String {
        let mut state = self.state.lock().await;
        if let Some(cfg) = state
            .cfg
            .clone()
            .filter(|cfg| cfg.public_mode && state.running())
        {
            let ip = self.public_node(&mut state, &cfg).await;
            if !self.closing.load(Ordering::Acquire) {
                self.ensure_livekit(&mut state, &cfg, &ip).await;
            }
        } else {
            state.public_ip = config::detect_public_ip(&self.client).await;
        }
        state.public_ip.clone()
    }

    pub async fn pick_movies(&self, chosen: Option<&str>) -> Result<Value> {
        let mut state = self.state.lock().await;
        let cfg = config::load(&json!({"moviesDir":chosen}))?;
        let status = if chosen.is_some() && state.running() && !self.closing.load(Ordering::Acquire)
        {
            self.start_locked(&mut state, &cfg).await?
        } else {
            self.status_locked(&state, &cfg).await?
        };
        Ok(match chosen {
            Some(path) => json!({"canceled":false,"moviesDir":path,"status":status}),
            None => json!({"canceled":true,"status":status}),
        })
    }

    // Hold the same gate used by start() until the file swap commits.
    // A host may leave the auditorium and still be serving other viewers.
    pub fn idle_for_update(&self) -> Result<impl Drop + '_> {
        let state = self.state.try_lock().context("本机服务忙，请稍后再安装")?;
        if state.running()
            || state.livekit.is_some()
            || self.starting.load(Ordering::Acquire)
            || self.closing.load(Ordering::Acquire)
        {
            bail!("本机房间仍在运行，请先确认观影已结束并停止服务");
        }
        Ok(state)
    }

    // Called before releasing the update guard so queued starts cannot slip
    // in between a successful swap and the window processing its close event.
    pub fn update_committed(&self) {
        self.closing.store(true, Ordering::Release);
    }

    pub async fn stop(&self) -> Result<Value> {
        let mut state = self.state.lock().await;
        state.stop().await;
        let cfg = config::load(&Value::Null)?;
        self.status_locked(&state, &cfg).await
    }

    pub async fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        let mut state = self.state.lock().await;
        state.stop().await;
        state.app_job.take();
    }
}

fn builtin_assets() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let base = exe.parent()?;
    let candidates = [
        base.join("resources/assets/builtin-sounds"),
        base.join("assets/builtin-sounds"),
        base.join("../electron/assets/builtin-sounds"),
        base.join("../server/assets/builtin-sounds"),
    ];
    std::env::var_os("BUILTIN_SOUNDS_DIR")
        .map(PathBuf::from)
        .into_iter()
        .chain(candidates)
        .chain(crate::checkout(&exe).into_iter().flat_map(|p| {
            [
                p.join("desktop/resources/assets/builtin-sounds"),
                p.join("electron/assets/builtin-sounds"),
                p.join("server/assets/builtin-sounds"),
            ]
        }))
        .find(|p| p.is_dir())
}

fn livekit_yaml(cfg: &Config, public_ip: &str, turn: &str) -> String {
    let room_turn = cfg.public_mode && cfg.port != server::LIVEKIT_TURN_TCP_PORT;
    let mut yaml = String::from(
        "port: 7880\nbind_addresses: [\"\"]\nrtc:\n  udp_port: 7882\n  tcp_port: 7881\n",
    );
    if !public_ip.is_empty() {
        yaml.push_str(&format!("  node_ip: {}\n", json!(public_ip)));
    }
    if room_turn {
        // The embedded TURN server and the SFU share a host, so relayed
        // media can reach an internal ICE candidate without NAT loopback.
        yaml.push_str("  advertise_internal_ip: true\n");
    }
    yaml.push_str("  use_external_ip: false\n  enable_loopback_candidate: true\n  congestion_control:\n    enabled: true\n");
    if room_turn {
        let udp_port = if public_ip.is_empty() { 0 } else { 3478 };
        let mut hosts = config::lan_ips();
        hosts.push(Ipv4Addr::LOCALHOST);
        hosts.sort_unstable();
        hosts.dedup();
        let local: Vec<_> = hosts.iter().map(|host| format!("{host}/32")).collect();
        yaml.push_str(&format!(
            "turn:\n  enabled: true\n  domain: {}\n  udp_port: {udp_port}\n  tls_port: {}\n  external_tls: true\n  bind_addresses: [\"0.0.0.0\"]\n  allow_restricted_peer_cidrs: {}\n",
            json!(server::LIVEKIT_TURN_SIGNAL_DOMAIN), server::LIVEKIT_TURN_TCP_PORT, json!(local),
        ));
    } else if !public_ip.is_empty() {
        yaml.push_str(&format!(
            "turn:\n  enabled: true\n  domain: {}\n  udp_port: 3478\n",
            json!(turn)
        ));
    }
    yaml.push_str(&format!(
        "keys:\n  {}: {}\n",
        json!(cfg.livekit_api_key),
        json!(cfg.livekit_api_secret)
    ));
    yaml.push_str("room:\n  auto_create: true\n  empty_timeout: 600\n  max_participants: 35\nlogging:\n  level: warn\n  json: false\n");
    yaml
}

struct LiveKitProcess {
    job: OwnedHandle,
    process: OwnedHandle,
    yaml: String,
}

fn handle(handle: &OwnedHandle) -> HANDLE {
    HANDLE(handle.as_raw_handle())
}

fn create_job() -> Result<OwnedHandle> {
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null())?;
        let owned = OwnedHandle::from_raw_handle(job.0);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const info).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        Ok(owned)
    }
}

struct ProcessAttributes(LPPROC_THREAD_ATTRIBUTE_LIST);
impl Drop for ProcessAttributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.0) };
    }
}

fn launch_livekit(
    app_job: &mut Option<OwnedHandle>,
    executable: &Path,
    yaml: String,
) -> Result<LiveKitProcess> {
    let path = config::directory()?.join("livekit-local.yaml");
    std::fs::write(&path, &yaml)?;
    if app_job.is_none() {
        *app_job = Some(create_job()?);
    }
    let guardian = handle(app_job.as_ref().unwrap());
    let job = create_job()?;
    let mut command: Vec<u16> = "\""
        .encode_utf16()
        .chain(executable.as_os_str().encode_wide())
        .chain("\" --config \"".encode_utf16())
        .chain(path.as_os_str().encode_wide())
        .chain(['"' as u16, 0])
        .collect();
    let app = HSTRING::from(executable.as_os_str());
    let cwd = HSTRING::from(
        executable
            .parent()
            .context("LiveKit path has no directory")?
            .as_os_str(),
    );
    let process = unsafe {
        let mut size = 0;
        let _ = InitializeProcThreadAttributeList(None, 1, None, &mut size);
        let mut buffer = vec![0_usize; size.div_ceil(size_of::<usize>())];
        let list = LPPROC_THREAD_ATTRIBUTE_LIST(buffer.as_mut_ptr().cast());
        InitializeProcThreadAttributeList(Some(list), 1, None, &mut size)?;
        let attrs = ProcessAttributes(list);
        UpdateProcThreadAttribute(
            attrs.0,
            0,
            PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
            Some((&raw const guardian).cast()),
            size_of::<HANDLE>(),
            None,
            None,
        )?;
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.lpAttributeList = attrs.0;
        let mut pi = PROCESS_INFORMATION::default();
        CreateProcessW(
            &app,
            Some(PWSTR(command.as_mut_ptr())),
            None,
            None,
            false,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW,
            None,
            &cwd,
            &startup.StartupInfo,
            &mut pi,
        )?;
        let process = OwnedHandle::from_raw_handle(pi.hProcess.0);
        let _thread = OwnedHandle::from_raw_handle(pi.hThread.0);
        // The outer job already owns this still-suspended child, even if the
        // app is terminated between CreateProcessW and AssignProcessToJobObject.
        let started = AssignProcessToJobObject(handle(&job), pi.hProcess)
            .map_err(anyhow::Error::from)
            .and_then(|_| {
                if ResumeThread(pi.hThread) == u32::MAX {
                    Err(io::Error::last_os_error().into())
                } else {
                    Ok(())
                }
            });
        if let Err(err) = started {
            let _ = TerminateProcess(pi.hProcess, 1);
            return Err(err);
        }
        process
    };
    Ok(LiveKitProcess { job, process, yaml })
}

impl LiveKitProcess {
    fn alive(&self) -> bool {
        unsafe { WaitForSingleObject(handle(&self.process), 0) == WAIT_TIMEOUT }
    }

    fn exit_code(&self) -> Option<u32> {
        let mut code = 0;
        unsafe {
            GetExitCodeProcess(handle(&self.process), &mut code).ok()?;
        }
        Some(code)
    }

    async fn stop(self) {
        drop(self.job);
        let process = self.process;
        let _ = tokio::task::spawn_blocking(move || unsafe {
            WaitForSingleObject(handle(&process), 1500);
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn installation_excludes_local_start_and_respects_shutdown() -> Result<()> {
        let manager = LocalManager::new(Client::new(), PathBuf::new())?;
        manager.starting.store(true, Ordering::Release);
        assert!(manager.idle_for_update().is_err());
        manager.starting.store(false, Ordering::Release);
        let guard = manager.idle_for_update()?;
        assert!(manager.state.try_lock().is_err());
        drop(guard);
        let guard = manager.idle_for_update()?;
        let queued = manager.clone();
        let start = tokio::spawn(async move { queued.start(&Value::Null).await });
        manager.update_committed();
        drop(guard);
        assert!(start.await?.is_err());
        assert!(manager.idle_for_update().is_err());
        Ok(())
    }

    #[test]
    fn livekit_public_config_advertises_node_and_turn() -> Result<()> {
        let mut cfg: Config = serde_json::from_value(json!({
            "port": 3001, "hostPassword": "host", "moviesDir": "", "deployMode": "home_hybrid",
            "publicMode": true, "customPublicHost": "https://room.example:8443/path",
            "dataDir": "", "jwtSecret": "jwt", "livekitApiKey": "APItest", "livekitApiSecret": "secret",
        }))?;
        let domain = config::public_host(&cfg.custom_public_host).unwrap();
        cfg.public_mode = false;
        let lan = livekit_yaml(&cfg, "", &domain);
        assert!(!lan.contains("node_ip:") && !lan.contains("turn:"));
        cfg.public_mode = true;
        let public = livekit_yaml(&cfg, "203.0.113.42", &domain);
        assert!(public.contains("node_ip: \"203.0.113.42\""));
        assert!(
            public.contains("domain: \"syncstage.invalid\"\n  udp_port: 3478\n  tls_port: 3478")
        );
        assert!(public.contains("advertise_internal_ip: true"));
        let no_ip = livekit_yaml(&cfg, "", &domain);
        assert!(no_ip.contains("udp_port: 0\n  tls_port: 3478"));
        assert_ne!(public, livekit_yaml(&cfg, "203.0.113.43", &domain));
        Ok(())
    }
}
