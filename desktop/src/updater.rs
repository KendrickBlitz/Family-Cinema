use crate::{
    sys::local_manager::LocalManager,
    webview::bridge::{Event, Queue},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek},
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
    time::{Duration, Instant},
};
use tokio::io::AsyncWriteExt;
use windows::Win32::{
    Foundation::{ERROR_INVALID_PARAMETER, WAIT_OBJECT_0},
    System::Threading::{
        CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS, OpenProcess, PROCESS_SYNCHRONIZE,
        WaitForSingleObject,
    },
};
use zip::ZipArchive;

mod rollout;
pub(crate) use rollout::{channel as update_channel, report};

const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const PUBLIC_KEY: &str = "NxzwBxii7RqACcbPEDPszmLXmGEa24sm1aOtx0PP5Wc=";
const MANIFEST_URLS: [&str; 2] = [
    "https://cinema.superbingbing.cn:12443/updates/latest.json",
    "https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/latest.json",
];
const EXE: &str = "SyncStage3D.exe";
const WEB_DIST: &str = "resources/web-dist";
const PARENT_PID: &str = "SYNCSTAGE_UPDATE_PARENT_PID";
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_ZIP_BYTES: u64 = 128 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 105_818_059;

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Version(u64, u64, u64);

pub(crate) fn minimum_client() -> &'static str {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Policy<'a> {
        min_supported_version: &'a str,
    }
    static FLOOR: std::sync::LazyLock<&str> = std::sync::LazyLock::new(|| {
        serde_json::from_str::<Policy>(include_str!("../../server/src/clientPolicy.json"))
            .expect("invalid client policy")
            .min_supported_version
    });
    *FLOOR
}

pub(crate) fn supports_client_version(input: &str) -> bool {
    static FLOOR: std::sync::LazyLock<Version> = std::sync::LazyLock::new(|| {
        Version::parse(minimum_client()).expect("invalid client version")
    });
    Version::parse(input).is_ok_and(|v| v >= *FLOOR)
}

impl Version {
    fn parse(value: &str) -> Result<Self> {
        let invalid = || anyhow!("无效的版本号：{value}");
        let (major, rest) = value.split_once('.').ok_or_else(invalid)?;
        let (minor, patch) = rest.split_once('.').ok_or_else(invalid)?;
        let number = |part: &str| {
            if part.len() > 9
                || !part.bytes().all(|byte| byte.is_ascii_digit())
                || (part != "0" && part.starts_with('0'))
            {
                return Err(invalid());
            }
            part.parse().map_err(|_| invalid())
        };
        Ok(Self(number(major)?, number(minor)?, number(patch)?))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: String,
    min_supported_version: String,
    published_at: String,
    policy_signature: Option<String>,
    notes: String,
    patch: Option<Package>,
    full: Option<Package>,
}

#[derive(Deserialize)]
struct Package {
    url: String,
    sha256: String,
    signature: String,
    size: u64,
}

struct Update {
    manifest: Manifest,
    package: Package,
    package_kind: &'static str,
    source_url: String,
    available: bool,
    force_update: bool,
}

pub(crate) fn http_client() -> Result<Client> {
    Ok(Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .https_only(!mock_source())
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            // The control endpoint and primary feed have no redirects.
            if attempt.previous().len() < 5
                && attempt.previous().first().is_some_and(github_asset)
                && github_asset(attempt.url())
            {
                attempt.follow()
            } else {
                attempt.error("更新源不允许此重定向")
            }
        }))
        .user_agent(concat!("SyncStage3D/", env!("CARGO_PKG_VERSION")))
        .build()?)
}

fn mock_source() -> bool {
    cfg!(any(test, debug_assertions)) && env::var_os("SYNCSTAGE_UPDATE_URL").is_some()
}

fn github_asset(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && match url.host_str() {
            Some("github.com") => url
                .path()
                .starts_with("/KendrickBlitz/Family-Cinema/releases/"),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => true,
            _ => false,
        }
}

fn update_url(value: &str, allow_http: bool) -> Result<Url> {
    let url = crate::relay::http_url(value)?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && ((allow_http
                && cfg!(any(test, debug_assertions))
                && url.host_str() == Some("127.0.0.1"))
                || (url.origin() == Url::parse(MANIFEST_URLS[0])?.origin()
                    && url.path().starts_with("/updates/"))
                || github_asset(&url)),
        "不受信任的更新地址"
    );
    Ok(url)
}

async fn fetch_update(client: &Client, source: &str, allow_http: bool) -> Result<Update> {
    let mut response = client
        .get(update_url(source, allow_http)?)
        .timeout(Duration::from_secs(10))
        .send()
        .await?
        .error_for_status()?;
    update_url(response.url().as_str(), allow_http)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= MAX_MANIFEST_BYTES,
            "更新清单过大"
        );
        bytes.extend_from_slice(&chunk);
    }
    let manifest = serde_json::from_slice(&bytes).context("更新清单格式无效")?;
    validate_manifest(manifest, source, allow_http)
}

fn validate_manifest(mut manifest: Manifest, source: &str, allow_http: bool) -> Result<Update> {
    let current = Version::parse(CURRENT_VERSION)?;
    let latest = Version::parse(&manifest.version)?;
    let minimum = Version::parse(&manifest.min_supported_version)?;
    ensure!(minimum <= latest, "更新清单的最低支持版本高于最新版本");
    let (package_kind, package) = if let Some(patch) = manifest.patch.take() {
        ("patch", patch)
    } else {
        (
            "full",
            manifest.full.take().context("更新清单中缺少安装包")?,
        )
    };
    update_url(&package.url, allow_http)?;
    ensure!(
        (1..=MAX_ZIP_BYTES).contains(&package.size),
        "更新包大小无效"
    );
    ensure!(
        package.sha256.len() == 64
            && package
                .sha256
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            && STANDARD
                .decode(&package.signature)
                .is_ok_and(|sig| sig.len() == 64),
        "更新包校验信息无效"
    );
    if let Some(signature) = &manifest.policy_signature {
        verify_policy(
            &manifest.version,
            &manifest.min_supported_version,
            package_kind,
            &package,
            signature,
        )?;
    }
    Ok(Update {
        manifest,
        package,
        package_kind,
        source_url: source.to_owned(),
        available: latest > current,
        force_update: current < minimum,
    })
}

async fn find_update(client: &Client) -> Result<Update> {
    lookup(client).await?.map_err(|notice| anyhow!(notice))
}

