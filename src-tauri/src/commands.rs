use crate::audio::cache::{
    clear_disk_cache, get_cache_stats, read_cached_clip, write_cached_clip, DiskCacheStats,
};
use crate::audio::clip::{compute_waveform_peaks, load_audio_clip};
use crate::audio::engine::AudioEngineHandle;
use crate::audio::exporter::{render_offline_wav, ExportResult};
use crate::audio::types::{
    midi_to_key_name, AudioClip, ClipMetadata, EngineCmd, ExportRequest, LayerId, LoopRegion,
    SceneMix, SlotSwitchMode, Telemetry,
};
use serde::Serialize;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{ipc::Channel, State};
use triple_buffer::Output;

const CLIP_CACHE_CAPACITY: usize = 8;

pub struct CachedClip {
    pub path: String,
    pub clip: Arc<AudioClip>,
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EngineInfo {
    pub sample_rate: u32,
    pub device_name: String,
}

pub struct AppState {
    /// Only touched by Tauri IPC threads — NEVER by the cpal real-time audio callback.
    pub engine: Mutex<AudioEngineHandle>,
    /// Swappable telemetry reader so live audio device switches keep the 30 Hz ticker working.
    pub telemetry_rx: Arc<Mutex<Option<Output<Telemetry>>>>,
    /// Retained clips for offline WAV export and seamless device re-initialization (`[0] = Groove`, `[1] = Percussion`).
    pub loaded_clips: Mutex<[Option<Arc<AudioClip>>; 2]>,
    /// Retained clips for the two hot-swappable groove quick-switch slots (`[0] = Slot 1`, `[1] = Slot 2`).
    pub loaded_groove_slots: Mutex<[Option<Arc<AudioClip>>; 2]>,
    /// LRU cache of recently decoded clips so queue/setlist switching is instant (< 1 ms).
    pub clip_cache: Mutex<VecDeque<CachedClip>>,
    /// Persistent on-disk binary cache directory (survives app restarts).
    pub cache_dir: PathBuf,
    /// Active 30 Hz telemetry channel sink pushed from the background ticker thread.
    pub telemetry_sink: Arc<Mutex<Option<Channel<Telemetry>>>>,
}

/// Shared loader: checks 1) in-memory LRU (< 1ms), 2) persistent SSD cache (~50-150ms),
/// 3) Symphonia decode + analysis (writes SSD cache asynchronously on a background thread).
async fn load_or_decode_cached(
    state: &State<'_, AppState>,
    path: &str,
) -> Result<(Arc<AudioClip>, Vec<f32>), String> {
    // 1. Check in-memory LRU cache (< 1 ms)
    let mem_hit = {
        let mut cache = state.clip_cache.lock().map_err(|e| e.to_string())?;
        if let Some(idx) = cache.iter().position(|c| c.path == path) {
            let entry = cache.remove(idx).unwrap();
            let res = (Arc::clone(&entry.clip), entry.peaks.clone());
            cache.push_front(entry);
            Some(res)
        } else {
            None
        }
    };
    if let Some(hit) = mem_hit {
        return Ok(hit);
    }

    // 2. Check persistent SSD cache, or decode cold via Symphonia
    let target_sr = {
        let eng = state.engine.lock().map_err(|e| e.to_string())?;
        eng.sample_rate
    };
    let path_buf = PathBuf::from(path);
    let cache_dir = state.cache_dir.clone();

    let (clip, peaks, from_disk_cache) = tauri::async_runtime::spawn_blocking(move || {
        if let Some((cached_clip, cached_peaks)) = read_cached_clip(&cache_dir, &path_buf) {
            return Ok::<_, crate::audio::clip::ClipLoadError>((cached_clip, cached_peaks, true));
        }
        let clip = load_audio_clip(&path_buf, target_sr)?;
        let peaks = compute_waveform_peaks(&clip.left, &clip.right, 2400);
        Ok((clip, peaks, false))
    })
    .await
    .map_err(|e| format!("Loader thread failed: {e}"))?
    .map_err(|e| e.to_string())?;

    let arc_clip = Arc::new(clip);

    // 3. Persist newly decoded clip to SSD in a detached thread (0 ms added to load time)
    if !from_disk_cache {
        let write_dir = state.cache_dir.clone();
        let write_clip = Arc::clone(&arc_clip);
        let write_peaks = peaks.clone();
        std::thread::Builder::new()
            .name("grooveshift-cache-writer".into())
            .spawn(move || {
                write_cached_clip(&write_dir, &write_clip, &write_peaks);
            })
            .ok();
    }

    // 4. Insert into in-memory LRU cache
    if let Ok(mut cache) = state.clip_cache.lock() {
        cache.retain(|c| c.path != path);
        while cache.len() >= CLIP_CACHE_CAPACITY {
            cache.pop_back();
        }
        cache.push_front(CachedClip {
            path: path.to_string(),
            clip: Arc::clone(&arc_clip),
            peaks: peaks.clone(),
        });
    }

    Ok((arc_clip, peaks))
}

fn push_cmd(state: &State<'_, AppState>, cmd: EngineCmd) -> Result<(), String> {
    let mut eng = state.engine.lock().map_err(|e| e.to_string())?;
    // Drain retired clips so they drop safely on a non-realtime IPC thread
    while eng.gc_rx.pop().is_ok() {}
    eng.cmd_tx
        .push(cmd)
        .map_err(|_| "Audio command queue full".to_string())
}

#[tauri::command]
pub fn get_engine_info(state: State<'_, AppState>) -> Result<EngineInfo, String> {
    let eng = state.engine.lock().map_err(|e| e.to_string())?;
    Ok(EngineInfo {
        sample_rate: eng.sample_rate,
        device_name: eng.device_name.clone(),
    })
}

#[tauri::command]
pub fn list_output_devices() -> Vec<String> {
    AudioEngineHandle::list_output_devices()
}

#[tauri::command]
pub fn set_output_device(
    state: State<'_, AppState>,
    device_name: Option<String>,
) -> Result<EngineInfo, String> {
    let mut new_engine = AudioEngineHandle::start_with_device(device_name.as_deref())
        .map_err(|e| format!("Failed to open audio device: {e}"))?;

    let new_rx = new_engine.telemetry_rx.take();
    let info = EngineInfo {
        sample_rate: new_engine.sample_rate,
        device_name: new_engine.device_name.clone(),
    };

    // Re-attach currently loaded Groove slots & Percussion clips onto the new stream
    if let Ok(slots) = state.loaded_groove_slots.lock() {
        for (idx, maybe_clip) in slots.iter().enumerate() {
            if let Some(clip) = maybe_clip {
                let _ = new_engine.cmd_tx.push(EngineCmd::LoadGrooveSlot {
                    slot: idx as u8,
                    clip: Arc::clone(clip),
                    loop_region: None,
                });
            }
        }
    }
    if let Ok(clips) = state.loaded_clips.lock() {
        if let Some(clip) = &clips[1] {
            let _ = new_engine.cmd_tx.push(EngineCmd::LoadClip {
                layer: LayerId::Percussion,
                clip: Arc::clone(clip),
            });
        }
    }

    // Swap telemetry receiver for the 30 Hz background ticker
    if let Ok(mut rx_slot) = state.telemetry_rx.lock() {
        *rx_slot = new_rx;
    }

    // Swap active engine (dropping old cpal stream off the audio thread)
    {
        let mut eng = state.engine.lock().map_err(|e| e.to_string())?;
        *eng = new_engine;
    }

    Ok(info)
}

#[tauri::command]
pub fn get_disk_cache_stats(state: State<'_, AppState>) -> DiskCacheStats {
    get_cache_stats(&state.cache_dir)
}

#[tauri::command]
pub fn clear_audio_disk_cache(state: State<'_, AppState>) -> Result<DiskCacheStats, String> {
    if let Ok(mut cache) = state.clip_cache.lock() {
        cache.clear();
    }
    Ok(clear_disk_cache(&state.cache_dir))
}

/// Decodes and caches a track in the background without interrupting active playback.
#[tauri::command]
pub async fn prewarm_audio_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<ClipMetadata, String> {
    let (arc_clip, peaks) = load_or_decode_cached(&state, &path).await?;

    Ok(ClipMetadata {
        layer: LayerId::Groove,
        title: arc_clip.title.clone(),
        path: arc_clip.path.clone(),
        duration_sec: arc_clip.duration_sec(),
        sample_rate: arc_clip.sample_rate,
        detected_bpm: arc_clip.base_bpm,
        detected_key_midi: arc_clip.base_key_midi,
        is_minor: arc_clip.is_minor,
        key_name: midi_to_key_name(arc_clip.base_key_midi, arc_clip.is_minor),
        peaks,
    })
}

#[tauri::command]
pub fn play(state: State<'_, AppState>) -> Result<(), String> {
    push_cmd(&state, EngineCmd::Play)
}

#[tauri::command]
pub fn pause(state: State<'_, AppState>) -> Result<(), String> {
    push_cmd(&state, EngineCmd::Pause)
}

#[tauri::command]
pub fn stop(state: State<'_, AppState>) -> Result<(), String> {
    push_cmd(&state, EngineCmd::Stop)
}

#[tauri::command]
pub fn seek(state: State<'_, AppState>, seconds: f64) -> Result<(), String> {
    push_cmd(&state, EngineCmd::Seek(seconds.max(0.0)))
}

#[tauri::command]
pub fn set_master_volume(state: State<'_, AppState>, volume: f32) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetMasterVolume(volume.clamp(0.0, 1.5)))
}

#[tauri::command]
pub fn set_tempo(state: State<'_, AppState>, ratio: f32) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetTempoRatio(ratio.clamp(0.25, 2.0)))
}

#[tauri::command]
pub fn reset_untapped_tempo(state: State<'_, AppState>) -> Result<(), String> {
    push_cmd(&state, EngineCmd::ResetUntappedTempo)
}

#[tauri::command]
pub fn set_tempo_target_bpm(
    state: State<'_, AppState>,
    bpm: f32,
    play_if_paused: Option<bool>,
) -> Result<(), String> {
    if !bpm.is_finite() || !(40.0..=220.0).contains(&bpm) {
        return Err("Tap tempo must be between 40 and 220 BPM".into());
    }
    push_cmd(
        &state,
        EngineCmd::SetTempoTargetBpm {
            bpm,
            play_if_paused: play_if_paused.unwrap_or(false),
        },
    )
}

#[tauri::command]
pub fn set_base_bpm(state: State<'_, AppState>, bpm: f32) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetBaseBpm(bpm.clamp(40.0, 220.0)))
}

#[tauri::command]
pub fn set_pitch(state: State<'_, AppState>, semitones: f32) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetPitchSemitones(semitones.clamp(-12.0, 12.0)),
    )
}

