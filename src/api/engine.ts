import { Channel, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { load as loadStore, Store } from "@tauri-apps/plugin-store";

export type LayerId = "groove" | "percussion" | "pad";

export type SlotSwitchMode = "bar_sync" | "instant" | "crossfade";

export interface LoopRegion {
  a_sec: number;
  b_sec: number;
  enabled: boolean;
}

export interface SongSection {
  id: string;
  name: string;
  startSec: number;
  endSec: number;
}

export type ClickRouting = "main" | "split" | "aux";

export interface PercussionPattern {
  steps_per_bar: number;
  length_steps: number;
  swing: number;
  grid: number[][];
}

export interface SavedPattern {
  id: string;
  name: string;
  pattern: PercussionPattern;
  extraVoices?: number[];
}

export interface SceneMix {
  volumes: [number, number, number];
  lpf_hz: [number, number, number];
  reverb_send: [number, number, number];
  crossfade_secs: number;
}

export interface ClipMetadata {
  layer: LayerId;
  title: string;
  path: string;
  duration_sec: number;
  sample_rate: number;
  detected_bpm: number;
  detected_key_midi: number;
  is_minor: boolean;
  key_name: string;
  peaks: number[];
}

export interface Telemetry {
  is_playing: boolean;
  track_ended: boolean;
  position_sec: number;
  duration_sec: number;
  live_bpm: number;
  tempo_ratio: number;
  tempo_target_bpm: number | null;
  beat_index: number;
  bar_count: number;
  layer_peaks: [number, number, number];
  master_peak: number;
  percussion_active: boolean;
  percussion_sync_pending: boolean;
  pad_active: boolean;
  count_in_remaining_beats: number;
  active_groove_slot: number;
  pending_groove_slot: number | null;
  pending_section: LoopRegion | null;
  cued_section: LoopRegion | null;
  section_revision: number;
  slot_crossfade_progress: number;
  /** Layer 2 step sequencer: is it the active source, and where is the playhead. */
  pattern_mode: boolean;
  pattern_step: number;
  pattern_recording: boolean;
  /** Bumped on each step-record write; names the step that was just written. */
  record_revision: number;
  record_voice: number;
  record_step: number;
  record_velocity: number;
}

export interface EngineInfo {
  sample_rate: number;
  output_channels: number;
  device_name: string;
}

export interface DiskCacheStats {
  files: number;
  total_bytes: number;
  cache_dir: string;
}

export interface ExportRequest {
  output_path: string;
  duration_secs: number;
  bit_depth: 16 | 24;
  tempo_ratio: number;
  percussion_pattern?: PercussionPattern;
  percussion_pattern_active?: boolean;
  pitch_semitones: number;
  groove_follow_key: boolean;
  loop_region: LoopRegion;
  volumes: [number, number, number];
  lpf_hz: [number, number, number];
  reverb_send: [number, number, number];
  pad_enabled: boolean;
  pad_root_midi: number;
  pad_is_minor: boolean;
  pad_warmth: number;
  eq_low_db: number;
  eq_mid_db: number;
  eq_high_db: number;
  vocal_reduce: number;
}

export interface ExportResult {
  output_path: string;
  sample_rate: number;
  bit_depth: number;
  duration_secs: number;
  frames_written: number;
}

export type RepeatMode = "off" | "all" | "one";

export interface QueueTrack {
  id: string;
  title: string;
  path: string;
  durationSec?: number;
  detectedBpm?: number;
  keyName?: string;
}

export interface SetlistItem {
  id: string;
  name: string;
  groovePath: string | null;
  percussionPath: string | null;
  baseBpm: number;
  tempoPercent: number;
  keyMidi: number;
  isMinor: boolean;
  pitchSemitones: number;
  grooveFollowKey: boolean;
  loopRegion: LoopRegion;
  vocalReduce: number;
  padWarmth: number;
}

export const KEY_NAMES = [
  "C",
  "C#",
  "D",
  "Eb",
  "E",
  "F",
  "F#",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

export function formatKeyName(midi: number, isMinor: boolean): string {
  const pc = ((midi % 12) + 12) % 12;
  return `${KEY_NAMES[pc]}${isMinor ? "m" : ""}`;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = Math.floor(sec % 60);
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
  }
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

export function extractFileTitle(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  const name = parts[parts.length - 1] || filePath;
  return name.replace(/\.[^/.]+$/, "") || name;
}

/* ── MIDI control surface ─────────────────────────────────────────────── */

export type MidiTrigger =
  | { kind: "note"; channel: number; note: number }
  | { kind: "cc"; channel: number; controller: number }
  | { kind: "program_change"; channel: number; program: number };

export type MidiAction =
  | { kind: "toggle_play" }
  | { kind: "tap_tempo" }
  | { kind: "stop" }
  | { kind: "trigger_count_in" }
  | { kind: "toggle_pad" }
  | { kind: "arm_percussion_bar_sync" }
  | { kind: "trigger_one_shot"; id: number }
  | { kind: "apply_scene"; index: number }
  | { kind: "set_master_volume" }
  | { kind: "set_layer_volume"; layer: LayerId }
  | { kind: "set_layer_filter"; layer: LayerId }
  | { kind: "trigger_drum"; voice: number }
  | { kind: "toggle_pattern_record" };

export interface MidiBinding {
  trigger: MidiTrigger;
  action: MidiAction;
}

export interface MidiPortInfo {
  id: string;
  name: string;
}

export interface MidiFeedback {
  trigger: MidiTrigger;
  label: string;
  value: number;
  /** True when this message completed a pending Learn. */
  learned: boolean;
  tap_timestamp_us: number | null;
  error: string | null;
}

/** Stable key for comparing actions across the IPC boundary. */
export function midiActionKey(action: MidiAction): string {
  if ("id" in action) return `${action.kind}:${action.id}`;
  if ("index" in action) return `${action.kind}:${action.index}`;
  if ("layer" in action) return `${action.kind}:${action.layer}`;
  return action.kind;
}

export function describeMidiTrigger(t: MidiTrigger): string {
  if (t.kind === "note") return `Note ${t.note} · ch${t.channel + 1}`;
  if (t.kind === "cc") return `CC ${t.controller} · ch${t.channel + 1}`;
  return `PC ${t.program} · ch${t.channel + 1}`;
}

export const engineApi = {
  getEngineInfo: () => invoke<EngineInfo>("get_engine_info"),
  listOutputDevices: () => invoke<string[]>("list_output_devices"),
  setOutputDevice: (deviceName: string | null) =>
    invoke<EngineInfo>("set_output_device", { deviceName }),
  getDiskCacheStats: () => invoke<DiskCacheStats>("get_disk_cache_stats"),
  clearAudioDiskCache: () => invoke<DiskCacheStats>("clear_audio_disk_cache"),
  prewarmAudioFile: (path: string) =>
    invoke<ClipMetadata>("prewarm_audio_file", { path }),
  play: () => invoke<void>("play"),
  pause: () => invoke<void>("pause"),
  stop: () => invoke<void>("stop"),
  seek: (seconds: number) => invoke<void>("seek", { seconds }),
  setMasterVolume: (volume: number) => invoke<void>("set_master_volume", { volume }),
  setTempo: (percent: number) => invoke<void>("set_tempo", { ratio: percent / 100 }),
  resetUntappedTempo: () => invoke<void>("reset_untapped_tempo"),
  setTempoTargetBpm: (bpm: number, playIfPaused = false) =>
    invoke<void>("set_tempo_target_bpm", { bpm, playIfPaused }),
  setBaseBpm: (bpm: number) => invoke<void>("set_base_bpm", { bpm }),
  setPitch: (semitones: number) => invoke<void>("set_pitch", { semitones }),
  setPreserveFormants: (preserve: boolean) =>
    invoke<void>("set_preserve_formants", { preserve }),
  setGrooveFollowKey: (follow: boolean) =>
    invoke<void>("set_groove_follow_key", { follow }),
  setLoopRegion: (region: LoopRegion) => invoke<void>("set_loop_region", { region }),
  cueSection: (region: LoopRegion | null) => invoke<void>("cue_section", { region }),

  async pickAndLoadTrack(layer: LayerId): Promise<ClipMetadata | null> {
    const selected = await open({
      multiple: false,
      title: layer === "groove" ? "Load Main Groove Track" : "Load Percussion Loop",
      filters: [
        {
          name: "Audio Files",
          extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "aiff"],
        },
      ],
    });
    if (typeof selected !== "string") return null;
    return invoke<ClipMetadata>("load_audio_file", { layer, path: selected });
  },

  async pickQueueFiles(): Promise<string[]> {
    const selected = await open({
      multiple: true,
      title: "Add Tracks to Up Next Queue",
      filters: [
        {
          name: "Audio Files",
          extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "aiff"],
        },
      ],
    });
    if (Array.isArray(selected)) return selected;
    if (typeof selected === "string") return [selected];
    return [];
  },

  loadAudioFile: (layer: LayerId, path: string) =>
    invoke<ClipMetadata>("load_audio_file", { layer, path }),

  loadGrooveSlot: (slot: 0 | 1, path: string, loopRegion?: LoopRegion | null) =>
    invoke<ClipMetadata>("load_groove_slot", { slot, path, loopRegion: loopRegion ?? null }),

  async pickSlotFile(slot: 0 | 1): Promise<string | null> {
    const selected = await open({
      multiple: false,
      title: `Stage Loop in Slot ${slot + 1}`,
      filters: [
        {
          name: "Audio Files",
          extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "aiff"],
        },
      ],
    });
    return typeof selected === "string" ? selected : null;
  },

  switchGrooveSlot: (slot: 0 | 1, mode: SlotSwitchMode, crossfadeSecs?: number) =>
    invoke<void>("switch_groove_slot", { slot, mode, crossfadeSecs }),

  setSlotBpmSync: (sync: boolean) => invoke<void>("set_slot_bpm_sync", { sync }),

  clearGrooveSlot: (slot: 0 | 1) => invoke<void>("clear_groove_slot", { slot }),

  clearLayerClip: (layer: LayerId) => invoke<void>("clear_layer_clip", { layer }),

  setLayerVolume: (layer: LayerId, gain: number, rampSecs?: number) =>
    invoke<void>("set_layer_volume", { layer, gain, rampSecs }),

  setLayerMute: (layer: LayerId, muted: boolean) =>
    invoke<void>("set_layer_mute", { layer, muted }),

  setLayerFilter: (layer: LayerId, cutoffHz: number) =>
    invoke<void>("set_layer_filter", { layer, cutoffHz }),

  setLayerReverb: (layer: LayerId, send: number) =>
    invoke<void>("set_layer_reverb", { layer, send }),

  armLayerBarSync: (layer: LayerId, active: boolean) =>
    invoke<void>("arm_layer_bar_sync", { layer, active }),

  applyScene: (scene: SceneMix) => invoke<void>("apply_scene", { scene }),

  setPadEnabled: (enabled: boolean, rampSecs = 1.8) =>
    invoke<void>("set_pad_enabled", { enabled, rampSecs }),

  setPadKey: (rootMidi: number, isMinor: boolean, bridgeSecs = 2.4) =>
    invoke<void>("set_pad_key", { rootMidi, isMinor, bridgeSecs }),

  setPadWarmth: (warmth: number) => invoke<void>("set_pad_warmth", { warmth }),

  triggerOneShot: (id: number) => invoke<void>("trigger_oneshot", { id }),

  setEq: (lowDb: number, midDb: number, highDb: number) =>
    invoke<void>("set_eq", { lowDb, midDb, highDb }),

  setVocalReduce: (amount: number) => invoke<void>("set_vocal_reduce", { amount }),

  setMetronome: (enabled: boolean, volume: number, countInBars: number) =>
    invoke<void>("set_metronome", { enabled, volume, countInBars }),

  triggerCountIn: () => invoke<void>("trigger_count_in"),
  setClickRouting: (routing: ClickRouting) => invoke<void>("set_click_routing", { routing }),
  testClickOutput: () => invoke<void>("test_click_output"),

  // ── Layer 2 step sequencer (prototype) ──
  setPercussionPatternMode: (enabled: boolean) =>
    invoke<void>("set_percussion_pattern_mode", { enabled }),
  setPattern: (pattern: PercussionPattern) => invoke<void>("set_pattern", { pattern }),
  setPatternStep: (voice: number, step: number, velocity: number) =>
    invoke<void>("set_pattern_step", { voice, step, velocity }),
  setPatternSwing: (swing: number) => invoke<void>("set_pattern_swing", { swing }),
  setPatternLength: (steps: number) => invoke<void>("set_pattern_length", { steps }),
  setPatternStepsPerBar: (steps: number) =>
    invoke<void>("set_pattern_steps_per_bar", { steps }),
  clearPattern: () => invoke<void>("clear_pattern"),
  setPatternRecord: (enabled: boolean) =>
    invoke<void>("set_pattern_record", { enabled }),
  triggerDrumVoice: (voice: number, velocity: number) =>
    invoke<void>("trigger_drum_voice", { voice, velocity }),

  // ── MIDI control surface ──
  listMidiInputs: () => invoke<MidiPortInfo[]>("list_midi_inputs"),
  midiStatus: () => invoke<string | null>("midi_status"),
  connectMidiInput: (portName: string) =>
    invoke<void>("connect_midi_input", { portName }),
  disconnectMidiInput: () => invoke<void>("disconnect_midi_input"),
  listMidiBindings: () => invoke<MidiBinding[]>("list_midi_bindings"),
  startMidiLearn: (action: MidiAction) => invoke<void>("start_midi_learn", { action }),
  cancelMidiLearn: () => invoke<void>("cancel_midi_learn"),
  clearMidiBinding: (action: MidiAction) =>
    invoke<void>("clear_midi_binding", { action }),
  resetMidiBindings: () => invoke<MidiBinding[]>("reset_midi_bindings"),
  setMidiScenes: (scenes: SceneMix[]) => invoke<void>("set_midi_scenes", { scenes }),
  /** Re-arm soft-takeover after a non-MIDI change so the fader cannot jump. */
  midiNotifyValue: (action: MidiAction, value: number) =>
    invoke<void>("midi_notify_value", { action, value }),

  subscribeMidi(onEvent: (f: MidiFeedback) => void): Promise<void> {
    const channel = new Channel<MidiFeedback>();
    channel.onmessage = onEvent;
    return invoke<void>("subscribe_midi", { onEvent: channel });
  },

  async pickExportPath(defaultName: string): Promise<string | null> {
    const selected = await save({
      title: "Export GrooveShift Mix (WAV)",
      defaultPath: `${defaultName}.wav`,
      filters: [{ name: "WAV Audio", extensions: ["wav"] }],
    });
    return typeof selected === "string" ? selected : null;
  },

  exportWav: (request: ExportRequest) => invoke<ExportResult>("export_wav", { request }),

  subscribeTelemetry(onUpdate: (t: Telemetry) => void): Promise<void> {
    const channel = new Channel<Telemetry>();
    channel.onmessage = onUpdate;
    return invoke<void>("subscribe_telemetry", { onTick: channel });
  },
};

