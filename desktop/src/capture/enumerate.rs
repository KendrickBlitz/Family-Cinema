use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use jpeg_encoder::{ColorType, Encoder};
use serde_json::{Value, json};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{Dwm::*, Gdi::*},
        Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow},
        UI::WindowsAndMessaging::*,
    },
    core::BOOL,
};

use std::{
    collections::BTreeMap,
    sync::{Arc, LazyLock},
    time::Duration,
};
use windows::{
    Win32::System::Threading::*,
    core::{Owned, PWSTR},
};

#[derive(Default)]
struct Catalog {
    items: Vec<Source>,
    skipped: BTreeMap<&'static str, usize>,
}
struct Source {
    handle: usize,
    screen: bool,
    name: String,
    rect: RECT,
    process: String,
    pid: u32,
    extra: bool,
    class: String,
}
impl Source {
    fn id(&self) -> String {
        if self.screen {
            format!("screen:{}:0", self.handle)
        } else {
            format!("window:{}:p{}", self.handle, self.pid)
        }
    }
    fn metadata(&self) -> Value {
        json!({"id":self.id(),"kind":if self.screen{"screen"}else{"window"},
            "name":self.name,"process":self.process,"extra":self.extra,"className":self.class,
            "displayId":if self.screen{self.handle.to_string()}else{String::new()},
            "thumbnailDataUrl":"","appIconDataUrl":""})
    }
}

unsafe extern "system" fn monitor(h: HMONITOR, _: HDC, rect: *mut RECT, data: LPARAM) -> BOOL {
    unsafe {
        let list = &mut (*(data.0 as *mut Catalog)).items;
        list.push(Source {
            handle: h.0 as usize,
            screen: true,
            name: format!("显示器 {}", list.len() + 1),
            rect: *rect,
            pid: 0,
            process: String::new(),
            class: String::new(),
            extra: false,
        });
    }
    true.into()
}
fn class(h: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(h, &mut buf) }.max(0) as usize;
    String::from_utf16_lossy(&buf[..n])
}
fn pid(h: HWND) -> u32 {
    let mut value = 0;
    unsafe {
        GetWindowThreadProcessId(h, Some(&mut value));
    }
    value
}
fn process_name(id: u32) -> Option<String> {
    unsafe {
        let handle = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?);
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        QueryFullProcessImageNameW(
            *handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        Some(path.rsplit('\\').next()?.to_owned())
    }
}
// Capture the top level frame, but identify a hosted CoreWindow for search and audio.
unsafe extern "system" fn child(h: HWND, data: LPARAM) -> BOOL {
    if class(h) == "Windows.UI.Core.CoreWindow" && unsafe { IsWindowVisible(h).as_bool() } {
        unsafe { *(data.0 as *mut usize) = h.0 as usize };
        return false.into();
    }
    true.into()
}
pub(super) fn audio_handle(handle: usize) -> usize {
    let h = HWND(handle as _);
    if matches!(
        class(h).as_str(),
        "ApplicationFrameWindow" | "WinUIDesktopWin32WindowClass"
    ) {
        let mut target = handle;
        unsafe {
            let _ = EnumChildWindows(Some(h), Some(child), LPARAM((&raw mut target) as isize));
        }
        target
    } else {
        handle
    }
}
fn eligible(h: HWND) -> std::result::Result<RECT, &'static str> {
    unsafe {
        if !IsWindowVisible(h).as_bool() {
            return Err("隐藏");
        }
        if IsIconic(h).as_bool() {
            return Err("最小化");
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4);
        if cloaked != 0 {
            return Err("其他桌面或系统隐藏");
        }
        if h == GetShellWindow()
            || GetWindowLongW(h, GWL_STYLE) as u32 & WS_CHILD.0 != 0
            || matches!(
                class(h).as_str(),
                "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "Progman"
                    | "WorkerW"
                    | "#32768"
                    | "tooltips_class32"
                    | "SysShadow"
                    | "IME"
                    | "MSCTFIME UI"
            )
        {
            return Err("系统界面");
        }
        let mut affinity = 0;
        if GetWindowDisplayAffinity(h, &mut affinity).is_ok() && affinity != 0 {
            return Err("禁止捕获");
        }
        let mut r = RECT::default();
        if GetWindowRect(h, &mut r).is_err() || r.right <= r.left || r.bottom <= r.top {
            return Err("暂无有效尺寸");
        }
        Ok(r)
    }
}
pub(super) fn validate(handle: usize, expected: u32) -> Result<()> {
    let h = HWND(handle as _);
    anyhow::ensure!(
        expected != 0 && pid(h) == expected,
        "窗口已关闭或已重建，请重新选择"
    );
    eligible(h).map_err(|why| anyhow::anyhow!("窗口无法采集（{why}），请恢复窗口或重新选择"))?;
    Ok(())
}
unsafe extern "system" fn window(h: HWND, data: LPARAM) -> BOOL {
    let list = unsafe { &mut *(data.0 as *mut Catalog) };
    let rect = match eligible(h) {
        Ok(r) => r,
        Err(why) => {
            *list.skipped.entry(why).or_default() += 1;
            return true.into();
        }
    };
    let handle = h.0 as usize;
    let owner = pid(h);
    if owner == 0 || owner == std::process::id() {
        return true.into();
    }
    let class = class(h);
    let process = process_name(pid(HWND(audio_handle(handle) as _))).unwrap_or_default();
    let mut title = [0u16; 2048];
    let len = unsafe { GetWindowTextW(h, &mut title) }.max(0) as usize;
    let title = String::from_utf16_lossy(&title[..len]);
    let style = unsafe { GetWindowLongW(h, GWL_EXSTYLE) } as u32;
    let extra = style & WS_EX_TOOLWINDOW.0 != 0
        || (title.trim().is_empty() && (style & WS_EX_NOACTIVATE.0 != 0 || process.is_empty()));
    let name = if !title.trim().is_empty() {
        title.trim().to_owned()
    } else if !process.is_empty() {
        process.trim_end_matches(".exe").to_owned()
    } else {
        format!("无标题窗口 · {class}")
    };
    list.items.push(Source {
        handle,
        screen: false,
        name,
        rect,
        process,
        pid: owner,
        class,
        extra,
    });
    true.into()
}

