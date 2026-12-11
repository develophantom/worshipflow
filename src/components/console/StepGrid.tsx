import { Circle, Eraser } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Knob } from "@/components/console/Knob";
import { cn } from "@/lib/utils";
import { DRUM_VOICES, useConsole } from "@/state/console";

const ACCENT_VELOCITY = 127;
const NORMAL_VELOCITY = 100;
const GHOST_VELOCITY = 55;

/**
 * Drum-machine step grid for Layer 2 — deliberately not a piano roll. Click
 * toggles a step; shift-click cycles ghost → normal → accent so velocity stays
 * available without a second editor.
 */
export function StepGrid() {
  const {
    patternGrid,
    handleTogglePatternStep,
    handleSetPatternStep,
    patternLength,
    handleSetPatternLength,
    patternSwing,
    handleSetPatternSwing,
    handleClearPattern,
    patternRecord,
    handleToggleRecord,
    handlePlayDrum,
    telemetry,
  } = useConsole();

  const steps = Array.from({ length: patternLength }, (_, i) => i);
  const playhead = telemetry.pattern_mode ? telemetry.pattern_step : -1;

  const cycleVelocity = (voice: number, step: number) => {
    const v = patternGrid[voice]?.[step] ?? 0;
    const next =
      v === 0
        ? GHOST_VELOCITY
        : v <= GHOST_VELOCITY
          ? NORMAL_VELOCITY
          : v < ACCENT_VELOCITY
            ? ACCENT_VELOCITY
            : 0;
    handleSetPatternStep(voice, step, next);
  };

  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      {/* Beat ruler */}
      <div className="flex items-center gap-1.5 pl-[58px]">
        {steps.map((s) => (
          <span
            key={s}
            className={cn(
              "flex-1 text-center font-mono tabular text-[8px]",
              s % 4 === 0 ? "text-foreground/70" : "text-muted-foreground/50",
            )}
          >
            {s % 4 === 0 ? s / 4 + 1 : "·"}
          </span>
        ))}
      </div>

      {/* Voice rows */}
      <div className="flex flex-col gap-[3px]">
        {DRUM_VOICES.map((voice, v) => (
          <div key={voice} className="flex items-center gap-1.5">
            <button
              onMouseDown={() => handlePlayDrum(v)}
              title={`Play ${voice}${patternRecord ? " (records to the nearest step)" : ""}`}
              className={cn(
                "etch-label w-[52px] shrink-0 truncate rounded px-1 py-0.5 text-right transition-colors",
                "hover:bg-knob hover:text-foreground active:bg-primary active:text-primary-foreground",
              )}
            >
              {voice}
            </button>
            {steps.map((s) => {
              const vel = patternGrid[v]?.[s] ?? 0;
              const isDownbeat = s % 4 === 0;
              const isPlayhead = s === playhead;
              return (
                <button
                  key={s}
                  onClick={(e) =>
                    e.shiftKey ? cycleVelocity(v, s) : handleTogglePatternStep(v, s)
                  }
                  title={`${voice} · step ${s + 1}${vel ? ` · velocity ${vel}` : ""}`}
                  className={cn(
                    "h-5 flex-1 rounded-[3px] border transition-colors",
                    vel === 0 &&
                      (isDownbeat
                        ? "border-border/70 bg-well"
                        : "border-transparent bg-well/60"),
                    vel > 0 && vel <= GHOST_VELOCITY && "border-primary/40 bg-primary/35",
                    vel > GHOST_VELOCITY &&
                      vel < ACCENT_VELOCITY &&
                      "border-primary bg-primary",
                    vel >= ACCENT_VELOCITY && "border-warn bg-warn",
                    isPlayhead && "ring-2 ring-foreground/70",
                    vel === 0 && "hover:bg-knob",
                  )}
                />
              );
            })}
          </div>
        ))}
      </div>

      {/* Transport-adjacent controls */}
      <div className="flex items-center gap-3 pl-[58px]">
        <div className="flex items-center gap-1.5">
          <span className="etch-label">Length</span>
          <Select
            value={String(patternLength)}
            onValueChange={(v) => handleSetPatternLength(Number(v))}
          >
            <SelectTrigger className="h-6 w-[74px] font-mono tabular text-[10px]">
              <SelectValue>{patternLength} st</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {[8, 12, 16, 24, 32].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n} steps
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Knob
          size={36}
          label="Swing"
          min={0}
          max={0.6}
          step={0.01}
          value={patternSwing}
          readout={`${Math.round(patternSwing * 100)}%`}
          onChange={handleSetPatternSwing}
          onReset={() => handleSetPatternSwing(0)}
        />

        <div className="flex-1" />

        <span className="text-[9px] text-muted-foreground">
          Click toggles · Shift-click cycles velocity · Click a voice name to play it
        </span>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={patternRecord ? "destructive" : "secondary"}
              size="xs"
              className={cn(patternRecord && "animate-pulse")}
              onClick={handleToggleRecord}
            >
              <Circle
                className={cn("size-2.5", patternRecord && "fill-current")}
              />
              {patternRecord ? "Recording" : "Record"}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Step-record: pads played while the transport runs are quantised onto the
            nearest step
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="secondary" size="xs" onClick={handleClearPattern}>
              <Eraser className="size-3" /> Clear
            </Button>
          </TooltipTrigger>
          <TooltipContent>Clear every step in the pattern</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
