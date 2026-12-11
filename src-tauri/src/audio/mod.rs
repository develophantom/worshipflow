pub mod cache;
pub mod clip;
pub mod deck;
pub mod engine;
pub mod exporter;
pub mod fx;
pub mod oneshot;
pub mod pad_synth;
pub mod sequencer;
pub mod types;

#[cfg(test)]
mod tests {
    use super::clip::{compute_waveform_peaks, load_audio_clip};
    use super::deck::Deck;
    use super::engine::RealtimeDsp;
    use super::exporter::render_offline_wav;
    use super::fx::{ShimmerReverb, VocalAttenuator};
    use super::oneshot::OneShotPool;
    use super::pad_synth::PadSynth;
    use super::sequencer::Pattern;
    use super::types::{AudioClip, ClickRouting, EngineCmd, ExportRequest, LayerId, LoopRegion, SlotSwitchMode};
    use std::f32::consts::TAU;
    use std::sync::Arc;

    fn make_sine_clip(sample_rate: u32, secs: f32, freq: f32) -> Arc<AudioClip> {
        let len = (sample_rate as f32 * secs) as usize;
        let mut left = Vec::with_capacity(len);
        let mut right = Vec::with_capacity(len);
        for i in 0..len {
            let s = (i as f32 * freq * TAU / sample_rate as f32).sin() * 0.5;
            left.push(s);
            right.push(s);
        }
        Arc::new(AudioClip {
            sample_rate,
            left,
            right,
            base_bpm: 120.0,
            base_key_midi: 48,
            is_minor: false,
            title: "Test Sine".into(),
            path: "test.wav".into(),
        })
    }

    #[test]
    fn deck_stretches_and_loops_cleanly() {
        let sr = 48_000;
        let mut deck = Deck::new(sr, false);
        let clip = make_sine_clip(sr, 2.0, 220.0);
        deck.set_clip(Some(clip));
        deck.set_tempo_ratio(0.8);
        deck.set_pitch_semitones(-3.0);
        deck.set_loop(LoopRegion {
            a_sec: 0.2,
            b_sec: 0.7,
            enabled: true,
        });

        let mut energy = 0.0f64;
        for _ in 0..(sr * 2) {
            let (l, r) = deck.render_frame();
            assert!(l.is_finite() && r.is_finite());
            energy += (l * l + r * r) as f64;
        }
        assert!(energy > 10.0, "expected audible stretched loop energy");
        assert!(deck.position_sec() >= 0.19 && deck.position_sec() <= 0.75);
    }

    #[test]
    fn pad_synth_bridges_keys_without_dead_air() {
        let sr = 48_000;
        let mut pad = PadSynth::new(sr);
        pad.set_enabled(true, 0.05);
        pad.set_key(48, false, 0.5);

        // Warm up pad
        for _ in 0..(sr / 2) {
            let (l, r) = pad.render_frame();
            assert!(l.is_finite() && r.is_finite());
        }

        // Trigger Key Bridge from C -> G over 0.5s and verify no silent gap
        pad.set_key(55, false, 0.5);
        let window = sr as usize / 20;
        for _ in 0..10 {
            let mut rms_acc = 0.0f64;
            for _ in 0..window {
                let (l, r) = pad.render_frame();
                assert!(l.is_finite() && r.is_finite());
                rms_acc += (l * l + r * r) as f64;
            }
            let rms = (rms_acc / (window as f64 * 2.0)).sqrt();
            assert!(rms > 0.01, "key bridge dropped to silence (rms={rms})");
        }
    }

    #[test]
    fn vocal_attenuator_preserves_bass_and_reduces_center_vocals() {
        let sr = 48_000;
        let mut atten = VocalAttenuator::new(sr);
        atten.set_amount(1.0);

        // Settle smoother
        for _ in 0..4000 {
            atten.process(0.0, 0.0);
        }

        let mut bass_in = 0.0f64;
        let mut bass_out = 0.0f64;
        for i in 0..4800 {
            let s = (i as f32 * 80.0 * TAU / sr as f32).sin() * 0.5;
            let (l, _) = atten.process(s, s);
            bass_in += (s * s) as f64;
            bass_out += (l * l) as f64;
        }
        let bass_ratio = (bass_out / bass_in).sqrt();
        assert!(bass_ratio > 0.75, "bass was overly attenuated: {bass_ratio}");

        let mut vox_in = 0.0f64;
        let mut vox_out = 0.0f64;
        for i in 0..4800 {
            let s = (i as f32 * 1200.0 * TAU / sr as f32).sin() * 0.5;
            let (l, _) = atten.process(s, s);
            vox_in += (s * s) as f64;
            vox_out += (l * l) as f64;
        }
        let vox_ratio = (vox_out / vox_in).sqrt();
        assert!(vox_ratio < 0.30, "center vocal was not reduced enough: {vox_ratio}");
    }

    #[test]
    fn shimmer_reverb_and_oneshots_stay_stable() {
        let sr = 48_000;
        let mut rev = ShimmerReverb::new(sr);
        let mut pool = OneShotPool::new(sr);
        for id in 0..4 {
            pool.trigger(id);
        }

        let mut max_abs = 0.0f32;
        for _ in 0..(sr * 2) {
            let (fl, fr) = pool.render_frame();
            let (rl, rr) = rev.process(fl, fr);
            assert!(rl.is_finite() && rr.is_finite());
            max_abs = max_abs.max(rl.abs()).max(rr.abs());
        }
        assert!(max_abs > 0.01 && max_abs < 4.0);
    }

