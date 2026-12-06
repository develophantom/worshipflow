import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { formatTime, LoopRegion } from "@/api/engine";
import { computeVisibleBarGrid } from "@/lib/bars";
import { cn } from "@/lib/utils";

export type WaveTool = "select" | "hand";

interface WaveformViewProps {
  peaks: number[];
  durationSec: number;
  positionSec: number;
  baseBpm: number;
  loopRegion: LoopRegion;
  tool: WaveTool;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onSeek: (seconds: number) => void;
  onChangeLoop: (region: LoopRegion) => void;
  className?: string;
}

type DragMode = "none" | "scrub" | "pan" | "markerA" | "markerB" | "region";

const RULER_H = 26;
const GUTTER_W = 34;
const DB_TICKS = [40, 30, 20, 10, 0, -10, -20, -30, -40];
const MARKER_GRAB_PX = 7;

/** Nice tick spacing (seconds) for the visible span. */
function tickStep(visibleSecs: number): number {
  const candidates = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const c of candidates) {
    if (visibleSecs / c <= 14) return c;
  }
  return 900;
}

function cssVar(el: Element, name: string, fallback: string): string {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v || fallback;
}

/** Safari 15 / macOS 12 compatible rounded rectangle helper (avoids ctx.roundRect). */
function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}

