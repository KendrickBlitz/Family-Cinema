use anyhow::{Context, Result};
use std::{path::PathBuf, sync::mpsc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::Foundation::HWND,
    core::{HSTRING, PCWSTR},
};
const FLAGS: &str = concat!(
    "--disable-renderer-backgrounding --disable-background-timer-throttling ",
    "--disable-backgrounding-occluded-windows --enable-gpu-rasterization --enable-zero-copy ",
    "--ignore-gpu-blocklist --disable-features=CalculateNativeWinOcclusion,AllowWgcScreenCapturer,D3D12VideoEncodeAccelerator ",
    // Let the runtime advertise its supported RTP codecs. A platform HEVC
    // decoder alone does not provide a WebRTC HEVC depacketizer.
    "--enable-features=msWebView2TextureStream,MediaFoundationVideoEncodeAccelerator,",
    "msMediaFoundationHwH264Encoding,PlatformH264CbpEncoding,",
    "MediaFoundationH264CbpEncoding --autoplay-policy=no-user-gesture-required"
);

pub(super) fn environment_options() -> ICoreWebView2EnvironmentOptions {
    let options = CoreWebView2EnvironmentOptions::default();
    unsafe {
        options.set_additional_browser_arguments(FLAGS.into());
    }
    options.into()
}

pub fn create(hwnd: HWND, profile: PathBuf) -> Result<ICoreWebView2Controller> {
    let options = environment_options();
    let (tx, rx) = mpsc::channel();
    CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            Ok(CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                &HSTRING::from(profile.as_os_str()),
                &options,
                &handler,
            )?)
        }),
        Box::new(move |status, env| {
            status?;
            let _ = tx.send(env);
            Ok(())
        }),
    )?;
    let env = rx.recv()?.context("Missing WebView2 environment")?;
    let (tx, rx) = mpsc::channel();
    CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe { Ok(env.CreateCoreWebView2Controller(hwnd, &handler)?) }),
        Box::new(move |status, c| {
            status?;
            let _ = tx.send(c);
            Ok(())
        }),
    )?;
    rx.recv()?.context("Missing WebView2 controller")
}
