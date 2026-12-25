//! Pinned decoder and RTX components. No URL, executable name or digest comes from JS.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};
use tokio::sync::Mutex;
use zip::ZipArchive;

#[derive(Deserialize)]
struct Pin {
    #[serde(default, rename = "bundledWorkerSha256")]
    bundled_worker: Option<String>,
    #[serde(default)]
    previous: Option<Box<Pin>>,
    size: usize,
    sha256: String,
    files: BTreeMap<String, String>,
}
static PIN: LazyLock<Pin> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../codec/codec-lock.json"))
        .expect("compiled decoder manifest")
});
static RTX: LazyLock<Pin> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../rtx/rtx-lock.json")).expect("compiled RTX manifest")
});
static DECODER_INSTALL: Mutex<()> = Mutex::const_new(());
static RTX_INSTALL: Mutex<()> = Mutex::const_new(());
const RTX_LIMIT: u64 = 24 * 1024 * 1024;
const LIMIT: u64 = 4 * 1024 * 1024;

fn cache_root() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("SyncStage3D/components"))
}
fn cache() -> Option<PathBuf> {
    Some(cache_root()?.join(&PIN.sha256[..16]))
}
fn rtx_dir() -> Option<PathBuf> {
    Some(cache_root()?.join("rtx").join(&RTX.sha256[..16]))
}
fn sha(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn plain(path: &Path, dir: bool) -> bool {
    use std::os::windows::fs::MetadataExt;
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.file_attributes() & 0x400 == 0
            && if dir {
                m.is_dir()
            } else {
                m.is_file() && m.len() <= RTX_LIMIT
            }
    })
}
fn valid(dir: &Path, pin: &Pin) -> bool {
    validate_files(dir, pin, false)
}
fn validate_files(dir: &Path, pin: &Pin, bundled: bool) -> bool {
    plain(dir, true)
        && fs::read_dir(dir).is_ok_and(|e| e.count() == pin.files.len())
        && pin.files.iter().all(|(name, hash)| {
            let f = dir.join(name);
            plain(&f, false)
                && fs::metadata(&f).is_ok_and(|m| m.len() <= pin.limit())
                && fs::read(f).is_ok_and(|bytes| {
                    let digest = sha(&bytes);
                    digest == *hash || (bundled && name == "SyncStageDecode.exe"
                        && pin.bundled_worker.as_ref() == Some(&digest))
                })
        })
}
pub(crate) fn locate(root: &Path) -> Option<PathBuf> {
    let bundled = root.join("resources/bin/codec");
    if validate_files(&bundled, &PIN, true) {
        return Some(bundled);
    }
    cache().filter(|d| valid(d, &PIN))
}
fn inspect() -> Result<Value> {
    let app = std::env::current_exe()?;
    let dir = locate(app.parent().context("application directory")?);
    Ok(json!({"installed":dir.is_some(),"size":PIN.size,"version":&PIN.sha256[..16]}))
}
pub(crate) async fn status() -> Result<Value> {
    tokio::task::spawn_blocking(inspect).await?
}

impl Pin {
    fn limit(&self) -> u64 {
        if self.files.contains_key("SyncStageVsr.exe") {
            RTX_LIMIT
        } else {
            LIMIT
        }
    }
}

