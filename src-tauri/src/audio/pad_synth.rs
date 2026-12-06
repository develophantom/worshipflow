use crate::audio::fx::BiquadStereo;
use crate::audio::types::SmoothedParam;
use std::f32::consts::TAU;

const NUM_PARTIALS: usize = 7;

/// Single polyphonic ambient worship pad voice bank (7 stereo detuned oscillators).
struct PadVoiceBank {
    phases_l: [f32; NUM_PARTIALS],
    phases_r: [f32; NUM_PARTIALS],
    freqs_l: [f32; NUM_PARTIALS],
    freqs_r: [f32; NUM_PARTIALS],
    gains: [f32; NUM_PARTIALS],
    gain_smooth: SmoothedParam,
    root_midi: i32,
    is_minor: bool,
}

impl PadVoiceBank {
    fn new(root_midi: i32, is_minor: bool, initial_gain: f32) -> Self {
        let mut bank = Self {
            phases_l: [0.0, 0.13, 0.27, 0.41, 0.59, 0.71, 0.83],
            phases_r: [0.05, 0.19, 0.31, 0.47, 0.61, 0.77, 0.89],
            freqs_l: [110.0; NUM_PARTIALS],
            freqs_r: [110.0; NUM_PARTIALS],
            gains: [0.28, 0.24, 0.20, 0.16, 0.11, 0.08, 0.06],
            gain_smooth: SmoothedParam::new(initial_gain),
            root_midi,
            is_minor,
        };
        bank.tune(root_midi, is_minor);
        bank
    }

    fn tune(&mut self, root_midi: i32, is_minor: bool) {
        self.root_midi = root_midi;
        self.is_minor = is_minor;

        // Keep root nicely centered in the lush C2..B2 / C3..B3 pad register (MIDI 48..=59)
        let base = 48 + root_midi.rem_euclid(12);
        let third_interval = if is_minor { 15 } else { 16 }; // Octave + minor/major 3rd

        // Voicing: Sub-Root, Root, Fifth, Octave, Color 3rd, Major 9th, High Fifth shimmer
        let intervals = [-12, 0, 7, 12, third_interval, 14, 19];
        // Subtle stereo detune in cents for wide warm analog chorus feel
        let detune_cents: [f32; NUM_PARTIALS] = [0.0, 4.5, -5.5, 6.0, -7.0, 8.0, -9.0];

        for i in 0..NUM_PARTIALS {
            let midi = (base + intervals[i]) as f32;
            let f = 440.0 * 2.0_f32.powf((midi - 69.0) / 12.0);
            let det = 2.0_f32.powf(detune_cents[i] / 1200.0);
            self.freqs_l[i] = f * det;
            self.freqs_r[i] = f / det;
        }
    }

    #[inline]
    fn is_silent(&self) -> bool {
        self.gain_smooth.value() < 1e-5 && self.gain_smooth.target() < 1e-5
    }

    #[inline]
    fn render_frame(&mut self, inv_sr: f32) -> (f32, f32) {
        let env = self.gain_smooth.next();
        if env < 1e-5 {
            return (0.0, 0.0);
        }

        let mut sum_l = 0.0f32;
        let mut sum_r = 0.0f32;

        for i in 0..NUM_PARTIALS {
            self.phases_l[i] = (self.phases_l[i] + self.freqs_l[i] * inv_sr).fract();
            self.phases_r[i] = (self.phases_r[i] + self.freqs_r[i] * inv_sr).fract();

            let (sl, sr) = if i == 0 {
                // Pure warm sine sub foundation
                ((self.phases_l[i] * TAU).sin(), (self.phases_r[i] * TAU).sin())
            } else {
                // Blend of warm triangle and soft band-gentle sawtooth
                (
                    warm_pad_wave(self.phases_l[i]),
                    warm_pad_wave(self.phases_r[i]),
                )
            };

            sum_l += sl * self.gains[i];
            sum_r += sr * self.gains[i];
        }

        // Equal-power-like smoothness via sin(env * pi/2)
        let curved = (env * std::f32::consts::FRAC_PI_2).sin();
        (sum_l * curved * 0.55, sum_r * curved * 0.55)
    }
}

#[inline]
fn warm_pad_wave(phase: f32) -> f32 {
    // Soft analog blend: 60% sine + 25% triangle + 15% gentle saw
    let sine = (phase * TAU).sin();
    let tri = 4.0 * (phase - 0.5).abs() - 1.0;
    let saw = 2.0 * phase - 1.0;
    0.60 * sine + 0.25 * tri + 0.15 * saw
}

