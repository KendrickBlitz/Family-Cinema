use super::*;
use socketioxide::{
    extract::{SocketRef, TryData},
    handler::ConnectHandler,
};
use tokio::{
    sync::mpsc,
    time::{MissedTickBehavior, interval},
};

const EVENTS: &[&str] = &[
    "host:decide_knock",
    "host:set_screenshare_perm",
    "host:kick_member",
    "sync:ping",
    "player:report",
    "room:set_stream",
    "nas:set_wan_profile",
    "room:set_secondary_stream",
    "sync:set_secondary_offset",
    "player:control",
    "player:sync_all_live",
    "screenshare:announce",
    "room:set_screen_transform",
    "theater:pick_seat",
    "theater:update_avatar",
    "theater:look",
    "theater:react",
    "chat:send",
    "theater:voice_clip_relay",
    "sound:trigger",
    "bgm:set",
    "room:mute_props",
    "theater:set_lights",
];

pub fn register(app: &App) {
    let lobby = Arc::downgrade(app);
    app.io.ns("/lobby", (move |socket: SocketRef| async move {
        let Some(app) = lobby.upgrade() else { return };
        let knock = Arc::downgrade(&app);
        socket.on(
            "lobby:knock",
            move |socket: SocketRef, TryData(payload): TryData<Value>| async move {
                let Some(app) = knock.upgrade() else { return };
                let p = payload.unwrap_or_default();
                let nickname = text_limit(str_value(&p["nickname"]).trim(), 24);
                if nickname.is_empty() {
                    let _ = socket.emit("lobby:error", &json!({"message":"请输入昵称后再敲门"}));
                    return;
                }
                let ip = socket_ip(&socket);
                let (item, online) = {
                    let mut room = app.room.lock().unwrap();
                    let item = room.knock(
                        socket.id,
                        nickname,
                        text_limit(str_value(&p["note"]).trim(), 60),
                        &p["avatar"],
                        &ip,
                    );
                    (item, room.host_online())
                };
                let _ = socket.emit(
                    "lobby:waiting",
                    &json!({"knockId":item.knock_id,"hostOnline":online}),
                );
                knock_list(&app).await;
            },
        );
        let disconnected = Arc::downgrade(&app);
        socket.on_disconnect(move |socket: SocketRef| async move {
            if let Some(app) = disconnected.upgrade() {
                let removed = app.room.lock().unwrap().remove_knock(socket.id);
                if removed {
                    knock_list(&app).await;
                }
            }
        });
        let _ = socket.emit(
            "lobby:status",
            &json!({"hostOnline":app.room.lock().unwrap().host_online()}),
        );
    }).with(|TryData(auth): TryData<Value>| async move {
        if crate::updater::supports_client_version(str_value(&auth.unwrap_or_default()["clientVersion"])) {
            Ok(())
        } else {
            Err(CLIENT_UPGRADE)
        }
    }));

    let room = Arc::downgrade(app);
    let auth = room.clone();
    app.io.ns(
        "/",
        (move |socket: SocketRef| async move {
            let Some(app) = room.upgrade() else { return };
            let Some(session_id) = socket.extensions.get::<String>() else {
                return;
            };
            let is_lan = is_lan_address(&socket_ip(&socket));
            let bound = app
                .room
                .lock()
                .unwrap()
                .bind(&session_id, socket.id, is_lan);
            let Some(session) = bound else {
                let _ = socket.disconnect();
                return;
            };
            attach(&app, &socket, session_id);
            let snap = app.snapshot();
            let _ = socket.emit("room:state", &snap);
            if session.host() {
                socket.join("hosts");
                let _ = socket.emit(
                    "host:knock_list",
                    &json!({"knocks":app.room.lock().unwrap().knocks()}),
                );
                lobby_status(&app).await;
            }
            app.emit("room:members", &snap.members).await;
        })
        .with(
            move |socket: SocketRef, TryData(auth_data): TryData<Value>| async move {
                let app = auth.upgrade().ok_or("UNAUTHORIZED_NO_TOKEN")?;
                let auth_data = auth_data.unwrap_or_default();
                if !crate::updater::supports_client_version(str_value(&auth_data["clientVersion"])) {
                    return Err(CLIENT_UPGRADE);
                }
                let token = str_value(&auth_data["token"]);
                if token.is_empty() {
                    return Err("UNAUTHORIZED_NO_TOKEN");
                }
                let session = app.claim(token)?;
                socket.extensions.insert(session.session_id);
                Ok(())
            },
        ),
    );
}