#[tauri::command]
pub fn set_preserve_formants(state: State<'_, AppState>, preserve: bool) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetPreserveFormants(preserve))
}

#[tauri::command]
pub fn set_groove_follow_key(state: State<'_, AppState>, follow: bool) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetGrooveFollowKey(follow))
}

#[tauri::command]
pub fn set_loop_region(state: State<'_, AppState>, region: LoopRegion) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetLoop(region))
}

#[tauri::command]
pub async fn load_audio_file(
    state: State<'_, AppState>,
    layer: LayerId,
    path: String,
) -> Result<ClipMetadata, String> {
    let (arc_clip, peaks) = load_or_decode_cached(&state, &path).await?;

    let meta = ClipMetadata {
        layer,
        title: arc_clip.title.clone(),
        path: arc_clip.path.clone(),
        duration_sec: arc_clip.duration_sec(),
        sample_rate: arc_clip.sample_rate,
        detected_bpm: arc_clip.base_bpm,
        detected_key_midi: arc_clip.base_key_midi,
        is_minor: arc_clip.is_minor,
        key_name: midi_to_key_name(arc_clip.base_key_midi, arc_clip.is_minor),
        peaks,
    };

    if matches!(layer, LayerId::Groove | LayerId::Percussion) {
        let mut clips = state.loaded_clips.lock().map_err(|e| e.to_string())?;
        clips[layer.index()] = Some(Arc::clone(&arc_clip));
    }
    if layer == LayerId::Groove {
        if let Ok(mut slots) = state.loaded_groove_slots.lock() {
            slots[0] = Some(Arc::clone(&arc_clip));
        }
    }

    push_cmd(
        &state,
        EngineCmd::LoadClip {
            layer,
            clip: arc_clip,
        },
    )?;

    Ok(meta)
}

