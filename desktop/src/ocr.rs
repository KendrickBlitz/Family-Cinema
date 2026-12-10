use anyhow::{Context, Result, anyhow, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use windows::{
    Globalization::Language,
    Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::HSTRING,
};

const MAX_BASE64_BYTES: usize = 512 * 1024;

pub(crate) fn recognize_base64_image(image: &str) -> Result<String> {
    ensure!(image.len() <= MAX_BASE64_BYTES, "HUD image exceeds 512 KiB");
    let png = STANDARD.decode(image).context("Invalid HUD image base64")?;
    recognize_png_bytes(&png)
}

pub fn recognize_png_bytes(png: &[u8]) -> Result<String> {
    ensure!(png.starts_with(b"\x89PNG\r\n\x1a\n"), "Invalid HUD PNG");
    ensure!(
        png.len() <= MAX_BASE64_BYTES / 4 * 3,
        "HUD PNG is too large"
    );

    // The WebView thread is STA. Initialize and release WinRT on a fresh MTA thread.
    let png = png.to_vec();
    std::thread::Builder::new()
        .name("hud-ocr".into())
        .spawn(move || {
            unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
            let _apartment = WinRtApartment;
            recognize_on_mta(&png)
        })?
        .join()
        .map_err(|_| anyhow!("HUD OCR thread failed"))?
}

struct WinRtApartment;

impl Drop for WinRtApartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn recognize_on_mta(png: &[u8]) -> Result<String> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
    writer.WriteBytes(png)?;
    writer.StoreAsync()?.join()?;
    writer.FlushAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;

    let decoder = BitmapDecoder::CreateAsync(&stream)?
        .join()
        .context("Could not decode HUD PNG")?;
    let max_dimension = OcrEngine::MaxImageDimension()?;
    ensure!(
        decoder.PixelWidth()? <= max_dimension && decoder.PixelHeight()? <= max_dimension,
        "HUD PNG exceeds the OCR engine's image dimensions"
    );
    let bitmap = decoder.GetSoftwareBitmapAsync()?.join()?;
    let format = BitmapPixelFormat::Bgra8;
    let alpha = BitmapAlphaMode::Premultiplied;
    let bitmap = if bitmap.BitmapPixelFormat()? == format && bitmap.BitmapAlphaMode()? == alpha {
        bitmap
    } else {
        SoftwareBitmap::ConvertWithAlpha(&bitmap, format, alpha)?
    };

    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .or_else(|_| {
            OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(&HSTRING::from("en-US"))?)
        })
        .context("No supported Windows OCR language is installed")?;
    let lines = engine.RecognizeAsync(&bitmap)?.join()?.Lines()?;
    let mut text = Vec::with_capacity(lines.Size()? as usize);
    for line in lines {
        text.push(line.Text()?.to_string());
    }
    Ok(text.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_and_oversized_hud_images() {
        assert!(recognize_png_bytes(b"not a PNG").is_err());
        assert!(recognize_png_bytes(b"\x89PNG\r\n\x1a\n").is_err());
        assert!(recognize_base64_image(&"A".repeat(MAX_BASE64_BYTES + 1)).is_err());
    }
}