fn socket_ip(socket: &SocketRef) -> String {
    let req = socket.req_parts();
    raw_ip(
        &req.headers,
        req.extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|peer| peer.0),
    )
}

async fn knock_list(app: &App) {
    if let Some(room) = app.io.of("/") {
        let payload = json!({"knocks":app.room.lock().unwrap().knocks()});
        let _ = room.to("hosts").emit("host:knock_list", &payload).await;
    }
}

async fn lobby_status(app: &App) {
    if let Some(lobby) = app.io.of("/lobby") {
        let payload = json!({"hostOnline":app.room.lock().unwrap().host_online()});
        let _ = lobby.emit("lobby:status", &payload).await;
    }
}

fn finish_room(app: &App, ended: Option<(Vec<Session>, Vec<Knock>)>) {
    let Some((members, knocks)) = ended else {
        return;
    };
    let reason = json!({"reason":"房主已结束放映"});
    for knock in knocks {
        if let Some(guest) = app
            .io
            .of("/lobby")
            .and_then(|ns| ns.get_socket(knock.lobby_socket_id))
        {
            let _ = guest.emit("lobby:rejected", &reason);
        }
    }
    for member in members {
        if let Some(guest) = app.io.of("/").and_then(|ns| ns.get_socket(member.socket?)) {
            let _ = guest.emit("room:closed", &reason);
            let _ = guest.disconnect();
        }
        let app = app.clone();
        tokio::spawn(async move { app.cfg.livekit.remove(&member.user.user_id).await });
    }
}

fn attach(app: &App, socket: &SocketRef, session_id: String) {
    // A client can send DISCONNECT immediately after leave. Commit the leave
    // synchronously before the disconnect handler cancels the playback queue.
    {
        let server = Arc::downgrade(app);
        let id = session_id.clone();
        socket.on("room:leave_explicit", move |socket: SocketRef| {
            if let Some(app) = server.upgrade() {
                let ended = {
                    let mut room = app.room.lock().unwrap();
                    room.session(&id)
                        .filter(|s| s.socket == Some(socket.id))
                        .and_then(|s| {
                            room.revoke(&s.user.user_id);
                            if s.host() {
                                room.finish_if_unhosted()
                            } else {
                                None
                            }
                        })
                };
                finish_room(&app, ended);
                let _ = socket.disconnect();
            }
            async {}
        });
    }
    let (send, mut receive) = mpsc::channel(32);
    // Socketioxide invokes the closure in packet order before spawning its future.
    // Queue there so playback controls and stream changes run in that same order.
    for &event in EVENTS {
        let send = send.clone();
        socket.on(
            event,
            move |socket: SocketRef, TryData(payload): TryData<Value>| {
                let overflow = send.try_send((event, payload.unwrap_or_default())).is_err();
                async move {
                    if overflow {
                        socket.close_connection();
                    }
                }
            },
        );
    }
    let closed = CancellationToken::new();
    let cancel = closed.clone();
    let disconnected = Arc::downgrade(app);
    let session = session_id.clone();
    socket.on_disconnect(move |socket: SocketRef| {
        cancel.cancel();
        async move {
            if let Some(app) = disconnected.upgrade() {
                let pending = {
                    let mut room = app.room.lock().unwrap();
                    let host = room
                        .session(&session)
                        .is_some_and(|s| s.host() && s.socket == Some(socket.id));
                    room.unbind(&session, socket.id);
                    if host && !room.host_online() {
                        room.session(&session)
                            .map(|s| (s.disconnected_at, room.reconnect_grace_ms()))
                    } else {
                        None
                    }
                };
                if let Some((at, grace)) = pending {
                    let weak = Arc::downgrade(&app);
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(grace)).await;
                        let Some(app) = weak.upgrade() else { return };
                        let ended = {
                            let mut room = app.room.lock().unwrap();
                            if !room
                                .session(&session)
                                .is_some_and(|s| s.disconnected_at == at)
                            {
                                return;
                            }
                            room.finish_if_unhosted()
                        };
                        finish_room(&app, ended);
                    });
                }
                app.state().await;
                lobby_status(&app).await;
            }
        }
    });

    let socket = socket.clone();
    let app = Arc::downgrade(app);
    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = closed.cancelled() => break,
                message = receive.recv() => {
                    let (Some((event, payload)), Some(app)) = (message, app.upgrade()) else { break };
                    let session = app.room.lock().unwrap().session(&session_id);
                    let Some(session) = session.filter(|s| s.socket == Some(socket.id)) else { break };
                    handle(&app, &socket, &session, event, payload).await;
                }
            }
        }
    });
}