// Windows can keep the worker directory open briefly after process exit.
fn move_component(from: &Path, to: &Path) -> std::io::Result<()> {
    for delay in [40, 80, 160, 320, 640, 1000] {
        match fs::rename(from, to) {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) => {
                std::thread::sleep(Duration::from_millis(delay))
            }
            result => return result,
        }
    }
    fs::rename(from, to)
}
fn unpack(
    bytes: &[u8],
    dest: &Path,
    pin: &Pin,
    probe: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    ensure!(
        bytes.len() == pin.size && sha(bytes) == pin.sha256,
        "组件校验失败"
    );
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() == pin.files.len(), "组件文件数不符");
    let parent = dest.parent().context("component directory")?;
    fs::create_dir_all(parent)?;
    ensure!(plain(parent, true), "组件目录无效");
    let stage = parent.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&stage)?;
    let result = (|| -> Result<()> {
        let mut left = pin.limit();
        for i in 0..zip.len() {
            let f = zip.by_index(i)?;
            let name = f.name()?.into_owned();
            ensure!(
                !name.starts_with('.')
                    && name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
                "无效文件名"
            );
            ensure!(!stage.join(&name).exists(), "组件文件重复");
            let hash = pin.files.get(&name).context("未知组件文件")?;
            ensure!(
                f.is_file() && !f.is_symlink() && f.size() <= left,
                "无效组件文件"
            );
            let mut data = Vec::new();
            f.take(left + 1).read_to_end(&mut data)?;
            ensure!(
                data.len() as u64 <= left && sha(&data) == *hash,
                "组件内容不符"
            );
            left -= data.len() as u64;
            fs::write(stage.join(name), data)?;
        }
        ensure!(valid(&stage, pin), "组件不完整");
        if valid(dest, pin) {
            return Ok(());
        }
        probe(&stage)?;
        ensure!(valid(&stage, pin), "验证后组件被修改");
        // Never overwrite a running worker. Keep an invalid installation for diagnosis.
        if dest.exists() {
            ensure!(plain(dest, true), "组件路径无效");
            fs::rename(
                dest,
                parent.join(format!("invalid-{}", uuid::Uuid::new_v4())),
            )?;
        }
        move_component(&stage, dest)?;
        Ok(())
    })();
    if stage.exists() {
        for name in pin.files.keys() {
            let _ = fs::remove_file(stage.join(name));
        }
        let _ = fs::remove_dir(stage);
    }
    result
}

async fn download(
    client: &reqwest::Client,
    url: &str,
    pin: &Pin,
    progress: impl Fn(usize),
) -> Result<Vec<u8>> {
    ensure!(
        pin.size > 0 && pin.size as u64 <= pin.limit(),
        "无效下载大小"
    );
    let mut r = client
        .get(url)
        .timeout(Duration::from_secs(if pin.limit() == RTX_LIMIT {
            90
        } else {
            12
        }))
        .send()
        .await?
        .error_for_status()?;
    ensure!(
        r.status().as_u16() == 200 && r.content_length().is_none_or(|n| n == pin.size as u64),
        "组件长度不符"
    );
    let mut data = Vec::with_capacity(pin.size);
    let mut previous = 0;
    while let Some(b) = r.chunk().await? {
        ensure!(data.len() + b.len() <= pin.size, "组件超出大小限制");
        data.extend_from_slice(&b);
        let percent = data.len() * 100 / pin.size;
        if percent >= previous + 5 || percent == 100 {
            previous = percent;
            progress(percent);
        }
    }
    ensure!(
        data.len() == pin.size && sha(&data) == pin.sha256,
        "组件校验失败"
    );
    Ok(data)
}
#[derive(Clone, Copy)]
pub(crate) enum Component {
    Decoder,
    Rtx,
}

fn url_for(component: Component) -> Option<String> {
    const BASE: &str = "https://cinema.superbingbing.cn:12443/updates";
    match component {
        Component::Decoder => Some(format!(
            "{BASE}/syncstage-decoder-win64-v2-{}.zip",
            &PIN.sha256[..16]
        )),
        Component::Rtx => {
            // Only a build explicitly approved for this exact asset advertises it.
            let file = format!("syncstage-rtx-win64-v1-{}.zip", &RTX.sha256[..16]);
            #[cfg(debug_assertions)]
            if let Some(port) = std::env::var("SYNCSTAGE_TEST_RTX_PORT")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
            {
                return Some(format!("http://127.0.0.1:{port}/{file}"));
            }
            (option_env!("SYNCSTAGE_RTX_PUBLISHED") == Some(RTX.sha256.as_str()))
                .then(|| format!("{BASE}/{file}"))
        }
    }
}

