use crate::{
    relay::Loopback,
    stream_resolver,
    sys::{
        cookies::{self, Platform},
        dialogs, firewall,
        local_manager::LocalManager,
    },
    updater,
};
use anyhow::Result;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, mpsc},
};
use tokio::runtime::Handle;
use windows::Win32::{
    Foundation::*,
    UI::WindowsAndMessaging::{PostMessageW, WM_APP},
};

#[derive(Deserialize)]
pub(crate) struct Call {
    pub(super) id: String,
    pub(super) method: String,
    pub(super) params: Value,
}

pub(crate) enum Event {
    Capture(String, crate::capture::Notice),
    Call(Call),
    Reply(Value),
    VsrPresent(String),
}

#[derive(Clone)]
pub(crate) struct Queue {
    pub(super) hwnd: usize,
    pub(super) sender: mpsc::Sender<Event>,
}

impl Queue {
    #[cfg(test)]
    pub(crate) fn disconnected() -> Self {
        Self { hwnd: 0, sender: mpsc::channel().0 }
    }

    pub(crate) fn send(&self, event: Event) {
        if self.sender.send(event).is_ok() {
            unsafe {
                let _ = PostMessageW(Some(HWND(self.hwnd as _)), WM_APP, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub(crate) fn close_window(&self) -> windows::core::Result<()> {
        unsafe {
            PostMessageW(
                Some(HWND(self.hwnd as _)),
                windows::Win32::UI::WindowsAndMessaging::WM_CLOSE,
                WPARAM(0),
                LPARAM(0),
            )
        }
    }
}

fn reply(id: String, result: Result<Value>) -> Value {
    match result {
        Ok(value) => json!({"id":id,"result":value}),
        Err(err) => json!({"id":id,"error":err.to_string()}),
    }
}

pub(super) fn dispatch(
    call: Call,
    queue: &Queue,
    app: &Loopback,
    runtime: &Handle,
    local: &Arc<LocalManager>,
    profile: &Path,
    danmaku: &crate::danmaku::Subscriptions,
) {
    let queue = queue.clone();
    let platform = || Platform::parse(call.params["platform"].as_str().unwrap_or(""));
    if call.method == "pickCaptureSource" {
        let completion = queue.clone();
        let id = call.id.clone();
        if let Err(err) = crate::capture::enumerate::pick(HWND(queue.hwnd as _), move |result| {
            completion.send(Event::Reply(reply(id, result)));
        }) {
            queue.send(Event::Reply(reply(call.id, Err(err))));
        }
        return;
    }
    if matches!(
        call.method.as_str(),
        "openPlatformLogin" | "clearPlatformCookie" | "savePlatformCookie"
    ) {
        use super::login::{Action, WriteGuard};
        let executor = runtime.clone();
        let client = app.client.clone();
        let completion = queue.clone();
        let id = call.id.clone();
        if let Err(error) = platform().and_then(|platform| {
            let guard = WriteGuard::begin(platform)?;
            if call.method == "savePlatformCookie" {
                let value = call.params["cookie"].clone();
                executor.spawn(async move {
                    let result = cookies::save(&client, platform, &value).await;
                    drop(guard);
                    completion.send(Event::Reply(reply(id, result)));
                });
                return Ok(());
            }
            let action = if call.method == "clearPlatformCookie" {
                Action::Clear
            } else {
                Action::SignIn
            };
            super::login::open_platform_login(
                HWND(queue.hwnd as _),
                profile,
                platform,
                action,
                Box::new(move |entries| {
                    executor.spawn(async move {
                        let result = match entries {
                            Ok(_) if action == Action::Clear => cookies::clear(platform),
                            Ok(values) if values.is_empty() => Ok(json!({
                                "ok": true, "platform": platform.key(), "saved": false,
                                "loggedIn": false, "cookieCount": 0
                            })),
                            Ok(values) => {
                                cookies::save_window(&client, platform, &Value::Array(values)).await
                            }
                            Err(err) => Err(err),
                        };
                        drop(guard);
                        completion.send(Event::Reply(reply(id, result)));
                    });
                }),
            )
        }) {
            queue.send(Event::Reply(reply(call.id, Err(error))));
        }
        return;
    }
    let immediate = match call.method.as_str() {
        "shareHotkey" => Some(super::host::share_hotkey(
            HWND(queue.hwnd as _), call.params["enabled"] == true,
        ).map(|_| Value::Null)),
        "configureVoiceKey" => Some((|| {
            let value = &call.params["key"];
            let key = if value.is_null() {
                None
            } else {
                Some(
                    value
                        .as_i64()
                        .and_then(|key| i32::try_from(key).ok())
                        .ok_or_else(|| anyhow::anyhow!("Invalid push-to-talk key"))?,
                )
            };
            super::host::configure_voice_key(HWND(queue.hwnd as _), key)?;
            Ok(Value::Null)
        })()),
        "startLiveDanmaku" => {
            Some(danmaku.start(&call.params, queue.clone(), app.client.clone(), runtime))
        }
        "stopLiveDanmaku" => Some(danmaku.stop(&call.params["slot"], &queue)),
        "getTimeshiftProxyUrl" => Some(
            call.params["delaySec"]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("Timeshift delay must be an integer"))
                .and_then(|delay| {
                    app.timeshift_url(
                        call.params["url"].as_str().unwrap_or(""),
                        delay,
                        call.params["referer"].as_str(),
                    )
                })
                .map(|url| json!(url.as_str())),
        ),
        _ => None,
    };
    if let Some(result) = immediate {
        queue.send(Event::Reply(reply(call.id, result)));
        return;
    }
    // The shell dialog belongs to the window's COM apartment. Network probes
    // and elevation waits must not run on that thread.
    if call.method == "openDisplaySettings" {
        let result = dialogs::open_display_settings().map(|_| Value::Null);
        queue.send(Event::Reply(reply(call.id, result)));
        return;
    }
    if call.method == "openVideoExtension" {
        let result = dialogs::open_video_extension(call.params["codec"].as_str().unwrap_or(""))
            .map(|_| Value::Null);
        queue.send(Event::Reply(reply(call.id, result)));
        return;
    }
    if call.method == "openExternalUrl" {
        let result =
            dialogs::open_url(call.params["url"].as_str().unwrap_or("")).map(|_| Value::Null);
        queue.send(Event::Reply(reply(call.id, result)));
        return;
    }
    if call.method == "getWindowCovered" {
        // Do not treat focus on a second monitor or a small dialog as occlusion.
        use windows::Win32::UI::WindowsAndMessaging::*;
        let covered = unsafe {
            let hwnd = HWND(queue.hwnd as _);
            let front = GetForegroundWindow();
            let (mut a, mut b) = (RECT::default(), RECT::default());
            let covered_at = |x, y| {
                let hit = WindowFromPoint(POINT { x, y });
                hit == front || GetAncestor(hit, GA_ROOT) == front
            };
            front != hwnd
                && !front.is_invalid()
                && IsWindowVisible(front).as_bool()
                && GetWindowLongW(front, GWL_EXSTYLE) as u32
                    & (WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0)
                    == 0
                && GetWindowRect(hwnd, &mut a).is_ok()
                && GetWindowRect(front, &mut b).is_ok()
                && b.left <= a.left + 8
                && b.top <= a.top + 8
                && b.right >= a.right - 8
                && b.bottom >= a.bottom - 8
                && covered_at(a.left + 18, a.top + 36)
                && covered_at(a.right - 18, a.top + 36)
                && covered_at((a.left + a.right) / 2, (a.top + a.bottom) / 2)
                && covered_at(a.left + 18, a.bottom - 18)
                && covered_at(a.right - 18, a.bottom - 18)
        };
        queue.send(Event::Reply(reply(call.id, Ok(json!(covered)))));
        return;
    }
    if call.method == "getWindowMinimized" {
        let minimized = unsafe {
            windows::Win32::UI::WindowsAndMessaging::IsIconic(HWND(queue.hwnd as _)).as_bool()
        };
        queue.send(Event::Reply(reply(call.id, Ok(json!(minimized)))));
        return;
    }
    if matches!(
        call.method.as_str(),
        "probeHardwareCodecs" | "probeHevcEncoder"
    ) {
        std::thread::spawn(move || {
            let codecs = crate::capture::probe_hardware_codecs(&call.params).map(|v| {
                if call.method == "probeHevcEncoder" {
                    v["hevc"].clone()
                } else {
                    v
                }
            });
            queue.send(Event::Reply(reply(call.id, codecs)));
        });
        return;
    }
    let folder = if call.method == "pickMoviesFolder" {
        match dialogs::pick_folder(HWND(queue.hwnd as _)) {
            Ok(folder) => folder,
            Err(e) => {
                queue.send(Event::Reply(reply(call.id, Err(e))));
                return;
            }
        }
    } else {
        None
    };
    let client = if matches!(
        call.method.as_str(),
        "reportUpdate" | "checkForUpdate" | "downloadAndInstallUpdate" | "prepareUpdate" | "installPreparedUpdate"
    ) {
        app.update_client.clone()
    } else {
        app.client.clone()
    };
    let local = local.clone();
    let origin = app.origin.clone();
    runtime.spawn(async move {
        let result = match call.method.as_str() {
            "profileUpgrade" => crate::sys::recovery::handle(&origin,
                call.params["action"].as_str().unwrap_or(""), &call.params["values"]),
            "viewerDisplay" => {
                let hwnd = queue.hwnd;
                Ok(tokio::task::spawn_blocking(move || super::display::current(hwnd))
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or(Value::Null))
            }
            "decoderStatus" => crate::codec::status().await,
            "installDecoder" => crate::codec::install(crate::codec::Component::Decoder).await,
            "installRtx" => Err(anyhow::anyhow!("RTX 使用显卡驱动，无需下载组件")),
            "removeRtx" => crate::codec::remove_rtx().await,
            "videoExtensions" => Ok(super::display::video_extensions()),
            "hdrExperiment" => Ok(Value::Bool(std::env::var("SYNCSTAGE_HDR_LAB").as_deref()==Ok("1"))),
            "viewerGpu" => Ok(crate::capture::viewer_gpu()),
            "capturePreview" => {
                crate::capture::enumerate::preview(
                    call.params["sourceId"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                )
                .await
            }
            "discardCaptureSource" => {
                crate::capture::enumerate::discard(
                    call.params["sourceId"].as_str().unwrap_or_default(),
                );
                Ok(Value::Null)
            }
            "listCaptureSources" | "captureCatalog" => tokio::task::spawn_blocking(move || {
                crate::capture::enumerate::list(call.method == "captureCatalog")
            })
            .await
            .map_err(anyhow::Error::from)
            .and_then(|result| result),
            "ocrHudImage" => tokio::task::spawn_blocking(move || {
                let image = call.params["imageBase64"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("Missing HUD image"))?;
                let text = crate::ocr::recognize_base64_image(image)?;
                Ok(json!({"ok": true, "text": text}))
            })
            .await
            .map_err(anyhow::Error::from)
            .and_then(|result| result),
            "discoverLive" => {
                stream_resolver::discovery::discover(
                    &client,
                    call.params["source"].as_str().unwrap_or(""),
                    call.params["query"].as_str().unwrap_or("").trim(),
                )
                .await
            }
            "resolveStreamLocal" => {
                stream_resolver::resolve_local(
                    &client,
                    call.params["url"].as_str().unwrap_or(""),
                    call.params["cookie"].as_str(),
                )
                .await
            }
            "getPlatformLoginStatus" => {
                cookies::status(&client, call.params["force"].as_bool().unwrap_or(false)).await
            }
            "networkProfile" => Ok(crate::sys::upnp::network_profile().await),
            "detectPublicIp" => Ok(json!({"ip":local.detect_public_ip().await})),
            "roomInvitation" => crate::sys::invites::handle(&call.params),
            "roomDevice" => crate::sys::device_access::handle(&call.params).await,
            "cinemaAccount" => crate::sys::device_access::account(&call.params).await,
            "cinemaFriends" => crate::sys::device_access::friends(&call.params).await,
            "cinemaChat" => crate::sys::chat::handle(&call.params).await,
            "getLocalServerStatus" => local.status().await,
            "startLocalServer" => local.start(&call.params).await,
            "stopLocalServer" => local.stop().await,
            "checkForUpdate" => Ok(updater::check_for_update(&client).await),
            "confirmStartup" => updater::confirm_startup(),
            "reportUpdate" => updater::report(&client,&call.params).await,
            "prepareUpdate" => {
                updater::prepare_update(&client, &queue, call.params["version"].as_str(),
                    call.params["packageId"].as_str(), call.params["background"] == true, call.params["fresh"] == true)
                    .await
                    .map_err(|error| anyhow::anyhow!("{error:#}"))
            }
            "installPreparedUpdate" => async {
                if call.params["automatic"] == true || call.params.get("snapshot").is_some() {
                    crate::sys::recovery::handle(&origin,"install",&call.params["snapshot"])?;
                }
                updater::install_prepared(
                    &client,
                    &queue,
                    &local,
                    call.params["version"].as_str().unwrap_or(""),
                    call.params["reopen"] != false,
                    call.params["automatic"] == true,
                ).await
            }.await
            .map_err(|error| anyhow::anyhow!("{error:#}")),
            "downloadAndInstallUpdate" => {
                match updater::prepare_update(&client, &queue, None, None, false, false).await {
                    Ok(info) => {
                        updater::install_prepared(
                            &client,
                            &queue,
                            &local,
                            info["version"].as_str().unwrap_or(""),
                            true,
                            false,
                        )
                        .await
                    }
                    Err(error) => Err(error),
                }
            }
            "pickMoviesFolder" => local.pick_movies(folder.as_deref()).await,
            "openFirewallPorts" => {
                let result = tokio::task::spawn_blocking(firewall::open_ports)
                    .await
                    .map_err(anyhow::Error::from)
                    .and_then(|r| r);
                Ok(match result {
                    Ok(()) => json!({"ok":true}),
                    Err(err) => json!({"ok":false, "error":err.to_string()}),
                })
            }
            _ => Err(anyhow::anyhow!("Unknown desktop method")),
        };
        queue.send(Event::Reply(reply(call.id, result)));
    });
}
