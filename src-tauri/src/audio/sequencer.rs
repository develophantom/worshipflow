//! Prototype step sequencer for Layer 2 (Percussion Lift).
//!
//! Runs off the engine's master beat clock rather than off incoming MIDI, so
//! timing is sample-accurate instead of bound to USB MIDI jitter. Drum voices
//! are synthesised in the same procedural style as `oneshot.rs` — zero
//! allocations, safe for the real-time audio callback.

use crate::audio::fx::BiquadStereo;
use serde::{Deserialize, Deserializer, Serialize};
use std::f32::consts::TAU;

pub const MAX_STEPS: usize = 32;
const ORIGINAL_VOICE_COUNT: usize = 6;
const PRE_GUIRO_VOICE_COUNT: usize = 10;
pub const NUM_VOICES: usize = VOICE_NAMES.len();

/// Voice order is fixed and mirrored in the UI.
pub const VOICE_NAMES: [&str; 11] = [
    "Kick",
    "Snare",
    "Hat",
    "Open Hat",
    "Clap",
    "Tom",
    "High Conga",
    "Low Conga",
    "Shaker",
    "Cowbell",
    "Güiro",
];

/// A pattern grid. Velocities are 0 (step off) to 127.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Pattern {
    pub steps_per_bar: u8,
    pub length_steps: u8,
    /// 0.0..=0.6 — delays odd-numbered steps by this fraction of a step.
    pub swing: f32,
    #[serde(deserialize_with = "deserialize_grid")]
    pub grid: [[u8; MAX_STEPS]; NUM_VOICES],
}

fn deserialize_grid<'de, D>(deserializer: D) -> Result<[[u8; MAX_STEPS]; NUM_VOICES], D::Error>
where
    D: Deserializer<'de>,
{
    let rows = Vec::<[u8; MAX_STEPS]>::deserialize(deserializer)?;
    if !matches!(
        rows.len(),
        ORIGINAL_VOICE_COUNT | PRE_GUIRO_VOICE_COUNT | NUM_VOICES
    ) {
        return Err(serde::de::Error::custom("invalid percussion voice count"));
    }
    let mut grid = [[0; MAX_STEPS]; NUM_VOICES];
    grid[..rows.len()].copy_from_slice(&rows);
    Ok(grid)
}

impl Default for Pattern {
    fn default() -> Self {
        let mut grid = [[0u8; MAX_STEPS]; NUM_VOICES];
        // A plain four-on-the-floor so the prototype makes a sound immediately.
        for step in (0..16).step_by(4) {
            grid[0][step] = 110; // kick on every beat
        }
        grid[1][4] = 100; // snare on 2
        grid[1][12] = 100; // snare on 4
        for step in (0..16).step_by(2) {
            grid[2][step] = 70; // closed hat on eighths
        }
        Self {
            steps_per_bar: 16,
            length_steps: 16,
            swing: 0.0,
            grid,
        }
    }
}

impl Pattern {
    #[inline]
    fn velocity(&self, voice: usize, step: usize) -> u8 {
        if voice >= NUM_VOICES || step >= MAX_STEPS {
            0
        } else {
            self.grid[voice][step]
        }
    }
}

/// One synthesised drum voice. Monophonic — a retrigger restarts it, which is
/// how hardware drum machines behave.
#[derive(Debug, Clone, Copy, Default)]
struct Voice {
    active: bool,
    time: f32,
    phase: f32,
    phase2: f32,
    gain: f32,
}

impl Voice {
    #[inline]
    fn trigger(&mut self, gain: f32) {
        self.active = true;
        self.time = 0.0;
        self.phase = 0.0;
        self.phase2 = 0.0;
        self.gain = gain;
    }
}

/// Procedural drum kit. One instance per voice; no allocation after `new`.
pub struct DrumKit {
    inv_sr: f32,
    sample_rate: f32,
    rng_state: u32,
    voices: [Voice; NUM_VOICES],
    snare_filter: BiquadStereo,
    hat_filter: BiquadStereo,
    clap_filter: BiquadStereo,
}