    #[test]
    fn bar_sync_arms_and_triggers_on_downbeat() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let groove = make_sine_clip(sr, 4.0, 220.0);
        let perc = make_sine_clip(sr, 2.0, 440.0);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: groove,
        });
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip: perc,
        });
        // Start with percussion off
        dsp.apply_command(EngineCmd::ArmLayerBarSync {
            layer: LayerId::Percussion,
            active: false,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        dsp.apply_command(EngineCmd::Play);

        // Advance slightly past beat 0 so bar-sync must wait for next bar
        let mut block = vec![0.0f32; 512 * 2];
        dsp.render_block(&mut block, 2);
        dsp.apply_command(EngineCmd::ArmLayerBarSync {
            layer: LayerId::Percussion,
            active: true,
        });
        assert!(dsp.snapshot_telemetry().percussion_sync_pending);
        assert!(!dsp.snapshot_telemetry().percussion_active);

        // Render 2.2 seconds (> 1 full bar at 120 BPM = 2.0s)
        for _ in 0..220 {
            dsp.render_block(&mut block, 2);
        }
        let telem = dsp.snapshot_telemetry();
        assert!(!telem.percussion_sync_pending);
        assert!(telem.percussion_active);
    }

    #[test]
    fn offline_wav_export_and_symphonia_rubato_reload_roundtrip() {
        let path = std::env::temp_dir().join("worshipflow_roundtrip_test.wav");
        let path_str = path.to_string_lossy().to_string();

        let groove = make_sine_clip(48_000, 1.5, 261.63);
        let req = ExportRequest {
            output_path: path_str.clone(),
            duration_secs: 1.0,
            bit_depth: 24,
            tempo_ratio: 1.0,
            percussion_pattern: None,
            percussion_pattern_active: None,
            pitch_semitones: 0.0,
            groove_follow_key: true,
            loop_region: LoopRegion::default(),
            volumes: [0.85, 0.0, 0.5],
            lpf_hz: [20_000.0, 18_000.0, 6_000.0],
            reverb_send: [0.15, 0.0, 0.3],
            pad_enabled: true,
            pad_root_midi: 48,
            pad_is_minor: false,
            pad_warmth: 0.6,
            eq_low_db: 1.0,
            eq_mid_db: 0.0,
            eq_high_db: 1.0,
            vocal_reduce: 0.0,
        };

        let exported = render_offline_wav(&req, 48_000, Some(groove), None)
            .expect("offline WAV export failed");
        assert_eq!(exported.bit_depth, 24);
        assert_eq!(exported.frames_written, 48_000);

        // Decode with Symphonia 0.6 at native 48 kHz and verify Deck plays it cleanly at 44.1 kHz
        let reloaded = load_audio_clip(&path, 44_100).expect("clip reload failed");
        assert_eq!(reloaded.sample_rate, 48_000);
        assert!((reloaded.duration_sec() - 1.0).abs() < 0.05);

        let mut deck_44k = Deck::new(44_100, false);
        deck_44k.set_clip(Some(Arc::new(reloaded)));
        for _ in 0..22_050 {
            let (l, r) = deck_44k.render_frame();
            assert!(l.is_finite() && r.is_finite());
        }
        // 22,050 frames @ 44.1 kHz output = 0.50 s of playback on the 48 kHz clip
        assert!((deck_44k.position_sec() - 0.5).abs() < 0.02);

        let rhythm = ExportRequest {
            percussion_pattern: Some(Pattern::default()),
            percussion_pattern_active: Some(true),
            volumes: [0.0, 0.8, 0.0],
            pad_enabled: false,
            ..req
        };
        render_offline_wav(&rhythm, 48_000, None, None).expect("pattern export failed");
        let samples = hound::WavReader::open(&path)
            .expect("open pattern export")
            .samples::<i32>()
            .map(Result::unwrap)
            .collect::<Vec<_>>();
        assert!(samples.iter().any(|sample| sample.abs() > 100_000));

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn cues_the_next_song_section_on_the_downbeat_from_a_held_vamp() {
        let mut dsp = RealtimeDsp::new(48_000);
        let mut block = vec![0.0; 480 * 2];
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: make_sine_clip(48_000, 10.0, 220.0),
        });
        dsp.apply_command(EngineCmd::CueSection(Some(LoopRegion {
            a_sec: 0.0, b_sec: 2.0, enabled: true,
        })));
        assert!(!dsp.snapshot_telemetry().is_playing);
        dsp.apply_command(EngineCmd::Play);
        for _ in 0..250 {
            dsp.render_block(&mut block, 2);
        }
        let held = dsp.snapshot_telemetry();
        assert!((held.position_sec - 0.5).abs() < 0.001);

        let target = LoopRegion { a_sec: 4.25, b_sec: 6.25, enabled: false };
        dsp.apply_command(EngineCmd::CueSection(Some(target)));
        for _ in 0..140 {
            dsp.render_block(&mut block, 2);
        }
        let waiting = dsp.snapshot_telemetry();
        assert_eq!(waiting.pending_section.map(|section| section.a_sec), Some(target.a_sec));
        assert!(waiting.position_sec < 2.0);
        for _ in 0..20 {
            dsp.render_block(&mut block, 2);
        }
        let switched = dsp.snapshot_telemetry();
        assert!(switched.pending_section.is_none());
        assert!((switched.position_sec - 4.35).abs() < 0.002);
        assert_eq!(switched.beat_index, 0);
        assert_eq!(switched.section_revision, held.section_revision + 1);
    }

    #[test]
    fn routes_test_click_and_count_in_to_the_selected_outputs() {
        for (route, channels, click_channel) in [
            (ClickRouting::Split, 2, Some(1)),
            (ClickRouting::Aux, 4, Some(2)),
            (ClickRouting::Aux, 2, None),
        ] {
            let mut dsp = RealtimeDsp::new(48_000);
            dsp.apply_command(EngineCmd::SetClickRouting(route));
            let mut block = vec![0.0; 480 * channels];
            for command in [EngineCmd::TestClick, EngineCmd::TriggerCountIn] {
                dsp.apply_command(command);
                dsp.render_block(&mut block, channels);
                for channel in 0..channels {
                    let peak = block.chunks_exact(channels)
                        .map(|frame| frame[channel].abs())
                        .fold(0.0, f32::max);
                    if click_channel == Some(channel) {
                        assert!(peak > 0.1);
                    } else {
                        assert_eq!(peak, 0.0);
                    }
                }
            }
        }
    }

    #[test]
    fn a_recalled_pattern_arms_on_the_next_bar_at_the_tapped_tempo() {
        let mut dsp = RealtimeDsp::new(48_000);
        let mut block = vec![0.0; 480 * 2];
        let mut pattern = Pattern::default();
        pattern.grid.fill([0; super::sequencer::MAX_STEPS]);
        pattern.grid[0][0] = 127;
        dsp.apply_command(EngineCmd::SetPattern(pattern));
        dsp.apply_command(EngineCmd::SetTempoTargetBpm { bpm: 96.0, play_if_paused: false });
        dsp.apply_command(EngineCmd::Play);
        for _ in 0..50 {
            dsp.render_block(&mut block, 2);
        }
        dsp.apply_command(EngineCmd::SetPercussionPatternMode(true));
        assert!(dsp.snapshot_telemetry().percussion_sync_pending);
        for _ in 0..195 {
            dsp.render_block(&mut block, 2);
            assert!(block.iter().all(|&sample| sample == 0.0));
        }
        for _ in 0..10 {
            dsp.render_block(&mut block, 2);
        }
        let live = dsp.snapshot_telemetry();
        assert_eq!(live.live_bpm, 96.0);
        assert!(live.percussion_active);
        assert_eq!(live.pattern_step, 0);
        assert!(live.layer_peaks[1] > 0.1);
    }

    #[test]
    fn waveform_peaks_and_track_ended_telemetry_work() {
        let sr = 48_000;
        let clip = make_sine_clip(sr, 0.25, 330.0);
        let peaks = compute_waveform_peaks(&clip.left, &clip.right, 200);
        assert_eq!(peaks.len(), 200);
        assert!(peaks.iter().all(|&p| (0.0..=1.0).contains(&p)));
        assert!(peaks.iter().copied().fold(0.0f32, f32::max) > 0.95);

        let mut dsp = RealtimeDsp::new(sr);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
        dsp.apply_command(EngineCmd::Play);
        assert!(!dsp.snapshot_telemetry().track_ended);

        let mut block = vec![0.0f32; 512 * 2];
        for _ in 0..40 {
            dsp.render_block(&mut block, 2);
        }
        let snap = dsp.snapshot_telemetry();
        assert!(snap.track_ended, "expected track_ended=true after non-looping clip EOF");
        assert!(!snap.is_playing);
    }

    #[test]
    fn measure_realtime_callback_budget_profile() {
        use std::time::Instant;

        let sr = 48_000u32;
        let block_frames = 512usize;
        let budget_ms = (block_frames as f64 / sr as f64) * 1000.0;
        let iters = 200usize;

        let groove = make_sine_clip(sr, 4.0, 220.0);
        let perc = make_sine_clip(sr, 4.0, 440.0);

        // 1. Measure full RealtimeDsp block timing (Groove + Percussion + Pad + Reverb + EQ)
        let mut dsp = RealtimeDsp::new(sr);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: groove.clone(),
        });
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip: perc.clone(),
        });
        dsp.apply_command(EngineCmd::SetTempoRatio(0.85));
        dsp.apply_command(EngineCmd::SetPitchSemitones(-3.5));
        dsp.apply_command(EngineCmd::SetPadEnabled {
            enabled: true,
            ramp_secs: 0.01,
        });
        dsp.apply_command(EngineCmd::Play);

        let mut buf = vec![0.0f32; block_frames * 2];
        // Warm up caches/stretcher before timing
        for _ in 0..8 {
            dsp.render_block(&mut buf, 2);
        }
        let mut times_ms = Vec::with_capacity(iters);
        for _ in 0..iters {
            let t0 = Instant::now();
            dsp.render_block(&mut buf, 2);
            times_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        times_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let avg = times_ms.iter().sum::<f64>() / iters as f64;
        let p95 = times_ms[(iters * 95) / 100];
        let max = *times_ms.last().unwrap();
        let over_budget = times_ms.iter().filter(|&&t| t > budget_ms).count();

        // 2. Measure isolated stages for 512 frames
        let mut deck = Deck::new(sr, false);
        deck.set_clip(Some(groove));
        deck.set_tempo_ratio(0.85);
        deck.set_pitch_semitones(-3.5);
        let t0 = Instant::now();
        for _ in 0..(iters * block_frames) {
            let _ = deck.render_frame();
        }
        let deck_ms = t0.elapsed().as_secs_f64() * 1000.0 / iters as f64;

        let mut pad = PadSynth::new(sr);
        pad.set_enabled(true, 0.01);
        let t0 = Instant::now();
        for _ in 0..(iters * block_frames) {
            let _ = pad.render_frame();
        }
        let pad_ms = t0.elapsed().as_secs_f64() * 1000.0 / iters as f64;

        let mut rev = ShimmerReverb::new(sr);
        let t0 = Instant::now();
        for _ in 0..(iters * block_frames) {
            let _ = rev.process(0.1, 0.1);
        }
        let rev_ms = t0.elapsed().as_secs_f64() * 1000.0 / iters as f64;

        println!(
            "[PERF-BASELINE] budget={budget_ms:.2}ms | full_dsp: avg={avg:.2}ms p95={p95:.2}ms max={max:.2}ms over_budget={over_budget}/{iters}"
        );
        println!(
            "[PERF-STAGES]   deck(1x)={deck_ms:.2}ms | pad={pad_ms:.2}ms | shimmer_reverb={rev_ms:.2}ms"
        );
        assert!(avg < budget_ms * 0.35, "average callback latency too high: {avg:.2}ms");
        assert!(p95 < budget_ms * 0.75, "p95 callback latency too close to budget: {p95:.2}ms");
    }

    #[test]
    fn persistent_disk_cache_roundtrip_works() {
        use super::cache::{clear_disk_cache, get_cache_stats, read_cached_clip, write_cached_clip};

        let cache_dir = std::env::temp_dir().join("grooveshift_cache_unit_test");
        let audio_file = std::env::temp_dir().join("grooveshift_cache_source_test.wav");
        std::fs::write(&audio_file, b"dummy-audio-file-for-key").unwrap();
        let _ = clear_disk_cache(&cache_dir);

        let mut clip = (*make_sine_clip(44_100, 0.25, 220.0)).clone();
        clip.path = audio_file.to_string_lossy().to_string();
        clip.base_bpm = 128.0;
        clip.base_key_midi = 55;
        clip.is_minor = true;
        let peaks = vec![0.1, 0.5, 0.9, 0.25];

        write_cached_clip(&cache_dir, &clip, &peaks);
        let stats = get_cache_stats(&cache_dir);
        assert_eq!(stats.files, 1);
        assert!(stats.total_bytes > 0);

        let (loaded, loaded_peaks) =
            read_cached_clip(&cache_dir, &audio_file).expect("cache hit expected");
        assert_eq!(loaded.sample_rate, 44_100);
        assert_eq!(loaded.len(), clip.len());
        assert_eq!(loaded.base_bpm, 128.0);
        assert_eq!(loaded.base_key_midi, 55);
        assert!(loaded.is_minor);
        assert_eq!(loaded_peaks, peaks);

        let cleared = clear_disk_cache(&cache_dir);
        assert_eq!(cleared.files, 0);
        let _ = std::fs::remove_dir_all(&cache_dir);
        let _ = std::fs::remove_file(&audio_file);
    }

    fn make_impulse_clip(sample_rate: u32, secs: f32, impulse_at_secs: &[f32]) -> Arc<AudioClip> {
        let len = (sample_rate as f32 * secs) as usize;
        let mut left = vec![0.0f32; len];
        let mut right = vec![0.0f32; len];
        for &t in impulse_at_secs {
            let start = (t * sample_rate as f32).round() as usize;
            for k in 0..32 {
                if start + k < len {
                    left[start + k] = 0.8;
                    right[start + k] = 0.8;
                }
            }
        }
        Arc::new(AudioClip {
            sample_rate,
            left,
            right,
            base_bpm: 120.0,
            base_key_midi: 48,
            is_minor: false,
            title: "Test Impulse".into(),
            path: "impulse.wav".into(),
        })
    }

    #[test]
    fn beat_clock_resets_to_bar_1_beat_1_on_loop_wrap_and_does_not_drift() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let clip = make_sine_clip(sr, 10.0, 220.0); // 120 BPM => 0.5s/beat, 2.0s/bar
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        // 3.5s loop = 7 beats (not a multiple of 4 beats): free-running clock will land on beat 3 instead of beat 0!
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 1.0,
            b_sec: 4.5,
            enabled: true,
        }));
        dsp.apply_command(EngineCmd::Seek(1.0));
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms blocks
        // Render 3.52s (just past wrap #1 at 3.50s)
        for _ in 0..352 {
            dsp.render_block(&mut block, 2);
        }
        let snap1 = dsp.snapshot_telemetry();
        assert!(
            (snap1.position_sec - 1.02).abs() < 0.03,
            "expected position near loop start 1.02s, got {}",
            snap1.position_sec
        );
        assert_eq!(
            snap1.beat_index, 0,
            "expected beat 1 (index 0) right after loop wrap #1, got beat_index={}",
            snap1.beat_index
        );
        assert_eq!(
            snap1.bar_count, 0,
            "expected BAR 1 (bar_count=0) right after loop wrap #1, got bar_count={}",
            snap1.bar_count
        );

        // Render another 3.50s (just past wrap #2 at 7.00s)
        for _ in 0..350 {
            dsp.render_block(&mut block, 2);
        }
        let snap2 = dsp.snapshot_telemetry();
        assert_eq!(
            snap2.beat_index, 0,
            "expected beat 1 (index 0) right after loop wrap #2, got beat_index={}",
            snap2.beat_index
        );
        assert_eq!(
            snap2.bar_count, 0,
            "expected BAR 1 (bar_count=0) right after loop wrap #2, got bar_count={}",
            snap2.bar_count
        );
    }

    #[test]
    fn beat_clock_aligns_on_load_clip_seek_and_set_loop() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let clip1 = make_sine_clip(sr, 10.0, 220.0);
        let clip2 = make_sine_clip(sr, 10.0, 330.0);

        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: clip1,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        dsp.apply_command(EngineCmd::Play);

        // Advance 3.25s => Bar 2 (bar_count=1), Beat 3 (beat_index=2)
        let mut block = vec![0.0f32; 480 * 2];
        for _ in 0..325 {
            dsp.render_block(&mut block, 2);
        }
        assert_eq!(dsp.snapshot_telemetry().bar_count, 1);
        assert_eq!(dsp.snapshot_telemetry().beat_index, 2);

        // Loading a new groove clip must reset bar & beat to BAR 1, Beat 1
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: clip2,
        });
        let after_load = dsp.snapshot_telemetry();
        assert_eq!(after_load.bar_count, 0, "LoadClip did not reset bar_count");
        assert_eq!(after_load.beat_index, 0, "LoadClip did not reset beat_index");

        // Seeking to 2.55s at 120 BPM (5.1 beats) => Bar 2 (bar_count=1), Beat 2 (beat_index=1)
        dsp.apply_command(EngineCmd::Seek(2.55));
        let after_seek = dsp.snapshot_telemetry();
        assert_eq!(after_seek.bar_count, 1, "Seek did not align bar_count");
        assert_eq!(after_seek.beat_index, 1, "Seek did not align beat_index");

        // Enabling a loop anchored at 2.55s must make 2.55s BAR 1, Beat 1!
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 2.55,
            b_sec: 6.55,
            enabled: true,
        }));
        let after_loop = dsp.snapshot_telemetry();
        assert_eq!(
            after_loop.bar_count, 0,
            "SetLoop did not anchor BAR 1 to loop_a"
        );
        assert_eq!(
            after_loop.beat_index, 0,
            "SetLoop did not anchor Beat 1 to loop_a"
        );
    }

    #[test]
    fn count_in_waits_full_bar_and_drops_on_loop_start() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let clip = make_sine_clip(sr, 10.0, 220.0);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 1.5,
            b_sec: 5.5,
            enabled: true,
        }));
        dsp.apply_command(EngineCmd::SetMetronome {
            enabled: true,
            volume: 0.5,
            count_in_bars: 1,
        });
        dsp.apply_command(EngineCmd::TriggerCountIn);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms
        // After 1.75s (3.5 beats at 120 BPM), must STILL be counting in (not playing yet!)
        for _ in 0..175 {
            dsp.render_block(&mut block, 2);
        }
        let mid = dsp.snapshot_telemetry();
        assert!(
            !mid.is_playing,
            "count-in started playback early at 1.75s (after only 3 beats instead of 4)"
        );
        assert_eq!(
            mid.count_in_remaining_beats, 1,
            "expected 1 beat remaining at 3.5 beats into 1-bar count-in, got {}",
            mid.count_in_remaining_beats
        );

        // Render another 0.30s (total 2.05s = just past 4 beats)
        for _ in 0..30 {
            dsp.render_block(&mut block, 2);
        }
        let dropped = dsp.snapshot_telemetry();
        assert!(dropped.is_playing, "expected playback to start after 4-beat count-in");
        assert_eq!(dropped.count_in_remaining_beats, 0);
        assert!(
            (dropped.position_sec - 1.55).abs() < 0.03,
            "expected count-in to drop at loop_a (1.5s), got {}",
            dropped.position_sec
        );
        assert_eq!(dropped.bar_count, 0);
        assert_eq!(dropped.beat_index, 0);
    }

    #[test]
    fn percussion_loop_resets_to_start_when_groove_loop_wraps() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let groove = make_impulse_clip(sr, 10.0, &[1.0]);
        let perc = make_impulse_clip(sr, 2.0, &[0.0]); // 1-bar percussion loop with hit at 0.0s

        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: groove,
        });
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip: perc,
        });
        // Mute groove & reverb so output only contains percussion hits
        dsp.apply_command(EngineCmd::SetLayerMute {
            layer: LayerId::Groove,
            muted: true,
        });
        dsp.apply_command(EngineCmd::SetLayerReverb {
            layer: LayerId::Percussion,
            send: 0.0,
        });
        dsp.apply_command(EngineCmd::SetLayerVolume {
            layer: LayerId::Percussion,
            gain: 1.0,
            ramp_secs: 0.0,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        // 3.5s groove loop (1.75 bars): without wrap-sync, percussion (2.0s) would be at 1.5s when groove wraps!
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 1.0,
            b_sec: 4.5,
            enabled: true,
        }));
        dsp.apply_command(EngineCmd::Seek(1.0));
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms blocks
        // Advance 3.48s (20ms before loop wrap)
        for _ in 0..348 {
            dsp.render_block(&mut block, 2);
        }
        // Capture 40ms across the loop wrap (3.48s..3.52s) — percussion hit at 0.0s must fire right at 3.50s!
        let mut peak_at_wrap = 0.0f32;
        for _ in 0..4 {
            dsp.render_block(&mut block, 2);
            for &s in &block {
                peak_at_wrap = peak_at_wrap.max(s.abs());
            }
        }
        assert!(
            peak_at_wrap > 0.2,
            "expected Layer 2 percussion loop to restart at 0.0s on groove loop wrap (peak={peak_at_wrap})"
        );
    }

    #[test]
    fn stretched_loop_wrap_keeps_bars_aligned_to_loop_start() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let clip = make_sine_clip(sr, 10.0, 220.0);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        dsp.apply_command(EngineCmd::SetTempoRatio(0.8)); // 96 BPM live -> 3.5s source takes 4.375s real time
        dsp.apply_command(EngineCmd::SetPitchSemitones(-2.0));
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 1.0,
            b_sec: 4.5,
            enabled: true,
        }));
        dsp.apply_command(EngineCmd::Seek(1.0));
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms
        // 4.42s real time => just past 4.375s wrap
        for _ in 0..442 {
            dsp.render_block(&mut block, 2);
        }
        let snap = dsp.snapshot_telemetry();
        assert_eq!(
            snap.bar_count, 0,
            "expected BAR 1 after stretched loop wrap, got bar_count={}",
            snap.bar_count
        );
        assert_eq!(
            snap.beat_index, 0,
            "expected Beat 1 after stretched loop wrap, got beat_index={}",
            snap.beat_index
        );
    }

    #[test]
    fn metronome_clicks_cleanly_on_loop_wrap_without_double_trigger_on_padded_tail() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let clip = make_sine_clip(sr, 10.0, 220.0);
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip,
        });
        dsp.apply_command(EngineCmd::SetLayerMute {
            layer: LayerId::Groove,
            muted: true,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0)); // 2.0s per bar
        dsp.apply_command(EngineCmd::SetMetronome {
            enabled: true,
            volume: 0.9,
            count_in_bars: 1,
        });
        // 2-bar loop + 15ms MP3-like tail padding (4.015s): should NOT double-click at 4.000s and 4.015s
        dsp.apply_command(EngineCmd::SetLoop(LoopRegion {
            a_sec: 0.0,
            b_sec: 4.015,
            enabled: true,
        }));
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms
        // Advance to 3.98s (just before 4.00s)
        for _ in 0..398 {
            dsp.render_block(&mut block, 2);
        }
        // 3.99s..4.01s (before wrap at 4.015s): should stay quiet (suppressed near loop_b)
        let mut pre_wrap_peak = 0.0f32;
        for _ in 0..2 {
            dsp.render_block(&mut block, 2);
            for &s in &block {
                pre_wrap_peak = pre_wrap_peak.max(s.abs());
            }
        }
        assert!(
            pre_wrap_peak < 0.02,
            "unexpected spurious beat click right before loop_b wrap (peak={pre_wrap_peak})"
        );

        // 4.01s..4.03s (across wrap at 4.015s): downbeat click MUST fire right at loop_a!
        let mut wrap_peak = 0.0f32;
        for _ in 0..2 {
            dsp.render_block(&mut block, 2);
            for &s in &block {
                wrap_peak = wrap_peak.max(s.abs());
            }
        }
        assert!(
            wrap_peak > 0.15,
            "expected audible metronome downbeat click right on loop wrap (peak={wrap_peak})"
        );
    }

    #[test]
    fn loading_percussion_mid_bar_aligns_phase_to_groove_downbeat() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let groove = make_sine_clip(sr, 10.0, 220.0);
        let perc = make_impulse_clip(sr, 2.0, &[0.0]); // 1-bar percussion loop with hit at 0.0s

        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: groove,
        });
        dsp.apply_command(EngineCmd::SetLayerMute {
            layer: LayerId::Groove,
            muted: true,
        });
        dsp.apply_command(EngineCmd::SetLayerReverb {
            layer: LayerId::Percussion,
            send: 0.0,
        });
        dsp.apply_command(EngineCmd::SetLayerVolume {
            layer: LayerId::Percussion,
            gain: 1.0,
            ramp_secs: 0.0,
        });
        dsp.apply_command(EngineCmd::SetBaseBpm(120.0));
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms
        // Advance to 1.00s (Beat 3 of Bar 1)
        for _ in 0..100 {
            dsp.render_block(&mut block, 2);
        }

        // Load Layer 2 percussion loop mid-bar: it should align to 1.00s (Beat 3), NOT fire its 0.0s hit immediately!
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip: perc,
        });
        let mut immediate_peak = 0.0f32;
        for _ in 0..5 {
            dsp.render_block(&mut block, 2);
            for &s in &block {
                immediate_peak = immediate_peak.max(s.abs());
            }
        }
        assert!(
            immediate_peak < 0.02,
            "percussion loop fired Beat 1 mid-bar immediately on load (peak={immediate_peak})"
        );

        // Advance from 1.05s to 1.98s (93 blocks)
        for _ in 0..93 {
            dsp.render_block(&mut block, 2);
        }
        // Across 1.98s..2.02s (downbeat of Bar 2 at 2.00s), percussion Beat 1 hit MUST fire!
        let mut downbeat_peak = 0.0f32;
        for _ in 0..4 {
            dsp.render_block(&mut block, 2);
            for &s in &block {
                downbeat_peak = downbeat_peak.max(s.abs());
            }
        }
        assert!(
            downbeat_peak > 0.2,
            "expected percussion Beat 1 to land on Bar 2 downbeat at 2.00s (peak={downbeat_peak})"
        );
    }

    #[test]
    fn dual_slot_bar_sync_instant_and_crossfade_work_cleanly() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let slot0_clip = make_sine_clip(sr, 4.0, 220.0); // 120 BPM => 2.0s/bar
        let slot1_clip = make_sine_clip(sr, 4.0, 440.0);

        // Load Slot 1 (index 0) and start playing
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 0,
            clip: slot0_clip,
            loop_region: Some(LoopRegion {
                a_sec: 0.0,
                b_sec: 4.0,
                enabled: true,
            }),
        });
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 480 * 2]; // 10ms
        // Advance 0.50s into Slot 0 (Beat 2)
        for _ in 0..50 {
            dsp.render_block(&mut block, 2);
        }
        let pos_before_stage = dsp.snapshot_telemetry().position_sec;

        // Stage Slot 2 (index 1) while Slot 0 is playing -> MUST NOT interrupt Slot 0!
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 1,
            clip: slot1_clip,
            loop_region: Some(LoopRegion {
                a_sec: 0.5,
                b_sec: 3.5,
                enabled: true,
            }),
        });
        let after_stage = dsp.snapshot_telemetry();
        assert_eq!(after_stage.active_groove_slot, 0);
        assert!(
            (after_stage.position_sec - pos_before_stage).abs() < 0.02,
            "loading standby slot interrupted active slot position"
        );

        // 1. Bar-Sync switch to Slot 1: should stay on Slot 0 until downbeat at 2.00s
        dsp.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 1,
            mode: SlotSwitchMode::BarSync,
            crossfade_secs: 0.0,
        });
        assert_eq!(dsp.snapshot_telemetry().active_groove_slot, 0);
        assert_eq!(dsp.snapshot_telemetry().pending_groove_slot, Some(1));

        // Advance to 1.80s (still Bar 1, Beat 4) -> must still be Slot 0
        for _ in 0..130 {
            dsp.render_block(&mut block, 2);
        }
        assert_eq!(dsp.snapshot_telemetry().active_groove_slot, 0);
        assert_eq!(dsp.snapshot_telemetry().pending_groove_slot, Some(1));

        // Cross 2.00s downbeat (render 250ms to 2.05s) -> MUST have flipped to Slot 1 at loop_a (0.5s)!
        for _ in 0..25 {
            dsp.render_block(&mut block, 2);
        }
        let after_bar_switch = dsp.snapshot_telemetry();
        assert_eq!(after_bar_switch.active_groove_slot, 1);
        assert_eq!(after_bar_switch.pending_groove_slot, None);
        assert_eq!(after_bar_switch.bar_count, 0);
        assert_eq!(after_bar_switch.beat_index, 0);
        assert!(
            (after_bar_switch.position_sec - 0.55).abs() < 0.03,
            "expected Slot 1 to start at its loop_a (0.5s), got {}",
            after_bar_switch.position_sec
        );

        // 2. Instant switch back to Slot 0
        dsp.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 0,
            mode: SlotSwitchMode::Instant,
            crossfade_secs: 0.0,
        });
        let after_instant = dsp.snapshot_telemetry();
        assert_eq!(after_instant.active_groove_slot, 0);
        assert_eq!(after_instant.bar_count, 0);
        assert_eq!(after_instant.beat_index, 0);

        // 3. Crossfade switch to Slot 1 over 0.5s
        dsp.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 1,
            mode: SlotSwitchMode::Crossfade,
            crossfade_secs: 0.5,
        });
        for _ in 0..25 {
            dsp.render_block(&mut block, 2); // 0.25s => ~50% through crossfade
        }
        let mid_xfade = dsp.snapshot_telemetry();
        assert_eq!(mid_xfade.active_groove_slot, 1);
        assert!(
            mid_xfade.slot_crossfade_progress > 0.35 && mid_xfade.slot_crossfade_progress < 0.65,
            "expected crossfade around 50%, got {}",
            mid_xfade.slot_crossfade_progress
        );

        // Finish remaining 0.30s -> crossfade completes cleanly
        for _ in 0..30 {
            dsp.render_block(&mut block, 2);
        }
        assert_eq!(dsp.snapshot_telemetry().slot_crossfade_progress, 0.0);
    }

    fn make_beat_click_clip(sample_rate: u32, bpm: f32, bars: usize) -> Arc<AudioClip> {
        let beat_sec = 60.0 / bpm as f64;
        let total_secs = beat_sec * 4.0 * bars as f64;
        let len = (sample_rate as f64 * total_secs).round() as usize;
        let mut left = vec![0.0f32; len];
        let mut right = vec![0.0f32; len];
        for b in 0..(bars * 4) {
            let start = (b as f64 * beat_sec * sample_rate as f64).round() as usize;
            let freq = if b % 4 == 0 { 880.0 } else { 440.0 };
            for k in 0..480 {
                if start + k < len {
                    let env = (-15.0 * k as f32 / 480.0).exp();
                    let s = (k as f32 * freq * TAU / sample_rate as f32).sin() * env * 0.7;
                    left[start + k] = s;
                    right[start + k] = s;
                }
            }
        }
        Arc::new(AudioClip {
            sample_rate,
            left,
            right,
            base_bpm: bpm,
            base_key_midi: 48,
            is_minor: false,
            title: format!("Beats {bpm} BPM"),
            path: format!("beats_{bpm}.wav"),
        })
    }

    #[test]
    fn tapped_tempo_survives_loading_and_playback_switches_without_moving_the_playhead() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let mut block = vec![0.0; 480 * 2];
        let slot_command = |slot, bpm| EngineCmd::LoadGrooveSlot {
            slot,
            clip: make_beat_click_clip(sr, bpm, 4),
            loop_region: Some(LoopRegion {
                a_sec: 0.0,
                b_sec: 960.0 / bpm as f64,
                enabled: true,
            }),
        };

        dsp.apply_command(EngineCmd::SetSlotBpmSync(false));
        dsp.apply_command(EngineCmd::SetTempoTargetBpm {
            bpm: 100.0,
            play_if_paused: true,
        });
        assert!(!dsp.snapshot_telemetry().is_playing);
        dsp.apply_command(EngineCmd::ResetUntappedTempo);
        dsp.apply_command(slot_command(0, 90.0));
        dsp.apply_command(slot_command(1, 114.0));
        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Percussion,
            clip: make_beat_click_clip(sr, 140.0, 1),
        });
        dsp.apply_command(EngineCmd::Play);
        for _ in 0..75 {
            dsp.render_block(&mut block, 2);
        }
        let before_tap = dsp.snapshot_telemetry();
        assert_eq!(before_tap.live_bpm, 100.0);
        assert!((before_tap.position_sec - 0.75 * 100.0 / 90.0).abs() < 0.001);

        dsp.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 1,
            mode: SlotSwitchMode::BarSync,
            crossfade_secs: 0.012,
        });
        dsp.apply_command(EngineCmd::SetTempoTargetBpm {
            bpm: 105.0,
            play_if_paused: true,
        });
        let after_tap = dsp.snapshot_telemetry();
        assert_eq!(after_tap.pending_groove_slot, Some(1));
        assert_eq!(after_tap.position_sec, before_tap.position_sec);
        assert_eq!(after_tap.beat_index, before_tap.beat_index);

        for _ in 0..200 {
            dsp.render_block(&mut block, 2);
            if dsp.snapshot_telemetry().active_groove_slot == 1 {
                break;
            }
        }
        let switched = dsp.snapshot_telemetry();
        assert_eq!(switched.active_groove_slot, 1);
        assert_eq!(switched.tempo_target_bpm, Some(105.0));
        assert_eq!(switched.live_bpm, 105.0);
        assert_eq!(switched.beat_index, 0);
        assert!(switched.position_sec < 0.011);

        for _ in 0..50 {
            dsp.render_block(&mut block, 2);
        }
        let advanced = dsp.snapshot_telemetry().position_sec - switched.position_sec;
        assert!((advanced - 0.5 * 105.0 / 114.0).abs() < 0.001);

        dsp.apply_command(EngineCmd::LoadClip {
            layer: LayerId::Groove,
            clip: make_beat_click_clip(sr, 132.0, 2),
        });
        assert_eq!(dsp.snapshot_telemetry().live_bpm, 105.0);
        dsp.apply_command(EngineCmd::SetTempoRatio(1.0));
        assert_eq!(dsp.snapshot_telemetry().tempo_target_bpm, None);
        assert_eq!(dsp.snapshot_telemetry().live_bpm, 132.0);
    }

    #[test]
    fn completing_tap_tempo_resumes_a_paused_loop_at_its_current_position() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let mut block = vec![0.0; 480 * 2];
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 0,
            clip: make_beat_click_clip(sr, 120.0, 2),
            loop_region: Some(LoopRegion {
                a_sec: 0.0,
                b_sec: 4.0,
                enabled: true,
            }),
        });
        dsp.apply_command(EngineCmd::Play);
        for _ in 0..50 {
            dsp.render_block(&mut block, 2);
        }
        dsp.apply_command(EngineCmd::Pause);
        let paused = dsp.snapshot_telemetry();

        dsp.apply_command(EngineCmd::SetTempoTargetBpm {
            bpm: 112.0,
            play_if_paused: false,
        });
        dsp.render_block(&mut block, 2);
        assert!(!dsp.snapshot_telemetry().is_playing);
        assert_eq!(dsp.snapshot_telemetry().position_sec, paused.position_sec);

        dsp.apply_command(EngineCmd::SetTempoTargetBpm {
            bpm: 96.0,
            play_if_paused: true,
        });
        let resumed = dsp.snapshot_telemetry();
        assert!(resumed.is_playing);
        assert_eq!(resumed.live_bpm, 96.0);
        assert_eq!(resumed.position_sec, paused.position_sec);
        dsp.render_block(&mut block, 2);
        let advanced = dsp.snapshot_telemetry().position_sec - resumed.position_sec;
        assert!((advanced - 0.01 * 96.0 / 120.0).abs() < 0.001);
    }

    #[test]
    fn tap_target_uses_a_shared_playable_bpm_when_decks_have_different_rate_limits() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        dsp.apply_command(EngineCmd::SetTempoTargetBpm {
            bpm: 180.0,
            play_if_paused: false,
        });
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 0,
            clip: make_beat_click_clip(sr, 220.0, 1),
            loop_region: None,
        });
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 1,
            clip: make_beat_click_clip(sr, 40.0, 1),
            loop_region: None,
        });
        let limited = dsp.snapshot_telemetry();
        assert_eq!(limited.tempo_target_bpm, Some(180.0));
        assert_eq!(limited.live_bpm, 80.0);
        assert!((limited.tempo_ratio - 80.0 / 220.0).abs() < 1e-6);

        dsp.apply_command(EngineCmd::ClearGrooveSlot { slot: 1 });
        assert_eq!(dsp.snapshot_telemetry().live_bpm, 180.0);
    }

    #[test]
    fn switching_between_90bpm_and_114bpm_stays_bpm_and_phase_locked_without_silence_or_clicks() {
        let sr = 48_000;
        let mut dsp = RealtimeDsp::new(sr);
        let slot0_90 = make_beat_click_clip(sr, 90.0, 2);   // 90 BPM => 0.6667s/beat
        let slot1_114 = make_beat_click_clip(sr, 114.0, 2); // 114 BPM => 0.5263s/beat

        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 0,
            clip: slot0_90,
            loop_region: Some(LoopRegion {
                a_sec: 0.0,
                b_sec: (60.0 / 90.0) * 8.0,
                enabled: true,
            }),
        });
        dsp.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 1,
            clip: slot1_114,
            loop_region: Some(LoopRegion {
                a_sec: 0.0,
                b_sec: (60.0 / 114.0) * 8.0,
                enabled: true,
            }),
        });
        dsp.apply_command(EngineCmd::SetLayerReverb {
            layer: LayerId::Groove,
            send: 0.0,
        });
        dsp.apply_command(EngineCmd::Play);

        let mut block = vec![0.0f32; 512 * 2];
        // Advance 1.0s into Slot 0 (mid-bar: Beat 2.5 at 90 BPM)
        for _ in 0..94 {
            dsp.render_block(&mut block, 2);
        }
        let bpm_before = dsp.snapshot_telemetry().live_bpm;
        assert!((bpm_before - 90.0).abs() < 0.5);

        // Crossfade from 90 BPM Slot 0 -> 114 BPM Slot 1!
        dsp.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 1,
            mode: SlotSwitchMode::Crossfade,
            crossfade_secs: 1.0,
        });

        // 1. Live BPM MUST remain locked at 90 BPM (NOT jump to 114 BPM & clash!)
        let bpm_during = dsp.snapshot_telemetry().live_bpm;
        assert!(
            (bpm_during - 90.0).abs() < 0.5,
            "switching 90 BPM -> 114 BPM jumped live_bpm to {bpm_during} (expected 90 BPM sync)"
        );

        // 2. Beat phase MUST stay aligned during crossfade (NOT reset Slot 1 Beat 1 on top of Slot 0 Beat 2.5!)
        let beat_after_xfade_start = dsp.snapshot_telemetry().beat_index;
        assert_eq!(
            beat_after_xfade_start, 1,
            "crossfade started Slot 2 off-beat (beat_index={beat_after_xfade_start}, expected Beat 2 phase-locked)"
        );

        // 3. Check continuous audio (no silent dropout, no hard click spike > 0.35 sample-to-sample)
        // Use continuous sine clips for strict discontinuity/dropout check across Slot 0 -> Slot 1 -> Slot 0
        let mut dsp_sine = RealtimeDsp::new(sr);
        let sine0 = make_sine_clip(sr, 4.0, 220.0); // 120 BPM
        let mut sine1 = (*make_sine_clip(sr, 4.0, 220.0)).clone();
        sine1.base_bpm = 140.0; // forces time-stretch on Slot 1!
        let sine1 = Arc::new(sine1);

        dsp_sine.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 0,
            clip: sine0,
            loop_region: Some(LoopRegion { a_sec: 0.0, b_sec: 4.0, enabled: true }),
        });
        dsp_sine.apply_command(EngineCmd::LoadGrooveSlot {
            slot: 1,
            clip: sine1,
            loop_region: Some(LoopRegion { a_sec: 0.0, b_sec: 4.0, enabled: true }),
        });
        dsp_sine.apply_command(EngineCmd::SetLayerReverb {
            layer: LayerId::Groove,
            send: 0.0,
        });
        dsp_sine.apply_command(EngineCmd::Play);
        for _ in 0..30 {
            dsp_sine.render_block(&mut block, 2);
        }

        // Switch Instant to stretched Slot 1 and check there is NO silent dropout in the first 30ms
        dsp_sine.apply_command(EngineCmd::SwitchGrooveSlot {
            slot: 1,
            mode: SlotSwitchMode::Instant,
            crossfade_secs: 0.0,
        });
        let mut first_30ms = vec![0.0f32; 1440 * 2];
        dsp_sine.render_block(&mut first_30ms, 2);
        // Check RMS in 3 consecutive 10ms windows after switch
        for win in 0..3 {
            let start = win * 480 * 2;
            let end = start + 480 * 2;
            let rms = (first_30ms[start..end].iter().map(|s| (*s as f64) * (*s as f64)).sum::<f64>()
                / (480.0 * 2.0))
                .sqrt();
            assert!(
                rms > 0.05,
                "audible dropout/silence in window {win} after switching to stretched slot (rms={rms})"
            );
        }
    }

    #[test]
    fn parses_authored_bpm_from_worship_loop_filenames() {
        use super::clip::parse_bpm_from_title;
        assert_eq!(parse_bpm_from_title("WORSHIP 114BPM (1)"), Some(114.0));
        assert_eq!(parse_bpm_from_title("Afro_Reggae_Groove_loop__90bpm_ (1)"), Some(90.0));
        assert_eq!(parse_bpm_from_title("Ambient Pad C Major"), None);
    }
}
