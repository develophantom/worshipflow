import { Cable, Plug, RefreshCw, X } from "lucide-react";

import {
  describeMidiTrigger,
  midiActionKey,
  type MidiAction,
  type MidiBinding,
} from "@/api/engine";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { DRUM_VOICES, MIX_SCENES, ONE_SHOTS, useConsole } from "@/state/console";

/** Every action the control surface can be bound to, grouped for the table. */
const BINDABLE: { group: string; items: { label: string; action: MidiAction }[] }[] = [
  {
    group: "Transport",
    items: [
      { label: "Play / pause", action: { kind: "toggle_play" } },
      { label: "Tap tempo", action: { kind: "tap_tempo" } },
      { label: "Stop", action: { kind: "stop" } },
      { label: "Count-in", action: { kind: "trigger_count_in" } },
      { label: "Percussion bar-sync", action: { kind: "arm_percussion_bar_sync" } },
      { label: "Ambient pad", action: { kind: "toggle_pad" } },
    ],
  },
  {
    group: "One-shot FX",
    items: ONE_SHOTS.map((p) => ({
      label: p.label,
      action: { kind: "trigger_one_shot", id: p.id } as MidiAction,
    })),
  },
  {
    group: "Drum pads (General MIDI map)",
    items: [
      ...DRUM_VOICES.map((name, voice) => ({
        label: name,
        action: { kind: "trigger_drum", voice } as MidiAction,
      })),
      { label: "Arm step-record", action: { kind: "toggle_pattern_record" } },
    ],
  },
  {
    group: "Scenes",
    items: MIX_SCENES.map((s, i) => ({
      label: s.name,
      action: { kind: "apply_scene", index: i } as MidiAction,
    })),
  },
  {
    group: "Continuous (soft-takeover)",
    items: [
      { label: "Master volume", action: { kind: "set_master_volume" } },
      { label: "Groove level", action: { kind: "set_layer_volume", layer: "groove" } },
      {
        label: "Percussion level",
        action: { kind: "set_layer_volume", layer: "percussion" },
      },
      { label: "Pad level", action: { kind: "set_layer_volume", layer: "pad" } },
      { label: "Groove filter", action: { kind: "set_layer_filter", layer: "groove" } },
    ],
  },
];

export function MidiPanel() {
  const {
    midiPorts,
    midiPort,
    midiBindings,
    midiLearning,
    midiLast,
    refreshMidiPorts,
    handleConnectMidi,
    handleDisconnectMidi,
    handleStartMidiLearn,
    handleCancelMidiLearn,
    handleClearMidiBinding,
    handleResetMidiBindings,
  } = useConsole();

  const bindingFor = (action: MidiAction): MidiBinding | undefined =>
    midiBindings.find((b) => midiActionKey(b.action) === midiActionKey(action));

  const connected = !!midiPort;

  return (
    <div className="bg-panel flex min-h-0 flex-col gap-3 rounded-xl border border-border/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="etch-label">MIDI control surface</span>
        <span
          className={cn(
            "flex items-center gap-1 text-[9px]",
            connected ? "text-online" : "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              connected ? "bg-online" : "bg-muted-foreground",
            )}
          />
          {connected ? "Connected" : "Not connected"}
        </span>
      </div>

      {/* Device */}
      <div className="flex items-center gap-1.5">
        <Select
          value={midiPort ?? ""}
          onValueChange={handleConnectMidi}
          disabled={midiPorts.length === 0}
        >
          <SelectTrigger className="h-7 flex-1 text-[11px]" aria-label="MIDI input device">
            <SelectValue
              placeholder={midiPorts.length ? "Select an input…" : "No MIDI inputs found"}
            />
          </SelectTrigger>
          <SelectContent>
            {midiPorts.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="Rescan MIDI inputs"
              onClick={refreshMidiPorts}
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Rescan for devices</TooltipContent>
        </Tooltip>

        {connected && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="icon-sm"
                aria-label="Disconnect MIDI"
                onClick={handleDisconnectMidi}
              >
                <Plug className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Disconnect</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Live activity */}
      <div className="bg-well flex h-7 items-center gap-2 rounded-md px-2">
        <Cable
          className={cn(
            "size-3 shrink-0",
            midiLast ? "text-primary" : "text-muted-foreground",
          )}
        />
        <span className="font-mono tabular truncate text-[10px] text-muted-foreground">
          {midiLearning
            ? "Learning — move a control on your device…"
            : midiLast
              ? `${midiLast.label}  ·  value ${midiLast.value}`
              : "No MIDI received yet"}
        </span>
        {midiLearning && (
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto shrink-0"
            onClick={handleCancelMidiLearn}
          >
            Cancel
          </Button>
        )}
      </div>

      {/* Bindings */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
        {BINDABLE.map((group) => (
          <div key={group.group} className="flex flex-col gap-1">
            <span className="etch-label">{group.group}</span>
            {group.items.map(({ label, action }) => {
              const binding = bindingFor(action);
              const learningThis =
                midiLearning && midiActionKey(midiLearning) === midiActionKey(action);
              return (
                <div
                  key={midiActionKey(action)}
                  className="flex items-center gap-2 rounded-md px-1 py-0.5"
                >
                  <span className="min-w-0 flex-1 truncate text-[11px]">{label}</span>
                  <span
                    className={cn(
                      "font-mono tabular w-[104px] shrink-0 truncate text-right text-[9px]",
                      binding ? "text-foreground/80" : "text-muted-foreground",
                    )}
                  >
                    {binding ? describeMidiTrigger(binding.trigger) : "unbound"}
                  </span>
                  <Button
                    variant={learningThis ? "default" : "secondary"}
                    size="xs"
                    className={cn("w-14 shrink-0", learningThis && "animate-pulse")}
                    aria-label={learningThis ? `Cancel learning ${label}` : `Learn ${label}`}
                    onClick={() =>
                      learningThis
                        ? handleCancelMidiLearn()
                        : handleStartMidiLearn(action)
                    }
                  >
                    {learningThis ? "…" : "Learn"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 shrink-0"
                    aria-label={`Clear binding for ${label}`}
                    disabled={!binding}
                    onClick={() => handleClearMidiBinding(action)}
                  >
                    <X className="size-3" />
                  </Button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
        <span className="text-[9px] leading-tight text-muted-foreground">
          Continuous controls use soft-takeover: a fader is ignored until it crosses the
          live value, so recalling a scene can never make it jump.
        </span>
        <Button
          variant="secondary"
          size="xs"
          className="shrink-0"
          onClick={handleResetMidiBindings}
        >
          Defaults
        </Button>
      </div>
    </div>
  );
}