pub async fn ticks(app: App, stop: CancellationToken) {
    let mut timer = interval(Duration::from_secs(3));
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    timer.tick().await;
    loop {
        tokio::select! {
            _ = stop.cancelled() => break,
            _ = timer.tick() => {
                if app.io.of("/").is_none_or(|room| room.sockets().is_empty()) { continue }
                let (mbps, streams) = app.nas.meter.stats();
                app.emit("network:egress_stats", &json!({"wanEgressMbps":mbps,"activeWanStreams":streams,
                    "homeUploadLimitMbps":app.limit})).await;
                let drift = app.room.lock().unwrap().consume_drift();
                if drift { app.emit("room:members", &app.snapshot().members).await; }
            }
        }
    }
}

async fn decide(app: &App, p: &Value) {
    let knock = app
        .room
        .lock()
        .unwrap()
        .take_knock(str_value(&p["knockId"]));
    knock_list(app).await;
    let Some(knock) = knock else { return };
    let Some(guest) = app
        .io
        .of("/lobby")
        .and_then(|lobby| lobby.get_socket(knock.lobby_socket_id))
    else {
        return;
    };
    if p["approved"] != true {
        let _ = guest.emit(
            "lobby:rejected",
            &json!({"reason":"房主未批准本次入场申请"}),
        );
        return;
    }
    let viewer = app.room.lock().unwrap().create(
        knock.nickname,
        Role::Viewer,
        p["canScreenShare"] == true,
        knock.is_lan,
        &knock.avatar,
    );
    let _ = guest.emit(
        "lobby:approved",
        &app.auth_response(&viewer, &guest.req_parts().headers),
    );
}

async fn permission(app: &App, p: &Value) {
    let target = app
        .room
        .lock()
        .unwrap()
        .set_permission(str_value(&p["userId"]), p["canScreenShare"] == true);
    let Some(target) = target else { return };
    app.cfg
        .livekit
        .update(&target.user.user_id, target.user.can_screen_share)
        .await;
    let current = app.room.lock().unwrap().session(&target.session_id);
    if let Some(current) = current
        && let Some(socket) = app
            .io
            .of("/")
            .and_then(|room| room.get_socket(current.socket?))
    {
        let _ = socket.emit(
            "auth:livekit_token_refreshed",
            &json!({
                "canScreenShare":current.user.can_screen_share,
                "livekitToken":app.cfg.livekit.participant_token(&current)
            }),
        );
    }
    app.state().await;
}

async fn kick(app: &App, id: &str) {
    let target = app.room.lock().unwrap().revoke(id);
    let Some(target) = target else { return };
    app.cfg.livekit.remove(id).await;
    if let Some(socket) = app
        .io
        .of("/")
        .and_then(|room| room.get_socket(target.socket?))
    {
        let _ = socket.emit("room:kicked", &json!({"reason":"你已被房主移出放映厅"}));
        socket.close_connection();
    }
    app.state().await;
}

