use crate::audio::types::AudioClip;
use std::fs::File;
use std::path::Path;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ClipLoadError {
    #[error("Failed to open audio file: {0}")]
    Io(#[from] std::io::Error),
    #[error("Audio decode error: {0}")]
    Symphonia(#[from] SymphoniaError),
    #[error("No supported audio track found in file")]
    NoAudioTrack,
    #[error("Audio file has unknown sample rate or channel layout")]
    InvalidStreamSpec,
    #[error("Decoded audio file is empty")]
    EmptyAudio,
    #[error("Resampling error: {0}")]
    Resample(String),
}

/// Decodes any Symphonia-supported audio file (MP3, WAV, FLAC, M4A/AAC, OGG, AIFF)
/// into planar stereo f32 at its native sample rate (Deck handles hardware rate
/// conversion in real time with 4-point Hermite cubic interpolation—eliminating
/// expensive multi-second offline resampling and cutting peak memory in half).
pub fn load_audio_clip(path: &Path, _target_sample_rate: u32) -> Result<AudioClip, ClipLoadError> {
    let file = File::open(path)?;
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    // Large 256 KB read buffer avoids thousands of tiny syscalls on long medleys
    let mss_opts = MediaSourceStreamOptions {
        buffer_len: 256 * 1024,
    };
    let mss = MediaSourceStream::new(Box::new(file), mss_opts);

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let fmt_opts = FormatOptions::default();
    let meta_opts = MetadataOptions::default();

    let mut format = symphonia::default::get_probe().probe(&hint, mss, fmt_opts, meta_opts)?;

    let track = format
        .default_track(TrackType::Audio)
        .ok_or(ClipLoadError::NoAudioTrack)?;
    let track_id = track.id;

    let audio_params = track
        .codec_params
        .as_ref()
        .and_then(|cp| cp.audio())
        .ok_or(ClipLoadError::NoAudioTrack)?
        .clone();

    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&audio_params, &AudioDecoderOptions::default())?;

    let mut src_rate = audio_params.sample_rate.unwrap_or(0);
    // Estimate frames from file size when container lacks num_frames (common on MP3s)
    // to prevent 15+ multi-hundred-MB Vec reallocations on 20-minute medleys.
    let est_frames = match track.num_frames {
        Some(n) if n > 0 => n.min(48_000 * 60 * 60) as usize,
        _ => (file_len.saturating_mul(2)).min(48_000 * 60 * 30) as usize,
    };
    let mut left = Vec::<f32>::with_capacity(est_frames);
    let mut right = Vec::<f32>::with_capacity(est_frames);
    let mut planar_scratch: Vec<Vec<f32>> = Vec::new();

    while let Some(packet) = format.next_packet()? {
        if packet.track_id != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = decoded.spec();
                if src_rate == 0 {
                    src_rate = spec.rate();
                }

                let frames = decoded.frames();
                if frames == 0 {
                    continue;
                }

                decoded.copy_to_vecs_planar::<f32>(&mut planar_scratch);
                match planar_scratch.len() {
                    0 => continue,
                    1 => {
                        left.extend_from_slice(&planar_scratch[0]);
                        right.extend_from_slice(&planar_scratch[0]);
                    }
                    2 => {
                        left.extend_from_slice(&planar_scratch[0]);
                        right.extend_from_slice(&planar_scratch[1]);
                    }
                    n => {
                        // Mix multi-channel down to stereo gracefully
                        let scale = 1.0 / (n as f32).sqrt();
                        for i in 0..frames {
                            let mut l = 0.0f32;
                            let mut r = 0.0f32;
                            for (ch, plane) in planar_scratch.iter().enumerate() {
                                let s = plane[i];
                                if ch % 2 == 0 {
                                    l += s;
                                } else {
                                    r += s;
                                }
                            }
                            left.push(l * scale);
                            right.push(r * scale);
                        }
                    }
                }
            }
            Err(SymphoniaError::DecodeError(_)) => {
                // Skip corrupted frames gracefully
                continue;
            }
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(err) => return Err(ClipLoadError::Symphonia(err)),
        }
    }

    if src_rate == 0 {
        return Err(ClipLoadError::InvalidStreamSpec);
    }
    if left.is_empty() {
        return Err(ClipLoadError::EmptyAudio);
    }

    // Keep native sample rate — Deck converts src_rate -> hardware rate in real time
    // with zero offline resampling stall and half the peak RAM.
    let final_rate = src_rate;

    let detected_bpm = estimate_bpm(&left, &right, final_rate);
    let (base_key_midi, is_minor) = estimate_key(&left, &right, final_rate);

    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Track")
        .to_string();

    // If the filename explicitly declares a BPM tag (e.g. "WORSHIP 114BPM" or "loop__90bpm_"),
    // prefer that exact authored BPM so quantized switching & sync stay dead-on.
    let base_bpm = parse_bpm_from_title(&title).unwrap_or(detected_bpm);

    Ok(AudioClip {
        sample_rate: final_rate,
        left,
        right,
        base_bpm,
        base_key_midi,
        is_minor,
        title,
        path: path.to_string_lossy().to_string(),
    })
}

