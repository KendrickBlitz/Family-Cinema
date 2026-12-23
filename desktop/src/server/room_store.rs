use super::types::*;
use serde_json::{Value, json};
use socketioxide::socket::Sid;

const SEATS: [u8; 21] = [
    11, 10, 12, 9, 13, 8, 14, 4, 3, 5, 2, 6, 1, 7, 18, 17, 19, 16, 20, 15, 21,
];
const CROPS: [&str; 4] = ["cropTop", "cropBottom", "cropLeft", "cropRight"];

// Same allowlist and patch semantics as applyAvatar in server/src/roomStore.ts.
// Missing traits are unchanged. Explicit null restores a nickname-based trait.
fn merge_avatar(base: &mut Value, patch: &Value) {
    let (Some(base), Some(patch)) = (base.as_object_mut(), patch.as_object()) else {
        return;
    };
    for (key, value) in patch {
        let text = str_value(value);
        let range = match key.as_str() {
            "jacketColor" | "glowstickColor" => {
                let color = text.trim();
                if color.len() == 7
                    && color.starts_with('#')
                    && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
                {
                    base.insert(key.clone(), json!(color));
                }
                continue;
            }
            "teamId" => {
                if value.is_null() || value.is_string() {
                    let team = text_limit(text.trim(), 40);
                    base.insert(
                        key.clone(),
                        if team.is_empty() {
                            Value::Null
                        } else {
                            Value::String(team)
                        },
                    );
                }
                continue;
            }
            "badgeText" if value.is_string() => {
                base.insert(key.clone(), json!(text_limit(text.trim(), 8)));
                continue;
            }
            "accessory" => {
                if matches!(text, "none" | "cap" | "glasses" | "headband") {
                    base.insert(key.clone(), value.clone());
                }
                continue;
            }
            "eyewear" | "headwear" => {
                if value.is_null() {
                    base.remove(key);
                } else if matches!(
                    (key.as_str(), text),
                    ("eyewear", "none" | "round" | "square" | "sun")
                        | ("headwear", "none" | "band" | "cap" | "beanie")
                ) {
                    base.insert(key.clone(), value.clone());
                }
                continue;
            }
            "hairStyle" => 0..=7,
            "faceShape" | "eyes" | "brows" | "mouth" => 0..=3,
            "skinTone" | "hairColor" => 0..=5,
            "eyeSpacing" | "eyeHeight" => -2..=2,
            _ => continue,
        };
        if key != "hairStyle" && value.is_null() {
            base.remove(key);
        } else if let Some(n) = value.as_i64()
            && range.contains(&n)
        {
            base.insert(key.clone(), value.clone());
        }
    }
}

fn avatar(nickname: &str, patch: &Value) -> Value {
    let palette = [
        "#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899",
    ];
    let sticks = ["#22d3ee", "#a855f7", "#facc15", "#4ade80", "#fb7185"];
    let hash: usize = nickname
        .chars()
        .map(|c| usize::from(c.encode_utf16(&mut [0; 2])[0]))
        .sum();
    let mut value = json!({"jacketColor":palette[hash % palette.len()], "hairStyle":hash % 4,
        "accessory":"none", "glowstickColor":sticks[(hash >> 1) % sticks.len()],
        "badgeText":text_limit(nickname, 8)});
    merge_avatar(&mut value, patch);
    value
}

pub struct RoomStore {
    // Vectors preserve the insertion order of the TypeScript Maps.
    sessions: Vec<Session>,
    knocks: Vec<Knock>,
    grace_ms: u64,
    drift_dirty: bool,
    pub state: RoomSnapshot,
}

