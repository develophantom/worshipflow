import {
  ChevronFirst,
  ChevronLast,
  Pause,
  Play,
  Rewind,
  FastForward,
  Square,
  Circle,
  VolumeX,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

/** Hardware-style transport cluster: stop / count-in column + jog wheel. */
export function TransportWheel() {
  const {
    telemetry,
    togglePlay,
    handleStop,
    handleFadeOut,
    isFadingOut,
    handleSkipSeconds,
    handleNextTrack,
    handlePrevTrack,
    handleCountIn,
    loopRegion,
    handleSetLoopA,
    handleSetLoopB,
    toggleLoop,
    handleLoopBars,
    handleLoopFullTrack,
    draggedLoop,
    activeDropTarget,
  } = useConsole();

  const counting = telemetry.count_in_remaining_beats > 0;
  const isDragOver = activeDropTarget === "transport-play";
  const isDragging = draggedLoop !== null;

  return (
    <div className="flex items-center gap-5">
      {/* Stop / Fade Out / Count-in column */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-col items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Stop and return to zero"
                onClick={handleStop}
                className="bg-knob knob-shadow grid size-9 place-items-center rounded-lg transition-colors hover:bg-accent"
              >
                <Square className="size-3 fill-foreground text-foreground" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Stop — return to 0:00</TooltipContent>
          </Tooltip>
          <span className="etch-label">Stop</span>
        </div>

        <div className="flex flex-col items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Smooth 2.5s fade out"
                disabled={!telemetry.is_playing || isFadingOut}
                onClick={handleFadeOut}
                className={cn(
                  "bg-knob knob-shadow grid size-9 place-items-center rounded-lg transition-colors hover:bg-accent disabled:opacity-40",
                  isFadingOut && "ring-2 ring-primary animate-pulse",
                )}
              >
                <VolumeX className="size-3.5 text-primary" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Smooth 2.5s fade out (keeps Ambient Pad live)</TooltipContent>
          </Tooltip>
          <span className="etch-label">{isFadingOut ? "Fading" : "Fade"}</span>
        </div>

        <div className="flex flex-col items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Trigger count-in"
                onClick={handleCountIn}
                className={cn(
                  "bg-knob knob-shadow grid size-9 place-items-center rounded-lg transition-colors hover:bg-accent",
                  counting && "ring-2 ring-destructive",
                )}
              >
                <Circle
                  className={cn(
                    "size-3",
                    counting
                      ? "fill-destructive text-destructive animate-pulse"
                      : "fill-destructive/80 text-destructive/80",
                  )}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>Count-in click before the downbeat</TooltipContent>
          </Tooltip>
          <span className="etch-label text-center leading-tight">
            {counting ? `In ${telemetry.count_in_remaining_beats}` : "Count"}
          </span>
        </div>
      </div>

      {/* Jog wheel */}
      <div
        className={cn(
          "bg-well relative grid size-[138px] place-items-center rounded-full panel-inset transition-all",
          isDragOver && "ring-2 ring-primary shadow-lg shadow-primary/30 scale-[1.03]",
          !isDragOver && isDragging && "ring-1 ring-primary/50",
        )}
      >
        <div className="bg-void absolute inset-[9px] rounded-full" />

        {/* Top — next track */}
        <WheelKey
          className="absolute left-1/2 top-[7px] -translate-x-1/2"
          label="Next track"
          onClick={handleNextTrack}
        >
          <ChevronLast className="size-4" />
        </WheelKey>

        {/* Bottom — previous track */}
        <WheelKey
          className="absolute bottom-[7px] left-1/2 -translate-x-1/2"
          label="Previous track"
          onClick={handlePrevTrack}
        >
          <ChevronFirst className="size-4" />
        </WheelKey>

        {/* Left — rewind */}
        <WheelKey
          className="absolute left-[7px] top-1/2 -translate-y-1/2"
          label="Back 10 seconds"
          onClick={() => handleSkipSeconds(-10)}
        >
          <Rewind className="size-4" />
        </WheelKey>

        {/* Right — forward */}
        <WheelKey
          className="absolute right-[7px] top-1/2 -translate-y-1/2"
          label="Forward 10 seconds"
          onClick={() => handleSkipSeconds(10)}
        >
          <FastForward className="size-4" />
        </WheelKey>

        {/* Centre — play / pause */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label={telemetry.is_playing ? "Pause" : "Play"}
              onClick={togglePlay}
              className={cn(
                "relative grid size-[58px] place-items-center rounded-full transition-all active:scale-95",
                isDragOver
                  ? "bg-primary text-primary-foreground ring-4 ring-primary/40 shadow-xl scale-105"
                  : "bg-transport-face text-transport-ink shadow-lg",
                !isDragOver &&
                  telemetry.is_playing &&
                  "ring-2 ring-primary/70 ring-offset-2 ring-offset-void",
              )}
            >
              {isDragOver ? (
                <Play className="ml-0.5 size-6 fill-current" />
              ) : telemetry.is_playing ? (
                <Pause className="size-5 fill-current" />
              ) : (
                <Play className="ml-0.5 size-5 fill-current" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent>{telemetry.is_playing ? "Pause (Space)" : "Play (Space)"}</TooltipContent>
        </Tooltip>

        {isDragOver && (
          <div className="bg-primary text-primary-foreground pointer-events-none absolute -bottom-2.5 z-20 whitespace-nowrap rounded-full px-2 py-0.5 text-[9px] font-semibold shadow-md">
            Drop to Play
          </div>
        )}
      </div>

      {/* Loop column (A-B toggle + Set A/B + 4B/8B/Full quick loops) */}
      <div className="flex flex-col items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={loopRegion.enabled ? "default" : "secondary"}
              size="sm"
              className="h-9 w-12 flex-col gap-0 rounded-lg text-[10px] font-semibold"
              onClick={toggleLoop}
            >
              A–B
            </Button>
          </TooltipTrigger>
          <TooltipContent>Toggle the A–B loop (L)</TooltipContent>
        </Tooltip>
        <div className="flex gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="xs"
                className="h-5 w-[22px] px-0 font-mono text-[9px]"
                disabled={telemetry.duration_sec <= 0}
                onClick={handleSetLoopA}
              >
                A
              </Button>
            </TooltipTrigger>
            <TooltipContent>Drop Loop A at playhead ([)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="xs"
                className="h-5 w-[22px] px-0 font-mono text-[9px]"
                disabled={telemetry.duration_sec <= 0}
                onClick={handleSetLoopB}
              >
                B
              </Button>
            </TooltipTrigger>
            <TooltipContent>Drop Loop B at playhead (])</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="xs"
                className="h-5 w-[22px] px-0 font-mono text-[9px]"
                disabled={telemetry.duration_sec <= 0}
                onClick={() => handleLoopBars(4)}
              >
                4B
              </Button>
            </TooltipTrigger>
            <TooltipContent>4-bar loop starting at Loop A</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="xs"
                className="h-5 w-[22px] px-0 font-mono text-[9px]"
                disabled={telemetry.duration_sec <= 0}
                onClick={() => handleLoopBars(8)}
              >
                8B
              </Button>
            </TooltipTrigger>
            <TooltipContent>8-bar loop starting at Loop A</TooltipContent>
          </Tooltip>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="secondary"
              size="xs"
              className="h-5 w-12 px-0 font-mono text-[9px]"
              disabled={telemetry.duration_sec <= 0}
              onClick={handleLoopFullTrack}
            >
              Full
            </Button>
          </TooltipTrigger>
          <TooltipContent>Loop entire track seamlessly (0:00 → end)</TooltipContent>
        </Tooltip>
        <span className="etch-label">Loop</span>
      </div>
    </div>
  );
}

function WheelKey({
  children,
  label,
  onClick,
  className,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          onClick={onClick}
          className={cn(
            "text-muted-foreground z-10 grid size-7 place-items-center rounded-full transition-colors hover:text-foreground",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