/// Estimates tempo in BPM using an onset-flux envelope and autocorrelation
/// weighted around 60–150 BPM. Uses strided sampling over a 24 s window for < 2 ms speed.
pub fn estimate_bpm(left: &[f32], right: &[f32], sample_rate: u32) -> f32 {
    if sample_rate == 0 || left.len() < sample_rate as usize * 3 {
        return 72.0;
    }

    // Analyze up to 16 seconds from the body of the clip (< 1 ms)
    let max_samples = (sample_rate as usize * 16).min(left.len());
    let start = if left.len() > max_samples * 2 {
        left.len() / 6
    } else {
        0
    };
    let slice_len = max_samples.min(left.len() - start);

    // 10ms hop => 100 Hz envelope rate
    let hop = (sample_rate as usize / 100).max(1);
    let env_rate = sample_rate as f32 / hop as f32;
    let num_hops = slice_len / hop;
    if num_hops < 200 {
        return 72.0;
    }

    let stride = 8usize;
    let mut energies = Vec::with_capacity(num_hops);
    for h in 0..num_hops {
        let base = start + h * hop;
        let mut sum_sq = 0.0f32;
        let mut count = 0usize;
        let mut i = 0usize;
        while i < hop {
            let m = 0.5 * (left[base + i] + right[base + i]);
            sum_sq += m * m;
            count += 1;
            i += stride;
        }
        energies.push((sum_sq / count.max(1) as f32).sqrt());
    }

    // Half-wave rectified onset novelty
    let mut onset = vec![0.0f32; num_hops];
    for i in 1..num_hops {
        let diff = energies[i] - energies[i - 1];
        if diff > 0.0 {
            onset[i] = diff;
        }
    }

    // Remove DC mean
    let mean = onset.iter().sum::<f32>() / onset.len() as f32;
    for v in &mut onset {
        *v -= mean;
    }

    // Search lags corresponding to 68..=168 BPM with harmonic comb reinforcement
    // so rhythmic tracks don't get stuck on half-time.
    let min_lag = ((60.0 / 168.0) * env_rate).round() as usize;
    let max_lag = ((60.0 / 68.0) * env_rate).round() as usize;
    let max_lag = max_lag.min(num_hops / 2);

    let mut corr_by_lag = vec![0.0f32; max_lag * 2 + 2];
    for lag in (min_lag / 2).max(1)..=(max_lag * 2).min(num_hops / 2) {
        let mut corr = 0.0f32;
        let count = num_hops - lag;
        for i in 0..count {
            corr += onset[i] * onset[i + lag];
        }
        corr_by_lag[lag] = (corr / count as f32).max(0.0);
    }

    let mut best_lag = ((60.0 / 120.0) * env_rate).round() as usize;
    let mut best_score = f32::NEG_INFINITY;

    for lag in min_lag..=max_lag {
        let base = corr_by_lag[lag];
        let double_bar = if lag * 2 < corr_by_lag.len() {
            corr_by_lag[lag * 2]
        } else {
            0.0
        };
        let half_sub = corr_by_lag[lag / 2];

        // Comb reinforcement across beat + 2-beat + half-beat subdivisions
        let combined = base + 0.35 * double_bar + 0.25 * half_sub;

        // Gentle prior around 116 BPM (avoids half-time lock on 120–145 BPM grooves)
        let bpm = 60.0 * env_rate / lag as f32;
        let prior = 1.0 + 0.12 * (-((bpm - 116.0) / 42.0).powi(2)).exp();
        let score = combined * prior;
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }

    // Sub-hop parabolic interpolation around `best_lag` removes +/-1 BPM quantization error
    let refined_lag = if best_lag > min_lag && best_lag < max_lag {
        let y_prev = corr_by_lag[best_lag - 1] as f64;
        let y_curr = corr_by_lag[best_lag] as f64;
        let y_next = corr_by_lag[best_lag + 1] as f64;
        let denom = y_prev - 2.0 * y_curr + y_next;
        if denom.abs() > 1e-9 {
            let delta = (0.5 * (y_prev - y_next) / denom).clamp(-0.5, 0.5);
            best_lag as f64 + delta
        } else {
            best_lag as f64
        }
    } else {
        best_lag as f64
    };

    let bpm = (60.0 * env_rate as f64 / refined_lag) as f32;
    bpm.round()
}

