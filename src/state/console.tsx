import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { computeBarLoopRegion } from "@/lib/bars";
import { recordTempoTap, TEMPO_TAP_TIMEOUT_MS } from "@/lib/tapTempo";
import {
  DraggedLoopPayload,
  DropTargetKind,
  filterAudioPaths,
  physicalToCssPoint,
  resolveDropTargetFromElement,
} from "@/lib/dragDrop";
import {
  ClipMetadata,
  DiskCacheStats,
  EngineInfo,
  engineApi,
  extractFileTitle,
  formatKeyName,
  formatTime,
  LayerId,
  LoopRegion,
  presetStore,
  QueueTrack,
  RepeatMode,
  SceneMix,
  SetlistItem,
  SlotSwitchMode,
  Telemetry,
  type ClickRouting,
  type PercussionPattern,
  type SavedPattern,
  type MidiAction,
  type MidiBinding,
  type MidiFeedback,
  type MidiPortInfo,
} from "@/api/engine";

/* ────────────────────────────────────────────────────────────────────────
   Static console definitions
   ──────────────────────────────────────────────────────────────────────── */

export interface ScenePreset {
  id: string;
  name: string;
  desc: string;
  mix: Omit<SceneMix, "crossfade_secs">;
}

export const MIX_SCENES: ScenePreset[] = [
  {
    id: "ambient",
    name: "Ambient / Soft",
    desc: "Warm pad & muted groove",
    mix: {
      volumes: [0.22, 0.0, 0.85],
      lpf_hz: [900, 1800, 3200],
      reverb_send: [0.38, 0.2, 0.55],
    },
  },
  {
    id: "verse",
    name: "Verse / Warm",
    desc: "Soft groove + subtle pad",
    mix: {
      volumes: [0.72, 0.15, 0.62],
      lpf_hz: [6500, 5000, 4800],
      reverb_send: [0.18, 0.12, 0.42],
    },
  },
  {
    id: "chorus",
    name: "Chorus / Full",
    desc: "Open groove + percussion",
    mix: {
      volumes: [0.95, 0.82, 0.68],
      lpf_hz: [20000, 18000, 7200],
      reverb_send: [0.12, 0.1, 0.35],
    },
  },
  {
    id: "lift",
    name: "Peak / Lift",
    desc: "Driving lift + shimmer",
    mix: {
      volumes: [1.0, 0.98, 0.78],
      lpf_hz: [20000, 20000, 9500],
      reverb_send: [0.2, 0.18, 0.48],
    },
  },
  {
    id: "pad_only",
    name: "Pad Bed Only",
    desc: "Lush ambient key bed",
    mix: {
      volumes: [0.0, 0.0, 0.96],
      lpf_hz: [1200, 2000, 5200],
      reverb_send: [0.3, 0.25, 0.65],
    },
  },
];

export const ONE_SHOTS = [
  { id: 0, label: "Cymbal Swell", short: "A", key: "1" },
  { id: 1, label: "Sub Drop", short: "B", key: "2" },
  { id: 2, label: "Wind Chimes", short: "C", key: "3" },
  { id: 3, label: "Breath Riser", short: "D", key: "4" },
];

export const LAYERS: { id: LayerId; index: 0 | 1 | 2; name: string; tag: string }[] = [
  { id: "groove", index: 0, name: "Main Groove", tag: "Layer 1" },
  { id: "percussion", index: 1, name: "Percussion Lift", tag: "Layer 2" },
  { id: "pad", index: 2, name: "Ambient Pad", tag: "Layer 3" },
];

export interface GrooveSlotState {
  meta: ClipMetadata;
  loopRegion: LoopRegion;
  baseBpm: number;
}

export const DEFAULT_TELEMETRY: Telemetry = {
  is_playing: false,
  track_ended: false,
  position_sec: 0,
  duration_sec: 0,
  live_bpm: 120,
  tempo_ratio: 1,
  tempo_target_bpm: null,
  beat_index: 0,
  bar_count: 0,
  layer_peaks: [0, 0, 0],
  master_peak: 0,
  percussion_active: false,
  percussion_sync_pending: false,
  pad_active: false,
  count_in_remaining_beats: 0,
  active_groove_slot: 0,
  pending_groove_slot: null,
  pending_section: null,
  cued_section: null,
  section_revision: 0,
  slot_crossfade_progress: 0,
  pattern_mode: false,
  pattern_step: 0,
  pattern_recording: false,
  record_revision: 0,
  record_voice: 0,
  record_step: 0,
  record_velocity: 0,
};

const EMPTY_PEAKS: number[] = [];

/** Vocal attenuator presets wired to the three NOISE CONTROL keys. */
export type VocalMode = "off" | "on" | "aware";
const VOCAL_AMOUNT: Record<VocalMode, number> = { off: 0, on: 0.85, aware: 0.45 };

/**
 * The mode is derived from the attenuator amount rather than stored alongside
 * it, so dragging the mixer slider can never leave a preset key lit that no
 * longer reflects what the engine is doing. A hand-dialled amount lights none.
 */
function vocalModeFor(amount: number): VocalMode | null {
  const hit = (Object.keys(VOCAL_AMOUNT) as VocalMode[]).find(
    (m) => Math.abs(VOCAL_AMOUNT[m] - amount) < 0.005,
  );
  return hit ?? null;
}

/** Progress of an in-flight scene crossfade, mirrored from the engine ramp. */
export interface SceneMorph {
  fromId: string | null;
  toId: string;
  /** 0 at the start of the fade, 1 when the engine has landed on the scene. */
  progress: number;
  totalSecs: number;
}

/** Layer 2 step sequencer voices, mirroring `audio/sequencer.rs`. */
export const DRUM_VOICES = [
  "Kick", "Snare", "Hat", "Open Hat", "Clap", "Tom", "High Conga", "Low Conga", "Shaker", "Cowbell", "Güiro",
] as const;
export const DEFAULT_DRUM_VOICE_COUNT = 6;
export const MAX_PATTERN_STEPS = 32;

/** grid[voice][step] = velocity 0..127, where 0 means the step is off. */
export type PatternGrid = number[][];

export const DEFAULT_VELOCITY = 100;

/** Must match `Pattern::default()` in audio/sequencer.rs. */
function defaultPatternGrid(): PatternGrid {
  const grid: PatternGrid = DRUM_VOICES.map(() =>
    new Array<number>(MAX_PATTERN_STEPS).fill(0),
  );
  for (let s = 0; s < 16; s += 4) grid[0][s] = 110;
  grid[1][4] = 100;
  grid[1][12] = 100;
  for (let s = 0; s < 16; s += 2) grid[2][s] = 70;
  return grid;
}

export type ViewId = "stage" | "library" | "mixer" | "setlist" | "settings";

/* ────────────────────────────────────────────────────────────────────────
   Context
   ──────────────────────────────────────────────────────────────────────── */

