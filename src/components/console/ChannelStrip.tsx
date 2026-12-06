import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import {
  FADER_TICKS,
  dbToPosition,
  formatDb,
  gainToPosition,
  positionToGain,
} from "@/lib/fader";
import { LevelMeter } from "@/components/console/LevelMeter";

/**
 * Fixed row heights shared by every strip and by the scale column, so the
 * faders line up across the bank. Without this the dB scale would only be
 * honest for whichever strip happened to be tallest.
 */
export const STRIP_ROWS = {
  head: "h-[32px]",
  knobs: "h-[86px]",
  readout: "h-[18px]",
  buttons: "h-[24px]",
  footer: "h-[20px]",
} as const;

/** The tick column drawn once, to the left of the fader bank. */
export function FaderScale() {
  return (
    <div className="flex w-7 shrink-0 flex-col pb-2 pt-1.5">
      <div className={STRIP_ROWS.head} />
      <div className={STRIP_ROWS.knobs} />
      <div className="relative min-h-0 flex-1">
        {FADER_TICKS.map((tick) => (
          <div
            key={tick.label}
            className="absolute right-0 flex w-full items-center justify-end gap-1"
            style={{
              top: `${(1 - dbToPosition(tick.db)) * 100}%`,
              transform: "translateY(-50%)",
            }}
          >
            <span className="font-mono tabular text-[8px] leading-none text-muted-foreground">
              {tick.label}
            </span>
            <span className="h-px w-1 bg-border" />
          </div>
        ))}
      </div>
      <div className={STRIP_ROWS.readout} />
      <div className={STRIP_ROWS.buttons} />
      <div className={STRIP_ROWS.footer} />
    </div>
  );
}

interface ChannelStripProps {
  name: string;
  tag: string;
  gain: number;
  maxGain: number;
  onGainChange: (gain: number) => void;
  peak: number;
  /** Omitted for the master strip, which has no mute/solo. */
  muted?: boolean;
  onMute?: () => void;
  soloed?: boolean;
  onSolo?: () => void;
  /** True when another strip holds solo — this one is audibly out. */
  dimmed?: boolean;
  live?: boolean;
  knobs?: ReactNode;
  footer?: ReactNode;
  accent?: boolean;
}

export function ChannelStrip({
  name,
  tag,
  gain,
  maxGain,
  onGainChange,
  peak,
  muted = false,
  onMute,
  soloed = false,
  onSolo,
  dimmed = false,
  live = false,
  knobs,
  footer,
  accent = false,
}: ChannelStripProps) {
  const position = gainToPosition(gain);

  return (
    <div
      className={cn(
        "bg-panel flex w-full min-w-0 max-w-[186px] flex-1 flex-col rounded-xl border px-2 pb-2 pt-1.5 transition-opacity",
        accent ? "border-border" : "border-border/60",
        dimmed && "opacity-45",
      )}
    >
      {/* Header */}
      <div className={cn(STRIP_ROWS.head, "flex flex-col justify-center")}>
        <div className="flex items-center gap-1">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full transition-colors",
              live && !muted ? "bg-online" : "bg-knob",
            )}
          />
          <span className="truncate text-[11px] font-medium leading-none">{name}</span>
        </div>
        <span className="etch-label truncate">{tag}</span>
      </div>

      {/* Knobs */}
      <div className={cn(STRIP_ROWS.knobs, "flex items-center justify-center gap-1")}>
        {knobs}
      </div>

      {/* Fader + meter */}
      <div className="flex min-h-0 flex-1 items-stretch justify-center gap-1.5">
        <Fader
          position={position}
          muted={muted || dimmed}
          ariaLabel={`${name} level`}
          onPositionChange={(p) => onGainChange(positionToGain(p, maxGain))}
        />
        <LevelMeter
          level={muted || dimmed ? 0 : peak}
          orientation="vertical"
          segments={22}
          className="shrink-0"
        />
      </div>

      {/* Readout */}
      <div className={cn(STRIP_ROWS.readout, "flex items-center justify-center")}>
        <span
          className={cn(
            "font-mono tabular text-[10px]",
            muted || dimmed ? "text-muted-foreground line-through" : "text-foreground/80",
          )}
        >
          {formatDb(gain)}
          <span className="ml-0.5 text-[8px] text-muted-foreground">dB</span>
        </span>
      </div>

      {/* Mute / solo */}
      <div className={cn(STRIP_ROWS.buttons, "flex items-stretch gap-1")}>
        {onMute && (
          <button
            onClick={onMute}
            aria-pressed={muted}
            title={`${muted ? "Unmute" : "Mute"} ${name}`}
            className={cn(
              "flex-1 rounded text-[9px] font-semibold uppercase tracking-wider transition-colors",
              muted
                ? "bg-destructive text-destructive-foreground"
                : "bg-well text-muted-foreground hover:text-foreground",
            )}
          >
            M
          </button>
        )}
        {onSolo && (
          <button
            onClick={onSolo}
            aria-pressed={soloed}
            title={`${soloed ? "Clear solo" : "Solo"} ${name}`}
            className={cn(
              "flex-1 rounded text-[9px] font-semibold uppercase tracking-wider transition-colors",
              soloed
                ? "bg-warn text-background"
                : "bg-well text-muted-foreground hover:text-foreground",
            )}
          >
            S
          </button>
        )}
      </div>

      {/* Footer */}
      <div className={cn(STRIP_ROWS.footer, "flex items-center justify-center")}>
        {footer}
      </div>
    </div>
  );
}

/** Vertical fader: a tapered track the thumb rides, driven by pointer or keys. */
function Fader({
  position,
  muted,
  ariaLabel,
  onPositionChange,
}: {
  position: number;
  muted: boolean;
  ariaLabel: string;
  onPositionChange: (position: number) => void;
}) {
  const setFromClientY = (el: HTMLElement, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const p = 1 - (clientY - rect.top) / rect.height;
    onPositionChange(Math.min(1, Math.max(0, p)));
  };

  return (
    <div
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(position * 100)}
      tabIndex={0}
      className="group relative w-7 shrink-0 cursor-ns-resize touch-none rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setFromClientY(e.currentTarget, e.clientY);
      }}
      onPointerMove={(e) => {
        if (e.buttons !== 1) return;
        setFromClientY(e.currentTarget, e.clientY);
      }}
      onKeyDown={(e) => {
        const nudge = e.shiftKey ? 0.01 : 0.04;
        if (e.key === "ArrowUp") {
          e.preventDefault();
          onPositionChange(Math.min(1, position + nudge));
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          onPositionChange(Math.max(0, position - nudge));
        }
      }}
    >
      {/* Slot */}
      <div className="bg-well panel-inset absolute inset-x-[11px] inset-y-0 rounded-full" />

      {/* Travelled portion */}
      <div
        className={cn(
          "absolute inset-x-[11px] bottom-0 rounded-full transition-colors",
          muted ? "bg-muted-foreground/40" : "bg-primary",
        )}
        style={{ height: `${position * 100}%` }}
      />

      {/* Unity marker */}
      <div
        className="absolute inset-x-0 h-px bg-border"
        style={{ top: `${(1 - dbToPosition(0)) * 100}%` }}
      />

      {/* Cap */}
      <div
        className="bg-knob knob-shadow absolute inset-x-0 h-4 -translate-y-1/2 rounded-[3px] border border-border/80"
        style={{ top: `${(1 - position) * 100}%` }}
      >
        <div className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2 bg-foreground/60" />
      </div>
    </div>
  );
}
