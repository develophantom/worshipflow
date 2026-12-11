use super::sequencer::Pattern;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayerId {
    Groove,
    Percussion,
    Pad,
}

impl LayerId {
    #[inline]
    pub const fn index(self) -> usize {
        match self {
            LayerId::Groove => 0,
            LayerId::Percussion => 1,
            LayerId::Pad => 2,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlotSwitchMode {
    BarSync,
    Instant,
    Crossfade,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct LoopRegion {
    pub a_sec: f64,
    pub b_sec: f64,
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClickRouting {
    #[default]
    Main,
    Split,
    Aux,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneMix {
    pub volumes: [f32; 3],     // Groove, Percussion, Pad (0.0..=1.5)
    pub lpf_hz: [f32; 3],      // Per-layer low-pass cutoff (200..=20000 Hz)
    pub reverb_send: [f32; 3], // Per-layer shimmer send (0.0..=1.0)
    pub crossfade_secs: f32,
}

#[derive(Debug, Clone)]
pub struct AudioClip {
    pub sample_rate: u32,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub base_bpm: f32,
    pub base_key_midi: i32,
    pub is_minor: bool,
    pub title: String,
    pub path: String,
}

impl AudioClip {
    #[inline]
    pub fn len(&self) -> usize {
        self.left.len().min(self.right.len())
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    pub fn duration_sec(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.len() as f64 / self.sample_rate as f64
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipMetadata {
    pub layer: LayerId,
    pub title: String,
    pub path: String,
    pub duration_sec: f64,
    pub sample_rate: u32,
    pub detected_bpm: f32,
    pub detected_key_midi: i32,
    pub is_minor: bool,
    pub key_name: String,
    /// Downsampled amplitude peak envelope (0.0..=1.0) for zoomable waveform display.
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportRequest {
    pub output_path: String,
    pub duration_secs: f64,
    pub bit_depth: u16, // 16 or 24
    pub tempo_ratio: f32,
    pub percussion_pattern: Option<Pattern>,
    pub percussion_pattern_active: Option<bool>,
    pub pitch_semitones: f32,
    pub groove_follow_key: bool,
    pub loop_region: LoopRegion,
    pub volumes: [f32; 3],
    pub lpf_hz: [f32; 3],
    pub reverb_send: [f32; 3],
    pub pad_enabled: bool,
    pub pad_root_midi: i32,
    pub pad_is_minor: bool,
    pub pad_warmth: f32,
    pub eq_low_db: f32,
    pub eq_mid_db: f32,
    pub eq_high_db: f32,
    pub vocal_reduce: f32,
}

pub enum EngineCmd {
    Play,
    Pause,
    Stop,
    Seek(f64),
    SetMasterVolume(f32),
    SetTempoRatio(f32),       // e.g. 0.80 for 80%
    ResetUntappedTempo,
    SetTempoTargetBpm {
        bpm: f32,
        play_if_paused: bool,
    },
    SetBaseBpm(f32),          // override groove base BPM
    SetPitchSemitones(f32),   // e.g. -7.72
    SetPreserveFormants(bool),
    SetGrooveFollowKey(bool), // false = un-pitched groove/drums
    SetLoop(LoopRegion),
    CueSection(Option<LoopRegion>),
    LoadClip {
        layer: LayerId,
        clip: Arc<AudioClip>,
    },
    LoadGrooveSlot {
        slot: u8,
        clip: Arc<AudioClip>,
        loop_region: Option<LoopRegion>,
    },
    SwitchGrooveSlot {
        slot: u8,
        mode: SlotSwitchMode,
        crossfade_secs: f32,
    },
    SetSlotBpmSync(bool),
    ClearGrooveSlot {
        slot: u8,
    },
    ClearClip {
        layer: LayerId,
    },
    SetLayerVolume {
        layer: LayerId,
        gain: f32,
        ramp_secs: f32,
    },
    SetLayerMute {
        layer: LayerId,
        muted: bool,
    },
    SetLayerFilter {
        layer: LayerId,
        cutoff_hz: f32,
    },
    SetLayerReverb {
        layer: LayerId,
        send: f32,
    },
    ArmLayerBarSync {
        layer: LayerId,
        active: bool,
    },
    ApplyScene(SceneMix),
    SetPadEnabled {
        enabled: bool,
        ramp_secs: f32,
    },
    SetPadKey {
        root_midi: i32,
        is_minor: bool,
        bridge_secs: f32,
    },
    SetPadWarmth(f32),
    TriggerOneShot(u8),
    SetEq {
        low_db: f32,
        mid_db: f32,
        high_db: f32,
    },
    SetVocalReduce(f32), // 0.0..=1.0
    SetMetronome {
        enabled: bool,
        volume: f32,
        count_in_bars: u8,
    },
    TriggerCountIn,
    SetClickRouting(ClickRouting),
    TestClick,

    // ── Layer 2 step sequencer (prototype) ──
    /// Swap Layer 2 between its audio clip and the built-in step sequencer.
    SetPercussionPatternMode(bool),
    SetPattern(Pattern),
    SetPatternStep {
        voice: u8,
        step: u8,
        velocity: u8,
    },
    SetPatternSwing(f32),
    SetPatternLength(u8),
    SetPatternStepsPerBar(u8),
    ClearPattern,
    /// A pad hit played by hand — sounds now, and records when armed.
    TriggerDrumVoice {
        voice: u8,
        velocity: u8,
    },
    SetPatternRecord(bool),
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Telemetry {
    pub is_playing: bool,
    pub track_ended: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub live_bpm: f32,
    pub tempo_ratio: f32,
    pub tempo_target_bpm: Option<f32>,
    pub beat_index: u8, // 0..4 for beat LED indicators
    pub bar_count: u32,
    pub layer_peaks: [f32; 3], // 0.0..=1.0 for 10-segment level LEDs
    pub master_peak: f32,
    pub percussion_active: bool,
    pub percussion_sync_pending: bool,
    pub pad_active: bool,
    pub count_in_remaining_beats: u8,
    pub active_groove_slot: u8,
    pub pending_groove_slot: Option<u8>,
    pub pending_section: Option<LoopRegion>,
    pub cued_section: Option<LoopRegion>,
    pub section_revision: u32,
    pub slot_crossfade_progress: f32,
    /// Layer 2 step sequencer: playhead position and whether it is the source.
    pub pattern_mode: bool,
    pub pattern_step: u8,
    pub pattern_recording: bool,
    /// Bumped on every step-record write; the UI mirrors the step it names
    /// rather than re-fetching the whole grid.
    pub record_revision: u32,
    pub record_voice: u8,
    pub record_step: u8,
    pub record_velocity: u8,
}

/// Click-free per-sample linear smoother for gains, filters, and sends.
/// Zero allocations; safe for hard real-time audio callbacks.
#[derive(Debug, Clone, Copy)]
pub struct SmoothedParam {
    current: f32,
    target: f32,
    step: f32,
    remaining_samples: u32,
}

impl SmoothedParam {
    pub const fn new(initial: f32) -> Self {
        Self {
            current: initial,
            target: initial,
            step: 0.0,
            remaining_samples: 0,
        }
    }

    #[inline]
    pub fn value(&self) -> f32 {
        self.current
    }

    #[inline]
    pub fn target(&self) -> f32 {
        self.target
    }

    #[inline]
    pub fn set_immediate(&mut self, value: f32) {
        self.current = value;
        self.target = value;
        self.step = 0.0;
        self.remaining_samples = 0;
    }

    #[inline]
    pub fn set_target(&mut self, target: f32, ramp_secs: f32, sample_rate: u32) {
        self.target = target;
        let samples = (ramp_secs.max(0.0) * sample_rate as f32).round() as u32;
        if samples <= 1 {
            self.current = target;
            self.step = 0.0;
            self.remaining_samples = 0;
        } else {
            self.step = (target - self.current) / samples as f32;
            self.remaining_samples = samples;
        }
    }

    #[inline]
    pub fn next(&mut self) -> f32 {
        if self.remaining_samples > 0 {
            self.current += self.step;
            self.remaining_samples -= 1;
            if self.remaining_samples == 0 {
                self.current = self.target;
            }
        }
        self.current
    }
}

pub fn midi_to_key_name(midi: i32, is_minor: bool) -> String {
    const NAMES: [&str; 12] = [
        "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
    ];
    let pc = midi.rem_euclid(12) as usize;
    if is_minor {
        format!("{}m", NAMES[pc])
    } else {
        NAMES[pc].to_string()
    }
}
