export type DropTargetKind =
  | "slot-1"
  | "slot-2"
  | "transport-play"
  | "waveform"
  | "layer-percussion"
  | "loops-list";

export interface DraggedLoopPayload {
  /** Queue index when dragging an existing loop from the Loops list. */
  queueIndex?: number;
  /** Filesystem path of the dragged loop (or first dropped OS file). */
  path: string;
  /** Display title shown on the floating drag pill. */
  title: string;
  /** Optional BPM / key subtitle shown on the floating drag pill. */
  meta?: string;
  /** True when dragging external files from Finder via Tauri drag-drop. */
  externalPaths?: string[];
}

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  "wav",
  "mp3",
  "flac",
  "m4a",
  "aac",
  "ogg",
  "aiff",
  "aif",
  "opus",
]);

/** Returns true if the filename/path has a Symphonia-supported audio extension. */
export function isSupportedAudioPath(filePath: string): boolean {
  const clean = filePath.trim();
  const dot = clean.lastIndexOf(".");
  if (dot < 0 || dot === clean.length - 1) return false;
  const ext = clean.slice(dot + 1).toLowerCase();
  return SUPPORTED_AUDIO_EXTENSIONS.has(ext);
}

/** Filters an array of dropped filesystem paths to supported audio files only. */
export function filterAudioPaths(paths: readonly string[]): string[] {
  return paths.filter(isSupportedAudioPath);
}

/** Converts a Tauri PhysicalPosition into CSS viewport coordinates for hit-testing. */
export function physicalToCssPoint(
  pos: { x: number; y: number },
  devicePixelRatio: number,
): { x: number; y: number } {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: pos.x / dpr, y: pos.y / dpr };
}

/** Walks up from an element to find the nearest valid drop target identifier. */
export function resolveDropTargetFromElement(el: Element | null): DropTargetKind | null {
  if (!el || typeof el.closest !== "function") return null;
  const match = el.closest("[data-drop-target]");
  const val = match?.getAttribute("data-drop-target");
  if (
    val === "slot-1" ||
    val === "slot-2" ||
    val === "transport-play" ||
    val === "waveform" ||
    val === "layer-percussion" ||
    val === "loops-list"
  ) {
    return val;
  }
  return null;
}

/** Human-readable action prompt shown on the floating drag badge. */
export function dropTargetLabel(target: DropTargetKind | null): string {
  switch (target) {
    case "slot-1":
      return "Stage in Slot 1";
    case "slot-2":
      return "Stage in Slot 2";
    case "transport-play":
      return "Drop to Play & Loop";
    case "waveform":
      return "Drop on Stage to Play & Loop";
    case "layer-percussion":
      return "Drop into Layer 2 (Bar-Synced)";
    case "loops-list":
      return "Drop to Add to Loops";
    default:
      return "Drag onto Slot 1/2, Play, or PRC";
  }
}
