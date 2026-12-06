import { Circle, Repeat } from "lucide-react";

import { formatTime } from "@/api/engine";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

/** The glass readout that floats over the top-right of the waveform. */
export function FloatingReadout() {
  const {
    telemetry,
    grooveMeta,
    originalKeyLabel,
    transposedKeyLabel,
    loopRegion,
    repeatMode,
    cycleRepeatMode,
    queue,
  } = useConsole();

  const remaining = Math.max(0, telemetry.duration_sec - telemetry.position_sec);
  const loopLen = Math.max(0, loopRegion.b_sec - loopRegion.a_sec);

  return (
    <div className="bg-popover/92 absolute right-3 top-3 w-[168px] rounded-xl border border-border p-2.5 shadow-xl backdrop-blur">
      <div className="bg-well mb-2 flex items-center rounded-md p-0.5">
        <span
          className={cn(
            "flex flex-1 items-center justify-center gap-1 rounded-[5px] py-1 text-[10px]",
            telemetry.is_playing
              ? "bg-knob text-foreground"
              : "text-muted-foreground",
          )}
        >
          <Circle
            className={cn(
              "size-2",
              telemetry.is_playing
                ? "fill-destructive text-destructive"
                : "fill-muted-foreground text-muted-foreground",
            )}
          />
          Live
        </span>
        <button
          onClick={cycleRepeatMode}
          className={cn(
            "flex flex-1 items-center justify-center gap-1 rounded-[5px] py-1 text-[10px] transition-colors",
            repeatMode !== "off"
              ? "bg-knob text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Repeat className="size-2.5" />
          {repeatMode === "off" ? "Once" : repeatMode === "all" ? "All" : "One"}
        </button>
      </div>

      <div className="font-mono tabular text-[22px] leading-none text-primary">
        {formatTime(telemetry.position_sec)}
      </div>
      <div className="font-mono tabular mt-1 text-[10px] text-muted-foreground">
        −{formatTime(remaining)} of {formatTime(telemetry.duration_sec)}
      </div>

      <div className="bg-well mt-2 flex items-center justify-between rounded-md px-2 py-1 font-mono tabular text-[9px] text-muted-foreground">
        <span>
          {!grooveMeta
            ? "—"
            : originalKeyLabel === transposedKeyLabel
              ? originalKeyLabel
              : `${originalKeyLabel}→${transposedKeyLabel}`}
        </span>
        <span>
          {loopRegion.enabled && loopLen > 0 ? `A–B ${loopLen.toFixed(1)}s` : `${queue.length} queued`}
        </span>
      </div>
    </div>
  );
}
