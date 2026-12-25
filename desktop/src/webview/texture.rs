//! WebView2 1.0.4392 prerelease, WebView2Experimental.idl. Query the exact IIDs,
//! never pass JS-provided OS handles. COM objects stay on the WebView STA.
use anyhow::{Context, Result, ensure};
use std::{
    cell::RefCell,
    ffi::c_void,
    rc::{Rc, Weak},
    sync::mpsc,
};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::Win32::{
    Foundation::*,
    Graphics::{Direct3D::*, Direct3D11::*, Dxgi::*},
    System::Threading::GetCurrentProcess,
};
use windows_core::{
    HRESULT, HSTRING, IUnknown, IUnknown_Vtbl, Interface, PCWSTR, implement, interface,
};

type Ptr = *mut c_void;
#[interface("96c27a45-f142-4873-80ad-9d0cd899b2b9")]
unsafe trait Environment: IUnknown {
    fn create(&self, name: PCWSTR, device: Ptr, out: *mut Ptr) -> HRESULT;
    fn luid(&self, out: *mut u64) -> HRESULT;
}
#[interface("afca8431-633f-4528-abfe-7fc3bedd8962")]
unsafe trait Stream: IUnknown {
    fn id(&self, out: *mut Ptr) -> HRESULT;
    fn allow(&self, origin: PCWSTR, web: i32) -> HRESULT;
    fn disallow(&self, origin: PCWSTR) -> HRESULT;
    fn start(&self, handler: Ptr, token: *mut i64) -> HRESULT;
    fn remove_start(&self, token: i64) -> HRESULT;
    fn stopped(&self, handler: Ptr, token: *mut i64) -> HRESULT;
    fn remove_stopped(&self, token: i64) -> HRESULT;
    fn create(&self, w: u32, h: u32, out: *mut Ptr) -> HRESULT;
    fn available(&self, out: *mut Ptr) -> HRESULT;
    fn close(&self, t: Ptr) -> HRESULT;
    fn present(&self, t: Ptr) -> HRESULT;
    fn stop(&self) -> HRESULT;
    fn error(&self, handler: Ptr, token: *mut i64) -> HRESULT;
    fn remove_error(&self, token: i64) -> HRESULT;
    fn device(&self, d: Ptr) -> HRESULT;
    fn received(&self, handler: Ptr, token: *mut i64) -> HRESULT;
}
#[interface("0836f09c-34bd-47bf-914a-99fb56ae2d07")]
unsafe trait Output: IUnknown {
    fn handle(&self, out: *mut HANDLE) -> HRESULT;
    fn resource(&self, out: *mut Ptr) -> HRESULT;
    fn timestamp(&self, out: *mut u64) -> HRESULT;
    fn set_time(&self, t: u64) -> HRESULT;
}
#[interface("b94265ae-4c1e-11ed-bdc3-0242ac120002")]
unsafe trait Input: IUnknown {
    fn handle(&self, out: *mut HANDLE) -> HRESULT;
    fn resource(&self, out: *mut Ptr) -> HRESULT;
    fn timestamp(&self, out: *mut u64) -> HRESULT;
}
#[interface("a4c2fa3a-295a-11ed-a261-0242ac120002")]
unsafe trait ReceivedArgs: IUnknown {
    fn texture(&self, out: *mut Ptr) -> HRESULT;
}
#[interface("9ea4228c-295a-11ed-a261-0242ac120002")]
unsafe trait Received: IUnknown {
    fn invoke(&self, sender: Ptr, args: Ptr) -> HRESULT;
}
#[interface("62d09330-00a9-41bf-a9ae-55aaef8b3c44")]
unsafe trait Started: IUnknown {
    fn invoke(&self, sender: Ptr, args: Ptr) -> HRESULT;
}
#[implement(Received, Started)]
struct Callbacks(Weak<RefCell<State>>);
impl Received_Impl for Callbacks_Impl {
    unsafe fn invoke(&self, _sender: Ptr, args: Ptr) -> HRESULT {
        if let Some(state) = self.0.upgrade()
            && let Ok(mut state) = state.try_borrow_mut()
            && let Some(args) = unsafe { ReceivedArgs::from_raw_borrowed(&args) }
        {
            if let Err(e) = state.receive(args) {
                eprintln!("Web texture input: {e:#}");
                state.signal_failure();
            }
        }
        S_OK
    }
}
impl Started_Impl for Callbacks_Impl {
    unsafe fn invoke(&self, _sender: Ptr, _args: Ptr) -> HRESULT {
        if let Some(state) = self.0.upgrade()
            && let Ok(mut state) = state.try_borrow_mut()
        {
            state.started = true;
            if let Err(e) = state.submit() {
                eprintln!("Web texture start: {e:#}");
                state.signal_failure();
            }
        }
        S_OK
    }
}
fn object<T: Interface>(create: impl FnOnce(*mut Ptr) -> HRESULT) -> Result<T> {
    let mut raw = std::ptr::null_mut();
    create(&mut raw).ok()?;
    ensure!(!raw.is_null(), "Missing COM resource");
    Ok(unsafe { T::from_raw(raw) })
}
fn close_remote_handle(process: HANDLE, remote: HANDLE) {
    if !remote.is_invalid() && !remote.0.is_null() {
        unsafe {
            let _ = DuplicateHandle(
                process,
                remote,
                HANDLE::default(),
                std::ptr::null_mut(),
                0,
                false,
                DUPLICATE_CLOSE_SOURCE,
            );
        }
    }
}