async fn lookup(client: &Client) -> Result<std::result::Result<Update, &'static str>> {
    if mock_source() {
        return Ok(Ok(fetch_update(
            client,
            &env::var("SYNCSTAGE_UPDATE_URL")?,
            true,
        )
        .await?));
    }
    if let Some(decision) = rollout::lookup(client).await? {
        return Ok(decision);
    }
    Ok(Ok(legacy(client).await?))
}

async fn legacy(client: &Client) -> Result<Update> {
    let mut errors = Vec::new();
    for source in MANIFEST_URLS {
        match fetch_update(client, source, false).await {
            Ok(update) => return Ok(update),
            Err(error) => errors.push(format!("{source}: {error:#}")),
        }
    }
    bail!("无法读取更新清单：{}", errors.join("；"))
}

pub(crate) async fn check_for_update(client: &Client) -> Value {
    match lookup(client).await {
        Ok(Err(notice)) => {
            json!({"ok":true,"available":false,"currentVersion":CURRENT_VERSION,"forceUpdate":false,"notice":notice})
        }
        Ok(Ok(update)) => json!({
            "ok": true,
            "available": update.available,
            "currentVersion": CURRENT_VERSION,
            "latestVersion": update.manifest.version,
            "minSupportedVersion": update.manifest.min_supported_version,
            "forceUpdate": update.force_update,
            "notes": update.manifest.notes,
            "publishedAt": update.manifest.published_at,
            "packageKind": update.package_kind,
            "downloadSize": update.package.size,
            "sourceUrl": update.source_url,
            "automatic": update.manifest.policy_signature.is_some(),
            "packageId": update.package.sha256,
        }),
        Err(error) => json!({
            "ok": false,
            "currentVersion": CURRENT_VERSION,
            "error": format!("{error:#}"),
        }),
    }
}

fn updates_dir() -> Result<PathBuf> {
    Ok(
        PathBuf::from(env::var_os("LOCALAPPDATA").context("无法访问本地应用数据目录")?)
            .join("SyncStage3D/updates"),
    )
}

fn install_lock(updates: &Path) -> Result<File> {
    fs::create_dir_all(updates)?;
    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(updates.join("install.lock"))
        .context("无法锁定更新目录，可能已有更新正在进行")
}

pub(crate) fn require_space(dir: &Path, bytes: u64) -> Result<()> {
    let mut free = 0;
    unsafe {
        windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            &windows::core::HSTRING::from(dir.as_os_str()),
            Some(&mut free),
            None,
            None,
        )
    }
    .context("无法检查更新所需的可用磁盘空间")?;
    ensure!(
        free >= bytes.saturating_add(4 * 1024 * 1024),
        "磁盘空间不足，请释放空间后重试"
    );
    Ok(())
}

fn probe_writable(dir: &Path) -> Result<()> {
    let probe = dir.join(format!(".update-write-test-{}", uuid::Uuid::new_v4()));
    File::create_new(&probe)?;
    fs::remove_file(probe)?;
    Ok(())
}

fn progress(queue: &Queue, phase: &str, percent: u64, downloaded: u64, total: u64, message: &str) {
    queue.send(Event::Reply(json!({
        "kind": "updateProgress",
        "phase": phase,
        "percent": percent,
        "downloadedBytes": downloaded,
        "totalBytes": total,
        "message": message,
    })));
}

async fn download(
    client: &Client,
    queue: &Queue,
    package: &Package,
    path: &Path,
) -> Result<(File, [u8; 32])> {
    let allow_http = mock_source();
    let total = package.size;
    let mut downloaded = 0;
    let mut last_percent = 0;
    let mut last_notice = Instant::now();
    let mut hasher = Sha256::new();
    progress(queue, "downloading", 0, 0, total, "正在下载更新包…");

    let mut response = client
        .get(update_url(&package.url, allow_http)?)
        .timeout(Duration::from_secs(600))
        .send()
        .await?
        .error_for_status()?;
    update_url(response.url().as_str(), allow_http)?;
    if let Some(length) = response.content_length() {
        ensure!(length == total, "更新包大小与清单不一致");
    }
    // Keep the same, exclusively opened file from download through extraction.
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(0)
        .open(path)?;
    let mut file = tokio::fs::File::from_std(file);
    while let Some(chunk) = response.chunk().await? {
        downloaded += chunk.len() as u64;
        ensure!(downloaded <= total, "更新包大小与清单不一致");
        file.write_all(&chunk).await?;
        hasher.update(&chunk);
        let percent = downloaded * 80 / total;
        if percent >= last_percent + 2 || last_notice.elapsed() >= Duration::from_millis(150) {
            progress(
                queue,
                "downloading",
                percent,
                downloaded,
                total,
                "正在下载更新包…",
            );
            last_percent = percent;
            last_notice = Instant::now();
        }
    }
    ensure!(downloaded == total, "更新包下载不完整");
    file.flush().await?;
    Ok((file.into_std().await, hasher.finalize().into()))
}

fn public_key() -> String {
    #[cfg(any(test, debug_assertions))]
    if let Ok(key) = env::var("SYNCSTAGE_UPDATE_PUBKEY_B64") {
        return key;
    }
    PUBLIC_KEY.to_owned()
}

fn verify_package(package: &Package, digest: &[u8; 32]) -> Result<()> {
    let sha256: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    ensure!(package.sha256 == sha256, "更新包 SHA-256 校验失败");
    let signature = STANDARD
        .decode(&package.signature)
        .context("更新包签名编码无效")?;
    let key = STANDARD
        .decode(public_key())
        .context("更新签名公钥编码无效")?;
    ensure!(
        signature.len() == 64 && key.len() == 32,
        "更新签名或公钥长度无效"
    );
    UnparsedPublicKey::new(&ED25519, key)
        .verify(digest, &signature)
        .map_err(|_| anyhow!("更新包 Ed25519 签名验证失败"))
}

// Mirrors may change the URL. Automatic installs require an authenticated
// binding between both versions and the exact signed archive.
fn verify_policy(
    version: &str,
    minimum: &str,
    kind: &str,
    package: &Package,
    signature: &str,
) -> Result<()> {
    let policy = format!(
        "SyncStage-Update-v1\n{version}\n{minimum}\n{kind}\n{}\n{}",
        package.size, package.sha256
    );
    let key = STANDARD.decode(public_key())?;
    let signature = STANDARD.decode(signature)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(policy.as_bytes(), &signature)
        .map_err(|_| anyhow!("版本策略签名验证失败"))
}

