pub mod audio;
pub mod commands;
pub mod midi;

use audio::engine::AudioEngineHandle;
use audio::types::Telemetry;
use commands::AppState;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut engine =
        AudioEngineHandle::start().expect("failed to initialize WorshipFlow audio engine");

    let telemetry_rx = Arc::new(Mutex::new(engine.telemetry_rx.take()));
    let telemetry_sink: Arc<Mutex<Option<Channel<Telemetry>>>> = Arc::new(Mutex::new(None));

    // Dedicated 30 Hz telemetry forwarder: wait-free triple_buffer -> Tauri Channel<Telemetry>
    {
        let rx_clone = Arc::clone(&telemetry_rx);
        let sink_clone = Arc::clone(&telemetry_sink);
        std::thread::Builder::new()
            .name("worshipflow-telemetry".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(33));
                let snapshot = rx_clone
                    .lock()
                    .ok()
                    .and_then(|mut guard| guard.as_mut().map(|rx| *rx.read()));
                if let Some(snap) = snapshot {
                    if let Ok(guard) = sink_clone.lock() {
                        if let Some(ch) = guard.as_ref() {
                            let _ = ch.send(snap);
                        }
                    }
                }
            })
            .expect("failed to spawn telemetry thread");
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(move |app| {
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("grooveshift-cache");
            app.manage(AppState {
                engine: Mutex::new(engine),
                midi: Mutex::new(crate::midi::MidiHub::new(commands::restore_midi_bindings(app.handle()))),
                midi_sink: Arc::new(Mutex::new(None)),
                midi_scenes: Arc::new(Mutex::new(Vec::new())),
                telemetry_rx,
                loaded_clips: Mutex::new([None, None]),
                loaded_groove_slots: Mutex::new([None, None]),
                clip_cache: Mutex::new(VecDeque::new()),
                cache_dir,
                telemetry_sink,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_engine_info,
            commands::list_output_devices,
            commands::set_output_device,
            commands::get_disk_cache_stats,
            commands::clear_audio_disk_cache,
            commands::prewarm_audio_file,
            commands::play,
            commands::pause,
            commands::stop,
            commands::seek,
            commands::set_master_volume,
            commands::set_tempo,
            commands::reset_untapped_tempo,
            commands::set_tempo_target_bpm,
            commands::set_base_bpm,
            commands::set_pitch,
            commands::set_preserve_formants,
            commands::set_groove_follow_key,
            commands::set_loop_region,
            commands::cue_section,
            commands::load_audio_file,
            commands::load_groove_slot,
            commands::switch_groove_slot,
            commands::set_slot_bpm_sync,
            commands::clear_groove_slot,
            commands::clear_layer_clip,
            commands::set_layer_volume,
            commands::set_layer_mute,
            commands::set_layer_filter,
            commands::set_layer_reverb,
            commands::arm_layer_bar_sync,
            commands::apply_scene,
            commands::set_pad_enabled,
            commands::set_pad_key,
            commands::set_pad_warmth,
            commands::trigger_oneshot,
            commands::set_eq,
            commands::set_vocal_reduce,
            commands::set_metronome,
            commands::trigger_count_in,
            commands::set_click_routing,
            commands::test_click_output,
            commands::set_percussion_pattern_mode,
            commands::set_pattern_step,
            commands::set_pattern,
            commands::set_pattern_swing,
            commands::set_pattern_length,
            commands::set_pattern_steps_per_bar,
            commands::clear_pattern,
            commands::set_pattern_record,
            commands::trigger_drum_voice,
            commands::list_midi_inputs,
            commands::midi_status,
            commands::subscribe_midi,
            commands::set_midi_scenes,
            commands::connect_midi_input,
            commands::disconnect_midi_input,
            commands::list_midi_bindings,
            commands::start_midi_learn,
            commands::cancel_midi_learn,
            commands::clear_midi_binding,
            commands::reset_midi_bindings,
            commands::midi_notify_value,
            commands::export_wav,
            commands::subscribe_telemetry,
        ])
        .run(tauri::generate_context!())
        .expect("error while running WorshipFlow");
}