struct State {
    queue: super::bridge::Queue,
    key: String,
    stream: Stream,
    started: bool,
    process: HANDLE,
    size: [u32; 4],
    allocated: u8,
    tx: mpsc::SyncSender<super::vsr::Job>,
    level: u8,
    input: Option<Input>,
    output: Option<Output>,
    epoch: std::time::Instant,
}
impl State {
    fn signal_failure(&self) {
        self.queue.send(super::bridge::Event::Reply(serde_json::json!({
            "kind":"vsrError", "key":self.key
        })));
    }
    fn receive(&mut self, args: &ReceivedArgs) -> Result<()> {
        ensure!(self.input.is_none(), "only one GPU frame in flight");
        self.input = Some(object(|out| unsafe { args.texture(out) })?);
        self.submit()
    }
    fn submit(&mut self) -> Result<()> {
        let Some(input) = self.input.as_ref() else {
            return Ok(());
        };
        if !self.started || self.output.is_some() {
            return Ok(());
        }
        let [_, _, x, y] = self.size;
        let result: Result<()> = (|| unsafe {
            let out: Output = match object(|p| self.stream.available(p)) {
                Ok(t) => t,
                Err(_) => {
                    ensure!(self.allocated < 5, "no free GPU textures");
                    let created = object(|p| self.stream.create(x, y, p))?;
                    self.allocated += 1;
                    created
                }
            };
            let mut src = HANDLE::default();
            let mut dst = HANDLE::default();
            input.handle(&mut src).ok()?;
            out.handle(&mut dst).ok()?;
            let transfer = |h: HANDLE| -> Result<HANDLE> {
                ensure!(!h.is_invalid(), "invalid shared handle");
                let mut remote = HANDLE::default();
                DuplicateHandle(
                    GetCurrentProcess(),
                    h,
                    self.process,
                    &mut remote,
                    0,
                    false,
                    DUPLICATE_SAME_ACCESS,
                )?;
                Ok(remote)
            };
            out.set_time(self.epoch.elapsed().as_micros() as u64).ok()?;
            let remote_src = transfer(src)?;
            let remote_dst = match transfer(dst) {
                Ok(h) => h,
                Err(e) => {
                    close_remote_handle(self.process, remote_src);
                    return Err(e);
                }
            };
            if self
                .tx
                .try_send(super::vsr::Job::Gpu(
                    self.level,
                    [remote_src.0 as u64, remote_dst.0 as u64],
                ))
                .is_err()
            {
                close_remote_handle(self.process, remote_src);
                close_remote_handle(self.process, remote_dst);
                anyhow::bail!("GPU worker busy");
            }
            self.output = Some(out);
            Ok(())
        })();
        if result.is_err() {
            self.input = None;
        }
        result
    }
}
fn renderer(env: &Environment) -> Result<IDXGIAdapter> {
    unsafe {
        let mut luid = 0;
        env.luid(&mut luid).ok()?;
        let factory: IDXGIFactory4 = CreateDXGIFactory1()?;
        let adapter: IDXGIAdapter = factory.EnumAdapterByLuid(LUID {
            LowPart: luid as u32,
            HighPart: (luid >> 32) as i32,
        })?;
        Ok(adapter)
    }
}