fn probe_rtx(dir: &Path) -> Result<()> {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::Instant,
    };
    let mut child = Command::new(dir.join("SyncStageVsr.exe"))
        .arg("--self-test")
        .current_dir(dir)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            let mut message = String::new();
            child
                .stdout
                .take()
                .context("probe pipe")?
                .take(128)
                .read_to_string(&mut message)?;
            ensure!(
                status.success() && message.trim() == "SyncStage-VSR-OK",
                "RTX 画面测试未通过，请检查显卡和驱动"
            );
            return Ok(());
        }
        if started.elapsed() > Duration::from_secs(20) {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("RTX 画面测试超时");
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

// Worker selection runs on the WebView thread. Only use a download already
// checked by the asynchronous inventory, with the same file metadata.
type Stamp = Vec<(u64, std::time::SystemTime)>;
static CHECKED: std::sync::Mutex<Option<(PathBuf, Stamp)>> = std::sync::Mutex::new(None);
fn stamp(dir: &Path, pin: &Pin) -> Option<Stamp> {
    if !plain(dir, true)
        || !plain(dir.parent()?, true)
        || !plain(dir.parent()?.parent()?, true)
        || fs::read_dir(dir).ok()?.count() != pin.files.len()
    {
        return None;
    }
    pin.files
        .keys()
        .map(|name| {
            let path = dir.join(name);
            if !plain(&path, false) {
                return None;
            }
            let m = fs::metadata(path).ok()?;
            Some((m.len(), m.modified().ok()?))
        })
        .collect()
}
pub(crate) fn checked_rtx(refresh: bool) -> Option<PathBuf> {
    select_download(&cache_root()?.join("rtx"), &RTX, refresh)
}
fn select_download(parent: &Path, pin: &Pin, refresh: bool) -> Option<PathBuf> {
    // Only an explicitly approved, ABI-compatible prior version can be restored.
    std::iter::once(pin)
        .chain(pin.previous.as_deref())
        .find_map(|p| {
            let dir = parent.join(&p.sha256[..16]);
            validate_download(dir, p, refresh)
        })
}
fn validate_download(dir: PathBuf, pin: &Pin, refresh: bool) -> Option<PathBuf> {
    let current = stamp(&dir, pin)?;
    let cached = CHECKED
        .lock()
        .ok()?
        .as_ref()
        .is_some_and(|(path, s)| *path == dir && *s == current);
    if !refresh && cached {
        return Some(dir);
    }
    if !refresh || !valid(&dir, pin) || stamp(&dir, pin)? != current {
        return None;
    }
    *CHECKED.lock().ok()? = Some((dir.clone(), current));
    Some(dir)
}
pub(crate) fn rtx_info(root: &Path) -> Value {
    let bundled = root.join("resources/bin/rtx");
    if let Some(dir) = rtx_dir()
        && dir.join(".retired").exists()
        && plain(dir.parent().unwrap(), true)
        && plain(dir.parent().unwrap().parent().unwrap(), true)
    {
        cleanup_retired(&dir);
    }
    let active = checked_rtx(true);
    let downloaded = active.is_some() && active == rtx_dir();
    let previous = !downloaded && active.is_some();
    let rollback = downloaded
        && RTX.previous.as_ref().is_some_and(|p| {
            cache_root().is_some_and(|root| valid(&root.join("rtx").join(&p.sha256[..16]), p))
        });
    let current = downloaded || (!previous && valid(&bundled, &RTX));
    let has_bundle =
        bundled.join("SyncStageVsr.exe").is_file() && bundled.join("nvngx_vsr.dll").is_file();
    json!({"installed":current,"downloaded":downloaded,"bundled":has_bundle,"previous":previous,"rollback":rollback,
        "pendingRemoval":rtx_dir().is_some_and(|p|p.join(".retired").exists()),
        "damaged":!downloaded && rtx_dir().is_some_and(|p|p.join("component.json").exists()),
        "version":&RTX.sha256[..16],"size":RTX.size,"available":url_for(Component::Rtx).is_some()})
}
async fn inventory(component: Component) -> Result<Value> {
    match component {
        Component::Decoder => status().await,
        Component::Rtx => {
            tokio::task::spawn_blocking(|| {
                let exe = std::env::current_exe()?;
                Ok(rtx_info(exe.parent().context("application directory")?))
            })
            .await?
        }
    }
}
pub(crate) async fn install(component: Component) -> Result<Value> {
    install_reporting(component, |_, _| {}).await
}
pub(crate) async fn install_reporting(
    component: Component,
    report: impl Fn(&'static str, usize) + Send + Sync + 'static,
) -> Result<Value> {
    let (lock, pin, path) = match component {
        Component::Decoder => (&DECODER_INSTALL, &*PIN, cache()),
        Component::Rtx => (&RTX_INSTALL, &*RTX, rtx_dir()),
    };
    let _lock = lock.lock().await;
    let current = inventory(component).await?;
    if current["installed"] == true {
        return Ok(current);
    }
    let dest = path.context("缺少本机组件目录")?;
    let url = url_for(component).context("该组件暂未开放下载")?;
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5));
    if cfg!(debug_assertions) && url.starts_with("http://127.0.0.1:") {
        builder = builder.no_proxy();
    } else {
        builder = builder.https_only(true);
    }
    let bytes = download(&builder.build()?, &url, pin, |p| report("download", p)).await?;
    report("verify", 100);
    tokio::task::spawn_blocking(move || {
        let base = cache_root().context("组件目录")?;
        fs::create_dir_all(&base)?;
        ensure!(plain(&base, true), "组件目录无效");
        unpack(&bytes, &dest, pin, |stage| match component {
            Component::Decoder => Ok(()),
            Component::Rtx => {
                report("probe", 100);
                probe_rtx(stage)
            }
        })
    })
    .await??;
    let info = inventory(component).await?;
    ensure!(info["installed"] == true, "组件验证失败");
    Ok(info)
}

