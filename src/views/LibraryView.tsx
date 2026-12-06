import {
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  SkipBack,
  SkipForward,
  Trash2,
  X,
  Zap,
} from "lucide-react";

import { formatTime } from "@/api/engine";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

export function LibraryView() {
  const {
    queue,
    currentQueueIdx,
    loadingLayer,
    loadingQueueIdx,
    prewarmProgress,
    playQueueIndex,
    loadPercussionFromPath,
    handleAddQueueTracks,
    handlePrewarmQueue,
    handleMoveQueue,
    handleRemoveQueue,
    handleClearQueue,
    telemetry,
    grooveMeta,
    percMeta,
    togglePlay,
    handlePrevTrack,
    handleNextTrack,
    repeatMode,
    cycleRepeatMode,
    loopRegion,
    toggleLoop,
    setView,
    beginLoopDrag,
    consumeSuppressedClick,
    draggedLoop,
    activeDropTarget,
  } = useConsole();

  const isLoopsDropActive =
    activeDropTarget === "loops-list" && Boolean(draggedLoop?.externalPaths?.length);

  return (
    <ViewShell
      title="Up Next & Loops"
      subtitle={`${queue.length} track${queue.length === 1 ? "" : "s"} queued — play straight through, loop a full track, or send any loop to Layer 2`}
      actions={
        <>
          {queue.length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              disabled={loadingLayer !== null}
              onClick={() =>
                playQueueIndex(currentQueueIdx >= 0 ? currentQueueIdx : 0, true)
              }
            >
              <Play className="size-3.5 fill-current" /> Play queue
            </Button>
          )}
          <Button
            variant={repeatMode !== "off" ? "default" : "secondary"}
            size="sm"
            onClick={cycleRepeatMode}
            title="Cycle repeat mode: Off -> Repeat Queue -> Loop Current Track"
          >
            {repeatMode === "one" ? (
              <Repeat1 className="size-3.5" />
            ) : (
              <Repeat className="size-3.5" />
            )}
            {repeatMode === "off"
              ? "Repeat: Off"
              : repeatMode === "all"
                ? "Loop Queue"
                : "Loop 1"}
          </Button>
          {queue.length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              disabled={loadingLayer !== null || prewarmProgress !== null}
              onClick={handlePrewarmQueue}
              title="Pre-decode up to 8 queued tracks into RAM for instant <1ms switching on stage"
            >
              {prewarmProgress ? (
                <>
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                  Pre-loading {prewarmProgress.done}/{prewarmProgress.total}…
                </>
              ) : (
                <>
                  <Zap className="size-3.5 text-primary" /> Pre-load queue
                </>
              )}
            </Button>
          )}
          <Button size="sm" disabled={loadingLayer !== null} onClick={handleAddQueueTracks}>
            <Plus className="size-3.5" /> Add tracks
          </Button>
          {queue.length > 0 && (
            <Button variant="secondary" size="sm" onClick={handleClearQueue}>
              <Trash2 className="size-3.5" /> Clear
            </Button>
          )}
        </>
      }
    >
      <div
        data-drop-target="loops-list"
        className={cn(
          "flex min-h-0 flex-1 flex-col rounded-xl transition-all",
          isLoopsDropActive && "ring-2 ring-primary/60 bg-primary/5 p-1",
        )}
      >
      {queue.length === 0 ? (
        <EmptyState
          title="Nothing queued yet"
          body="Add or drop audio loops, medleys or backing tracks and GrooveShift will roll straight from one into the next — or drag any loop onto Play."
        />
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-1 pr-2">
            {queue.map((track, idx) => {
              const current = idx === currentQueueIdx;
              const isLoadingThis = loadingQueueIdx === idx;
              const isLoopLayer = percMeta?.path === track.path;
              const metaParts = [
                track.detectedBpm ? `${track.detectedBpm} BPM` : null,
                track.keyName ?? null,
              ].filter(Boolean);
              return (
                <div
                  key={track.id}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    if ((e.target as HTMLElement).closest("button")) return;
                    beginLoopDrag(
                      {
                        queueIndex: idx,
                        path: track.path,
                        title: track.title,
                        meta: metaParts.join(" • ") || undefined,
                      },
                      e.clientX,
                      e.clientY,
                    );
                  }}
                  onClick={() => {
                    if (consumeSuppressedClick()) return;
                    void playQueueIndex(idx, true);
                  }}
                  className={cn(
                    "group flex cursor-grab items-center gap-3 rounded-lg border px-3 py-2 transition-colors select-none active:cursor-grabbing",
                    current
                      ? "border-primary/40 bg-primary/15"
                      : "border-transparent bg-panel hover:bg-knob/60",
                  )}
                >
                  <span
                    className={cn(
                      "font-mono tabular grid w-6 shrink-0 place-items-center text-[11px]",
                      current ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {isLoadingThis ? (
                      <Loader2 className="size-3.5 animate-spin text-primary" />
                    ) : current && telemetry.is_playing ? (
                      <Play className="size-3 fill-current" />
                    ) : (
                      idx + 1
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-medium">{track.title}</span>
                      {isLoopLayer && (
                        <span className="bg-primary/20 text-primary shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px]">
                          Layer 2 Loop
                        </span>
                      )}
                    </div>
                    <div className="font-mono tabular truncate text-[10px] text-muted-foreground">
                      {isLoadingThis
                        ? "Decoding & analyzing…"
                        : track.durationSec
                          ? formatTime(track.durationSec)
                          : "Ready to load"}
                      {!isLoadingThis && track.detectedBpm ? ` • ${track.detectedBpm} BPM` : ""}
                      {!isLoadingThis && track.keyName ? ` • ${track.keyName}` : ""}
                    </div>
                  </div>

                  {/* Always-visible Play / Loop Track / Send to Layer 2 Loop actions */}
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant={current && telemetry.is_playing ? "default" : "secondary"}
                      size="xs"
                      disabled={loadingLayer !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (current) {
                          togglePlay();
                        } else {
                          playQueueIndex(idx, true);
                        }
                      }}
                      title="Play this track"
                    >
                      {current && telemetry.is_playing ? (
                        <Pause className="size-3 fill-current" />
                      ) : (
                        <Play className="size-3 fill-current" />
                      )}
                      {current && telemetry.is_playing ? "Pause" : "Play"}
                    </Button>

                    <Button
                      variant={current && loopRegion.enabled ? "default" : "secondary"}
                      size="xs"
                      disabled={loadingLayer !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        playQueueIndex(idx, true, { loopFull: true });
                      }}
                      title="Play & seamlessly loop this entire track (20 ms equal-power crossfade)"
                    >
                      <Repeat1 className="size-3" /> Loop
                    </Button>

                    <Button
                      variant={isLoopLayer ? "default" : "secondary"}
                      size="xs"
                      disabled={loadingLayer !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        loadPercussionFromPath(track.path, true);
                      }}
                      title="Load into Layer 2 Percussion Lift (auto-loops & syncs BPM)"
                    >
                      <Layers className="size-3" /> Layer 2
                    </Button>

                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={idx === 0}
                      aria-label="Move up"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleMoveQueue(idx, -1);
                      }}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={idx === queue.length - 1}
                      aria-label="Move down"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleMoveQueue(idx, 1);
                      }}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Remove from queue"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveQueue(idx);
                      }}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      )}
      </div>

      {/* Compact Now Playing & Loop Control Strip */}
      <div className="bg-panel flex shrink-0 items-center justify-between gap-3 rounded-xl border border-border/60 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium">
            {loadingLayer !== null
              ? "Loading track…"
              : grooveMeta
                ? grooveMeta.title
                : "No track loaded"}
          </div>
          <div className="font-mono tabular text-[10px] text-muted-foreground">
            {formatTime(telemetry.position_sec)} / {formatTime(telemetry.duration_sec)}
            {percMeta ? ` • Layer 2: ${percMeta.title}` : ""}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" size="icon-sm" onClick={handlePrevTrack} aria-label="Previous">
            <SkipBack className="size-3.5" />
          </Button>
          <Button size="sm" onClick={togglePlay} disabled={loadingLayer !== null}>
            {telemetry.is_playing ? (
              <Pause className="size-3.5 fill-current" />
            ) : (
              <Play className="size-3.5 fill-current" />
            )}
            {telemetry.is_playing ? "Pause" : "Play"}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleNextTrack}
            disabled={queue.length === 0}
            aria-label="Next"
          >
            <SkipForward className="size-3.5" />
          </Button>
          <Button
            variant={loopRegion.enabled ? "default" : "secondary"}
            size="sm"
            onClick={toggleLoop}
            disabled={telemetry.duration_sec <= 0}
          >
            A–B {loopRegion.enabled ? "ON" : "OFF"}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setView("stage")}>
            <AudioWaveform className="size-3.5" /> Stage
          </Button>
        </div>
      </div>
    </ViewShell>
  );
}

export function ViewShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-sm font-semibold">{title}</h1>
          {subtitle && (
            <p className="text-[11px] text-muted-foreground">{subtitle}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">{actions}</div>
      </header>
      {children}
    </div>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="bg-panel/60 grid flex-1 place-items-center rounded-xl border border-dashed border-border">
      <div className="max-w-xs text-center">
        <div className="text-xs font-medium">{title}</div>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}
