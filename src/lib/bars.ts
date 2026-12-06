export interface LoopBounds {
  a_sec: number;
  b_sec: number;
  enabled: boolean;
}

export interface BarGridMarker {
  /** Position in source clip seconds. */
  sec: number;
  kind: "bar" | "beat";
  /** 1-based bar number anchored at the loop start (`1` = Loop A). May be <= 0 before Loop A. */
  barNumber: number;
  /** True when the marker lies inside an enabled A–B loop region. */
  inLoop: boolean;
}

const BAR_STEPS = [1, 2, 4, 8, 16, 32, 64, 128];

/** Duration of one 4/4 bar in source clip seconds. */
export function barDurationSec(baseBpm: number): number {
  return (60 / Math.max(40, baseBpm)) * 4;
}

/**
 * Returns the bar-grid anchor in source seconds.
 * When a loop region is defined (`b_sec > a_sec`), Bar 1 is anchored directly
 * on top of `a_sec` (the start of the loop); otherwise it anchors at `0`.
 */
export function loopAnchorSec(loopRegion: LoopBounds): number {
  if (loopRegion.b_sec > loopRegion.a_sec) {
    return Math.max(0, loopRegion.a_sec);
  }
  return 0;
}

/**
 * Computes a `bars`-long loop starting at Loop A (`loopAnchorSec`) so quick-loop
 * buttons (`4B` / `8B`) always align with the start of the loop instead of
 * overwriting Loop A with the current playhead.
 */
export function computeBarLoopRegion(params: {
  bars: number;
  baseBpm: number;
  durationSec: number;
  loopRegion: LoopBounds;
}): { a_sec: number; b_sec: number; enabled: true; truncated: boolean } | null {
  const { bars, baseBpm, durationSec, loopRegion } = params;
  if (durationSec <= 0 || bars <= 0) return null;

  const a = Math.min(durationSec, Math.max(0, loopAnchorSec(loopRegion)));
  const barSec = barDurationSec(baseBpm);
  const targetB = a + barSec * bars;
  const b = Math.min(durationSec, targetB);
  if (b <= a + 0.5) return null;

  return {
    a_sec: a,
    b_sec: b,
    enabled: true,
    truncated: targetB > durationSec + 0.25,
  };
}

/**
 * Generates visible bar and beat gridlines in source clip seconds, anchored so
 * Bar 1 (`barNumber === 1`) always lands directly on top of the loop start (`a_sec`).
 */
export function computeVisibleBarGrid(params: {
  durationSec: number;
  baseBpm: number;
  viewStartSec: number;
  viewEndSec: number;
  plotWidthPx: number;
  loopRegion: LoopBounds;
}): BarGridMarker[] {
  const { durationSec, baseBpm, viewStartSec, viewEndSec, plotWidthPx, loopRegion } = params;
  if (durationSec <= 0 || baseBpm <= 0 || plotWidthPx <= 0 || viewEndSec <= viewStartSec) {
    return [];
  }

  const anchor = Math.min(durationSec, loopAnchorSec(loopRegion));
  const barSec = barDurationSec(baseBpm);
  const beatSec = barSec / 4;
  const visibleSec = viewEndSec - viewStartSec;
  const barPx = (barSec / visibleSec) * plotWidthPx;
  const beatPx = barPx / 4;

  let barStep = BAR_STEPS[BAR_STEPS.length - 1];
  for (const step of BAR_STEPS) {
    if (step * barPx >= 28) {
      barStep = step;
      break;
    }
  }
  const showBeats = barStep === 1 && beatPx >= 14;

  const minK = Math.floor((viewStartSec - anchor) / barSec) - 1;
  const maxK = Math.ceil((viewEndSec - anchor) / barSec) + 1;
  const startK = Math.floor(minK / barStep) * barStep;

  const hasValidLoop = loopRegion.enabled && loopRegion.b_sec > loopRegion.a_sec;
  const isInLoop = (s: number) =>
    hasValidLoop && s >= loopRegion.a_sec - 1e-4 && s <= loopRegion.b_sec + 1e-4;

  const markers: BarGridMarker[] = [];
  for (let k = startK; k <= maxK; k += barStep) {
    const sec = anchor + k * barSec;
    if (sec >= -1e-6 && sec <= durationSec + 1e-6 && sec >= viewStartSec - 1e-6 && sec <= viewEndSec + 1e-6) {
      const clamped = Math.min(durationSec, Math.max(0, sec));
      markers.push({
        sec: clamped,
        kind: "bar",
        barNumber: k + 1,
        inLoop: isInLoop(clamped),
      });
    }

    if (showBeats) {
      for (let beat = 1; beat <= 3; beat++) {
        const bSec = sec + beat * beatSec;
        if (
          bSec >= 0 &&
          bSec <= durationSec + 1e-6 &&
          bSec >= viewStartSec - 1e-6 &&
          bSec <= viewEndSec + 1e-6
        ) {
          const clamped = Math.min(durationSec, Math.max(0, bSec));
          markers.push({
            sec: clamped,
            kind: "beat",
            barNumber: k + 1,
            inLoop: isInLoop(clamped),
          });
        }
      }
    }
  }

  return markers;
}
