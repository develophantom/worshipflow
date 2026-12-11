use crate::audio::deck::Deck;
use crate::audio::fx::{BiquadStereo, ShimmerReverb, ThreeBandEq, VocalAttenuator};
use crate::audio::oneshot::OneShotPool;
use crate::audio::pad_synth::PadSynth;
use crate::audio::sequencer::StepSequencer;
use crate::audio::types::{
    AudioClip, ClickRouting, EngineCmd, LayerId, LoopRegion, SlotSwitchMode, SmoothedParam, Telemetry,
};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleFormat;
use rtrb::{Consumer, Producer, RingBuffer};
use std::f32::consts::TAU;
use std::sync::Arc;
use triple_buffer::{triple_buffer, Output};

/// Per-layer mixing strip (gain smoother, mute, LPF, reverb send, peak meter).
struct LayerStrip {
    volume: SmoothedParam,
    muted: bool,
    lpf_cutoff_hz: f32,
    lpf: BiquadStereo,
    reverb_send: SmoothedParam,
    peak: f32,
}

impl LayerStrip {
    fn new(sample_rate: u32, initial_vol: f32, initial_lpf: f32, initial_reverb: f32) -> Self {
        let mut lpf = BiquadStereo::new();
        lpf.set_lowpass(initial_lpf, 0.707, sample_rate as f32);
        Self {
            volume: SmoothedParam::new(initial_vol),
            muted: false,
            lpf_cutoff_hz: initial_lpf,
            lpf,
            reverb_send: SmoothedParam::new(initial_reverb),
            peak: 0.0,
        }
    }

    #[inline]
    fn set_lpf(&mut self, cutoff_hz: f32, sample_rate: u32) {
        let clamped = cutoff_hz.clamp(120.0, 20_000.0);
        if (clamped - self.lpf_cutoff_hz).abs() > 1.0 {
            self.lpf_cutoff_hz = clamped;
            self.lpf.set_lowpass(clamped, 0.707, sample_rate as f32);
        }
    }

    #[inline]
    fn process(&mut self, l: f32, r: f32) -> ((f32, f32), (f32, f32)) {
        let g = if self.muted { 0.0 } else { self.volume.next() };
        let rev = self.reverb_send.next();

        let (fl, fr) = if self.lpf_cutoff_hz < 19_500.0 {
            self.lpf.process(l, r)
        } else {
            (l, r)
        };

        let dry_l = fl * g;
        let dry_r = fr * g;

        let level = dry_l.abs().max(dry_r.abs());
        if level > self.peak {
            self.peak = level;
        } else {
            self.peak *= 0.9994;
        }

        ((dry_l, dry_r), (dry_l * rev, dry_r * rev))
    }
}

/// Sample-accurate worship click / metronome with accented downbeat and count-in.
struct Metronome {
    inv_sr: f32,
    enabled: bool,
    volume: f32,
    count_in_bars: u8,
    count_in_remaining_beats: u8,
    click_time: f32,
    click_active: bool,
    click_freq: f32,
}

impl Metronome {
    fn new(sample_rate: u32) -> Self {
        Self {
            inv_sr: 1.0 / sample_rate.max(8000) as f32,
            enabled: false,
            volume: 0.45,
            count_in_bars: 1,
            count_in_remaining_beats: 0,
            click_time: 0.0,
            click_active: false,
            click_freq: 1400.0,
        }
    }

    #[inline]
    fn trigger_beat(&mut self, is_downbeat: bool) {
        if !self.enabled && self.count_in_remaining_beats == 0 {
            return;
        }
        self.start_click(is_downbeat);
    }

    fn start_click(&mut self, is_downbeat: bool) {
        self.click_active = true;
        self.click_time = 0.0;
        self.click_freq = if is_downbeat { 1650.0 } else { 1120.0 };
    }

    #[inline]
    fn render_sample(&mut self) -> f32 {
        if !self.click_active {
            return 0.0;
        }
        let t = self.click_time;
        if t > 0.032 {
            self.click_active = false;
            return 0.0;
        }
        let env = (-160.0 * t).exp();
        let sig = (t * self.click_freq * TAU).sin() * env * self.volume * 0.55;
        self.click_time += self.inv_sr;
        sig
    }
}

#[derive(Clone, Copy)]
struct PendingSlotSwitch {
    target_slot: usize,
    crossfade_secs: f32,
}

#[derive(Clone, Copy)]
struct SlotCrossfade {
    from_slot: usize,
    to_slot: usize,
    elapsed_frames: u32,
    total_frames: u32,
    /// When true (Sync OFF + mismatched BPMs), fades out `from_slot` over 0..50% and
    /// fades in `to_slot` from Beat 1 over 50..100% so differing tempos never clash.
    dip_fade: bool,
    dip_to_started: bool,
}

/// Complete real-time DSP graph owned exclusively by the `cpal` audio thread
/// (or instantiated offline by `exporter.rs` for sample-accurate WAV rendering).
pub struct RealtimeDsp {
    sample_rate: u32,
    is_playing: bool,
    track_ended: bool,
    master_volume: SmoothedParam,

    // Master clock & tempo/pitch state
    groove_base_bpms: [Option<f32>; 2],
    tempo_ratio: f32,
    tempo_target_bpm: Option<f32>,
    pitch_semitones: f32,
    groove_follow_key: bool,
    beat_phase: f64, // 0.0..4.0 (4/4 bar)
    bar_count: u32,
    last_beat_index: u8,

    // Three worship layers (Layer 1 has 2 hot-swappable groove slots for rapid switching)
    groove_decks: [Deck; 2],
    active_groove_slot: usize,
    slot_bpm_sync: bool,
    pending_slot_switch: Option<PendingSlotSwitch>,
    pending_section: Option<LoopRegion>,
    cued_section: Option<LoopRegion>,
    section_revision: u32,
    slot_crossfade: Option<SlotCrossfade>,
    percussion_deck: Deck,
    pad_synth: PadSynth,

    // Bar-sync state for Layer 2 (Percussion Lift)
    percussion_active: bool,
    percussion_sync_pending: Option<bool>,
    percussion_gate: SmoothedParam,

    // Layer 2 alternative source: built-in step sequencer (prototype)
    sequencer: StepSequencer,
    percussion_pattern_mode: bool,

    // FX & mixing
    strips: [LayerStrip; 3],
    vocal_attenuator: VocalAttenuator,
    shimmer_reverb: ShimmerReverb,
    master_eq: ThreeBandEq,
    oneshots: OneShotPool,
    metronome: Metronome,
    click_routing: ClickRouting,

    master_peak: f32,
}

