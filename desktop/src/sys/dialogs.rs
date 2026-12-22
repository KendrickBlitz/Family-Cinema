use anyhow::{Result, ensure};
use webview2_com::take_pwstr;
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::*,
        UI::{Shell::*, WindowsAndMessaging::SW_SHOWNORMAL},
    },
    core::{HSTRING, PCWSTR, w},
};

pub fn pick_folder(owner: HWND) -> Result<Option<String>> {
    let folder = unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
        dialog.SetTitle(w!("选择本机电影/视频库目录"))?;
        match dialog.Show(Some(owner)) {
            Ok(()) => Some(take_pwstr(
                dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?,
            )),
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => None,
            Err(e) => return Err(e.into()),
        }
    };
    Ok(folder)
}

pub fn open_display_settings() -> Result<()> {
    launch("ms-settings:display")
}

pub fn open_url(raw: &str) -> Result<()> {
    let url = crate::relay::http_url(raw)?;
    launch(url.as_str())
}

// Only two known Store products. Keep the general URL handler HTTP(S)-only.
fn extension_id(codec: &str) -> Option<&'static str> {
    match codec {
        "av1" => Some("9MVZQVXJBQ9V"),
        "h265" => Some("9N4WGH0Z6VHQ"),
        _ => None,
    }
}

pub fn open_video_extension(codec: &str) -> Result<()> {
    let id = extension_id(codec).ok_or_else(|| anyhow::anyhow!("Unknown extension"))?;
    launch(&format!("ms-windows-store://pdp/?ProductId={id}"))
        .or_else(|_| open_url(&format!("https://apps.microsoft.com/detail/{id}")))
}

#[test]
fn store_links_are_limited_to_video_extensions() {
    assert_eq!(extension_id("h265"), Some("9N4WGH0Z6VHQ"));
    assert_eq!(extension_id("av1"), Some("9MVZQVXJBQ9V"));
    assert_eq!(extension_id("h265&mode=mini"), None);
    assert_eq!(extension_id("https://example.org/"), None);
}

fn launch(target: &str) -> Result<()> {
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(target),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!(result.0 as isize > 32, "Unable to open the default browser");
    Ok(())
}
