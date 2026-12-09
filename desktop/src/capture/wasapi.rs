use super::Sink;
use anyhow::{Context, Result, ensure};
use std::{
    collections::HashMap,
    mem::ManuallyDrop,
    sync::mpsc,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::*,
        Media::Audio::*,
        System::{
            Com::{BLOB, StructuredStorage::*},
            Diagnostics::ToolHelp::*,
            Threading::*,
            Variant::VT_BLOB,
        },
        UI::WindowsAndMessaging::GetWindowThreadProcessId,
    },
    core::{Interface, Owned, Ref, implement, w},
};

pub const CHUNK: usize = 960 * 2 * 4;
fn window_pid(handle: usize) -> u32 {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(HWND(handle as _), Some(&mut pid));
    }
    pid
}

pub fn include_pid(handle: usize, browser: u32) -> Result<u32> {
    let target = window_pid(handle);
    let mut parents = HashMap::new();
    unsafe {
        let snapshot = Owned::new(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        Process32FirstW(*snapshot, &mut entry)?;
        loop {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            match Process32NextW(*snapshot, &mut entry) {
                Ok(()) => (),
                Err(err) if err.code() == ERROR_NO_MORE_FILES.to_hresult() => break,
                Err(err) => return Err(err.into()),
            }
        }
    }
    check_pid(target, std::process::id(), browser, &parents)?;
    ensure!(window_pid(handle) == target, "Selected window has changed");
    Ok(target)
}

fn check_pid(target: u32, own: u32, browser: u32, parents: &HashMap<u32, u32>) -> Result<()> {
    ensure!(
        target != 0 && parents.contains_key(&target),
        "Selected window has closed"
    );
    ensure!(target != own, "Cannot capture the desktop host");
    let mut pid = target;
    for _ in 0..=parents.len() {
        ensure!(
            pid != browser,
            "Cannot capture the WebView2 browser process tree"
        );
        match parents.get(&pid) {
            Some(&parent) if parent != 0 => pid = parent,
            _ => return Ok(()),
        }
    }
    anyhow::bail!("Cannot determine process ancestry")
}
#[test]
fn rejects_host_browser_descendants_and_missing_window() {
    let parents = [(42, 1), (51, 1), (52, 51), (53, 52), (61, 1)].into();
    for pid in [42, 51, 52, 53, 0, 62] {
        assert!(check_pid(pid, 42, 51, &parents).is_err(), "PID {pid}");
    }
    assert!(check_pid(61, 42, 51, &parents).is_ok());
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Completion(mpsc::Sender<()>);
impl IActivateAudioInterfaceCompletionHandler_Impl for Completion_Impl {
    fn ActivateCompleted(
        &self,
        _: Ref<IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

// Process-loopback activation and shared-mode float format from the Electron helper.
// All COM interfaces and the sample event live on the capture worker.
pub fn run(pid: u32, window: Option<usize>, sink: &mut Sink) -> Result<()> {
    unsafe {
        let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId: pid,
                    ProcessLoopbackMode: if window.is_some() {
                        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
                    } else {
                        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
                    },
                },
            },
        };
        // VT_BLOB borrows the activation parameters on this stack. PropVariantClear
        // would try to CoTaskMemFree them if this borrowed variant were dropped.
        let prop = ManuallyDrop::new(PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_BLOB,
                    Anonymous: PROPVARIANT_0_0_0 {
                        blob: BLOB {
                            cbSize: size_of_val(&params) as u32,
                            pBlobData: (&raw mut params).cast(),
                        },
                    },
                    ..Default::default()
                }),
            },
        });
        let (tx, rx) = mpsc::channel();
        let handler: IActivateAudioInterfaceCompletionHandler = Completion(tx).into();
        let op = ActivateAudioInterfaceAsync(
            w!("VAD\\Process_Loopback"),
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )?;
        let start = Instant::now();
        while rx.recv_timeout(Duration::from_millis(40)).is_err() {
            if sink.stopped() {
                return Ok(());
            }
            ensure!(
                start.elapsed() < Duration::from_secs(5),
                "WASAPI activation timed out"
            );
        }
        let mut hr = windows::core::HRESULT::default();
        let mut unknown = None;
        op.GetActivateResult(&mut hr, &mut unknown)?;
        hr.ok()?;
        let client: IAudioClient = unknown.context("Missing process loopback client")?.cast()?;
        let format = WAVEFORMATEX {
            wFormatTag: 3,
            nChannels: 2,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 384000,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let event = Owned::new(CreateEventW(None, false, false, None)?);
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200000, 0, &format, None)?;
        client.SetEventHandle(*event)?;
        let capture: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        sink.ready();
        let mut carry = [0u8; CHUNK];
        let mut used = 0;
        while !sink.stopped() {
            if let Some(handle) = window
                && window_pid(handle) != pid
            {
                break;
            }
            WaitForSingleObject(*event, 40);
            while !sink.stopped() && capture.GetNextPacketSize()? > 0 {
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let length = frames as usize * 8;
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null();
                let mut pos = 0;
                while pos < length {
                    let n = (CHUNK - used).min(length - pos);
                    let dst = &mut carry[used..used + n];
                    if silent {
                        dst.fill(0)
                    } else {
                        std::ptr::copy_nonoverlapping(data.add(pos), dst.as_mut_ptr(), n);
                    }
                    pos += n;
                    used += n;
                    if used == CHUNK {
                        sink.audio(&carry);
                        used = 0;
                    }
                }
                capture.ReleaseBuffer(frames)?;
            }
        }
        client.Stop()?;
        Ok(())
    }
}