/// Key-locked dual-voice ambient worship pad synthesizer.
///
/// Runs two overlapping polyphonic voice banks internally so changing keys
/// smoothly crossfades (Key Bridging) over 2–3 seconds with zero dead air.
pub struct PadSynth {
    sample_rate: u32,
    inv_sr: f32,
    voices: [PadVoiceBank; 2],
    active_voice: usize,
    master_enable: SmoothedParam,
    warmth: SmoothedParam,
    lfo_phase: f32,
    filter: BiquadStereo,
    filter_update_counter: u32,
}

impl PadSynth {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        let mut filter = BiquadStereo::new();
        filter.set_lowpass(1400.0, 0.72, sr as f32);

        Self {
            sample_rate: sr,
            inv_sr: 1.0 / sr as f32,
            voices: [
                PadVoiceBank::new(48, false, 1.0),
                PadVoiceBank::new(48, false, 0.0),
            ],
            active_voice: 0,
            master_enable: SmoothedParam::new(0.0),
            warmth: SmoothedParam::new(0.55),
            lfo_phase: 0.0,
            filter,
            filter_update_counter: 0,
        }
    }

    pub fn set_enabled(&mut self, enabled: bool, ramp_secs: f32) {
        let target = if enabled { 1.0 } else { 0.0 };
        self.master_enable
            .set_target(target, ramp_secs.max(0.05), self.sample_rate);
    }

    #[inline]
    pub fn is_enabled(&self) -> bool {
        self.master_enable.target() > 0.5
    }

    /// Transitions to a new musical key using dual-voice equal-power Key Bridging.
    pub fn set_key(&mut self, root_midi: i32, is_minor: bool, bridge_secs: f32) {
        let current = &self.voices[self.active_voice];
        if current.root_midi.rem_euclid(12) == root_midi.rem_euclid(12)
            && current.is_minor == is_minor
        {
            return;
        }

        let fade = bridge_secs.clamp(0.15, 8.0);
        let next_idx = 1 - self.active_voice;

        // Fade out outgoing voice bank
        self.voices[self.active_voice]
            .gain_smooth
            .set_target(0.0, fade, self.sample_rate);

        // Retune and fade in incoming voice bank
        self.voices[next_idx].tune(root_midi, is_minor);
        self.voices[next_idx].gain_smooth.set_immediate(0.0);
        self.voices[next_idx]
            .gain_smooth
            .set_target(1.0, fade, self.sample_rate);

        self.active_voice = next_idx;
    }

    pub fn set_warmth(&mut self, warmth: f32) {
        self.warmth
            .set_target(warmth.clamp(0.0, 1.0), 0.15, self.sample_rate);
    }

    #[inline]
    pub fn render_frame(&mut self) -> (f32, f32) {
        let master = self.master_enable.next();
        let warmth = self.warmth.next();

        if master < 1e-5 {
            return (0.0, 0.0);
        }

        // Slow breathing LFO (0.11 Hz) gently opens/closes the pad filter
        self.lfo_phase = (self.lfo_phase + 0.11 * self.inv_sr).fract();
        self.filter_update_counter = self.filter_update_counter.wrapping_add(1);
        if self.filter_update_counter & 63 == 0 {
            let lfo = 0.5 + 0.5 * (self.lfo_phase * TAU).sin();
            // Warmth 0..1 maps base cutoff 420 Hz -> 2600 Hz, plus gentle LFO breathing
            let base_hz = 420.0 * (2600.0_f32 / 420.0).powf(warmth);
            let cutoff = (base_hz * (0.85 + 0.30 * lfo)).clamp(240.0, 4800.0);
            self.filter.set_lowpass(cutoff, 0.75, self.sample_rate as f32);
        }

        let (mut l, mut r) = (0.0f32, 0.0f32);
        if !self.voices[0].is_silent() {
            let (vl, vr) = self.voices[0].render_frame(self.inv_sr);
            l += vl;
            r += vr;
        }
        if !self.voices[1].is_silent() {
            let (vl, vr) = self.voices[1].render_frame(self.inv_sr);
            l += vl;
            r += vr;
        }

        let (fl, fr) = self.filter.process(l, r);
        (fl * master, fr * master)
    }
}
