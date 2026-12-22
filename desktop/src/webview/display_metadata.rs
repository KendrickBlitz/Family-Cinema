//! Bound every read by the containing tag or block. These values are display
//! declarations, not measurements of light and never proof of active HDR.
use serde_json::{Value, json};

#[derive(Default)]
struct Specs {
    pq: bool,
    hlg: bool,
    display_id: bool,
    peak: Option<f32>,
    full: Option<f32>,
    black: Option<f32>,
}
fn valid_checksum(data: &[u8]) -> bool {
    data.iter().fold(0u8, |sum, &b| sum.wrapping_add(b)) == 0
}

fn cta_luminance(code: u8) -> Option<f32> {
    (code != 0).then(|| 50.0 * (f32::from(code) / 32.0).exp2())
}

fn cta(mut blocks: &[u8], out: &mut Specs) -> Option<()> {
    while let Some((&header, rest)) = blocks.split_first() {
        let (data, next) = rest.split_at_checked(usize::from(header & 31))?;
        if header >> 5 == 7 && data.first() == Some(&6) && data.len() >= 3 {
            // CTA-861 HDR static metadata. Omitted luminance codes mean unknown.
            out.pq |= data[1] & 4 != 0;
            out.hlg |= data[1] & 8 != 0;
            let peak = data.get(3).copied().and_then(cta_luminance);
            out.peak = out.peak.or(peak);
            out.full = out
                .full
                .or_else(|| data.get(4).copied().and_then(cta_luminance));
            out.black = out
                .black
                .or_else(|| Some(peak? * (f32::from(*data.get(5)?) / 255.).powi(2) / 100.));
        }
        blocks = next;
    }
    Some(())
}

// DisplayID 2.x stores luminance as nonnegative little-endian binary16.
// Negative zero means unavailable. Avoid interpreting NaNs or infinities.
fn half(data: &[u8], pos: usize) -> Option<f32> {
    let n = u16::from_le_bytes(data.get(pos..pos + 2)?.try_into().ok()?);
    let e = i32::from(n >> 10);
    let mantissa = f32::from(n & 1023);
    match e {
        0 => Some(mantissa * 2f32.powi(-24)),
        1..=30 => Some((1. + mantissa / 1024.) * 2f32.powi(e - 15)),
        _ => None,
    }
}

fn display_id(ext: &[u8], out: &mut Specs) -> Option<()> {
    let end = 5 + usize::from(ext[2]);
    if end >= 127 || !valid_checksum(&ext[1..=end]) {
        return None;
    }
    out.display_id = true;
    let mut data = &ext[5..end];
    while !data.is_empty() {
        // A fixed-length DisplayID payload can end in zero padding shorter
        // than a block header (observed on ANT272ZQE, DisplayID 1.2).
        if data.iter().all(|&byte| byte == 0) {
            break;
        }
        let (block, next) = data.split_at_checked(3 + usize::from(*data.get(2)?))?;
        match block[0] {
            0x21 if ext[1] >> 4 == 2 && block.len() >= 32 => {
                // VESA Display Parameters: full area, 10% window, black.
                out.full = half(block, 24).filter(|&x| x > 0.).or(out.full);
                out.peak = half(block, 26).filter(|&x| x > 0.).or(out.peak);
                out.black = half(block, 28).or(out.black);
            }
            0x81 => cta(&block[3..], out)?,
            _ => {}
        }
        data = next;
    }
    Some(())
}

pub(super) fn edid(bytes: &[u8]) -> Option<Value> {
    if !bytes.starts_with(&[0, 255, 255, 255, 255, 255, 255, 0])
        || bytes.len() != (1 + usize::from(*bytes.get(126)?)) * 128
        || !bytes.chunks_exact(128).all(valid_checksum)
    {
        return None;
    }
    let mut out = Specs::default();
    for ext in bytes.chunks_exact(128).skip(1) {
        match ext[0] {
            2 if ext[2] != 0 => cta(ext[..127].get(4..usize::from(ext[2]))?, &mut out)?,
            0x70 => display_id(ext, &mut out)?,
            _ => {}
        }
    }
    Some(
        json!({"peak":out.peak,"sustained":out.full,"minimum":out.black,
                "pq":out.pq,"hlg":out.hlg,"displayId":out.display_id}),
    )
}

fn u32be(bytes: &[u8], start: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        bytes.get(start..start + 4)?.try_into().ok()?,
    ))
}
fn nits(bytes: &[u8], at: usize) -> Option<f32> {
    let raw = u32be(bytes, at)? as i32;
    (raw >= 0).then_some(raw as f32 / 65536.)
}