async fn handle(app: &App, socket: &SocketRef, session: &Session, event: &str, p: Value) {
    let user = &session.user;
    let id = user.user_id.as_str();
    let host = session.host();
    match event {
        "host:decide_knock" if host => decide(app, &p).await,
        "host:set_screenshare_perm" if host => permission(app, &p).await,
        "host:kick_member" if host && p["userId"] != id => kick(app, str_value(&p["userId"])).await,
        "sync:ping" => {
            let when = now();
            let client = p
                .get("clientTime")
                .filter(|v| !v.is_null())
                .cloned()
                .unwrap_or_else(|| json!(when));
            let _ = socket.emit("sync:pong", &json!({"clientTime":client,"serverTime":when}));
        }
        "player:report" => app
            .room
            .lock()
            .unwrap()
            .drift(id, number(&p["driftMs"], 0.)),
        "player:sync_all_live" => sync_live(app, session).await,
        "theater:pick_seat" | "theater:update_avatar" => {
            let changed = {
                let mut room = app.room.lock().unwrap();
                if event == "theater:pick_seat" {
                    room.pick_seat(id, number(&p["seatId"], 0.))
                } else {
                    room.update_avatar(id, &p)
                }
            };
            if changed {
                app.emit("room:members", &app.snapshot().members).await;
            }
        }
        "theater:look" => {
            let look = app.room.lock().unwrap().update_look(id, socket.id, &p);
            if let Some(look) = look {
                let _ = socket.broadcast().emit(
                    "theater:look",
                    &json!({"userId":id,"yaw":look.yaw,"pitch":look.pitch,"updatedAt":look.updated_at}),
                ).await;
            }
        }
        "theater:react" => reaction(app, session, str_value(&p["type"])).await,
        "chat:send" => chat(app, user, &p).await,
        "theater:voice_clip_relay" => voice(app, session, &p).await,
        "sound:trigger" => sound(app, session, str_value(&p["soundId"])).await,
        "bgm:set" if host => bgm(app, &p).await,
        "theater:set_lights" => {
            let changed = p["on"].as_bool().is_some_and(|on| {
                app.room
                    .lock()
                    .unwrap()
                    .set_house_lights(&session.session_id, socket.id, on)
            });
            if changed {
                app.state().await;
            }
        }
        _ => {
            let changed = change_room(&mut app.room.lock().unwrap(), session, event, &p);
            if changed {
                app.state().await;
            }
        }
    }
}

fn change_room(room: &mut RoomStore, session: &Session, event: &str, p: &Value) -> bool {
    let host = session.host();
    let state = &room.state;
    match event {
        "room:set_stream"
            if host
                && (!state.e2ee_required
                    || !str_value(&p["encryptedMediaEnvelope"]).is_empty()) =>
        {
            room.direct(p)
        }
        "nas:set_wan_profile" if host => {
            if let Some(movie) = &mut room.state.nas_movie {
                movie.wan_profile = nonempty(&p["wanProfile"], "wan_4m").into();
            }
        }
        "room:set_secondary_stream" if host && (!state.e2ee_required || p.is_null()) => {
            room.secondary(p)
        }
        "sync:set_secondary_offset" if host => room.offset(number(&p["offsetSec"], 0.)),
        "player:control" if host => room.playback(p),
        "screenshare:announce" if session.user.can_screen_share => {
            room.share(&session.user, p["active"] == true)
        }
        "room:set_screen_transform"
            if p.is_object()
                && (host
                    || state.screen_sharer_identity.as_ref() == Some(&session.user.user_id)) =>
        {
            room.transform(p)
        }
        "room:mute_props" if host => room.state.props_muted = p["muted"] == true,
        _ => return false,
    }
    true
}

async fn sync_live(app: &App, session: &Session) {
    let time = now();
    let allowed = {
        let mut room = app.room.lock().unwrap();
        let state = &room.state;
        state.source_mode != "webrtc_screenshare"
            && (state.source_mode != "direct_stream"
                || !state.stream_url.is_empty()
                || state.encrypted_media_envelope.is_some())
            && room.cooldown(
                &session.user.user_id,
                Cooldown::Sync,
                time,
                if session.host() { 0 } else { 3000 },
            )
    };
    if allowed {
        app.emit("player:force_live_edge", &json!({"triggeredBy":session.user.nickname,"role":session.user.role,"serverTime":time})).await;
    }
}

