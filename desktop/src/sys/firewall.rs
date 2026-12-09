use anyhow::{Result, ensure};
use std::path::Path;
use windows::{
    Win32::{
        Foundation::{CloseHandle, WAIT_OBJECT_0},
        System::{
            Com::*,
            SystemInformation::GetSystemDirectoryW,
            Threading::{GetExitCodeProcess, INFINITE, WaitForSingleObject},
        },
        UI::{Shell::*, WindowsAndMessaging::SW_HIDE},
    },
    core::{HSTRING, PCWSTR, w},
};

pub fn open_ports() -> Result<()> {
    let port = super::config::load(&serde_json::Value::Null)?.port;
    let mut buffer = [0u16; 512];
    let len = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    ensure!(len > 0 && len < buffer.len(), "Unable to locate System32");
    let directory = String::from_utf16(&buffer[..len])?;
    let cmd = HSTRING::from(Path::new(&directory).join("cmd.exe").as_os_str());
    // Run the fixed netsh commands from System32. Only the validated numeric port is variable.
    let args = HSTRING::from(format!(
        r#"/d /c netsh.exe advfirewall firewall delete rule name=SyncStage3D-TCP >nul 2>&1 & netsh.exe advfirewall firewall delete rule name=SyncStage3D-UDP >nul 2>&1 & netsh.exe advfirewall firewall add rule name=SyncStage3D-TCP dir=in action=allow protocol=TCP localport={port},7880,7881 && netsh.exe advfirewall firewall add rule name=SyncStage3D-UDP dir=in action=allow protocol=UDP localport=7882,3478"#
    ));
    let directory = HSTRING::from(directory);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(cmd.as_ptr()),
        lpParameters: PCWSTR(args.as_ptr()),
        lpDirectory: PCWSTR(directory.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let launch = ShellExecuteExW(&mut info);
        CoUninitialize();
        launch?;
        let wait = WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 1;
        let result = GetExitCodeProcess(info.hProcess, &mut code);
        CloseHandle(info.hProcess)?;
        result?;
        ensure!(
            wait == WAIT_OBJECT_0 && code == 0,
            "Firewall update failed ({code})"
        );
    }
    Ok(())
}