impl DrumKit {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let mut snare_filter = BiquadStereo::new();
        snare_filter.set_lowpass(7_500.0, 0.9, sr);
        let mut hat_filter = BiquadStereo::new();
        hat_filter.set_lowpass(9_000.0, 0.8, sr);
        let mut clap_filter = BiquadStereo::new();
        clap_filter.set_lowpass(3_200.0, 1.4, sr);

        Self {
            inv_sr: 1.0 / sr,
            sample_rate: sr,
            rng_state: 0x9E37_79B9,
            voices: [Voice::default(); NUM_VOICES],
            snare_filter,
            hat_filter,
            clap_filter,
        }
    }

    pub fn trigger(&mut self, voice: usize, velocity: u8) {
        if voice >= NUM_VOICES || velocity == 0 {
            return;
        }
        let gain = velocity as f32 / 127.0;
        // A closed hat chokes a ringing open hat, as on real hardware.
        if voice == 2 {
            self.voices[3].active = false;
        }
        self.voices[voice].trigger(gain);
    }

    pub fn silence(&mut self) {
        for v in self.voices.iter_mut() {
            v.active = false;
        }
    }

    #[inline]
    fn next_noise(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }

    #[inline]
    pub fn render_frame(&mut self) -> (f32, f32) {
        let mut l = 0.0f32;
        let mut r = 0.0f32;
        let inv_sr = self.inv_sr;

        // ── 0: Kick — pitch-swept sine with a click transient ──
        if self.voices[0].active {
            let t = self.voices[0].time;
            if t >= 0.45 {
                self.voices[0].active = false;
            } else {
                let freq = 48.0 + 70.0 * (-28.0 * t).exp();
                self.voices[0].phase = (self.voices[0].phase + freq * inv_sr).fract();
                let body = (self.voices[0].phase * TAU).sin();
                let click = if t < 0.004 {
                    (1.0 - t / 0.004) * 0.5
                } else {
                    0.0
                };
                let env = (-7.0 * t).exp() * (t / 0.002).min(1.0);
                let s = ((body * env + click) * 1.2).tanh() * self.voices[0].gain * 0.85;
                l += s;
                r += s;
                self.voices[0].time += inv_sr;
            }
        }

        // ── 1: Snare — noise crack over two tuned body tones ──
        if self.voices[1].active {
            let t = self.voices[1].time;
            if t >= 0.30 {
                self.voices[1].active = false;
            } else {
                let n = self.next_noise();
                let (fl, _) = self.snare_filter.process(n, n);
                let crack = n - fl * 0.55;
                self.voices[1].phase = (self.voices[1].phase + 185.0 * inv_sr).fract();
                self.voices[1].phase2 = (self.voices[1].phase2 + 331.0 * inv_sr).fract();
                let body = (self.voices[1].phase * TAU).sin() * 0.6
                    + (self.voices[1].phase2 * TAU).sin() * 0.4;
                let n_env = (-22.0 * t).exp();
                let b_env = (-34.0 * t).exp();
                let s = (crack * n_env * 0.5 + body * b_env * 0.35) * self.voices[1].gain;
                l += s;
                r += s;
                self.voices[1].time += inv_sr;
            }
        }

        // ── 2 / 3: Hats — high-passed noise, short and long decay ──
        for (idx, decay, level) in [(2usize, 55.0f32, 0.22f32), (3, 7.5, 0.20)] {
            if self.voices[idx].active {
                let t = self.voices[idx].time;
                let life = if idx == 2 { 0.12 } else { 0.60 };
                if t >= life {
                    self.voices[idx].active = false;
                } else {
                    let n = self.next_noise();
                    let (fl, _) = self.hat_filter.process(n, n);
                    let hp = n - fl * 0.85;
                    let env = (-decay * t).exp() * (t / 0.0008).min(1.0);
                    let s = hp * env * level * self.voices[idx].gain;
                    l += s * 0.92;
                    r += s;
                    self.voices[idx].time += inv_sr;
                }
            }
        }

        // ── 4: Clap — three staggered bursts then a short tail ──
        if self.voices[4].active {
            let t = self.voices[4].time;
            if t >= 0.35 {
                self.voices[4].active = false;
            } else {
                const BURSTS: [f32; 3] = [0.0, 0.010, 0.021];
                let n = self.next_noise();
                let (fl, _) = self.clap_filter.process(n, n);
                let shaped = n - fl * 0.35;
                let mut env = 0.0f32;
                for b in BURSTS {
                    if t >= b {
                        env += (-150.0 * (t - b)).exp();
                    }
                }
                env += (-14.0 * t).exp() * 0.35; // body tail
                let s = shaped * env.min(1.6) * 0.28 * self.voices[4].gain;
                l += s;
                r += s * 0.94;
                self.voices[4].time += inv_sr;
            }
        }

        // ── 5: Tom — slower pitch sweep than the kick ──
        if self.voices[5].active {
            let t = self.voices[5].time;
            if t >= 0.5 {
                self.voices[5].active = false;
            } else {
                let freq = 92.0 + 95.0 * (-9.0 * t).exp();
                self.voices[5].phase = (self.voices[5].phase + freq * inv_sr).fract();
                let env = (-6.5 * t).exp() * (t / 0.003).min(1.0);
                let s = (self.voices[5].phase * TAU).sin() * env * 0.55 * self.voices[5].gain;
                l += s * 0.9;
                r += s;
                self.voices[5].time += inv_sr;
            }
        }

        // 6 / 7: Congas — tuned skin modes with a short slap transient.
        for (idx, pitch, decay) in [(6, 235.0, 18.0), (7, 166.0, 14.0)] {
            if !self.voices[idx].active {
                continue;
            }
            let noise = self.next_noise();
            let voice = &mut self.voices[idx];
            let t = voice.time;
            let bend = 1.0 + 0.08 * (-65.0 * t).exp();
            voice.phase = (voice.phase + pitch * bend * inv_sr).fract();
            voice.phase2 = (voice.phase2 + pitch * 1.59 * inv_sr).fract();
            let body = (voice.phase * TAU).sin() * (-decay * t).exp() * 0.34;
            let skin = (voice.phase2 * TAU).sin() * (-45.0 * t).exp() * 0.16;
            let slap = noise * (-240.0 * t).exp() * 0.10;
            let sample = (body + skin + slap) * (t / 0.001).min(1.0) * voice.gain;
            l += sample;
            r += sample;
            voice.time += inv_sr;
            voice.active = voice.time < 0.45;
        }

        // 8: Shaker — a rising burst of filtered grain.
        if self.voices[8].active {
            let noise = self.next_noise();
            let voice = &mut self.voices[8];
            let high = noise - voice.phase;
            voice.phase += (noise - voice.phase) * (7_000.0 * inv_sr).min(1.0);
            let t = voice.time;
            let envelope = (t / 0.014).min(1.0) * (-29.0 * t).exp();
            let sample = high * envelope * 0.21 * voice.gain;
            l += sample * 0.9;
            r += sample;
            voice.time += inv_sr;
            voice.active = voice.time < 0.23;
        }

        // 9: Cowbell — two bright, inharmonic resonances.
        if self.voices[9].active {
            let voice = &mut self.voices[9];
            let t = voice.time;
            voice.phase = (voice.phase + 540.0 * inv_sr).fract();
            voice.phase2 = (voice.phase2 + 845.0 * inv_sr).fract();
            let metal = (voice.phase * TAU).sin() * 0.65 + (voice.phase2 * TAU).sin();
            let envelope = (-22.0 * t).exp() * (t / 0.001).min(1.0);
            let sample = (metal * 1.8).tanh() * envelope * 0.25 * voice.gain;
            l += sample;
            r += sample * 0.94;
            voice.time += inv_sr;
            voice.active = voice.time < 0.30;
        }

        // 10: Güiro — a stick decelerating across the ridges of a gourd.
        if self.voices[10].active {
            let noise = self.next_noise();
            let voice = &mut self.voices[10];
            let t = voice.time;
            let ridge_rate = 42.0 + 90.0 * (-18.0 * t).exp();
            voice.phase = (voice.phase + ridge_rate * inv_sr).fract();
            let ridge = (voice.phase / 0.07).min(1.0) * (-8.0 * voice.phase).exp();

            // Filter the noisy ridge bursts for a dry, woody scrape.
            voice.phase2 += (noise - voice.phase2) * (18_000.0 * inv_sr).min(1.0);
            let grit = voice.phase2 * 1.3 - noise * 0.2;
            let envelope = (t / 0.002).min(1.0) * (1.0 - t / 0.155).max(0.0);
            let sample = grit * (0.08 + 0.92 * ridge) * envelope * voice.gain * 0.48;
            l += sample;
            r += sample * 0.95;
            voice.time += inv_sr;
            voice.active = voice.time < 0.155;
        }

        let _ = self.sample_rate;
        (l, r)
    }
}

