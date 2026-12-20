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
}

#[derive(Clone)]
pub(crate) struct Queue {
    pub(super) hwnd: usize,
    pub(super) sender: mpsc::Sender<Event>,
}

impl Queue {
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
    if call.method == "openPlatformLogin" {
        let completion = queue.clone();
        let id = call.id.clone();
        if let Err(error) = platform().and_then(|platform| {
            super::login::open_platform_login(
                HWND(queue.hwnd as _),
                profile,
                platform,
                Box::new(move |result| completion.send(Event::Reply(reply(id, result)))),
            )
        }) {
            queue.send(Event::Reply(reply(call.id, Err(error))));
        }
        return;
    }
    let immediate = match call.method.as_str() {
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
                && GetWindowLongW(front, GWL_EXSTYLE) as u32 & (WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0) == 0
                && GetWindowRect(hwnd, &mut a).is_ok() && GetWindowRect(front, &mut b).is_ok()
                && b.left <= a.left + 8 && b.top <= a.top + 8
                && b.right >= a.right - 8 && b.bottom >= a.bottom - 8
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
            let codecs = crate::capture::probe_hardware_codecs().map(|v| {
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
        "checkForUpdate" | "downloadAndInstallUpdate" | "prepareUpdate"
    ) {
        app.update_client.clone()
    } else {
        app.client.clone()
    };
    let local = local.clone();
    runtime.spawn(async move {
        let platform = || Platform::parse(call.params["platform"].as_str().unwrap_or(""));
        let result = match call.method.as_str() {
            "listCaptureSources" => tokio::task::spawn_blocking(crate::capture::enumerate::list)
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
            "discoverLive" => stream_resolver::discovery::discover(
                &client,
                call.params["source"].as_str().unwrap_or(""),
                call.params["query"].as_str().unwrap_or("").trim(),
            ).await,
            "resolveStreamLocal" => {
                stream_resolver::resolve_local(
                    &client,
                    call.params["url"].as_str().unwrap_or(""),
                    call.params["cookie"].as_str(),
                )
                .await
            }
            "getPlatformLoginStatus" => cookies::status(),
            "savePlatformCookie" => {
                platform().and_then(|platform| cookies::save(platform, &call.params["cookie"]))
            }
            "clearPlatformCookie" => platform().and_then(cookies::clear),
            "networkProfile" => Ok(crate::sys::upnp::network_profile().await),
            "detectPublicIp" => Ok(json!({"ip":local.detect_public_ip().await})),
            "roomInvitation" => crate::sys::invites::handle(&call.params),
            "roomDevice" => crate::sys::device_access::handle(&call.params).await,
            "getLocalServerStatus" => local.status().await,
            "startLocalServer" => local.start(&call.params).await,
            "stopLocalServer" => local.stop().await,
            "checkForUpdate" => Ok(updater::check_for_update(&client).await),
            "confirmStartup" => updater::confirm_startup(),
            "prepareUpdate" => {
                updater::prepare_update(&client, &queue, call.params["version"].as_str())
                    .await
                    .map_err(|error| anyhow::anyhow!("{error:#}"))
            }
            "installPreparedUpdate" => updater::install_prepared(
                &queue,
                &local,
                call.params["version"].as_str().unwrap_or(""),
                call.params["reopen"] != false,
            )
            .await
            .map_err(|error| anyhow::anyhow!("{error:#}")),
            "downloadAndInstallUpdate" => {
                match updater::prepare_update(&client, &queue, None).await {
                    Ok(info) => {
                        updater::install_prepared(
                            &queue,
                            &local,
                            info["version"].as_str().unwrap_or(""),
                            true,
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
