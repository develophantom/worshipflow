import { useState } from "react";
import { Circle, Eraser, Plus } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { DEFAULT_DRUM_VOICE_COUNT, DRUM_VOICES, useConsole } from "@/state/console";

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
    extraPatternVoices,
    setExtraPatternVoices,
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
    togglePlay,
    savedPatterns,
    savePattern,
    loadPattern,
    deletePattern,
    telemetry,
  } = useConsole();
  const [selectedPattern, setSelectedPattern] = useState("");
  const [patternName, setPatternName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const changeLibrary = async (change: () => Promise<void>) => {
    setPending(true);
    setError("");
    try {
      await change();
    } catch (err) {
      setError(`Pattern library: ${err}`);
    } finally {
      setPending(false);
    }
  };

  const steps = Array.from({ length: patternLength }, (_, i) => i);
  const voices = DRUM_VOICES.map((name, index) => ({
    name,
    index,
    visible: index < DEFAULT_DRUM_VOICE_COUNT ||
      extraPatternVoices.includes(index) ||
      patternGrid[index]?.some((velocity) => velocity > 0),
  }));
  const availableVoices = voices.filter((voice) => !voice.visible);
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
      <div className="flex flex-wrap items-center gap-1.5">
        <Select value={selectedPattern} disabled={pending || !savedPatterns.length} onValueChange={setSelectedPattern}>
          <SelectTrigger className="h-7 w-[130px] text-[11px]" aria-label="Saved patterns">
            <SelectValue placeholder="Saved patterns" />
          </SelectTrigger>
          <SelectContent>
            {savedPatterns.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="secondary" size="xs" disabled={pending || !selectedPattern} onClick={() => {
          const saved = savedPatterns.find((item) => item.id === selectedPattern);
          if (saved) void changeLibrary(async () => {
            await loadPattern(saved);
            setPatternName(saved.name);
          });
        }}>Load pattern</Button>
        <form className="flex items-center gap-1.5" onSubmit={(event) => {
          event.preventDefault();
          const name = patternName.trim();
          if (name && !pending) void changeLibrary(async () => setSelectedPattern(await savePattern(name)));
        }}>
          <Input className="h-7 w-[125px]" aria-label="Pattern name" placeholder="Pattern name" maxLength={64} value={patternName} onChange={(event) => setPatternName(event.target.value)} />
          <Button type="submit" variant="secondary" size="xs" disabled={pending || !patternName.trim()}>Save pattern</Button>
        </form>
        {selectedPattern && (
          <Button variant="ghost" size="xs" disabled={pending} onClick={() => void changeLibrary(async () => {
            await deletePattern(selectedPattern);
            setSelectedPattern("");
            setPatternName("");
          })}>Delete saved pattern</Button>
        )}
        {availableVoices.length > 0 && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="ghost" size="xs" aria-label="Add instrument" title="Add instrument">
                <Plus className="size-3" /> Add instrument
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="start"
                sideOffset={4}
                className="z-50 min-w-36 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
              >
                {availableVoices.map(({ name, index }) => (
                  <DropdownMenu.Item
                    key={index}
                    className="cursor-pointer rounded-sm px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                    onSelect={() => setExtraPatternVoices((previous) => [...previous, index])}
                  >
                    {name}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
        <Button className="ml-auto" variant="secondary" size="xs" onClick={togglePlay}>
          {telemetry.is_playing ? "Pause" : "Play"}
        </Button>
      </div>
      {error && <p role="alert" className="text-[10px] text-destructive">{error}</p>}
      {/* Beat ruler */}
      <div className="flex items-center gap-1.5 pl-[82px]">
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
        {voices.filter((voice) => voice.visible).map(({ name: voice, index: v }) => (
          <div key={voice} className="flex items-center gap-1.5">
            <button
              onMouseDown={() => handlePlayDrum(v)}
              onClick={(event) => {
                if (event.detail === 0) void handlePlayDrum(v);
              }}
              title={`Play ${voice}${patternRecord ? " (records to the nearest step)" : ""}`}
              className={cn(
                "etch-label w-[76px] shrink-0 truncate rounded px-1 py-0.5 text-right transition-colors",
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
                  aria-label={`${voice}, step ${s + 1}`}
                  aria-pressed={vel > 0}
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
      <div className="flex items-center gap-3 pl-[82px]">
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