/// Clock-driven step sequencer. `tick` is called once per audio frame with the
/// absolute musical position in steps; it fires voices on step boundaries.
pub struct StepSequencer {
    pattern: Pattern,
    kit: DrumKit,
    /// Absolute index of the last step fired. `i64::MIN` means "nothing yet".
    last_fired: i64,
    current_step: u8,
    /// Continuous step position from the most recent tick, used to quantise
    /// live hits that arrive between step boundaries.
    last_step_pos: f64,
    recording: bool,
    /// Most recent step written by step-record, published through telemetry so
    /// the UI grid can follow without shipping the whole pattern every frame.
    pub record_revision: u32,
    pub record_voice: u8,
    pub record_step: u8,
    pub record_velocity: u8,
}

impl StepSequencer {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            pattern: Pattern::default(),
            kit: DrumKit::new(sample_rate),
            last_fired: i64::MIN,
            current_step: 0,
            last_step_pos: 0.0,
            recording: false,
            record_revision: 0,
            record_voice: 0,
            record_step: 0,
            record_velocity: 0,
        }
    }

    pub fn pattern(&self) -> &Pattern {
        &self.pattern
    }

    pub fn set_pattern(&mut self, pattern: Pattern) {
        self.pattern = pattern;
        self.set_length(pattern.length_steps);
        self.set_steps_per_bar(pattern.steps_per_bar);
        self.set_swing(pattern.swing);
    }

    pub fn set_step(&mut self, voice: u8, step: u8, velocity: u8) {
        let (v, s) = (voice as usize, step as usize);
        if v < NUM_VOICES && s < MAX_STEPS {
            self.pattern.grid[v][s] = velocity.min(127);
        }
    }

    pub fn set_swing(&mut self, swing: f32) {
        self.pattern.swing = swing.clamp(0.0, 0.6);
    }

    pub fn set_length(&mut self, length_steps: u8) {
        self.pattern.length_steps = length_steps.clamp(1, MAX_STEPS as u8);
    }

    pub fn set_steps_per_bar(&mut self, steps_per_bar: u8) {
        self.pattern.steps_per_bar = steps_per_bar.clamp(1, 16);
    }

    pub fn clear(&mut self) {
        self.pattern.grid = [[0u8; MAX_STEPS]; NUM_VOICES];
    }

    /// Drop any ringing voices and forget the last step.
    pub fn reset(&mut self) {
        self.last_fired = i64::MIN;
        self.kit.silence();
    }

    /// Forget the last step without silencing anything, so the pattern
    /// re-enters cleanly on the next downbeat while hand-played pads and
    /// ringing tails carry on sounding.
    pub fn reset_step_latch(&mut self) {
        self.last_fired = i64::MIN;
    }

    #[inline]
    pub fn current_step(&self) -> u8 {
        self.current_step
    }

    pub fn set_recording(&mut self, on: bool) {
        self.recording = on;
    }

    #[inline]
    pub fn is_recording(&self) -> bool {
        self.recording
    }

    /// A pad hit played by hand. Always sounds immediately; when recording is
    /// armed it is also quantised onto the nearest step of the pattern.
    pub fn trigger_live(&mut self, voice: u8, velocity: u8, transport_running: bool) {
        let v = voice as usize;
        if v >= NUM_VOICES || velocity == 0 {
            return;
        }
        self.kit.trigger(v, velocity);

        if !self.recording || !transport_running {
            return;
        }
        // Quantise to the nearest step so a hit landing slightly late still
        // records where the player meant it.
        let len = self.pattern.length_steps.max(1) as i64;
        let nearest = self.last_step_pos.round() as i64;
        let step = nearest.rem_euclid(len) as usize;
        self.pattern.grid[v][step] = velocity.min(127);

        self.record_voice = voice;
        self.record_step = step as u8;
        self.record_velocity = velocity.min(127);
        self.record_revision = self.record_revision.wrapping_add(1);
    }

    #[inline]
    pub fn steps_per_bar(&self) -> u8 {
        self.pattern.steps_per_bar
    }

    /// `abs_beats` is the continuous musical position in beats since bar 0.
    #[inline]
    pub fn tick(&mut self, abs_beats: f64) {
        let spb = self.pattern.steps_per_bar.max(1) as f64;
        let len = self.pattern.length_steps.max(1) as i64;

        let step_pos = abs_beats * (spb / 4.0);
        self.last_step_pos = step_pos;
        let idx = step_pos.floor() as i64;
        let frac = step_pos - idx as f64;

        // Swing delays every other step by a fraction of a step.
        let delay = if idx.rem_euclid(2) == 1 {
            (self.pattern.swing as f64) * 0.5
        } else {
            0.0
        };

        if idx != self.last_fired && frac >= delay {
            self.last_fired = idx;
            let step = idx.rem_euclid(len) as usize;
            self.current_step = step as u8;
            for voice in 0..NUM_VOICES {
                let vel = self.pattern.velocity(voice, step);
                if vel > 0 {
                    self.kit.trigger(voice, vel);
                }
            }
        }
    }

    #[inline]
    pub fn render_frame(&mut self) -> (f32, f32) {
        self.kit.render_frame()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_patterns_keep_their_steps_and_get_silent_extra_voices() {
        let mut original = Pattern::default();
        original.grid[PRE_GUIRO_VOICE_COUNT - 1][7] = 92;

        for voice_count in [ORIGINAL_VOICE_COUNT, PRE_GUIRO_VOICE_COUNT] {
            let mut saved = serde_json::to_value(original).unwrap();
            saved["grid"].as_array_mut().unwrap().truncate(voice_count);

            let loaded: Pattern = serde_json::from_value(saved).unwrap();
            assert_eq!(loaded.grid[..voice_count], original.grid[..voice_count]);
            assert!(loaded.grid[voice_count..].iter().flatten().all(|&v| v == 0));
        }
    }

    #[test]
    fn extra_voices_survive_pattern_round_trip_and_sound_on_their_step() {
        for voice in ORIGINAL_VOICE_COUNT..NUM_VOICES {
            let mut seq = StepSequencer::new(48_000);
            seq.clear();
            seq.set_step(voice as u8, 1, 100);
            let saved = serde_json::to_value(seq.pattern()).unwrap();
            let loaded: Pattern = serde_json::from_value(saved).unwrap();
            seq.set_pattern(loaded);
            seq.tick(0.0);
            assert_eq!(seq.render_frame(), (0.0, 0.0));
            seq.tick(0.25);
            assert!(
                (0..128).any(|_| seq.render_frame().0.abs() > 0.01),
                "{}",
                VOICE_NAMES[voice]
            );
        }
    }

    /// The clock can hand the same step position to several consecutive
    /// frames; a step must fire exactly once per crossing.
    #[test]
    fn step_fires_once_per_crossing() {
        let mut seq = StepSequencer::new(48_000);
        seq.clear();
        seq.set_step(0, 0, 100);

        let mut fired = 0;
        // Walk slowly across the boundary into step 0.
        for i in 0..64 {
            let before = seq.last_fired;
            seq.tick(i as f64 * 0.001);
            if seq.last_fired != before {
                fired += 1;
            }
        }
        assert_eq!(fired, 1, "step 0 should latch exactly once");
    }

    /// Wrapping back to the pattern start must retrigger, not stay latched.
    #[test]
    fn pattern_wraps_and_refires() {
        let mut seq = StepSequencer::new(48_000);
        seq.set_length(16);

        let mut steps_seen = Vec::new();
        // Two full bars at 16 steps/bar = 32 crossings.
        for i in 0..(32 * 8) {
            let beats = i as f64 / 8.0 * 0.25;
            let before = seq.last_fired;
            seq.tick(beats);
            if seq.last_fired != before {
                steps_seen.push(seq.current_step());
            }
        }
        assert!(steps_seen.len() >= 30, "expected ~32 crossings");
        assert_eq!(steps_seen[0], 0);
        assert_eq!(steps_seen[16], 0, "should wrap back to step 0 after 16");
    }

    /// Swing must delay odd steps without dropping or duplicating them.
    #[test]
    fn swing_delays_odd_steps_without_losing_them() {
        let mut seq = StepSequencer::new(48_000);
        seq.set_swing(0.5);

        let mut seen = Vec::new();
        for i in 0..(16 * 64) {
            let beats = i as f64 / 64.0 * 0.25;
            let before = seq.last_fired;
            seq.tick(beats);
            if seq.last_fired != before {
                seen.push(seq.current_step());
            }
        }
        let expected: Vec<u8> = (0..16).collect();
        assert_eq!(seen, expected, "every step fires exactly once, in order");
    }

    #[test]
    fn live_hit_sounds_but_does_not_record_when_disarmed() {
        let mut seq = StepSequencer::new(48_000);
        seq.clear();
        seq.tick(0.0);
        seq.trigger_live(0, 100, true);
        assert_eq!(seq.record_revision, 0, "nothing recorded while disarmed");
        assert_eq!(seq.pattern().grid[0][0], 0);
    }

    #[test]
    fn step_record_quantises_a_late_hit_back_to_the_nearest_step() {
        let mut seq = StepSequencer::new(48_000);
        seq.clear();
        seq.set_recording(true);

        // Sit just past step 4 — a hit slightly late should land on 4, not 5.
        seq.tick(1.03);
        seq.trigger_live(1, 90, true);
        assert_eq!(seq.pattern().grid[1][4], 90);
        assert_eq!(seq.record_step, 4);
        assert_eq!(seq.record_revision, 1);

        // Just before step 8 — a hit slightly early should land on 8.
        seq.tick(1.97);
        seq.trigger_live(2, 70, true);
        assert_eq!(seq.pattern().grid[2][8], 70);
        assert_eq!(seq.record_step, 8);
    }

    #[test]
    fn step_record_ignores_hits_while_the_transport_is_stopped() {
        let mut seq = StepSequencer::new(48_000);
        seq.clear();
        seq.set_recording(true);
        seq.tick(0.0);
        seq.trigger_live(0, 100, false);
        assert_eq!(seq.record_revision, 0);
        assert_eq!(seq.pattern().grid[0][0], 0);
    }

    #[test]
    fn reset_allows_the_same_step_to_fire_again() {
        let mut seq = StepSequencer::new(48_000);
        seq.tick(0.0);
        let first = seq.last_fired;
        seq.reset();
        seq.tick(0.0);
        assert_eq!(seq.last_fired, first);
        assert_ne!(seq.last_fired, i64::MIN);
    }
}
