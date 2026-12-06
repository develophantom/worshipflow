import { FolderOpen, X } from "lucide-react";

import { formatKeyName } from "@/api/engine";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChannelStrip, FaderScale } from "@/components/console/ChannelStrip";
import { StepGrid } from "@/components/console/StepGrid";
import { SceneRail } from "@/components/console/SceneRail";
import { Knob } from "@/components/console/Knob";
import { cn } from "@/lib/utils";
import { LAYERS, useConsole } from "@/state/console";
import { ViewShell } from "@/views/LibraryView";

const MAX_LAYER_GAIN = 1.3;
const MAX_MASTER_GAIN = 1.25;

export function MixerView() {
  const {
    telemetry,
    grooveMeta,
    percMeta,
    loadingLayer,
    handlePickTrack,
    handleClearLayer,
    volumes,
    handleVolume,
    mutes,
    handleMute,
    soloLayer,
    handleSolo,
    lpfHz,
    handleLpf,
    reverbSends,
    handleReverb,
    handleBarSyncPerc,
    padEnabled,
    handleTogglePad,
    padKeyMidi,
    padIsMinor,
    padWarmth,
    handleSetPadWarmth,
    vocalReduce,
    handleSetVocalReduce,
    masterVol,
    handleSetMasterVol,
    powerOn,
    patternMode,
    handleTogglePatternMode,
  } = useConsole();

  const liveFor = (idx: number) =>
    idx === 0
      ? !!grooveMeta
      : idx === 1
        ? telemetry.percussion_active
        : padEnabled;

  const stripProps = (index: 0 | 1 | 2) => {
    const layer = LAYERS[index];
    return {
      name: layer.name,
      tag: layer.tag,
      gain: volumes[index],
      maxGain: MAX_LAYER_GAIN,
      onGainChange: (g: number) => handleVolume(index, layer.id, g),
      peak: telemetry.layer_peaks[index],
      muted: mutes[index],
      onMute: () => handleMute(index, layer.id),
      soloed: soloLayer === layer.id,
      onSolo: () => handleSolo(layer.id),
      dimmed: soloLayer !== null && soloLayer !== layer.id,
      live: liveFor(index),
    };
  };

  return (
    <ViewShell
      title="Layer mixer"
      subtitle="Three DSP layers on one shared scale, feeding the master bus"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
        <SceneRail />

        <div className="flex min-h-[290px] flex-1 items-stretch gap-2 pb-1">
          <FaderScale />

          {/* Layer 1 — main groove */}
          <ChannelStrip
            {...stripProps(0)}
            knobs={
              <>
                <Knob
                  size={46}
                  label="LPF"
                  min={300}
                  max={20000}
                  step={50}
                  value={lpfHz[0]}
                  readout={
                    lpfHz[0] >= 19500
                      ? "Open"
                      : `${(lpfHz[0] / 1000).toFixed(1)}k`
                  }
                  onChange={(v) => handleLpf(0, "groove", v)}
                  onReset={() => handleLpf(0, "groove", 20000)}
                />
                <Knob
                  size={46}
                  label="Verb"
                  min={0}
                  max={1}
                  value={reverbSends[0]}
                  readout={`${Math.round(reverbSends[0] * 100)}%`}
                  onChange={(v) => handleReverb(0, "groove", v)}
                  onReset={() => handleReverb(0, "groove", 0.12)}
                />
                <Knob
                  size={46}
                  label="Duck"
                  min={0}
                  max={1}
                  value={vocalReduce}
                  readout={`${Math.round(vocalReduce * 100)}%`}
                  onChange={handleSetVocalReduce}
                  onReset={() => handleSetVocalReduce(0)}
                />
              </>
            }
            footer={
              <SourceFooter
                title={
                  loadingLayer === "groove"
                    ? "Decoding…"
                    : (grooveMeta?.title ?? null)
                }
                empty="No groove"
                onPick={() => handlePickTrack("groove")}
                onClear={
                  grooveMeta ? () => handleClearLayer("groove") : undefined
                }
                disabled={loadingLayer !== null}
              />
            }
          />

          {/* Layer 2 — percussion lift */}
          <ChannelStrip
            {...stripProps(1)}
            knobs={
              <>
                <Knob
                  size={46}
                  label="LPF"
                  min={300}
                  max={20000}
                  step={50}
                  value={lpfHz[1]}
                  readout={
                    lpfHz[1] >= 19500
                      ? "Open"
                      : `${(lpfHz[1] / 1000).toFixed(1)}k`
                  }
                  onChange={(v) => handleLpf(1, "percussion", v)}
                  onReset={() => handleLpf(1, "percussion", 18000)}
                />
                <Knob
                  size={46}
                  label="Verb"
                  min={0}
                  max={1}
                  value={reverbSends[1]}
                  readout={`${Math.round(reverbSends[1] * 100)}%`}
                  onChange={(v) => handleReverb(1, "percussion", v)}
                  onReset={() => handleReverb(1, "percussion", 0.08)}
                />
              </>
            }
            footer={
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={handleBarSyncPerc}
                    className={cn(
                      "w-full truncate rounded px-1 text-[9px] font-semibold uppercase tracking-wider transition-colors",
                      telemetry.percussion_sync_pending
                        ? "animate-pulse bg-warn text-background"
                        : telemetry.percussion_active
                          ? "bg-primary text-primary-foreground"
                          : "bg-well text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {telemetry.percussion_sync_pending
                      ? "Queued"
                      : telemetry.percussion_active
                        ? "Bar-sync in"
                        : "Bar-sync"}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {percMeta ? percMeta.title : "No loop loaded"} — toggles on
                  the next downbeat (B)
                </TooltipContent>
              </Tooltip>
            }
          />

          {/* Layer 3 — ambient pad */}
          <ChannelStrip
            {...stripProps(2)}
            knobs={
              <>
                <Knob
                  size={46}
                  label="Warm"
                  min={0}
                  max={1}
                  value={padWarmth}
                  readout={`${Math.round(padWarmth * 100)}%`}
                  onChange={handleSetPadWarmth}
                  onReset={() => handleSetPadWarmth(0.55)}
                />
                <Knob
                  size={46}
                  label="LPF"
                  min={300}
                  max={20000}
                  step={50}
                  value={lpfHz[2]}
                  readout={
                    lpfHz[2] >= 19500
                      ? "Open"
                      : `${(lpfHz[2] / 1000).toFixed(1)}k`
                  }
                  onChange={(v) => handleLpf(2, "pad", v)}
                  onReset={() => handleLpf(2, "pad", 6500)}
                />
                <Knob
                  size={46}
                  label="Verb"
                  min={0}
                  max={1}
                  value={reverbSends[2]}
                  readout={`${Math.round(reverbSends[2] * 100)}%`}
                  onChange={(v) => handleReverb(2, "pad", v)}
                  onReset={() => handleReverb(2, "pad", 0.35)}
                />
              </>
            }
            footer={
              <button
                onClick={handleTogglePad}
                className={cn(
                  "w-full truncate rounded px-1 text-[9px] font-semibold uppercase tracking-wider transition-colors",
                  padEnabled
                    ? "bg-primary text-primary-foreground"
                    : "bg-well text-muted-foreground hover:text-foreground",
                )}
                title="Toggle the ambient pad (P)"
              >
                {formatKeyName(padKeyMidi, padIsMinor)}{" "}
                {padEnabled ? "live" : "off"}
              </button>
            }
          />

          {/* Master bus */}
          <div className="ml-auto flex items-stretch gap-2">
            <div className="w-px bg-border" />
            <div className="flex w-[116px]">
              <ChannelStrip
                name="Master"
                tag="Output bus"
                gain={masterVol}
                maxGain={MAX_MASTER_GAIN}
                onGainChange={handleSetMasterVol}
                peak={telemetry.master_peak}
                live={powerOn}
                accent
                footer={
                  <span
                    className={cn(
                      "truncate text-[9px] font-semibold uppercase tracking-wider",
                      powerOn ? "text-online" : "text-muted-foreground",
                    )}
                  >
                    {powerOn ? "Live" : "Standby"}
                  </span>
                }
              />
            </div>
          </div>
        </div>

        {/* Layer 2 source — audio clip or the built-in step sequencer */}
        <section className="bg-panel shrink-0 rounded-xl border border-border/60 p-2.5">
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="etch-label">Layer 2 source</span>
            <div className="bg-well flex items-center gap-0.5 rounded-md p-0.5">
              <button
                onClick={() => patternMode && handleTogglePatternMode()}
                className={cn(
                  "rounded-[5px] px-2.5 py-1 text-[10px] font-medium transition-colors",
                  !patternMode
                    ? "bg-knob text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Audio clip
              </button>
              <button
                onClick={() => !patternMode && handleTogglePatternMode()}
                className={cn(
                  "rounded-[5px] px-2.5 py-1 text-[10px] font-medium transition-colors",
                  patternMode
                    ? "bg-knob text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Step sequencer
              </button>
            </div>
          </div>

          {patternMode ? (
            <StepGrid />
          ) : (
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              Layer 2 is playing{" "}
              {percMeta ? (
                <span className="text-foreground">{percMeta.title}</span>
              ) : (
                "no loop"
              )}
              . Switch to the step sequencer to program your own pattern — it
              runs off the master clock and bar-syncs in and out like a loop
              does.
            </p>
          )}
        </section>
      </div>
    </ViewShell>
  );
}

function SourceFooter({
  title,
  empty,
  onPick,
  onClear,
  disabled,
}: {
  title: string | null;
  empty: string;
  onPick: () => void;
  onClear?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex w-full items-center gap-0.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            onClick={onPick}
            disabled={disabled}
            className="bg-well flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-knob disabled:opacity-40"
          >
            <FolderOpen className="size-2.5 shrink-0 text-muted-foreground" />
            <span
              className={cn(
                "truncate text-[9px]",
                !title && "text-muted-foreground",
              )}
            >
              {title ?? empty}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent>{title ?? "Load an audio file"}</TooltipContent>
      </Tooltip>
      {onClear && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-5 shrink-0"
          aria-label="Clear source"
          onClick={onClear}
        >
          <X className="size-2.5" />
        </Button>
      )}
    </div>
  );
}
