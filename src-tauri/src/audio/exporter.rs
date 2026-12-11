use crate::audio::engine::RealtimeDsp;
use crate::audio::types::{AudioClip, EngineCmd, ExportRequest, LayerId};
use hound::{SampleFormat, WavSpec, WavWriter};
use serde::Serialize;
use std::path::Path;
use std::sync::Arc;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ExportError {
    #[error("WAV writer error: {0}")]
    Hound(#[from] hound::Error),
    #[error("Invalid export duration (must be > 0 seconds)")]
    InvalidDuration,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportResult {
    pub output_path: String,
    pub sample_rate: u32,
    pub bit_depth: u16,
    pub duration_secs: f64,
    pub frames_written: usize,
}

/// Offline renders the active worship mix (Groove + Percussion + Key-Locked Pad + FX + EQ)
/// to a 16-bit or 24-bit stereo WAV file using `hound`.
pub fn render_offline_wav(
    req: &ExportRequest,
    sample_rate: u32,
    groove_clip: Option<Arc<AudioClip>>,
    percussion_clip: Option<Arc<AudioClip>>,
) -> Result<ExportResult, ExportError> {
    let sr = sample_rate.max(44_100);
    let bit_depth = if req.bit_depth == 24 { 24 } else { 16 };

    let total_secs = if req.duration_secs > 0.0 {
        req.duration_secs
    } else if let Some(c) = &groove_clip {
        (c.duration_sec() / req.tempo_ratio.clamp(0.25, 2.0) as f64).max(4.0)
    } else {
        16.0
    };

    if total_secs <= 0.0 {
        return Err(ExportError::InvalidDuration);
    }

    let mut dsp = RealtimeDsp::new(sr);

    if let Some(clip) = groove_clip {
        let _ = dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
    }
    if let Some(pattern) = req.percussion_pattern {
        dsp.apply_command(EngineCmd::SetPattern(pattern));
        dsp.apply_command(EngineCmd::SetPercussionPatternMode(true));
        dsp.apply_command(EngineCmd::ArmLayerBarSync {
            layer: LayerId::Percussion,
            active: req.percussion_pattern_active.unwrap_or(true),
        });
    } else if let Some(clip) = percussion_clip {
        let _ = dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip,
        });
    }

    let _ = dsp.apply_command(EngineCmd::SetTempoRatio(req.tempo_ratio));
    let _ = dsp.apply_command(EngineCmd::SetPitchSemitones(req.pitch_semitones));
    let _ = dsp.apply_command(EngineCmd::SetGrooveFollowKey(req.groove_follow_key));
    let _ = dsp.apply_command(EngineCmd::SetLoop(req.loop_region));
    if req.loop_region.enabled {
        dsp.apply_command(EngineCmd::Seek(req.loop_region.a_sec));
    }

    let layers = [LayerId::Groove, LayerId::Percussion, LayerId::Pad];
    for (i, layer) in layers.into_iter().enumerate() {
        let _ = dsp.apply_command(EngineCmd::SetLayerVolume {
            layer,
            gain: req.volumes[i],
            ramp_secs: 0.0,
        });
        let _ = dsp.apply_command(EngineCmd::SetLayerFilter {
            layer,
            cutoff_hz: req.lpf_hz[i],
        });
        let _ = dsp.apply_command(EngineCmd::SetLayerReverb {
            layer,
            send: req.reverb_send[i],
        });
    }

    let _ = dsp.apply_command(EngineCmd::SetPadKey {
        root_midi: req.pad_root_midi,
        is_minor: req.pad_is_minor,
        bridge_secs: 0.01,
    });
    let _ = dsp.apply_command(EngineCmd::SetPadWarmth(req.pad_warmth));
    let _ = dsp.apply_command(EngineCmd::SetPadEnabled {
        enabled: req.pad_enabled,
        ramp_secs: 0.05,
    });
    let _ = dsp.apply_command(EngineCmd::SetEq {
        low_db: req.eq_low_db,
        mid_db: req.eq_mid_db,
        high_db: req.eq_high_db,
    });
    let _ = dsp.apply_command(EngineCmd::SetVocalReduce(req.vocal_reduce));
    let _ = dsp.apply_command(EngineCmd::Play);

    let spec = WavSpec {
        channels: 2,
        sample_rate: sr,
        bits_per_sample: bit_depth,
        sample_format: SampleFormat::Int,
    };

    let mut writer = WavWriter::create(Path::new(&req.output_path), spec)?;
    let total_frames = (total_secs * sr as f64).round() as usize;
    let block_frames = 1024usize;
    let mut block = vec![0.0f32; block_frames * 2];

    let mut written = 0usize;
    while written < total_frames {
        let n = (total_frames - written).min(block_frames);
        let slice = &mut block[..n * 2];
        dsp.render_block(slice, 2);

        if bit_depth == 24 {
            const SCALE_24: f32 = 8_388_607.0;
            for &s in slice.iter() {
                let v = (s.clamp(-1.0, 1.0) * SCALE_24).round() as i32;
                writer.write_sample(v)?;
            }
        } else {
            const SCALE_16: f32 = i16::MAX as f32;
            for &s in slice.iter() {
                let v = (s.clamp(-1.0, 1.0) * SCALE_16).round() as i16;
                writer.write_sample(v)?;
            }
        }
        written += n;
    }

    writer.finalize()?;

    Ok(ExportResult {
        output_path: req.output_path.clone(),
        sample_rate: sr,
        bit_depth,
        duration_secs: written as f64 / sr as f64,
        frames_written: written,
    })
}
