use super::{nas_library::command, types::*};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{fs, sync::Mutex, time::timeout};

type Starter = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static [&'static str],
);
const STARTERS: &[Starter] = &[
    (
        "builtin_ooooh",
        "😮哦！哦！哦！",
        "meme",
        "😮",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.35*sin(2*PI*(240+110*t)*t):d=1.8",
            "-af",
            "afade=t=out:st=1.4:d=0.4",
        ],
    ),
    (
        "builtin_airhorn",
        "赛场空气喇叭",
        "cheer",
        "📯",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.35*sin(2*PI*440*t)+0.25*sin(2*PI*554*t)+0.2*sin(2*PI*659*t):d=0.9",
            "-af",
            "afade=t=out:st=0.55:d=0.35",
        ],
    ),
    (
        "builtin_fail",
        "下饭悲伤长号",
        "meme",
        "🎺",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.4*sin(2*PI*(380*exp(-0.55*t))*t):d=1.25",
            "-af",
            "afade=t=out:st=0.85:d=0.4",
        ],
    ),
    (
        "builtin_rimshot",
        "冷场鼓点 Ba-Dum-Tss",
        "meme",
        "🥁",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=white:duration=0.8:amplitude=0.3",
            "-af",
            "afade=t=out:st=0.4:d=0.4",
        ],
    ),
    (
        "builtin_laugh",
        "全场爆笑罐头",
        "meme",
        "🤣",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=pink:duration=1.2:amplitude=0.28",
            "-af",
            "bandpass=f=1100:width_type=h:w=700,afade=t=out:st=0.8:d=0.4",
        ],
    ),
    (
        "builtin_crickets",
        "尴尬冷场蟋蟀",
        "meme",
        "🦗",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.25*sin(2*PI*4200*t)*abs(sin(2*PI*6*t)):d=1.4",
            "-af",
            "afade=t=out:st=1.0:d=0.4",
        ],
    ),
    (
        "builtin_gong",
        "卧槽震撼铜锣",
        "meme",
        "💥",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.4*sin(2*PI*140*t)*exp(-1.5*t)+0.25*sin(2*PI*295*t)*exp(-2.0*t):d=1.5",
            "-af",
            "afade=t=out:st=1.1:d=0.4",
        ],
    ),
    (
        "builtin_alert",
        "高能警报拉响",
        "meme",
        "🚨",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.35*sin(2*PI*(820+200*sin(2*PI*4*t))*t):d=1.0",
            "-af",
            "afade=t=out:st=0.75:d=0.25",
        ],
    ),
    (
        "builtin_cheer",
        "球场雷动欢呼",
        "cheer",
        "🎉",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=pink:duration=1.4:amplitude=0.32",
            "-af",
            "bandpass=f=1250:width_type=h:w=850,afade=t=in:st=0:d=0.15,afade=t=out:st=0.9:d=0.5",
        ],
    ),
    (
        "builtin_clap",
        "666 全场掌声",
        "cheer",
        "👏",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=white:duration=1.3:amplitude=0.28",
            "-af",
            "bandpass=f=1600:width_type=h:w=900,afade=t=out:st=0.9:d=0.4",
        ],
    ),
    (
        "builtin_fireworks",
        "绝杀巨幕烟花",
        "cheer",
        "🎆",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=brown:duration=1.5:amplitude=0.4",
            "-af",
            "lowpass=f=900,afade=t=out:st=0.9:d=0.6",
        ],
    ),
    (
        "builtin_boo",
        "全场倒彩嘘声",
        "boo",
        "🍅",
        &[
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.35*sin(2*PI*(210-65*t)*t)+0.18*sin(2*PI*(105-32*t)*t):d=1.2",
            "-af",
            "afade=t=out:st=0.8:d=0.4",
        ],
    ),
];

pub struct SoundboardStore {
    dir: PathBuf,
    meta: PathBuf,
    items: Mutex<Vec<Value>>,
}

struct PendingFile(PathBuf);
impl Drop for PendingFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub struct Upload {
    pub bytes: axum::body::Bytes,
    pub filename: String,
    pub fields: HashMap<String, String>,
}

impl Upload {
    pub fn field<'a>(&'a self, field: &str, default: &'a str) -> &'a str {
        self.fields
            .get(field)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
            .unwrap_or(default)
    }
    pub fn encrypted(&self) -> bool {
        self.field("encrypted", "") == "true"
    }
}

