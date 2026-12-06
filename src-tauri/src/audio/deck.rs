use crate::audio::types::{AudioClip, LoopRegion};
use signalsmith_stretch::Stretch;
use std::sync::Arc;

// 512-frame chunks align 1:1 with the CoreAudio callback and eliminate
// per-chunk stretch ratio jitter that caused subtle pitch/tempo warble.
const CHUNK_OUT_FRAMES: usize = 512;
const MAX_IN_FRAMES: usize = 1536;
const MAX_PREROLL_FRAMES: usize = 8192;
const LOOP_XFADE_MS: f64 = 20.0;
const MODE_XFADE_MS: f32 = 12.0;

/// Real-time stereo deck with studio-grade Signalsmith Stretch time/pitch DSP,
/// 8 kHz tonality limiting, optional vocal formant preservation, click-free 20 ms
/// equal-power A–B loop crossfading, real-time 4-point Hermite cubic sample-rate
/// conversion (eliminating multi-second offline resampling), and zero-overhead
/// bypass at unity speed/pitch.
///
/// All scratch buffers are pre-allocated in `Deck::new`; zero heap allocations
/// occur during `render_frame` or `set_clip`.
pub struct Deck {
    sample_rate: u32,
    clip: Option<Arc<AudioClip>>,
    stretch: Stretch,

    /// Source read cursor in clip's native frames (floating-point for exact rate conversion)
    source_pos: f64,
    /// Displayed playhead in clip's native frames
    playhead_frames: f64,
    tempo_ratio: f32,
    pitch_semitones: f32,
    preserve_formants: bool,
    loop_region: LoopRegion,
    /// If true, always wraps at end-of-clip when loop_region is disabled (e.g. Percussion loop)
    auto_loop_full: bool,

    // Bypass / Stretch transition state (zero-click 12 ms crossfade)
    using_stretch: bool,
    mode_xfade_remaining: u32,
    mode_xfade_total: u32,
    last_out: (f32, f32),

    // Pre-allocated scratch buffers (interleaved stereo: 2 * frames)
    in_buf: Vec<f32>,
    out_buf: Vec<f32>,
    preroll_buf: Vec<f32>,
    flush_out_buf: Vec<f32>,
    out_read_frame: usize,
    out_valid_frames: usize,
    in_frac_acc: f64,

    // Exact loop-wrap & per-frame stretched playhead tracking
    loop_wrapped: bool,
    chunk_playhead_start: f64,
    chunk_playhead_step: f64,
    chunk_wrap_out_frame: Option<usize>,
    /// True when pre-cued cleanly at `loop_anchor_sec()` and ready for zero-spike instant playback.
    cued_at_loop_start: bool,
}

impl Deck {
    pub fn new(sample_rate: u32, auto_loop_full: bool) -> Self {
        let sr = sample_rate.max(8000);
        let mut stretch = Stretch::preset_default(2, sr);
        stretch.set_formant_factor_semitones(0.0, true);
        let mode_xfade_total = ((MODE_XFADE_MS * 0.001) * sr as f32).round().max(1.0) as u32;

        Self {
            sample_rate: sr,
            clip: None,
            stretch,
            source_pos: 0.0,
            playhead_frames: 0.0,
            tempo_ratio: 1.0,
            pitch_semitones: 0.0,
            preserve_formants: true,
            loop_region: LoopRegion::default(),
            auto_loop_full,
            using_stretch: false,
            mode_xfade_remaining: 0,
            mode_xfade_total,
            last_out: (0.0, 0.0),
            in_buf: vec![0.0; MAX_IN_FRAMES * 2],
            out_buf: vec![0.0; CHUNK_OUT_FRAMES * 2],
            preroll_buf: vec![0.0; MAX_PREROLL_FRAMES * 2],
            flush_out_buf: vec![0.0; CHUNK_OUT_FRAMES * 2],
            out_read_frame: 0,
            out_valid_frames: 0,
            in_frac_acc: 0.0,
            loop_wrapped: false,
            chunk_playhead_start: 0.0,
            chunk_playhead_step: 0.0,
            chunk_wrap_out_frame: None,
            cued_at_loop_start: false,
        }
    }

    #[inline]
    fn clip_rate(&self) -> f64 {
        self.clip
            .as_ref()
            .map(|c| c.sample_rate.max(8000) as f64)
            .unwrap_or(self.sample_rate as f64)
    }

