use crate::audio::fx::BiquadStereo;
use std::f32::consts::TAU;

/// Real-time procedural worship transition FX pool (zero allocations).
///
/// IDs:
/// - 0: Cymbal Swell
/// - 1: Sub Drop
/// - 2: Wind Chimes
/// - 3: Breath Riser
pub struct OneShotPool {
    sample_rate: f32,
    inv_sr: f32,
    rng_state: u32,

    // 0: Cymbal Swell
    swell_active: bool,
    swell_time: f32,
    swell_filter: BiquadStereo,

    // 1: Sub Drop
    sub_active: bool,
    sub_time: f32,
    sub_phase: f32,

    // 2: Wind Chimes (6 staggered bell partials)
    chimes_active: bool,
    chimes_time: f32,
    chimes_phases: [f32; 6],

    // 3: Breath Riser
    riser_active: bool,
    riser_time: f32,
    riser_filter: BiquadStereo,
}

impl OneShotPool {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let mut swell_filter = BiquadStereo::new();
        swell_filter.set_lowpass(4200.0, 1.2, sr);
        let mut riser_filter = BiquadStereo::new();
        riser_filter.set_lowpass(800.0, 2.2, sr);

        Self {
            sample_rate: sr,
            inv_sr: 1.0 / sr,
            rng_state: 0x1234_5678,
            swell_active: false,
            swell_time: 0.0,
            swell_filter,
            sub_active: false,
            sub_time: 0.0,
            sub_phase: 0.0,
            chimes_active: false,
            chimes_time: 0.0,
            chimes_phases: [0.0; 6],
            riser_active: false,
            riser_time: 0.0,
            riser_filter,
        }
    }

    pub fn trigger(&mut self, id: u8) {
        match id {
            0 => {
                self.swell_active = true;
                self.swell_time = 0.0;
            }
            1 => {
                self.sub_active = true;
                self.sub_time = 0.0;
                self.sub_phase = 0.0;
            }
            2 => {
                self.chimes_active = true;
                self.chimes_time = 0.0;
                self.chimes_phases = [0.0; 6];
            }
            3 => {
                self.riser_active = true;
                self.riser_time = 0.0;
            }
            _ => {}
        }
    }

    #[inline]
    fn next_noise(&mut self) -> f32 {
        // Xorshift32 fast deterministic PRNG (zero allocations)
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }

    #[inline]
    pub fn render_frame(&mut self) -> (f32, f32) {
        let mut out_l = 0.0f32;
        let mut out_r = 0.0f32;

        // 0: Cymbal Swell (2.6s crescendo + 2.2s shimmer decay)
        if self.swell_active {
            let t = self.swell_time;
            let peak_t = 2.6;
            let total_t = 4.8;
            if t >= total_t {
                self.swell_active = false;
            } else {
                let env = if t < peak_t {
                    (t / peak_t).powf(2.6)
                } else {
                    (-3.2 * (t - peak_t)).exp()
                };
                let n_l = self.next_noise();
                let n_r = self.next_noise();
                let (fl, fr) = self.swell_filter.process(n_l, n_r);
                // High-pass shimmer sparkle by subtracting low-passed noise
                let hi_l = (n_l - fl * 0.65) * env * 0.28;
                let hi_r = (n_r - fr * 0.65) * env * 0.28;
                out_l += hi_l;
                out_r += hi_r;
                self.swell_time += self.inv_sr;
            }
        }

        // 1: Sub Drop (92 Hz -> 32 Hz exponential pitch drop over 1.8s)
        if self.sub_active {
            let t = self.sub_time;
            if t >= 2.1 {
                self.sub_active = false;
            } else {
                let freq = 32.0 + 60.0 * (-2.6 * t).exp();
                self.sub_phase = (self.sub_phase + freq * self.inv_sr).fract();
                let attack = (t / 0.012).min(1.0);
                let decay = (-1.7 * t).exp();
                let s = ((self.sub_phase * TAU).sin() * 1.15).tanh() * attack * decay * 0.58;
                out_l += s;
                out_r += s;
                self.sub_time += self.inv_sr;
            }
        }

        // 2: Wind Chimes (staggered sparkly pentatonic chime bells)
        if self.chimes_active {
            const FREQS: [f32; 6] = [1046.5, 1174.7, 1318.5, 1568.0, 1760.0, 2093.0];
            const DELAYS: [f32; 6] = [0.0, 0.08, 0.17, 0.26, 0.36, 0.48];
            const PANS: [f32; 6] = [0.2, 0.8, 0.35, 0.65, 0.25, 0.75];

            let t = self.chimes_time;
            if t >= 3.2 {
                self.chimes_active = false;
            } else {
                for i in 0..6 {
                    if t >= DELAYS[i] {
                        let local_t = t - DELAYS[i];
                        let env = (local_t / 0.005).min(1.0) * (-2.4 * local_t).exp();
                        self.chimes_phases[i] =
                            (self.chimes_phases[i] + FREQS[i] * self.inv_sr).fract();
                        let bell = (self.chimes_phases[i] * TAU).sin()
                            + 0.35 * (self.chimes_phases[i] * TAU * 2.76).sin() * (-5.0 * local_t).exp();
                        let s = bell * env * 0.10;
                        out_l += s * (1.0 - PANS[i]);
                        out_r += s * PANS[i];
                    }
                }
                self.chimes_time += self.inv_sr;
            }
        }

        // 3: Breath Riser (3.2s airy filter-swept stereo swell)
        if self.riser_active {
            let t = self.riser_time;
            let rise_t = 3.0;
            if t >= 3.8 {
                self.riser_active = false;
            } else {
                let norm = (t / rise_t).min(1.0);
                let env = if t < rise_t {
                    norm.powf(2.0)
                } else {
                    (-6.0 * (t - rise_t)).exp()
                };
                // Update sweep cutoff every ~64 samples cheaply via integer check
                let tick = (t * self.sample_rate) as u32;
                if tick & 63 == 0 {
                    let cutoff = 320.0 * (4600.0_f32 / 320.0).powf(norm);
                    self.riser_filter.set_lowpass(cutoff, 2.4, self.sample_rate);
                }
                let nl = self.next_noise();
                let nr = self.next_noise();
                let (fl, fr) = self.riser_filter.process(nl, nr);
                out_l += fl * env * 0.32;
                out_r += fr * env * 0.32;
                self.riser_time += self.inv_sr;
            }
        }

        (out_l, out_r)
    }
}
