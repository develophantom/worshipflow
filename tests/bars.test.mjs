import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  barDurationSec,
  computeBarLoopRegion,
  computeVisibleBarGrid,
  loopAnchorSec,
} from "../src/lib/bars.ts";

describe("bar & loop alignment", () => {
  it("anchors Bar 1 directly on top of Loop A", () => {
    assert.equal(loopAnchorSec({ a_sec: 12.35, b_sec: 20.35, enabled: true }), 12.35);
    assert.equal(loopAnchorSec({ a_sec: 12.35, b_sec: 20.35, enabled: false }), 12.35);
    assert.equal(loopAnchorSec({ a_sec: 0, b_sec: 0, enabled: false }), 0);
  });

  it("4B and 8B quick loops start from Loop A instead of overwriting it", () => {
    // 120 BPM => 2.0s per bar
    assert.equal(barDurationSec(120), 2.0);

    const fourBars = computeBarLoopRegion({
      bars: 4,
      baseBpm: 120,
      durationSec: 60,
      loopRegion: { a_sec: 12.5, b_sec: 24.0, enabled: false },
    });
    assert.deepEqual(fourBars, {
      a_sec: 12.5,
      b_sec: 20.5,
      enabled: true,
      truncated: false,
    });

    // Switching from 4B to 8B keeps the exact same Loop A
    const eightBars = computeBarLoopRegion({
      bars: 8,
      baseBpm: 120,
      durationSec: 60,
      loopRegion: { a_sec: fourBars.a_sec, b_sec: fourBars.b_sec, enabled: true },
    });
    assert.deepEqual(eightBars, {
      a_sec: 12.5,
      b_sec: 28.5,
      enabled: true,
      truncated: false,
    });
  });

  it("visible bar grid always places Bar 1 exactly on top of Loop A", () => {
    const markers = computeVisibleBarGrid({
      durationSec: 30,
      baseBpm: 120, // 2s/bar
      viewStartSec: 0,
      viewEndSec: 30,
      plotWidthPx: 900, // 30px/sec => 60px/bar => barStep=1, beatPx=15 => beats shown too
      loopRegion: { a_sec: 5.3, b_sec: 13.3, enabled: true },
    });

    const bars = markers.filter((m) => m.kind === "bar");
    const bar1 = bars.find((m) => m.barNumber === 1);
    assert.ok(bar1, "expected Bar 1 marker");
    assert.ok(Math.abs(bar1.sec - 5.3) < 1e-6, `Bar 1 should fall on 5.3s, got ${bar1.sec}`);
    assert.equal(bar1.inLoop, true);

    // Bar 5 should fall exactly on Loop B (5.3 + 4 * 2.0 = 13.3s)
    const bar5 = bars.find((m) => m.barNumber === 5);
    assert.ok(bar5, "expected Bar 5 marker");
    assert.ok(Math.abs(bar5.sec - 13.3) < 1e-6, `Bar 5 should fall on 13.3s, got ${bar5.sec}`);
    assert.equal(bar5.inLoop, true);

    // Beats should subdivide between Bar 1 (5.3s) and Bar 2 (7.3s) at 5.8, 6.3, 6.8
    const beatsInBar1 = markers.filter((m) => m.kind === "beat" && m.barNumber === 1);
    assert.deepEqual(
      beatsInBar1.map((b) => Number(b.sec.toFixed(2))),
      [5.8, 6.3, 6.8],
    );
  });

  it("keeps Bar 1 on Loop A even when zoomed out on a long track", () => {
    // 10-minute medley (600s) at 120 BPM = 300 bars across 600px => barStep=16
    const markers = computeVisibleBarGrid({
      durationSec: 600,
      baseBpm: 120,
      viewStartSec: 0,
      viewEndSec: 600,
      plotWidthPx: 600,
      loopRegion: { a_sec: 47.2, b_sec: 63.2, enabled: true },
    });

    const bar1 = markers.find((m) => m.kind === "bar" && m.barNumber === 1);
    assert.ok(bar1, "Bar 1 must always be emitted even at coarse zoom levels");
    assert.ok(Math.abs(bar1.sec - 47.2) < 1e-6);
  });
});