impl RealtimeDsp {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        Self {
            sample_rate: sr,
            is_playing: false,
            track_ended: false,
            master_volume: SmoothedParam::new(0.90),
            groove_base_bpms: [None, None],
            tempo_ratio: 1.0,
            tempo_target_bpm: None,
            pitch_semitones: 0.0,
            groove_follow_key: true,
            beat_phase: 0.0,
            bar_count: 0,
            last_beat_index: 255,
            groove_decks: [Deck::new(sr, false), Deck::new(sr, false)],
            active_groove_slot: 0,
            slot_bpm_sync: true,
            pending_slot_switch: None,
            pending_section: None,
            cued_section: None,
            section_revision: 0,
            slot_crossfade: None,
            percussion_deck: Deck::new(sr, true),
            pad_synth: PadSynth::new(sr),
            percussion_active: false,
            percussion_sync_pending: None,
            percussion_gate: SmoothedParam::new(0.0),
            sequencer: StepSequencer::new(sr),
            percussion_pattern_mode: false,
            strips: [
                LayerStrip::new(sr, 0.88, 20_000.0, 0.12), // Groove
                LayerStrip::new(sr, 0.78, 18_000.0, 0.08), // Percussion
                LayerStrip::new(sr, 0.65, 6_500.0, 0.35),  // Pad
            ],
            vocal_attenuator: VocalAttenuator::new(sr),
            shimmer_reverb: ShimmerReverb::new(sr),
            master_eq: ThreeBandEq::new(sr),
            oneshots: OneShotPool::new(sr),
            metronome: Metronome::new(sr),
            click_routing: ClickRouting::Main,
            master_peak: 0.0,
        }
    }

    #[inline]
    fn active_groove(&self) -> &Deck {
        &self.groove_decks[self.active_groove_slot]
    }

    #[inline]
    fn active_groove_mut(&mut self) -> &mut Deck {
        &mut self.groove_decks[self.active_groove_slot]
    }

    #[inline]
    fn groove_clock_anchor(&self) -> f64 {
        if let Some((start, _)) = self.active_groove().active_loop_bounds_sec() {
            start
        } else {
            self.cued_section.map_or(0.0, |section| section.a_sec)
        }
    }

    fn jump_to_section(&mut self, region: LoopRegion) {
        self.active_groove_mut().set_loop(region);
        self.active_groove_mut().seek_sec(region.a_sec);
        self.track_ended = false;
        self.cued_section = Some(region);
        self.section_revision = self.section_revision.wrapping_add(1);
        self.sync_clock_to_groove(true);
        self.sync_percussion_to_groove();
        self.sequencer.reset_step_latch();
    }

    #[inline]
    fn slot_base_bpm(&self, slot: usize) -> f32 {
        let idx = slot.min(1);
        self.groove_base_bpms[idx]
            .unwrap_or_else(|| self.groove_decks[idx].base_bpm())
            .clamp(40.0, 220.0)
    }

    #[inline]
    fn effective_base_bpm(&self) -> f32 {
        self.slot_base_bpm(self.active_groove_slot)
    }

    #[inline]
    pub fn live_bpm(&self) -> f32 {
        if let Some(target) = self.tempo_target_bpm {
            // Find a shared tempo every loaded deck can play within its stretch limits.
            let mut min = 40.0_f32;
            let mut max = 220.0_f32;
            for (idx, deck) in self.groove_decks.iter().enumerate() {
                if deck.has_clip() {
                    let base = self.slot_base_bpm(idx);
                    min = min.max(base * 0.25);
                    max = max.min(base * 2.0);
                }
            }
            if self.percussion_deck.has_clip() {
                let base = self.percussion_deck.base_bpm().clamp(40.0, 220.0);
                min = min.max(base * 0.25);
                max = max.min(base * 2.0);
            }
            return target.clamp(min, max);
        }
        (self.effective_base_bpm() * self.tempo_ratio).clamp(30.0, 240.0)
    }

    /// Locks the master beat phase and bar counter directly to the active groove deck's
    /// playhead position relative to the active loop start (`loop_a`, or `0.0` when
    /// no A–B loop is active) so bars always fall cleanly on top of the loop start.
    fn sync_clock_to_groove(&mut self, retrigger_if_at_beat_start: bool) {
        if !self.active_groove().has_clip() {
            return;
        }
        let pos_sec = self.active_groove().position_sec();
        let anchor_sec = self.groove_clock_anchor();
        let base_bpm = self.effective_base_bpm() as f64;
        let delta_beats = (pos_sec - anchor_sec) * (base_bpm / 60.0);
        let phase = delta_beats.rem_euclid(4.0);
        self.beat_phase = if phase >= 3.999_999 { 0.0 } else { phase };
        self.bar_count = if delta_beats >= -1e-6 {
            ((delta_beats + 1e-6) / 4.0).floor().max(0.0) as u32
        } else {
            0
        };
        let current_beat = (self.beat_phase.floor() as u8) % 4;
        if retrigger_if_at_beat_start && self.beat_phase.fract() < 0.05 {
            self.last_beat_index = 255;
        } else {
            self.last_beat_index = current_beat;
        }
    }

    /// Aligns the Layer 2 percussion loop's read cursor to the current musical beat
    /// position relative to the active groove's loop start so Layer 2 always lands on the downbeat.
    fn sync_percussion_to_groove(&mut self) {
        if !self.percussion_deck.has_clip() {
            return;
        }
        let perc_dur = self.percussion_deck.duration_sec();
        if perc_dur <= 1e-4 {
            return;
        }
        let perc_bpm = self.percussion_deck.base_bpm().clamp(40.0, 220.0) as f64;
        let delta_beats = if self.active_groove().has_clip() {
            let pos_sec = self.active_groove().position_sec();
            let anchor_sec = self.groove_clock_anchor();
            let groove_bpm = self.effective_base_bpm() as f64;
            (pos_sec - anchor_sec) * (groove_bpm / 60.0)
        } else {
            self.beat_phase
        };
        let perc_pos = (delta_beats * (60.0 / perc_bpm)).rem_euclid(perc_dur);
        let snapped = if perc_pos < 1e-4 || (perc_dur - perc_pos) < 1e-4 {
            0.0
        } else {
            perc_pos
        };
        self.percussion_deck.seek_sec(snapped);
    }

    fn sync_deck_rates(&mut self) {
        let groove_pitch = if self.groove_follow_key {
            self.pitch_semitones
        } else {
            0.0
        };
        let master_bpm = self.live_bpm();
        let active = self.active_groove_slot;

        for idx in 0..2 {
            let ratio = if self.tempo_target_bpm.is_some() {
                master_bpm / self.slot_base_bpm(idx)
            } else if idx == active || !self.slot_bpm_sync {
                self.tempo_ratio
            } else {
                // Keep standby slot tempo-locked to the active slot's live BPM so switching
                // and crossfading between e.g. 90 BPM and 114 BPM never clashes or trainwrecks.
                let standby_base = self.slot_base_bpm(idx);
                (master_bpm / standby_base).clamp(0.4, 2.2)
            };
            self.groove_decks[idx].set_tempo_ratio(ratio);
            self.groove_decks[idx].set_pitch_semitones(groove_pitch);
        }

        // Lock Layer 2 Percussion loop to the Master Live BPM without changing drum pitch
        let perc_base = self.percussion_deck.base_bpm().clamp(40.0, 220.0);
        let perc_ratio = if self.tempo_target_bpm.is_some() {
            master_bpm / perc_base
        } else {
            (master_bpm / perc_base).clamp(0.4, 2.2)
        };
        self.percussion_deck.set_tempo_ratio(perc_ratio);
        self.percussion_deck.set_pitch_semitones(0.0);
    }

    /// Commits a switch to `target_slot` (0 or 1), preserving master BPM and beat phase
    /// when `slot_bpm_sync` is enabled, reusing pre-cued standby audio for zero-spike
    /// downbeat transitions, and using a clean V-curve dip-fade if Sync is OFF on
    /// mismatched BPMs so conflicting tempos never overlap.
    fn commit_slot_switch(
        &mut self,
        target_slot: usize,
        crossfade_secs: f32,
        phase_match_crossfade: bool,
    ) {
        let slot = target_slot.min(1);
        if !self.groove_decks[slot].has_clip() {
            return;
        }
        let prev_slot = self.active_groove_slot;
        self.pending_slot_switch = None;

        if slot == prev_slot {
            return;
        }

        let prev_live_bpm = self.live_bpm();
        let prev_beat_phase = self.beat_phase;
        let prev_bar_count = self.bar_count;
        let prev_base_bpm = self.slot_base_bpm(prev_slot);
        let target_base_bpm = self.slot_base_bpm(slot);

        // When BPM Sync is ON, adjust master tempo_ratio so live_bpm stays locked continuously
        // across the switch (e.g. 90 BPM -> 114 BPM stays at 90 BPM without a tempo jump!).
        let lock_slots = self.slot_bpm_sync || self.tempo_target_bpm.is_some();
        if self.tempo_target_bpm.is_none() && lock_slots && self.groove_decks[prev_slot].has_clip() {
            self.tempo_ratio = (prev_live_bpm / target_base_bpm).clamp(0.4, 2.0);
        }

        self.active_groove_slot = slot;
        self.pending_section = None;
        self.cued_section = None;
        self.track_ended = false;
        self.sync_deck_rates();

        let anchor_sec = self.groove_decks[slot].loop_anchor_sec();
        let bpm_mismatch = !lock_slots
            && ((prev_base_bpm - target_base_bpm).abs() / prev_base_bpm.max(40.0)) > 0.03;
        let use_dip_fade = phase_match_crossfade && bpm_mismatch && crossfade_secs >= 0.05;

        if phase_match_crossfade && lock_slots && self.is_playing {
            // Beat-phase-locked crossfade: start incoming slot at the EXACT matching beat phase
            // of the outgoing slot so Beat 1/2/3/4 align dead-on during the entire blend!
            let beat_sec = 60.0 / target_base_bpm as f64;
            let loop_len = self.groove_decks[slot]
                .active_loop_bounds_sec()
                .map(|(a, b)| (b - a).max(0.05))
                .unwrap_or_else(|| self.groove_decks[slot].duration_sec().max(0.05));
            let offset = (prev_beat_phase * beat_sec).rem_euclid(loop_len);
            let target_sec = anchor_sec + offset;
            self.groove_decks[slot].cue_sec_silent(target_sec, offset < 1e-3);
            let _ = self.groove_decks[slot].take_loop_wrapped();
            self.beat_phase = prev_beat_phase;
            self.bar_count = prev_bar_count;
            self.last_beat_index = (prev_beat_phase.floor() as u8) % 4;
        } else {
            // Start cleanly at Loop A (Bar 1, Beat 1); skip redundant re-priming if already pre-cued!
            if !self.groove_decks[slot].is_cued_at_loop_start() {
                self.groove_decks[slot].cue_sec_silent(anchor_sec, true);
            }
            let _ = self.groove_decks[slot].take_loop_wrapped();
            self.beat_phase = 0.0;
            self.bar_count = 0;
            self.last_beat_index = 255;
            if self.percussion_active && self.percussion_deck.has_clip() {
                self.percussion_deck.seek_sec(0.0);
            }
        }

        if self.is_playing && crossfade_secs > 0.0 && self.groove_decks[prev_slot].has_clip() {
            let total_frames = (crossfade_secs.clamp(0.004, 8.0) * self.sample_rate as f32)
                .round()
                .max(1.0) as u32;
            self.slot_crossfade = Some(SlotCrossfade {
                from_slot: prev_slot,
                to_slot: slot,
                elapsed_frames: 0,
                total_frames,
                dip_fade: use_dip_fade,
                dip_to_started: !use_dip_fade,
            });
        } else {
            self.slot_crossfade = None;
        }
    }

    fn start_playback(&mut self) {
        if self.track_ended {
            let start = self.active_groove().loop_anchor_sec();
            self.active_groove_mut().seek_sec(start);
            self.beat_phase = 0.0;
            self.bar_count = 0;
            self.last_beat_index = 255;
            self.sync_percussion_to_groove();
        } else if self.active_groove().has_clip() {
            self.sync_clock_to_groove(true);
        }
        self.track_ended = false;
        self.is_playing = true;
        self.metronome.count_in_remaining_beats = 0;
    }

    /// Processes a single UI command. Returns any retired `Arc<AudioClip>` so
    /// the caller can send it to the GC ring buffer instead of dropping it on the audio thread.
    pub fn apply_command(&mut self, cmd: EngineCmd) -> Option<Arc<AudioClip>> {
        match cmd {
            EngineCmd::Play => self.start_playback(),
            EngineCmd::Pause => {
                self.is_playing = false;
                self.metronome.count_in_remaining_beats = 0;
            }
            EngineCmd::Stop => {
                self.is_playing = false;
                self.track_ended = false;
                self.metronome.count_in_remaining_beats = 0;
                self.pending_slot_switch = None;
                self.pending_section = None;
                self.cued_section = None;
                self.slot_crossfade = None;
                for deck in &mut self.groove_decks {
                    deck.seek_sec(0.0);
                }
                self.percussion_deck.seek_sec(0.0);
                self.beat_phase = 0.0;
                self.bar_count = 0;
                self.last_beat_index = 255;
            }
            EngineCmd::Seek(sec) => {
                self.track_ended = false;
                self.pending_section = None;
                self.active_groove_mut().seek_sec(sec);
                self.sync_clock_to_groove(true);
                self.sync_percussion_to_groove();
            }
            EngineCmd::SetMasterVolume(vol) => {
                self.master_volume
                    .set_target(vol.clamp(0.0, 1.5), 0.025, self.sample_rate);
            }
            EngineCmd::SetTempoRatio(ratio) => {
                self.tempo_target_bpm = None;
                self.tempo_ratio = ratio.clamp(0.25, 2.0);
                self.sync_deck_rates();
            }
            EngineCmd::ResetUntappedTempo => {
                self.tempo_ratio = 1.0;
                if self.tempo_target_bpm.is_none() {
                    self.sync_deck_rates();
                }
            }
            EngineCmd::SetTempoTargetBpm { bpm, play_if_paused } => {
                self.tempo_target_bpm = Some(bpm);
                self.sync_deck_rates();
                if let Some(pending) = &self.pending_slot_switch {
                    let deck = &mut self.groove_decks[pending.target_slot];
                    if self.slot_crossfade.is_none() && !deck.is_cued_at_loop_start() {
                        deck.cue_sec_silent(deck.loop_anchor_sec(), true);
                    }
                }
                if play_if_paused
                    && !self.is_playing
                    && self.metronome.count_in_remaining_beats == 0
                    && (self.active_groove().has_clip()
                        || (self.percussion_active
                            && (self.percussion_pattern_mode || self.percussion_deck.has_clip())))
                {
                    self.start_playback();
                }
            }
            EngineCmd::SetBaseBpm(bpm) => {
                self.groove_base_bpms[self.active_groove_slot] = Some(bpm.clamp(40.0, 220.0));
                self.sync_deck_rates();
                self.sync_clock_to_groove(false);
            }
            EngineCmd::SetPitchSemitones(st) => {
                self.pitch_semitones = st.clamp(-12.0, 12.0);
                self.sync_deck_rates();
            }
            EngineCmd::SetPreserveFormants(preserve) => {
                for deck in &mut self.groove_decks {
                    deck.set_preserve_formants(preserve);
                }
            }
            EngineCmd::SetGrooveFollowKey(follow) => {
                self.groove_follow_key = follow;
                self.sync_deck_rates();
            }
            EngineCmd::SetLoop(region) => {
                self.active_groove_mut().set_loop(region);
                self.sync_clock_to_groove(true);
                if self.percussion_active {
                    self.sync_percussion_to_groove();
                }
            }
            EngineCmd::CueSection(region) => {
                self.pending_section = None;
                if let Some(mut region) = region {
                    region.b_sec = region.b_sec.min(self.active_groove().duration_sec());
                    if region.a_sec >= 0.0 && region.b_sec > region.a_sec + 0.05 {
                        self.pending_slot_switch = None;
                        if self.is_playing {
                            self.pending_section = Some(region);
                        } else {
                            self.jump_to_section(region);
                        }
                    }
                }
            }
            EngineCmd::LoadClip { layer, clip } => {
                let old = match layer {
                    LayerId::Groove => {
                        let slot = self.active_groove_slot;
                        self.track_ended = false;
                        self.slot_crossfade = None;
                        self.pending_section = None;
                        self.cued_section = None;
                        self.groove_base_bpms[slot] = Some(clip.base_bpm);
                        let old = self.groove_decks[slot].set_clip(Some(clip));
                        self.beat_phase = 0.0;
                        self.bar_count = 0;
                        self.last_beat_index = 255;
                        self.sync_deck_rates();
                        if self.percussion_deck.has_clip() {
                            self.percussion_deck.seek_sec(0.0);
                        }
                        old
                    }
                    LayerId::Percussion => {
                        let old = self.percussion_deck.set_clip(Some(clip));
                        self.percussion_active = true;
                        self.percussion_sync_pending = None;
                        self.percussion_gate
                            .set_target(1.0, 0.04, self.sample_rate);
                        self.sync_deck_rates();
                        self.sync_percussion_to_groove();
                        old
                    }
                    LayerId::Pad => {
                        // Pad layer is synthesized; return clip immediately for GC
                        Some(clip)
                    }
                };
                return old;
            }
            EngineCmd::LoadGrooveSlot {
                slot,
                clip,
                loop_region,
            } => {
                let idx = (slot as usize).min(1);
                self.groove_base_bpms[idx] = Some(clip.base_bpm);
                let old = self.groove_decks[idx].set_clip(Some(clip));
                if let Some(region) = loop_region {
                    self.groove_decks[idx].set_loop(region);
                }
                if self
                    .slot_crossfade
                    .is_some_and(|xf| xf.from_slot == idx || xf.to_slot == idx)
                {
                    self.slot_crossfade = None;
                }
                self.sync_deck_rates();
                if idx == self.active_groove_slot {
                    self.track_ended = false;
                    self.pending_section = None;
                    self.cued_section = None;
                    self.beat_phase = 0.0;
                    self.bar_count = 0;
                    self.last_beat_index = 255;
                    if self.percussion_deck.has_clip() {
                        self.percussion_deck.seek_sec(0.0);
                    }
                } else {
                    // Pre-cue standby slot at its loop anchor (with stretched first chunk warm)
                    // so switching on a downbeat has zero FFT latency spike and zero silence!
                    let start = self.groove_decks[idx].loop_anchor_sec();
                    self.groove_decks[idx].cue_sec_silent(start, true);
                }
                return old;
            }
            EngineCmd::SwitchGrooveSlot {
                slot,
                mode,
                crossfade_secs,
            } => {
                let target = (slot as usize).min(1);
                if target == self.active_groove_slot {
                    self.pending_slot_switch = None;
                    return None;
                }
                if !self.groove_decks[target].has_clip() {
                    return None;
                }
                self.pending_section = None;
                match mode {
                    SlotSwitchMode::Instant => {
                        self.commit_slot_switch(target, 0.012, false);
                        self.is_playing = true;
                        self.metronome.count_in_remaining_beats = 0;
                    }
                    SlotSwitchMode::Crossfade => {
                        self.commit_slot_switch(target, crossfade_secs.clamp(0.05, 8.0), true);
                        self.is_playing = true;
                        self.metronome.count_in_remaining_beats = 0;
                    }
                    SlotSwitchMode::BarSync => {
                        if self.is_playing && self.active_groove().has_clip() {
                            // Pre-cue standby slot NOW (before the downbeat) so the downbeat
                            // switch does zero STFT reset work inside the audio callback!
                            self.sync_deck_rates();
                            if self.slot_crossfade.is_none()
                                && !self.groove_decks[target].is_cued_at_loop_start()
                            {
                                let start = self.groove_decks[target].loop_anchor_sec();
                                self.groove_decks[target].cue_sec_silent(start, true);
                            }
                            self.pending_slot_switch = Some(PendingSlotSwitch {
                                target_slot: target,
                                crossfade_secs: 0.012,
                            });
                        } else {
                            self.commit_slot_switch(target, 0.0, false);
                            self.is_playing = true;
                            self.metronome.count_in_remaining_beats = 0;
                        }
                    }
                }
            }
            EngineCmd::SetSlotBpmSync(sync) => {
                self.slot_bpm_sync = sync;
                if self.tempo_target_bpm.is_some() {
                    return None;
                }
                self.sync_deck_rates();
                // Re-cue standby slot at new synced/native rate if loaded
                let standby = 1 - self.active_groove_slot;
                if self.groove_decks[standby].has_clip() && self.slot_crossfade.is_none() {
                    let start = self.groove_decks[standby].loop_anchor_sec();
                    self.groove_decks[standby].cue_sec_silent(start, true);
                }
            }
            EngineCmd::ClearGrooveSlot { slot } => {
                let idx = (slot as usize).min(1);
                if idx == self.active_groove_slot {
                    self.pending_section = None;
                    self.cued_section = None;
                }
                self.groove_base_bpms[idx] = None;
                if self
                    .pending_slot_switch
                    .is_some_and(|p| p.target_slot == idx)
                {
                    self.pending_slot_switch = None;
                }
                if self
                    .slot_crossfade
                    .is_some_and(|xf| xf.from_slot == idx || xf.to_slot == idx)
                {
                    self.slot_crossfade = None;
                }
                let old = self.groove_decks[idx].set_clip(None);
                if self.tempo_target_bpm.is_some() {
                    self.sync_deck_rates();
                }
                return old;
            }
            EngineCmd::ClearClip { layer } => {
                let old = match layer {
                    LayerId::Groove => {
                        let slot = self.active_groove_slot;
                        self.groove_base_bpms[slot] = None;
                        self.slot_crossfade = None;
                        self.pending_section = None;
                        self.cued_section = None;
                        self.groove_decks[slot].set_clip(None)
                    }
                    LayerId::Percussion => {
                        self.percussion_active = false;
                        self.percussion_sync_pending = None;
                        self.percussion_gate.set_target(0.0, 0.04, self.sample_rate);
                        self.percussion_deck.set_clip(None)
                    }
                    LayerId::Pad => {
                        self.pad_synth.set_enabled(false, 0.5);
                        None
                    }
                };
                if self.tempo_target_bpm.is_some() {
                    self.sync_deck_rates();
                }
                return old;
            }
            EngineCmd::SetLayerVolume {
                layer,
                gain,
                ramp_secs,
            } => {
                self.strips[layer.index()].volume.set_target(
                    gain.clamp(0.0, 1.5),
                    ramp_secs.clamp(0.005, 8.0),
                    self.sample_rate,
                );
            }
            EngineCmd::SetLayerMute { layer, muted } => {
                self.strips[layer.index()].muted = muted;
            }
            EngineCmd::SetLayerFilter { layer, cutoff_hz } => {
                self.strips[layer.index()].set_lpf(cutoff_hz, self.sample_rate);
            }
            EngineCmd::SetLayerReverb { layer, send } => {
                self.strips[layer.index()].reverb_send.set_target(
                    send.clamp(0.0, 1.0),
                    0.04,
                    self.sample_rate,
                );
            }
            EngineCmd::ArmLayerBarSync { layer, active } => {
                if layer == LayerId::Percussion {
                    if self.is_playing {
                        // Wait until next downbeat (beat_phase wraps 4.0 -> 0.0)
                        self.percussion_sync_pending = Some(active);
                    } else {
                        self.percussion_active = active;
                        self.percussion_sync_pending = None;
                        self.percussion_gate.set_target(
                            if active { 1.0 } else { 0.0 },
                            0.04,
                            self.sample_rate,
                        );
                    }
                } else if layer == LayerId::Pad {
                    self.pad_synth.set_enabled(active, 1.5);
                }
            }
            EngineCmd::ApplyScene(scene) => {
                let fade = scene.crossfade_secs.clamp(0.05, 8.0);
                for i in 0..3 {
                    self.strips[i]
                        .volume
                        .set_target(scene.volumes[i].clamp(0.0, 1.5), fade, self.sample_rate);
                    self.strips[i].set_lpf(scene.lpf_hz[i], self.sample_rate);
                    self.strips[i].reverb_send.set_target(
                        scene.reverb_send[i].clamp(0.0, 1.0),
                        fade,
                        self.sample_rate,
                    );
                }
            }
            EngineCmd::SetPadEnabled { enabled, ramp_secs } => {
                self.pad_synth.set_enabled(enabled, ramp_secs);
            }
            EngineCmd::SetPadKey {
                root_midi,
                is_minor,
                bridge_secs,
            } => {
                self.pad_synth.set_key(root_midi, is_minor, bridge_secs);
            }
            EngineCmd::SetPadWarmth(warmth) => {
                self.pad_synth.set_warmth(warmth);
            }
            EngineCmd::TriggerOneShot(id) => {
                self.oneshots.trigger(id);
            }
            EngineCmd::SetEq {
                low_db,
                mid_db,
                high_db,
            } => {
                self.master_eq.set_bands(low_db, mid_db, high_db);
            }
            EngineCmd::SetVocalReduce(amount) => {
                self.vocal_attenuator.set_amount(amount);
            }
            EngineCmd::SetMetronome {
                enabled,
                volume,
                count_in_bars,
            } => {
                self.metronome.enabled = enabled;
                self.metronome.volume = volume.clamp(0.0, 1.0);
                self.metronome.count_in_bars = count_in_bars.clamp(1, 4);
            }
            EngineCmd::TriggerCountIn => {
                self.is_playing = false;
                self.track_ended = false;
                if self.active_groove().has_clip()
                    && (self.active_groove().active_loop_bounds_sec().is_some()
                        || self.cued_section.is_some())
                {
                    let start = self.groove_clock_anchor();
                    self.active_groove_mut().seek_sec(start);
                }
                if self.percussion_deck.has_clip() {
                    self.percussion_deck.seek_sec(0.0);
                }
                self.beat_phase = 0.0;
                self.bar_count = 0;
                self.last_beat_index = 255;
                self.metronome.count_in_remaining_beats = self.metronome.count_in_bars * 4;
            }
            EngineCmd::SetClickRouting(routing) => self.click_routing = routing,
            EngineCmd::TestClick => self.metronome.start_click(true),

            // ── Layer 2 step sequencer (prototype) ──
            EngineCmd::SetPercussionPatternMode(on) => {
                self.percussion_pattern_mode = on;
                self.sequencer.reset();
                self.percussion_sync_pending = (on && self.is_playing).then_some(true);
                self.percussion_active = on && !self.is_playing;
                self.percussion_gate.set_target(
                    if self.percussion_active { 1.0 } else { 0.0 },
                    0.02,
                    self.sample_rate,
                );
            }
            EngineCmd::SetPatternStep {
                voice,
                step,
                velocity,
            } => self.sequencer.set_step(voice, step, velocity),
            EngineCmd::SetPattern(pattern) => self.sequencer.set_pattern(pattern),
            EngineCmd::SetPatternSwing(v) => self.sequencer.set_swing(v),
            EngineCmd::SetPatternLength(v) => self.sequencer.set_length(v),
            EngineCmd::SetPatternStepsPerBar(v) => self.sequencer.set_steps_per_bar(v),
            EngineCmd::ClearPattern => self.sequencer.clear(),
            EngineCmd::TriggerDrumVoice { voice, velocity } => {
                let running = self.is_playing;
                self.sequencer.trigger_live(voice, velocity, running);
            }
            EngineCmd::SetPatternRecord(on) => self.sequencer.set_recording(on),
        }
        None
    }

    /// Renders an interleaved output block (`channels` >= 1) with zero allocations.
    pub fn render_block(&mut self, output: &mut [f32], channels: usize) {
        if channels == 0 {
            return;
        }
        let frames = output.len() / channels;
        let live_bpm = self.live_bpm() as f64;
        let mut base_bpm = self.effective_base_bpm() as f64;
        let beats_per_frame = (live_bpm / 60.0) / self.sample_rate as f64;

        for frame_idx in 0..frames {
            // 1. Advance Master Beat Clock (count-in or loop-anchored playback)
            if self.metronome.count_in_remaining_beats > 0 {
                let current_beat = (self.beat_phase.floor() as u8) % 4;
                if current_beat != self.last_beat_index {
                    self.last_beat_index = current_beat;
                    let is_downbeat = current_beat == 0;
                    self.metronome.trigger_beat(is_downbeat);
                }

                let prev_beat = (self.beat_phase.floor() as u8) % 4;
                self.beat_phase += beats_per_frame;
                if self.beat_phase >= 4.0 {
                    self.beat_phase -= 4.0;
                }
                let next_beat = (self.beat_phase.floor() as u8) % 4;
                if next_beat != prev_beat {
                    self.metronome.count_in_remaining_beats -= 1;
                    if self.metronome.count_in_remaining_beats == 0 {
                        // Full count-in complete: drop onto Beat 1 / BAR 1 at loop start
                        self.is_playing = true;
                        self.beat_phase = 0.0;
                        self.bar_count = 0;
                        self.last_beat_index = 255;
                        if self.percussion_deck.has_clip() {
                            self.percussion_deck.seek_sec(0.0);
                        }
                    }
                }
            } else if self.is_playing {
                if self.active_groove().has_clip() {
                    let wrapped = self.active_groove_mut().take_loop_wrapped();
                    let pos_sec = self.active_groove().position_sec();
                    let anchor_sec = self.groove_clock_anchor();
                    let delta_beats = (pos_sec - anchor_sec) * (base_bpm / 60.0);
                    let phase = delta_beats.rem_euclid(4.0);
                    self.beat_phase = if phase >= 3.999_999 { 0.0 } else { phase };
                    self.bar_count = if delta_beats >= -1e-6 {
                        ((delta_beats + 1e-6) / 4.0).floor().max(0.0) as u32
                    } else {
                        0
                    };

                    if wrapped {
                        // Exact loop-start boundary: force BAR 1 / Beat 1 downbeat & reset Layer 2
                        self.last_beat_index = 255;
                        if self.percussion_active && self.percussion_deck.has_clip() {
                            self.percussion_deck.seek_sec(0.0);
                        }
                    }

                    // Suppress a spurious beat trigger within 35 ms of loop_b (e.g. MP3 tail padding)
                    // so the downbeat fires cleanly once right on top of loop_a after wrap.
                    let near_loop_end = !wrapped
                        && self
                            .active_groove()
                            .active_loop_bounds_sec()
                            .is_some_and(|(_, b)| b > pos_sec && (b - pos_sec) < 0.035);

                    let current_beat = (self.beat_phase.floor() as u8) % 4;
                    if current_beat != self.last_beat_index && !near_loop_end {
                        self.last_beat_index = current_beat;
                        let is_downbeat = current_beat == 0;
                        self.metronome.trigger_beat(is_downbeat);

                        // Downbeat bar-sync triggers (Layer 2 Percussion + queued Groove Slot 1<->2)
                        if is_downbeat {
                            if let Some(section) = self.pending_section.take() {
                                self.jump_to_section(section);
                                self.last_beat_index = 0;
                            } else if let Some(pending) = self.pending_slot_switch.take() {
                                self.commit_slot_switch(
                                    pending.target_slot,
                                    pending.crossfade_secs,
                                    false,
                                );
                                self.last_beat_index = 0;
                                base_bpm = self.effective_base_bpm() as f64;
                            }
                            if let Some(target_active) = self.percussion_sync_pending.take() {
                                self.percussion_active = target_active;
                                if target_active {
                                    self.percussion_deck.seek_sec(0.0);
                                }
                                self.percussion_gate.set_target(
                                    if target_active { 1.0 } else { 0.0 },
                                    0.03,
                                    self.sample_rate,
                                );
                            }
                        }
                    }
                } else {
                    // No groove clip loaded: run free clock (and re-anchor on percussion wrap if active)
                    if self.percussion_deck.take_loop_wrapped() {
                        self.beat_phase = 0.0;
                        self.bar_count = 0;
                        self.last_beat_index = 255;
                    }
                    let current_beat = (self.beat_phase.floor() as u8) % 4;
                    if current_beat != self.last_beat_index {
                        self.last_beat_index = current_beat;
                        let is_downbeat = current_beat == 0;
                        self.metronome.trigger_beat(is_downbeat);

                        if is_downbeat {
                            if let Some(target_active) = self.percussion_sync_pending.take() {
                                self.percussion_active = target_active;
                                if target_active {
                                    self.percussion_deck.seek_sec(0.0);
                                }
                                self.percussion_gate.set_target(
                                    if target_active { 1.0 } else { 0.0 },
                                    0.03,
                                    self.sample_rate,
                                );
                            }
                        }
                    }
                    self.beat_phase += beats_per_frame;
                    if self.beat_phase >= 4.0 {
                        self.beat_phase -= 4.0;
                        self.bar_count = self.bar_count.wrapping_add(1);
                    }
                }
            }

            // 2. Render Layer 1: Main Groove (with dual-slot equal-power crossfade or V-dip fade)
            let (g_raw_l, g_raw_r) = if self.is_playing {
                let (l, r) = if let Some(mut xf) = self.slot_crossfade {
                    let t = (xf.elapsed_frames as f32 / xf.total_frames.max(1) as f32)
                        .clamp(0.0, 1.0);
                    let mixed = if xf.dip_fade {
                        // Sync OFF with mismatched BPMs: fade out outgoing (0..0.5),
                        // then fade in incoming from Beat 1 (0.5..1.0) — zero tempo clash!
                        if t < 0.5 {
                            let (fl, fr) = self.groove_decks[xf.from_slot].render_frame();
                            let g_out = ((t * 2.0) * std::f32::consts::FRAC_PI_2).cos();
                            (fl * g_out, fr * g_out)
                        } else {
                            if !xf.dip_to_started {
                                xf.dip_to_started = true;
                                self.beat_phase = 0.0;
                                self.bar_count = 0;
                                self.last_beat_index = 255;
                            }
                            let (tl, tr) = self.groove_decks[xf.to_slot].render_frame();
                            let g_in = (((t - 0.5) * 2.0) * std::f32::consts::FRAC_PI_2).sin();
                            (tl * g_in, tr * g_in)
                        }
                    } else {
                        let (fl, fr) = self.groove_decks[xf.from_slot].render_frame();
                        let (tl, tr) = self.groove_decks[xf.to_slot].render_frame();
                        let angle = t * std::f32::consts::FRAC_PI_2;
                        let g_out = angle.cos();
                        let g_in = angle.sin();
                        (fl * g_out + tl * g_in, fr * g_out + tr * g_in)
                    };
                    xf.elapsed_frames += 1;
                    self.slot_crossfade = if xf.elapsed_frames >= xf.total_frames {
                        None
                    } else {
                        Some(xf)
                    };
                    mixed
                } else {
                    self.active_groove_mut().render_frame()
                };
                if self.slot_crossfade.is_none()
                    && self.active_groove().is_at_eof()
                    && self.active_groove().has_clip()
                {
                    if let Some(section) = self.pending_section.take() {
                        self.jump_to_section(section);
                    } else {
                        self.is_playing = false;
                        self.track_ended = true;
                    }
                }
                self.vocal_attenuator.process(l, r)
            } else {
                (0.0, 0.0)
            };

            // 3. Render Layer 2: Percussion Lift (Bar-Synced) — audio clip or
            //    the built-in step sequencer, whichever is the active source.
            let perc_gate = self.percussion_gate.next();

            // Bar-sync gates whether *steps fire*, not the drum output, so a
            // gate close never chops a ringing tail — and so pads played by
            // hand stay audible even when the pattern is synced out.
            if self.percussion_pattern_mode && self.is_playing && self.percussion_active {
                let abs_beats = self.bar_count as f64 * 4.0 + self.beat_phase;
                self.sequencer.tick(abs_beats);
            } else if !self.is_playing {
                self.sequencer.reset_step_latch();
            }
            let (kit_l, kit_r) = self.sequencer.render_frame();

            let (deck_l, deck_r) =
                if !self.percussion_pattern_mode && self.is_playing && perc_gate > 1e-5 {
                    let (l, r) = self.percussion_deck.render_frame();
                    (l * perc_gate, r * perc_gate)
                } else {
                    (0.0, 0.0)
                };

            let (p_raw_l, p_raw_r) = (deck_l + kit_l, deck_r + kit_r);

            // 4. Render Layer 3: Key-Locked Dual-Voice Ambient Pad (can sustain even when groove is paused!)
            let (pad_raw_l, pad_raw_r) = self.pad_synth.render_frame();

            // 5. Per-layer channel strips (Volume + LPF + Shimmer Send + Peak meters)
            let ((g_l, g_r), (g_rev_l, g_rev_r)) = self.strips[0].process(g_raw_l, g_raw_r);
            let ((p_l, p_r), (p_rev_l, p_rev_r)) = self.strips[1].process(p_raw_l, p_raw_r);
            let ((pad_l, pad_r), (pad_rev_l, pad_rev_r)) =
                self.strips[2].process(pad_raw_l, pad_raw_r);

            // 6. Shared FDN Shimmer Reverb Bus
            let (rev_l, rev_r) = self
                .shimmer_reverb
                .process(g_rev_l + p_rev_l + pad_rev_l, g_rev_r + p_rev_r + pad_rev_r);

            // 7. One-Shot FX Pool & Metronome
            let (fx_l, fx_r) = self.oneshots.render_frame();
            let click = self.metronome.render_sample();

            // 8. Sum -> 3-Band Master EQ -> Master Volume -> Soft PA Limiter
            let main_click = if self.click_routing == ClickRouting::Main { click } else { 0.0 };
            let sum_l = g_l + p_l + pad_l + rev_l + fx_l + main_click;
            let sum_r = g_r + p_r + pad_r + rev_r + fx_r + main_click;

            let (eq_l, eq_r) = self.master_eq.process(sum_l, sum_r);
            let master_g = self.master_volume.next();

            let final_l = soft_limit(eq_l * master_g);
            let final_r = soft_limit(eq_r * master_g);

            let peak = final_l.abs().max(final_r.abs());
            if peak > self.master_peak {
                self.master_peak = peak;
            } else {
                self.master_peak *= 0.9994;
            }

            let base = frame_idx * channels;
            let frame = &mut output[base..base + channels];
            frame.fill(0.0);
            let monitor = soft_limit(click * master_g);
            match (self.click_routing, channels) {
                (_, 1) => frame[0] = (final_l + final_r) * 0.5,
                (ClickRouting::Split, _) => {
                    frame[0] = (final_l + final_r) * 0.5;
                    frame[1] = monitor;
                }
                _ => {
                    frame[0] = final_l;
                    frame[1] = final_r;
                    if self.click_routing == ClickRouting::Aux && channels >= 3 {
                        frame[2] = monitor;
                    }
                }
            }
        }
    }

    pub fn snapshot_telemetry(&self) -> Telemetry {
        let live_bpm = self.live_bpm();
        Telemetry {
            is_playing: self.is_playing,
            track_ended: self.track_ended,
            position_sec: self.active_groove().position_sec(),
            duration_sec: self.active_groove().duration_sec(),
            live_bpm,
            tempo_ratio: if self.tempo_target_bpm.is_some() {
                live_bpm / self.effective_base_bpm()
            } else {
                self.tempo_ratio
            },
            tempo_target_bpm: self.tempo_target_bpm,
            beat_index: (self.beat_phase.floor() as u8) % 4,
            bar_count: self.bar_count,
            layer_peaks: [
                self.strips[0].peak.min(1.0),
                self.strips[1].peak.min(1.0),
                self.strips[2].peak.min(1.0),
            ],
            master_peak: self.master_peak.min(1.0),
            percussion_active: self.percussion_active,
            percussion_sync_pending: self.percussion_sync_pending.is_some(),
            pad_active: self.pad_synth.is_enabled(),
            count_in_remaining_beats: self.metronome.count_in_remaining_beats,
            active_groove_slot: self.active_groove_slot as u8,
            pending_groove_slot: self.pending_slot_switch.map(|p| p.target_slot as u8),
            pending_section: self.pending_section,
            cued_section: self.cued_section,
            section_revision: self.section_revision,
            slot_crossfade_progress: self.slot_crossfade.map_or(0.0, |xf| {
                (xf.elapsed_frames as f32 / xf.total_frames.max(1) as f32).clamp(0.0, 1.0)
            }),
            pattern_mode: self.percussion_pattern_mode,
            pattern_step: self.sequencer.current_step(),
            pattern_recording: self.sequencer.is_recording(),
            record_revision: self.sequencer.record_revision,
            record_voice: self.sequencer.record_voice,
            record_step: self.sequencer.record_step,
            record_velocity: self.sequencer.record_velocity,
        }
    }
}

