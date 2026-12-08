// SyncStage 3D - Windows 10 (20348+) / Windows 11 WASAPI Process Loopback Audio Capture Helper
// Zero-dependency standalone helper:
//   wasapi-capture.exe --mode include --hwnd <decimal_hwnd>
//   wasapi-capture.exe --mode include --pid <pid>
//   wasapi-capture.exe --mode exclude --pid <pid>
// Outputs raw 48000Hz, 2-channel stereo IEEE 32-bit float PCM to stdout.
// Exits cleanly when stdin closes (parent Electron process stops capture or exits).

#![allow(non_snake_case, non_camel_case_types, dead_code)]

use std::env;
use std::ffi::c_void;
use std::io::{self, Read, Write};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::thread;

type HRESULT = i32;
type HANDLE = *mut c_void;
type HWND = isize;

const S_OK: HRESULT = 0;
const E_NOINTERFACE: HRESULT = -2147467262i32; // 0x80004002
const COINIT_MULTITHREADED: u32 = 0x0;
const INFINITE: u32 = 0xFFFFFFFF;

const AUDCLNT_SHAREMODE_SHARED: u32 = 0;
const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x00020000;
const AUDCLNT_STREAMFLAGS_EVENTCALLBACK: u32 = 0x00040000;
const AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: u32 = 0x80000000;
const AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: u32 = 0x08000000;
const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;

const AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK: u32 = 1;
const PROCESS_LOOPBACK_MODE_INCLUDE_PROCESS_TREE: u32 = 0;
const PROCESS_LOOPBACK_MODE_EXCLUDE_PROCESS_TREE: u32 = 1;
const VT_BLOB: u16 = 65;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq)]
struct GUID {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const IID_IUNKNOWN: GUID = GUID {
    data1: 0x00000000,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};

const IID_IAGILEOBJECT: GUID = GUID {
    data1: 0x94ea2b94,
    data2: 0xe9cc,
    data3: 0x49e0,
    data4: [0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90],
};

const IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER: GUID = GUID {
    data1: 0x41d949ab,
    data2: 0x9862,
    data3: 0x444a,
    data4: [0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb],
};

const IID_IAUDIO_CLIENT: GUID = GUID {
    data1: 0x1cb9ad4c,
    data2: 0xdbfa,
    data3: 0x4c32,
    data4: [0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2],
};

const IID_IAUDIO_CAPTURE_CLIENT: GUID = GUID {
    data1: 0xc8adbd64,
    data2: 0xe71e,
    data3: 0x48a0,
    data4: [0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17],
};

#[repr(C)]
struct AUDIOCLIENT_ACTIVATION_PARAMS {
    activation_type: u32,
    target_process_id: u32,
    process_loopback_mode: u32,
}

#[repr(C)]
struct PROPVARIANT_BLOB {
    vt: u16,
    wReserved1: u16,
    wReserved2: u16,
    wReserved3: u16,
    cbSize: u32,
    _pad: u32,
    pBlobData: *mut u8,
}

#[repr(C, packed(1))]
struct WAVEFORMATEX {
    wFormatTag: u16,
    nChannels: u16,
    nSamplesPerSec: u32,
    nAvgBytesPerSec: u32,
    nBlockAlign: u16,
    wBitsPerSample: u16,
    cbSize: u16,
}

#[repr(C)]
struct IUnknownVtbl {
    QueryInterface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    AddRef: unsafe extern "system" fn(*mut c_void) -> u32,
    Release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
struct IActivateAudioInterfaceAsyncOperationVtbl {
    base: IUnknownVtbl,
    GetActivateResult: unsafe extern "system" fn(*mut c_void, *mut HRESULT, *mut *mut c_void) -> HRESULT,
}

#[repr(C)]
struct IActivateAudioInterfaceCompletionHandlerVtbl {
    QueryInterface: unsafe extern "system" fn(*mut CompletionHandler, *const GUID, *mut *mut c_void) -> HRESULT,
    AddRef: unsafe extern "system" fn(*mut CompletionHandler) -> u32,
    Release: unsafe extern "system" fn(*mut CompletionHandler) -> u32,
    ActivateCompleted: unsafe extern "system" fn(*mut CompletionHandler, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct IAudioClientVtbl {
    base: IUnknownVtbl,
    Initialize: unsafe extern "system" fn(
        *mut c_void,
        u32,
        u32,
        i64,
        i64,
        *const WAVEFORMATEX,
        *const GUID,
    ) -> HRESULT,
    GetBufferSize: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
    GetStreamLatency: unsafe extern "system" fn(*mut c_void, *mut i64) -> HRESULT,
    GetCurrentPadding: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
    IsFormatSupported: unsafe extern "system" fn(*mut c_void, u32, *const WAVEFORMATEX, *mut *mut WAVEFORMATEX) -> HRESULT,
    GetMixFormat: unsafe extern "system" fn(*mut c_void, *mut *mut WAVEFORMATEX) -> HRESULT,
    GetDevicePeriod: unsafe extern "system" fn(*mut c_void, *mut i64, *mut i64) -> HRESULT,
    Start: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    Stop: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    Reset: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    SetEventHandle: unsafe extern "system" fn(*mut c_void, HANDLE) -> HRESULT,
    GetService: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
}

#[repr(C)]
struct IAudioCaptureClientVtbl {
    base: IUnknownVtbl,
    GetBuffer: unsafe extern "system" fn(
        *mut c_void,
        *mut *mut u8,
        *mut u32,
        *mut u32,
        *mut u64,
        *mut u64,
    ) -> HRESULT,
    ReleaseBuffer: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
    GetNextPacketSize: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
}

#[repr(C)]
struct CompletionHandler {
    vtbl: *const IActivateAudioInterfaceCompletionHandlerVtbl,
    ref_count: AtomicU32,
    event_handle: HANDLE,
    activate_hr: HRESULT,
    audio_client: *mut c_void,
}

static COMPLETION_VTBL: IActivateAudioInterfaceCompletionHandlerVtbl =
    IActivateAudioInterfaceCompletionHandlerVtbl {
        QueryInterface: ch_query_interface,
        AddRef: ch_add_ref,
        Release: ch_release,
        ActivateCompleted: ch_activate_completed,
    };

unsafe extern "system" fn ch_query_interface(
    this: *mut CompletionHandler,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if ppv.is_null() {
        return -2147467261i32; // E_POINTER
    }
    let id = *riid;
    if id == IID_IUNKNOWN
        || id == IID_IAGILEOBJECT
        || id == IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER
    {
        ch_add_ref(this);
        *ppv = this as *mut c_void;
        return S_OK;
    }
    *ppv = ptr::null_mut();
    E_NOINTERFACE
}

unsafe extern "system" fn ch_add_ref(this: *mut CompletionHandler) -> u32 {
    (*this).ref_count.fetch_add(1, Ordering::SeqCst) + 1
}

unsafe extern "system" fn ch_release(this: *mut CompletionHandler) -> u32 {
    let prev = (*this).ref_count.fetch_sub(1, Ordering::SeqCst);
    if prev == 1 {
        let _ = Box::from_raw(this);
        0
    } else {
        prev - 1
    }
}

unsafe extern "system" fn ch_activate_completed(
    this: *mut CompletionHandler,
    operation: *mut c_void,
) -> HRESULT {
    if !operation.is_null() {
        let vtbl = *(operation as *const *const IActivateAudioInterfaceAsyncOperationVtbl);
        let mut hr_act: HRESULT = -1;
        let mut punk: *mut c_void = ptr::null_mut();
        let hr = ((*vtbl).GetActivateResult)(operation, &mut hr_act, &mut punk);
        if hr >= 0 && hr_act >= 0 && !punk.is_null() {
            let unk_vtbl = *(punk as *const *const IUnknownVtbl);
            let mut client: *mut c_void = ptr::null_mut();
            let qhr = ((*unk_vtbl).QueryInterface)(punk, &IID_IAUDIO_CLIENT, &mut client);
            ((*unk_vtbl).Release)(punk);
            (*this).activate_hr = qhr;
            (*this).audio_client = client;
        } else {
            (*this).activate_hr = if hr < 0 { hr } else { hr_act };
        }
    }
    SetEvent((*this).event_handle);
    S_OK
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pvReserved: *mut c_void, dwCoInit: u32) -> HRESULT;
    fn CoUninitialize();
}

#[link(name = "mmdevapi")]
extern "system" {
    fn ActivateAudioInterfaceAsync(
        deviceInterfacePath: *const u16,
        riid: *const GUID,
        activationParams: *const PROPVARIANT_BLOB,
        completionHandler: *mut CompletionHandler,
        activationOperation: *mut *mut c_void,
    ) -> HRESULT;
}

#[link(name = "user32")]
extern "system" {
    fn GetWindowThreadProcessId(hWnd: HWND, lpdwProcessId: *mut u32) -> u32;
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateEventW(
        lpEventAttributes: *mut c_void,
        bManualReset: i32,
        bInitialState: i32,
        lpName: *const u16,
    ) -> HANDLE;
    fn SetEvent(hEvent: HANDLE) -> i32;
    fn WaitForSingleObject(hHandle: HANDLE, dwMilliseconds: u32) -> u32;
    fn CloseHandle(hObject: HANDLE) -> i32;
}

static STOP_FLAG: AtomicBool = AtomicBool::new(false);

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut mode = String::from("exclude");
    let mut pid: u32 = 0;
    let mut hwnd: isize = 0;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" if i + 1 < args.len() => {
                mode = args[i + 1].clone();
                i += 2;
            }
            "--pid" if i + 1 < args.len() => {
                pid = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            "--hwnd" if i + 1 < args.len() => {
                hwnd = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            _ => i += 1,
        }
    }