impl RoomStore {
    pub fn new(deploy_mode: &str, e2ee_required: bool, limit: f64, grace: u64) -> Self {
        Self {
            sessions: Vec::new(),
            knocks: Vec::new(),
            grace_ms: grace.saturating_mul(1000),
            drift_dirty: false,
            state: RoomSnapshot {
                deploy_mode: deploy_mode.into(),
                public_mode: false,
                e2ee_required,
                home_upload_limit_mbps: limit,
                wan_egress_mbps: 0.,
                active_wan_streams: 0,
                source_mode: "direct_stream".into(),
                screen_sharer_identity: None,
                screen_sharer_name: None,
                stream_url: String::new(),
                primary_audio_url: String::new(),
                stream_title: "等待房主选流、从 NAS 点片或开启 E2EE 投屏".into(),
                mode: "live".into(),
                referer: String::new(),
                encrypted_media_envelope: None,
                identities: None,
                nas_movie: None,
                secondary_stream: Value::Null,
                screen_transform: json!({"aspectMode":"contain","cropTop":0,"cropBottom":0,"cropLeft":0,"cropRight":0}),
                is_playing: false,
                base_media_time: 0.,
                base_server_time: now(),
                playback_rate: 1.,
                target_live_latency_sec: 8.,
                curtain_open: true,
                house_lights_on: false,
                props_muted: false,
                bgm_track: Value::Null,
                server_now: 0,
                members: Vec::new(),
            },
        }
    }

    pub fn host_online(&self) -> bool {
        self.sessions.iter().any(|s| s.host() && s.socket.is_some())
    }

    pub fn knock(
        &mut self,
        socket: Sid,
        nickname: String,
        note: String,
        patch: &Value,
        ip: &str,
    ) -> Knock {
        self.remove_knock(socket);
        let item = Knock {
            knock_id: id("knk_", 6),
            lobby_socket_id: socket,
            avatar: avatar(&nickname, patch),
            nickname,
            note,
            ip_masked: super::nas_library::mask_ip(ip),
            is_lan: super::nas_library::is_lan_address(ip),
            requested_at: now(),
        };
        self.knocks.push(item.clone());
        item
    }

    pub fn remove_knock(&mut self, socket: Sid) -> bool {
        let before = self.knocks.len();
        self.knocks.retain(|k| k.lobby_socket_id != socket);
        self.knocks.len() != before
    }

    pub fn take_knock(&mut self, id: &str) -> Option<Knock> {
        let pos = self.knocks.iter().position(|k| k.knock_id == id)?;
        Some(self.knocks.remove(pos))
    }

    pub fn knocks(&self) -> &[Knock] {
        &self.knocks
    }

    pub fn create(
        &mut self,
        nickname: String,
        role: Role,
        can_share: bool,
        is_lan: bool,
        patch: &Value,
    ) -> Session {
        let session = Session {
            session_id: id("ses_", 10),
            socket: None,
            disconnected_at: None,
            seat: None,
            look: None,
            drift: 0.,
            last_event: [0; 3],
            user: User {
                user_id: id("u_", 6),
                avatar: avatar(&nickname, patch),
                nickname,
                role,
                can_screen_share: can_share || role == Role::Host,
                is_lan,
            },
        };
        self.sessions.push(session.clone());
        session
    }

    fn prune(&mut self, time: u64) {
        self.sessions.retain(|s| {
            let limit = if s.host() {
                self.grace_ms.max(300_000)
            } else {
                self.grace_ms
            };
            s.disconnected_at
                .is_none_or(|at| time.saturating_sub(at) <= limit)
        });
    }

    pub fn session(&mut self, id: &str) -> Option<Session> {
        self.prune(now());
        self.sessions.iter().find(|s| s.session_id == id).cloned()
    }

    pub fn bind(&mut self, id: &str, socket: Sid, lan: bool) -> Option<Session> {
        self.prune(now());
        let pos = self.sessions.iter().position(|s| s.session_id == id)?;
        let previous = self.sessions[pos].seat;
        let free = |seat| {
            !self
                .sessions
                .iter()
                .enumerate()
                .any(|(i, s)| i != pos && s.socket.is_some() && s.seat == Some(seat))
        };
        let chosen = previous
            .filter(|&seat| free(seat))
            .or_else(|| SEATS.into_iter().map(f64::from).find(|&seat| free(seat)));
        let s = &mut self.sessions[pos];
        s.socket = Some(socket);
        s.disconnected_at = None;
        s.user.is_lan = lan;
        s.seat = chosen;
        Some(s.clone())
    }