#[inline]
fn soft_limit(x: f32) -> f32 {
    let abs = x.abs();
    if abs <= 0.88 {
        x
    } else {
        x.signum() * (0.88 + 0.12 * ((abs - 0.88) / 0.12).tanh())
    }
}

/// Owns the live `cpal` audio stream and the non-realtime ends of the lock-free
/// command (`rtrb`), GC (`rtrb`), and telemetry (`triple_buffer`) channels.
pub struct AudioEngineHandle {
    pub cmd_tx: Producer<EngineCmd>,
    pub gc_rx: Consumer<Arc<AudioClip>>,
    pub telemetry_rx: Option<Output<Telemetry>>,
    pub sample_rate: u32,
    pub output_channels: u16,
    pub click_routing: ClickRouting,
    pub device_name: String,
    _stream: Option<cpal::Stream>,
}

// `cpal::Stream` is !Send on some platforms, so we keep AudioEngineHandle Send via a
// dedicated thread or only access it from Tauri State on platforms where Stream is Send.
// On macOS/CoreAudio, Windows/WASAPI, Linux/ALSA cpal::Stream IS Send, so AudioEngineHandle is Send.
impl AudioEngineHandle {
    pub fn list_output_devices() -> Vec<String> {
        let host = cpal::default_host();
        let Ok(devices) = host.output_devices() else {
            return Vec::new();
        };
        let mut names = Vec::new();
        for dev in devices {
            if let Ok(desc) = dev.description() {
                let name = desc.name().to_string();
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        names
    }

    pub fn start() -> Result<Self, Box<dyn std::error::Error>> {
        Self::start_with_device(None)
    }

    pub fn start_with_device(
        preferred_device_name: Option<&str>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let host = cpal::default_host();
        let chosen_device = if let Some(target_name) = preferred_device_name {
            let found = host.output_devices().ok().and_then(|mut devs| {
                devs.find(|d| {
                    d.description()
                        .map(|desc| desc.name() == target_name)
                        .unwrap_or(false)
                })
            });
            match found {
                Some(dev) => Some(dev),
                None => {
                    return Err(format!(
                        "Selected audio output device \"{target_name}\" is no longer connected"
                    )
                    .into());
                }
            }
        } else {
            host.default_output_device()
        };

        let Some(device) = chosen_device else {
            // Headless fallback so UI can still open and inspect state without panicking
            let (cmd_tx, _cmd_rx) = RingBuffer::<EngineCmd>::new(256);
            let (_gc_tx, gc_rx) = RingBuffer::<Arc<AudioClip>>::new(32);
            let (_telem_tx, telemetry_rx) = triple_buffer(&Telemetry::default());
            return Ok(Self {
                cmd_tx,
                gc_rx,
                telemetry_rx: Some(telemetry_rx),
                sample_rate: 48_000,
                output_channels: 0,
                click_routing: ClickRouting::Main,
                device_name: "No Output Device (Offline Mode)".to_string(),
                _stream: None,
            });
        };

        let device_name = device
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|_| "Default Audio Output".to_string());

        let supported_config = device.default_output_config()?;
        let sample_format = supported_config.sample_format();
        let preferred_buf = match supported_config.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } => {
                cpal::BufferSize::Fixed(512u32.clamp(*min, *max))
            }
            cpal::SupportedBufferSize::Unknown => cpal::BufferSize::Default,
        };
        let mut stream_config: cpal::StreamConfig = supported_config.into();
        stream_config.buffer_size = preferred_buf;
        let sample_rate = stream_config.sample_rate;
        let channels = stream_config.channels as usize;