async fn reaction(app: &App, session: &Session, kind: &str) {
    const ALLOWED: &[&str] = &[
        "cheer",
        "oooh",
        "clap",
        "nooo",
        "fireworks",
        "throw_tomato",
        "throw_egg",
        "throw_rose",
        "throw_popcorn",
        "throw_slipper",
        "throw_confetti",
        "throw_house",
    ];
    if !ALLOWED.contains(&kind) {
        return;
    }
    let time = now();
    let wait = if session.host() {
        250
    } else if kind.starts_with("throw_") {
        550
    } else {
        850
    };
    let allowed = {
        let mut room = app.room.lock().unwrap();
        (!room.state.props_muted || session.host())
            && room.cooldown(&session.user.user_id, Cooldown::Reaction, time, wait)
    };
    if allowed {
        app.emit(
            "theater:reaction",
            &json!({"id":types::id("",4),"userId":session.user.user_id,
            "nickname":session.user.nickname,"seatId":session.seat,"type":kind,"timestamp":time}),
        )
        .await;
    }
}

async fn chat(app: &App, user: &User, p: &Value) {
    let cipher = str_value(&p["encryptedChatEnvelope"]);
    let has_cipher = !cipher.is_empty();
    if app.e2ee && !has_cipher {
        return;
    }
    let text = if has_cipher {
        String::new()
    } else {
        text_limit(str_value(&p["text"]).trim(), 220)
    };
    if !has_cipher && text.is_empty() {
        return;
    }
    let mut payload = json!({"id":id("",6),"userId":user.user_id,"nickname":user.nickname,"role":user.role,
        "text":text,"danmaku":p["danmaku"] != false,
        "color":if has_cipher { "#ffffff" } else { nonempty(&p["color"],"#ffffff") },"timestamp":now()});
    if has_cipher {
        payload["encryptedChatEnvelope"] = json!(cipher);
    }
    app.emit("chat:message", &payload).await;
}

async fn voice(app: &App, session: &Session, p: &Value) {
    let encrypted = str_value(&p["encryptedAudioB64"]);
    let plain = if app.e2ee {
        ""
    } else {
        str_value(&p["plainAudioB64"])
    };
    let b64 = if !encrypted.is_empty() { encrypted } else { plain };
    if (app.e2ee && encrypted.is_empty())
        || b64.is_empty()
        || encrypted.encode_utf16().count() > 380_000
        || plain.encode_utf16().count() > 380_000
    {
        return;
    }
    let user = &session.user;
    let mut clip = json!({"id":id("clip_",5),"userId":user.user_id,"nickname":user.nickname,
        "badgeText":nonempty(&user.avatar["badgeText"],&user.nickname),"seatId":session.seat,
        "mimeType":nonempty(&p["mimeType"],"audio/webm"),"timestamp":now()});
    if !encrypted.is_empty() {
        clip["encryptedAudioB64"] = json!(encrypted);
    }
    if !plain.is_empty() {
        clip["plainAudioB64"] = json!(plain);
    }
    app.emit("theater:voice_clip", &clip).await;
}

fn sound_fields(sound: &Value) -> Value {
    let mut payload = json!({"soundId":sound["id"],"name":sound["name"],"url":sound["url"],
        "encrypted":sound["encrypted"] == true});
    for key in ["encryptedMeta", "mimeType"] {
        if let Some(value) = sound.get(key) {
            payload[key] = value.clone();
        }
    }
    payload
}

async fn sound(app: &App, session: &Session, id: &str) {
    let allowed = {
        let mut room = app.room.lock().unwrap();
        (!room.state.props_muted || session.host())
            && room.cooldown(
                &session.user.user_id,
                Cooldown::Sound,
                now(),
                if session.host() {
                    0
                } else {
                    app.sound_cooldown
                },
            )
    };
    if allowed && let Some(sound) = app.sounds.get(id).await {
        let mut p = sound_fields(&sound);
        p["emoji"] = sound["emoji"].clone();
        p["triggeredBy"] = json!(session.user.nickname);
        p["seatId"] = json!(session.seat);
        p["serverStartTime"] = json!(now() + 180);
        app.emit("sound:play", &p).await;
    }
}

async fn bgm(app: &App, p: &Value) {
    let id = str_value(&p["soundId"]);
    let track = if id.is_empty() {
        Value::Null
    } else {
        let Some(sound) = app.sounds.get(id).await else {
            return;
        };
        let mut track = sound_fields(&sound);
        track["isPlaying"] = json!(p["isPlaying"] != false);
        track["startedAt"] = json!(now());
        track
    };
    app.room.lock().unwrap().state.bgm_track = track;
    app.state().await;
}