    /// Source frames consumed per 1 hardware-rate frame (e.g. 44100 / 48000 = 0.91875).
    #[inline]
    fn rate_scale(&self) -> f64 {
        self.clip_rate() / self.sample_rate as f64
    }

    #[inline]
    fn tonality_limit(&self) -> Option<f32> {
        Some((8000.0 / self.sample_rate as f32).min(0.45))
    }

    fn apply_stretch_params(&mut self) {
        let tonality = self.tonality_limit();
        self.stretch
            .set_transpose_factor_semitones(self.pitch_semitones, tonality);
        self.stretch
            .set_formant_factor_semitones(0.0, self.preserve_formants);
    }

    #[inline]
    fn needs_stretch(&self) -> bool {
        (self.tempo_ratio - 1.0).abs() >= 1e-4 || self.pitch_semitones.abs() >= 1e-3
    }

    fn update_stretch_mode(&mut self) {
        let want = self.needs_stretch();
        if want != self.using_stretch {
            self.using_stretch = want;
            self.out_read_frame = 0;
            self.out_valid_frames = 0;
            self.in_frac_acc = 0.0;
            self.chunk_wrap_out_frame = None;
            self.cued_at_loop_start = false;
            self.mode_xfade_remaining = self.mode_xfade_total;
            if want {
                // Keep audible playhead continuous when entering stretch mode
                self.source_pos = self.playhead_frames;
                self.stretch.reset();
                self.apply_stretch_params();
                self.prime_preroll();
            } else {
                // Keep audible playhead continuous when returning to bypass mode
                self.source_pos = self.playhead_frames;
            }
        }
    }

    /// Swaps the active audio clip and returns the previous clip so the caller
    /// can push it to the non-realtime GC ring buffer (avoiding Drop on audio thread).
    pub fn set_clip(&mut self, clip: Option<Arc<AudioClip>>) -> Option<Arc<AudioClip>> {
        let old = self.clip.take();
        self.clip = clip;
        self.source_pos = 0.0;
        self.playhead_frames = 0.0;
        self.out_read_frame = 0;
        self.out_valid_frames = 0;
        self.in_frac_acc = 0.0;
        self.loop_wrapped = false;
        self.chunk_playhead_start = 0.0;
        self.chunk_playhead_step = 0.0;
        self.chunk_wrap_out_frame = None;
        self.cued_at_loop_start = false;
        self.mode_xfade_remaining = 0;
        self.last_out = (0.0, 0.0);
        self.using_stretch = self.needs_stretch();
        if self.using_stretch {
            self.stretch.reset();
            self.apply_stretch_params();
            self.prime_preroll();
        }
        old
    }

    #[inline]
    pub fn has_clip(&self) -> bool {
        self.clip.as_ref().is_some_and(|c| !c.is_empty())
    }

    #[inline]
    pub fn base_bpm(&self) -> f32 {
        self.clip.as_ref().map(|c| c.base_bpm).unwrap_or(120.0)
    }

    #[inline]
    pub fn duration_sec(&self) -> f64 {
        self.clip.as_ref().map(|c| c.duration_sec()).unwrap_or(0.0)
    }

    #[inline]
    pub fn position_sec(&self) -> f64 {
        self.playhead_frames / self.clip_rate()
    }

    pub fn set_tempo_ratio(&mut self, ratio: f32) {
        let clamped = ratio.clamp(0.25, 2.5);
        if (clamped - self.tempo_ratio).abs() > 1e-5 {
            self.tempo_ratio = clamped;
            self.cued_at_loop_start = false;
            self.update_stretch_mode();
        }
    }

    pub fn set_pitch_semitones(&mut self, semitones: f32) {
        let clamped = semitones.clamp(-12.0, 12.0);
        if (clamped - self.pitch_semitones).abs() > 1e-4 {
            self.pitch_semitones = clamped;
            if self.using_stretch {
                self.apply_stretch_params();
            }
            self.update_stretch_mode();
        }
    }

    pub fn set_preserve_formants(&mut self, preserve: bool) {
        if preserve != self.preserve_formants {
            self.preserve_formants = preserve;
            self.stretch.set_formant_factor_semitones(0.0, preserve);
        }
    }

    pub fn set_loop(&mut self, region: LoopRegion) {
        self.loop_region = region;
        self.cued_at_loop_start = false;
    }

