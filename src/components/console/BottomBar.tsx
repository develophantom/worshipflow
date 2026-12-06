import { FolderOpen } from "lucide-react";

import { Slider } from "@/components/ui/slider";
import { LevelMeter } from "@/components/console/LevelMeter";
import { cn } from "@/lib/utils";
import { gainToDb, LAYERS, ONE_SHOTS, useConsole } from "@/state/console";

/** Master volume, per-layer trims and the one-shot pads along the bottom edge. */
export function BottomBar() {
  const {
    masterVol,
    handleSetMasterVol,
    powerOn,
    volumes,
    handleVolume,
    mutes,
    handleMute,
    padEnabled,
    handleTogglePad,
    handlePickTrack,
    loadingLayer,
    percMeta,
    telemetry,
    firingPad,
    handleOneShot,
    draggedLoop,
    activeDropTarget,
  } = useConsole();

  const isDragging = draggedLoop !== null;
  const isPercDrop = activeDropTarget === "layer-percussion";

  return (
    <div className="bg-panel flex shrink-0 items-center gap-4 rounded-xl border border-border/60 px-3 py-2.5">
      {/* Master volume */}
      <div className="flex min-w-[196px] items-center gap-2.5">
        <span className="etch-label shrink-0">Volume</span>
        <div className="flex-1">
          <Slider
            min={0}
            max={1.25}
            step={0.01}
            value={[masterVol]}
            disabled={!powerOn}
            onValueChange={([v]) => handleSetMasterVol(v)}
            aria-label="Master output volume"
          />
          <LevelMeter level={telemetry.master_peak} className="mt-1.5" segments={20} />
        </div>
        <span className="font-mono tabular w-11 shrink-0 text-right text-[10px] text-muted-foreground">
          {gainToDb(masterVol)}
        </span>
      </div>

      <div className="bg-border h-10 w-px" />

      {/* Layer trims (GRV, PRC, PAD) */}
      <div className="flex flex-1 flex-col gap-1">
        {LAYERS.map((layer) => {
          const isPad = layer.id === "pad";
          const isPerc = layer.id === "percussion";
          const code = layer.id === "groove" ? "GRV" : isPerc ? "PRC" : "PAD";
          return (
            <div
              key={layer.id}
              data-drop-target={isPerc ? "layer-percussion" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md border border-transparent transition-all",
                isPerc && isPercDrop && "border-primary bg-primary/15 px-1 ring-1 ring-primary/50",
                isPerc && !isPercDrop && isDragging && "border-dashed border-primary/45 bg-primary/5 px-1",
              )}
            >
              <button
                onClick={() =>
                  isPad ? handleTogglePad() : handleMute(layer.index, layer.id)
                }
                className={cn(
                  "w-8 shrink-0 rounded py-0.5 text-[10px] font-semibold uppercase transition-colors",
                  isPad
                    ? padEnabled
                      ? "bg-primary/20 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                    : mutes[layer.index]
                      ? "text-destructive"
                      : "text-muted-foreground hover:text-foreground",
                )}
                title={
                  isPad
                    ? `${padEnabled ? "Turn off" : "Turn on"} Ambient Pad (P)`
                    : `${mutes[layer.index] ? "Unmute" : "Mute"} ${layer.name}`
                }
              >
                {code}
              </button>
              {layer.id === "percussion" && (
                <button
                  onClick={() => handlePickTrack("percussion")}
                  disabled={loadingLayer !== null}
                  className={cn(
                    "grid size-5 shrink-0 place-items-center rounded transition-colors",
                    percMeta
                      ? "bg-primary/20 text-primary"
                      : "bg-well text-muted-foreground hover:text-foreground",
                  )}
                  title={
                    percMeta
                      ? `Loop loaded: ${percMeta.title} (click to change)`
                      : "Load a loop into Layer 2 (auto-loops & syncs BPM)"
                  }
                  aria-label="Load Layer 2 percussion loop"
                >
                  <FolderOpen className="size-3" />
                </button>
              )}
              <Slider
                className="flex-1"
                min={0}
                max={1.3}
                step={0.01}
                value={[volumes[layer.index]]}
                onValueChange={([v]) => handleVolume(layer.index, layer.id, v)}
                aria-label={`${layer.name} level`}
              />
              <LevelMeter
                level={telemetry.layer_peaks[layer.index]}
                segments={10}
                className="w-14 shrink-0"
              />
              <span className="font-mono tabular w-11 shrink-0 text-right text-[10px] text-muted-foreground">
                {gainToDb(volumes[layer.index])}
              </span>
            </div>
          );
        })}
      </div>

      <div className="bg-border h-10 w-px" />

      {/* One-shot pads */}
      <div className="flex items-center gap-2.5">
        <span className="etch-label max-w-[72px] leading-tight">Additional functions</span>
        <div className="flex gap-1.5">
          {ONE_SHOTS.map((pad) => (
            <button
              key={pad.id}
              onClick={() => handleOneShot(pad.id)}
              title={`${pad.label} (key ${pad.key})`}
              className={cn(
                "bg-well grid size-9 place-items-center rounded-lg text-[11px] font-semibold transition-all active:scale-95",
                firingPad === pad.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-knob hover:text-foreground",
              )}
            >
              {pad.short}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