        let (cmd_tx, mut cmd_rx) = RingBuffer::<EngineCmd>::new(256);
        let (mut gc_tx, gc_rx) = RingBuffer::<Arc<AudioClip>>::new(32);
        let (mut telem_tx, telemetry_rx) = triple_buffer(&Telemetry::default());

        // Pre-allocate the entire DSP graph BEFORE entering the real-time callback
        let mut dsp = RealtimeDsp::new(sample_rate);
        let err_fn = |err| eprintln!("WorshipFlow cpal stream error: {err}");

        let stream = match sample_format {
            SampleFormat::F32 => device.build_output_stream(
                stream_config,
                move |output: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    while let Ok(cmd) = cmd_rx.pop() {
                        if let Some(old_clip) = dsp.apply_command(cmd) {
                            let _ = gc_tx.push(old_clip);
                        }
                    }
                    dsp.render_block(output, channels);
                    telem_tx.write(dsp.snapshot_telemetry());
                },
                err_fn,
                None,
            )?,
            SampleFormat::I16 => {
                let mut f32_buf = vec![0.0f32; 4096 * channels.max(2)];
                device.build_output_stream(
                    stream_config,
                    move |output: &mut [i16], _: &cpal::OutputCallbackInfo| {
                        while let Ok(cmd) = cmd_rx.pop() {
                            if let Some(old_clip) = dsp.apply_command(cmd) {
                                let _ = gc_tx.push(old_clip);
                            }
                        }
                        let mut offset = 0;
                        while offset < output.len() {
                            let chunk = (output.len() - offset).min(f32_buf.len());
                            let aligned = chunk - (chunk % channels);
                            if aligned == 0 {
                                break;
                            }
                            dsp.render_block(&mut f32_buf[..aligned], channels);
                            for i in 0..aligned {
                                output[offset + i] =
                                    (f32_buf[i].clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                            }
                            offset += aligned;
                        }
                        telem_tx.write(dsp.snapshot_telemetry());
                    },
                    err_fn,
                    None,
                )?
            }
            SampleFormat::U16 => {
                let mut f32_buf = vec![0.0f32; 4096 * channels.max(2)];
                device.build_output_stream(
                    stream_config,
                    move |output: &mut [u16], _: &cpal::OutputCallbackInfo| {
                        while let Ok(cmd) = cmd_rx.pop() {
                            if let Some(old_clip) = dsp.apply_command(cmd) {
                                let _ = gc_tx.push(old_clip);
                            }
                        }
                        let mut offset = 0;
                        while offset < output.len() {
                            let chunk = (output.len() - offset).min(f32_buf.len());
                            let aligned = chunk - (chunk % channels);
                            if aligned == 0 {
                                break;
                            }
                            dsp.render_block(&mut f32_buf[..aligned], channels);
                            for i in 0..aligned {
                                let norm = (f32_buf[i].clamp(-1.0, 1.0) * 0.5 + 0.5) * u16::MAX as f32;
                                output[offset + i] = norm as u16;
                            }
                            offset += aligned;
                        }
                        telem_tx.write(dsp.snapshot_telemetry());
                    },
                    err_fn,
                    None,
                )?
            }
            other => {
                return Err(format!("Unsupported output sample format: {other:?}").into());
            }
        };

        stream.play()?;

        Ok(Self {
            cmd_tx,
            gc_rx,
            telemetry_rx: Some(telemetry_rx),
            sample_rate,
            output_channels: channels as u16,
            click_routing: ClickRouting::Main,
            device_name,
            _stream: Some(stream),
        })
    }
}
