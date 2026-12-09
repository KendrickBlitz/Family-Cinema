//! Independent WebView2 receiver for the capture fixture, without the desktop bridge.
#[path = "../src/webview/controller.rs"]
mod controller;
use anyhow::{Context, Result, ensure};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs2,
    ProcessFailedEventHandler,
};
use windows::{
    Win32::{Foundation::RECT, System::Com::*, UI::WindowsAndMessaging::*},
    core::{HSTRING, Interface, w},
};
fn main() -> Result<()> {
    let url = std::env::args().nth(1).context("Missing fixture URL")?;
    ensure!(
        reqwest::Url::parse(&url)?.host_str() == Some("127.0.0.1"),
        "Expected loopback fixture"
    );
    let profile =
        std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").context("Missing receiver profile")?;
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            w!("STATIC"),
            w!("Phase 2 receiver"),
            WS_POPUP,
            0,
            0,
            160,
            90,
            None,
            None,
            None,
            None,
        )?;
        let controller = controller::create(hwnd, profile.into())?;
        controller.SetBounds(RECT {
            left: 0,
            top: 0,
            right: 160,
            bottom: 90,
        })?;
        controller.SetIsVisible(true)?;
        let view = controller.CoreWebView2()?;
        let mut token = 0;
        view.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let mut kind = Default::default();
                    args.ProcessFailedKind(&mut kind)?;
                    let details: ICoreWebView2ProcessFailedEventArgs2 = args.cast()?;
                    let mut reason = Default::default();
                    let mut code = 0;
                    details.Reason(&mut reason)?;
                    details.ExitCode(&mut code)?;
                    eprintln!(
                        "WebView2 ProcessFailed kind={kind:?} reason={reason:?} exit={code:#x}"
                    );
                }
                PostQuitMessage(2);
                Ok(())
            })),
            &mut token,
        )?;
        view.Navigate(&HSTRING::from(url))?;
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        ensure!(message.wParam.0 == 0, "WebView2 receiver process exited");
        controller.Close()?;
    }
    Ok(())
}