    /// Returns the bar-grid anchor in source clip seconds: `loop_region.a_sec`
    /// when an A–B loop is active and valid, otherwise `0.0`.
    #[inline]
    pub fn loop_anchor_sec(&self) -> f64 {
        let Some(clip) = self.clip.as_ref() else {
            return if self.loop_region.enabled && self.loop_region.b_sec > self.loop_region.a_sec + 0.05 {
                self.loop_region.a_sec.max(0.0)
            } else {
                0.0
            };
        };
        let clip_sr = clip.sample_rate.max(8000) as f64;
        let (active, loop_a, _) = self.effective_loop_bounds(clip.len(), clip_sr);
        if active {
            loop_a / clip_sr
        } else {
            0.0
        }
    }

    /// Returns active `(a_sec, b_sec)` loop bounds in source seconds if looping is active.
    #[inline]
    pub fn active_loop_bounds_sec(&self) -> Option<(f64, f64)> {
        let clip = self.clip.as_ref()?;
        let clip_sr = clip.sample_rate.max(8000) as f64;
        let (active, loop_a, loop_b) = self.effective_loop_bounds(clip.len(), clip_sr);
        if active {
            Some((loop_a / clip_sr, loop_b / clip_sr))
        } else {
            None
        }
    }

    /// Consumes and returns `true` on the exact frame where playback wrapped back to `loop_a`.
    #[inline]
    pub fn take_loop_wrapped(&mut self) -> bool {
        std::mem::replace(&mut self.loop_wrapped, false)
    }

    /// True if this standby deck is already pre-cued & pre-warmed at `loop_anchor_sec()`.
    #[inline]
    pub fn is_cued_at_loop_start(&self) -> bool {
        self.cued_at_loop_start
    }

    pub fn seek_sec(&mut self, sec: f64) {
        self.seek_internal(sec, true, false);
    }

    /// Pre-cues a standby deck at `sec` without fading from stale `last_out`, and
    /// pre-fills the first stretched output chunk so switching on a downbeat incurs
    /// zero FFT spike, zero silence, and zero latency.
    pub fn cue_sec_silent(&mut self, sec: f64, at_loop_start: bool) {
        self.seek_internal(sec, false, true);
        self.cued_at_loop_start = at_loop_start;
    }

    fn seek_internal(&mut self, sec: f64, xfade_from_last: bool, prefill_chunk: bool) {
        let Some(clip) = &self.clip else {
            self.source_pos = 0.0;
            self.playhead_frames = 0.0;
            self.loop_wrapped = false;
            self.chunk_wrap_out_frame = None;
            self.cued_at_loop_start = false;
            return;
        };
        let clip_sr = clip.sample_rate.max(8000) as f64;
        let max_frame = clip.len().saturating_sub(1) as f64;
        let frame = (sec.max(0.0) * clip_sr).min(max_frame);
        self.source_pos = frame;
        self.playhead_frames = frame;
        self.out_read_frame = 0;
        self.out_valid_frames = 0;
        self.in_frac_acc = 0.0;
        self.loop_wrapped = false;
        self.chunk_playhead_start = frame;
        self.chunk_playhead_step = 0.0;
        self.chunk_wrap_out_frame = None;
        self.cued_at_loop_start = false;
        if xfade_from_last && self.last_out.0.abs().max(self.last_out.1.abs()) > 1e-4 {
            self.mode_xfade_remaining = (self.mode_xfade_total / 2).max(1);
        } else {
            self.last_out = (0.0, 0.0);
            self.mode_xfade_remaining = 0;
        }
        if self.using_stretch {
            self.stretch.reset();
            self.apply_stretch_params();
            self.prime_preroll();
            if prefill_chunk {
                self.refill_chunk();
                self.playhead_frames = frame;
            }
        }
    }

