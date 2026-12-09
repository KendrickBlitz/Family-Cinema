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

pub fn open_url(raw: &str) -> Result<()> {
    let url = crate::relay::http_url(raw)?;
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(url.as_str()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!(result.0 as isize > 32, "Unable to open the default browser");
    Ok(())
}
