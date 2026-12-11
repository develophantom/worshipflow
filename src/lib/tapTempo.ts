export const TEMPO_TAPS_PER_BAR = 4;
export const TEMPO_TAP_TIMEOUT_MS = 1_800;

export function recordTempoTap(taps: readonly number[], time: number) {
  const gap = time - (taps[taps.length - 1] ?? -Infinity);
  // Discard accidental double presses within a fraction of the fastest beat.
  if (gap < 200) return { taps, bpm: null };

  const next = gap > TEMPO_TAP_TIMEOUT_MS ? [time] : [...taps, time];
  if (next.length < TEMPO_TAPS_PER_BAR) return { taps: next, bpm: null };

  const intervals = next.slice(1).map((tap, index) => tap - next[index]);
  // Fit the beat spacing across all four timestamps to reduce sensitivity to tap jitter.
  const beatMs = (3 * (time - next[0]) + (next[2] - next[1])) / 10;
  const bpm = Math.round(60_000 / beatMs);
  if (bpm < 40 || bpm > 220 || Math.max(...intervals) > Math.min(...intervals) * 1.65) {
    return { taps: [time], bpm: null };
  }
  return { taps: [], bpm };
}