    pub fn unbind(&mut self, id: &str, socket: Sid) {
        if let Some(s) = self
            .sessions
            .iter_mut()
            .find(|s| s.session_id == id && s.socket == Some(socket))
        {
            s.socket = None;
            s.disconnected_at = Some(now());
            let user = s.user.clone();
            self.share(&user, false);
        }
    }

    pub fn reconnect_grace_ms(&self) -> u64 {
        self.grace_ms
    }

    // End only the current gathering. Keep the listener available for the next host.
    pub fn finish_if_unhosted(&mut self) -> Option<(Vec<Session>, Vec<Knock>)> {
        if self.host_online() {
            return None;
        }
        let sessions = std::mem::take(&mut self.sessions);
        for s in &sessions {
            self.share(&s.user, false);
        }
        Some((sessions, std::mem::take(&mut self.knocks)))
    }

    pub fn revoke(&mut self, user_id: &str) -> Option<Session> {
        let pos = self
            .sessions
            .iter()
            .position(|s| s.user.user_id == user_id)?;
        let removed = self.sessions.remove(pos);
        self.share(&removed.user, false);
        Some(removed)
    }

    pub fn set_permission(&mut self, user: &str, can_share: bool) -> Option<Session> {
        let s = self.sessions.iter_mut().find(|s| s.user.user_id == user)?;
        s.user.can_screen_share = s.host() || can_share;
        if !s.user.can_screen_share && self.state.screen_sharer_identity.as_deref() == Some(user) {
            self.state.source_mode = if self.state.nas_movie.is_some() {
                "nas_movie"
            } else {
                "direct_stream"
            }
            .into();
            self.state.screen_sharer_identity = None;
            self.state.screen_sharer_name = None;
        }
        Some(s.clone())
    }

    pub fn pick_seat(&mut self, user: &str, seat: f64) -> bool {
        if !(1. ..=21.).contains(&seat)
            || seat.fract() != 0.0
            || self
                .sessions
                .iter()
                .any(|s| s.user.user_id != user && s.socket.is_some() && s.seat == Some(seat))
        {
            return false;
        }
        let Some(s) = self.sessions.iter_mut().find(|s| s.user.user_id == user) else {
            return false;
        };
        s.seat = Some(seat);
        true
    }

    pub fn update_look(&mut self, user: &str, socket: Sid, p: &Value) -> Option<TheaterLook> {
        let yaw = p["yaw"].as_f64()?;
        let pitch = p["pitch"].as_f64()?;
        let time = now();
        let s = self
            .sessions
            .iter_mut()
            .find(|s| s.user.user_id == user && s.socket == Some(socket) && s.seat.is_some())?;
        if s.look
            .is_some_and(|look| time.saturating_sub(look.updated_at) < 65)
        {
            return None;
        }
        let look = TheaterLook {
            yaw: yaw.clamp(-1.3, 1.3),
            pitch: pitch.clamp(-0.55, 0.6),
            updated_at: time,
        };
        s.look = Some(look);
        Some(look)
    }

    pub fn update_avatar(&mut self, user: &str, patch: &Value) -> bool {
        let Some(s) = self.sessions.iter_mut().find(|s| s.user.user_id == user) else {
            return false;
        };
        merge_avatar(&mut s.user.avatar, patch);
        true
    }

    pub fn drift(&mut self, user: &str, drift: f64) {
        let next = (drift + 0.5).floor();
        if let Some(s) = self.sessions.iter_mut().find(|s| s.user.user_id == user)
            && s.drift != next
        {
            s.drift = next;
            self.drift_dirty = true;
        }
    }

    pub fn consume_drift(&mut self) -> bool {
        std::mem::take(&mut self.drift_dirty)
    }

    pub fn cooldown(&mut self, user: &str, event: Cooldown, time: u64, wait: u64) -> bool {
        let Some(session) = self.sessions.iter_mut().find(|s| s.user.user_id == user) else {
            return false;
        };
        let last = &mut session.last_event[event as usize];
        if time.saturating_sub(*last) < wait {
            return false;
        }
        *last = time;
        true
    }

