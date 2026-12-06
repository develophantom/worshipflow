use crate::audio::types::SmoothedParam;
use std::f32::consts::TAU;

/// Stereo Direct Form II Transposed Biquad Filter (zero allocations).
#[derive(Debug, Clone, Copy)]
pub struct BiquadStereo {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1_l: f32,
    z2_l: f32,
    z1_r: f32,
    z2_r: f32,
}

impl Default for BiquadStereo {
    fn default() -> Self {
        Self::new()
    }
}

impl BiquadStereo {
    pub const fn new() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    pub fn set_lowpass(&mut self, cutoff_hz: f32, q: f32, sample_rate: f32) {
        let fc = cutoff_hz.clamp(40.0, sample_rate * 0.46);
        let w0 = TAU * fc / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q.max(0.1));
        let a0 = 1.0 + alpha;
        self.b0 = ((1.0 - cos_w0) * 0.5) / a0;
        self.b1 = (1.0 - cos_w0) / a0;
        self.b2 = ((1.0 - cos_w0) * 0.5) / a0;
        self.a1 = (-2.0 * cos_w0) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    pub fn set_low_shelf(&mut self, freq_hz: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * freq_hz.clamp(20.0, sample_rate * 0.45) / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * std::f32::consts::SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) / a0;
        self.b1 = (2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0)) / a0;
        self.b2 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) / a0;
        self.a1 = (-2.0 * ((a - 1.0) + (a + 1.0) * cos_w0)) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha) / a0;
    }

    pub fn set_peaking(&mut self, freq_hz: f32, q: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * freq_hz.clamp(40.0, sample_rate * 0.45) / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q.max(0.1));

        let a0 = 1.0 + alpha / a;
        self.b0 = (1.0 + alpha * a) / a0;
        self.b1 = (-2.0 * cos_w0) / a0;
        self.b2 = (1.0 - alpha * a) / a0;
        self.a1 = (-2.0 * cos_w0) / a0;
        self.a2 = (1.0 - alpha / a) / a0;
    }

    pub fn set_high_shelf(&mut self, freq_hz: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * freq_hz.clamp(100.0, sample_rate * 0.45) / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * std::f32::consts::SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) / a0;
        self.b1 = (-2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0)) / a0;
        self.b2 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) / a0;
        self.a1 = (2.0 * ((a - 1.0) - (a + 1.0) * cos_w0)) / a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha) / a0;
    }

    #[inline]
    pub fn process(&mut self, l: f32, r: f32) -> (f32, f32) {
        let out_l = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * out_l + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * out_l;

        let out_r = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * out_r + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * out_r;

        (out_l, out_r)
    }
}

/// Master 3-Band EQ (Low Shelf 110 Hz, Mid Peak 1.1 kHz, High Shelf 6.5 kHz).
pub struct ThreeBandEq {
    sample_rate: f32,
    low: BiquadStereo,
    mid: BiquadStereo,
    high: BiquadStereo,
}

impl ThreeBandEq {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let mut eq = Self {
            sample_rate: sr,
            low: BiquadStereo::new(),
            mid: BiquadStereo::new(),
            high: BiquadStereo::new(),
        };
        eq.set_bands(0.0, 0.0, 0.0);
        eq
    }

    pub fn set_bands(&mut self, low_db: f32, mid_db: f32, high_db: f32) {
        self.low
            .set_low_shelf(110.0, low_db.clamp(-12.0, 12.0), self.sample_rate);
        self.mid
            .set_peaking(1100.0, 0.85, mid_db.clamp(-12.0, 12.0), self.sample_rate);
        self.high
            .set_high_shelf(6500.0, high_db.clamp(-12.0, 12.0), self.sample_rate);
    }

    #[inline]
    pub fn process(&mut self, l: f32, r: f32) -> (f32, f32) {
        let (l, r) = self.low.process(l, r);
        let (l, r) = self.mid.process(l, r);
        self.high.process(l, r)
    }
}

/// Bass-preserving Center Vocal Attenuator.
///
/// Splits the stereo signal at ~180 Hz so kick & bass stay centered and punchy,
/// while reducing center-panned mid/high vocals according to `amount` (0.0..=1.0).
pub struct VocalAttenuator {
    sample_rate: u32,
    low_split: BiquadStereo,
    amount: SmoothedParam,
}

impl VocalAttenuator {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        let mut low_split = BiquadStereo::new();
        low_split.set_lowpass(180.0, 0.707, sr as f32);
        Self {
            sample_rate: sr,
            low_split,
            amount: SmoothedParam::new(0.0),
        }
    }

    pub fn set_amount(&mut self, amount: f32) {
        self.amount
            .set_target(amount.clamp(0.0, 1.0), 0.04, self.sample_rate);
    }

    #[inline]
    pub fn process(&mut self, l: f32, r: f32) -> (f32, f32) {
        let amt = self.amount.next();
        if amt <= 1e-4 {
            // Keep filter state warm without extra M/S math
            let _ = self.low_split.process(l, r);
            return (l, r);
        }

        let (low_l, low_r) = self.low_split.process(l, r);
        let hi_l = l - low_l;
        let hi_r = r - low_r;

        // Mid/Side decomposition on frequencies > 180 Hz
        let mid = 0.5 * (hi_l + hi_r);
        let side = 0.5 * (hi_l - hi_r);

        // Attenuate center vocals up to 88% while mildly lifting stereo ambience
        let mid_gain = 1.0 - amt * 0.88;
        let side_gain = 1.0 + amt * 0.25;
        let out_hi_l = mid * mid_gain + side * side_gain;
        let out_hi_r = mid * mid_gain - side * side_gain;

        (low_l + out_hi_l, low_r + out_hi_r)
    }
}