// Windows MHC2 stores peak and black as signed 15.16 values. Full frame
// luminance is the Y component of the ICC luminance XYZ tag.
pub(super) fn icc(bytes: &[u8]) -> Option<Value> {
    if bytes.get(36..40)? != b"acsp" || u32be(bytes, 0)? as usize != bytes.len() {
        return None;
    }
    let count = u32be(bytes, 128)? as usize;
    let entries = bytes.get(132..132usize.checked_add(count.checked_mul(12)?)?)?;
    let (mut peak, mut full, mut black) = (None, None, None);
    for entry in entries.chunks_exact(12) {
        let start = u32be(entry, 4)? as usize;
        let end = start.checked_add(u32be(entry, 8)? as usize)?;
        let data = bytes.get(start..end)?;
        match &entry[..4] {
            b"MHC2" if data.starts_with(b"MHC2") && data.len() >= 36 => {
                black = nits(data, 12);
                peak = nits(data, 16).filter(|&v| v > 0.);
            }
            b"lumi" if data.starts_with(b"XYZ ") && data.len() >= 20 => {
                full = nits(data, 12).filter(|&v| v > 0.);
            }
            _ => {}
        }
    }
    peak?;
    Some(json!({"peak":peak,"sustained":full,"minimum":black}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checksum(block: &mut [u8]) {
        let last = block.len() - 1;
        block[last] = block[..last].iter().fold(0u8, |n, &v| n.wrapping_sub(v));
    }

    fn monitor() -> [u8; 256] {
        let mut data = [0; 256];
        data[1..7].fill(255);
        data[126] = 1;
        checksum(&mut data[..128]);
        data
    }

    #[test]
    fn realistic_cta_codes_are_not_active_hdr_proof() {
        let mut d = monitor();
        d[128..139].copy_from_slice(&[2, 3, 11, 0, 0xe6, 6, 7, 1, 107, 102, 0]);
        checksum(&mut d[128..]);
        let parsed = edid(&d).unwrap();
        assert_eq!(parsed["pq"], true);
        assert_eq!(parsed["hlg"], false);
        assert!((parsed["peak"].as_f64().unwrap() - 507.62).abs() < 0.01);
        assert!((parsed["sustained"].as_f64().unwrap() - 455.52).abs() < 0.01);
        assert_eq!(parsed["minimum"], 0.);
        d[131] ^= 1;
        assert!(edid(&d).is_none());
        d[130] = 8;
        checksum(&mut d[128..]);
        assert!(edid(&d).is_none());
        for n in 0..d.len() {
            assert!(edid(&d[..n]).is_none());
        }
    }

    #[test]
    fn displayid_12_handles_trailing_padding() {
        let mut d = monitor();
        let ext = &mut d[128..];
        ext[..8].copy_from_slice(&[0x70, 0x12, 121, 3, 0, 3, 1, 80]);
        checksum(&mut ext[1..127]);
        checksum(ext);
        let parsed = edid(&d).unwrap();
        assert_eq!(parsed["displayId"], true);
        assert!(parsed["peak"].is_null());
    }

    #[test]
    fn displayid_and_embedded_cta() {
        let mut d = monitor();
        let ext = &mut d[128..];
        ext[..8].copy_from_slice(&[0x70, 0x20, 39, 0, 0, 0x21, 0, 29]);
        ext[29..35].copy_from_slice(&[0x40, 0x5e, 0xd0, 0x5f, 0, 0x80]); // 400, 500, unavailable
        ext[37..44].copy_from_slice(&[0x81, 0, 4, 0xe3, 6, 12, 1]);
        checksum(&mut ext[1..45]);
        checksum(ext);
        let parsed = edid(&d).unwrap();
        assert_eq!(parsed["displayId"], true);
        assert_eq!(parsed["pq"], true);
        assert_eq!(parsed["hlg"], true);
        assert_eq!(parsed["peak"], 500.);
        assert_eq!(parsed["sustained"], 400.);
        assert!(parsed["minimum"].is_null());
        assert!(half(&[0, 0x7c], 0).is_none());
    }

    #[test]
    fn keep_outlier_mhc2_for_calibration_guard() {
        let mut d = [0u8; 212];
        d[3] = 212;
        d[36..40].copy_from_slice(b"acsp");
        d[131] = 2;
        d[132..136].copy_from_slice(b"MHC2");
        d[139] = 156;
        d[143] = 36;
        d[144..148].copy_from_slice(b"lumi");
        d[151] = 192;
        d[155] = 20;
        d[156..160].copy_from_slice(b"MHC2");
        d[172..174].copy_from_slice(&10000u16.to_be_bytes());
        d[192..196].copy_from_slice(b"XYZ ");
        d[204..206].copy_from_slice(&500u16.to_be_bytes());
        let parsed = icc(&d).unwrap();
        assert_eq!(parsed["peak"], 10000.);
        assert_eq!(parsed["sustained"], 500.);
        assert_eq!(parsed["minimum"], 0.);
        d[136] = 0xff;
        assert!(icc(&d).is_none());
        for n in 0..d.len() {
            assert!(icc(&d[..n]).is_none());
        }
    }
}