    fn reset_playback(&mut self, source: &str) {
        self.state.source_mode = source.into();
        self.state.screen_sharer_identity = None;
        self.state.screen_sharer_name = None;
        self.state.is_playing = true;
        self.state.base_media_time = 0.;
        self.state.base_server_time = now();
        self.state.playback_rate = 1.;
        self.state.curtain_open = true;
    }

    pub fn direct(&mut self, payload: &Value) {
        self.reset_playback("direct_stream");
        let envelope = str_value(&payload["encryptedMediaEnvelope"]);
        let encrypted = !envelope.is_empty();
        let plain = |key: &str| {
            if encrypted {
                String::new()
            } else {
                str_value(&payload[key]).trim().into()
            }
        };
        self.state.nas_movie = None;
        self.state.stream_url = plain("streamUrl");
        self.state.primary_audio_url = plain("primaryAudioUrl");
        self.state.referer = plain("referer");
        self.state.stream_title = match (encrypted, str_value(&payload["streamTitle"]).trim()) {
            (true, _) => "🔒 E2EE 端到端加密信号".into(),
            (_, "") => "同步直链播放".into(),
            (_, other) => other.into(),
        };
        self.state.encrypted_media_envelope = encrypted.then(|| envelope.into());
        self.state.identities = (!encrypted && payload["identities"].is_object())
            .then(|| payload["identities"].clone());
        self.state.mode = nonempty(&payload["mode"], "live").into();
        self.state.target_live_latency_sec = number(
            &payload["targetLiveLatencySec"],
            self.state.target_live_latency_sec,
        );
    }

    pub fn movie(&mut self, movie: NasMovie) {
        self.reset_playback("nas_movie");
        self.state.stream_url = format!("/api/nas/stream/{}", movie.ticket);
        self.state.stream_title = format!("🗄️ NAS: {}", movie.filename);
        self.state.nas_movie = Some(movie);
        self.state.encrypted_media_envelope = None;
        self.state.identities = None;
        self.state.primary_audio_url.clear();
        self.state.referer.clear();
        self.state.mode = "vod".into();
        self.state.secondary_stream = Value::Null;
    }

    pub fn secondary(&mut self, p: &Value) {
        self.state.secondary_stream = if let Some(url) = p["streamUrl"].as_str() {
            let mut stream = json!({
                "streamUrl":url.trim(), "streamTitle": match str_value(&p["streamTitle"]).trim() {
                    "" => "副路解说音轨", other => other,
                }, "referer":str_value(&p["referer"]).trim(), "offsetSec":0
            });
            if let Some(pip) = p.get("pip").filter(|v| !v.is_null()) {
                let scale = number(&pip["scale"], 0.26);
                let scale = if scale == 0. { 0.26 } else { scale };
                let mut value = json!({"enabled":pip["enabled"] == true,
                    "corner":nonempty(&pip["corner"], "br"), "scale":scale.clamp(0.15, 0.5)});
                for key in CROPS {
                    value[key] = json!(number(&pip[key], 0.).clamp(0., 0.85));
                }
                stream["pip"] = value;
            }
            stream
        } else {
            Value::Null
        };
        self.offset(number(&p["offsetSec"], 0.));
    }

    pub fn offset(&mut self, offset: f64) {
        if self.state.secondary_stream.is_object() {
            self.state.secondary_stream["offsetSec"] =
                json!((offset * 100.).round().clamp(-9000., 9000.) / 100.);
        }
    }

    pub fn transform(&mut self, p: &Value) {
        let mode = str_value(&p["aspectMode"]);
        if ["contain", "cover", "stretch", "16:9", "21:9", "4:3"].contains(&mode) {
            self.state.screen_transform["aspectMode"] = json!(mode);
        }
        for key in CROPS {
            if let Some(v) = p[key].as_f64() {
                self.state.screen_transform[key] =
                    json!((v * 1000.).round().clamp(0., 450.) / 1000.);
            }
        }
    }