// Draw into a top-down DIB. Restore the selected object before releasing GDI handles.
fn image(width: u16, height: u16, draw: impl FnOnce(HDC) -> bool) -> String {
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return String::new();
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width.into(),
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = std::ptr::null_mut();
        let mut encoded = Vec::new();
        if let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut pixels, None, 0)
        {
            let old = SelectObject(dc, bitmap.into());
            if draw(dc) {
                let _ = GdiFlush();
                let bytes = std::slice::from_raw_parts(
                    pixels.cast::<u8>(),
                    usize::from(width) * usize::from(height) * 4,
                );
                let _ =
                    Encoder::new(&mut encoded, 76).encode(bytes, width, height, ColorType::Bgra);
            }
            SelectObject(dc, old);
            let _ = DeleteObject(bitmap.into());
        }
        let _ = DeleteDC(dc);
        if encoded.is_empty() {
            String::new()
        } else {
            format!("data:image/jpeg;base64,{}", STANDARD.encode(encoded))
        }
    }
}

fn fit_rect(src_w: i32, src_h: i32, dst_w: i32, dst_h: i32) -> (i32, i32, i32, i32) {
    if src_w <= 0 || src_h <= 0 {
        return (0, 0, dst_w, dst_h);
    }
    let scale = (dst_w as f64 / src_w as f64).min(dst_h as f64 / src_h as f64);
    let w = ((src_w as f64 * scale).round() as i32).clamp(1, dst_w);
    let h = ((src_h as f64 * scale).round() as i32).clamp(1, dst_h);
    ((dst_w - w) / 2, (dst_h - h) / 2, w, h)
}

