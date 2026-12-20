#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod capture;
mod danmaku;
mod hls_dvr;
mod ocr;
mod webview {
    pub(crate) mod bridge;
    mod controller;
    pub mod host;
    mod login;
    mod vsr;
}
use webview::host;
mod relay;
mod server;
mod stream_resolver;
mod timeshift;
mod updater;
mod sys {
    pub mod config;
    pub mod cookies;
    pub mod device_access;
    pub mod invites;
    pub mod dialogs;
    pub mod firewall;
    pub mod local_manager;
    pub(crate) mod upnp;
}

use anyhow::{Context, Result};
use std::path::{Path, PathBuf};
use windows::{
    Win32::{
        Foundation::*,
        System::{Com::*, Threading::CreateMutexW},
        UI::WindowsAndMessaging::*,
    },
    core::{HSTRING, w},
};

// A checkout can run against its existing Vite build. Installed copies only use
// their adjacent resources directory, even if the build machine still exists.
fn checkout(exe: &Path) -> Option<&'static Path> {
    let project = Path::new(env!("CARGO_MANIFEST_DIR"));
    exe.starts_with(project.join("target"))
        .then(|| project.parent())
        .flatten()
}

fn checkout_binaries(exe: &Path, name: &str) -> impl Iterator<Item = PathBuf> {
    checkout(exe).into_iter().flat_map(move |root| {
        [
            root.join("desktop/resources/bin").join(name),
            root.join("bin").join(name),
            root.join("electron/bin").join(name),
            root.join("data/desktop-release/bin").join(name),
        ]
    })
}

fn find_binary(name: &str) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let base = exe.parent()?;
    [
        base.join("resources/bin").join(name),
        base.join("bin").join(name),
        base.join("../bin").join(name),
        base.join("../data/desktop-release/bin").join(name),
    ]
    .into_iter()
    .chain(checkout_binaries(&exe, name))
    .find(|p| p.is_file())
}

fn find_ytdlp(exe: &Path, cache: Option<&Path>) -> Option<PathBuf> {
    const NAME: &str = "yt-dlp.exe";
    let path = std::env::var_os("PATH");
    std::env::var_os("YTDLP_PATH")
        .map(PathBuf::from)
        .into_iter()
        .chain(
            exe.parent()
                .map(|base| base.join("resources/bin").join(NAME)),
        )
        .chain(cache.map(Path::to_path_buf))
        .chain(checkout_binaries(exe, NAME))
        .chain(
            path.iter()
                .flat_map(std::env::split_paths)
                .filter(|p| p.is_absolute())
                .map(|p| p.join(NAME)),
        )
        .filter_map(|p| std::path::absolute(p).ok())
        .find(|p| p.is_file())
}

fn run() -> Result<()> {
    updater::wait_for_previous_process()?;
    // An explicit WebView2 user data folder is an independent browser profile.
    // Keep the ordinary desktop singleton and isolate explicitly selected profiles.
    let profile_override = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER");
    let mutex = match &profile_override {
        Some(path) => {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut hash = DefaultHasher::new();
            Path::new(path)
                .to_string_lossy()
                .to_lowercase()
                .hash(&mut hash);
            format!("Local\\SyncStage3D.WebView2.{:016x}", hash.finish())
        }
        None => String::from("Local\\SyncStage3D.WebView2"),
    };
    let instance = unsafe { CreateMutexW(None, false, &HSTRING::from(mutex))? };
    let already_open = unsafe { GetLastError() == ERROR_ALREADY_EXISTS };
    let _instance = unsafe { windows::core::Owned::new(instance) };
    let invitation = sys::invites::startup();
    if already_open {
        if profile_override.is_none()
            && let Ok(hwnd) = unsafe { FindWindowW(host::CLASS, None) }
        {
            unsafe {
                if let Some(code) = invitation {
                    let _ = PostMessageW(Some(hwnd), sys::invites::WAKE, WPARAM(code as usize), LPARAM(0));
                }
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                }
                let _ = SetForegroundWindow(hwnd);
            }
        }
        return Ok(());
    }
    if let Some(code) = invitation {
        sys::invites::PENDING.store(code, std::sync::atomic::Ordering::Release);
    }
    if !host::has_runtime() {
        if unsafe {
            MessageBoxW(
                None,
                w!("需要 Microsoft Edge WebView2 Evergreen Runtime。打开微软官方下载页？"),
                w!("SyncStage 3D"),
                MB_YESNO | MB_ICONINFORMATION,
            )
        } == IDYES
        {
            sys::dialogs::open_url(
                "https://developer.microsoft.com/microsoft-edge/webview2/#download-section",
            )?;
        }
        return Ok(());
    }
    let exe = std::env::current_exe()?;
    let base = exe.parent().context("Missing executable directory")?;
    if updater::begin_startup(base)? {
        return Ok(());
    }
    let resources = base.join("resources");
    let root = checkout(&exe);
    let dist = std::iter::once(resources.join("web-dist"))
        .chain([base.join("web-dist")])
        .chain(root.into_iter().flat_map(|p| {
            [
                p.join("desktop/resources/web-dist"),
                p.join("desktop/web-dist"),
                p.join("web/dist"),
            ]
        }))
        .find(|p| p.join("index.html").is_file())
        .context(
            "Missing web-dist/index.html. In a checkout run npm.cmd --prefix web run build.",
        )?;
    let profile =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").context("LOCALAPPDATA unavailable")?)
            .join("SyncStage3D/WebView2");
    std::fs::create_dir_all(&profile)?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let app = runtime.block_on(relay::start(dist.clone()))?;
    let local = sys::local_manager::LocalManager::new(app.client.clone(), dist)?;
    local.monitor(runtime.handle());
    std::fs::write(profile.parent().unwrap().join("ui-origin.txt"), &app.origin)?;
    let result = host::run(app, profile, runtime.handle().clone(), local.clone());
    // WM_CLOSE reaches WM_DESTROY and exits the message loop. Keep the
    // runtime alive here until the listener, LiveKit and router mappings stop.
    runtime.block_on(local.shutdown());
    result
}

fn main() {
    let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() };
    let result = com.map_err(anyhow::Error::from).and_then(|_| {
        let result = run();
        unsafe {
            CoUninitialize();
        }
        result
    });
    if let Err(e) = result {
        unsafe {
            MessageBoxW(
                None,
                &HSTRING::from(format!("{e:#}")),
                w!("SyncStage 3D"),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}