    if pid == 0 && hwnd != 0 {
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
    }

    if pid == 0 {
        eprintln!("ERR_INVALID_TARGET_PID");
        std::process::exit(2);
    }

    let loopback_mode = if mode == "include" {
        PROCESS_LOOPBACK_MODE_INCLUDE_PROCESS_TREE
    } else {
        PROCESS_LOOPBACK_MODE_EXCLUDE_PROCESS_TREE
    };

    // Exit automatically when parent closes stdin pipe
    thread::spawn(|| {
        let mut stdin = io::stdin();
        let mut buf = [0u8; 16];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => {
                    STOP_FLAG.store(true, Ordering::SeqCst);
                    break;
                }
                Ok(_) => {}
            }
        }
    });

    unsafe {
        let hr_com = CoInitializeEx(ptr::null_mut(), COINIT_MULTITHREADED);
        if hr_com < 0 {
            eprintln!("ERR_COM_INIT:0x{:08x}", hr_com as u32);
            std::process::exit(3);
        }

        let activate_event = CreateEventW(ptr::null_mut(), 1, 0, ptr::null());
        let sample_event = CreateEventW(ptr::null_mut(), 0, 0, ptr::null());
        if activate_event.is_null() || sample_event.is_null() {
            eprintln!("ERR_CREATE_EVENT");
            std::process::exit(4);
        }

        let handler = Box::into_raw(Box::new(CompletionHandler {
            vtbl: &COMPLETION_VTBL,
            ref_count: AtomicU32::new(1),
            event_handle: activate_event,
            activate_hr: -1,
            audio_client: ptr::null_mut(),
        }));

        let mut act_params = AUDIOCLIENT_ACTIVATION_PARAMS {
            activation_type: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            target_process_id: pid,
            process_loopback_mode: loopback_mode,
        };

        let prop = PROPVARIANT_BLOB {
            vt: VT_BLOB,
            wReserved1: 0,
            wReserved2: 0,
            wReserved3: 0,
            cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
            _pad: 0,
            pBlobData: &mut act_params as *mut _ as *mut u8,
        };

        let dev_id: Vec<u16> = "VAD\\Process_Loopback\0".encode_utf16().collect();
        let mut async_op: *mut c_void = ptr::null_mut();

        let hr_call = ActivateAudioInterfaceAsync(
            dev_id.as_ptr(),
            &IID_IAUDIO_CLIENT,
            &prop,
            handler,
            &mut async_op,
        );
        if hr_call < 0 {
            eprintln!("ERR_ACTIVATE_CALL:0x{:08x}", hr_call as u32);
            ch_release(handler);
            CloseHandle(activate_event);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(5);
        }

        WaitForSingleObject(activate_event, 5000);
        if !async_op.is_null() {
            let op_vtbl = *(async_op as *const *const IUnknownVtbl);
            ((*op_vtbl).Release)(async_op);
        }

        let act_hr = (*handler).activate_hr;
        let audio_client = (*handler).audio_client;
        ch_release(handler);
        CloseHandle(activate_event);

        if act_hr < 0 || audio_client.is_null() {
            eprintln!("ERR_ACTIVATE_RESULT:0x{:08x}", act_hr as u32);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(6);
        }

        let client_vtbl = *(audio_client as *const *const IAudioClientVtbl);
        let wfx = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
            nChannels: 2,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 48000 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };

        let stream_flags = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

        let hr_init = ((*client_vtbl).Initialize)(
            audio_client,
            AUDCLNT_SHAREMODE_SHARED,
            stream_flags,
            200_000, // 20ms buffer (100ns units)
            0,
            &wfx,
            ptr::null(),
        );
        if hr_init < 0 {
            eprintln!("ERR_CLIENT_INIT:0x{:08x}", hr_init as u32);
            ((*client_vtbl).base.Release)(audio_client);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(7);
        }

        let hr_ev = ((*client_vtbl).SetEventHandle)(audio_client, sample_event);
        if hr_ev < 0 {
            eprintln!("ERR_SET_EVENT:0x{:08x}", hr_ev as u32);
            ((*client_vtbl).base.Release)(audio_client);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(8);
        }

        let mut cap_client: *mut c_void = ptr::null_mut();
        let hr_svc = ((*client_vtbl).GetService)(
            audio_client,
            &IID_IAUDIO_CAPTURE_CLIENT,
            &mut cap_client,
        );
        if hr_svc < 0 || cap_client.is_null() {
            eprintln!("ERR_GET_SERVICE:0x{:08x}", hr_svc as u32);
            ((*client_vtbl).base.Release)(audio_client);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(9);
        }

        let hr_start = ((*client_vtbl).Start)(audio_client);
        if hr_start < 0 {
            eprintln!("ERR_START:0x{:08x}", hr_start as u32);
            let cap_vtbl = *(cap_client as *const *const IAudioCaptureClientVtbl);
            ((*cap_vtbl).base.Release)(cap_client);
            ((*client_vtbl).base.Release)(audio_client);
            CloseHandle(sample_event);
            CoUninitialize();
            std::process::exit(10);
        }

        eprintln!("READY:pid={}:mode={}", pid, mode);

        let cap_vtbl = *(cap_client as *const *const IAudioCaptureClientVtbl);
        let stdout = io::stdout();
        let mut out = stdout.lock();
        let mut silence_buf: Vec<u8> = Vec::with_capacity(4800 * 8);

        while !STOP_FLAG.load(Ordering::Relaxed) {
            WaitForSingleObject(sample_event, 40);
            if STOP_FLAG.load(Ordering::Relaxed) {
                break;
            }
            loop {
                let mut packet_len: u32 = 0;
                let hr_next = ((*cap_vtbl).GetNextPacketSize)(cap_client, &mut packet_len);
                if hr_next < 0 || packet_len == 0 {
                    break;
                }
                let mut data_ptr: *mut u8 = ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;
                let hr_get = ((*cap_vtbl).GetBuffer)(
                    cap_client,
                    &mut data_ptr,
                    &mut num_frames,
                    &mut flags,
                    ptr::null_mut(),
                    ptr::null_mut(),
                );
                if hr_get < 0 {
                    break;
                }
                let byte_len = (num_frames as usize) * 8;
                if byte_len > 0 {
                    let write_res = if (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data_ptr.is_null() {
                        if silence_buf.len() < byte_len {
                            silence_buf.resize(byte_len, 0u8);
                        }
                        out.write_all(&silence_buf[..byte_len])
                    } else {
                        let slice = std::slice::from_raw_parts(data_ptr, byte_len);
                        out.write_all(slice)
                    };
                    if write_res.is_err() {
                        STOP_FLAG.store(true, Ordering::SeqCst);
                        ((*cap_vtbl).ReleaseBuffer)(cap_client, num_frames);
                        break;
                    }
                }
                ((*cap_vtbl).ReleaseBuffer)(cap_client, num_frames);
            }
            let _ = out.flush();
        }

        ((*client_vtbl).Stop)(audio_client);
        ((*cap_vtbl).base.Release)(cap_client);
        ((*client_vtbl).base.Release)(audio_client);
        CloseHandle(sample_event);
        CoUninitialize();
    }
}