let storePromise: Promise<Store> | null = null;

async function getStore(): Promise<Store> {
  if (!storePromise) {
    storePromise = loadStore("worshipflow-presets.json", {
      defaults: { setlist: [], queue: [] },
      autoSave: true,
    });
  }
  return storePromise;
}

export const presetStore = {
  async loadSections(path: string): Promise<SongSection[]> {
    const store = await getStore();
    return (await store.get<SongSection[]>(`sections:${path}`)) ?? [];
  },

  async saveSections(path: string, sections: SongSection[]): Promise<void> {
    const store = await getStore();
    await store.set(`sections:${path}`, sections);
    await store.save();
  },

  async loadPatterns(): Promise<SavedPattern[]> {
    const store = await getStore();
    return (await store.get<SavedPattern[]>("percussionPatterns")) ?? [];
  },

  async savePatterns(patterns: SavedPattern[]): Promise<void> {
    const store = await getStore();
    await store.set("percussionPatterns", patterns);
    await store.save();
  },

  async loadClickRouting(): Promise<ClickRouting> {
    const store = await getStore();
    const route = await store.get<ClickRouting>("clickRouting");
    return route === "split" || route === "aux" ? route : "main";
  },

  async saveClickRouting(route: ClickRouting): Promise<void> {
    const store = await getStore();
    await store.set("clickRouting", route);
    await store.save();
  },

  async loadSetlist(): Promise<SetlistItem[]> {
    try {
      const store = await getStore();
      const items = await store.get<SetlistItem[]>("setlist");
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  },

  async saveSetlist(items: SetlistItem[]): Promise<void> {
    try {
      const store = await getStore();
      await store.set("setlist", items);
      await store.save();
    } catch (err) {
      console.error("Failed to save setlist:", err);
    }
  },

  async loadQueue(): Promise<QueueTrack[]> {
    try {
      const store = await getStore();
      const items = await store.get<QueueTrack[]>("queue");
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  },

  async saveQueue(items: QueueTrack[]): Promise<void> {
    try {
      const store = await getStore();
      await store.set("queue", items);
      await store.save();
    } catch (err) {
      console.error("Failed to save queue:", err);
    }
  },
};