fn thumbnail(src: &Source) -> String {
    image(320, 180, |dest| unsafe {
        let r = src.rect;
        let sw = (r.right - r.left).max(1);
        let sh = (r.bottom - r.top).max(1);
        if !src.screen && (sw as i64 * sh as i64 > 16_777_216) {
            return false;
        }
        let (dx, dy, dw, dh) = fit_rect(sw, sh, 320, 180);
        // Fill letterbox background with dark theater color (#09090b)
        let bg = CreateSolidBrush(COLORREF(0x000b0909));
        let full = RECT {
            left: 0,
            top: 0,
            right: 320,
            bottom: 180,
        };
        let _ = FillRect(dest, &full, bg);
        let _ = DeleteObject(bg.into());
        SetStretchBltMode(dest, HALFTONE);
        let _ = SetBrushOrgEx(dest, 0, 0, None);

        if src.screen {
            let dc = GetWindowDC(None);
            if dc.is_invalid() {
                return false;
            }
            let result = StretchBlt(
                dest,
                dx,
                dy,
                dw,
                dh,
                Some(dc),
                r.left,
                r.top,
                sw,
                sh,
                SRCCOPY,
            );
            ReleaseDC(None, dc);
            return result.as_bool();
        }

        // For modern DWM/GPU-accelerated windows, PrintWindow(PW_RENDERFULLCONTENT)
        // avoids the black/corrupted frames returned by GetWindowDC.
        let hwnd = HWND(src.handle as _);
        let screen_dc = GetDC(None);
        let mut captured = false;
        if !screen_dc.is_invalid() {
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if !mem_dc.is_invalid() {
                let bmp = CreateCompatibleBitmap(screen_dc, sw, sh);
                if !bmp.is_invalid() {
                    let old = SelectObject(mem_dc, bmp.into());
                    // PW_RENDERFULLCONTENT = 0x00000002
                    if PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(2)).as_bool() {
                        captured =
                            StretchBlt(dest, dx, dy, dw, dh, Some(mem_dc), 0, 0, sw, sh, SRCCOPY)
                                .as_bool();
                    }
                    SelectObject(mem_dc, old);
                    let _ = DeleteObject(bmp.into());
                }
                let _ = DeleteDC(mem_dc);
            }
            ReleaseDC(None, screen_dc);
        }
        if captured {
            return true;
        }

        let dc = GetWindowDC(Some(hwnd));
        if dc.is_invalid() {
            return false;
        }
        let result = StretchBlt(dest, dx, dy, dw, dh, Some(dc), 0, 0, sw, sh, SRCCOPY);
        ReleaseDC(Some(hwnd), dc);
        result.as_bool()
    })
}

fn icon(hwnd: HWND) -> String {
    unsafe {
        let mut value = 0;
        let _ = SendMessageTimeoutW(
            hwnd,
            WM_GETICON,
            WPARAM(ICON_BIG as usize),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            15,
            Some(&mut value),
        );
        if value == 0 {
            value = GetClassLongPtrW(hwnd, GCLP_HICON);
        }
        if value == 0 {
            value = GetClassLongPtrW(hwnd, GCLP_HICONSM);
        }
        let icon = if value != 0 {
            HICON(value as _)
        } else if let Ok(h) = LoadIconW(None, IDI_APPLICATION) {
            h
        } else {
            return String::new();
        };
        image(32, 32, |dc| {
            DrawIconEx(dc, 0, 0, icon, 32, 32, 0, None, DI_NORMAL).is_ok()
        })
    }
}