    /// Pre-rolls Signalsmith Stretch with preceding audio leading up to `self.source_pos`
    /// and flushes `output_latency()` frames so the very next `process()` call outputs
    /// full-level audio aligned directly to `self.playhead_frames` with zero silence
    /// and zero latency skew against unstretched decks or the master beat clock.
    fn prime_preroll(&mut self) {
        let Some(clip) = self.clip.as_ref() else {
            return;
        };
        let clip_len = clip.len();
        if clip_len == 0 {
            return;
        }
        let clip_sr = clip.sample_rate.max(8000) as f64;
        let step = clip_sr / self.sample_rate as f64;
        let (loop_active, loop_a, loop_b) = self.effective_loop_bounds(clip_len, clip_sr);
        let loop_len = (loop_b - loop_a).max(1.0);
        let xfade_frames = ((LOOP_XFADE_MS * 0.001) * clip_sr)
            .round()
            .min(((loop_b - loop_a) * 0.4).max(1.0));

        // 1. Feed preceding pre-roll audio ending right at `target_pos` into `stretch.seek()`
        let target_pos = self.source_pos;
        let pre_frames = (self.stretch.input_latency() + self.stretch.output_latency())
            .max(512)
            .min(MAX_PREROLL_FRAMES);

        for i in 0..pre_frames {
            let frames_back = (pre_frames - i) as f64;
            let raw_pos = target_pos - frames_back * step;
            let (l, r) = if loop_active && loop_len > 1.0 {
                let wrapped = loop_a + (raw_pos - loop_a).rem_euclid(loop_len);
                sample_with_loop_crossfade(clip, wrapped, true, loop_a, loop_b, xfade_frames)
            } else if raw_pos >= 0.0 && raw_pos < clip_len as f64 {
                read_cubic(clip, raw_pos)
            } else {
                (0.0, 0.0)
            };
            self.preroll_buf[i * 2] = l;
            self.preroll_buf[i * 2 + 1] = r;
        }
        self.stretch
            .seek(&self.preroll_buf[..pre_frames * 2], self.tempo_ratio as f64);

        // 2. Flush `output_latency()` output frames so the next output frame is `clip[target_pos]`
        //    at full level with 0 ms startup silence and 0 ms latency relative to bypass mode.
        let mut remaining_out = self.stretch.output_latency();
        let mut in_acc = 0.0f64;
        let mut pos = target_pos;
        while remaining_out > 0 {
            let out_n = remaining_out.min(CHUNK_OUT_FRAMES);
            let desired_in = out_n as f64 * self.tempo_ratio as f64 + in_acc;
            let in_n = (desired_in.floor() as usize).clamp(1, MAX_IN_FRAMES);
            in_acc = desired_in - in_n as f64;

            for i in 0..in_n {
                let (l, r) = sample_with_loop_crossfade(
                    clip,
                    pos,
                    loop_active,
                    loop_a,
                    loop_b,
                    xfade_frames,
                );
                self.in_buf[i * 2] = l;
                self.in_buf[i * 2 + 1] = r;
                let (next_pos, _) =
                    advance_and_wrap(pos, step, clip_len, loop_active, loop_a, loop_b);
                pos = next_pos;
            }
            self.stretch.process(
                &self.in_buf[..in_n * 2],
                &mut self.flush_out_buf[..out_n * 2],
            );
            remaining_out -= out_n;
        }
        self.source_pos = pos;
        self.in_frac_acc = in_acc;
        self.playhead_frames = target_pos.min(clip_len as f64);
    }

    /// Renders a single stereo output frame `(left, right)` at hardware sample rate.
    /// Fast-paths directly without STFT when tempo == 100% and pitch == 0.00 st.
    #[inline]
    pub fn render_frame(&mut self) -> (f32, f32) {
        let Some(clip) = self.clip.as_ref() else {
            return (0.0, 0.0);
        };
        let clip_len = clip.len();
        if clip_len == 0 {
            return (0.0, 0.0);
        }
        let clip_sr = clip.sample_rate.max(8000) as f64;
        self.cued_at_loop_start = false;

        let (raw_l, raw_r) = if !self.using_stretch {
            let step = clip_sr / self.sample_rate as f64;
            let (loop_active, loop_a, loop_b) = self.effective_loop_bounds(clip_len, clip_sr);
            let xfade_frames = ((LOOP_XFADE_MS * 0.001) * clip_sr)
                .round()
                .min(((loop_b - loop_a) * 0.4).max(1.0));

            let sample = sample_with_loop_crossfade(
                clip,
                self.source_pos,
                loop_active,
                loop_a,
                loop_b,
                xfade_frames,
            );

            let (next_pos, wrapped) =
                advance_and_wrap(self.source_pos, step, clip_len, loop_active, loop_a, loop_b);
            self.source_pos = next_pos;
            if wrapped {
                self.loop_wrapped = true;
            }
            self.playhead_frames = self.source_pos.min(clip_len as f64);
            sample
        } else {
            if self.out_read_frame >= self.out_valid_frames {
                self.refill_chunk();
            }

            if self.out_read_frame < self.out_valid_frames {
                let idx = self.out_read_frame * 2;
                let l = self.out_buf[idx];
                let r = self.out_buf[idx + 1];

                let (loop_active, loop_a, loop_b) = self.effective_loop_bounds(clip_len, clip_sr);
                let (next_ph, ph_wrapped) = advance_and_wrap(
                    self.playhead_frames,
                    self.chunk_playhead_step,
                    clip_len,
                    loop_active,
                    loop_a,
                    loop_b,
                );
                self.playhead_frames = next_ph.min(clip_len as f64);
                if ph_wrapped {
                    self.loop_wrapped = true;
                }

                self.out_read_frame += 1;
                (l, r)
            } else {
                (0.0, 0.0)
            }
        };

        let out = if self.mode_xfade_remaining > 0 {
            let t = 1.0 - (self.mode_xfade_remaining as f32 / self.mode_xfade_total as f32);
            self.mode_xfade_remaining -= 1;
            (
                self.last_out.0 + (raw_l - self.last_out.0) * t,
                self.last_out.1 + (raw_r - self.last_out.1) * t,
            )
        } else {
            (raw_l, raw_r)
        };

        self.last_out = out;
        out
    }