// Match the NVIDIA adapter selected by the worker, not an idle discrete GPU
// on a laptop where the WebView is running on integrated graphics.
pub(super) fn rtx_adapter(view: &ICoreWebView2) -> Result<bool> {
    unsafe {
        let active = (|| -> Result<_> {
            let env = view
                .cast::<ICoreWebView2_2>()?
                .Environment()?
                .cast::<Environment>()?;
            Ok(renderer(&env)?.GetDesc()?.AdapterLuid)
        })()
        .ok();
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        let mut hardware = 0;
        let mut rtx_adapters = Vec::new();
        for n in 0..32 {
            let Ok(adapter) = factory.EnumAdapters1(n) else {
                break;
            };
            let a = adapter.GetDesc1()?;
            if a.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 | DXGI_ADAPTER_FLAG_REMOTE.0 as u32)
                != 0
            {
                continue;
            }
            hardware += 1;
            if a.VendorId == 0x10de {
                let name = String::from_utf16_lossy(&a.Description).to_ascii_uppercase();
                if name.split_whitespace().any(|s| s == "RTX") {
                    rtx_adapters.push(a.AdapterLuid);
                }
            }
        }
        if rtx_adapters.is_empty() {
            return Ok(false);
        }
        // Some WebView versions don't expose the experimental LUID.
        // Only infer the GPU in that case if there is no ambiguity.
        if let Some(id) = active {
            return Ok(rtx_adapters
                .iter()
                .any(|luid| id.LowPart == luid.LowPart && id.HighPart == luid.HighPart));
        }
        anyhow::ensure!(hardware == 1, "ambiguous renderer");
        Ok(true)
    }
}

pub(super) struct Bridge(Rc<RefCell<State>>);
impl Bridge {
    pub(super) fn open(
        view: &ICoreWebView2,
        origin: &str,
        key: &str,
        process: HANDLE,
        size: [u32; 4],
        tx: mpsc::SyncSender<super::vsr::Job>,
        queue: super::bridge::Queue,
    ) -> Result<Self> {
        unsafe {
            let env = view
                .cast::<ICoreWebView2_2>()?
                .Environment()?
                .cast::<Environment>()?;
            let adapter = renderer(&env)?;
            let mut device = None;
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )?;
            let device = device.context("WebView GPU")?;
            let stream: Stream =
                object(|p| env.create(PCWSTR(HSTRING::from(key).as_ptr()), device.as_raw(), p))?;
            stream
                .allow(PCWSTR(HSTRING::from(origin).as_ptr()), 1)
                .ok()?;
            let state = Rc::new(RefCell::new(State {
                queue,
                key: key.to_owned(),
                stream: stream.clone(),
                started: false,
                process,
                size,
                allocated: 0,
                tx,
                level: 3,
                input: None,
                output: None,
                epoch: std::time::Instant::now(),
            }));
            let handler: Received = Callbacks(Rc::downgrade(&state)).into();
            let start = handler.cast::<Started>()?;
            let mut token = 0;
            stream.start(start.as_raw(), &mut token).ok()?;
            stream.received(handler.as_raw(), &mut token).ok()?;
            Ok(Self(state))
        }
    }
    // Output-only stream. Unlike SR, compressed input arrives via the
    // shared mailbox. Never wait for a free texture on the WebView STA.
    pub(super) fn decoder_target(&self) -> Result<u64> {
        let mut s = self.0.try_borrow_mut()?;
        ensure!(s.started, "stream not started");
        unsafe {
            if s.output.is_none() {
                let [_, _, w, h] = s.size;
                s.output = Some(match object(|p| s.stream.available(p)) {
                    Ok(t) => t,
                    Err(_) => {
                        ensure!(s.allocated < 5, "no free textures");
                        let out = object(|p| s.stream.create(w, h, p))?;
                        s.allocated += 1;
                        out
                    }
                });
            }
            let out = s.output.as_ref().context("output")?;
            let mut handle = HANDLE::default();
            out.handle(&mut handle).ok()?;
            ensure!(!handle.is_invalid(), "missing texture handle");
            out.set_time(s.epoch.elapsed().as_micros() as u64).ok()?;
            let mut remote = HANDLE::default();
            DuplicateHandle(
                GetCurrentProcess(),
                handle,
                s.process,
                &mut remote,
                0,
                false,
                DUPLICATE_SAME_ACCESS,
            )?;
            Ok(remote.0 as u64)
        }
    }
    pub(super) fn close_remote(&self, handle: u64) {
        let process = self.0.borrow().process;
        close_remote_handle(process, HANDLE(handle as _));
    }
    pub(super) fn level(&self, level: u8) {
        self.0.borrow_mut().level = level
    }
    pub(super) fn present(&self) -> Result<()> {
        let mut state = self.0.try_borrow_mut()?;
        let output = state.output.take().context("missing output")?;
        state.input = None;
        if let Err(err) = unsafe { state.stream.present(output.as_raw()).ok() } {
            state.signal_failure();
            return Err(err.into());
        }
        Ok(())
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.borrow().stream.stop();
        }
    }
}