    pub fn share(&mut self, user: &User, active: bool) {
        if active {
            self.state.source_mode = "webrtc_screenshare".into();
            self.state.curtain_open = true;
            self.state.screen_sharer_identity = Some(user.user_id.clone());
            self.state.screen_sharer_name = Some(user.nickname.clone());
        } else if self.state.screen_sharer_identity.as_ref() == Some(&user.user_id) {
            self.state.source_mode = if self.state.nas_movie.is_some() {
                "nas_movie"
            } else {
                "direct_stream"
            }
            .into();
            self.state.screen_sharer_identity = None;
            self.state.screen_sharer_name = None;
        }
    }

    pub fn playback(&mut self, p: &Value) {
        let state = &mut self.state;
        let time = now();
        let mut estimated = state.base_media_time;
        if state.is_playing {
            estimated +=
                time.saturating_sub(state.base_server_time) as f64 / 1000. * state.playback_rate;
        }
        if let Some(source) = p["sourceMode"].as_str() {
            state.source_mode = source.into();
        }
        state.is_playing = p["isPlaying"].as_bool().unwrap_or(state.is_playing);
        state.base_media_time = number(&p["mediaTime"], estimated);
        state.base_server_time = time;
        state.playback_rate = number(&p["playbackRate"], state.playback_rate);
        state.target_live_latency_sec =
            number(&p["targetLiveLatencySec"], state.target_live_latency_sec);
        state.curtain_open = p["curtainOpen"].as_bool().unwrap_or(state.curtain_open);
    }

    pub fn set_house_lights(&mut self, session: &str, socket: Sid, on: bool) -> bool {
        if self.state.house_lights_on == on
            || !self
                .sessions
                .iter()
                .any(|s| s.session_id == session && s.socket == Some(socket))
        {
            return false;
        }
        self.state.house_lights_on = on;
        true
    }