/// 4-Line Feedback Delay Network (FDN) with Hadamard Matrix & Octave Shimmer.
/// All delay buffers are pre-allocated at startup — zero real-time allocations.
pub struct ShimmerReverb {
    lines: [Vec<f32>; 4],
    pos: [usize; 4],
    lp_state: [f32; 4],
    // Dual-tap granular octave-up (+12 st) pitch shifter buffer
    shimmer_buf: Vec<f32>,
    shimmer_write: usize,
    shimmer_phase: f32,
    damp_coeff: f32,
    feedback: f32,
    shimmer_mix: f32,
}

impl ShimmerReverb {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        // Mutually prime-ish delay lengths around 37 ms, 53 ms, 71 ms, 89 ms
        let lens = [
            ((0.0373 * sr) as usize).max(64),
            ((0.0529 * sr) as usize).max(64),
            ((0.0713 * sr) as usize).max(64),
            ((0.0897 * sr) as usize).max(64),
        ];
        let shimmer_len = ((0.065 * sr) as usize).max(256);

        Self {
            lines: [
                vec![0.0; lens[0]],
                vec![0.0; lens[1]],
                vec![0.0; lens[2]],
                vec![0.0; lens[3]],
            ],
            pos: [0; 4],
            lp_state: [0.0; 4],
            shimmer_buf: vec![0.0; shimmer_len],
            shimmer_write: 0,
            shimmer_phase: 0.0,
            damp_coeff: 0.35,
            feedback: 0.82,
            shimmer_mix: 0.26,
        }
    }

    #[inline]
    pub fn process(&mut self, in_l: f32, in_r: f32) -> (f32, f32) {
        let mut d = [0.0f32; 4];
        for i in 0..4 {
            let raw = self.lines[i][self.pos[i]];
            // One-pole low-pass damping for warm worship hall tail
            self.lp_state[i] += self.damp_coeff * (raw - self.lp_state[i]);
            d[i] = self.lp_state[i];
        }

        // Feed mono sum into octave-up granular shimmer buffer
        let mono_tail = 0.25 * (d[0] + d[1] + d[2] + d[3]);
        let shimmer = self.process_octave_shimmer(mono_tail);

        // Orthogonal 4x4 Hadamard feedback mixing matrix (factor 0.5 preserves energy)
        let h0 = 0.5 * (d[0] + d[1] + d[2] + d[3]);
        let h1 = 0.5 * (d[0] - d[1] + d[2] - d[3]);
        let h2 = 0.5 * (d[0] + d[1] - d[2] - d[3]);
        let h3 = 0.5 * (d[0] - d[1] - d[2] + d[3]);
        let mixed = [h0, h1, h2, h3];

        let inputs = [in_l, in_r, in_l * 0.7 + in_r * 0.3, in_r * 0.7 + in_l * 0.3];

        for i in 0..4 {
            let fb = mixed[i] * self.feedback + shimmer * self.shimmer_mix * 0.5;
            // Soft prevent runaway feedback
            self.lines[i][self.pos[i]] = (inputs[i] * 0.45 + fb).clamp(-2.0, 2.0);
            self.pos[i] += 1;
            if self.pos[i] >= self.lines[i].len() {
                self.pos[i] = 0;
            }
        }

        let out_l = 0.55 * (d[0] + d[2] + shimmer * 0.35);
        let out_r = 0.55 * (d[1] + d[3] - shimmer * 0.35);
        (out_l, out_r)
    }

    #[inline]
    fn process_octave_shimmer(&mut self, input: f32) -> f32 {
        let len = self.shimmer_buf.len();
        self.shimmer_buf[self.shimmer_write] = input;

        // Advance phase so read pointer runs at 2x speed (+12 semitones) using 2 Hann-windowed taps
        let step = 1.0 / len as f32;
        self.shimmer_phase = (self.shimmer_phase + step).fract();

        let p1 = self.shimmer_phase;
        let p2 = (self.shimmer_phase + 0.5).fract();

        let s1 = self.read_shimmer_tap(p1);
        let s2 = self.read_shimmer_tap(p2);

        // Dual Hann window sum = 1.0 everywhere
        let w1 = 0.5 - 0.5 * (TAU * p1).cos();
        let w2 = 0.5 - 0.5 * (TAU * p2).cos();

        self.shimmer_write += 1;
        if self.shimmer_write >= len {
            self.shimmer_write = 0;
        }

        s1 * w1 + s2 * w2
    }

    #[inline]
    fn read_shimmer_tap(&self, phase: f32) -> f32 {
        let len = self.shimmer_buf.len() as f32;
        // Reading backwards by `phase * len` while write advances by 1 => net 2x playback rate?
        // Wait: if delay shrinks at rate 1 sample/sample, playback rate = 2.0x (+1 octave)!
        let delay = (1.0 - phase) * (len - 2.0) + 1.0;
        let mut rpos = self.shimmer_write as f32 - delay;
        if rpos < 0.0 {
            rpos += len;
        }
        let i0 = (rpos as usize) % self.shimmer_buf.len();
        let i1 = (i0 + 1) % self.shimmer_buf.len();
        let frac = rpos - rpos.floor();
        self.shimmer_buf[i0] + (self.shimmer_buf[i1] - self.shimmer_buf[i0]) * frac
    }
}
