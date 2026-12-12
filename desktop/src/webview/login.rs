use crate::sys::cookies::{self, Platform};
use anyhow::{Context, Result, anyhow, ensure};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashMap, path::Path};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{Foundation::*, System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*},
    core::{HSTRING, Interface, PCWSTR, w},
};

const CLASS: PCWSTR = w!("SyncStage3D.PlatformLogin");
const WM_FINISH_LOGIN: u32 = WM_APP + 1;
type Completion = Box<dyn FnOnce(Result<Value>)>;

struct Login {
    platform: Platform,
    controller: Option<ICoreWebView2Controller>,
    complete: Completion,
    closing: bool,
    result: Option<Result<Value>>,
}

thread_local! {
    static WINDOWS: RefCell<HashMap<usize, Login>> = RefCell::new(HashMap::new());
}

pub(super) fn open_platform_login(
    parent: HWND,
    profile: &Path,
    platform: Platform,
    complete: Completion,
) -> Result<()> {
    ensure!(
        !WINDOWS.with(|windows| windows
            .borrow()
            .values()
            .any(|window| window.platform == platform)),
        "Login window is already open"
    );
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
    WINDOWS.with(|windows| {
        windows.borrow_mut().insert(
            hwnd.0 as usize,
            Login {
                platform,
                controller: None,
                complete,
                closing: false,
                result: None,
            },
        )
    });
    let profile = profile.with_file_name(if platform.key() == "youtube" {
        "youtube-login-webview2"
    } else {
        "platform-login-webview2"
    });
    let options = super::controller::environment_options();
    let result = unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(profile.as_os_str()),
            &options,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
                if exists(hwnd) {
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

fn exists(hwnd: HWND) -> bool {
    WINDOWS.with(|windows| windows.borrow().contains_key(&(hwnd.0 as usize)))
}

fn create_controller(hwnd: HWND, env: ICoreWebView2Environment) -> Result<()> {
    let env = env.cast::<ICoreWebView2Environment10>()?;
    unsafe {
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetIsInPrivateModeEnabled(true)?;
        let platform = WINDOWS.with(|windows| windows.borrow()[&(hwnd.0 as usize)].platform);
        options.SetProfileName(&HSTRING::from(platform.key()))?;
        env.CreateCoreWebView2ControllerWithOptions(
            hwnd,
            &options,
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                move |status, controller| {
                    if !exists(hwnd) {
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
    WINDOWS.with(|windows| {
        windows
            .borrow_mut()
            .get_mut(&(hwnd.0 as usize))
            .unwrap()
            .controller = Some(controller.clone())
    });
    unsafe {
        let view = controller.CoreWebView2()?;
        view.Settings()?.SetIsWebMessageEnabled(false)?;
        view.Settings()?.SetAreHostObjectsAllowed(false)?;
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
        view.Navigate(&HSTRING::from(platform.origin()))?;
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
    unsafe {
        let manager = controller
            .CoreWebView2()?
            .cast::<ICoreWebView2_2>()?
            .CookieManager()?;
        ensure!(
            SetTimer(Some(hwnd), 1, 10_000, None) != 0,
            "Could not start cookie query timer"
        );
        manager.GetCookies(&HSTRING::from(platform.origin()), &GetCookiesCompletedHandler::create(Box::new(move |status, list| {
            if exists(hwnd) {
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
                        entries.push(json!({"name":name,"value":value,"domain":domain}));
                    }
                    let has_auth_cookie = |names: &[&str]| {
                        entries.iter().any(|entry| {
                            entry["name"]
                                .as_str()
                                .is_some_and(|n| names.contains(&n))
                                && entry["value"]
                                    .as_str()
                                    .is_some_and(|value| !value.is_empty())
                        })
                    };
                    let required: &[&str] = match platform.key() {
                        "youtube" => &["SID", "__Secure-1PSID", "__Secure-3PSID"],
                        "bilibili" => &["SESSDATA"],
                        "huya" => &["yyuid", "udb_uid", "u_uid", "udb_passdata"],
                        "douyu" => &["acf_auth", "acf_ltkid", "acf_uid"],
                        "douyin" => &["sessionid", "sessionid_ss", "passport_auth_status", "sid_guard"],
                        "twitch" => &["auth-token"],
                        _ => &[],
                    };
                    if !required.is_empty() && !has_auth_cookie(required) {
                        anyhow::bail!("未确认 {} 登录成功，已保留原登录状态", platform.key());
                    }
                    if entries.is_empty() {
                        Ok(json!({"ok":true,"platform":platform.key(),"loggedIn":false,"cookieCount":0}))
                    } else {
                        cookies::save(platform, &Value::Array(entries))
                    }
                });
                finish_after_callback(hwnd, result);
            }
            Ok(())
        })))?;
    }
    Ok(())
}

fn finish_after_callback(hwnd: HWND, result: Result<Value>) {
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

fn finish(hwnd: HWND, result: Result<Value>) {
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