    fn refill_chunk(&mut self) {
        let Some(clip) = self.clip.as_ref() else {
            self.out_valid_frames = 0;
            return;
        };
        let clip_len = clip.len();
        if clip_len == 0 {
            self.out_valid_frames = 0;
            return;
        }

        let clip_sr = clip.sample_rate.max(8000) as f64;
        let step = self.rate_scale();
        let (loop_active, loop_a, loop_b) = self.effective_loop_bounds(clip_len, clip_sr);
        let xfade_frames = ((LOOP_XFADE_MS * 0.001) * clip_sr)
            .round()
            .min(((loop_b - loop_a) * 0.4).max(1.0));

        // Feed hardware-rate resampled frames into Signalsmith Stretch so pitch stays exact
        let desired_in = CHUNK_OUT_FRAMES as f64 * self.tempo_ratio as f64 + self.in_frac_acc;
        let in_frames = (desired_in.floor() as usize).clamp(1, MAX_IN_FRAMES);
        self.in_frac_acc = desired_in - in_frames as f64;

        self.chunk_playhead_start = self.source_pos;
        self.chunk_playhead_step = (in_frames as f64 * step) / CHUNK_OUT_FRAMES as f64;
        self.chunk_wrap_out_frame = None;

        for i in 0..in_frames {
            let (l, r) = sample_with_loop_crossfade(
                clip,
                self.source_pos,
                loop_active,
                loop_a,
                loop_b,
                xfade_frames,
            );
            self.in_buf[i * 2] = l;
            self.in_buf[i * 2 + 1] = r;

            let (next_pos, wrapped) =
                advance_and_wrap(self.source_pos, step, clip_len, loop_active, loop_a, loop_b);
            self.source_pos = next_pos;
            if wrapped && self.chunk_wrap_out_frame.is_none() {
                let out_idx = (((i + 1) * CHUNK_OUT_FRAMES) / in_frames).min(CHUNK_OUT_FRAMES - 1);
                self.chunk_wrap_out_frame = Some(out_idx);
            }
        }

        self.stretch.process(
            &self.in_buf[..in_frames * 2],
            &mut self.out_buf[..CHUNK_OUT_FRAMES * 2],
        );

        self.out_read_frame = 0;
        self.out_valid_frames = CHUNK_OUT_FRAMES;
    }

    #[inline]
    fn effective_loop_bounds(&self, clip_len: usize, clip_sr: f64) -> (bool, f64, f64) {
        let len_f = clip_len as f64;
        if self.loop_region.enabled {
            let a = (self.loop_region.a_sec.max(0.0) * clip_sr).min(len_f - 1.0);
            let b = (self.loop_region.b_sec * clip_sr).min(len_f);
            if b > a + (clip_sr * 0.05) {
                return (true, a, b);
            }
        }
        if self.auto_loop_full && clip_len > 64 {
            return (true, 0.0, len_f);
        }
        (false, 0.0, len_f)
    }

    #[inline]
    pub fn is_at_eof(&self) -> bool {
        let Some(clip) = self.clip.as_ref() else {
            return true;
        };
        if self.loop_region.enabled || self.auto_loop_full {
            return false;
        }
        self.playhead_frames >= clip.len() as f64
    }
}

