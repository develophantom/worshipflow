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
  slot_crossfade_progress: number;
}

export interface EngineInfo {
  sample_rate: number;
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
