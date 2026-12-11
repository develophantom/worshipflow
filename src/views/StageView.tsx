import { Loader2, Play } from "lucide-react";

import { engineApi } from "@/api/engine";
import { WaveformView } from "@/components/console/WaveformView";
import { FloatingReadout } from "@/components/console/FloatingReadout";
import { ShapePanel } from "@/components/console/ShapePanel";
import { EnginePanel } from "@/components/console/EnginePanel";
import { TransportWheel } from "@/components/console/TransportWheel";
import { SlotSwitcherBar } from "@/components/console/SlotSwitcherBar";
import { SectionBar } from "@/components/console/SectionBar";
import { BottomBar } from "@/components/console/BottomBar";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

export function StageView() {
  const {
    peaks,
    grooveMeta,
    telemetry,
    baseBpm,
    loopRegion,
    updateLoop,
    tool,
    zoom,
    setZoom,
    loadingLayer,
    loadingTitle,
    draggedLoop,
    activeDropTarget,
  } = useConsole();

  const isDragging = draggedLoop !== null;
  const isWaveformDrop = activeDropTarget === "waveform";
  const isTransportDrop = activeDropTarget === "transport-play";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      {/* Waveform editor */}
      <section
        data-drop-target="waveform"
        className={cn(
          "bg-void relative min-h-[180px] flex-1 overflow-hidden rounded-xl border transition-all",
          isWaveformDrop
            ? "border-primary ring-2 ring-primary/60"
            : isDragging
              ? "border-primary/40 border-dashed"
              : "border-border/60",
        )}
      >
        <WaveformView
          peaks={peaks}
          durationSec={telemetry.duration_sec}
          positionSec={telemetry.position_sec}
          baseBpm={baseBpm}
          loopRegion={loopRegion}
          tool={tool}
          zoom={zoom}
          onZoomChange={setZoom}
          onSeek={(s) => engineApi.seek(s)}
          onChangeLoop={updateLoop}
        />
        <FloatingReadout />

        {isWaveformDrop && draggedLoop && (
          <div className="bg-primary/10 pointer-events-none absolute inset-0 z-20 flex items-center justify-center backdrop-blur-[1px]">
            <div className="bg-popover/95 border-primary/60 flex items-center gap-2 rounded-full border px-4 py-2 shadow-2xl">
              <Play className="text-primary size-3.5 fill-current" />
              <span className="text-xs font-medium text-foreground">
                Drop to Play &amp; Loop “{draggedLoop.title}”
              </span>
            </div>
          </div>
        )}

        {loadingLayer !== null && (
          <div
            role="status"
            aria-live="polite"
            className="bg-void/80 absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 backdrop-blur-xs"
          >
            <div className="bg-panel flex items-center gap-3 rounded-xl border border-primary/40 px-4 py-3 shadow-2xl">
              <Loader2 className="text-primary size-5 animate-spin" />
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  {loadingLayer === "percussion" ? "Loading Loop (Layer 2)…" : "Loading Track…"}
                </div>
                <div className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground">
                  {loadingTitle ?? "Decoding, resampling & analyzing BPM/key"}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {grooveMeta && <SectionBar key={grooveMeta.path} track={grooveMeta} />}

      {/* Dual-deck quick-switch loop queue (Slot 1 <-> Slot 2) */}
      <SlotSwitcherBar />

      {/* Control deck */}
      <section className="flex shrink-0 gap-2">
        <div className="flex min-w-[260px] flex-1">
          <ShapePanel />
        </div>
        <EnginePanel />
        <div
          data-drop-target="transport-play"
          className={cn(
            "bg-panel relative flex shrink-0 items-center justify-center rounded-xl border px-5 transition-all",
            isTransportDrop
              ? "border-primary bg-primary/10 ring-2 ring-primary/70 shadow-lg shadow-primary/20"
              : isDragging
                ? "border-primary/45 border-dashed"
                : "border-border/60",
          )}
        >
          <TransportWheel />
        </div>
      </section>

      <BottomBar />
    </div>
  );
}