impl SoundboardStore {
    pub async fn new(data: &Path, assets: Option<&Path>) -> Result<Self> {
        let dir = data.join("sounds");
        let meta = data.join("sounds.json");
        fs::create_dir_all(&dir).await?;
        let existing: Vec<Value> = match fs::read(&meta).await {
            Ok(raw) => serde_json::from_slice(&raw).unwrap_or_default(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        let mut items = Vec::with_capacity(STARTERS.len() + existing.len());
        for &(id, name, category, emoji, synth) in STARTERS {
            let filename = format!("{id}.mp3");
            let out = dir.join(&filename);
            match assets.map(|a| a.join(&filename)).filter(|p| p.is_file()) {
                Some(source) => copy_asset(&source, &out).await?,
                None if !out.is_file() => {
                    let pending = PendingFile(dir.join(format!(".{id}.tmp.mp3")));
                    let mut ffmpeg = command("ffmpeg");
                    ffmpeg
                        .args(["-y", "-loglevel", "error"])
                        .args(synth)
                        .arg(&pending.0);
                    if timeout(Duration::from_secs(8), ffmpeg.output())
                        .await
                        .is_ok_and(|r| r.is_ok_and(|o| o.status.success()))
                    {
                        let _ = fs::rename(&pending.0, &out).await;
                    }
                }
                None => {}
            }
            items.push(
                json!({"id":id,"name":name,"category":category,"emoji":emoji,
                "url":format!("/uploads/sounds/{filename}"),"builtin":true,"encrypted":false}),
            );
        }
        if let Some(assets) = assets {
            let mut files = fs::read_dir(assets).await?;
            while let Some(file) = files.next_entry().await? {
                let name = file.file_name();
                let text = name.to_string_lossy();
                if text.starts_with("sfx_")
                    && text.ends_with(".mp3")
                    && file.file_type().await?.is_file()
                {
                    copy_asset(&file.path(), &dir.join(name)).await?;
                }
            }
        }
        items.extend(existing.into_iter().filter(|item| item["builtin"] != true));
        let store = Self {
            dir,
            meta,
            items: Mutex::new(items),
        };
        store.save(&store.items.lock().await).await?;
        Ok(store)
    }

    async fn save(&self, items: &[Value]) -> Result<()> {
        let tmp = PendingFile(self.meta.with_extension("json.tmp"));
        fs::write(&tmp.0, serde_json::to_vec_pretty(items)?).await?;
        fs::rename(&tmp.0, &self.meta).await?;
        Ok(())
    }

    pub async fn list(&self) -> Vec<Value> {
        self.items.lock().await.clone()
    }

    pub async fn get(&self, id: &str) -> Option<Value> {
        self.items
            .lock()
            .await
            .iter()
            .find(|item| item["id"] == id)
            .cloned()
    }

    pub async fn add(&self, upload: Upload, user: &User) -> Result<Value> {
        let id = id("snd_", 6);
        let encrypted = upload.encrypted();
        let ext = if encrypted { "enc" } else { "mp3" };
        let filename = format!("{id}.{ext}");
        let output = PendingFile(self.dir.join(&filename));
        let original = upload
            .filename
            .rsplit_once('.')
            .filter(|(_, e)| !e.is_empty())
            .map_or(upload.filename.as_str(), |(stem, _)| stem);
        let name = text_limit(upload.field("name", original).trim(), 32);
        let mut item = json!({
            "id":id,"name": match (encrypted, name.as_str()) {
                (true, _) => "[E2EE 加密音频]", (_, "") => "自定义音频", (_, name) => name,
            },
            "category":upload.field("category", "custom"),
            "emoji":if encrypted { "🔒" } else { upload.field("emoji", "🔊") },
            "url":format!("/uploads/sounds/{filename}"), "builtin":false, "encrypted":encrypted,
            "uploadedBy":user.nickname, "uploadedByUserId":user.user_id, "createdAt":now(),
        });
        if encrypted {
            item["encryptedMeta"] = json!(upload.field("encryptedMeta", ""));
            item["mimeType"] = json!(upload.field("mimeType", "audio/webm"));
            fs::write(&output.0, &upload.bytes).await?;
        } else {
            let input = PendingFile(self.dir.join(format!(".{id}.upload")));
            fs::write(&input.0, &upload.bytes).await?;
            let mut ffmpeg = command("ffmpeg");
            ffmpeg
                .args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-i",
                ])
                .arg(&input.0)
                .args([
                    "-vn",
                    "-af",
                    "loudnorm=I=-16:TP=-1.5:LRA=11",
                    "-codec:a",
                    "libmp3lame",
                    "-b:a",
                    "128k",
                ])
                .arg(&output.0)
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            ensure!(
                timeout(Duration::from_secs(60), ffmpeg.status())
                    .await??
                    .success(),
                "ffmpeg audio conversion failed"
            );
        }
        let mut items = self.items.lock().await;
        let mut next = items.clone();
        next.push(item.clone());
        self.save(&next).await?;
        *items = next;
        // The file is now owned by the persisted catalog.
        let mut output = output;
        output.0.clear();
        Ok(item)
    }

    pub async fn remove(&self, id: &str) -> Result<bool> {
        let mut items = self.items.lock().await;
        let Some(pos) = items
            .iter()
            .position(|item| item["id"] == id && item["builtin"] != true)
        else {
            return Ok(false);
        };
        let mut next = items.clone();
        let removed = next.remove(pos);
        self.save(&next).await?;
        *items = next;
        if let Some(filename) = Path::new(str_value(&removed["url"])).file_name() {
            let _ = fs::remove_file(self.dir.join(filename)).await;
        }
        Ok(true)
    }
}

async fn copy_asset(src: &Path, out: &Path) -> Result<()> {
    let size = fs::metadata(src).await?.len();
    if !fs::metadata(out).await.is_ok_and(|m| m.len() == size) {
        fs::copy(src, out).await?;
    }
    Ok(())
}
