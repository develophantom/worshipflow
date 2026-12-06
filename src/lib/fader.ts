/**
 * Console fader taper.
 *
 * A fader that is linear in dB wastes most of its travel: with a -60 dB floor,
 * unity sits at 96% of the throw and every useful move happens in the top few
 * pixels. Real consoles use a tapered scale instead, where unity lands around
 * three-quarters up and the bottom of the throw compresses quickly into
 * silence. The table below is that taper, as (position, dB) breakpoints with
 * linear interpolation between them.
 *
 * Positions are 0 (silent) to 1 (top of throw). Sharing one taper across every
 * strip is what makes the levels comparable at a glance.
 */
type Breakpoint = readonly [position: number, db: number];

const TAPER: readonly Breakpoint[] = [
  [0.0, -60],
  [0.1, -40],
  [0.3, -20],
  [0.5, -10],
  [0.75, 0],
  [1.0, 2.3],
];

/** Anything at or below this reads as silence rather than a very small gain. */
export const SILENCE_DB = -60;

/** Tick marks drawn beside the fader bank, top to bottom. */
export const FADER_TICKS: { db: number; label: string }[] = [
  { db: 2.3, label: "+2" },
  { db: 0, label: "0" },
  { db: -10, label: "-10" },
  { db: -20, label: "-20" },
  { db: -40, label: "-40" },
  { db: SILENCE_DB, label: "-∞" },
];

function interpolate(x: number, from: 0 | 1, to: 0 | 1): number {
  const first = TAPER[0];
  const last = TAPER[TAPER.length - 1];
  if (x <= first[from]) return first[to];
  if (x >= last[from]) return last[to];

  for (let i = 1; i < TAPER.length; i++) {
    const a = TAPER[i - 1];
    const b = TAPER[i];
    if (x <= b[from]) {
      const span = b[from] - a[from];
      const t = span === 0 ? 0 : (x - a[from]) / span;
      return a[to] + t * (b[to] - a[to]);
    }
  }
  return last[to];
}

/** Fader position (0..1) for a level in dB. */
export function dbToPosition(db: number): number {
  return interpolate(db, 1, 0);
}

/** Level in dB for a fader position (0..1). */
export function positionToDb(position: number): number {
  return interpolate(position, 0, 1);
}

/** Linear gain for a level in dB; the floor maps to true silence. */
export function dbToGain(db: number): number {
  return db <= SILENCE_DB ? 0 : 10 ** (db / 20);
}

/** Level in dB for a linear gain; silence maps to the floor. */
export function gainToDb(gain: number): number {
  return gain <= 0 ? SILENCE_DB : Math.max(SILENCE_DB, 20 * Math.log10(gain));
}

/** Fader position (0..1) for a linear gain. */
export function gainToPosition(gain: number): number {
  return dbToPosition(gainToDb(gain));
}

/** Linear gain for a fader position (0..1), clamped to the channel ceiling. */
export function positionToGain(position: number, maxGain: number): number {
  return Math.min(maxGain, dbToGain(positionToDb(position)));
}

/** Human-readable dB for a channel readout. */
export function formatDb(gain: number): string {
  if (gain <= 0) return "-∞";
  const db = gainToDb(gain);
  if (db <= SILENCE_DB) return "-∞";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}