fn cleanup_retired(dir: &Path) {
    let marker = dir.join(".retired");
    if !plain(dir, true)
        || !plain(&marker, false)
        || !fs::read(&marker).is_ok_and(|bytes| sha(&bytes) == RTX.files["component.json"])
    {
        return;
    }
    for (name, digest) in &RTX.files {
        if name == "component.json" {
            continue;
        }
        let path = dir.join(name);
        if !path.exists() {
            continue;
        }
        if !plain(&path, false)
            || !fs::read(&path).is_ok_and(|bytes| sha(&bytes) == *digest)
            || fs::remove_file(&path).is_err()
        {
            return;
        }
    }
    let _ = fs::remove_file(marker);
    let _ = fs::remove_dir(dir);
}
// Only delete this exact pinned download. Never touch a bundled or prior version.
pub(crate) async fn remove_rtx() -> Result<Value> {
    let _lock = RTX_INSTALL.lock().await;
    tokio::task::spawn_blocking(|| -> Result<()> {
        let dir = rtx_dir().context("组件目录")?;
        if !dir.exists() {
            return Ok(());
        }
        ensure!(checked_rtx(true).as_ref() == Some(&dir), "组件目录已变化");
        // Invalidate first. A GPU process may still have a handle on the
        // directory even after it has released all the individual files.
        let marker = dir.join(".retired");
        move_component(&dir.join("component.json"), &marker)
            .context("组件使用中，请停止增强后重试")?;
        *CHECKED.lock().unwrap() = None;
        cleanup_retired(&dir);
        Ok(())
    })
    .await??;
    inventory(Component::Rtx).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn archive(name: &str) -> Result<(Vec<u8>, Pin)> {
        let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
        z.start_file(name, zip::write::SimpleFileOptions::default())?;
        z.write_all(b"sample")?;
        let data = z.finish()?.into_inner();
        let pin = Pin {
            bundled_worker: None,
            previous: None,
            size: data.len(),
            sha256: sha(&data),
            files: BTreeMap::from([("decoder".into(), sha(b"sample"))]),
        };
        Ok((data, pin))
    }
    #[test]
    fn updated_decoder_digest_only_applies_to_bundled_worker() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (_, mut pin) = archive("SyncStageDecode.exe")?;
        pin.files = BTreeMap::from([("SyncStageDecode.exe".into(), sha(b"original"))]);
        pin.bundled_worker = Some(sha(b"updated"));
        let worker = temp.path().join("SyncStageDecode.exe");
        fs::write(&worker, b"updated")?;
        assert!(validate_files(temp.path(), &pin, true));
        assert!(!valid(temp.path(), &pin));
        fs::write(&worker, b"unexpected")?;
        assert!(!validate_files(temp.path(), &pin, true));
        fs::write(&worker, b"original")?;
        assert!(valid(temp.path(), &pin));
        Ok(())
    }
    #[test]
    fn validates_all_files_and_keeps_previous_install() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("component");
        let (data, pin) = archive("decoder")?;
        unpack(&data, &dir, &pin, |_| Ok(()))?;
        assert!(valid(&dir, &pin));
        let (other, wrong) = archive("../escape")?;
        assert!(unpack(&other, &dir, &wrong, |_| Ok(())).is_err());
        assert!(!temp.path().join("escape").exists());
        assert!(unpack(&data[1..], &dir, &pin, |_| Ok(())).is_err());
        assert!(valid(&dir, &pin));
        fs::write(dir.join("decoder"), b"modified")?;
        assert!(!valid(&dir, &pin));
        unpack(&data, &dir, &pin, |_| Ok(()))?;
        assert!(valid(&dir, &pin));
        Ok(())
    }
    #[test]
    fn compatible_download_survives_upgrade_and_rolls_back_on_corruption() -> Result<()> {
        let base = tempfile::tempdir()?;
        let parent = base.path().join("components/rtx");
        let (old_bytes, old) = archive("decoder")?;
        let (new_bytes, mut next) = archive("worker")?;
        next.files = BTreeMap::from([("worker".into(), sha(b"sample"))]);
        let old_dir = parent.join(&old.sha256[..16]);
        let new_dir = parent.join(&next.sha256[..16]);
        unpack(&old_bytes, &old_dir, &old, |_| Ok(()))?;
        assert!(select_download(&parent, &next, true).is_none());
        next.previous = Some(Box::new(old));
        assert_eq!(select_download(&parent, &next, true), Some(old_dir.clone()));
        unpack(&new_bytes, &new_dir, &next, |_| Ok(()))?;
        assert_eq!(select_download(&parent, &next, true), Some(new_dir.clone()));
        fs::write(new_dir.join("worker"), b"corrupt")?;
        assert_eq!(select_download(&parent, &next, true), Some(old_dir));
        Ok(())
    }

    #[test]
    fn failed_probe_never_activates_update() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (data, pin) = archive("decoder")?;
        let old = temp.path().join("v1");
        let new = temp.path().join("v2");
        unpack(&data, &old, &pin, |_| Ok(()))?;
        assert!(unpack(&data, &new, &pin, |_| anyhow::bail!("unsupported GPU")).is_err());
        assert!(!new.exists() && valid(&old, &pin));
        unpack(&data, &new, &pin, |_| Ok(()))?;
        assert!(valid(&new, &pin) && valid(&old, &pin));
        assert_eq!(fs::read_dir(temp.path())?.count(), 2);
        Ok(())
    }

    // The optional hardware test uses a child process so no real user cache,
    // signed update or application directory is ever modified.
    #[cfg(debug_assertions)]
    #[tokio::test]
    #[ignore = "requires the pinned RTX archive and an RTX GPU"]
    async fn rtx_local_lifecycle() -> Result<()> {
        use std::process::Command;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let key = "SYNCSTAGE_TEST_RTX_PORT";
        if std::env::var_os("SYNCSTAGE_RTX_ISOLATED").is_none() {
            let root = tempfile::tempdir()?;
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let port = listener.local_addr()?.port();
            let file = format!("syncstage-rtx-win64-v1-{}.zip", &RTX.sha256[..16]);
            let bytes = fs::read(
                PathBuf::from(std::env::var_os("SYNCSTAGE_TEST_RTX_DIR").context("RTX fixture")?)
                    .join(&file),
            )?;
            let server = tokio::spawn(async move {
                let mut requests = 0;
                loop {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut req = [0; 4096];
                    let len = stream.read(&mut req).await.unwrap();
                    assert!(
                        String::from_utf8_lossy(&req[..len]).starts_with(&format!("GET /{file} "))
                    );
                    let mut body = bytes.clone();
                    if requests == 0 {
                        body[23] ^= 1;
                    }
                    requests += 1;
                    stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).as_bytes()).await.unwrap();
                    stream.write_all(&body).await.unwrap();
                    if requests == 3 {
                        return requests;
                    }
                }
            });
            let mut child = Command::new(std::env::current_exe()?);
            child
                .args([
                    "--exact",
                    "codec::tests::rtx_local_lifecycle",
                    "--ignored",
                    "--nocapture",
                ])
                .env(key, port.to_string())
                .env("SYNCSTAGE_RTX_ISOLATED", "1")
                .env("LOCALAPPDATA", root.path());
            let status = tokio::task::spawn_blocking(move || child.status()).await??;
            ensure!(status.success(), "RTX test failed");
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(2), server).await??,
                3
            );
            return Ok(());
        }
        let dir = rtx_dir().unwrap();
        let previous = dir.with_file_name("previous");
        fs::create_dir_all(&previous)?;
        fs::write(previous.join("old"), b"original")?;
        assert!(install(Component::Rtx).await.is_err() && !dir.exists());
        let (one, two) = tokio::join!(install(Component::Rtx), install(Component::Rtx));
        assert!(one?["downloaded"] == true && two?["downloaded"] == true);
        assert_eq!(checked_rtx(false), Some(dir.clone()));
        let path = dir.join("SyncStageVsr.exe");
        let before = fs::metadata(&path)?.modified()?;
        install(Component::Rtx).await?;
        assert_eq!(fs::metadata(&path)?.modified()?, before);
        fs::write(&path, b"broken")?;
        assert!(checked_rtx(false).is_none() && checked_rtx(true).is_none());
        assert_eq!(install(Component::Rtx).await?["installed"], true);
        assert_eq!(remove_rtx().await?["downloaded"], false);
        assert!(checked_rtx(false).is_none());
        assert_eq!(fs::read(previous.join("old"))?, b"original");
        Ok(())
    }

    #[tokio::test]
    async fn isolated_component_download() -> Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (data, pin) = archive("decoder")?;
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/component", l.local_addr()?);
        let client = reqwest::Client::builder().no_proxy().build()?;
        let body = data.clone();
        let serve = tokio::spawn(async move {
            for variant in ["ok", "corrupt", "interrupted"] {
                let (mut stream, _) = l.accept().await.unwrap();
                let mut req = [0; 2048];
                let _ = stream.read(&mut req).await.unwrap();
                let mut buf = body.clone();
                if variant == "corrupt" {
                    buf[0] ^= 1
                }
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            buf.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                if variant == "interrupted" {
                    buf.truncate(buf.len() / 2);
                }
                stream.write_all(&buf).await.unwrap();
            }
        });
        assert_eq!(download(&client, &url, &pin, |_| {}).await?, data);
        for _ in 0..2 {
            assert!(download(&client, &url, &pin, |_| {}).await.is_err());
        }
        serve.await?;
        Ok(())
    }
}
