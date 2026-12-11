//! Prototype step sequencer for Layer 2 (Percussion Lift).
//!
//! Runs off the engine's master beat clock rather than off incoming MIDI, so
//! timing is sample-accurate instead of bound to USB MIDI jitter. Drum voices
//! are synthesised in the same procedural style as `oneshot.rs` — zero
//! allocations, safe for the real-time audio callback.

use crate::audio::fx::BiquadStereo;
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

pub const MAX_STEPS: usize = 32;
pub const NUM_VOICES: usize = 6;

/// Voice order is fixed and mirrored in the UI.
/// 0 Kick · 1 Snare · 2 Closed hat · 3 Open hat · 4 Clap · 5 Tom
pub const VOICE_NAMES: [&str; NUM_VOICES] = ["Kick", "Snare", "Hat", "Open Hat", "Clap", "Tom"];

/// A pattern grid. Velocities are 0 (step off) to 127.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Pattern {
    pub steps_per_bar: u8,
    pub length_steps: u8,
    /// 0.0..=0.6 — delays odd-numbered steps by this fraction of a step.
    pub swing: f32,
    pub grid: [[u8; MAX_STEPS]; NUM_VOICES],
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
                let click = if t < 0.004 { (1.0 - t / 0.004) * 0.5 } else { 0.0 };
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