/// Decodes (or hits RAM/SSD cache in <1 ms) and loads a track into quick-switch
/// Groove Slot 0 or 1 without interrupting the currently playing slot.
#[tauri::command]
pub async fn load_groove_slot(
    state: State<'_, AppState>,
    slot: u8,
    path: String,
    loop_region: Option<LoopRegion>,
) -> Result<ClipMetadata, String> {
    let idx = (slot as usize).min(1);
    let (arc_clip, peaks) = load_or_decode_cached(&state, &path).await?;

    let meta = ClipMetadata {
        layer: LayerId::Groove,
        title: arc_clip.title.clone(),
        path: arc_clip.path.clone(),
        duration_sec: arc_clip.duration_sec(),
        sample_rate: arc_clip.sample_rate,
        detected_bpm: arc_clip.base_bpm,
        detected_key_midi: arc_clip.base_key_midi,
        is_minor: arc_clip.is_minor,
        key_name: midi_to_key_name(arc_clip.base_key_midi, arc_clip.is_minor),
        peaks,
    };

    if let Ok(mut slots) = state.loaded_groove_slots.lock() {
        slots[idx] = Some(Arc::clone(&arc_clip));
    }
    if let Ok(mut clips) = state.loaded_clips.lock() {
        if clips[0].is_none() || idx == 0 {
            clips[0] = Some(Arc::clone(&arc_clip));
        }
    }

    let effective_loop = loop_region.unwrap_or(LoopRegion {
        a_sec: 0.0,
        b_sec: arc_clip.duration_sec(),
        enabled: true,
    });

    push_cmd(
        &state,
        EngineCmd::LoadGrooveSlot {
            slot: idx as u8,
            clip: arc_clip,
            loop_region: Some(effective_loop),
        },
    )?;

    Ok(meta)
}

