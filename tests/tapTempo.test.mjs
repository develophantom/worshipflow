import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { recordTempoTap } from "../src/lib/tapTempo.ts";

function capture(times) {
  return times.reduce(({ taps }, time) => recordTempoTap(taps, time), { taps: [], bpm: null });
}

describe("one-bar tap tempo", () => {
  it("commits once on the fourth tap using all three beat intervals", () => {
    assert.deepEqual(capture([100, 710, 1300]), { taps: [100, 710, 1300], bpm: null });
    assert.deepEqual(capture([100, 710, 1300, 1900]), { taps: [], bpm: 100 });
    assert.deepEqual(capture([100, 710, 1300, 1900, 2600]), { taps: [2600], bpm: null });
  });

  it("filters double presses and restarts after a pause", () => {
    assert.equal(capture([100, 150, 700, 1300, 1900]).bpm, 100);
    assert.deepEqual(capture([100, 700, 1300, 3200]), { taps: [3200], bpm: null });
  });

  it("accepts slow tempos and discards uneven or out-of-range bars", () => {
    assert.equal(capture([0, 1500, 3000, 4500]).bpm, 40);
    assert.equal(capture([0, 500, 1500, 2000]).bpm, null);
    assert.equal(capture([0, 240, 480, 720]).bpm, null);
  });
});
