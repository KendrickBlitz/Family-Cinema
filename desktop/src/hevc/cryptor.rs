use aes_gcm::{
    Aes128Gcm, KeyInit,
    aead::{AeadInPlace, OsRng, rand_core::RngCore},
};
use anyhow::{Context, Result, bail, ensure};
use pbkdf2::pbkdf2_hmac;
use sha2::Sha256;

/// The HEVC transform used by HEVC-aware livekit-client workers. Each publisher
/// instance has a random IV prefix, including after a reconnect or a new share.
pub struct FrameCryptor {
    cipher: Aes128Gcm,
    prefix: [u8; 8],
    sequence: u32,
}

impl FrameCryptor {
    pub fn new(passphrase: &str) -> Result<Self> {
        ensure!(!passphrase.is_empty(), "Empty frame encryption passphrase");
        let mut key = [0u8; 16];
        pbkdf2_hmac::<Sha256>(
            passphrase.as_bytes(),
            b"LKFrameEncryptionKey",
            100_000,
            &mut key,
        );
        let mut prefix = [0; 8];
        OsRng
            .try_fill_bytes(&mut prefix)
            .map_err(|_| anyhow::anyhow!("IV generation failed"))?;
        Ok(Self {
            cipher: Aes128Gcm::new((&key).into()),
            prefix,
            sequence: 0,
        })
    }

    pub fn encrypt(&mut self, annex_b: &[u8]) -> Result<Vec<u8>> {
        let mut iv = [0u8; 12];
        iv[..8].copy_from_slice(&self.prefix);
        iv[8..].copy_from_slice(&self.sequence.to_be_bytes());
        self.sequence = self
            .sequence
            .checked_add(1)
            .context("Frame nonce exhausted")?;
        let (mut header, payload) = split_frame(annex_b)?;
        let mut body = payload.to_vec();
        self.cipher
            .encrypt_in_place((&iv).into(), &header, &mut body)
            .map_err(|_| anyhow::anyhow!("Frame encryption failed"))?;
        body.extend_from_slice(&iv);
        body.extend_from_slice(&[12, 0]); // IV length and shared key index
        header.reserve(body.len());
        let mut zeros = 0;
        for byte in body {
            if zeros == 2 && byte <= 3 {
                header.push(3);
                zeros = 0;
            }
            header.push(byte);
            zeros = if byte == 0 { zeros + 1 } else { 0 };
        }
        Ok(header)
    }
}

// Canonicalize only the unencrypted header. WebRTC reconstructs each clear
// start code as four bytes. The slice body (including further slices) is opaque.
fn split_frame(frame: &[u8]) -> Result<(Vec<u8>, &[u8])> {
    let mut zeros = 0;
    let mut nal = None;
    let mut header = Vec::new();
    for (i, &b) in frame.iter().enumerate() {
        if b == 1 && zeros >= 2 {
            if let Some(first) = nal {
                ensure!(i - zeros >= first + 2, "Truncated HEVC NAL");
                header.extend_from_slice(&frame[first..i - zeros]);
            } else {
                ensure!(i == zeros, "Expected an Annex B access unit");
            }
            header.extend_from_slice(&[0, 0, 0, 1]);
            let first = i + 1;
            let bytes = frame
                .get(first..first + 2)
                .context("Truncated HEVC header")?;
            ensure!(
                bytes[0] & 0x80 == 0 && bytes[1] & 7 != 0,
                "Invalid HEVC header"
            );
            match (bytes[0] >> 1) & 63 {
                0..=9 | 16..=21 => {
                    header.extend_from_slice(bytes);
                    return Ok((header, &frame[first + 2..]));
                }
                _ => nal = Some(first),
            }
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
    }
    bail!("HEVC access unit has no supported slice")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes_mixed_start_codes_at_the_slice_boundary() {
        let frame = [0, 0, 1, 0x40, 1, 0x20, 0, 0, 0, 1, 0x26, 1, 0xc0];
        let (aad, body) = split_frame(&frame).unwrap();
        assert_eq!(aad, [0, 0, 0, 1, 0x40, 1, 0x20, 0, 0, 0, 1, 0x26, 1]);
        assert_eq!(body, [0xc0]);
        assert!(split_frame(&[0, 0, 1, 2]).is_err());
        assert!(split_frame(&[0, 0, 1, 0x40, 1, 0x20]).is_err());
    }
}