fn windows_path_segment(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device_port = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !segment.is_empty()
        && !segment.ends_with([' ', '.'])
        && !segment
            .chars()
            .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !device_port.is_some_and(|port| {
            matches!(
                port,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn entry_path(name: &str, directory: bool) -> Result<&str> {
    let path = name.strip_suffix('/').unwrap_or(name);
    ensure!(
        path.split('/').take(65).count() <= 64 && path.split('/').all(windows_path_segment),
        "更新包包含不安全的路径：{name}"
    );
    ensure!(
        (!directory && path == EXE)
            || (directory && matches!(path, "resources" | WEB_DIST))
            || path
                .strip_prefix(WEB_DIST)
                .is_some_and(|rest| rest.starts_with('/')),
        "更新包包含不允许的路径：{name}"
    );
    Ok(path)
}

fn extract_archive(mut file: File, staged: &Path) -> Result<()> {
    file.rewind()?;
    let mut archive = ZipArchive::new(file)?;
    let mut unpacked = 0u64;
    for i in 0..archive.len() {
        unpacked = unpacked.saturating_add(archive.by_index_raw(i)?.size());
    }
    ensure!(unpacked <= MAX_UNPACKED_BYTES, "更新包解压后超出大小限制");
    fs::create_dir(staged)?;
    require_space(staged, unpacked)?;
    let mut remaining = MAX_UNPACKED_BYTES;
    for index in 0..archive.len() {
        let entry = archive.by_index(index)?;
        let name = std::str::from_utf8(entry.name_raw()).context("更新包路径编码无效")?;
        let is_dir = entry.is_dir();
        if let Some(mode) = entry.unix_mode() {
            let kind = mode & 0o170000;
            ensure!(
                kind == 0 || kind == if is_dir { 0o040000 } else { 0o100000 },
                "更新包包含特殊文件：{name}"
            );
        }
        let target = staged.join(entry_path(name, is_dir)?);
        if is_dir {
            fs::create_dir_all(target)?;
        } else {
            let size = entry.size();
            ensure!(size <= remaining, "更新包解压后超出大小限制");
            fs::create_dir_all(target.parent().unwrap())?;
            let mut output = File::create_new(target)?;
            let extracted = io::copy(&mut entry.take(size + 1), &mut output)?;
            ensure!(extracted == size, "更新包文件大小无效");
            remaining -= extracted;
        }
    }
    let web = staged.join(WEB_DIST);
    ensure!(
        !web.is_dir() || web.join("index.html").is_file(),
        "更新包缺少 resources/web-dist/index.html"
    );
    ensure!(
        staged.join(EXE).is_file() || web.is_dir(),
        "更新包中没有可安装的文件"
    );
    Ok(())
}

fn remove_path(path: &Path) -> io::Result<()> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn clear_backup(active: &Path, backup: &Path) -> io::Result<()> {
    if backup.symlink_metadata().is_ok() && !active.exists() {
        fs::rename(backup, active)
    } else {
        remove_path(backup)
    }
}

pub(crate) fn clean_backups(base: &Path) {
    let Ok(_lock) = updates_dir().and_then(|dir| install_lock(&dir)) else {
        return;
    };
    for name in [EXE, WEB_DIST] {
        let _ = clear_backup(&base.join(name), &base.join(format!("{name}.old")));
    }
}

fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let target = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

struct Replacement {
    active: PathBuf,
    backup: PathBuf,
    pending: PathBuf,
    backed_up: bool,
    activated: bool,
}

impl Replacement {
    fn prepare(base: &Path, staged: &Path, name: &str) -> Result<Self> {
        let paths = Self {
            active: base.join(name),
            backup: base.join(format!("{name}.old")),
            pending: base.join(format!("{name}.new")),
            backed_up: false,
            activated: false,
        };
        fs::create_dir_all(paths.active.parent().unwrap())?;
        clear_backup(&paths.active, &paths.backup)?;
        remove_path(&paths.pending)?;
        let src = staged.join(name);
        // Prepare beside the installed files so all activation renames stay on one volume.
        if src.is_dir() {
            copy_tree(&src, &paths.pending)?;
        } else {
            fs::copy(src, &paths.pending)?;
        }
        Ok(paths)
    }

    fn activate(&mut self) -> io::Result<()> {
        if self.active.try_exists()? {
            fs::rename(&self.active, &self.backup)?;
            self.backed_up = true;
        }
        fs::rename(&self.pending, &self.active)?;
        self.activated = true;
        Ok(())
    }

    fn rollback(&self) -> io::Result<()> {
        if self.activated {
            // Rename before restoring so Windows can release an image that was opened.
            fs::rename(&self.active, &self.pending)?;
        }
        if self.backed_up {
            fs::rename(&self.backup, &self.active)?;
        }
        Ok(())
    }
}

impl Drop for Replacement {
    fn drop(&mut self) {
        let _ = remove_path(&self.pending);
    }
}

// Persist intent before the first rename. On interruption the next launch
// restores any .old component before normal startup can clean backups.
const SWAPPING: &str = ".syncstage-swapping";

fn atomic_swap(base: &Path, staged: &Path, finish: impl FnOnce() -> Result<()>) -> Result<()> {
    ensure!(
        !base.join(SWAPPING).try_exists()?,
        "上次替换尚未恢复，请重新启动播放器"
    );
    let mut replacements = [WEB_DIST, EXE]
        .into_iter()
        .filter(|name| staged.join(name).exists())
        .map(|name| {
            Replacement::prepare(base, staged, name).with_context(|| format!("无法准备替换 {name}"))
        })
        .collect::<Result<Vec<_>>>()?;
    let journal = base.join(SWAPPING);
    File::create_new(&journal)?.sync_all()?;
    let result = (|| {
        for replacement in &mut replacements {
            replacement
                .activate()
                .with_context(|| format!("无法替换 {}", replacement.active.display()))?;
        }
        finish()
    })();
    if let Err(error) = result {
        let mut failures = Vec::new();
        for replacement in replacements.iter().rev() {
            if let Err(err) = replacement.rollback() {
                failures.push(format!("{}: {err}", replacement.active.display()));
            }
        }
        if !failures.is_empty() {
            bail!("{error:#}；回滚失败：{}", failures.join("；"));
        }
        let _ = fs::remove_file(&journal);
        return Err(error);
    }
    let _ = fs::remove_file(&journal);
    Ok(())
}

fn restart(exe: &Path, queue: &Queue) -> Result<()> {
    let mut child = Command::new(exe)
        .args(["--updated-from", CURRENT_VERSION])
        .env(PARENT_PID, process::id().to_string())
        .creation_flags(DETACHED_PROCESS.0 | CREATE_NEW_PROCESS_GROUP.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("无法启动更新后的 SyncStage 3D")?;
    if let Err(error) = queue.close_window() {
        if child.kill().is_ok() {
            let _ = child.wait();
        }
        return Err(error).context("无法关闭当前的 SyncStage 3D");
    }
    Ok(())
}

pub(crate) fn wait_for_previous_process() -> Result<()> {
    if env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new("--updated-from")) {
        return Ok(());
    }
    let Some(pid) = env::var(PARENT_PID)
        .ok()
        .and_then(|value| value.parse().ok())
    else {
        return Ok(());
    };
    match unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) } {
        Ok(handle) => {
            let handle = unsafe { windows::core::Owned::new(handle) };
            let state = unsafe { WaitForSingleObject(*handle, 60_000) };
            ensure!(
                state == WAIT_OBJECT_0,
                "等待旧版 SyncStage 3D 退出失败，请重新打开应用"
            );
        }
        // The parent may have already exited before the child was scheduled.
        Err(error) if error.code() == ERROR_INVALID_PARAMETER.to_hresult() => {}
        Err(error) => return Err(error).context("无法等待旧版 SyncStage 3D 退出"),
    }
    Ok(())
}

// Never trust an on-disk ready flag. Rehash and reverify the same exclusive
// handle that will eventually be extracted, including across restarts.
fn cached_archive(path: &Path, package: &Package) -> Result<File> {
    let mut file = OpenOptions::new().read(true).share_mode(0).open(path)?;
    ensure!(file.metadata()?.len() == package.size, "缓存大小不符");
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest)?;
    verify_package(package, &digest.finalize().into())?;
    Ok(file)
}

struct Prepared {
    version: String,
    digest: String,
    policy: Option<String>,
    file: File,
    total: u64,
}
static PREPARED: std::sync::Mutex<Option<Prepared>> = std::sync::Mutex::new(None);

pub(crate) async fn prepare_update(
    client: &Client,
    queue: &Queue,
    expected: Option<&str>,
    expected_id: Option<&str>,
    background: bool,
    fresh: bool,
) -> Result<Value> {
    let updates = updates_dir()?;
    let _lock = install_lock(&updates)?;
    let update = find_update(client).await?;
    ensure!(update.available, "当前已是最新版本 v{CURRENT_VERSION}");
    let version = update.manifest.version.clone();
    ensure!(
        !background || update.manifest.policy_signature.is_some(),
        "此更新需要手动确认"
    );
    ensure!(
        expected_id.is_none_or(|id| id == update.package.sha256),
        "更新包已变化，请重新检查"
    );
    ensure!(
        expected.is_none_or(|v| v == version),
        "版本已变化，请重新检查更新"
    );
    let dir = updates.join(&version);
    fs::create_dir_all(&dir)?;
    PREPARED.lock().unwrap().take();
    let total = update.package.size;
    let path = dir.join("update.zip");
    let (update, cached) = tokio::task::spawn_blocking(move || {
        let cached = if fresh {
            None
        } else {
            cached_archive(&path, &update.package).ok()
        };
        (update, cached)
    })
    .await?;
    let reused = cached.is_some();
    let file = if let Some(file) = cached {
        file
    } else {
        require_space(&dir, total)?;
        let (file, digest) = download(client, queue, &update.package, &dir.join("update.zip"))
            .await
            .context("下载更新包失败")?;
        progress(queue, "verifying", 90, total, total, "正在验证更新包签名…");
        verify_package(&update.package, &digest)?;
        file
    };
    let attempted = dir
        .join(format!("attempted-{}", update.package.sha256))
        .try_exists()?;
    let automatic = update.manifest.policy_signature.is_some() && !attempted;
    *PREPARED.lock().unwrap() = Some(Prepared {
        version: version.clone(),
        digest: update.package.sha256,
        policy: update.manifest.policy_signature,
        file,
        total,
    });
    progress(
        queue,
        "ready",
        100,
        total,
        total,
        "校验通过，可在观影结束后安装",
    );
    Ok(json!({"ok":true, "version":version, "reused":reused,"automatic":automatic}))
}

async fn confirm_target(
    client: &Client,
    updates: &Path,
    version: &str,
    digest: &str,
    policy: Option<&str>,
    automatic: bool,
) -> Result<PathBuf> {
    let attempt = updates.join(version).join(format!("attempted-{digest}"));
    if automatic {
        ensure!(
            policy.is_some() && !attempt.try_exists()?,
            "请手动确认本次安装"
        );
    }
    {
        let current = find_update(client)
            .await
            .context("无法重新确认更新，请稍后重试")?;
        ensure!(
            current.available
                && current.manifest.version == version
                && current.manifest.policy_signature.as_deref() == policy
                && current.package.sha256 == digest,
            "发布版本已变化，请重新检查更新"
        );
    }
    Ok(attempt)
}

pub(crate) async fn install_prepared(
    client: &Client,
    queue: &Queue,
    local: &LocalManager,
    version: &str,
    reopen: bool,
    automatic: bool,
) -> Result<Value> {
    let updates = updates_dir()?;
    let _lock = install_lock(&updates)?;
    let exe = env::current_exe()?;
    ensure!(
        exe.file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(EXE)),
        "请将桌面程序命名为 {EXE} 后再更新"
    );
    let base = exe.parent().context("找不到桌面程序目录")?.to_owned();
    probe_writable(&base)
        .context("应用目录不可写。请将 SyncStage 3D 移到有写入权限的目录后再更新（例如桌面）")?;
    ensure!(
        !base.join(TRIAL).try_exists()?
            && !base.join(PENDING).try_exists()?
            && !base.join(SWAPPING).try_exists()?,
        "上次更新尚未确认启动成功"
    );
    let Prepared {
        file,
        total,
        digest,
        policy,
        ..
    } = PREPARED
        .lock()
        .unwrap()
        .take_if(|p| p.version == version)
        .context("请先下载并校验此版本")?;
    let staged = updates.join(version).join("staged");
    remove_path(&staged)?;
    progress(queue, "staging", 92, total, total, "正在解压更新文件…");
    let extract_dir = staged.clone();
    let install_dir = base.clone();
    tokio::task::spawn_blocking(move || -> Result<()> {
        extract_archive(file, &extract_dir)?;
        let mut bytes = 0u64;
        let mut dirs = vec![extract_dir.clone()];
        while let Some(dir) = dirs.pop() {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let kind = entry.file_type()?;
                ensure!(!kind.is_symlink(), "解压目录包含异常链接");
                if kind.is_dir() {
                    dirs.push(entry.path())
                } else {
                    bytes = bytes.saturating_add(entry.metadata()?.len())
                }
            }
        }
        require_space(&install_dir, bytes)?;
        if automatic {
            ensure!(
                extract_dir.join(EXE).is_file()
                    && extract_dir.join(WEB_DIST).join("index.html").is_file(),
                "自动安装需要完整的播放器和界面资源"
            );
        }
        Ok(())
    })
    .await?
    .context("无法解压更新包")?;
    let attempt = confirm_target(
        client,
        &updates,
        version,
        &digest,
        policy.as_deref(),
        automatic,
    )
    .await?;
    progress(queue, "installing", 95, total, total, "正在安装更新…");
    let _idle = local.idle_for_update()?;
    // Survives the provisional restart and any rollback. A failed build
    // must never automatically reinstall itself in a loop.
    if automatic {
        File::create_new(&attempt)?;
    } else if policy.is_some() && !attempt.try_exists()? {
        File::create_new(&attempt)?;
    }
    let queue = queue.clone();
    tokio::task::spawn_blocking(move || {
        atomic_swap(&base, &staged, || {
            let marker = base.join(PENDING);
            File::create_new(&marker)?;
            progress(
                &queue,
                "restarting",
                100,
                total,
                total,
                if reopen {
                    "正在重启…"
                } else {
                    "正在退出…"
                },
            );
            let result = if reopen {
                restart(&exe, &queue)
            } else {
                queue.close_window().map_err(anyhow::Error::from)
            };
            if result.is_err() {
                let _ = fs::remove_file(marker);
            }
            result
        })?;
        // The activated files and their sibling backups suffice for trial and rollback.
        let _ = remove_path(&staged);
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    local.update_committed();
    Ok(json!({"ok":true}))
}

// A first launch is provisional until the new UI confirms it mounted.
// Only use the fixed sibling backups created by atomic_swap, never paths from IPC.
const PENDING: &str = ".syncstage-pending";
const TRIAL: &str = ".syncstage-starting";
static TRIAL_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn confirm_startup() -> Result<Value> {
    use std::sync::atomic::Ordering;
    if TRIAL_ACTIVE.load(Ordering::Acquire) {
        let exe = env::current_exe()?;
        let base = exe.parent().context("找不到应用目录")?;
        fs::remove_file(base.join(TRIAL))?;
        TRIAL_ACTIVE.store(false, Ordering::Release);
        clean_backups(base);
        return Ok(json!({"updated":true}));
    }
    Ok(json!({"updated":false}))
}

fn restore_trial(base: &Path) -> Result<()> {
    // Keep the marker until both components are restored. A second attempt
    // skips any component already restored if a file was temporarily locked.
    for name in [WEB_DIST, EXE] {
        let old = base.join(format!("{name}.old"));
        let failed = base.join(format!("{name}.new"));
        if !old.try_exists()? {
            if base.join(name).try_exists()? {
                let _ = remove_path(&failed);
            }
            continue;
        }
        let active = base.join(name);
        remove_path(&failed)?;
        let moved = active.try_exists()?;
        if moved {
            fs::rename(&active, &failed)?;
        }
        if let Err(err) = fs::rename(old, &active) {
            if moved {
                fs::rename(failed, active)?;
            }
            return Err(err.into());
        }
        let _ = remove_path(&failed);
    }
    fs::remove_file(base.join(TRIAL))?;
    Ok(())
}

pub(crate) fn begin_startup(base: &Path) -> Result<bool> {
    let pending = base.join(PENDING);
    let trial = base.join(TRIAL);
    let swapping = base.join(SWAPPING);
    if !pending.try_exists()? && !trial.try_exists()? && !swapping.try_exists()? {
        clean_backups(base);
        return Ok(false);
    }
    let _lock = install_lock(&updates_dir()?)?;
    if recover_interrupted(base)? {
        Command::new(base.join(EXE))
            .args(["--updated-from", CURRENT_VERSION, "--recovered"])
            .env(PARENT_PID, process::id().to_string())
            .spawn()?;
        return Ok(true);
    }
    fs::rename(pending, trial)?;
    TRIAL_ACTIVE.store(true, std::sync::atomic::Ordering::Release);
    Ok(false)
}

fn recover_interrupted(base: &Path) -> Result<bool> {
    let pending = base.join(PENDING);
    let trial = base.join(TRIAL);
    let swapping = base.join(SWAPPING);
    if swapping.try_exists()? {
        if pending.try_exists()? || trial.try_exists()? {
            fs::remove_file(&swapping)?;
        } else {
            fs::rename(&swapping, &trial)?;
        }
    }
    if trial.try_exists()? {
        restore_trial(base)
            .context("升级恢复未完成，已保留可用的回退文件，请关闭占用的程序后重新启动")?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, routing::get};
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    use std::{ffi::OsString, io::Write};
    use tempfile::tempdir;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    struct EnvOverride(&'static str, Option<OsString>);

    impl EnvOverride {
        fn new(name: &'static str, value: &str) -> Self {
            let previous = env::var_os(name);
            // Windows updates process environment variables safely across threads.
            unsafe { env::set_var(name, value) };
            Self(name, previous)
        }
    }

    impl Drop for EnvOverride {
        fn drop(&mut self) {
            unsafe {
                match &self.1 {
                    Some(value) => env::set_var(self.0, value),
                    None => env::remove_var(self.0),
                }
            }
        }
    }

    #[test]
    fn account_version_floor() {
        assert!(supports_client_version(CURRENT_VERSION));
        assert!(supports_client_version(minimum_client()));
        for v in ["", "5.2.99", "5.03.0", "5.3.0-dev", "5.3", "1000000000.3.0"] {
            assert!(!supports_client_version(v));
        }
        for v in ["5.3.0", "5.10.0", "6.0.0"] {
            assert!(supports_client_version(v));
        }
    }

    #[test]
    fn compares_numeric_versions() {
        assert!(Version::parse("5.0.10").unwrap() > Version::parse("5.0.2").unwrap());
        assert!(Version::parse("5.10.0").unwrap() > Version::parse("5.2.99").unwrap());
        assert!(Version::parse("6.0.0").unwrap() > Version::parse("5.99.99").unwrap());
        assert_eq!(Version::parse("5.0.0").unwrap(), Version(5, 0, 0));
        for invalid in [
            "5",
            "5.0",
            "5.0.0.1",
            "v5.0.0",
            "5.0.0-beta",
            "5.0.01",
            "5.0.+1",
            "5..1",
        ] {
            assert!(Version::parse(invalid).is_err(), "accepted {invalid}");
        }
    }

    #[test]
    fn verifies_ed25519_over_raw_sha256() -> Result<()> {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let _env = EnvOverride::new(
            "SYNCSTAGE_UPDATE_PUBKEY_B64",
            &STANDARD.encode(key.public_key()),
        );
        let digest = Sha256::digest(b"zip bytes");
        let mut package = Package {
            url: String::new(),
            sha256: format!("{digest:x}"),
            signature: STANDARD.encode(key.sign(&digest).as_ref()),
            size: 9,
        };
        verify_package(&package, digest.as_ref())?;
        let message = format!("SyncStage-Update-v1\n6.0.1\n6.0.0\npatch\n9\n{digest:x}");
        let signature = STANDARD.encode(key.sign(message.as_bytes()).as_ref());
        verify_policy("6.0.1", "6.0.0", "patch", &package, &signature)?;
        for (version, minimum, kind) in [
            ("6.0.2", "6.0.0", "patch"),
            ("6.0.1", "6.0.1", "patch"),
            ("6.0.1", "6.0.0", "full"),
        ] {
            assert!(verify_policy(version, minimum, kind, &package, &signature).is_err());
        }
        package.size += 1;
        assert!(verify_policy("6.0.1", "6.0.0", "patch", &package, &signature).is_err());
        package.size -= 1;
        let root = tempdir()?;
        let path = root.path().join("update.zip");
        fs::write(&path, b"zip bytes")?;
        let held = cached_archive(&path, &package)?;
        assert!(File::create(&path).is_err());
        drop(held);
        fs::write(&path, b"bad bytes")?;
        assert!(cached_archive(&path, &package).is_err());
        fs::write(&path, b"zip")?;
        assert!(cached_archive(&path, &package).is_err());
        let altered = Sha256::digest(b"altered zip bytes");
        assert!(
            verify_package(&package, altered.as_ref())
                .unwrap_err()
                .to_string()
                .contains("SHA-256")
        );
        package.sha256 = format!("{altered:x}");
        assert!(
            verify_package(&package, altered.as_ref())
                .unwrap_err()
                .to_string()
                .contains("Ed25519")
        );
        package.sha256 = format!("{digest:x}");
        package.signature = STANDARD.encode(key.sign(package.sha256.as_bytes()).as_ref());
        assert!(verify_package(&package, digest.as_ref()).is_err());
        Ok(())
    }

    fn zip_file(entries: &[(&str, &[u8])]) -> Result<File> {
        let mut writer = ZipWriter::new(tempfile::tempfile()?);
        for (name, bytes) in entries {
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer.start_file(*name, options)?;
            writer.write_all(bytes)?;
        }
        Ok(writer.finish()?)
    }

    // Run in a child process so neither the real Windows profile nor other
    // parallel tests can be affected by the temporary component directories.
    #[test]
    fn regular_patch_preserves_components_and_device_grant() -> Result<()> {
        const CHILD: &str = "SYNCSTAGE_COMPONENT_TEST_CHILD";
        if env::var_os(CHILD).is_none() {
            let root = tempdir()?;
            let status = Command::new(env::current_exe()?)
                .args([
                    "--exact",
                    "updater::tests::regular_patch_preserves_components_and_device_grant",
                ])
                .env(CHILD, "1")
                .env("LOCALAPPDATA", root.path())
                .status()?;
            ensure!(status.success(), "component preservation test failed");
            return Ok(());
        }
        let root = tempdir()?;
        let _isolated = EnvOverride::new("LOCALAPPDATA", root.path().to_str().unwrap());
        let base = root.path().join("app");
        let staged = root.path().join("stage");
        let local = updates_dir()?.parent().unwrap().to_owned();
        let pin: Value = serde_json::from_str(include_str!("../codec/codec-lock.json"))?;
        let cache = local
            .join("components")
            .join(&pin["sha256"].as_str().unwrap()[..16]);
        fs::create_dir_all(&cache)?;
        let mut files = vec![
            local.join("components/rtx/previous/SyncStageVsr.exe"),
            local.join("components/rtx/current/nvngx_vsr.dll"),
            local.join("host-device.dat"),
            local.join("host-device.pending"),
            local.join("cinema-account.dat"),
            local.join("bin/yt-dlp.exe"),
            base.join("resources/bin/rtx/nvngx_vsr.dll"),
            base.join("resources/bin/gaming/component.json"),
            base.join("resources/bin/codec/SyncStageDecode.exe"),
        ];
        for path in &files {
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, b"retained")?;
        }
        let mut real = false;
        if let Some(dir) = env::var_os("SYNCSTAGE_TEST_CODEC_DIR") {
            let dir = PathBuf::from(dir);
            for name in pin["files"].as_object().unwrap().keys() {
                let target = cache.join(name);
                fs::copy(dir.join(name), &target)?;
                files.push(target);
            }
            real = true;
        } else {
            let path = cache.join("SyncStageDecode.exe");
            fs::write(&path, b"downloaded")?;
            files.push(path);
        }
        let snapshot = || -> Result<Vec<_>> {
            files
                .iter()
                .map(|path| {
                    Ok((
                        fs::metadata(path)?.modified()?,
                        sha2::Sha256::digest(fs::read(path)?),
                    ))
                })
                .collect()
        };
        let before = snapshot()?;
        let verify = || -> Result<()> {
            assert_eq!(snapshot()?, before);
            if real {
                assert_eq!(crate::codec::locate(&base), Some(cache.clone()));
            }
            Ok(())
        };
        if let Some(source) = env::var_os("SYNCSTAGE_TEST_PREVIOUS_PATCH_ZIP") {
            let previous = root.path().join("previous");
            extract_archive(File::open(source)?, &previous)?;
            fs::rename(previous.join(EXE), base.join(EXE))?;
            fs::rename(previous.join(WEB_DIST), base.join(WEB_DIST))?;
        } else {
            fs::create_dir_all(base.join(WEB_DIST))?;
            fs::write(base.join(EXE), b"old")?;
            fs::write(base.join(WEB_DIST).join("index.html"), b"old")?;
        }
        let fingerprints = |dir: &Path| -> Result<_> {
            Ok((
                Sha256::digest(fs::read(dir.join(EXE))?),
                Sha256::digest(fs::read(dir.join(WEB_DIST).join("index.html"))?),
            ))
        };
        let baseline = fingerprints(&base)?;
        let patch = match env::var_os("SYNCSTAGE_TEST_PATCH_ZIP") {
            Some(path) => File::open(path)?,
            None => zip_file(&[(EXE, b"new"), ("resources/web-dist/index.html", b"new")])?,
        };
        extract_archive(patch, &staged)?;
        let candidate = fingerprints(&staged)?;
        assert_ne!(candidate, baseline);
        verify()?;
        assert!(atomic_swap(&base, &staged, || bail!("relaunch failed")).is_err());
        assert_eq!(fingerprints(&base)?, baseline);
        verify()?;
        atomic_swap(&base, &staged, || Ok(()))?;
        fs::write(base.join(TRIAL), [])?;
        restore_trial(&base)?;
        assert_eq!(fingerprints(&base)?, baseline);
        verify()?;
        atomic_swap(&base, &staged, || Ok(()))?;
        clean_backups(&base);
        assert!(!base.join(format!("{EXE}.old")).exists());
        assert_eq!(fingerprints(&base)?, candidate);
        verify()
    }

    #[test]
    fn failed_first_launch_restores_only_updated_components() -> Result<()> {
        for binary in [true, false] {
            let root = tempdir()?;
            let base = root.path();
            fs::create_dir_all(base.join(WEB_DIST))?;
            fs::write(base.join(EXE), b"original")?;
            fs::write(base.join(WEB_DIST).join("index.html"), b"original")?;
            let staged = base.join("staged");
            fs::create_dir_all(staged.join(WEB_DIST))?;
            fs::write(staged.join(WEB_DIST).join("index.html"), b"replacement")?;
            if binary {
                fs::write(staged.join(EXE), b"replacement")?;
            }
            atomic_swap(base, &staged, || Ok(()))?;
            fs::write(base.join(TRIAL), [])?;
            restore_trial(base)?;
            assert_eq!(fs::read(base.join(EXE))?, b"original");
            assert_eq!(
                fs::read(base.join(WEB_DIST).join("index.html"))?,
                b"original"
            );
            assert!(!base.join(TRIAL).exists());
        }
        Ok(())
    }

    #[test]
    fn extracts_an_allowed_patch() -> Result<()> {
        let root = tempdir()?;
        let staged = root.path().join("staged");
        extract_archive(
            zip_file(&[
                (EXE, b"new exe"),
                ("resources/web-dist/index.html", b"new web"),
            ])?,
            &staged,
        )?;
        assert_eq!(fs::read(staged.join(EXE))?, b"new exe");
        assert_eq!(
            fs::read(staged.join(WEB_DIST).join("index.html"))?,
            b"new web"
        );
        Ok(())
    }

    #[test]
    fn rejects_zip_slip_and_unexpected_paths() -> Result<()> {
        let root = tempdir()?;
        let names = [
            "../escaped",
            "resources/web-dist/../../escaped",
            "/SyncStage3D.exe",
            "C:/SyncStage3D.exe",
            "resources\\web-dist\\..\\escaped",
            "resources/web-dist/index.html:alternate",
            "resources/web-dist/NUL.txt",
            "resources/web-dist/.. /escaped",
            "resources/bin/other.exe",
            "resources/bin/codec/SyncStageDecode.exe",
            "components/decoder/avcodec-63.dll",
            "host-device.dat",
            "cinema-account.dat",
            "scripts/manage-room-devices.py",
        ];
        for (index, name) in names.into_iter().enumerate() {
            let staged = root.path().join(format!("staged-{index}"));
            let error = extract_archive(zip_file(&[(name, b"unexpected")])?, &staged).unwrap_err();
            assert!(error.to_string().contains("路径"), "{name}: {error:#}");
        }
        assert!(!root.path().join("escaped").exists());
        let mut writer = ZipWriter::new(tempfile::tempfile()?);
        writer.add_symlink(
            "resources/web-dist/link",
            "../../outside",
            SimpleFileOptions::default(),
        )?;
        let error =
            extract_archive(writer.finish()?, &root.path().join("staged-link")).unwrap_err();
        assert!(error.to_string().contains("特殊文件"), "{error:#}");
        Ok(())
    }

    #[test]
    fn interruption_between_components_preserves_original_pair() -> Result<()> {
        let root = tempdir()?;
        let dir = root.path();
        let staged = dir.join("patch");
        for (base, bytes) in [(dir, b"old"), (&staged, b"new")] {
            fs::create_dir_all(base.join(WEB_DIST))?;
            fs::write(base.join(EXE), bytes)?;
            fs::write(base.join(WEB_DIST).join("index.html"), bytes)?;
        }
        assert!(require_space(dir, u64::MAX).is_err());
        let mut web = Replacement::prepare(dir, &staged, WEB_DIST)?;
        File::create_new(dir.join(SWAPPING))?;
        web.activate()?;
        assert!(atomic_swap(dir, &staged, || Ok(())).is_err());
        assert!(recover_interrupted(dir)?);
        assert!(!recover_interrupted(dir)?);
        assert_eq!(fs::read(dir.join(WEB_DIST).join("index.html"))?, b"old");
        assert_eq!(fs::read(dir.join(EXE))?, b"old");
        assert!(!dir.join(TRIAL).exists());
        Ok(())
    }

    #[test]
    fn swaps_and_rolls_back_both_components() -> Result<()> {
        let root = tempdir()?;
        let base = root.path().join("installed");
        let staged = root.path().join("staged");
        for (dir, contents) in [(&base, "old"), (&staged, "new")] {
            let web = dir.join(WEB_DIST);
            fs::create_dir_all(&web)?;
            fs::write(dir.join(EXE), contents)?;
            fs::write(web.join("index.html"), contents)?;
        }
        let index = base.join(WEB_DIST).join("index.html");
        let exe = base.join(EXE);
        let result = atomic_swap(&base, &staged, || {
            assert_eq!(fs::read_to_string(&exe)?, "new");
            assert_eq!(fs::read_to_string(&index)?, "new");
            bail!("simulated relaunch failure")
        });
        assert_eq!(
            result.unwrap_err().to_string(),
            "simulated relaunch failure"
        );
        assert_eq!(fs::read_to_string(&exe)?, "old");
        assert_eq!(fs::read_to_string(&index)?, "old");
        for name in [EXE, WEB_DIST] {
            assert!(!base.join(format!("{name}.old")).exists());
            assert!(!base.join(format!("{name}.new")).exists());
        }
        atomic_swap(&base, &staged, || Ok(()))?;
        assert_eq!(fs::read_to_string(exe)?, "new");
        assert_eq!(fs::read_to_string(index)?, "new");
        assert_eq!(fs::read_to_string(base.join(format!("{EXE}.old")))?, "old");
        assert_eq!(
            fs::read_to_string(base.join(format!("{WEB_DIST}.old/index.html")))?,
            "old"
        );
        Ok(())
    }

    #[tokio::test]
    async fn signed_background_update_lifecycle() -> Result<()> {
        const CHILD: &str = "SYNCSTAGE_STAGING_TEST_CHILD";
        if env::var_os(CHILD).is_none() {
            let status = Command::new(env::current_exe()?)
                .args([
                    "--exact",
                    "updater::tests::signed_background_update_lifecycle",
                ])
                .env(CHILD, "1")
                .status()?;
            ensure!(status.success(), "staging test failed");
            return Ok(());
        }
        let root = tempdir()?;
        let _isolated = EnvOverride::new("LOCALAPPDATA", root.path().to_str().unwrap());
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let _pubkey = EnvOverride::new(
            "SYNCSTAGE_UPDATE_PUBKEY_B64",
            &STANDARD.encode(key.public_key()),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        let bytes = b"test-data";
        let digest = Sha256::digest(bytes);
        let id = format!("{digest:x}");
        let version = "99.0.1";
        let message = format!("SyncStage-Update-v1\n{version}\n5.3.0\npatch\n9\n{id}");
        let signature = STANDARD.encode(key.sign(message.as_bytes()).as_ref());
        let mut mock = json!({"version":version, "minSupportedVersion":"5.3.0",
            "publishedAt":"2026-12-09", "notes":"test", "policySignature":signature,
            "patch":{"url":format!("{origin}/patch.zip"),"size":bytes.len(),"sha256":id,
                "signature":STANDARD.encode(key.sign(&digest).as_ref())}});
        let mut lane = json!({"paused":false,"target":mock,"percent":5});
        let offer = rollout::select(&lane, 4)?.unwrap();
        assert!(
            offer
                .package
                .url
                .ends_with("/updates/SyncStage3D-patch-99.0.1.zip")
        );
        assert!(rollout::select(&lane, 5)?.is_err());
        lane["previous"] = mock.clone();
        assert!(rollout::select(&lane, 5)?.is_ok());
        lane["target"]["minSupportedVersion"] = json!("99.0.1");
        assert!(rollout::select(&lane, 0).is_err());
        let signed = mock.clone();
        mock["policySignature"] = Value::Null;
        let routes = Router::new()
            .route("/release", get(move || async move { Json(signed) }))
            .route("/legacy", get(move || async move { Json(mock) }))
            .route("/patch.zip", get(|| async { &b"test-data"[..] }));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await });
        let client = Client::builder().no_proxy().build()?;
        let queue = Queue::disconnected();
        let _url = EnvOverride::new("SYNCSTAGE_UPDATE_URL", &format!("{origin}/release"));
        let prepare = || prepare_update(&client, &queue, Some(version), Some(&id), true, false);
        assert!(
            prepare_update(&client, &queue, Some(version), Some("wrong"), true, false)
                .await
                .is_err()
        );
        let first = prepare().await?;
        assert_eq!(first["automatic"], true);
        assert_eq!(first["reused"], false);
        assert_eq!(prepare().await?["reused"], true);
        assert_eq!(
            prepare_update(&client, &queue, Some(version), Some(&id), false, true).await?["reused"],
            false
        );
        PREPARED.lock().unwrap().take();
        let dir = updates_dir()?;
        fs::write(dir.join(version).join("update.zip"), b"bad data!")?;
        assert_eq!(prepare().await?["reused"], false);
        let confirm = || confirm_target(&client, &dir, version, &id, Some(&signature), true);
        let marker = confirm().await?;
        {
            let _withdrawn = EnvOverride::new("SYNCSTAGE_UPDATE_URL", &format!("{origin}/legacy"));
            assert!(confirm().await.is_err());
            assert!(prepare().await.is_err());
            assert_eq!(
                prepare_update(&client, &queue, Some(version), None, false, false).await?["automatic"],
                false
            );
        }
        File::create_new(marker)?;
        assert!(!prepare().await?["automatic"].as_bool().unwrap());
        assert!(confirm().await.is_err());
        confirm_target(&client, &dir, version, &id, Some(&signature), false).await?;
        PREPARED.lock().unwrap().take();
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn checks_updates_over_mock_http() -> Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        let mut mock = json!({
            "version": "99.0.1", "minSupportedVersion": "99.0.0",
            "publishedAt": "2026-12-09T11:00:00Z", "notes": "测试更新",
            "patch": {"url": format!("{origin}/patch.zip"), "size": 125, "sha256": "00".repeat(32), "signature": STANDARD.encode([0; 64])},
            "full": {"url": format!("{origin}/full.zip"), "size": 320, "sha256": "00".repeat(32), "signature": STANDARD.encode([0; 64])}
        });
        let with_patch = mock.clone();
        mock["version"] = json!(CURRENT_VERSION);
        mock["minSupportedVersion"] = json!(CURRENT_VERSION);
        mock["patch"] = Value::Null;
        let routes = Router::new()
            .route("/patch.json", get(move || async move { Json(with_patch) }))
            .route("/full.json", get(move || async move { Json(mock) }));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await });
        let client = Client::builder().no_proxy().build()?;
        let source = format!("{origin}/patch.json");
        let result = {
            let _env = EnvOverride::new("SYNCSTAGE_UPDATE_URL", &source);
            check_for_update(&client).await
        };
        assert_eq!(
            result,
            json!({
                "ok": true, "available": true, "currentVersion": CURRENT_VERSION,
                "latestVersion": "99.0.1", "minSupportedVersion": "99.0.0", "forceUpdate": true,
                "notes": "测试更新", "publishedAt": "2026-12-09T11:00:00Z", "packageKind": "patch",
                "downloadSize": 125, "sourceUrl": source, "automatic":false, "packageId":"00".repeat(32)
            })
        );
        let _env = EnvOverride::new("SYNCSTAGE_UPDATE_URL", &format!("{origin}/full.json"));
        let result = check_for_update(&client).await;
        assert_eq!(result["available"], false);
        assert_eq!(result["forceUpdate"], false);
        assert_eq!(result["packageKind"], "full");
        assert_eq!(result["downloadSize"], 320);
        let _env = EnvOverride::new("SYNCSTAGE_UPDATE_URL", &format!("{origin}/missing"));
        let result = check_for_update(&client).await;
        assert_eq!(result["ok"], false);
        assert_eq!(result["currentVersion"], CURRENT_VERSION);
        assert!(result["error"].as_str().unwrap().contains("404"));
        server.abort();
        Ok(())
    }
}
