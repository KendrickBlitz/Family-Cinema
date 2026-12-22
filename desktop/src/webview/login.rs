use crate::sys::cookies::Platform;
use anyhow::{Context, Result, anyhow, ensure};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashMap, path::Path, rc::Rc, sync::Mutex};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{Foundation::*, System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*},
    core::{HSTRING, Interface, PCWSTR, w},
};

const CLASS: PCWSTR = w!("SyncStage3D.PlatformLogin");
const WM_FINISH_LOGIN: u32 = WM_APP + 1;
type Completion = Box<dyn FnOnce(Result<Vec<Value>>)>;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    SignIn,
    Clear,
    #[cfg(test)]
    Probe {
        seed: bool,
    },
}

// Hold this guard until the DPAPI write finishes, including async validation.
// Otherwise a pending sign-in can restore credentials just after a sign-out.
static WRITERS: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
pub(super) struct WriteGuard(&'static str);

impl WriteGuard {
    pub(super) fn begin(platform: Platform) -> Result<Self> {
        let mut active = WRITERS.lock().unwrap();
        let key = platform.key();
        ensure!(!active.contains(&key), "该平台正在处理登录信息，请稍后重试");
        active.push(key);
        Ok(Self(key))
    }
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        WRITERS.lock().unwrap().retain(|key| *key != self.0);
    }
}

struct Login {
    platform: Platform,
    action: Action,
    // Late COM callbacks must not affect a new window reusing this HWND.
    lifetime: Rc<()>,
    controller: Option<ICoreWebView2Controller>,
    complete: Completion,
    closing: bool,
    result: Option<Result<Vec<Value>>>,
}

thread_local! {
    static WINDOWS: RefCell<HashMap<usize, Login>> = RefCell::new(HashMap::new());
}

pub(super) fn open_platform_login(
    parent: HWND,
    profile: &Path,
    platform: Platform,
    action: Action,
    complete: Completion,
) -> Result<()> {
    ensure!(
        !WINDOWS.with(|windows| windows
            .borrow()
            .values()
            .any(|window| window.platform == platform)),
        "Login window is already open"
    );
    let profile = profile
        .with_file_name("PlatformProfiles")
        .join(platform.key());
    let hwnd = unsafe {
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let _ = RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            lpszClassName: CLASS,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            ..Default::default()
        });
        let title = HSTRING::from(format!(
            "登录 {} — 登录完成后关闭窗口即可保存登录信息",
            platform.name()
        ));
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            CLASS,
            &title,
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            1000,
            760,
            Some(parent),
            None,
            Some(instance),
            None,
        )?
    };
    let lifetime = Rc::new(());
    let pending = Rc::downgrade(&lifetime);
    WINDOWS.with(|windows| {
        windows.borrow_mut().insert(
            hwnd.0 as usize,
            Login {
                platform,
                action,
                lifetime,
                controller: None,
                complete,
                closing: action != Action::SignIn,
                result: None,
            },
        )
    });
    let options = super::controller::environment_options();
    let result = unsafe {
        if action == Action::SignIn {
            let _ = ShowWindow(hwnd, SW_SHOW);
        } else if SetTimer(Some(hwnd), 1, 30_000, None) == 0 {
            finish(
                hwnd,
                Err(anyhow!("Could not start profile operation timer")),
            );
            return Ok(());
        }
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(profile.as_os_str()),
            &options,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
                if pending.upgrade().is_some() {
                    let result = status.map_err(anyhow::Error::from).and_then(|_| {
                        create_controller(hwnd, env.context("Missing login WebView2 environment")?)
                    });
                    if let Err(error) = result {
                        finish_after_callback(hwnd, Err(error));
                    }
                }
                Ok(())
            })),
        )
    };
    if let Err(error) = result {
        finish(hwnd, Err(error.into()));
    }
    Ok(())
}

fn profile_name(platform: Platform) -> String {
    format!("syncstage-login-{}", platform.key())
}