function useConsoleState() {
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [outputDevices, setOutputDevices] = useState<string[]>([]);
  const [diskCacheStats, setDiskCacheStats] = useState<DiskCacheStats | null>(null);
  const [switchingDevice, setSwitchingDevice] = useState(false);
  const [telemetry, setTelemetry] = useState<Telemetry>(DEFAULT_TELEMETRY);
  const [statusMsg, setStatusMsg] = useState("Audio engine ready");

  const [view, setView] = useState<ViewId>("stage");
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  // Clips & Dual Quick-Switch Groove Slots (Slot 1 <-> Slot 2)
  const [grooveMeta, setGrooveMeta] = useState<ClipMetadata | null>(null);
  const [grooveSlots, setGrooveSlots] = useState<
    [GrooveSlotState | null, GrooveSlotState | null]
  >([null, null]);
  const grooveSlotsRef = useRef(grooveSlots);
  grooveSlotsRef.current = grooveSlots;
  const [loadingSlot, setLoadingSlot] = useState<0 | 1 | null>(null);
  const [slotSwitchMode, setSlotSwitchMode] = useState<SlotSwitchMode>("bar_sync");
  const [slotCrossfadeSecs, setSlotCrossfadeSecs] = useState<number>(1.5);
  const [slotBpmSync, setSlotBpmSync] = useState<boolean>(true);
  const slotBpmSyncRef = useRef(true);
  slotBpmSyncRef.current = slotBpmSync;
  const liveBpmRef = useRef(120);
  liveBpmRef.current = telemetry.live_bpm;
  const activeGrooveSlot: 0 | 1 = telemetry.active_groove_slot === 1 ? 1 : 0;
  const activeGrooveSlotRef = useRef<0 | 1>(0);
  activeGrooveSlotRef.current = activeGrooveSlot;
  const prevActiveSlotRef = useRef<0 | 1>(0);
  const [percMeta, setPercMeta] = useState<ClipMetadata | null>(null);
  const [loadingLayer, setLoadingLayer] = useState<LayerId | null>(null);
  const [loadingTitle, setLoadingTitle] = useState<string | null>(null);
  const [loadingQueueIdx, setLoadingQueueIdx] = useState<number | null>(null);
  const [prewarmProgress, setPrewarmProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [autoResetOnLoad, setAutoResetOnLoad] = useState(true);
  const [isFadingOut, setIsFadingOut] = useState(false);
  const fadeOutTimerRef = useRef<number | null>(null);
  const fadeOutGenRef = useRef(0);
  const volumesRef = useRef<[number, number, number]>([0.88, 0.78, 0.65]);
  const padEnabledRef = useRef(false);

  // Tempo / pitch / key
  const [baseBpm, setBaseBpm] = useState(120);
  const [manualTempoPercent, setTempoPercent] = useState(100);
  const tempoTargetBpm = telemetry.tempo_target_bpm;
  const tempoPercent = tempoTargetBpm === null
    ? manualTempoPercent
    : telemetry.tempo_ratio * 100;
  const [tempoTapCount, setTempoTapCount] = useState(0);
  const tempoTapsRef = useRef<readonly number[]>([]);
  const tempoTapTimerRef = useRef<number | undefined>(undefined);
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [grooveFollowKey, setGrooveFollowKey] = useState(true);
  const [preserveFormants, setPreserveFormants] = useState(true);
  const [sourceKeyMidi, setSourceKeyMidi] = useState(52);
  const [sourceIsMinor, setSourceIsMinor] = useState(true);
  const [padKeyMidi, setPadKeyMidi] = useState(52);
  const [padIsMinor, setPadIsMinor] = useState(true);
  const [padBridgeSecs, setPadBridgeSecs] = useState(2.4);
  const [padWarmth, setPadWarmth] = useState(0.55);
  const [padEnabled, setPadEnabled] = useState(false);
  const tapTimesRef = useRef<number[]>([]);
  const lastPadKeyRef = useRef<string>("52:true");

  const [loopRegion, setLoopRegion] = useState<LoopRegion>({
    a_sec: 0,
    b_sec: 16,
    enabled: false,
  });

  // Mixer
  const [volumes, setVolumes] = useState<[number, number, number]>([0.88, 0.78, 0.65]);
  const [mutes, setMutes] = useState<[boolean, boolean, boolean]>([false, false, false]);
  const [lpfHz, setLpfHz] = useState<[number, number, number]>([20000, 18000, 6500]);
  const [reverbSends, setReverbSends] = useState<[number, number, number]>([
    0.12, 0.08, 0.35,
  ]);

  // Scenes & master
  const [activeScene, setActiveScene] = useState("chorus");
  const [sceneFadeSecs, setSceneFadeSecs] = useState(1.8);
  const [soloLayer, setSoloLayer] = useState<LayerId | null>(null);

  // MIDI control surface
  const [midiPorts, setMidiPorts] = useState<MidiPortInfo[]>([]);
  const [midiPort, setMidiPort] = useState<string | null>(null);
  const [midiBindings, setMidiBindings] = useState<MidiBinding[]>([]);
  const [midiLearning, setMidiLearning] = useState<MidiAction | null>(null);
  const [midiLast, setMidiLast] = useState<MidiFeedback | null>(null);

  // Layer 2 step sequencer (prototype). The grid is mirrored here so the UI
  // can render it and persist it; the engine holds the authoritative copy.
  const [patternMode, setPatternMode] = useState(false);
  const [patternGrid, setPatternGrid] = useState<PatternGrid>(defaultPatternGrid);
  const [extraPatternVoices, setExtraPatternVoices] = useState<number[]>([]);
  const [patternLength, setPatternLength] = useState(16);
  const [patternSwing, setPatternSwing] = useState(0);
  const [patternRecord, setPatternRecord] = useState(false);
  const [savedPatterns, setSavedPatterns] = useState<SavedPattern[]>([]);
  const lastRecordRevRef = useRef(0);
  const preSoloMutesRef = useRef<[boolean, boolean, boolean] | null>(null);
  /** Non-null only while a scene crossfade is in flight. */
  const [sceneMorph, setSceneMorph] = useState<SceneMorph | null>(null);
  const morphFrameRef = useRef<number | null>(null);
  /** Late-bound so the mixer handlers can cancel a morph declared below them. */
  const cancelSceneMorphRef = useRef<(() => void) | null>(null);
  const [vocalReduce, setVocalReduce] = useState(0);
  const [eqLow, setEqLow] = useState(0);
  const [eqMid, setEqMid] = useState(0);
  const [eqHigh, setEqHigh] = useState(0);
  const [masterVol, setMasterVol] = useState(0.9);
  const [powerOn, setPowerOn] = useState(true);
  const [firingPad, setFiringPad] = useState<number | null>(null);

  // Metronome
  const [metroEnabled, setMetroEnabled] = useState(false);
  const [metroVol, setMetroVol] = useState(0.45);
  const [countInBars, setCountInBars] = useState(1);
  const [clickRouting, setClickRouting] = useState<ClickRouting>("main");
  const sectionRevisionRef = useRef(0);

  // Queue
  const [queue, setQueue] = useState<QueueTrack[]>([]);
  const queueRef = useRef<QueueTrack[]>([]);
  queueRef.current = queue;
  const [currentQueueIdx, setCurrentQueueIdx] = useState(-1);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const prevTrackEndedRef = useRef(false);

  // Drag-to-play (both in-app Loops list drag and macOS Finder file drop)
  const [draggedLoop, setDraggedLoop] = useState<DraggedLoopPayload | null>(null);
  const [dragPointer, setDragPointer] = useState<{ x: number; y: number } | null>(null);
  const [activeDropTarget, setActiveDropTarget] = useState<DropTargetKind | null>(null);
  const suppressNextClickUntilRef = useRef(0);

  // Setlist & export
  const [setlist, setSetlist] = useState<SetlistItem[]>([]);
  const [activeSetlistId, setActiveSetlistId] = useState<string | null>(null);
  const [newSongName, setNewSongName] = useState("");
  const [exportBitDepth, setExportBitDepth] = useState<16 | 24>(24);
  const [isExporting, setIsExporting] = useState(false);

  // Editor chrome
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<"select" | "hand">("select");

  const flashStatus = useCallback((msg: string) => setStatusMsg(msg), []);

  /* ── Bootstrap ─────────────────────────────────────────────────────── */
  useEffect(() => {
    let mounted = true;

    // Each bridge call is guarded: outside the Tauri shell these throw
    // synchronously, and a dead bridge must not take the whole UI down.
    const guard = (label: string, run: () => Promise<unknown>) => {
      try {
        void run().catch((err) => setStatusMsg(`${label}: ${err}`));
      } catch (err) {
        setStatusMsg(`${label}: ${err}`);
      }
    };

    guard("Engine info unavailable", async () => {
      const [info, devs, cacheStats] = await Promise.all([
        engineApi.getEngineInfo(),
        engineApi.listOutputDevices(),
        engineApi.getDiskCacheStats().catch(() => null),
      ]);
      if (mounted) {
        setEngineInfo(info);
        setOutputDevices(devs);
        if (cacheStats) setDiskCacheStats(cacheStats);
      }
    });
    guard("Telemetry unavailable", () =>
      engineApi.subscribeTelemetry((snap) => mounted && setTelemetry(snap)),
    );
    guard("Setlist unavailable", async () => {
      const items = await presetStore.loadSetlist();
      if (mounted) setSetlist(items);
    });
    guard("Saved patterns unavailable", async () => {
      const patterns = await presetStore.loadPatterns();
      if (mounted) setSavedPatterns(patterns);
    });
    guard("Click routing unavailable", async () => {
      const route = await presetStore.loadClickRouting();
      if (mounted) {
        await engineApi.setClickRouting(route);
        if (mounted) setClickRouting(route);
      }
    });
    guard("Queue unavailable", async () => {
      const items = await presetStore.loadQueue();
      if (mounted) {
        setQueue(items);
        // Silently warm first 4 queued tracks from SSD/disk cache in background
        for (const item of items.slice(0, 4)) {
          if (!mounted) break;
          try {
            await engineApi.prewarmAudioFile(item.path);
          } catch {
            // ignore missing files
          }
        }
        const stats = await engineApi.getDiskCacheStats().catch(() => null);
        if (mounted && stats) setDiskCacheStats(stats);
      }
    });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("light", theme === "light");
  }, [theme]);

  useEffect(() => {
    volumesRef.current = volumes;
  }, [volumes]);

  useEffect(() => {
    padEnabledRef.current = padEnabled;
  }, [padEnabled]);

  useEffect(() => {
    return () => {
      if (fadeOutTimerRef.current !== null) {
        window.clearTimeout(fadeOutTimerRef.current);
      }
      window.clearTimeout(tempoTapTimerRef.current);
    };
  }, []);

  const cancelPendingFadeOut = useCallback((restoreVolumes = true) => {
    fadeOutGenRef.current += 1;
    const hadFade = fadeOutTimerRef.current !== null || isFadingOut;
    if (fadeOutTimerRef.current !== null) {
      window.clearTimeout(fadeOutTimerRef.current);
      fadeOutTimerRef.current = null;
    }
    if (hadFade) {
      setIsFadingOut(false);
      if (restoreVolumes) {
        void engineApi.setLayerVolume("groove", volumesRef.current[0], 0.04);
        void engineApi.setLayerVolume("percussion", volumesRef.current[1], 0.04);
      }
    }
  }, [isFadingOut]);

  const syncPadToKey = useCallback(
    async (midi: number, isMinor: boolean) => {
      const normPc = ((midi % 12) + 12) % 12;
      const keySig = `${normPc}:${isMinor}`;
      setPadKeyMidi(48 + normPc);
      setPadIsMinor(isMinor);
      if (lastPadKeyRef.current !== keySig) {
        lastPadKeyRef.current = keySig;
        await engineApi.setPadKey(48 + normPc, isMinor, padBridgeSecs);
      }
    },
    [padBridgeSecs],
  );

  /* ── Derived ───────────────────────────────────────────────────────── */
  const computedLiveBpm = Math.round(tempoTargetBpm === null
    ? baseBpm * (tempoPercent / 100)
    : telemetry.live_bpm);
  const originalKeyLabel = formatKeyName(sourceKeyMidi, sourceIsMinor);
  const transposedKeyLabel = formatKeyName(
    sourceKeyMidi + Math.round(pitchSemitones),
    sourceIsMinor,
  );
  const peaks = grooveMeta?.peaks ?? EMPTY_PEAKS;

  /* ── Loading ───────────────────────────────────────────────────────── */
  const loadGrooveFromPath = useCallback(
    async (
      filePath: string,
      autoPlay: boolean,
      options?: { loopFull?: boolean },
    ): Promise<ClipMetadata | null> => {
      cancelPendingFadeOut(true);
      const title = extractFileTitle(filePath);
      try {
        setLoadingLayer("groove");
        setLoadingTitle(title);
        flashStatus(`Decoding "${title}"...`);

        // Reset tempo/pitch BEFORE loading clip so an active stream never glitches at old rate
        let effectivePitch = pitchSemitones;
        if (autoResetOnLoad) {
          effectivePitch = 0;
          setTempoPercent(100);
          setPitchSemitones(0);
          await engineApi.resetUntappedTempo();
          await engineApi.setPitch(0);
        }

        const meta = await engineApi.loadAudioFile("groove", filePath);
        setGrooveMeta(meta);
        setBaseBpm(Math.round(meta.detected_bpm));
        setSourceKeyMidi(meta.detected_key_midi);
        setSourceIsMinor(meta.is_minor);

        const shiftedMidi = meta.detected_key_midi + Math.round(effectivePitch);
        await syncPadToKey(shiftedMidi, meta.is_minor);

        const loopFull = options?.loopFull ?? false;
        const defaultB = loopFull
          ? meta.duration_sec
          : Math.min(meta.duration_sec, Math.max(8, meta.duration_sec * 0.25));
        const nextLoop: LoopRegion = { a_sec: 0, b_sec: defaultB, enabled: loopFull };
        setLoopRegion(nextLoop);
        await engineApi.setLoopRegion(nextLoop);

        const slotIdx = activeGrooveSlotRef.current;
        setGrooveSlots((prev) => {
          const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
          next[slotIdx] = {
            meta,
            loopRegion: nextLoop,
            baseBpm: Math.round(meta.detected_bpm),
          };
          return next;
        });

        if (autoPlay) await engineApi.play();
        flashStatus(
          `${loopFull ? "Looping" : "Loaded"} "${meta.title}" — ${Math.round(meta.detected_bpm)} BPM • Key ${meta.key_name} • ${formatTime(meta.duration_sec)}`,
        );
        return meta;
      } catch (err) {
        flashStatus(`Load error: ${err}`);
        return null;
      } finally {
        setLoadingLayer(null);
        setLoadingTitle(null);
      }
    },
    [cancelPendingFadeOut, flashStatus, pitchSemitones, autoResetOnLoad, syncPadToKey],
  );

  const loadPercussionFromPath = useCallback(
    async (filePath: string, autoPlay = true): Promise<ClipMetadata | null> => {
      const title = extractFileTitle(filePath);
      try {
        setLoadingLayer("percussion");
        setLoadingTitle(title);
        flashStatus(`Loading loop "${title}" into Layer 2...`);
        const meta = await engineApi.loadAudioFile("percussion", filePath);
        setPercMeta(meta);
        if (autoPlay && !telemetry.is_playing) {
          await engineApi.play();
        }
        flashStatus(
          `Looping "${meta.title}" on Layer 2 (${Math.round(meta.detected_bpm)} BPM, auto-synced)`,
        );
        return meta;
      } catch (err) {
        flashStatus(`Loop load error: ${err}`);
        return null;
      } finally {
        setLoadingLayer(null);
        setLoadingTitle(null);
      }
    },
    [flashStatus, telemetry.is_playing],
  );

  const playQueueIndex = useCallback(
    async (index: number, autoPlay = true, options?: { loopFull?: boolean; goToStage?: boolean }) => {
      if (index < 0 || index >= queue.length) return;
      const item = queue[index];
      setCurrentQueueIdx(index);
      setLoadingQueueIdx(index);
      try {
        const meta = await loadGrooveFromPath(item.path, autoPlay, {
          loopFull: options?.loopFull,
        });
        if (!meta) return;
        setQueue((prev) => {
          const updated = prev.map((q, i) =>
            i === index
              ? {
                  ...q,
                  title: meta.title,
                  durationSec: meta.duration_sec,
                  detectedBpm: Math.round(meta.detected_bpm),
                  keyName: meta.key_name,
                }
              : q,
          );
          presetStore.saveQueue(updated);
          return updated;
        });
        if (options?.goToStage) {
          setView("stage");
        }
      } finally {
        setLoadingQueueIdx(null);
      }
    },
    [queue, loadGrooveFromPath],
  );

  const handlePickTrack = useCallback(
    async (layer: LayerId) => {
      cancelPendingFadeOut(true);
      try {
        setLoadingLayer(layer);
        setLoadingTitle(layer === "groove" ? "Opening audio file…" : "Opening loop file…");
        flashStatus(`Decoding & resampling ${layer} audio...`);
        const meta = await engineApi.pickAndLoadTrack(layer);
        if (!meta) {
          flashStatus("Track selection cancelled");
          return;
        }
        if (layer === "groove") {
          setGrooveMeta(meta);
          setBaseBpm(Math.round(meta.detected_bpm));
          setSourceKeyMidi(meta.detected_key_midi);
          setSourceIsMinor(meta.is_minor);

          let effectivePitch = pitchSemitones;
          if (autoResetOnLoad) {
            effectivePitch = 0;
            setTempoPercent(100);
            setPitchSemitones(0);
            await engineApi.resetUntappedTempo();
            await engineApi.setPitch(0);
          }

          const shiftedMidi = meta.detected_key_midi + Math.round(effectivePitch);
          await syncPadToKey(shiftedMidi, meta.is_minor);

          const defaultB = Math.min(
            meta.duration_sec,
            Math.max(8, meta.duration_sec * 0.25),
          );
          const nextLoop: LoopRegion = { a_sec: 0, b_sec: defaultB, enabled: false };
          setLoopRegion(nextLoop);
          await engineApi.setLoopRegion(nextLoop);

          const slotIdx = activeGrooveSlotRef.current;
          setGrooveSlots((prev) => {
            const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
            next[slotIdx] = {
              meta,
              loopRegion: nextLoop,
              baseBpm: Math.round(meta.detected_bpm),
            };
            return next;
          });

          const existingIdx = queue.findIndex((q) => q.path === meta.path);
          if (existingIdx >= 0) {
            setCurrentQueueIdx(existingIdx);
          } else {
            const added: QueueTrack = {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              title: meta.title,
              path: meta.path,
              durationSec: meta.duration_sec,
              detectedBpm: Math.round(meta.detected_bpm),
              keyName: meta.key_name,
            };
            const next = [...queue, added];
            setQueue(next);
            setCurrentQueueIdx(next.length - 1);
            await presetStore.saveQueue(next);
          }
          flashStatus(
            `Loaded "${meta.title}" — ${Math.round(meta.detected_bpm)} BPM • Key ${meta.key_name}`,
          );
        } else if (layer === "percussion") {
          setPercMeta(meta);
          flashStatus(
            `Loaded loop "${meta.title}" on Layer 2 (${Math.round(meta.detected_bpm)} BPM)`,
          );
        }
      } catch (err) {
        flashStatus(`Load error: ${err}`);
      } finally {
        setLoadingLayer(null);
        setLoadingTitle(null);
      }
    },
    [cancelPendingFadeOut, flashStatus, pitchSemitones, autoResetOnLoad, syncPadToKey, queue],
  );

  const handleClearLayer = useCallback(
    async (layer: LayerId) => {
      await engineApi.clearLayerClip(layer);
      if (layer === "groove") {
        setGrooveMeta(null);
        const slotIdx = activeGrooveSlotRef.current;
        setGrooveSlots((prev) => {
          const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
          next[slotIdx] = null;
          return next;
        });
      }
      if (layer === "percussion") setPercMeta(null);
      flashStatus(`Cleared ${layer} slot`);
    },
    [flashStatus],
  );

  /* ── Dual Quick-Switch Groove Slots (Slot 1 <-> Slot 2) ────────────── */
  const stageLoopInSlot = useCallback(
    async (slot: 0 | 1, filePath: string): Promise<ClipMetadata | null> => {
      try {
        setLoadingSlot(slot);
        const title = extractFileTitle(filePath);
        flashStatus(`Staging "${title}" in Slot ${slot + 1}…`);
        const meta = await engineApi.loadGrooveSlot(slot, filePath, null);
        const slotLoop: LoopRegion = {
          a_sec: 0,
          b_sec: meta.duration_sec,
          enabled: true,
        };
        const slotBpm = Math.round(meta.detected_bpm);
        const slotState: GrooveSlotState = {
          meta,
          loopRegion: slotLoop,
          baseBpm: slotBpm,
        };
        setGrooveSlots((prev) => {
          const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
          next[slot] = slotState;
          return next;
        });

        if (slot === activeGrooveSlotRef.current) {
          setGrooveMeta(meta);
          setBaseBpm(slotBpm);
          setSourceKeyMidi(meta.detected_key_midi);
          setSourceIsMinor(meta.is_minor);
          setLoopRegion(slotLoop);
          await syncPadToKey(meta.detected_key_midi + Math.round(pitchSemitones), meta.is_minor);
          const qIdx = queueRef.current.findIndex((q) => q.path === meta.path);
          if (qIdx >= 0) setCurrentQueueIdx(qIdx);
        }

        flashStatus(
          `Slot ${slot + 1} ready: "${meta.title}" (${slotBpm} BPM • ${meta.key_name})${
            slot !== activeGrooveSlotRef.current ? " — press Tab to switch" : ""
          }`,
        );
        return meta;
      } catch (err) {
        flashStatus(`Slot ${slot + 1} load error: ${err}`);
        return null;
      } finally {
        setLoadingSlot((cur) => (cur === slot ? null : cur));
      }
    },
    [flashStatus, pitchSemitones, syncPadToKey],
  );

  const handleSwitchSlot = useCallback(
    async (targetSlot: 0 | 1, overrideMode?: SlotSwitchMode) => {
      const targetState = grooveSlotsRef.current[targetSlot];
      if (!targetState) {
        flashStatus(`Stage a loop in Slot ${targetSlot + 1} first`);
        return;
      }
      const mode = overrideMode ?? slotSwitchMode;
      cancelPendingFadeOut(true);
      await engineApi.switchGrooveSlot(targetSlot, mode, slotCrossfadeSecs);

      if (targetSlot === activeGrooveSlotRef.current) {
        flashStatus(`Cancelled pending switch — staying on Slot ${targetSlot + 1}`);
        return;
      }

      if (mode === "bar_sync" && telemetry.is_playing) {
        flashStatus(`Queued Slot ${targetSlot + 1} ("${targetState.meta.title}") for next downbeat…`);
      } else if (mode === "crossfade") {
        flashStatus(
          `Crossfading → Slot ${targetSlot + 1}: "${targetState.meta.title}" (${slotCrossfadeSecs.toFixed(1)}s)`,
        );
      } else {
        flashStatus(`Switched to Slot ${targetSlot + 1}: "${targetState.meta.title}"`);
      }
    },
    [slotSwitchMode, slotCrossfadeSecs, telemetry.is_playing, cancelPendingFadeOut, flashStatus],
  );

  const handleToggleSlot = useCallback(async () => {
    const other: 0 | 1 = activeGrooveSlotRef.current === 0 ? 1 : 0;
    await handleSwitchSlot(other);
  }, [handleSwitchSlot]);

  const handleClearSlot = useCallback(
    async (slot: 0 | 1) => {
      await engineApi.clearGrooveSlot(slot);
      setGrooveSlots((prev) => {
        const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
        next[slot] = null;
        return next;
      });
      if (slot === activeGrooveSlotRef.current) {
        setGrooveMeta(null);
      }
      flashStatus(`Cleared Slot ${slot + 1}`);
    },
    [flashStatus],
  );

  const handleToggleSlotBpmSync = useCallback(async () => {
    const next = !slotBpmSyncRef.current;
    setSlotBpmSync(next);
    await engineApi.setSlotBpmSync(next);
    flashStatus(
      tempoTargetBpm === null
        ? `Slot BPM Sync ${next ? "on" : "off"}`
        : `Slot BPM Sync will be ${next ? "on" : "off"} after tap tempo reset`,
    );
  }, [flashStatus, tempoTargetBpm]);

  // Sync waveform, BPM, key & pad seamlessly the exact moment DSP flips active_groove_slot
  useEffect(() => {
    if (activeGrooveSlot === prevActiveSlotRef.current) return;
    prevActiveSlotRef.current = activeGrooveSlot;
    const slotState = grooveSlotsRef.current[activeGrooveSlot];
    if (!slotState) return;
    setGrooveMeta(slotState.meta);
    setBaseBpm(slotState.baseBpm);
    if (tempoTargetBpm === null && slotBpmSyncRef.current && slotState.baseBpm > 0 && liveBpmRef.current > 0) {
      const syncedPct = Math.round(
        Math.min(200, Math.max(40, (liveBpmRef.current / slotState.baseBpm) * 100)) * 10,
      ) / 10;
      setTempoPercent(syncedPct);
    }
    setSourceKeyMidi(slotState.meta.detected_key_midi);
    setSourceIsMinor(slotState.meta.is_minor);
    setLoopRegion(slotState.loopRegion);
    const qIdx = queueRef.current.findIndex((q) => q.path === slotState.meta.path);
    if (qIdx >= 0) setCurrentQueueIdx(qIdx);
    void syncPadToKey(
      slotState.meta.detected_key_midi + Math.round(pitchSemitones),
      slotState.meta.is_minor,
    );
  }, [activeGrooveSlot, pitchSemitones, syncPadToKey, tempoTargetBpm]);

  /* ── Queue ─────────────────────────────────────────────────────────── */
  const addPathsToQueue = useCallback(
    async (rawPaths: string[]): Promise<QueueTrack[]> => {
      const validPaths = filterAudioPaths(rawPaths);
      if (validPaths.length === 0) return queueRef.current;

      const existing = queueRef.current;
      const existingByPath = new Set(existing.map((q) => q.path));
      const added: QueueTrack[] = [];
      for (let idx = 0; idx < validPaths.length; idx++) {
        const p = validPaths[idx];
        if (existingByPath.has(p)) continue;
        existingByPath.add(p);
        added.push({
          id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          title: extractFileTitle(p),
          path: p,
        });
      }

      if (added.length === 0) return existing;

      const next = [...existing, ...added];
      queueRef.current = next;
      setQueue(next);
      await presetStore.saveQueue(next);
      flashStatus(
        `Added ${added.length} loop${added.length > 1 ? "s" : ""} — caching in background…`,
      );

      // Silently pre-warm newly added tracks into RAM + persistent SSD cache
      // WITHOUT locking any UI buttons so you can press Play/Loop anytime.
      void (async () => {
        const metaById = new Map<string, ClipMetadata>();
        for (const item of added.slice(0, 8)) {
          try {
            const meta = await engineApi.prewarmAudioFile(item.path);
            metaById.set(item.id, meta);
          } catch {
            // ignore unreadable files
          }
        }
        if (metaById.size > 0) {
          setQueue((curr) => {
            const updated = curr.map((q) => {
              const meta = metaById.get(q.id);
              return meta
                ? {
                    ...q,
                    title: meta.title,
                    durationSec: meta.duration_sec,
                    detectedBpm: Math.round(meta.detected_bpm),
                    keyName: meta.key_name,
                  }
                : q;
            });
            void presetStore.saveQueue(updated);
            return updated;
          });
          const stats = await engineApi.getDiskCacheStats().catch(() => null);
          if (stats) setDiskCacheStats(stats);
          flashStatus(
            `Cached ${metaById.size} loop${metaById.size > 1 ? "s" : ""} — ready for instant playback`,
          );
        }
      })();

      return next;
    },
    [flashStatus],
  );

  const handleAddQueueTracks = useCallback(async () => {
    try {
      const paths = await engineApi.pickQueueFiles();
      if (paths.length === 0) return;
      await addPathsToQueue(paths);
    } catch (err) {
      flashStatus(`Queue error: ${err}`);
    }
  }, [addPathsToQueue, flashStatus]);

  const handlePickSlot = useCallback(
    async (slot: 0 | 1) => {
      try {
        const path = await engineApi.pickSlotFile(slot);
        if (!path) return;
        await addPathsToQueue([path]);
        await stageLoopInSlot(slot, path);
      } catch (err) {
        flashStatus(`Slot ${slot + 1} error: ${err}`);
      }
    },
    [addPathsToQueue, stageLoopInSlot, flashStatus],
  );

  /* ── Drag-to-play & external OS file drop ──────────────────────────── */
  const executeLoopDrop = useCallback(
    async (payload: DraggedLoopPayload, target: DropTargetKind | null) => {
      if (!target) return;

      if (payload.externalPaths && payload.externalPaths.length > 0) {
        const valid = filterAudioPaths(payload.externalPaths);
        if (valid.length === 0) {
          flashStatus("Unsupported file type — drop WAV, MP3, FLAC, M4A, OGG, or AIFF");
          return;
        }
        const nextQueue = await addPathsToQueue(valid);
        if (target === "loops-list") return;

        if (target === "slot-1" || target === "slot-2") {
          const slotIdx: 0 | 1 = target === "slot-1" ? 0 : 1;
          await stageLoopInSlot(slotIdx, valid[0]);
          if (valid.length >= 2) {
            const other: 0 | 1 = slotIdx === 0 ? 1 : 0;
            await stageLoopInSlot(other, valid[1]);
          }
          return;
        }

        if (target === "layer-percussion") {
          await loadPercussionFromPath(valid[0], true);
          return;
        }

        const idx = nextQueue.findIndex((q) => q.path === valid[0]);
        if (idx >= 0) {
          setCurrentQueueIdx(idx);
        }
        await loadGrooveFromPath(valid[0], true, { loopFull: true });
        setView("stage");
        return;
      }

      if (target === "slot-1" || target === "slot-2") {
        const slotIdx: 0 | 1 = target === "slot-1" ? 0 : 1;
        await stageLoopInSlot(slotIdx, payload.path);
        return;
      }

      if (target === "layer-percussion") {
        await loadPercussionFromPath(payload.path, true);
        return;
      }

      if (target === "transport-play" || target === "waveform") {
        if (payload.queueIndex !== undefined && payload.queueIndex >= 0) {
          await playQueueIndex(payload.queueIndex, true, { loopFull: true, goToStage: true });
        } else {
          await loadGrooveFromPath(payload.path, true, { loopFull: true });
          setView("stage");
        }
      }
    },
    [
      addPathsToQueue,
      flashStatus,
      loadGrooveFromPath,
      loadPercussionFromPath,
      playQueueIndex,
      stageLoopInSlot,
    ],
  );

  const executeLoopDropRef = useRef(executeLoopDrop);
  executeLoopDropRef.current = executeLoopDrop;

  const consumeSuppressedClick = useCallback(() => {
    if (performance.now() < suppressNextClickUntilRef.current) {
      suppressNextClickUntilRef.current = 0;
      return true;
    }
    return false;
  }, []);

  const beginLoopDrag = useCallback(
    (payload: DraggedLoopPayload, startX: number, startY: number) => {
      let dragging = false;
      let latestTarget: DropTargetKind | null = null;

      const finish = (commit: boolean) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";

        if (dragging) {
          suppressNextClickUntilRef.current = performance.now() + 220;
          const dropTarget = latestTarget;
          setDraggedLoop(null);
          setDragPointer(null);
          setActiveDropTarget(null);
          if (commit && dropTarget) {
            void executeLoopDropRef.current(payload, dropTarget);
          }
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (!dragging) {
          const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
          if (dist < 5) return;
          dragging = true;
          document.body.style.userSelect = "none";
          document.body.style.cursor = "grabbing";
          setDraggedLoop(payload);
        }
        setDragPointer({ x: ev.clientX, y: ev.clientY });
        const el = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = resolveDropTargetFromElement(el);
        latestTarget = target;
        setActiveDropTarget(target);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") finish(false);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown);
    },
    [],
  );

  // Listen to native Tauri OS file drag-and-drop (e.g. dragging WAV/MP3 from Finder)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    let pendingPaths: string[] = [];

    (async () => {
      try {
        const webview = getCurrentWebview();
        const off = await webview.onDragDropEvent((event) => {
          if (!active) return;
          const ev = event.payload;
          if (ev.type === "enter") {
            const valid = filterAudioPaths(ev.paths);
            pendingPaths = valid;
            if (valid.length === 0) return;
            const css = physicalToCssPoint(ev.position, window.devicePixelRatio || 1);
            const target =
              resolveDropTargetFromElement(document.elementFromPoint(css.x, css.y)) ??
              "transport-play";
            setDraggedLoop({
              path: valid[0],
              title:
                valid.length === 1
                  ? extractFileTitle(valid[0])
                  : `${valid.length} audio files`,
              externalPaths: valid,
            });
            setDragPointer(css);
            setActiveDropTarget(target);
          } else if (ev.type === "over") {
            if (pendingPaths.length === 0) return;
            const css = physicalToCssPoint(ev.position, window.devicePixelRatio || 1);
            const target =
              resolveDropTargetFromElement(document.elementFromPoint(css.x, css.y)) ??
              "transport-play";
            setDragPointer(css);
            setActiveDropTarget(target);
          } else if (ev.type === "drop") {
            const valid = filterAudioPaths(ev.paths);
            pendingPaths = [];
            setDraggedLoop(null);
            setDragPointer(null);
            setActiveDropTarget(null);
            if (valid.length === 0) return;
            const css = physicalToCssPoint(ev.position, window.devicePixelRatio || 1);
            const target =
              resolveDropTargetFromElement(document.elementFromPoint(css.x, css.y)) ??
              "transport-play";
            void executeLoopDropRef.current(
              {
                path: valid[0],
                title: extractFileTitle(valid[0]),
                externalPaths: valid,
              },
              target,
            );
          } else if (ev.type === "leave") {
            pendingPaths = [];
            setDraggedLoop(null);
            setDragPointer(null);
            setActiveDropTarget(null);
          }
        });
        if (active) {
          unlisten = off;
        } else {
          off();
        }
      } catch {
        // Running outside Tauri webview (e.g. plain Vite browser preview)
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleMoveQueue = useCallback(
    async (idx: number, dir: -1 | 1) => {
      const target = idx + dir;
      if (target < 0 || target >= queue.length) return;
      const next = [...queue];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      setQueue(next);
      if (currentQueueIdx === idx) setCurrentQueueIdx(target);
      else if (currentQueueIdx === target) setCurrentQueueIdx(idx);
      await presetStore.saveQueue(next);
    },
    [queue, currentQueueIdx],
  );

  const handleRemoveQueue = useCallback(
    async (idx: number) => {
      const next = queue.filter((_, i) => i !== idx);
      setQueue(next);
      if (currentQueueIdx === idx) setCurrentQueueIdx(-1);
      else if (currentQueueIdx > idx) setCurrentQueueIdx(currentQueueIdx - 1);
      await presetStore.saveQueue(next);
    },
    [queue, currentQueueIdx],
  );

  const handleClearQueue = useCallback(async () => {
    setQueue([]);
    setCurrentQueueIdx(-1);
    await presetStore.saveQueue([]);
    flashStatus("Cleared Up Next queue");
  }, [flashStatus]);

  const handlePrewarmQueue = useCallback(async () => {
    if (queue.length === 0 || prewarmProgress !== null) return;
    // Prioritize upcoming tracks starting at currentQueueIdx rather than already-played tracks
    const startIdx = Math.max(0, currentQueueIdx);
    const ordered = [...queue.slice(startIdx), ...queue.slice(0, startIdx)];
    const targets = ordered.slice(0, 8);
    setPrewarmProgress({ done: 0, total: targets.length });
    flashStatus(`Pre-loading ${targets.length} upcoming track${targets.length > 1 ? "s" : ""} into memory…`);

    let succeeded = 0;
    let failed = 0;
    const metaById = new Map<string, ClipMetadata>();

    try {
      for (let i = 0; i < targets.length; i++) {
        const item = targets[i];
        try {
          const meta = await engineApi.prewarmAudioFile(item.path);
          metaById.set(item.id, meta);
          succeeded += 1;
        } catch {
          failed += 1;
        }
        setPrewarmProgress({ done: i + 1, total: targets.length });
      }

      if (metaById.size > 0) {
        const updated = queue.map((q) => {
          const meta = metaById.get(q.id);
          return meta
            ? {
                ...q,
                title: meta.title,
                durationSec: meta.duration_sec,
                detectedBpm: Math.round(meta.detected_bpm),
                keyName: meta.key_name,
              }
            : q;
        });
        setQueue(updated);
        await presetStore.saveQueue(updated);
      }

      if (failed === 0) {
        flashStatus(`Pre-loaded ${succeeded} tracks — instant <1ms switching ready`);
      } else {
        flashStatus(`Pre-loaded ${succeeded}/${targets.length} tracks (${failed} unavailable)`);
      }
    } finally {
      setPrewarmProgress(null);
    }
  }, [queue, currentQueueIdx, prewarmProgress, flashStatus]);

  const handleClearDiskCache = useCallback(async () => {
    try {
      const stats = await engineApi.clearAudioDiskCache();
      setDiskCacheStats(stats);
      flashStatus("Cleared persistent audio disk cache");
    } catch (err) {
      flashStatus(`Cache clear failed: ${err}`);
    }
  }, [flashStatus]);

  /* ── Output device switcher ────────────────────────────────────────── */
  const handleRefreshDevices = useCallback(async () => {
    try {
      const devs = await engineApi.listOutputDevices();
      setOutputDevices(devs);
      flashStatus(`Found ${devs.length} audio output device${devs.length === 1 ? "" : "s"}`);
    } catch (err) {
      flashStatus(`Could not list audio devices: ${err}`);
    }
  }, [flashStatus]);

  const handleSelectOutputDevice = useCallback(
    async (deviceName: string) => {
      cancelPendingFadeOut(false);
      const wasPlaying = telemetry.is_playing;
      const prevPos = telemetry.position_sec;
      const wasPercActive = telemetry.percussion_active;

      try {
        setSwitchingDevice(true);
        flashStatus(`Switching audio output to "${deviceName}"…`);
        const info = await engineApi.setOutputDevice(deviceName);
        setEngineInfo(info);

        // Apply master gain, mutes, percussion arm state, and key BEFORE enabling pad or resuming
        await engineApi.setMasterVolume(powerOn ? masterVol : 0);
        await engineApi.setPattern({
          grid: patternGrid, length_steps: patternLength, steps_per_bar: 16, swing: patternSwing,
        });
        if (patternMode) await engineApi.setPercussionPatternMode(true);
        await engineApi.setPatternRecord(patternRecord);
        await Promise.all([
          engineApi.setLayerMute("groove", mutes[0]),
          engineApi.setLayerMute("percussion", mutes[1]),
          engineApi.setLayerMute("pad", mutes[2]),
          engineApi.armLayerBarSync("percussion", wasPercActive),
          tempoTargetBpm === null
            ? engineApi.setTempo(tempoPercent)
            : engineApi.setTempoTargetBpm(tempoTargetBpm),
          engineApi.setBaseBpm(baseBpm),
          engineApi.setPitch(pitchSemitones),
          engineApi.setPreserveFormants(preserveFormants),
          engineApi.setGrooveFollowKey(grooveFollowKey),
          engineApi.setLoopRegion(loopRegion),
          engineApi.setLayerVolume("groove", volumes[0], 0.02),
          engineApi.setLayerVolume("percussion", volumes[1], 0.02),
          engineApi.setLayerVolume("pad", volumes[2], 0.02),
          engineApi.setLayerFilter("groove", lpfHz[0]),
          engineApi.setLayerFilter("percussion", lpfHz[1]),
          engineApi.setLayerFilter("pad", lpfHz[2]),
          engineApi.setLayerReverb("groove", reverbSends[0]),
          engineApi.setLayerReverb("percussion", reverbSends[1]),
          engineApi.setLayerReverb("pad", reverbSends[2]),
          engineApi.setPadKey(padKeyMidi, padIsMinor, 0.05),
          engineApi.setPadWarmth(padWarmth),
          engineApi.setEq(eqLow, eqMid, eqHigh),
          engineApi.setVocalReduce(vocalReduce),
          engineApi.setMetronome(metroEnabled, metroVol, countInBars),
        ]);
        await engineApi.setPadEnabled(padEnabled, 0.35);
        if (prevPos > 0.05) {
          await engineApi.seek(prevPos);
        }
        if (wasPlaying && powerOn) {
          await engineApi.play();
        }
        flashStatus(
          `Audio routed to ${info.device_name} (${(info.sample_rate / 1000).toFixed(1)} kHz)`,
        );
      } catch (err) {
        flashStatus(`Output switch failed: ${err}`);
      } finally {
        setSwitchingDevice(false);
      }
    },
    [
      cancelPendingFadeOut,
      telemetry.is_playing,
      telemetry.position_sec,
      telemetry.percussion_active,
      patternGrid,
      patternLength,
      patternMode,
      patternRecord,
      patternSwing,
      powerOn,
      masterVol,
      mutes,
      tempoPercent,
      tempoTargetBpm,
      baseBpm,
      pitchSemitones,
      preserveFormants,
      grooveFollowKey,
      loopRegion,
      volumes,
      lpfHz,
      reverbSends,
      padKeyMidi,
      padIsMinor,
      padWarmth,
      padEnabled,
      eqLow,
      eqMid,
      eqHigh,
      vocalReduce,
      metroEnabled,
      metroVol,
      countInBars,
      flashStatus,
    ],
  );

  /* ── Transport ─────────────────────────────────────────────────────── */
  const togglePlay = useCallback(async () => {
    cancelPendingFadeOut(true);
    if (telemetry.is_playing) {
      await engineApi.pause();
    } else {
      if (!grooveMeta && !patternMode && queue.length > 0) {
        await playQueueIndex(currentQueueIdx >= 0 ? currentQueueIdx : 0, true);
        return;
      }
      await engineApi.play();
    }
  }, [
    cancelPendingFadeOut,
    telemetry.is_playing,
    grooveMeta,
    patternMode,
    queue.length,
    currentQueueIdx,
    playQueueIndex,
  ]);

  const handleStop = useCallback(async () => {
    cancelPendingFadeOut(true);
    await engineApi.stop();
  }, [cancelPendingFadeOut]);

  const handleFadeOut = useCallback(async () => {
    if (!telemetry.is_playing || isFadingOut) return;
    const myGen = fadeOutGenRef.current + 1;
    fadeOutGenRef.current = myGen;
    const fadeSecs = 2.5;
    setIsFadingOut(true);
    flashStatus(`Fading out groove & percussion over ${fadeSecs.toFixed(1)}s (Pad stays live)…`);
    await engineApi.setLayerVolume("groove", 0, fadeSecs);
    await engineApi.setLayerVolume("percussion", 0, fadeSecs);
    if (fadeOutGenRef.current !== myGen) return;

    fadeOutTimerRef.current = window.setTimeout(async () => {
      fadeOutTimerRef.current = null;
      if (fadeOutGenRef.current !== myGen) return;
      await engineApi.pause();
      await engineApi.setLayerVolume("groove", volumesRef.current[0], 0.02);
      await engineApi.setLayerVolume("percussion", volumesRef.current[1], 0.02);
      setIsFadingOut(false);
      flashStatus(
        padEnabledRef.current ? "Faded out — Ambient Pad holding live" : "Faded out cleanly",
      );
    }, fadeSecs * 1000 + 80);
  }, [telemetry.is_playing, isFadingOut, flashStatus]);

  const handleSkipSeconds = useCallback(
    async (delta: number) => {
      if (telemetry.duration_sec <= 0) return;
      const target = Math.min(
        telemetry.duration_sec,
        Math.max(0, telemetry.position_sec + delta),
      );
      await engineApi.seek(target);
    },
    [telemetry.duration_sec, telemetry.position_sec],
  );

  const handleNextTrack = useCallback(async () => {
    if (queue.length === 0) return;
    if (currentQueueIdx + 1 < queue.length) await playQueueIndex(currentQueueIdx + 1);
    else if (repeatMode === "all") await playQueueIndex(0);
    else flashStatus("End of Up Next queue");
  }, [queue.length, currentQueueIdx, repeatMode, playQueueIndex, flashStatus]);

  const handlePrevTrack = useCallback(async () => {
    if (telemetry.position_sec > 3.0) {
      await engineApi.seek(0);
      flashStatus("Restarted track");
      return;
    }
    if (queue.length === 0) {
      await engineApi.seek(0);
      return;
    }
    if (currentQueueIdx > 0) await playQueueIndex(currentQueueIdx - 1);
    else if (repeatMode === "all") await playQueueIndex(queue.length - 1);
    else await engineApi.seek(0);
  }, [
    telemetry.position_sec,
    queue.length,
    currentQueueIdx,
    repeatMode,
    playQueueIndex,
    flashStatus,
  ]);

  const cycleRepeatMode = useCallback(() => {
    const next: RepeatMode =
      repeatMode === "off" ? "all" : repeatMode === "all" ? "one" : "off";
    setRepeatMode(next);
    flashStatus(
      next === "off"
        ? "Repeat: Off"
        : next === "all"
          ? "Repeat: Queue (All)"
          : "Repeat: Single Track (One)",
    );
  }, [repeatMode, flashStatus]);

  // Auto-advance / repeat on EOF
  useEffect(() => {
    const justEnded = telemetry.track_ended && !prevTrackEndedRef.current;
    prevTrackEndedRef.current = telemetry.track_ended;
    if (!justEnded) return;

    if (repeatMode === "one") {
      engineApi.seek(0).then(() => engineApi.play());
      flashStatus("Repeating track (Repeat One)");
    } else if (queue.length > 0) {
      if (currentQueueIdx >= 0 && currentQueueIdx + 1 < queue.length) {
        playQueueIndex(currentQueueIdx + 1);
      } else if (repeatMode === "all") {
        playQueueIndex(0);
      }
    }
  }, [
    telemetry.track_ended,
    repeatMode,
    queue.length,
    currentQueueIdx,
    playQueueIndex,
    flashStatus,
  ]);

  const handleCountIn = useCallback(async () => {
    cancelPendingFadeOut(true);
    await engineApi.triggerCountIn();
    flashStatus(`Count-in started (${countInBars} bar${countInBars > 1 ? "s" : ""})`);
  }, [cancelPendingFadeOut, countInBars, flashStatus]);

  /* ── Tempo / pitch / key ───────────────────────────────────────────── */
  const handleSetTempoPercent = useCallback(async (pct: number) => {
    const clamped = Math.round(Math.min(150, Math.max(50, pct)) * 10) / 10;
    setTempoPercent(clamped);
    await engineApi.setTempo(clamped);
  }, []);

  const handleSetTargetBpm = useCallback(
    async (targetBpm: number) => {
      if (!Number.isFinite(targetBpm) || baseBpm <= 0) return;
      if (tempoTargetBpm !== null) {
        await engineApi.setTempoTargetBpm(Math.max(40, Math.min(220, targetBpm)));
        return;
      }
      await handleSetTempoPercent((targetBpm / baseBpm) * 100);
    },
    [baseBpm, handleSetTempoPercent, tempoTargetBpm],
  );

  const handleSetBaseBpm = useCallback(async (bpm: number) => {
    const clamped = Math.round(Math.min(220, Math.max(40, bpm)));
    setBaseBpm(clamped);
    const slotIdx = activeGrooveSlotRef.current;
    setGrooveSlots((prev) => {
      const cur = prev[slotIdx];
      if (!cur) return prev;
      const next: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
      next[slotIdx] = { ...cur, baseBpm: clamped };
      return next;
    });
    await engineApi.setBaseBpm(clamped);
  }, []);

  const handleTapBaseBpm = useCallback(async () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2500);
    recent.push(now);
    tapTimesRef.current = recent.slice(-6);
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) sum += recent[i] - recent[i - 1];
      const tapped = Math.round(60000 / (sum / (recent.length - 1)));
      if (tapped >= 40 && tapped <= 220) {
        await handleSetBaseBpm(tapped);
        flashStatus(`Original tempo calibrated to ${tapped} BPM`);
      }
    }
  }, [handleSetBaseBpm, flashStatus]);

  const handleTapTempo = useCallback(async (time: number) => {
    const previous = tempoTapsRef.current;
    const { taps, bpm } = recordTempoTap(previous, time);
    if (taps === previous) return;
    tempoTapsRef.current = taps;
    setTempoTapCount(taps.length);
    window.clearTimeout(tempoTapTimerRef.current);

    if (bpm === null) {
      tempoTapTimerRef.current = window.setTimeout(() => {
        tempoTapsRef.current = [];
        setTempoTapCount(0);
      }, TEMPO_TAP_TIMEOUT_MS);
      return;
    }

    try {
      await engineApi.setTempoTargetBpm(bpm, powerOn);
      flashStatus(`Tapped ${bpm} BPM`);
    } catch (err) {
      flashStatus(`Could not apply tap tempo: ${err}`);
    }
  }, [flashStatus, powerOn]);
  const handleTapTempoRef = useRef(handleTapTempo);
  handleTapTempoRef.current = handleTapTempo;
  const midiTapClockRef = useRef<{ hardwareUs: number; appMs: number } | null>(null);

  const clearTempoTaps = useCallback(() => {
    window.clearTimeout(tempoTapTimerRef.current);
    tempoTapsRef.current = [];
    setTempoTapCount(0);
    midiTapClockRef.current = null;
  }, []);

  const handleResetTempo = useCallback(async () => {
    clearTempoTaps();
    await handleSetTempoPercent(100);
    flashStatus(`Tempo reset to 100% (${baseBpm} BPM)`);
  }, [clearTempoTaps, handleSetTempoPercent, baseBpm, flashStatus]);

  const handleSetPitchSemitones = useCallback(
    async (st: number) => {
      const clamped = Math.round(Math.min(12, Math.max(-12, st)) * 100) / 100;
      setPitchSemitones(clamped);
      await engineApi.setPitch(clamped);
      const targetKey = sourceKeyMidi + Math.round(clamped);
      await syncPadToKey(targetKey, sourceIsMinor);
    },
    [sourceKeyMidi, sourceIsMinor, syncPadToKey],
  );

  const handleResetPitch = useCallback(async () => {
    await handleSetPitchSemitones(0);
    flashStatus(`Pitch reset to 0.00 st (${originalKeyLabel})`);
  }, [handleSetPitchSemitones, originalKeyLabel, flashStatus]);

  const handleChangeOriginalKey = useCallback(
    async (midi: number, isMinor: boolean) => {
      setSourceKeyMidi(midi);
      setSourceIsMinor(isMinor);
      const targetKey = midi + Math.round(pitchSemitones);
      await syncPadToKey(targetKey, isMinor);
      flashStatus(`Original key set to ${formatKeyName(midi, isMinor)}`);
    },
    [pitchSemitones, syncPadToKey, flashStatus],
  );

  const handleSelectTargetKey = useCallback(
    async (targetMidi: number) => {
      let diff = ((targetMidi % 12) - (sourceKeyMidi % 12) + 12) % 12;
      if (diff > 6) diff -= 12;
      setPitchSemitones(diff);
      await engineApi.setPitch(diff);
      await syncPadToKey(sourceKeyMidi + diff, sourceIsMinor);

      flashStatus(
        `Transposed ${formatKeyName(sourceKeyMidi, sourceIsMinor)} → ${formatKeyName(sourceKeyMidi + diff, sourceIsMinor)} (${diff >= 0 ? `+${diff}` : diff} st)`,
      );
    },
    [sourceKeyMidi, sourceIsMinor, syncPadToKey, flashStatus],
  );

  const handleSelectKey = useCallback(
    async (midi: number, minor: boolean) => {
      if (minor !== sourceIsMinor) {
        await handleChangeOriginalKey(sourceKeyMidi, minor);
        return;
      }
      await handleSelectTargetKey(midi);
    },
    [sourceIsMinor, sourceKeyMidi, handleChangeOriginalKey, handleSelectTargetKey],
  );

  const handleTogglePreserveFormants = useCallback(
    async (next: boolean) => {
      setPreserveFormants(next);
      await engineApi.setPreserveFormants(next);
      flashStatus(
        next
          ? "Formant preservation ON — vocals keep their natural character"
          : "Formant preservation OFF — classic pitch shift",
      );
    },
    [flashStatus],
  );

  const handleToggleGrooveFollowKey = useCallback(async () => {
    const next = !grooveFollowKey;
    setGrooveFollowKey(next);
    await engineApi.setGrooveFollowKey(next);
  }, [grooveFollowKey]);

  /* ── Loop ──────────────────────────────────────────────────────────── */
  const rememberLoop = useCallback((next: LoopRegion) => {
    setLoopRegion(next);
    const slotIdx = activeGrooveSlotRef.current;
    setGrooveSlots((prev) => {
      const cur = prev[slotIdx];
      if (!cur) return prev;
      const updated: [GrooveSlotState | null, GrooveSlotState | null] = [prev[0], prev[1]];
      updated[slotIdx] = { ...cur, loopRegion: next };
      return updated;
    });
  }, []);

  const updateLoop = useCallback(async (next: LoopRegion) => {
    rememberLoop(next);
    await engineApi.setLoopRegion(next);
  }, [rememberLoop]);

  useEffect(() => {
    if (sectionRevisionRef.current === telemetry.section_revision) return;
    sectionRevisionRef.current = telemetry.section_revision;
    if (telemetry.cued_section) rememberLoop(telemetry.cued_section);
  }, [telemetry.section_revision, telemetry.cued_section, rememberLoop]);

  const handleSetLoopA = useCallback(() => {
    const a = telemetry.position_sec;
    const b =
      loopRegion.b_sec <= a + 0.5
        ? Math.min(telemetry.duration_sec || a + 8, a + 16)
        : loopRegion.b_sec;
    updateLoop({ ...loopRegion, a_sec: a, b_sec: b });
    flashStatus(`Loop A set to ${formatTime(a)}`);
  }, [
    telemetry.position_sec,
    telemetry.duration_sec,
    loopRegion,
    updateLoop,
    flashStatus,
  ]);

  const handleSetLoopB = useCallback(() => {
    const b = Math.max(telemetry.position_sec, loopRegion.a_sec + 0.5);
    updateLoop({ ...loopRegion, b_sec: b, enabled: true });
    flashStatus(`Loop B set to ${formatTime(b)} — A–B loop armed`);
  }, [telemetry.position_sec, loopRegion, updateLoop, flashStatus]);

  const toggleLoop = useCallback(() => {
    updateLoop({ ...loopRegion, enabled: !loopRegion.enabled });
  }, [loopRegion, updateLoop]);

  const handleLoopBars = useCallback(
    (bars: 4 | 8) => {
      const next = computeBarLoopRegion({
        bars,
        baseBpm,
        durationSec: telemetry.duration_sec,
        loopRegion,
      });
      if (!next) {
        if (telemetry.duration_sec > 0) {
          flashStatus("Too close to end of track for a bar loop");
        }
        return;
      }
      void (async () => {
        await updateLoop({ a_sec: next.a_sec, b_sec: next.b_sec, enabled: true });
        if (telemetry.position_sec < next.a_sec - 0.02 || telemetry.position_sec >= next.b_sec) {
          await engineApi.seek(next.a_sec);
        }
      })();
      flashStatus(
        next.truncated
          ? `Looped to end (${formatTime(next.a_sec)} → ${formatTime(next.b_sec)})`
          : `${bars}-bar loop active (${formatTime(next.a_sec)} → ${formatTime(next.b_sec)})`,
      );
    },
    [telemetry.duration_sec, telemetry.position_sec, baseBpm, loopRegion, updateLoop, flashStatus],
  );

  const handleLoopFullTrack = useCallback(() => {
    if (telemetry.duration_sec <= 0) return;
    updateLoop({ a_sec: 0, b_sec: telemetry.duration_sec, enabled: true });
    flashStatus(`Looping full track (0:00 → ${formatTime(telemetry.duration_sec)})`);
  }, [telemetry.duration_sec, updateLoop, flashStatus]);

  /* ── Mixer ─────────────────────────────────────────────────────────── */

  /**
   * Re-arms MIDI soft-takeover whenever a continuous control moves from the
   * UI or a scene, so a physical fader has to cross the new value before it
   * takes effect. Fire-and-forget: this must never block a mixer move.
   */
  const notifyMidi = useCallback((action: MidiAction, value01: number) => {
    try {
      void engineApi
        .midiNotifyValue(action, Math.min(1, Math.max(0, value01)))
        .catch(() => undefined);
    } catch {
      /* no bridge */
    }
  }, []);

  /** Inverse of the log filter sweep used by the MIDI layer. */
  const filterHzToNorm = (hz: number) =>
    Math.log(Math.max(300, hz) / 300) / Math.log(20000 / 300);

  const handleVolume = useCallback(
    async (idx: 0 | 1 | 2, layer: LayerId, val: number) => {
      if (idx === 0 || idx === 1) cancelPendingFadeOut(false);
      cancelSceneMorphRef.current?.();
      setVolumes((prev) => {
        const next: [number, number, number] = [...prev];
        next[idx] = val;
        return next;
      });
      notifyMidi({ kind: "set_layer_volume", layer }, val / 1.3);
      await engineApi.setLayerVolume(layer, val, 0.03);
    },
    [cancelPendingFadeOut, notifyMidi],
  );

  const handleMute = useCallback(
    async (idx: 0 | 1 | 2, layer: LayerId) => {
      const target = !mutes[idx];
      setSoloLayer(null);
      preSoloMutesRef.current = null;
      setMutes((prev) => {
        const next: [boolean, boolean, boolean] = [...prev];
        next[idx] = target;
        return next;
      });
      await engineApi.setLayerMute(layer, target);
    },
    [mutes],
  );

  const handleLpf = useCallback(
    async (idx: 0 | 1 | 2, layer: LayerId, hz: number) => {
      cancelSceneMorphRef.current?.();
      setLpfHz((prev) => {
        const next: [number, number, number] = [...prev];
        next[idx] = hz;
        return next;
      });
      notifyMidi({ kind: "set_layer_filter", layer }, filterHzToNorm(hz));
      await engineApi.setLayerFilter(layer, hz);
    },
    [notifyMidi],
  );

  const handleReverb = useCallback(
    async (idx: 0 | 1 | 2, layer: LayerId, send: number) => {
      cancelSceneMorphRef.current?.();
      setReverbSends((prev) => {
        const next: [number, number, number] = [...prev];
        next[idx] = send;
        return next;
      });
      await engineApi.setLayerReverb(layer, send);
    },
    [],
  );

  /* ── Layer 2 step sequencer (prototype) ───────────────────────────── */

  /* ── MIDI control surface ─────────────────────────────────────────── */

  const refreshMidiPorts = useCallback(async () => {
    try {
      setMidiPorts(await engineApi.listMidiInputs());
    } catch (err) {
      flashStatus(`MIDI unavailable: ${err}`);
    }
  }, [flashStatus]);

  const refreshMidiBindings = useCallback(async () => {
    try {
      setMidiBindings(await engineApi.listMidiBindings());
    } catch {
      /* non-fatal */
    }
  }, []);

  const handleConnectMidi = useCallback(
    async (portName: string) => {
      try {
        await engineApi.connectMidiInput(portName);
        clearTempoTaps();
        setMidiPort(portName);
        setMidiLearning(null);
        await refreshMidiBindings();
        flashStatus(`MIDI connected: ${portName}`);
      } catch (err) {
        flashStatus(`MIDI connect failed: ${err}`);
      }
    },
    [clearTempoTaps, refreshMidiBindings, flashStatus],
  );

  const handleDisconnectMidi = useCallback(async () => {
    try {
      await engineApi.disconnectMidiInput();
      clearTempoTaps();
      setMidiPort(null);
      setMidiLearning(null);
      flashStatus("MIDI disconnected");
    } catch (err) {
      flashStatus(`MIDI disconnect failed: ${err}`);
    }
  }, [clearTempoTaps, flashStatus]);

  const handleStartMidiLearn = useCallback(
    async (action: MidiAction) => {
      if (action.kind === "tap_tempo") clearTempoTaps();
      setMidiLearning(action);
      flashStatus(action.kind === "tap_tempo"
        ? "Press the pedal you want to use for tap tempo"
        : "Learning — move the control you want to bind");
      try {
        await engineApi.startMidiLearn(action);
      } catch (err) {
        setMidiLearning(null);
        flashStatus(`Learn failed: ${err}`);
      }
    },
    [clearTempoTaps, flashStatus],
  );

  const handleCancelMidiLearn = useCallback(async () => {
    try {
      await engineApi.cancelMidiLearn();
    } catch {
      /* non-fatal */
    }
    setMidiLearning(null);
  }, []);

  const handleClearMidiBinding = useCallback(
    async (action: MidiAction) => {
      try {
        await engineApi.clearMidiBinding(action);
        await refreshMidiBindings();
      } catch (err) {
        flashStatus(`Clear failed: ${err}`);
      }
    },
    [refreshMidiBindings, flashStatus],
  );

  const handleResetMidiBindings = useCallback(async () => {
    try {
      setMidiBindings(await engineApi.resetMidiBindings());
      flashStatus("MIDI bindings reset to defaults");
    } catch (err) {
      flashStatus(`Reset failed: ${err}`);
    }
  }, [flashStatus]);

  // Subscribe once to MIDI feedback so Learn can complete and the UI can
  // show activity. Guarded like the other bridge calls.
  useEffect(() => {
    let mounted = true;
    const guard = (run: () => Promise<unknown>) => {
      try {
        void run().catch(() => undefined);
      } catch {
        /* no Tauri bridge (e.g. a plain browser) */
      }
    };

    guard(async () => {
      await engineApi.subscribeMidi((feedback) => {
        if (!mounted) return;
        setMidiLast(feedback);
        if (feedback.error) flashStatus(`Could not save MIDI binding. ${feedback.error}`);
        if (typeof feedback.tap_timestamp_us === "number") {
          // Retain hardware timing across IPC deliveries and share the Stage's tap gesture.
          const previous = midiTapClockRef.current;
          const hardwareUs = feedback.tap_timestamp_us;
          const gapMs = previous ? (hardwareUs - previous.hardwareUs) / 1000 : -1;
          const appMs = previous && gapMs > 0 && gapMs <= TEMPO_TAP_TIMEOUT_MS
            ? previous.appMs + gapMs
            : performance.now();
          midiTapClockRef.current = { hardwareUs, appMs };
          void handleTapTempoRef.current(appMs);
        }
        if (feedback.learned) {
          setMidiLearning(null);
          flashStatus(`Saved MIDI mapping for ${feedback.label}`);
          void engineApi
            .listMidiBindings()
            .then((b) => mounted && setMidiBindings(b))
            .catch(() => undefined);
        }
      });
    });
    guard(async () => {
      const ports = await engineApi.listMidiInputs();
      if (mounted) setMidiPorts(ports);
    });
    guard(async () => {
      const active = await engineApi.midiStatus();
      if (mounted) setMidiPort(active);
    });
    guard(async () => {
      const b = await engineApi.listMidiBindings();
      if (mounted) setMidiBindings(b);
    });
    // Hand the scene table to Rust so MIDI can recall scenes without a
    // round trip through the webview.
    guard(() => engineApi.setMidiScenes(MIX_SCENES.map((s) => ({ ...s.mix, crossfade_secs: 1.8 }))));

    return () => {
      mounted = false;
    };
  }, [flashStatus]);

  const handleTogglePatternMode = useCallback(async () => {
    const next = !patternMode;
    try {
      await engineApi.setPercussionPatternMode(next);
      setPatternMode(next);
      flashStatus(
        next
          ? "Layer 2 source: step sequencer — press Play to run the pattern"
          : "Layer 2 source: audio clip",
      );
    } catch (err) {
      flashStatus(`Sequencer unavailable: ${err}`);
    }
  }, [patternMode, flashStatus]);

  const savePattern = useCallback(async (name: string) => {
    const pattern: PercussionPattern = {
      grid: patternGrid,
      length_steps: patternLength,
      steps_per_bar: 16,
      swing: patternSwing,
    };
    const match = savedPatterns.find((item) => item.name === name);
    const saved = { id: match?.id ?? crypto.randomUUID(), name, pattern, extraVoices: extraPatternVoices };
    const next = match
      ? savedPatterns.map((item) => item.id === saved.id ? saved : item)
      : [...savedPatterns, saved];
    await presetStore.savePatterns(next);
    setSavedPatterns(next);
    flashStatus(`Saved pattern “${name}”`);
    return saved.id;
  }, [patternGrid, patternLength, patternSwing, savedPatterns, extraPatternVoices, flashStatus]);

  const loadPattern = useCallback(async ({ name, pattern, extraVoices = [] }: SavedPattern) => {
    await engineApi.setPattern(pattern);
    setPatternGrid(DRUM_VOICES.map((_, voice) =>
      pattern.grid[voice] ?? new Array<number>(MAX_PATTERN_STEPS).fill(0),
    ));
    setExtraPatternVoices(extraVoices);
    setPatternLength(pattern.length_steps);
    setPatternSwing(pattern.swing);
    flashStatus(`Loaded pattern “${name}”`);
  }, [flashStatus]);

  const deletePattern = useCallback(async (id: string) => {
    const next = savedPatterns.filter((item) => item.id !== id);
    await presetStore.savePatterns(next);
    setSavedPatterns(next);
  }, [savedPatterns]);

  const handleSetPatternStep = useCallback(
    async (voice: number, step: number, velocity: number) => {
      setPatternGrid((prev) => {
        const next = prev.map((row) => [...row]);
        next[voice][step] = velocity;
        return next;
      });
      try {
        await engineApi.setPatternStep(voice, step, velocity);
      } catch {
        /* the grid still reflects intent; the engine reports its own errors */
      }
    },
    [],
  );

  const handleTogglePatternStep = useCallback(
    (voice: number, step: number) => {
      const on = patternGrid[voice]?.[step] > 0;
      handleSetPatternStep(voice, step, on ? 0 : DEFAULT_VELOCITY);
    },
    [patternGrid, handleSetPatternStep],
  );

  const handleSetPatternSwing = useCallback(async (swing: number) => {
    setPatternSwing(swing);
    try {
      await engineApi.setPatternSwing(swing);
    } catch {
      /* non-fatal */
    }
  }, []);

  const handleSetPatternLength = useCallback(async (steps: number) => {
    setPatternLength(steps);
    try {
      await engineApi.setPatternLength(steps);
    } catch {
      /* non-fatal */
    }
  }, []);

  const handleToggleRecord = useCallback(async () => {
    const next = !patternRecord;
    setPatternRecord(next);
    try {
      await engineApi.setPatternRecord(next);
      flashStatus(
        next
          ? "Step-record armed — play pads to write them into the pattern"
          : "Step-record off",
      );
    } catch (err) {
      flashStatus(`Record arm failed: ${err}`);
    }
  }, [patternRecord, flashStatus]);

  const handlePlayDrum = useCallback(async (voice: number, velocity = 110) => {
    try {
      await engineApi.triggerDrumVoice(voice, velocity);
    } catch {
      /* non-fatal */
    }
  }, []);

  const handleClearPattern = useCallback(async () => {
    setPatternGrid(DRUM_VOICES.map(() => new Array<number>(MAX_PATTERN_STEPS).fill(0)));
    try {
      await engineApi.clearPattern();
      flashStatus("Pattern cleared");
    } catch (err) {
      flashStatus(`Clear failed: ${err}`);
    }
  }, [flashStatus]);

  // The engine writes recorded steps itself; mirror each one into the local
  // grid when its revision changes rather than re-fetching the whole pattern.
  useEffect(() => {
    const rev = telemetry.record_revision;
    if (rev === lastRecordRevRef.current) return;
    lastRecordRevRef.current = rev;
    if (rev === 0) return;
    const { record_voice: v, record_step: st, record_velocity: vel } = telemetry;
    setPatternGrid((prev) => {
      if (!prev[v] || prev[v][st] === vel) return prev;
      const next = prev.map((row) => [...row]);
      next[v][st] = vel;
      return next;
    });
  }, [
    telemetry.record_revision,
    telemetry.record_voice,
    telemetry.record_step,
    telemetry.record_velocity,
  ]);

  const handleBarSyncPerc = useCallback(async () => {
    const target = !telemetry.percussion_active;
    await engineApi.armLayerBarSync("percussion", target);
    flashStatus(
      telemetry.is_playing
        ? `Percussion ${target ? "IN" : "OUT"} armed for next downbeat`
        : `Percussion ${target ? "ON" : "OFF"}`,
    );
  }, [telemetry.is_playing, telemetry.percussion_active, flashStatus]);

  /** Stop mirroring an in-flight crossfade (a manual move takes precedence). */
  const cancelSceneMorph = useCallback(() => {
    if (morphFrameRef.current !== null) {
      cancelAnimationFrame(morphFrameRef.current);
      morphFrameRef.current = null;
    }
    setSceneMorph(null);
  }, []);

  cancelSceneMorphRef.current = cancelSceneMorph;

  const handleApplyScene = useCallback(
    (preset: ScenePreset) => {
      cancelPendingFadeOut(false);
      cancelSceneMorph();

      const fromId = activeScene;
      const fromVolumes: [number, number, number] = [...volumes];
      const fromLpf: [number, number, number] = [...lpfHz];
      const fromReverb: [number, number, number] = [...reverbSends];

      setActiveScene(preset.id);
      if (preset.mix.volumes[2] > 0.05 && !padEnabled) setPadEnabled(true);

      // The scene moves every continuous control, so every bound fader must
      // be picked up again before it can take over.
      LAYERS.forEach((l) => {
        notifyMidi({ kind: "set_layer_volume", layer: l.id }, preset.mix.volumes[l.index] / 1.3);
        notifyMidi(
          { kind: "set_layer_filter", layer: l.id },
          filterHzToNorm(preset.mix.lpf_hz[l.index]),
        );
      });

      // Drive the engine and the on-screen morph independently. A failed
      // bridge call must surface in the status bar, not strand the faders
      // half-way between two scenes with no explanation.
      void (async () => {
        try {
          if (preset.mix.volumes[2] > 0.05 && !padEnabled) {
            await engineApi.setPadEnabled(true, sceneFadeSecs);
          }
          await engineApi.applyScene({ ...preset.mix, crossfade_secs: sceneFadeSecs });
          flashStatus(`Scene: ${preset.name} (${sceneFadeSecs.toFixed(1)}s crossfade)`);
        } catch (err) {
          flashStatus(`Scene "${preset.name}" failed: ${err}`);
        }
      })();

      // The engine ramps its own gains; walk the on-screen faders along the
      // same curve so the morph is visible rather than an unexplained jump.
      const totalMs = Math.max(1, sceneFadeSecs * 1000);
      const started = performance.now();
      const lerp3 = (
        a: [number, number, number],
        b: [number, number, number],
        t: number,
      ): [number, number, number] => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
      ];

      const step = (now: number) => {
        const t = Math.min(1, (now - started) / totalMs);
        setVolumes(lerp3(fromVolumes, preset.mix.volumes, t));
        setLpfHz(lerp3(fromLpf, preset.mix.lpf_hz, t));
        setReverbSends(lerp3(fromReverb, preset.mix.reverb_send, t));
        setSceneMorph({
          fromId,
          toId: preset.id,
          progress: t,
          totalSecs: sceneFadeSecs,
        });

        if (t < 1) {
          morphFrameRef.current = requestAnimationFrame(step);
        } else {
          morphFrameRef.current = null;
          setSceneMorph(null);
        }
      };
      morphFrameRef.current = requestAnimationFrame(step);
    },
    [
      cancelPendingFadeOut,
      cancelSceneMorph,
      notifyMidi,
      activeScene,
      volumes,
      lpfHz,
      reverbSends,
      padEnabled,
      sceneFadeSecs,
      flashStatus,
    ],
  );

  useEffect(
    () => () => {
      if (morphFrameRef.current !== null) cancelAnimationFrame(morphFrameRef.current);
    },
    [],
  );

  /**
   * Solo is a UI construct: the engine only knows mute, so soloing mutes every
   * other layer and remembers what was muted beforehand to restore on release.
   */
  const handleSolo = useCallback(
    async (layer: LayerId) => {
      const clearing = soloLayer === layer;

      if (clearing) {
        const restore = preSoloMutesRef.current ?? [false, false, false];
        preSoloMutesRef.current = null;
        setSoloLayer(null);
        setMutes([...restore] as [boolean, boolean, boolean]);
        await Promise.all(
          LAYERS.map((l) => engineApi.setLayerMute(l.id, restore[l.index])),
        );
        flashStatus("Solo cleared");
        return;
      }

      if (preSoloMutesRef.current === null) preSoloMutesRef.current = [...mutes];
      const next: [boolean, boolean, boolean] = [true, true, true];
      const soloed = LAYERS.find((l) => l.id === layer);
      if (soloed) next[soloed.index] = false;

      setSoloLayer(layer);
      setMutes(next);
      await Promise.all(LAYERS.map((l) => engineApi.setLayerMute(l.id, next[l.index])));
      flashStatus(`Solo: ${soloed?.name ?? layer}`);
    },
    [soloLayer, mutes, flashStatus],
  );

  const handleTogglePad = useCallback(async () => {
    const next = !padEnabled;
    setPadEnabled(next);
    await engineApi.setPadEnabled(next, 1.8);
    flashStatus(
      next
        ? `Ambient Pad active (${formatKeyName(padKeyMidi, padIsMinor)})`
        : "Ambient Pad fading out",
    );
  }, [padEnabled, padKeyMidi, padIsMinor, flashStatus]);

  const handleSetPadWarmth = useCallback(async (w: number) => {
    setPadWarmth(w);
    await engineApi.setPadWarmth(w);
  }, []);

  const handleOneShot = useCallback(async (id: number) => {
    setFiringPad(id);
    await engineApi.triggerOneShot(id);
    window.setTimeout(() => setFiringPad((cur) => (cur === id ? null : cur)), 320);
  }, []);

  /* ── Master bus ────────────────────────────────────────────────────── */
  const updateEq = useCallback(async (low: number, mid: number, high: number) => {
    setEqLow(low);
    setEqMid(mid);
    setEqHigh(high);
    await engineApi.setEq(low, mid, high);
  }, []);

  const handleSetMasterVol = useCallback(
    async (v: number) => {
      setMasterVol(v);
      notifyMidi({ kind: "set_master_volume" }, v / 1.25);
      await engineApi.setMasterVolume(v);
    },
    [notifyMidi],
  );

  const handleTogglePower = useCallback(async () => {
    const next = !powerOn;
    setPowerOn(next);
    await engineApi.setMasterVolume(next ? masterVol : 0);
    if (!next) await engineApi.pause();
    flashStatus(next ? "Output bus live" : "Output bus muted (standby)");
  }, [powerOn, masterVol, flashStatus]);

  const handleSetVocalMode = useCallback(
    async (mode: VocalMode) => {
      const amount = VOCAL_AMOUNT[mode];
      setVocalReduce(amount);
      await engineApi.setVocalReduce(amount);
      flashStatus(
        mode === "off"
          ? "Vocal attenuator off — full mix"
          : mode === "on"
            ? "Vocal attenuator on — centre vocal ducked"
            : "Vocal aware — partial duck, bass-safe",
      );
    },
    [flashStatus],
  );

  const handleSetVocalReduce = useCallback(async (amount: number) => {
    setVocalReduce(amount);
    await engineApi.setVocalReduce(amount);
  }, []);

  const updateMetronome = useCallback(
    async (enabled: boolean, vol: number, bars: number) => {
      setMetroEnabled(enabled);
      setMetroVol(vol);
      setCountInBars(bars);
      await engineApi.setMetronome(enabled, vol, bars);
    },
    [],
  );

  const handleClickRouting = useCallback(async (route: ClickRouting) => {
    try {
      await engineApi.setClickRouting(route);
      setClickRouting(route);
      await presetStore.saveClickRouting(route);
    } catch (err) {
      flashStatus(`Click routing failed: ${err}`);
    }
  }, [flashStatus]);

  const handleTestClick = useCallback(async () => {
    try {
      await engineApi.testClickOutput();
    } catch (err) {
      flashStatus(`Click test failed: ${err}`);
    }
  }, [flashStatus]);

  /* ── Setlist ───────────────────────────────────────────────────────── */
  const handleSaveToSetlist = useCallback(async () => {
    const name =
      newSongName.trim() ||
      grooveMeta?.title ||
      `Preset (${formatKeyName(padKeyMidi, padIsMinor)})`;
    const item: SetlistItem = {
      id: `${Date.now()}`,
      name,
      groovePath: grooveMeta?.path ?? null,
      percussionPath: percMeta?.path ?? null,
      baseBpm,
      tempoPercent,
      keyMidi: padKeyMidi,
      isMinor: padIsMinor,
      pitchSemitones,
      grooveFollowKey,
      loopRegion,
      vocalReduce,
      padWarmth,
    };
    const next = [...setlist, item];
    setSetlist(next);
    setActiveSetlistId(item.id);
    setNewSongName("");
    await presetStore.saveSetlist(next);
    flashStatus(`Saved "${name}" to setlist`);
  }, [
    newSongName,
    grooveMeta,
    percMeta,
    padKeyMidi,
    padIsMinor,
    baseBpm,
    tempoPercent,
    pitchSemitones,
    grooveFollowKey,
    loopRegion,
    vocalReduce,
    padWarmth,
    setlist,
    flashStatus,
  ]);

  const handleRecallSetlist = useCallback(
    async (item: SetlistItem) => {
      cancelPendingFadeOut(true);
      setActiveSetlistId(item.id);
      setPadWarmth(item.padWarmth);
      await syncPadToKey(item.keyMidi, item.isMinor);
      await engineApi.setPadWarmth(item.padWarmth);

      setBaseBpm(item.baseBpm);
      setTempoPercent(item.tempoPercent);
      setPitchSemitones(item.pitchSemitones);
      setGrooveFollowKey(item.grooveFollowKey);
      setVocalReduce(item.vocalReduce);

      await engineApi.setBaseBpm(item.baseBpm);
      await engineApi.setTempo(item.tempoPercent);
      await engineApi.setPitch(item.pitchSemitones);
      await engineApi.setGrooveFollowKey(item.grooveFollowKey);
      await engineApi.setVocalReduce(item.vocalReduce);
      await updateLoop(item.loopRegion);

      if (item.groovePath) {
        try {
          const meta = await engineApi.loadAudioFile("groove", item.groovePath);
          setGrooveMeta(meta);
          setSourceKeyMidi(meta.detected_key_midi);
          setSourceIsMinor(meta.is_minor);
          await engineApi.setBaseBpm(item.baseBpm);
          const slot = activeGrooveSlotRef.current;
          setGrooveSlots((prev) => {
            const next: typeof prev = [prev[0], prev[1]];
            next[slot] = { meta, baseBpm: item.baseBpm, loopRegion: item.loopRegion };
            return next;
          });
        } catch (err) {
          flashStatus(`Could not reload groove file: ${err}`);
        }
      }
      if (item.percussionPath) {
        try {
          const meta = await engineApi.loadAudioFile("percussion", item.percussionPath);
          setPercMeta(meta);
        } catch {
          /* optional percussion file is allowed to be missing */
        }
      }
      flashStatus(
        `Recalled "${item.name}" — Key ${formatKeyName(item.keyMidi, item.isMinor)}`,
      );
    },
    [cancelPendingFadeOut, syncPadToKey, updateLoop, flashStatus],
  );

  const handleDeleteSetlist = useCallback(
    async (id: string) => {
      const next = setlist.filter((s) => s.id !== id);
      setSetlist(next);
      if (activeSetlistId === id) setActiveSetlistId(null);
      await presetStore.saveSetlist(next);
    },
    [setlist, activeSetlistId],
  );

  /* ── Export ────────────────────────────────────────────────────────── */
  const handleExportWav = useCallback(async () => {
    try {
      const defaultName = grooveMeta?.title
        ? `${grooveMeta.title}-grooveshift`
        : `grooveshift-${formatKeyName(padKeyMidi, padIsMinor)}`;
      const outputPath = await engineApi.pickExportPath(defaultName);
      if (!outputPath) return;

      setIsExporting(true);
      flashStatus(`Rendering offline ${exportBitDepth}-bit WAV...`);
      const durationSecs =
        loopRegion.enabled && loopRegion.b_sec > loopRegion.a_sec
          ? (loopRegion.b_sec - loopRegion.a_sec) * 2 / (tempoPercent / 100)
          : grooveMeta
            ? grooveMeta.duration_sec / (tempoPercent / 100)
            : 24;

      const res = await engineApi.exportWav({
        output_path: outputPath,
        duration_secs: durationSecs,
        bit_depth: exportBitDepth,
        tempo_ratio: tempoPercent / 100,
        percussion_pattern: patternMode ? {
          grid: patternGrid, length_steps: patternLength, steps_per_bar: 16, swing: patternSwing,
        } : undefined,
        percussion_pattern_active: patternMode ? telemetry.percussion_active : undefined,
        pitch_semitones: pitchSemitones,
        groove_follow_key: grooveFollowKey,
        loop_region: loopRegion,
        volumes,
        lpf_hz: lpfHz,
        reverb_send: reverbSends,
        pad_enabled: padEnabled,
        pad_root_midi: padKeyMidi,
        pad_is_minor: padIsMinor,
        pad_warmth: padWarmth,
        eq_low_db: eqLow,
        eq_mid_db: eqMid,
        eq_high_db: eqHigh,
        vocal_reduce: vocalReduce,
      });
      flashStatus(
        `Exported ${res.bit_depth}-bit WAV (${formatTime(res.duration_secs)} @ ${res.sample_rate} Hz)`,
      );
    } catch (err) {
      flashStatus(`Export failed: ${err}`);
    } finally {
      setIsExporting(false);
    }
  }, [
    grooveMeta,
    padKeyMidi,
    padIsMinor,
    exportBitDepth,
    patternGrid,
    patternLength,
    patternMode,
    patternSwing,
    telemetry.percussion_active,
    loopRegion,
    tempoPercent,
    pitchSemitones,
    grooveFollowKey,
    volumes,
    lpfHz,
    reverbSends,
    padEnabled,
    padWarmth,
    eqLow,
    eqMid,
    eqHigh,
    vocalReduce,
    flashStatus,
  ]);

  /* ── Stage keyboard shortcuts ──────────────────────────────────────── */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;

      if (view === "stage" && e.key.toLowerCase() === "t" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (!e.repeat) void handleTapTempo(e.timeStamp);
      } else if (e.code === "Space") {
        if (target?.getAttribute("aria-keyshortcuts") === "T") return;
        e.preventDefault();
        togglePlay();
      } else if (e.key === "Tab") {
        if (view !== "stage" || target?.closest("[data-native-tab]")) return;
        e.preventDefault();
        void handleToggleSlot();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSkipSeconds(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSkipSeconds(5);
      } else if (e.key === "[") {
        handleSetLoopA();
      } else if (e.key === "]") {
        handleSetLoopB();
      } else if (e.key === "l" || e.key === "L") {
        toggleLoop();
      } else if (e.key === "p" || e.key === "P") {
        handleTogglePad();
      } else if (e.key === "b" || e.key === "B") {
        handleBarSyncPerc();
      } else if (["1", "2", "3", "4"].includes(e.key)) {
        handleOneShot(Number(e.key) - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    view,
    handleTapTempo,
    togglePlay,
    handleToggleSlot,
    handleSkipSeconds,
    handleSetLoopA,
    handleSetLoopB,
    toggleLoop,
    handleTogglePad,
    handleBarSyncPerc,
    handleOneShot,
  ]);

  return {
    // engine
    engineInfo,
    outputDevices,
    diskCacheStats,
    handleClearDiskCache,
    switchingDevice,
    handleRefreshDevices,
    handleSelectOutputDevice,
    telemetry,
    statusMsg,
    flashStatus,
    // chrome
    view,
    setView,
    theme,
    setTheme,
    zoom,
    setZoom,
    tool,
    setTool,
    // clips & dual quick-switch slots
    grooveMeta,
    grooveSlots,
    activeGrooveSlot,
    loadingSlot,
    slotSwitchMode,
    setSlotSwitchMode,
    slotCrossfadeSecs,
    setSlotCrossfadeSecs,
    slotBpmSync,
    handleToggleSlotBpmSync,
    stageLoopInSlot,
    handlePickSlot,
    handleSwitchSlot,
    handleToggleSlot,
    handleClearSlot,
    percMeta,
    loadingLayer,
    loadingTitle,
    loadingQueueIdx,
    prewarmProgress,
    autoResetOnLoad,
    setAutoResetOnLoad,
    peaks,
    handlePickTrack,
    loadPercussionFromPath,
    handleClearLayer,
    // tempo / pitch / key
    baseBpm,
    handleSetBaseBpm,
    handleTapBaseBpm,
    handleTapTempo,
    tempoTapCount,
    tempoTargetBpm,
    tempoPercent,
    handleSetTempoPercent,
    handleSetTargetBpm,
    handleResetTempo,
    pitchSemitones,
    handleSetPitchSemitones,
    handleResetPitch,
    grooveFollowKey,
    handleToggleGrooveFollowKey,
    preserveFormants,
    handleTogglePreserveFormants,
    sourceKeyMidi,
    sourceIsMinor,
    handleChangeOriginalKey,
    padKeyMidi,
    padIsMinor,
    handleSelectKey,
    handleSelectTargetKey,
    padBridgeSecs,
    setPadBridgeSecs,
    padWarmth,
    handleSetPadWarmth,
    padEnabled,
    handleTogglePad,
    computedLiveBpm,
    originalKeyLabel,
    transposedKeyLabel,
    // loop
    loopRegion,
    updateLoop,
    handleSetLoopA,
    handleSetLoopB,
    toggleLoop,
    handleLoopBars,
    handleLoopFullTrack,
    // mixer
    volumes,
    handleVolume,
    mutes,
    handleMute,
    lpfHz,
    handleLpf,
    reverbSends,
    handleReverb,
    handleBarSyncPerc,
    activeScene,
    sceneMorph,
    soloLayer,
    handleSolo,
    midiPorts,
    midiPort,
    midiBindings,
    midiLearning,
    midiLast,
    refreshMidiPorts,
    handleConnectMidi,
    handleDisconnectMidi,
    handleStartMidiLearn,
    handleCancelMidiLearn,
    handleClearMidiBinding,
    handleResetMidiBindings,
    patternMode,
    handleTogglePatternMode,
    patternGrid,
    extraPatternVoices,
    setExtraPatternVoices,
    savedPatterns,
    savePattern,
    loadPattern,
    deletePattern,
    handleTogglePatternStep,
    handleSetPatternStep,
    patternLength,
    handleSetPatternLength,
    patternSwing,
    handleSetPatternSwing,
    handleClearPattern,
    patternRecord,
    handleToggleRecord,
    handlePlayDrum,
    sceneFadeSecs,
    setSceneFadeSecs,
    handleApplyScene,
    firingPad,
    handleOneShot,
    // master
    eqLow,
    eqMid,
    eqHigh,
    updateEq,
    masterVol,
    handleSetMasterVol,
    powerOn,
    handleTogglePower,
    vocalMode: vocalModeFor(vocalReduce),
    handleSetVocalMode,
    vocalReduce,
    handleSetVocalReduce,
    metroEnabled,
    metroVol,
    countInBars,
    clickRouting,
    handleClickRouting,
    handleTestClick,
    updateMetronome,
    handleCountIn,
    // transport
    togglePlay,
    handleStop,
    handleFadeOut,
    isFadingOut,
    handleSkipSeconds,
    handleNextTrack,
    handlePrevTrack,
    repeatMode,
    cycleRepeatMode,
    // queue & drag-to-play
    queue,
    currentQueueIdx,
    playQueueIndex,
    addPathsToQueue,
    handleAddQueueTracks,
    handlePrewarmQueue,
    handleMoveQueue,
    handleRemoveQueue,
    handleClearQueue,
    draggedLoop,
    dragPointer,
    activeDropTarget,
    beginLoopDrag,
    consumeSuppressedClick,
    // setlist
    setlist,
    activeSetlistId,
    newSongName,
    setNewSongName,
    handleSaveToSetlist,
    handleRecallSetlist,
    handleDeleteSetlist,
    // export
    exportBitDepth,
    setExportBitDepth,
    isExporting,
    handleExportWav,
  };
}

export type ConsoleApi = ReturnType<typeof useConsoleState>;

const ConsoleContext = createContext<ConsoleApi | null>(null);

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const value = useConsoleState();
  return <ConsoleContext.Provider value={value}>{children}</ConsoleContext.Provider>;
}

export function useConsole(): ConsoleApi {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error("useConsole must be used inside <ConsoleProvider>");
  return ctx;
}

/** Linear gain → dB readout, matching the console's output trim labels. */
export function gainToDb(gain: number): string {
  if (gain <= 0.0001) return "-∞";
  const db = 20 * Math.log10(gain);
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}dB`;
}

export { formatKeyName, formatTime };