#[tauri::command]
pub fn switch_groove_slot(
    state: State<'_, AppState>,
    slot: u8,
    mode: SlotSwitchMode,
    crossfade_secs: Option<f32>,
) -> Result<(), String> {
    let idx = (slot as usize).min(1);
    if let (Ok(slots), Ok(mut clips)) = (
        state.loaded_groove_slots.lock(),
        state.loaded_clips.lock(),
    ) {
        if let Some(clip) = &slots[idx] {
            clips[0] = Some(Arc::clone(clip));
        }
    }
    push_cmd(
        &state,
        EngineCmd::SwitchGrooveSlot {
            slot: idx as u8,
            mode,
            crossfade_secs: crossfade_secs.unwrap_or(1.5),
        },
    )
}

#[tauri::command]
pub fn set_slot_bpm_sync(state: State<'_, AppState>, sync: bool) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetSlotBpmSync(sync))
}

#[tauri::command]
pub fn clear_groove_slot(state: State<'_, AppState>, slot: u8) -> Result<(), String> {
    let idx = (slot as usize).min(1);
    if let Ok(mut slots) = state.loaded_groove_slots.lock() {
        slots[idx] = None;
    }
    push_cmd(&state, EngineCmd::ClearGrooveSlot { slot: idx as u8 })
}

#[tauri::command]
pub fn clear_layer_clip(state: State<'_, AppState>, layer: LayerId) -> Result<(), String> {
    if matches!(layer, LayerId::Groove | LayerId::Percussion) {
        let mut clips = state.loaded_clips.lock().map_err(|e| e.to_string())?;
        clips[layer.index()] = None;
    }
    push_cmd(&state, EngineCmd::ClearClip { layer })
}

#[tauri::command]
pub fn set_layer_volume(
    state: State<'_, AppState>,
    layer: LayerId,
    gain: f32,
    ramp_secs: Option<f32>,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetLayerVolume {
            layer,
            gain: gain.clamp(0.0, 1.5),
            ramp_secs: ramp_secs.unwrap_or(0.03),
        },
    )
}