fn create_controller(hwnd: HWND, env: ICoreWebView2Environment) -> Result<()> {
    let env = env.cast::<ICoreWebView2Environment10>()?;
    unsafe {
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetIsInPrivateModeEnabled(false)?;
        let (platform, pending) = WINDOWS.with(|windows| {
            let windows = windows.borrow();
            let login = &windows[&(hwnd.0 as usize)];
            (login.platform, Rc::downgrade(&login.lifetime))
        });
        options.SetProfileName(&HSTRING::from(profile_name(platform)))?;
        env.CreateCoreWebView2ControllerWithOptions(
            hwnd,
            &options,
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                move |status, controller| {
                    if pending.upgrade().is_none() {
                        if let Some(controller) = controller {
                            let _ = controller.Close();
                        }
                        return Ok(());
                    }
                    let result = status.map_err(anyhow::Error::from).and_then(|_| {
                        attach(
                            hwnd,
                            platform,
                            controller.context("Missing login WebView2 controller")?,
                        )
                    });
                    if let Err(error) = result {
                        finish_after_callback(hwnd, Err(error));
                    }
                    Ok(())
                },
            )),
        )?;
    }
    Ok(())
}

fn attach(hwnd: HWND, platform: Platform, controller: ICoreWebView2Controller) -> Result<()> {
    let (action, pending) = WINDOWS.with(|windows| {
        let mut windows = windows.borrow_mut();
        let login = windows.get_mut(&(hwnd.0 as usize)).unwrap();
        login.controller = Some(controller.clone());
        (login.action, Rc::downgrade(&login.lifetime))
    });
    unsafe {
        let view = controller.CoreWebView2()?;
        let profile = view.cast::<ICoreWebView2_13>()?.Profile()?;
        let actual = super::host::com_string(|out| profile.ProfileName(out))?;
        ensure!(
            actual.eq_ignore_ascii_case(&profile_name(platform)),
            "Unexpected login profile"
        );
        let settings = view.Settings()?.cast::<ICoreWebView2Settings4>()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsPasswordAutosaveEnabled(false)?;
        settings.SetIsGeneralAutofillEnabled(false)?;
        if action == Action::Clear {
            // Clear site storage as well as cookies. This hidden controller
            // does not navigate or share the main application profile.
            profile
                .cast::<ICoreWebView2Profile2>()?
                .ClearBrowsingDataAll(&ClearBrowsingDataCompletedHandler::create(Box::new(
                    move |status| {
                        if pending.upgrade().is_some() {
                            finish_after_callback(
                                hwnd,
                                status.map(|_| Vec::new()).map_err(Into::into),
                            );
                        }
                        Ok(())
                    },
                )))?;
            return Ok(());
        }
        #[cfg(test)]
        if let Action::Probe { seed } = action {
            return tests::probe(hwnd, &view, seed);
        }
        let mut token = 0;
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|sender, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                    let uri = super::host::com_string(|out| args.Uri(out))?;
                    let mut initiated = false.into();
                    args.IsUserInitiated(&mut initiated)?;
                    if let Some(sender) = sender
                        && initiated.as_bool()
                        && crate::relay::http_url(&uri).is_ok_and(|url| url.scheme() == "https")
                    {
                        sender.Navigate(&HSTRING::from(uri))?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        resize(hwnd, &controller)?;
        controller.SetIsVisible(true)?;
        let page = if platform.key() == "bilibili" {
            "https://www.bilibili.com/"
        } else {
            platform.origin()
        };
        view.Navigate(&HSTRING::from(page))?;
    }
    Ok(())
}

fn resize(hwnd: HWND, controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
    unsafe {
        let mut bounds = RECT::default();
        GetClientRect(hwnd, &mut bounds)?;
        controller.SetBounds(bounds)
    }
}

fn collect(hwnd: HWND, platform: Platform, controller: ICoreWebView2Controller) -> Result<()> {
    let origin = if platform.key() == "bilibili" {
        "https://api.bilibili.com/"
    } else {
        platform.origin()
    };
    let view = unsafe { controller.CoreWebView2()? };
    collect_origin(hwnd, &view, origin)
}

fn collect_origin(hwnd: HWND, view: &ICoreWebView2, origin: &str) -> Result<()> {
    let pending = WINDOWS.with(|w| Rc::downgrade(&w.borrow()[&(hwnd.0 as usize)].lifetime));
    unsafe {
        let manager = view.cast::<ICoreWebView2_2>()?.CookieManager()?;
        ensure!(
            SetTimer(Some(hwnd), 1, 10_000, None) != 0,
            "Could not start cookie query timer"
        );
        manager.GetCookies(
            &HSTRING::from(origin),
            &GetCookiesCompletedHandler::create(Box::new(move |status, list| {
                if pending.upgrade().is_some() {
                    let result = status.map_err(anyhow::Error::from).and_then(|_| {
                        let list = list.context("Missing platform cookies")?;
                        let mut count = 0;
                        list.Count(&mut count)?;
                        let mut entries = Vec::new();
                        for index in 0..count {
                            let cookie = list.GetValueAtIndex(index)?;
                            let name = super::host::com_string(|out| cookie.Name(out))?;
                            let value = super::host::com_string(|out| cookie.Value(out))?;
                            let domain = super::host::com_string(|out| cookie.Domain(out))?;
                            let mut session = false.into();
                            cookie.IsSession(&mut session)?;
                            let mut expires = 0.0;
                            cookie.Expires(&mut expires)?;
                            entries.push(json!({
                                "name": name,
                                "value": value,
                                "domain": domain,
                                "session": session.as_bool(),
                                "expirationDate": (!session.as_bool()).then_some(expires)
                            }));
                        }
                        Ok(entries)
                    });
                    finish_after_callback(hwnd, result);
                }
                Ok(())
            })),
        )?;
    }
    Ok(())
}

fn finish_after_callback(hwnd: HWND, result: Result<Vec<Value>>) {
    let queued = WINDOWS.with(|windows| {
        let mut windows = windows.borrow_mut();
        if let Some(login) = windows.get_mut(&(hwnd.0 as usize)) {
            login.result = Some(result);
            true
        } else {
            false
        }
    });
    if queued {
        // Closing the controller in its own WebView2 callback can invalidate the callback.
        let _ = unsafe { PostMessageW(Some(hwnd), WM_FINISH_LOGIN, WPARAM(0), LPARAM(0)) };
    }
}

fn finish(hwnd: HWND, result: Result<Vec<Value>>) {
    let login = WINDOWS.with(|windows| windows.borrow_mut().remove(&(hwnd.0 as usize)));
    if let Some(login) = login {
        unsafe {
            let _ = KillTimer(Some(hwnd), 1);
            if let Some(controller) = login.controller {
                let _ = controller.Close();
            }
            let _ = DestroyWindow(hwnd);
        }
        (login.complete)(result);
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_FINISH_LOGIN => {
            let result = WINDOWS.with(|windows| {
                windows
                    .borrow_mut()
                    .get_mut(&(hwnd.0 as usize))
                    .and_then(|login| login.result.take())
            });
            if let Some(result) = result {
                finish(hwnd, result);
            }
        }
        WM_CLOSE => {
            let target = WINDOWS.with(|windows| {
                let mut windows = windows.borrow_mut();
                let login = windows.get_mut(&(hwnd.0 as usize))?;
                if login.closing {
                    return None;
                }
                login.closing = true;
                Some((login.platform, login.controller.clone()))
            });
            if let Some((platform, Some(controller))) = target {
                if let Err(error) = collect(hwnd, platform, controller) {
                    finish(hwnd, Err(error));
                }
            } else if target.is_some() {
                finish(
                    hwnd,
                    Err(anyhow!("Login window closed before initialization")),
                );
            }
        }
        WM_TIMER if wparam.0 == 1 => finish(hwnd, Err(anyhow!("Platform cookie query timed out"))),
        WM_SIZE => {
            let controller = WINDOWS.with(|windows| {
                windows
                    .borrow()
                    .get(&(hwnd.0 as usize))
                    .and_then(|login| login.controller.clone())
            });
            if let Some(controller) = controller {
                let _ = resize(hwnd, &controller);
            }
        }
        WM_NCDESTROY => {
            let login = WINDOWS.with(|windows| windows.borrow_mut().remove(&(hwnd.0 as usize)));
            if let Some(login) = login {
                if let Some(controller) = login.controller {
                    let _ = unsafe { controller.Close() };
                }
                (login.complete)(Err(anyhow!("Platform login window was destroyed")));
            }
            return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
        }
        _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    }
    LRESULT(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{process::Command, sync::mpsc};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};

    #[test]
    fn sign_in_and_clear_are_exclusive_per_platform() -> Result<()> {
        let bili = Platform::parse("bilibili")?;
        let youtube = Platform::parse("youtube")?;
        let first = WriteGuard::begin(bili)?;
        assert!(WriteGuard::begin(bili).is_err());
        let _parallel = WriteGuard::begin(youtube)?;
        drop(first);
        let _next = WriteGuard::begin(bili)?;
        Ok(())
    }

    // No page navigation. The probe only touches a synthetic domain in a temporary profile.
    pub(super) fn probe(hwnd: HWND, view: &ICoreWebView2, seed: bool) -> Result<()> {
        unsafe {
            let profile = view.cast::<ICoreWebView2_13>()?.Profile()?;
            let mut private = true.into();
            profile.IsInPrivateModeEnabled(&mut private)?;
            ensure!(!private.as_bool(), "Login is still in private mode");
            if seed {
                let manager = view.cast::<ICoreWebView2_2>()?.CookieManager()?;
                let fixture = manager.CreateCookie(
                    w!("fixture"),
                    w!("example"),
                    w!("login.invalid"),
                    w!("/"),
                )?;
                fixture.SetExpires((crate::sys::cookies::now_ms() / 1000 + 3600) as f64)?;
                manager.AddOrUpdateCookie(&fixture)?;
            }
        }
        collect_origin(hwnd, view, "https://login.invalid/")
    }

    #[test]
    #[ignore = "requires an interactive Windows session and WebView2"]
    fn persistence_and_clear_across_processes() -> Result<()> {
        const PHASE: &str = "SYNCSTAGE_TEST_LOGIN_PHASE";
        let Ok(phase) = std::env::var(PHASE) else {
            let root = tempfile::Builder::new()
                .prefix("login-fixture-")
                .tempdir()?;
            for phase in ["seed", "verify", "clear", "after"] {
                let status = Command::new(std::env::current_exe()?)
                    .args([
                        "--exact",
                        "webview::login::tests::persistence_and_clear_across_processes",
                        "--ignored",
                        "--nocapture",
                    ])
                    .env(PHASE, phase)
                    .env("APPDATA", root.path())
                    .env("LOCALAPPDATA", root.path())
                    .env_remove("WEBVIEW2_USER_DATA_FOLDER")
                    .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
                    .status()?;
                ensure!(status.success(), "isolated phase failed: {phase}");
            }
            return Ok(());
        };
        let root = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
        ensure!(
            root.parent() == Some(std::env::temp_dir().as_path())
                && root
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("login-fixture-")
                && std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none(),
            "Expected a temporary test profile"
        );
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        }
        let profile = root.join("WebView2");
        let run = |platform: &str, action: Action| -> Result<Vec<Value>> {
            let (send, recv) = mpsc::channel();
            open_platform_login(
                HWND::default(),
                &profile,
                Platform::parse(platform)?,
                action,
                Box::new(move |result| {
                    let _ = send.send(result);
                }),
            )?;
            wait_with_pump(recv)?
        };
        let read = Action::Probe { seed: false };
        let seed = Action::Probe { seed: true };
        match phase.as_str() {
            "seed" => {
                let saved = run("bilibili", seed)?;
                assert_eq!(saved.len(), 1);
                assert_eq!(saved[0]["session"], false);
                assert!(saved[0]["expirationDate"].is_number());
                assert!(run("huya", read)?.is_empty());
                assert_eq!(run("huya", seed)?.len(), 1);
            }
            "verify" => {
                assert_eq!(run("bilibili", read)?.len(), 1);
                assert_eq!(run("huya", read)?.len(), 1);
            }
            "clear" => {
                run("bilibili", Action::Clear)?;
            }
            "after" => {
                assert!(run("bilibili", read)?.is_empty());
                assert_eq!(run("huya", read)?.len(), 1);
            }
            _ => anyhow::bail!("Unknown test phase"),
        }
        unsafe {
            CoUninitialize();
        }
        Ok(())
    }
}