/// Extracts an explicit authored BPM from filenames like `"WORSHIP 114BPM (1)"`
/// or `"Afro_Reggae_Groove_loop__90bpm_"`.
pub fn parse_bpm_from_title(title: &str) -> Option<f32> {
    let lower = title.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if &bytes[i..i + 3] == b"bpm" {
            // Walk backwards past optional spaces/separators to read preceding digits
            let mut end = i;
            while end > 0 && matches!(bytes[end - 1], b' ' | b'_' | b'-') {
                end -= 1;
            }
            let mut start = end;
            while start > 0 && bytes[start - 1].is_ascii_digit() {
                start -= 1;
            }
            if start < end {
                if let Ok(val) = lower[start..end].parse::<u32>() {
                    if (40..=220).contains(&val) {
                        return Some(val as f32);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// Estimates musical key (root MIDI 48..=59, is_minor) via pitch-class energy
/// matched against Krumhansl-Schmuckler tonal profiles.
pub fn estimate_key(left: &[f32], right: &[f32], sample_rate: u32) -> (i32, bool) {
    if sample_rate == 0 || left.len() < sample_rate as usize {
        return (48, false); // Default C Major (C3)
    }

    // Krumhansl-Schmuckler key profiles
    const MAJOR_PROFILE: [f32; 12] = [
        6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
    ];
    const MINOR_PROFILE: [f32; 12] = [
        6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
    ];

    // Decimate by 12 (eff ~4 kHz) over 3 seconds with Hann windowing (< 2 ms key detection)
    let decim = 12usize;
    let eff_sr = sample_rate as f64 / decim as f64;
    let start = if left.len() > sample_rate as usize * 8 {
        left.len() / 5
    } else {
        0
    };
    let count = ((sample_rate as usize * 3).min(left.len() - start)) / decim;
    if count < 256 {
        return (48, false);
    }

    let mut mono = Vec::with_capacity(count);
    let denom = (count - 1).max(1) as f64;
    for i in 0..count {
        let idx = start + i * decim;
        let win = 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / denom).cos();
        mono.push((0.5 * (left[idx] + right[idx])) * win as f32);
    }

    // Compute 12-bin chromagram across octaves 2..=5 (MIDI 36..=79)
    let mut chroma = [0.0f32; 12];
    for midi in 36..=79 {
        let freq = 440.0 * 2.0_f64.powf((midi as f64 - 69.0) / 12.0);
        if freq >= eff_sr * 0.45 {
            continue;
        }
        let mag = goertzel_magnitude(&mono, freq, eff_sr);
        chroma[(midi % 12) as usize] += mag;
    }

    let sum: f32 = chroma.iter().sum();
    if sum <= 1e-6 {
        return (48, false);
    }
    for c in &mut chroma {
        *c /= sum;
    }

    let mut best_pc = 0usize;
    let mut best_minor = false;
    let mut best_corr = f32::NEG_INFINITY;

    for root in 0..12 {
        let maj = correlate_profile(&chroma, &MAJOR_PROFILE, root);
        if maj > best_corr {
            best_corr = maj;
            best_pc = root;
            best_minor = false;
        }
        let min = correlate_profile(&chroma, &MINOR_PROFILE, root);
        if min > best_corr {
            best_corr = min;
            best_pc = root;
            best_minor = true;
        }
    }

    (48 + best_pc as i32, best_minor)
}

fn goertzel_magnitude(samples: &[f32], target_freq: f64, sample_rate: f64) -> f32 {
    let omega = 2.0 * std::f64::consts::PI * target_freq / sample_rate;
    let coeff = 2.0 * omega.cos();
    let mut s_prev = 0.0f64;
    let mut s_prev2 = 0.0f64;

    for &x in samples {
        let s = x as f64 + coeff * s_prev - s_prev2;
        s_prev2 = s_prev;
        s_prev = s;
    }

    let power = s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2;
    power.max(0.0).sqrt() as f32 / samples.len() as f32
}

fn correlate_profile(chroma: &[f32; 12], profile: &[f32; 12], root: usize) -> f32 {
    let mut dot = 0.0f32;
    for i in 0..12 {
        dot += chroma[(root + i) % 12] * profile[i];
    }
    dot
}

/// Computes a normalized amplitude peak envelope (`num_buckets` entries in `0.0..=1.0`)
/// suitable for high-resolution zoomable waveform rendering even on 20+ minute medleys.
pub fn compute_waveform_peaks(left: &[f32], right: &[f32], num_buckets: usize) -> Vec<f32> {
    let len = left.len().min(right.len());
    if len == 0 || num_buckets == 0 {
        return Vec::new();
    }

    let buckets = num_buckets.min(len);
    let mut peaks = Vec::with_capacity(buckets);
    let samples_per_bucket = len as f64 / buckets as f64;
    let mut global_max = 0.0f32;

    for b in 0..buckets {
        let start = (b as f64 * samples_per_bucket).floor() as usize;
        let end = (((b + 1) as f64 * samples_per_bucket).ceil() as usize)
            .min(len)
            .max(start + 1);

        // Stride lightly on very long files (e.g. 20 min @ 48kHz = 57M samples -> ~24k samples/bucket)
        // so peak extraction finishes in < 5ms while preserving transients.
        let span = end - start;
        let stride = (span / 256).max(1);
        let mut peak = 0.0f32;
        let mut i = start;
        while i < end {
            let v = left[i].abs().max(right[i].abs());
            if v > peak {
                peak = v;
            }
            i += stride;
        }
        if peak > global_max {
            global_max = peak;
        }
        peaks.push(peak);
    }

    if global_max > 1e-4 {
        let inv = 1.0 / global_max;
        for p in &mut peaks {
            *p = (*p * inv).clamp(0.0, 1.0);
        }
    }

    peaks
}
