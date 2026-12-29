//! WAV output (24 kHz mono signed 16-bit PCM) and a small linear resampler.

/// Write a canonical RIFF/WAVE file: mono, signed 16-bit PCM.
pub fn wav_bytes(pcm: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (pcm.len() * 2) as u32;
    let mut v = Vec::with_capacity(44 + data_len as usize);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&(36 + data_len).to_le_bytes());
    v.extend_from_slice(b"WAVE");
    v.extend_from_slice(b"fmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes()); // PCM
    v.extend_from_slice(&1u16.to_le_bytes()); // mono
    v.extend_from_slice(&rate.to_le_bytes());
    v.extend_from_slice(&(rate * 2).to_le_bytes()); // byte rate
    v.extend_from_slice(&2u16.to_le_bytes()); // block align
    v.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    v.extend_from_slice(b"data");
    v.extend_from_slice(&data_len.to_le_bytes());
    for s in pcm {
        v.extend_from_slice(&s.to_le_bytes());
    }
    v
}

/// Read back a canonical 44-byte-header WAV written by [`wav_bytes`]:
/// `(rate, pcm)`. Used by tests and by the bench.
pub fn read_wav(bytes: &[u8]) -> Option<(u32, Vec<i16>)> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let data_len = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
    if bytes.len() < 44 + data_len {
        return None;
    }
    let pcm = bytes[44..44 + data_len]
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect();
    Some((rate, pcm))
}

/// Linear-interpolation resample. Small rate moves only (22050 -> 24000).
pub fn resample_linear(pcm: &[i16], from: u32, to: u32) -> Vec<i16> {
    if from == to || pcm.is_empty() {
        return pcm.to_vec();
    }
    let n_out = (pcm.len() as u64 * to as u64 / from as u64) as usize;
    let ratio = from as f64 / to as f64;
    let last = pcm.len() - 1;
    let mut out = Vec::with_capacity(n_out);
    for i in 0..n_out {
        let pos = i as f64 * ratio;
        let idx = pos.floor() as usize;
        let frac = pos - idx as f64;
        let a = pcm[idx.min(last)] as f64;
        let b = pcm[(idx + 1).min(last)] as f64;
        let v = a + (b - a) * frac;
        out.push(v.round().clamp(-32768.0, 32767.0) as i16);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_is_canonical_24k_mono_16() {
        let pcm = vec![0i16, 100, -100, 32767];
        let w = wav_bytes(&pcm, 24_000);
        assert_eq!(&w[0..4], b"RIFF");
        assert_eq!(&w[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes([w[20], w[21]]), 1); // PCM
        assert_eq!(u16::from_le_bytes([w[22], w[23]]), 1); // mono
        assert_eq!(u32::from_le_bytes([w[24], w[25], w[26], w[27]]), 24_000);
        assert_eq!(u16::from_le_bytes([w[34], w[35]]), 16);
        assert_eq!(u32::from_le_bytes([w[40], w[41], w[42], w[43]]), 8);
        assert_eq!(w.len(), 44 + 8);
        let (rate, back) = read_wav(&w).unwrap();
        assert_eq!(rate, 24_000);
        assert_eq!(back, pcm);
    }

    #[test]
    fn resample_keeps_length_about_right_and_is_safe() {
        let pcm: Vec<i16> = (0..22050).map(|i| (i % 1000) as i16).collect();
        let out = resample_linear(&pcm, 22_050, 24_000);
        assert_eq!(out.len(), 24_000);
        assert!(resample_linear(&[], 22_050, 24_000).is_empty());
        assert_eq!(resample_linear(&[1, 2, 3], 24_000, 24_000), vec![1, 2, 3]);
        // A constant signal stays constant.
        let flat = vec![1234i16; 4410];
        let r = resample_linear(&flat, 22_050, 24_000);
        assert!(r.iter().all(|&s| s == 1234));
    }
}