#[tauri::command]
pub fn set_layer_mute(
    state: State<'_, AppState>,
    layer: LayerId,
    muted: bool,
) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetLayerMute { layer, muted })
}

#[tauri::command]
pub fn set_layer_filter(
    state: State<'_, AppState>,
    layer: LayerId,
    cutoff_hz: f32,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetLayerFilter {
            layer,
            cutoff_hz: cutoff_hz.clamp(120.0, 20_000.0),
        },
    )
}

#[tauri::command]
pub fn set_layer_reverb(
    state: State<'_, AppState>,
    layer: LayerId,
    send: f32,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetLayerReverb {
            layer,
            send: send.clamp(0.0, 1.0),
        },
    )
}

#[tauri::command]
pub fn arm_layer_bar_sync(
    state: State<'_, AppState>,
    layer: LayerId,
    active: bool,
) -> Result<(), String> {
    push_cmd(&state, EngineCmd::ArmLayerBarSync { layer, active })
}

#[tauri::command]
pub fn apply_scene(state: State<'_, AppState>, scene: SceneMix) -> Result<(), String> {
    push_cmd(&state, EngineCmd::ApplyScene(scene))
}

#[tauri::command]
pub fn set_pad_enabled(
    state: State<'_, AppState>,
    enabled: bool,
    ramp_secs: Option<f32>,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetPadEnabled {
            enabled,
            ramp_secs: ramp_secs.unwrap_or(1.8),
        },
    )
}

#[tauri::command]
pub fn set_pad_key(
    state: State<'_, AppState>,
    root_midi: i32,
    is_minor: bool,
    bridge_secs: Option<f32>,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetPadKey {
            root_midi,
            is_minor,
            bridge_secs: bridge_secs.unwrap_or(2.4),
        },
    )
}

#[tauri::command]
pub fn set_pad_warmth(state: State<'_, AppState>, warmth: f32) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetPadWarmth(warmth.clamp(0.0, 1.0)))
}

#[tauri::command]
pub fn trigger_oneshot(state: State<'_, AppState>, id: u8) -> Result<(), String> {
    push_cmd(&state, EngineCmd::TriggerOneShot(id))
}

#[tauri::command]
pub fn set_eq(
    state: State<'_, AppState>,
    low_db: f32,
    mid_db: f32,
    high_db: f32,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetEq {
            low_db,
            mid_db,
            high_db,
        },
    )
}

#[tauri::command]
pub fn set_vocal_reduce(state: State<'_, AppState>, amount: f32) -> Result<(), String> {
    push_cmd(&state, EngineCmd::SetVocalReduce(amount.clamp(0.0, 1.0)))
}

#[tauri::command]
pub fn set_metronome(
    state: State<'_, AppState>,
    enabled: bool,
    volume: f32,
    count_in_bars: u8,
) -> Result<(), String> {
    push_cmd(
        &state,
        EngineCmd::SetMetronome {
            enabled,
            volume,
            count_in_bars,
        },
    )
}

#[tauri::command]
pub fn trigger_count_in(state: State<'_, AppState>) -> Result<(), String> {
    push_cmd(&state, EngineCmd::TriggerCountIn)
}

#[tauri::command]
pub async fn export_wav(
    state: State<'_, AppState>,
    request: ExportRequest,
) -> Result<ExportResult, String> {
    let sr = {
        let eng = state.engine.lock().map_err(|e| e.to_string())?;
        eng.sample_rate
    };
    let (groove, perc) = {
        let clips = state.loaded_clips.lock().map_err(|e| e.to_string())?;
        (clips[0].clone(), clips[1].clone())
    };

    tauri::async_runtime::spawn_blocking(move || render_offline_wav(&request, sr, groove, perc))
        .await
        .map_err(|e| format!("Export worker failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn subscribe_telemetry(
    state: State<'_, AppState>,
    on_tick: Channel<Telemetry>,
) -> Result<(), String> {
    let mut sink = state.telemetry_sink.lock().map_err(|e| e.to_string())?;
    *sink = Some(on_tick);
    Ok(())
}