    pub fn snapshot(&mut self, stats: (f64, usize)) -> RoomSnapshot {
        let time = now();
        self.prune(time);
        let mut state = self.state.clone();
        state.server_now = time;
        (state.wan_egress_mbps, state.active_wan_streams) = stats;
        state.members = self
            .sessions
            .iter()
            .filter(|s| s.socket.is_some())
            .map(|s| Member {
                user: s.user.clone(),
                seat_id: s.seat,
                drift_ms: s.drift,
                look: s.look,
            })
            .collect();
        state
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avatar_traits_survive_approval_and_support_partial_resets() {
        let mut store = RoomStore::new("home_hybrid", false, 30., 60);
        let choices = json!({
            "hairStyle":7, "accessory":"glasses", "teamId":"tyloo",
            "skinTone":0, "hairColor":5, "faceShape":3, "eyes":0,
            "brows":1, "mouth":2, "eyeSpacing":-2, "eyeHeight":2,
            "eyewear":"square", "headwear":"beanie", "unknown":true
        });
        let knock = store.knock(Sid::new(), "A".into(), "".into(), &choices, "127.0.0.1");
        assert!(knock.avatar.get("unknown").is_none());
        let session = store.create("A".into(), Role::Viewer, false, true, &knock.avatar);
        store.bind(&session.session_id, Sid::new(), true);
        let id = &session.user.user_id;
        let before = session.user.avatar;
        for (key, value) in choices.as_object().unwrap() {
            if key != "unknown" {
                assert_eq!(before[key], *value);
            }
        }
        assert!(store.update_avatar(
            id,
            &json!({
                "hairStyle":8, "eyes":0.5, "brows":-1, "eyeHeight":3, "eyeSpacing":-3,
                "eyewear":"invalid","headwear":"sun","skinTone":6,"hairColor":"1"
            })
        ));
        assert_eq!(store.snapshot((0., 0)).members[0].user.avatar, before);
        assert!(store.update_avatar(
            id,
            &json!({
                "eyewear":null, "skinTone":null, "teamId":null, "hairStyle":0, "accessory":"none"
            })
        ));
        let current = &store.snapshot((0., 0)).members[0].user.avatar;
        assert!(current.get("eyewear").is_none() && current.get("skinTone").is_none());
        assert_eq!(current.get("teamId"), Some(&Value::Null));
        assert_eq!(current["hairStyle"], 0);
        assert_eq!(current["accessory"], "none");
        assert_eq!(current["headwear"], "beanie");
        assert_eq!(current["eyeSpacing"], -2);
    }

    #[test]
    fn only_last_host_ends_the_gathering() {
        let mut room = RoomStore::new("home_hybrid", false, 30., 60);
        let a = room.create("A".into(), Role::Host, true, true, &Value::Null);
        let b = room.create("B".into(), Role::Host, true, true, &Value::Null);
        let c = room.create("C".into(), Role::Viewer, true, true, &Value::Null);
        room.bind(&a.session_id, Sid::new(), true);
        room.bind(&b.session_id, Sid::new(), true);
        room.bind(&c.session_id, Sid::new(), true);
        room.share(&c.user, true);
        room.revoke(&a.user.user_id);
        assert!(room.finish_if_unhosted().is_none());
        assert!(room.session(&c.session_id).is_some());
        room.revoke(&b.user.user_id);
        assert_eq!(room.finish_if_unhosted().unwrap().0.len(), 1);
        assert!(room.session(&c.session_id).is_none());
        assert!(room.state.screen_sharer_identity.is_none());
    }

    #[test]
    fn seats_reconnect_grace_and_share_revocation() {
        let mut store = RoomStore::new("home_hybrid", false, 30., 60);
        let host = store.create("Host".into(), Role::Host, false, true, &Value::Null);
        let guest = store.create("Guest".into(), Role::Viewer, true, false, &Value::Null);
        let socket = Sid::new();
        let second = Sid::new();
        assert!(host.user.can_screen_share);
        assert_eq!(
            store.bind(&host.session_id, socket, true).unwrap().seat,
            Some(11.)
        );
        assert_eq!(
            store.bind(&guest.session_id, second, false).unwrap().seat,
            Some(10.)
        );
        assert!(!store.pick_seat(&guest.user.user_id, 11.));
        assert!(!store.pick_seat(&guest.user.user_id, 12.5));
        assert!(store.pick_seat(&guest.user.user_id, 21.));
        store.unbind(&guest.session_id, second);
        assert_eq!(
            store.bind(&guest.session_id, second, true).unwrap().seat,
            Some(21.)
        );
        store.share(&guest.user, true);
        store.set_permission(&guest.user.user_id, false).unwrap();
        assert_eq!(store.state.source_mode, "direct_stream");
        store.movie(NasMovie {
            ticket: "t1".into(),
            filename: "a.mkv".into(),
            duration_sec: 120.,
            wan_profile: "original".into(),
            needs_remux: false,
            has_subtitle: false,
            audio_track_index: 0,
        });
        store.set_permission(&guest.user.user_id, true).unwrap();
        store.share(&guest.user, true);
        assert_eq!(store.state.source_mode, "webrtc_screenshare");
        store.set_permission(&guest.user.user_id, false).unwrap();
        assert_eq!(store.state.source_mode, "nas_movie");
        store.unbind(&host.session_id, socket);
        store.unbind(&guest.session_id, second);
        store.prune(now() + 61_000);
        assert!(store.session(&guest.session_id).is_none());
        assert!(store.session(&host.session_id).is_some());
    }

    #[test]
    fn encrypted_stream_masks_plaintext_and_drift_is_edge_triggered() {
        let mut store = RoomStore::new("cloud", true, 30., 60);
        let identities = json!({"primary":{"originalUrl":"https://www.douyu.com/6657"}});
        store.direct(&json!({"mode":"live","identities":identities}));
        assert_eq!(store.state.identities.as_ref(), Some(&identities));
        store.direct(&json!({"mode":"vod","streamUrl":"secret","identities":identities,"encryptedMediaEnvelope":"cipher"}));
        assert!(store.state.stream_url.is_empty());
        assert!(store.state.identities.is_none());
        assert_eq!(
            store.state.encrypted_media_envelope.as_deref(),
            Some("cipher")
        );
        let user = store.create("Host".into(), Role::Host, true, true, &Value::Null);
        store.drift(&user.user.user_id, -12.5);
        assert!(store.consume_drift());
        assert!(!store.consume_drift());
        assert_eq!(store.session(&user.session_id).unwrap().drift, -12.);
    }
}