export function WaveformView({
  peaks,
  durationSec,
  positionSec,
  baseBpm,
  loopRegion,
  tool,
  zoom,
  onZoomChange,
  onSeek,
  onChangeLoop,
  className,
}: WaveformViewProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [viewStart, setViewStart] = useState(0); // normalized 0..1
  const [size, setSize] = useState({ w: 800, h: 300 });
  const [drag, setDrag] = useState<DragMode>("none");
  const [hoverNorm, setHoverNorm] = useState<number | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);

  const panRef = useRef({ clientX: 0, viewStart: 0 });
  const regionRef = useRef(0);

  const span = 1 / zoom;
  const plotW = Math.max(1, size.w - GUTTER_W);
  const waveH = Math.max(1, size.h - RULER_H);

  const clampView = useCallback(
    (start: number, z = zoom) => {
      const s = 1 / z;
      return Math.min(Math.max(0, start), Math.max(0, 1 - s));
    },
    [zoom],
  );

  // Reset the viewport whenever a different clip is loaded.
  useEffect(() => {
    setViewStart(0);
    setAutoFollow(true);
  }, [peaks]);

  useEffect(() => {
    setViewStart((s) => clampView(s));
  }, [zoom, clampView]);

  // Keep the playhead on screen while zoomed in.
  useEffect(() => {
    if (!autoFollow || zoom <= 1 || durationSec <= 0 || drag !== "none") return;
    const p = positionSec / durationSec;
    if (p < viewStart || p > viewStart + span) {
      setViewStart(clampView(p - span * 0.25));
    }
  }, [autoFollow, zoom, durationSec, positionSec, viewStart, span, drag, clampView]);

  // Observe size
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        setSize({ w: Math.floor(width), h: Math.floor(height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const normToX = useCallback(
    (n: number) => GUTTER_W + ((n - viewStart) / span) * plotW,
    [viewStart, span, plotW],
  );
  const xToNorm = useCallback(
    (x: number) => viewStart + ((x - GUTTER_W) / plotW) * span,
    [viewStart, span, plotW],
  );
  const secToX = useCallback(
    (s: number) => (durationSec > 0 ? normToX(s / durationSec) : -1),
    [durationSec, normToX],
  );

  // ── Render ──────────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(size.w * dpr);
    canvas.height = Math.floor(size.h * dpr);
    canvas.style.width = `${size.w}px`;
    canvas.style.height = `${size.h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);

    // The --paint-* tokens are complete colour strings; the Tailwind tokens
    // next to them are bare HSL channel triples and cannot be used here.
    const colWave = cssVar(wrap, "--paint-wave", "#ddd8b4");
    const colWaveDim = cssVar(wrap, "--paint-wave-dim", "#8c8763");
    const colEtch = cssVar(wrap, "--paint-etch", "#33333a");
    const colMuted = cssVar(wrap, "--paint-muted", "#8a8a90");
    const colPlayhead = cssVar(wrap, "--paint-playhead", "#e5484d");
    const colPrimary = cssVar(wrap, "--paint-primary", "#5b6ff0");

    const mid = waveH / 2;

    // dB gridlines + gutter labels
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.textBaseline = "middle";
    for (const db of DB_TICKS) {
      const y = mid - (db / 40) * (mid - 6);
      ctx.strokeStyle = db === 0 ? colEtch : colEtch;
      ctx.globalAlpha = db === 0 ? 1 : 0.6;
      ctx.beginPath();
      ctx.moveTo(GUTTER_W, Math.round(y) + 0.5);
      ctx.lineTo(size.w, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.fillStyle = colMuted;
      ctx.textAlign = "right";
      ctx.fillText(String(db), GUTTER_W - 8, y);
    }

    // Compute loop-anchored bar & beat grid once per frame (Bar 1 = Loop A)
    const gridMarkers =
      durationSec > 0 && baseBpm > 0
        ? computeVisibleBarGrid({
            durationSec,
            baseBpm,
            viewStartSec: viewStart * durationSec,
            viewEndSec: (viewStart + span) * durationSec,
            plotWidthPx: plotW,
            loopRegion,
          })
        : [];

    // Vertical bar & beat gridlines behind the waveform
    if (gridMarkers.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER_W, 0, plotW, waveH);
      ctx.clip();

      for (const m of gridMarkers) {
        const x = Math.round(secToX(m.sec)) + 0.5;
        if (x < GUTTER_W || x > size.w) continue;

        const isBar = m.kind === "bar";
        ctx.strokeStyle = m.inLoop ? colPrimary : colEtch;
        ctx.lineWidth = 1;
        ctx.globalAlpha = isBar ? (m.inLoop ? 0.38 : 0.55) : m.inLoop ? 0.14 : 0.22;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, waveH);
        ctx.stroke();
      }

      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Loop region shading
    if (durationSec > 0 && loopRegion.b_sec > loopRegion.a_sec) {
      const xa = secToX(loopRegion.a_sec);
      const xb = secToX(loopRegion.b_sec);
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER_W, 0, plotW, waveH);
      ctx.clip();
      ctx.fillStyle = colPrimary;
      ctx.globalAlpha = loopRegion.enabled ? 0.14 : 0.06;
      ctx.fillRect(xa, 0, xb - xa, waveH);
      ctx.globalAlpha = loopRegion.enabled ? 0.9 : 0.45;
      ctx.strokeStyle = colPrimary;
      ctx.lineWidth = 1.5;
      for (const [x, label] of [
        [xa, "A"],
        [xb, "B"],
      ] as const) {
        const rx = Math.round(x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(rx, 0);
        ctx.lineTo(rx, waveH);
        ctx.stroke();

        // Draggable A / B flag handle
        const fw = 15;
        const fh = 14;
        const fx = label === "A" ? rx : rx - fw;
        ctx.fillStyle = colPrimary;
        fillRoundedRect(ctx, fx, 2, fw, fh, 3);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9px ui-monospace, SF Mono, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, fx + fw / 2, 9.5);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Waveform
    if (peaks.length > 0) {
      const playNorm = durationSec > 0 ? positionSec / durationSec : 0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER_W, 0, plotW, waveH);
      ctx.clip();

      const step = 2; // px per bar incl. gap
      const barW = 1;
      const amp = mid - 8;

      for (let px = 0; px < plotW; px += step) {
        const n0 = viewStart + (px / plotW) * span;
        const n1 = viewStart + ((px + step) / plotW) * span;
        const i0 = Math.max(0, Math.floor(n0 * peaks.length));
        const i1 = Math.min(peaks.length, Math.max(i0 + 1, Math.ceil(n1 * peaks.length)));

        let peak = 0;
        for (let i = i0; i < i1; i++) peak = Math.max(peak, peaks[i]);
        const h = Math.max(1, peak * amp);

        ctx.fillStyle = n0 <= playNorm ? colWave : colWaveDim;
        ctx.globalAlpha = n0 <= playNorm ? 1 : 0.55;
        ctx.fillRect(GUTTER_W + px, mid - h, barW, h * 2);
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // zero-crossing spine
      ctx.strokeStyle = colWave;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(GUTTER_W, Math.round(mid) + 0.5);
      ctx.lineTo(size.w, Math.round(mid) + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = colMuted;
      ctx.globalAlpha = 0.55;
      ctx.textAlign = "center";
      ctx.font = "11px Inter, -apple-system, sans-serif";
      ctx.fillText("No audio loaded — open a track to see its waveform", GUTTER_W + plotW / 2, mid);
      ctx.globalAlpha = 1;
    }

    // Bar numbers drawn above waveform peaks so Bar 1 stays legible right on top of Loop A
    if (gridMarkers.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER_W, 0, plotW, waveH);
      ctx.clip();
      ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";
      for (const m of gridMarkers) {
        if (m.kind !== "bar" || m.barNumber < 1) continue;
        const x = Math.round(secToX(m.sec)) + 0.5;
        if (x < GUTTER_W || x > size.w - 10) continue;
        ctx.fillStyle = m.inLoop ? colPrimary : colMuted;
        ctx.globalAlpha = m.inLoop ? 0.92 : 0.72;
        ctx.fillText(String(m.barNumber), x + 3, waveH - 3);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // ── Ruler ──
    const rulerTop = waveH;
    ctx.strokeStyle = colEtch;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(rulerTop) + 0.5);
    ctx.lineTo(size.w, Math.round(rulerTop) + 0.5);
    ctx.stroke();

    if (durationSec > 0) {
      const visible = durationSec * span;
      const major = tickStep(visible);
      const minor = major / 5;
      const startSec = Math.floor((viewStart * durationSec) / minor) * minor;
      const endSec = (viewStart + span) * durationSec;

      ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
      ctx.textBaseline = "top";
      ctx.textAlign = "center";

      for (let s = startSec; s <= endSec + minor; s += minor) {
        if (s < 0) continue;
        const x = Math.round(secToX(s)) + 0.5;
        if (x < GUTTER_W || x > size.w) continue;
        const isMajor = Math.abs(s / major - Math.round(s / major)) < 1e-6;

        ctx.strokeStyle = colEtch;
        ctx.globalAlpha = isMajor ? 1 : 0.7;
        ctx.beginPath();
        ctx.moveTo(x, rulerTop + 1);
        ctx.lineTo(x, rulerTop + (isMajor ? 8 : 4));
        ctx.stroke();
        ctx.globalAlpha = 1;

        if (isMajor) {
          ctx.fillStyle = colMuted;
          ctx.fillText(formatTime(s), x, rulerTop + 11);
        }
      }
    }

    // ── Playhead ──
    if (durationSec > 0) {
      const x = Math.round(secToX(positionSec)) + 0.5;
      if (x >= GUTTER_W - 1 && x <= size.w + 1) {
        ctx.strokeStyle = colPlayhead;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, waveH + 9);
        ctx.stroke();

        ctx.fillStyle = colPlayhead;
        ctx.beginPath();
        ctx.arc(x, 4, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ── Hover guide ──
    if (hoverNorm !== null && drag === "none" && durationSec > 0) {
      const x = Math.round(normToX(hoverNorm)) + 0.5;
      if (x >= GUTTER_W && x <= size.w) {
        ctx.strokeStyle = colMuted;
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, waveH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
    }
  }, [
    peaks,
    durationSec,
    positionSec,
    baseBpm,
    loopRegion,
    viewStart,
    span,
    size,
    plotW,
    waveH,
    hoverNorm,
    drag,
    normToX,
    secToX,
  ]);

  // ── Pointer interaction ─────────────────────────────────────────────────
  const hitMarker = useCallback(
    (x: number): DragMode => {
      if (durationSec <= 0 || loopRegion.b_sec <= loopRegion.a_sec) return "none";
      if (Math.abs(x - secToX(loopRegion.a_sec)) <= MARKER_GRAB_PX) return "markerA";
      if (Math.abs(x - secToX(loopRegion.b_sec)) <= MARKER_GRAB_PX) return "markerB";
      return "none";
    },
    [durationSec, loopRegion, secToX],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < GUTTER_W) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    const marker = hitMarker(x);
    if (marker !== "none") {
      setDrag(marker);
      return;
    }

    if (tool === "hand" || e.button === 1 || e.altKey) {
      panRef.current = { clientX: e.clientX, viewStart };
      setDrag("pan");
      return;
    }

    if (e.shiftKey && durationSec > 0) {
      regionRef.current = Math.min(1, Math.max(0, xToNorm(x))) * durationSec;
      setDrag("region");
      return;
    }

    setAutoFollow(true);
    setDrag("scrub");
    if (durationSec > 0) onSeek(Math.min(1, Math.max(0, xToNorm(x))) * durationSec);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const n = Math.min(1, Math.max(0, xToNorm(x)));
    setHoverNorm(x >= GUTTER_W ? n : null);

    if (drag === "none") return;

    if (drag === "pan") {
      const dx = e.clientX - panRef.current.clientX;
      setViewStart(clampView(panRef.current.viewStart - (dx / plotW) * span));
      setAutoFollow(false);
      return;
    }

    if (durationSec <= 0) return;
    const sec = n * durationSec;

    if (drag === "scrub") {
      onSeek(sec);
    } else if (drag === "markerA") {
      onChangeLoop({ ...loopRegion, a_sec: Math.min(sec, loopRegion.b_sec - 0.25) });
    } else if (drag === "markerB") {
      onChangeLoop({ ...loopRegion, b_sec: Math.max(sec, loopRegion.a_sec + 0.25) });
    } else if (drag === "region") {
      const a = Math.min(regionRef.current, sec);
      const b = Math.max(regionRef.current, sec);
      if (b - a > 0.25) onChangeLoop({ a_sec: a, b_sec: b, enabled: true });
    }
  };

  const endDrag = () => setDrag("none");

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;

    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      const anchor = xToNorm(x);
      const next = Math.min(64, Math.max(1, zoom * (e.deltaY > 0 ? 0.88 : 1.14)));
      const nextSpan = 1 / next;
      setViewStart(clampView(anchor - ((x - GUTTER_W) / plotW) * nextSpan, next));
      onZoomChange(next);
      setAutoFollow(false);
    } else if (zoom > 1) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setViewStart(clampView(viewStart + (delta / plotW) * span * 1.2));
      setAutoFollow(false);
    }
  };

  const cursor = useMemo(() => {
    if (drag === "pan") return "grabbing";
    if (tool === "hand") return "grab";
    if (drag === "markerA" || drag === "markerB") return "ew-resize";
    return "text";
  }, [drag, tool]);

  const hoverLabel =
    hoverNorm !== null && durationSec > 0 ? formatTime(hoverNorm * durationSec) : null;

  return (
    <div ref={wrapRef} className={cn("relative h-full w-full", className)}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 touch-none"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => {
          setHoverNorm(null);
          endDrag();
        }}
        onWheel={handleWheel}
        onDoubleClick={() => {
          onZoomChange(1);
          setViewStart(0);
          setAutoFollow(true);
        }}
      />

      {hoverLabel && drag === "none" && (
        <div
          className="pointer-events-none absolute top-1 -translate-x-1/2 rounded bg-popover/90 px-1.5 py-0.5 font-mono tabular text-[9px] text-muted-foreground"
          style={{ left: normToX(hoverNorm!) }}
        >
          {hoverLabel}
        </div>
      )}

      {!autoFollow && zoom > 1 && (
        <button
          className="bg-popover/90 text-muted-foreground hover:text-foreground absolute bottom-8 right-2 rounded border border-border px-1.5 py-0.5 text-[9px]"
          onClick={() => setAutoFollow(true)}
        >
          Follow playhead
        </button>
      )}
    </div>
  );
}
