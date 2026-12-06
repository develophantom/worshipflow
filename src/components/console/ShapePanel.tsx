import { useState } from "react";
import { Disc3, Sparkles, Waves } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FadeCurve } from "@/components/console/FadeCurve";
import { cn } from "@/lib/utils";
import { KEY_NAMES } from "@/api/engine";
import { ONE_SHOTS, useConsole } from "@/state/console";

const FADE_SHAPES = [
  { id: "linear", label: "Linear", shape: 0 },
  { id: "equal", label: "Equal power", shape: 1 },
  { id: "soft", label: "Soft knee", shape: 0.55 },
];

export function ShapePanel() {
  const {
    sceneFadeSecs,
    setSceneFadeSecs,
    padBridgeSecs,
    setPadBridgeSecs,
    pitchSemitones,
    handleSetPitchSemitones,
    handleResetPitch,
    originalKeyLabel,
    transposedKeyLabel,
    sourceKeyMidi,
    sourceIsMinor,
    handleChangeOriginalKey,
    handleSelectTargetKey,
    grooveFollowKey,
    handleToggleGrooveFollowKey,
    firingPad,
    handleOneShot,
    handleBarSyncPerc,
    telemetry,
  } = useConsole();

  const [fadeShapeId, setFadeShapeId] = useState("equal");
  const shape = FADE_SHAPES.find((f) => f.id === fadeShapeId)?.shape ?? 1;
  const transposedPc = (((sourceKeyMidi + Math.round(pitchSemitones)) % 12) + 12) % 12;

  return (
    <div className="bg-panel flex min-w-0 flex-1 flex-col rounded-xl border border-border/60 p-2.5">
      <Tabs defaultValue="pitch" className="flex min-h-0 flex-1 flex-col gap-2">
        <TabsList className="w-full">
          <TabsTrigger value="pitch">
            <Disc3 className="size-3" /> Pitch & Key
          </TabsTrigger>
          <TabsTrigger value="fade">
            <Waves className="size-3" /> Fade
          </TabsTrigger>
          <TabsTrigger value="effects">
            <Sparkles className="size-3" /> Effects
          </TabsTrigger>
        </TabsList>

        {/* ── Pitch & Key ── */}
        <TabsContent value="pitch" className="flex flex-col gap-1.5">
          <Field
            label="Transpose"
            readout={`${pitchSemitones > 0 ? "+" : ""}${pitchSemitones.toFixed(2)} st (${originalKeyLabel} → ${transposedKeyLabel})`}
          >
            <Slider
              className="h-6"
              min={-12}
              max={12}
              step={0.01}
              value={[pitchSemitones]}
              onValueChange={([v]) => handleSetPitchSemitones(v)}
            />
          </Field>

          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              size="xs"
              className="h-6 font-mono"
              onClick={() => handleSetPitchSemitones(pitchSemitones - 1)}
            >
              −1
            </Button>
            <Button
              variant="secondary"
              size="xs"
              className="h-6 font-mono"
              onClick={() => handleSetPitchSemitones(pitchSemitones + 1)}
            >
              +1
            </Button>
            <Input
              type="number"
              className="h-6 w-[70px] px-1.5 text-center font-mono tabular text-[11px]"
              min={-12}
              max={12}
              step={0.01}
              value={pitchSemitones}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) handleSetPitchSemitones(v);
              }}
              aria-label="Exact semitones"
              title="Exact semitone offset (e.g. -7.72)"
            />
            <Button
              variant="ghost"
              size="xs"
              className="h-6"
              disabled={Math.abs(pitchSemitones) < 0.005}
              onClick={handleResetPitch}
            >
              Reset
            </Button>

            <div className="flex-1" />

            {/* Original key calibration (doesn't jump pitch) */}
            <Select
              value={String(((sourceKeyMidi % 12) + 12) % 12)}
              onValueChange={(v) => handleChangeOriginalKey(48 + Number(v), sourceIsMinor)}
            >
              <SelectTrigger
                className="h-6 w-auto min-w-[76px] gap-1 px-2 font-mono text-[10px]"
                aria-label="Track original key"
                title="Calibrate track's original root key"
              >
                <SelectValue>Orig {KEY_NAMES[((sourceKeyMidi % 12) + 12) % 12]}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                {KEY_NAMES.map((name, pc) => (
                  <SelectItem key={name} value={String(pc)} className="font-mono text-[11px]">
                    {name}
                    {sourceIsMinor ? "m" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant={sourceIsMinor ? "default" : "secondary"}
              size="xs"
              className="h-6 px-1.5 text-[10px]"
              onClick={() => handleChangeOriginalKey(sourceKeyMidi, !sourceIsMinor)}
              title="Toggle track original Major / Minor"
            >
              {sourceIsMinor ? "Min" : "Maj"}
            </Button>
          </div>

          <div className="grid grid-cols-6 gap-1">
            {KEY_NAMES.map((name, pc) => {
              const active = transposedPc === pc;
              return (
                <button
                  key={name}
                  onClick={() => handleSelectTargetKey(48 + pc)}
                  className={cn(
                    "h-6 rounded-md text-[10px] font-medium transition-colors",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-well text-muted-foreground hover:text-foreground",
                  )}
                >
                  {name}
                  {sourceIsMinor ? "m" : ""}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <span className="etch-label">Groove pitch lock</span>
            <Button
              variant={grooveFollowKey ? "default" : "secondary"}
              size="xs"
              className="h-5 px-2 text-[10px]"
              onClick={handleToggleGrooveFollowKey}
              title="Drum-safe keeps percussion at original pitch"
            >
              {grooveFollowKey ? "Pitched" : "Drum-safe (0 st)"}
            </Button>
          </div>
        </TabsContent>

        {/* ── Fade ── */}
        <TabsContent value="fade" className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Type">
              <Select value={fadeShapeId} onValueChange={setFadeShapeId}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FADE_SHAPES.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Scene fade" readout={`${sceneFadeSecs.toFixed(1)}s`}>
              <Slider
                className="h-7"
                min={0.2}
                max={6}
                step={0.1}
                value={[sceneFadeSecs]}
                onValueChange={([v]) => setSceneFadeSecs(v)}
              />
            </Field>
          </div>

          <FadeCurve seconds={sceneFadeSecs} shape={shape} />

          <Field label="Key bridge" readout={`${padBridgeSecs.toFixed(1)}s`}>
            <Slider
              className="h-7"
              min={0.5}
              max={5}
              step={0.1}
              value={[padBridgeSecs]}
              onValueChange={([v]) => setPadBridgeSecs(v)}
            />
          </Field>
        </TabsContent>

        {/* ── Effects ── */}
        <TabsContent value="effects" className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1.5">
            {ONE_SHOTS.map((pad) => (
              <button
                key={pad.id}
                onClick={() => handleOneShot(pad.id)}
                className={cn(
                  "bg-well flex h-[42px] flex-col justify-center gap-0.5 rounded-lg px-2 text-left transition-colors hover:bg-knob",
                  firingPad === pad.id && "bg-primary text-primary-foreground",
                )}
              >
                <span className="truncate text-[11px] leading-none">{pad.label}</span>
                <span className="font-mono tabular text-[9px] opacity-60">
                  Key {pad.key}
                </span>
              </button>
            ))}
          </div>

          <Button
            variant={telemetry.percussion_active ? "default" : "secondary"}
            size="sm"
            className={cn(
              "w-full",
              telemetry.percussion_sync_pending && "animate-pulse",
            )}
            onClick={handleBarSyncPerc}
          >
            {telemetry.percussion_sync_pending
              ? "Queued for downbeat…"
              : telemetry.percussion_active
                ? "Percussion lift active"
                : "Arm bar-sync lift (B)"}
          </Button>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({
  label,
  readout,
  children,
}: {
  label: string;
  readout?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="etch-label">{label}</span>
        {readout && (
          <span className="font-mono tabular text-[10px] text-foreground/80">
            {readout}
          </span>
        )}
      </div>
      <div className="flex h-6 items-center">{children}</div>
    </div>
  );
}
