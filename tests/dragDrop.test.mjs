import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  dropTargetLabel,
  filterAudioPaths,
  isSupportedAudioPath,
  physicalToCssPoint,
  resolveDropTargetFromElement,
} from "../src/lib/dragDrop.ts";

describe("drag-to-play utilities", () => {
  it("filters supported audio file extensions case-insensitively", () => {
    assert.equal(isSupportedAudioPath("/music/Worship_Loop_120.WAV"), true);
    assert.equal(isSupportedAudioPath("/music/pad.mp3"), true);
    assert.equal(isSupportedAudioPath("/music/drums.flac"), true);
    assert.equal(isSupportedAudioPath("/music/notes.txt"), false);
    assert.equal(isSupportedAudioPath("/music/folder"), false);

    assert.deepEqual(
      filterAudioPaths([
        "/a/beat.wav",
        "/a/readme.md",
        "/a/chorus.M4A",
        "/a/cover.png",
        "/a/perc.aiff",
      ]),
      ["/a/beat.wav", "/a/chorus.M4A", "/a/perc.aiff"],
    );
  });

  it("converts Tauri physical coordinates to CSS pixels on Retina displays", () => {
    assert.deepEqual(physicalToCssPoint({ x: 800, y: 600 }, 2), { x: 400, y: 300 });
    assert.deepEqual(physicalToCssPoint({ x: 800, y: 600 }, 1), { x: 800, y: 600 });
    assert.deepEqual(physicalToCssPoint({ x: 800, y: 600 }, 0), { x: 800, y: 600 });
  });

  it("resolves drop target attributes from elements", () => {
    const fakeEl = {
      closest(selector) {
        if (selector !== "[data-drop-target]") return null;
        return { getAttribute: () => "transport-play" };
      },
    };
    assert.equal(resolveDropTargetFromElement(fakeEl), "transport-play");
    assert.equal(resolveDropTargetFromElement(null), null);
    assert.equal(dropTargetLabel("slot-1"), "Stage in Slot 1");
    assert.equal(dropTargetLabel("slot-2"), "Stage in Slot 2");
    assert.equal(dropTargetLabel("transport-play"), "Drop to Play & Loop");
    assert.equal(dropTargetLabel("layer-percussion"), "Drop into Layer 2 (Bar-Synced)");
  });
});