fn scan() -> Result<Catalog> {
    let mut catalog = Catalog::default();
    unsafe {
        let data = LPARAM((&raw mut catalog) as isize);
        EnumDisplayMonitors(None, None, Some(monitor), data).ok()?;
        EnumWindows(Some(window), data)?;
    }
    catalog
        .items
        .sort_by_cached_key(|s| (!s.screen, s.extra, s.name.to_lowercase(), s.handle));
    Ok(catalog)
}
pub fn list(diagnostics: bool) -> Result<Value> {
    let c = scan()?;
    let items: Vec<_> = c.items.iter().map(Source::metadata).collect();
    Ok(if diagnostics {
        json!({"items":items,"skipped":c.skipped})
    } else {
        Value::Array(items)
    })
}
// PrintWindow can block inside another application. Keep the permit with the
// actual worker even after our deadline. Never block the catalog or Tokio pool.
static SLOTS: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(4)));
pub async fn preview(id: String) -> Result<Value> {
    let Ok(permit) = SLOTS.clone().try_acquire_owned() else {
        return Ok(Value::Null);
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("source-preview".into())
        .spawn(move || {
            let _permit = permit;
            let Ok(parsed) = super::Source::parse(&id) else {
                return;
            };
            let src = match parsed {
                super::Source::Screen(_) => scan()
                    .ok()
                    .and_then(|c| c.items.into_iter().find(|s| s.screen && s.id() == id)),
                super::Source::Window(handle) => {
                    let h = HWND(handle as _);
                    eligible(h).ok().map(|rect| Source {
                        handle,
                        rect,
                        screen: false,
                        name: String::new(),
                        process: String::new(),
                        class: String::new(),
                        extra: false,
                        pid: pid(h),
                    })
                }
                _ => None,
            };
            if let Some(src) = src
                && src.id() == id
            {
                let image = thumbnail(&src);
                if !src.screen && validate(src.handle, src.pid).is_err() {
                    return;
                }
                let icon = if src.screen {
                    String::new()
                } else {
                    icon(HWND(src.handle as _))
                };
                let _ = tx.send(json!({"thumbnailDataUrl":image,"appIconDataUrl":icon}));
            }
        })?;
    Ok(tokio::time::timeout(Duration::from_millis(650), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(Value::Null))
}

use windows::{
    Graphics::Capture::{GraphicsCaptureItem, GraphicsCapturePicker},
    Win32::UI::Shell::IInitializeWithWindow,
    core::Interface,
};
static PICKED: std::sync::Mutex<Option<(usize, GraphicsCaptureItem)>> = std::sync::Mutex::new(None);
pub(super) fn picked(key: usize) -> Result<GraphicsCaptureItem> {
    PICKED
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(k, _)| *k == key)
        .map(|(_, item)| item.clone())
        .ok_or_else(|| anyhow::anyhow!("系统选择已失效，请重新选择"))
}
pub fn discard(id: &str) {
    let mut guard = PICKED.lock().unwrap();
    if guard
        .as_ref()
        .is_some_and(|(k, _)| format!("picked:{k}:0") == id)
    {
        *guard = None;
    }
}
pub fn pick(owner: HWND, done: impl FnOnce(Result<Value>) + Send + 'static) -> Result<()> {
    let picker = GraphicsCapturePicker::new()?;
    unsafe {
        picker.cast::<IInitializeWithWindow>()?.Initialize(owner)?;
    }
    // Keep the picker and the WinRT operation alive while the shell owns the UI.
    let operation = picker.PickSingleItemAsync()?;
    operation.clone().when(move |result| {
        let _lifetime = (picker, operation);
        done((||{
            let item=match result{
                Ok(item)=>item,
                Err(e) if [0,0x800704c7].contains(&(e.code().0 as u32))=>return Ok(Value::Null),
                Err(e)=>return Err(e.into())
            };
            let name=item.DisplayName()?.to_string();
            let key=(uuid::Uuid::new_v4().as_u128() as usize).max(1);
            *PICKED.lock().unwrap()=Some((key,item));
            Ok(json!({"id":format!("picked:{key}:0"),"kind":"picked","name":name,"displayId":"","thumbnailDataUrl":"","appIconDataUrl":""}))
        })())
    })?;
    Ok(())
}
