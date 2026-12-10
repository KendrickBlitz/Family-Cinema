use serde::{Deserialize, Serialize};
use serde_json::Value;
use socketioxide::socket::Sid;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn id(prefix: &str, bytes: usize) -> String {
    let hex = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}{}", &hex[..bytes * 2])
}

pub fn str_value(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

pub fn nonempty<'a>(value: &'a Value, fallback: &'a str) -> &'a str {
    value.as_str().filter(|s| !s.is_empty()).unwrap_or(fallback)
}

pub fn number(value: &Value, fallback: f64) -> f64 {
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(fallback)
}

pub fn text_limit(value: &str, units: usize) -> String {
    let mut left = units;
    value
        .chars()
        .take_while(|c| match left.checked_sub(c.len_utf16()) {
            Some(n) => {
                left = n;
                true
            }
            None => false,
        })
        .collect()
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Host,
    Viewer,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub user_id: String,
    pub nickname: String,
    pub role: Role,
    pub can_screen_share: bool,
    pub is_lan: bool,
    pub avatar: Value,
}

#[derive(Clone)]
pub struct Session {
    pub session_id: String,
    pub user: User,
    pub socket: Option<Sid>,
    pub disconnected_at: Option<u64>,
    pub seat: Option<f64>,
    pub look: Option<TheaterLook>,
    pub drift: f64,
    pub last_event: [u64; 3],
}

pub enum Cooldown {
    Sound,
    Reaction,
    Sync,
}

impl Session {
    pub fn host(&self) -> bool {
        self.user.role == Role::Host
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Knock {
    pub knock_id: String,
    pub lobby_socket_id: Sid,
    pub nickname: String,
    pub note: String,
    pub avatar: Value,
    pub ip_masked: String,
    pub is_lan: bool,
    pub requested_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    #[serde(flatten)]
    pub user: User,
    pub seat_id: Option<f64>,
    pub drift_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub look: Option<TheaterLook>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TheaterLook {
    pub yaw: f64,
    pub pitch: f64,
    pub updated_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NasMovie {
    pub ticket: String,
    pub filename: String,
    pub duration_sec: f64,
    pub wan_profile: String,
    pub needs_remux: bool,
    pub has_subtitle: bool,
    pub audio_track_index: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSnapshot {
    pub deploy_mode: String,
    pub public_mode: bool,
    pub e2ee_required: bool,
    pub home_upload_limit_mbps: f64,
    pub wan_egress_mbps: f64,
    pub active_wan_streams: usize,
    pub source_mode: String,
    pub screen_sharer_identity: Option<String>,
    pub screen_sharer_name: Option<String>,
    pub stream_url: String,
    pub primary_audio_url: String,
    pub stream_title: String,
    pub mode: String,
    pub referer: String,
    pub encrypted_media_envelope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identities: Option<Value>,
    pub nas_movie: Option<NasMovie>,
    pub secondary_stream: Value,
    pub screen_transform: Value,
    pub is_playing: bool,
    pub base_media_time: f64,
    pub base_server_time: u64,
    pub playback_rate: f64,
    pub target_live_latency_sec: f64,
    pub curtain_open: bool,
    pub house_lights_on: bool,
    pub props_muted: bool,
    pub bgm_track: Value,
    pub server_now: u64,
    pub members: Vec<Member>,
}