/// Advances `pos` by `step` and wraps cleanly from `loop_b` back to `loop_a`.
/// Preserves exact sub-sample phase on normal boundary crossings and snaps
/// directly to `loop_a` if the playhead was already past `loop_b`.
#[inline]
fn advance_and_wrap(
    pos: f64,
    step: f64,
    clip_len: usize,
    loop_active: bool,
    loop_a: f64,
    loop_b: f64,
) -> (f64, bool) {
    let next = pos + step;
    if loop_active && next >= loop_b {
        let overshoot = next - loop_b;
        let wrapped_pos = if overshoot < step * 2.0 {
            loop_a + overshoot
        } else {
            loop_a
        };
        (wrapped_pos, true)
    } else if !loop_active && next >= clip_len as f64 {
        (clip_len as f64, false)
    } else {
        (next, false)
    }
}

/// Reads stereo audio at `pos` with 4-point Hermite cubic interpolation and
/// phase-preserving equal-power loop crossfading across the final frames before `loop_b`.
/// Uses pre-loop audio (`[loop_a - xfade, loop_a)`) when available so the transient
/// at `loop_a` is never played early or double-triggered; falls back to a short 3 ms
/// de-click tail fade when `loop_a` is at the start of the file.
#[inline]
fn sample_with_loop_crossfade(
    clip: &AudioClip,
    pos: f64,
    loop_active: bool,
    loop_a: f64,
    loop_b: f64,
    xfade_frames: f64,
) -> (f32, f32) {
    let (l1, r1) = read_cubic(clip, pos);
    if !loop_active || xfade_frames <= 1.0 {
        return (l1, r1);
    }

    let avail_pre = loop_a.min(xfade_frames);
    if avail_pre >= 4.0 {
        let xfade_start = loop_b - avail_pre;
        if pos >= xfade_start && pos < loop_b {
            let t = ((pos - xfade_start) / avail_pre).clamp(0.0, 1.0) as f32;
            let angle = t * std::f32::consts::FRAC_PI_2;
            let g_out = angle.cos();
            let g_in = angle.sin();

            // Approaches `loop_a` smoothly at `pos -> loop_b` with zero discontinuity or double-hit
            let pre_pos = loop_a - (loop_b - pos);
            let (l2, r2) = read_cubic(clip, pre_pos);
            return (l1 * g_out + l2 * g_in, r1 * g_out + r2 * g_in);
        }
    } else {
        // Loop starts at 0.0 (no pre-roll before sample 0): apply a gentle 3 ms de-click
        // tail fade at loop_b so the beat-1 transient at sample 0 lands cleanly on wrap.
        let tail_frames = (clip.sample_rate as f64 * 0.003).min(xfade_frames);
        let tail_start = loop_b - tail_frames;
        if tail_frames >= 1.0 && pos >= tail_start && pos < loop_b {
            let t = ((pos - tail_start) / tail_frames).clamp(0.0, 1.0) as f32;
            let g_out = (t * std::f32::consts::FRAC_PI_2).cos();
            return (l1 * g_out, r1 * g_out);
        }
    }

    (l1, r1)
}

/// 4-point Catmull-Rom / Hermite cubic interpolation for clean real-time
/// sample-rate conversion (e.g. 44.1 kHz -> 48 kHz) with zero offline delay.
#[inline]
fn read_cubic(clip: &AudioClip, pos: f64) -> (f32, f32) {
    let len = clip.len();
    if len == 0 || pos < 0.0 || pos >= len as f64 {
        return (0.0, 0.0);
    }
    let idx = pos as usize;
    let t = (pos - idx as f64) as f32;
    if t <= 1e-6 {
        return (clip.left[idx], clip.right[idx]);
    }

    let last = len - 1;
    let i0 = idx.saturating_sub(1);
    let i1 = idx;
    let i2 = (idx + 1).min(last);
    let i3 = (idx + 2).min(last);

    let l = hermite(clip.left[i0], clip.left[i1], clip.left[i2], clip.left[i3], t);
    let r = hermite(
        clip.right[i0],
        clip.right[i1],
        clip.right[i2],
        clip.right[i3],
        t,
    );
    (l, r)
}

#[inline]
fn hermite(y0: f32, y1: f32, y2: f32, y3: f32, t: f32) -> f32 {
    let c0 = y1;
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * t + c2) * t + c1) * t + c0
}
