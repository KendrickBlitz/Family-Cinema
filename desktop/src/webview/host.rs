use crate::capture::Sessions;
use anyhow::{Result, bail};
use reqwest::Url;
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
    sync::mpsc,
};
use tokio::runtime::Handle;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::{
            LibraryLoader::GetModuleHandleW,
            RemoteDesktop::{
                NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification,
                WTSUnRegisterSessionNotification,
            },
        },
        UI::{HiDpi::*, Input::KeyboardAndMouse::{
            GetAsyncKeyState, MOD_CONTROL, MOD_SHIFT, MOD_NOREPEAT, RegisterHotKey,
            UnregisterHotKey, VK_F9,
        }, WindowsAndMessaging::*},
    },
    core::{HSTRING, Interface, PCWSTR, PWSTR, w},
};

use super::bridge::{Event, Queue, dispatch};
use super::seat_mouse;
use crate::relay::is_private_lan_host;
use crate::{relay::Loopback, sys::dialogs};

pub const CLASS: PCWSTR = w!("SyncStage3D.WebView2");
const VOICE_KEY_TIMER: usize = 0x5343;
const CLOSE_TIMER: usize = 0x5344;
const STOP_SHARE: i32 = 0x5345;

pub(super) fn share_hotkey(hwnd: HWND, enabled: bool) -> Result<()> {
    unsafe {
        let _ = UnregisterHotKey(Some(hwnd), STOP_SHARE);
        if enabled {
            RegisterHotKey(Some(hwnd), STOP_SHARE, MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_F9.0 as u32)?;
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct VoiceKey {
    key: i32,
    pressed: bool,
    wait_for_release: bool,
}

struct Pump {
    view: ICoreWebView2,
    rx: mpsc::Receiver<Event>,
    vsr: Rc<RefCell<Option<super::vsr::Session>>>,
    decode: Rc<RefCell<Option<super::vsr::Session>>>,
    sessions: Rc<RefCell<Sessions>>,
    queue: Queue,
    app: Loopback,
    runtime: Handle,
    local: std::sync::Arc<crate::sys::local_manager::LocalManager>,
    profile: PathBuf,
    danmaku: crate::danmaku::Subscriptions,
}

impl Pump {
    fn drain(&self) {
        for event in self.rx.try_iter() {
            match event {
                Event::VsrPresent(key) => {
                    if let Some(s)=self.vsr.borrow().as_ref() { s.present(&key); }
                    if let Some(s)=self.decode.borrow().as_ref() { s.present(&key); }
                }
                Event::Capture(id, notice) => {
                    if let Err(e) = self.sessions.borrow_mut().notice(&self.view, &id, notice) {
                        eprintln!("Capture delivery: {e:#}");
                    }
                }
                Event::Call(call) => dispatch(
                    call,
                    &self.queue,
                    &self.app,
                    &self.runtime,
                    &self.local,
                    &self.profile,
                    &self.danmaku,
                ),
                Event::Reply(value) => unsafe {
                    if let Ok(src) = com_string(|p| self.view.Source(p))
                        && trusted(&src, &self.app.origin)
                    {
                        let _ = self
                            .view
                            .PostWebMessageAsJson(&HSTRING::from(value.to_string()));
                    }
                },
            }
        }
    }
}

thread_local! {
    static CONTROLLER: RefCell<Option<ICoreWebView2Controller>> = const { RefCell::new(None) };
    static PUMP: RefCell<Option<Rc<Pump>>> = const { RefCell::new(None) };
    static VOICE_KEY: Cell<Option<VoiceKey>> = const { Cell::new(None) };
    static SESSION_LOCKED: Cell<bool> = const { Cell::new(false) };
    static FULLSCREEN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub(super) fn configure_voice_key(hwnd: HWND, key: Option<i32>) -> Result<()> {
    VOICE_KEY.set(None);
    unsafe {
        let _ = KillTimer(Some(hwnd), VOICE_KEY_TIMER);
    }
    if let Some(key) = key {
        if !matches!(key, 0x30..=0x39 | 0x41..=0x5a | 0x70..=0x7b) {
            bail!("Unsupported push-to-talk key");
        }
        // Read only the configured key. The high bit represents its current state.
        // A key already down on entry must be released before it can open the mic.
        let pressed = unsafe { GetAsyncKeyState(key) < 0 };
        if unsafe { SetTimer(Some(hwnd), VOICE_KEY_TIMER, 15, None) } == 0 {
            bail!("Could not register push-to-talk timer");
        }
        VOICE_KEY.set(Some(VoiceKey {
            key,
            pressed: false,
            wait_for_release: pressed,
        }));
    }
    Ok(())
}

fn poll_voice_key() {
    let Some(mut binding) = VOICE_KEY.get() else {
        return;
    };
    if SESSION_LOCKED.get() {
        return;
    }
    let down = unsafe { GetAsyncKeyState(binding.key) < 0 };
    if binding.key == VK_F9.0 as i32 && down
        && unsafe { GetAsyncKeyState(0x11) < 0 && GetAsyncKeyState(0x10) < 0 }
    {
        if binding.pressed {
            send_voice_key(binding.key, false);
        }
        binding.pressed = false;
        binding.wait_for_release = true;
    } else if binding.wait_for_release {
        binding.wait_for_release = down;
    } else if down != binding.pressed {
        binding.pressed = down;
        send_voice_key(binding.key, down);
    }
    VOICE_KEY.set(Some(binding));
}

fn send_voice_key(key: i32, down: bool) {
    PUMP.with(|pump| {
        if let Some(pump) = pump.borrow().as_ref() {
            pump.queue.send(Event::Reply(
                json!({"kind":"voiceKey","key":key,"down":down}),
            ));
        }
    });
}

/// Apply a 100%-opaque COMPLEXREGION (full window minus a single 1x1 bottom-right
/// corner pixel) so Chromium/Edge's NativeWindowOcclusionTrackerWin skips this window
/// (`GetWindowRgn == COMPLEXREGION`) without any transparency or WS_EX_LAYERED blending.
fn set_non_occluding_region(hwnd: HWND, active: bool) {
    unsafe {
        if !active {
            let _ = SetWindowRgn(hwnd, None, true);
            return;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return;
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w <= 2 || h <= 2 {
            return;
        }
        let full = CreateRectRgn(0, 0, w, h);
        if full.is_invalid() {
            return;
        }
        let corner = CreateRectRgn(w - 1, h - 1, w, h);
        if !corner.is_invalid() {
            let _ = CombineRgn(Some(full), Some(full), Some(corner), RGN_DIFF);
            let _ = DeleteObject(corner.into());
        }
        if SetWindowRgn(hwnd, Some(full), true) == 0 {
            let _ = DeleteObject(full.into());
        }
    }
}

fn bounds(hwnd: HWND, controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
    unsafe {
        let mut rect = RECT::default();
        GetClientRect(hwnd, &mut rect)?;
        controller.SetBounds(rect)
    }
}

fn fullscreen(hwnd: HWND, view: &ICoreWebView2) -> windows::core::Result<()> {
    let saved = std::cell::Cell::new(None);
    unsafe {
        view.add_ContainsFullScreenElementChanged(
            &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(view) = sender else { return Ok(()) };
                let mut active = windows::core::BOOL::default();
                view.ContainsFullScreenElement(&mut active)?;
                if active.as_bool() && saved.get().is_none() {
                    let mut placement = WINDOWPLACEMENT {
                        length: size_of::<WINDOWPLACEMENT>() as u32,
                        ..Default::default()
                    };
                    GetWindowPlacement(hwnd, &mut placement)?;
                    let style = GetWindowLongW(hwnd, GWL_STYLE);
                    let mut info = MONITORINFO {
                        cbSize: size_of::<MONITORINFO>() as u32,
                        ..Default::default()
                    };
                    GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info)
                        .ok()?;
                    saved.set(Some((placement, style)));
                    FULLSCREEN.with(|f| f.set(true));
                    SetWindowLongW(hwnd, GWL_STYLE, style & !(WS_OVERLAPPEDWINDOW.0 as i32));
                    let r = info.rcMonitor;
                    SetWindowPos(
                        hwnd,
                        None,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_FRAMECHANGED | SWP_NOZORDER,
                    )?;
                    set_non_occluding_region(hwnd, true);
                } else if !active.as_bool()
                    && let Some((placement, style)) = saved.take()
                {
                    FULLSCREEN.with(|f| f.set(false));
                    set_non_occluding_region(hwnd, false);
                    SetWindowLongW(hwnd, GWL_STYLE, style);
                    SetWindowPlacement(hwnd, &placement)?;
                    SetWindowPos(
                        hwnd,
                        None,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_NOZORDER,
                    )?;
                }
                Ok(())
            })),
            &mut 0,
        )
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        match msg {
            WM_INPUT => {
                seat_mouse::input(hwnd, lparam);
                // Foreground WM_INPUT still needs DefWindowProcW below.
            }
            WM_TIMER if wparam.0 == seat_mouse::TIMER => {
                seat_mouse::tick(hwnd);
                return LRESULT(0);
            }
            WM_ACTIVATEAPP if wparam.0 == 0 => seat_mouse::release(),
            WM_ACTIVATE if wparam.0 & 0xffff == 0 => seat_mouse::release(),
            WM_CANCELMODE | WM_ENTERSIZEMOVE | WM_ENTERMENULOOP => seat_mouse::release(),
            WM_WTSSESSION_CHANGE => match wparam.0 as u32 {
                WTS_SESSION_LOCK => {
                    SESSION_LOCKED.set(true);
                    seat_mouse::release();
                    if let Some(mut binding) = VOICE_KEY.get() {
                        if binding.pressed {
                            send_voice_key(binding.key, false);
                        }
                        binding.pressed = false;
                        binding.wait_for_release = true;
                        VOICE_KEY.set(Some(binding));
                    }
                }
                WTS_SESSION_UNLOCK => SESSION_LOCKED.set(false),
                _ => {}
            },
            WM_HOTKEY if wparam.0 == STOP_SHARE as usize => {
                PUMP.with(|pump| {
                    if let Some(pump) = pump.borrow().as_ref() {
                        let _ = pump.view.PostWebMessageAsJson(&HSTRING::from(r#"{"kind":"stopShare"}"#));
                        pump.sessions.borrow_mut().stop_all(&pump.view, "Capture stopped");
                    }
                });
                return LRESULT(0);
            }
            WM_CLOSE => {
                seat_mouse::release();
                // Give the WebView one turn to send the explicit leave event
                // while the embedded server and its WebSockets are still alive.
                if let Some(c) = CONTROLLER.with(|c| c.borrow().clone()) {
                    if let Ok(view) = c.CoreWebView2() {
                        let msg = HSTRING::from(r#"{"kind":"windowClosing"}"#);
                        if view.PostWebMessageAsJson(&msg).is_ok()
                            && SetTimer(Some(hwnd), CLOSE_TIMER, 250, None) != 0
                        {
                            return LRESULT(0);
                        }
                    }
                }
            }
            WM_TIMER if wparam.0 == CLOSE_TIMER => {
                let _ = KillTimer(Some(hwnd), CLOSE_TIMER);
                return DefWindowProcW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
            }
            WM_TIMER if wparam.0 == VOICE_KEY_TIMER => {
                poll_voice_key();
                return LRESULT(0);
            }
            crate::sys::invites::WAKE if (100000..=999999).contains(&wparam.0) => {
                crate::sys::invites::PENDING.store(wparam.0 as u32, std::sync::atomic::Ordering::Release);
                if let Some(c) = CONTROLLER.with(|c| c.borrow().clone())
                    && let Ok(view) = c.CoreWebView2()
                {
                    let _ = view.PostWebMessageAsJson(&HSTRING::from(r#"{"kind":"roomInvitation"}"#));
                }
                return LRESULT(0);
            }
            WM_APP => {
                if let Some(pump) = PUMP.with(|p| p.borrow().clone()) {
                    pump.drain();
                }
                return LRESULT(0);
            }
            WM_DISPLAYCHANGE | WM_SETTINGCHANGE | WM_EXITSIZEMOVE => {
                seat_mouse::release();
                if let Some(c) = CONTROLLER.with(|c| c.borrow().clone())
                    && let Ok(view) = c.CoreWebView2()
                {
                    let _ = view.PostWebMessageAsJson(&HSTRING::from(r#"{"kind":"displayChanged"}"#));
                }
            }
            WM_SIZE | WM_MOVE | WM_SETFOCUS => {
                if msg != WM_SETFOCUS { seat_mouse::release(); }
                if let Some(c) = CONTROLLER.with(|c| c.borrow().clone()) {
                    match msg {
                        WM_SIZE => {
                            let _ = bounds(hwnd, &c);
                            let is_fs = FULLSCREEN.with(|f| f.get());
                            if is_fs || wparam.0 == SIZE_MAXIMIZED as usize {
                                set_non_occluding_region(hwnd, true);
                            } else if wparam.0 == SIZE_RESTORED as usize {
                                set_non_occluding_region(hwnd, false);
                            }
                            if let Ok(view) = c.CoreWebView2() {
                                let msg = json!({"kind":"windowMinimized","minimized":wparam.0 == SIZE_MINIMIZED as usize});
                                let _ = view.PostWebMessageAsJson(&HSTRING::from(msg.to_string()));
                            }
                        }
                        WM_MOVE => {
                            let _ = c.NotifyParentWindowPositionChanged();
                        }
                        _ => {
                            let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                        }
                    }
                }
            }
            WM_GETMINMAXINFO => {
                let info = &mut *(lparam.0 as *mut MINMAXINFO);
                let dpi = GetDpiForWindow(hwnd).max(96) as i32;
                info.ptMinTrackSize = POINT {
                    x: 1024 * dpi / 96,
                    y: 680 * dpi / 96,
                };
                return LRESULT(0);
            }
            WM_DPICHANGED => {
                let rect = &*(lparam.0 as *const RECT);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                return LRESULT(0);
            }
            WM_DESTROY => {
                let _ = share_hotkey(hwnd, false);
                seat_mouse::release();
                let _ = WTSUnRegisterSessionNotification(hwnd);
                PostQuitMessage(0);
                return LRESULT(0);
            }
            _ => {}
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

fn window() -> Result<HWND> {
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let class = WNDCLASSW {
            hInstance: instance,
            lpfnWndProc: Some(window_proc),
            lpszClassName: CLASS,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            hIcon: LoadIconW(Some(instance), PCWSTR(std::ptr::without_provenance(1)))?,
            hbrBackground: CreateSolidBrush(COLORREF(0x000b0909)),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return Err(windows::core::Error::from_thread().into());
        }
        let dpi = GetDpiForSystem() as i32;
        Ok(CreateWindowExW(
            Default::default(),
            CLASS,
            w!("SyncStage 3D · 全栖私人放映厅与实时投屏系统"),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            1440 * dpi / 96,
            900 * dpi / 96,
            None,
            None,
            Some(instance),
            None,
        )?)
    }
}

pub fn has_runtime() -> bool {
    let mut version = PWSTR::null();
    let ok = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version) }
        .is_ok();
    ok && !take_pwstr(version).is_empty()
}

pub(super) fn com_string(
    get: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>,
) -> windows::core::Result<String> {
    let mut value = PWSTR::null();
    get(&mut value)?;
    Ok(take_pwstr(value))
}

fn trusted(raw: &str, origin: &str) -> bool {
    Url::parse(raw).is_ok_and(|u| {
        u.origin().ascii_serialization() == origin && matches!(u.path(), "/" | "/index.html")
    })
}

fn intercept_media(view: &ICoreWebView2, app: Loopback) -> Result<()> {
    unsafe {
        let filters = view.cast::<ICoreWebView2_22>()?;
        for pattern in [w!("http://*"), w!("https://*")] {
            for context in [
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA,
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH,
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST,
            ] {
                filters.AddWebResourceRequestedFilterWithRequestSourceKinds(
                    pattern,
                    context,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                )?;
            }
        }
        let mut token = 0;
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                redirect_media_request(&app, &args)?;
            }
            Ok(())
        }));
        view.add_WebResourceRequested(&handler, &mut token)?;
    }
    Ok(())
}

fn redirect_media_request(
    app: &Loopback,
    args: &ICoreWebView2WebResourceRequestedEventArgs,
) -> windows::core::Result<()> {
    unsafe {
        let request = args.Request()?;
        let method = com_string(|p| request.Method(p))?;
        if !matches!(method.as_str(), "GET" | "HEAD") {
            return Ok(());
        }
        let headers = request.Headers()?;
        let origin = com_string(|p| headers.GetHeader(w!("Origin"), p)).unwrap_or_default();
        if !origin.is_empty() && origin != app.origin {
            return Ok(());
        }
        let Ok(url) = crate::relay::http_url(&com_string(|p| request.Uri(p))?) else {
            return Ok(());
        };
        let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
        args.ResourceContext(&mut context)?;
        if let Some(target) =
            app.media_redirect(&url, context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA)
        {
            // Rewrite before sending the request. A cross-origin HTTP redirect
            // from a public CDN to loopback can fail Chromium's CORS checks.
            request.SetUri(&HSTRING::from(target.as_str()))?;
        }
    }
    Ok(())
}

fn navigation(view: &ICoreWebView2, origin: String, capture: Rc<RefCell<Sessions>>, vsr: Rc<RefCell<Option<super::vsr::Session>>>, decode: Rc<RefCell<Option<super::vsr::Session>>>,window:usize) -> Result<()> {
    unsafe {
        let mut token = 0;
        let nav_origin = origin.clone();
        view.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |sender, args| {
                seat_mouse::release();
                if let Some(view) = sender {
                    drop(vsr.borrow_mut().take());
                    drop(decode.borrow_mut().take());
                    let _ = share_hotkey(HWND(window as _), false);
                    capture.borrow_mut().navigating(&view);
                }
                if let Some(args) = args {
                    let uri = com_string(|p| args.Uri(p))?;
                    if trusted(&uri,&nav_origin){super::hdr_guard::cleanup(window)}
                    args.SetCancel(!trusted(&uri, &nav_origin))?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let perm_origin = origin;
        view.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let uri = com_string(|p| args.Uri(p))?;
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                    args.PermissionKind(&mut kind)?;
                    if trusted(&uri, &perm_origin)
                        && matches!(
                            kind,
                            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                | COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
                        )
                    {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                    let mut gesture = windows::core::BOOL(0);
                    args.IsUserInitiated(&mut gesture)?;
                    if gesture.as_bool() {
                        let _ = dialogs::open_url(&com_string(|p| args.Uri(p))?);
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        view.cast::<ICoreWebView2_14>()?
            .add_ServerCertificateErrorDetected(
                &ServerCertificateErrorDetectedEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        let url = com_string(|p| args.RequestUri(p))?;
                        let allow = Url::parse(&url)
                            .is_ok_and(|url| url.host_str().is_some_and(is_private_lan_host));
                        args.SetAction(if allow {
                            COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW
                        } else {
                            COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL
                        })?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
    }
    Ok(())
}

pub fn run(
    app: Loopback,
    profile: PathBuf,
    runtime: Handle,
    local: std::sync::Arc<crate::sys::local_manager::LocalManager>,
) -> Result<()> {
    let hwnd = window()?;
    let c = super::controller::create(hwnd, profile.clone())?;
    let view = unsafe { c.CoreWebView2()? };
    let sessions = Rc::new(RefCell::new(Sessions::default()));
    fullscreen(hwnd, &view)?;
    let vsr = Rc::new(RefCell::new(None));
    let decode = Rc::new(RefCell::new(None));
    navigation(&view, app.origin.clone(), sessions.clone(), vsr.clone(), decode.clone(),hwnd.0 as usize)?;
    intercept_media(&view, app.clone())?;
    let recovery_mode = std::env::args_os().skip(1).any(|a| a=="--safe-mode" || a=="--recovered")
        || unsafe { GetAsyncKeyState(0x10) < 0 }; // Hold Shift during startup.
    let script = include_str!("../../resources/preload.js").replace(
        "__SYNCSTAGE_SETTINGS__",
        &json!({"origin":app.origin,"token":app.token,"mediaBase":app.media_base(),"updateChannel":crate::updater::update_channel(),"appVersion":env!("CARGO_PKG_VERSION"),"recoveryMode":recovery_mode}).to_string(),
    );
    let script_view = view.clone();
    AddScriptToExecuteOnDocumentCreatedCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            Ok(
                script_view
                    .AddScriptToExecuteOnDocumentCreated(&HSTRING::from(script), &handler)?,
            )
        }),
        Box::new(|status, _| status),
    )?;
    let (sender, rx) = mpsc::channel();
    let queue = Queue {
        hwnd: hwnd.0 as usize,
        sender,
    };
    let calls = queue.clone();
    let capture = sessions.clone();
    let gpu_session = vsr.clone();
    let decode_session = decode.clone();
    let origin = app.origin.clone();
    unsafe {
        let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        let mut token = 0;
        let guard_window=hwnd.0 as usize;
        view.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_,args| {
                if let Some(args)=args {
                    let mut kind=COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                    args.ProcessFailedKind(&mut kind)?;
                    if matches!(kind,COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED|COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) {
                        seat_mouse::release();
                        super::hdr_guard::cleanup(guard_window);
                    }
                }
                Ok(())
            })), &mut token)?;
        view.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                if let Some(args) = args
                    && trusted(&com_string(|p| args.Source(p))?, &origin)
                {
                    let raw = com_string(|p| args.WebMessageAsJson(p))?;
                    if raw.len() <= 768 * 1024
                        && let Ok(call) = serde_json::from_str::<super::bridge::Call>(&raw)
                        && let Some(view) = sender
                    {
                        let limit = match call.method.as_str() {
                            "ocrHudImage" => 768 * 1024,
                            "savePlatformCookie" => 256 * 1024,
                            "profileUpgrade" | "installPreparedUpdate" => 600 * 1024,
                            _ => 64 * 1024,
                        };
                        if raw.len() > limit {
                            calls.send(Event::Reply(json!({"id":call.id,"error":"Desktop message too large"})));
                        } else if call.method == "seatMouse" {
                            // Act in this trusted document's callback, before any queued navigation.
                            let action = call.params["action"].as_str().unwrap_or("");
                            let session = call.params["session"].as_str().unwrap_or("");
                            let ok = !SESSION_LOCKED.get() && seat_mouse::command(&calls, action, session);
                            calls.send(Event::Reply(json!({"id":call.id, "result":ok})));
                        } else if call.method=="viewerHdr" {
                            let action=call.params["action"].as_str().unwrap_or("");
                            if matches!(action,"acquire"|"status"|"release") {
                                super::hdr_guard::request(calls.hwnd,action,Some((calls.clone(),call.id)));
                            } else {
                                calls.send(Event::Reply(json!({"id":call.id,"error":"Invalid HDR action"})));
                            }
                        } else if matches!(call.method.as_str(), "vsrInfo" | "vsrOpen" | "vsrFrame" | "vsrClose") {
                            let slot = if call.params["independent"] == true { &decode } else { &vsr };
                            super::vsr::handle(&mut slot.borrow_mut(), &view, &calls, &call, &origin);
                        } else if let Some(result) = capture.borrow_mut().handle(
                            &view,
                            &calls,
                            &call.method,
                            &call.id,
                            &call.params,
                        ) {
                            if let Err(e) = result {
                                eprintln!("Capture message: {e:#}");
                            }
                        } else {
                            calls.send(Event::Call(call));
                        }
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        c.cast::<ICoreWebView2Controller2>()?
            .SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                A: 255,
                R: 9,
                G: 9,
                B: 11,
            })?;
        view.Settings()?.SetIsStatusBarEnabled(false)?;
        bounds(hwnd, &c)?;
        c.SetIsVisible(true)?;
        CONTROLLER.with(|cell| cell.replace(Some(c.clone())));
        PUMP.with(|cell| {
            cell.replace(Some(Rc::new(Pump {
                view: view.clone(),
                rx,
                vsr: gpu_session,
                decode: decode_session,
                sessions: sessions.clone(),
                queue: queue.clone(),
                app: app.clone(),
                runtime,
                local,
                profile,
                danmaku: Default::default(),
            })))
        });
        // Older versions may have already cached the unversioned entry page.
        view.Navigate(&HSTRING::from(format!(
            "{}/?v={}",
            app.origin,
            env!("CARGO_PKG_VERSION")
        )))?;
        let _ = ShowWindow(hwnd, SW_SHOW);
        let mut message = MSG::default();
        loop {
            match GetMessageW(&mut message, None, 0, 0).0 {
                -1 => bail!("GetMessageW failed"),
                0 => break,
                _ => {
                    let _ = TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
        }
        seat_mouse::release();
        PUMP.with(|cell| cell.take());
        super::hdr_guard::cleanup(guard_window);
        sessions.borrow_mut().clear();
        CONTROLLER.with(|cell| cell.take());
        c.Close()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_private_lan_host;

    #[test]
    fn certificate_exception_is_limited_to_private_lan_hosts() {
        for host in [
            "LOCALHOST",
            "::1",
            "[::1]",
            "media.Local",
            "10.0.0.1",
            "127.42.1.2",
            "192.168.42.1",
            "172.16.0.1",
            "172.31.255.255",
        ] {
            assert!(is_private_lan_host(host), "{host}");
        }
        for host in [
            "",
            ".local",
            "local",
            "local.test",
            "1.2.3.4",
            "172.15.1.1",
            "172.32.0.0",
            "100.64.0.1",
            "169.254.0.1",
            "192.168.1.999",
            "fd00::1",
            "localhost.example",
        ] {
            assert!(!is_private_lan_host(host), "{host}");
        }
    }
}
