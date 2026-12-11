import { ArrowLeftRight, Loader2, Play, Plus, X } from "lucide-react";

import { type SlotSwitchMode } from "@/api/engine";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

const SWITCH_MODES: { id: SlotSwitchMode; label: string; hint: string }[] = [
  { id: "bar_sync", label: "Bar", hint: "Quantized — switches cleanly on the next downbeat" },
  { id: "instant", label: "Now", hint: "Instant — switches immediately (< 1 ms from RAM)" },
  { id: "crossfade", label: "Fade", hint: "Crossfade — smooth equal-power blend into next loop" },
];

const FADE_DURATIONS = [0.5, 1.5, 3.0];

/**
 * Dual-deck rapid loop switcher (Slot 1 <-> Slot 2) staged in RAM for zero-delay
 * live transitions using Bar-Sync, Instant, or Equal-Power Crossfade.
 */
export function SlotSwitcherBar() {
  const {
    grooveSlots,
    activeGrooveSlot,
    loadingSlot,
    slotSwitchMode,
    setSlotSwitchMode,
    slotCrossfadeSecs,
    setSlotCrossfadeSecs,
    slotBpmSync,
    tempoTargetBpm,
    handleToggleSlotBpmSync,
    handlePickSlot,
    handleSwitchSlot,
    handleToggleSlot,
    handleClearSlot,
    telemetry,
    draggedLoop,
    activeDropTarget,
  } = useConsole();

  const bothReady = grooveSlots[0] !== null && grooveSlots[1] !== null;
  const isDragging = draggedLoop !== null;
  const xfadeProgress = telemetry.slot_crossfade_progress;

  const cycleFadeDuration = () => {
    const idx = FADE_DURATIONS.findIndex((d) => Math.abs(d - slotCrossfadeSecs) < 0.05);
    const next = FADE_DURATIONS[(idx + 1) % FADE_DURATIONS.length];
    setSlotCrossfadeSecs(next);
  };

  return (
    <section className="bg-panel flex shrink-0 items-center gap-2 rounded-xl border border-border/60 px-2.5 py-1.5">
      <SlotCard
        slot={0}
        state={grooveSlots[0]}
        isActive={activeGrooveSlot === 0}
        isPlaying={telemetry.is_playing && activeGrooveSlot === 0}
        isPending={telemetry.pending_groove_slot === 0}
        isLoading={loadingSlot === 0}
        xfadeProgress={activeGrooveSlot === 0 ? xfadeProgress : 0}
        isDragging={isDragging}
        isDropOver={activeDropTarget === "slot-1"}
        onClick={() =>
          grooveSlots[0] ? void handleSwitchSlot(0) : void handlePickSlot(0)
        }
        onClear={() => void handleClearSlot(0)}
      />

      {/* Quick A <-> B flip trigger (Tab) */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={telemetry.pending_groove_slot !== null ? "default" : "secondary"}
            size="sm"
            disabled={!bothReady}
            onClick={() => void handleToggleSlot()}
            className={cn(
              "h-8 shrink-0 gap-1.5 px-2.5 font-mono text-[10px]",
              telemetry.pending_groove_slot !== null && "animate-pulse",
            )}
          >
            <ArrowLeftRight className="size-3.5" />
            <span>Switch</span>
            <kbd className="bg-void/60 text-muted-foreground rounded px-1 py-0.5 text-[8px]">
              Tab
            </kbd>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {bothReady
            ? `Switch to Slot ${activeGrooveSlot === 0 ? 2 : 1} (Tab)`
            : "Stage loops in both Slot 1 and Slot 2 to quick-switch"}
        </TooltipContent>
      </Tooltip>

      <SlotCard
        slot={1}
        state={grooveSlots[1]}
        isActive={activeGrooveSlot === 1}
        isPlaying={telemetry.is_playing && activeGrooveSlot === 1}
        isPending={telemetry.pending_groove_slot === 1}
        isLoading={loadingSlot === 1}
        xfadeProgress={activeGrooveSlot === 1 ? xfadeProgress : 0}
        isDragging={isDragging}
        isDropOver={activeDropTarget === "slot-2"}
        onClick={() =>
          grooveSlots[1] ? void handleSwitchSlot(1) : void handlePickSlot(1)
        }
        onClear={() => void handleClearSlot(1)}
      />

      <div className="bg-border mx-0.5 h-6 w-px shrink-0" />

      {/* Transition mode selector (Bar / Now / Fade + BPM Sync) */}
      <div className="flex shrink-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => void handleToggleSlotBpmSync()}
              className={cn(
                "rounded-md border px-2 py-1 font-mono text-[10px] font-medium transition-colors",
                slotBpmSync || tempoTargetBpm !== null
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-border/70 bg-well text-muted-foreground hover:text-foreground",
              )}
            >
              {tempoTargetBpm !== null ? "Tap sync" : "Sync"}
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {tempoTargetBpm !== null
              ? `Tap tempo syncs both slots. After reset, slot sync is ${slotBpmSync ? "on" : "off"}.`
              : slotBpmSync
              ? "BPM Sync ON — matches both slots to the same BPM & beat phase (click to turn off)"
              : "BPM Sync OFF — each slot plays at its own BPM (Fade uses clean dip-fade)"}
          </TooltipContent>
        </Tooltip>

        <div className="bg-well flex items-center rounded-lg p-0.5">
          {SWITCH_MODES.map(({ id, label, hint }) => {
            const selected = slotSwitchMode === id;
            return (
              <Tooltip key={id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setSlotSwitchMode(id)}
                    className={cn(
                      "rounded-md px-2 py-1 text-[10px] font-medium transition-colors",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{hint}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        {slotSwitchMode === "crossfade" && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={cycleFadeDuration}
                className="bg-well text-muted-foreground hover:text-foreground rounded-md px-1.5 py-1 font-mono tabular text-[10px] transition-colors"
              >
                {slotCrossfadeSecs.toFixed(1)}s
              </button>
            </TooltipTrigger>
            <TooltipContent>Click to cycle crossfade length (0.5s / 1.5s / 3.0s)</TooltipContent>
          </Tooltip>
        )}
      </div>
    </section>
  );
}

function SlotCard({
  slot,
  state,
  isActive,
  isPlaying,
  isPending,
  isLoading,
  xfadeProgress,
  isDragging,
  isDropOver,
  onClick,
  onClear,
}: {
  slot: 0 | 1;
  state: { meta: { title: string; key_name: string }; baseBpm: number } | null;
  isActive: boolean;
  isPlaying: boolean;
  isPending: boolean;
  isLoading: boolean;
  xfadeProgress: number;
  isDragging: boolean;
  isDropOver: boolean;
  onClick: () => void;
  onClear: () => void;
}) {
  const dropAttr = slot === 0 ? "slot-1" : "slot-2";

  return (
    <div
      data-drop-target={dropAttr}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        "group relative flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded-lg border px-2 transition-all select-none",
        isDropOver
          ? "border-primary bg-primary/15 ring-2 ring-primary/60"
          : isPending
            ? "border-primary bg-primary/15 animate-pulse"
            : isActive && state
              ? "border-primary/50 bg-primary/12"
              : isDragging
                ? "border-dashed border-primary/45 bg-well/60"
                : state
                  ? "border-border/70 bg-well/80 hover:border-border hover:bg-knob/60"
                  : "border-dashed border-border/60 bg-well/40 hover:border-border",
      )}
    >
      {/* Slot index pill */}
      <span
        className={cn(
          "grid size-5 shrink-0 place-items-center rounded font-mono text-[10px] font-semibold",
          isActive && state
            ? "bg-primary text-primary-foreground"
            : isPending
              ? "bg-primary/30 text-primary"
              : "bg-knob text-muted-foreground",
        )}
      >
        {isLoading ? (
          <Loader2 className="size-3 animate-spin" />
        ) : isPlaying ? (
          <Play className="size-2.5 fill-current" />
        ) : (
          slot + 1
        )}
      </span>

      {/* Title & metadata or empty prompt */}
      {isDropOver ? (
        <span className="truncate text-[10px] font-medium text-primary">
          Drop to stage in Slot {slot + 1}
        </span>
      ) : state ? (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[11px] font-medium leading-none">
              {state.meta.title}
            </span>
            <span className="shrink-0 font-mono tabular text-[9px] text-muted-foreground">
              {state.baseBpm} • {state.meta.key_name}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-muted-foreground">
          <Plus className="size-3 shrink-0 opacity-70" />
          <span className="truncate">Slot {slot + 1} — drop or click to stage</span>
        </div>
      )}

      {/* Status badge */}
      {state && !isDropOver && (
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-wide",
            isPending
              ? "bg-primary text-primary-foreground"
              : isActive
                ? "bg-primary/20 text-primary"
                : "bg-panel text-muted-foreground",
          )}
        >
          {isPending ? "Next bar" : isActive ? "Live" : "Ready"}
        </span>
      )}

      {/* Clear button on hover */}
      {state && !isDropOver && (
        <button
          type="button"
          aria-label={`Clear Slot ${slot + 1}`}
          title={`Clear Slot ${slot + 1}`}
          onClick={(e) => {
            e.stopPropagation();
            onClear();
          }}
          className="text-muted-foreground hover:text-destructive grid size-4 shrink-0 place-items-center rounded opacity-0 transition-opacity group-hover:opacity-100"
        >
          <X className="size-3" />
        </button>
      )}

      {/* Live equal-power crossfade progress indicator */}
      {xfadeProgress > 0 && xfadeProgress < 1 && (
        <div
          className="bg-primary pointer-events-none absolute bottom-0 left-0 h-[2px] transition-none"
          style={{ width: `${Math.round(xfadeProgress * 100)}%` }}
        />
      )}
    </div>
  );
}
