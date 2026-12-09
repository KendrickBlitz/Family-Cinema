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

struct Source {
    handle: usize,
    screen: bool,
    name: String,
    rect: RECT,
}

unsafe extern "system" fn monitor(h: HMONITOR, _: HDC, rect: *mut RECT, data: LPARAM) -> BOOL {
    unsafe {
        let sources = &mut *(data.0 as *mut Vec<Source>);
        sources.push(Source {
            handle: h.0 as usize,
            screen: true,
            name: format!("Display {}", sources.len() + 1),
            rect: *rect,
        });
    }
    true.into()
}

unsafe extern "system" fn window(h: HWND, data: LPARAM) -> BOOL {
    unsafe {
        let mut rect = RECT::default();
        let mut cloaked = 0u32;
        if !IsWindowVisible(h).as_bool()
            || IsIconic(h).as_bool()
            || GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0
            || GetWindowRect(h, &mut rect).is_err()
            || rect.right <= rect.left
            || rect.bottom <= rect.top
        {
            return true.into();
        }
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4);
        let mut title = vec![0u16; (GetWindowTextLengthW(h).max(0) as usize + 1).min(32768)];
        let len = GetWindowTextW(h, &mut title);
        let name = String::from_utf16_lossy(&title[..len as usize]);
        if cloaked == 0 && !name.trim().is_empty() && h != GetShellWindow() {
            (&mut *(data.0 as *mut Vec<Source>)).push(Source {
                handle: h.0 as usize,
                screen: false,
                name,
                rect,
            });
        }
    }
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
                        captured = StretchBlt(
                            dest,
                            dx,
                            dy,
                            dw,
                            dh,
                            Some(mem_dc),
                            0,
                            0,
                            sw,
                            sh,
                            SRCCOPY,
                        )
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

pub fn list() -> Result<Value> {
    let mut sources = Vec::<Source>::new();
    let data = LPARAM((&raw mut sources) as isize);
    unsafe {
        EnumDisplayMonitors(None, None, Some(monitor), data).ok()?;
        EnumWindows(Some(window), data)?;
    }
    sources.sort_by_cached_key(|s| (!s.screen, s.name.to_lowercase()));
    let items: Vec<Value> = std::thread::scope(|scope| {
        let handles: Vec<_> = sources
            .iter()
            .map(|s| {
                scope.spawn(move || {
                    let kind = if s.screen { "screen" } else { "window" };
                    json!({
                        "id": format!("{kind}:{}:0", s.handle),
                        "kind": kind,
                        "name": s.name,
                        "displayId": if s.screen { s.handle.to_string() } else { String::new() },
                        "thumbnailDataUrl": thumbnail(s),
                        "appIconDataUrl": if s.screen { String::new() } else { icon(HWND(s.handle as _)) }
                    })
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    Ok(Value::Array(items))
}
