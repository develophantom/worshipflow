import {
  GripVertical,
  Headphones,
  Laptop,
  Layers,
  Loader2,
  Mic,
  MicOff,
  Play,
  Plus,
  Power,
  Radio,
  X,
} from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Fader } from "@/components/console/Fader";
import { Knob } from "@/components/console/Knob";
import { cn } from "@/lib/utils";
import { gainToDb, MIX_SCENES, useConsole, type VocalMode } from "@/state/console";

const VOCAL_MODES: { id: VocalMode; label: string; Icon: typeof Mic }[] = [
  { id: "off", label: "Off", Icon: Mic },
  { id: "on", label: "On", Icon: MicOff },
  { id: "aware", label: "Aware", Icon: Radio },
];

export function RightRack() {
  const {
    engineInfo,
    grooveMeta,
    percMeta,
    powerOn,
    handleTogglePower,
    eqLow,
    eqMid,
    eqHigh,
    updateEq,
    masterVol,
    handleSetMasterVol,
    vocalMode,
    handleSetVocalMode,
    preserveFormants,
    handleTogglePreserveFormants,
    padWarmth,
    handleSetPadWarmth,
    activeScene,
    handleApplyScene,
    telemetry,
    queue,
    currentQueueIdx,
    grooveSlots,
    stageLoopInSlot,
    loadingLayer,
    loadingQueueIdx,
    playQueueIndex,
    togglePlay,
    loadPercussionFromPath,
    handleAddQueueTracks,
    handleRemoveQueue,
    draggedLoop,
    activeDropTarget,
    beginLoopDrag,
    consumeSuppressedClick,
  } = useConsole();

  const isLoopsDropActive =
    activeDropTarget === "loops-list" && Boolean(draggedLoop?.externalPaths?.length);

  return (
    <aside className="bg-rail flex w-[232px] shrink-0 flex-col gap-2 overflow-y-auto border-l border-border p-2.5">
      {/* Mode / power */}
      <div className="flex items-center justify-between px-1 pt-1">
        <div className="flex items-center gap-2">
          <div className="bg-knob grid size-8 place-items-center rounded-lg">
            <Headphones className="text-muted-foreground size-3.5" />
          </div>
          <div>
            <div className="etch-label">Mode</div>
            <div className="text-[11px] font-medium">Stereo</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-right">
            <div className="etch-label">Power</div>
            <div className={cn("text-[11px] font-medium", !powerOn && "text-muted-foreground")}>
              {powerOn ? "On" : "Off"}
            </div>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Toggle the output bus"
                onClick={handleTogglePower}
                className={cn(
                  "bg-knob knob-shadow grid size-8 place-items-center rounded-lg transition-colors",
                  powerOn ? "text-online" : "text-muted-foreground",
                )}
              >
                <Power className="size-3.5" strokeWidth={2.2} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">
              {powerOn ? "Mute the output bus (standby)" : "Bring the output bus live"}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      <Separator />

      {/* Connections & Loops */}
      <Section title="Connection">
        <ConnectionRow
          Icon={Headphones}
          name={engineInfo?.device_name ?? "Initialising device…"}
          detail={
            engineInfo ? `${(engineInfo.sample_rate / 1000).toFixed(1)} kHz` : undefined
          }
          connected={!!engineInfo}
        />
        <ConnectionRow
          Icon={Laptop}
          name={grooveMeta?.title ?? "No groove source"}
          detail={percMeta ? `+ ${percMeta.title}` : undefined}
          connected={!!grooveMeta}
        />

        {/* Loops list inside Connection sidebar (click or drag to Play / Layer 2) */}
        <div
          data-drop-target="loops-list"
          className={cn(
            "mt-2.5 border-t border-border/60 pt-2 transition-colors",
            isLoopsDropActive && "rounded-lg bg-primary/10 ring-1 ring-primary/60 px-1.5 pb-1.5",
          )}
        >
          <div className="mb-1.5 flex items-center justify-between gap-1">
            <div className="flex items-center gap-1.5">
              <span className="etch-label">Loops</span>
              {queue.length > 0 && (
                <span className="bg-well rounded px-1 py-0.5 font-mono tabular text-[8px] text-muted-foreground">
                  {queue.length}
                </span>
              )}
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label="Add loops"
                  disabled={loadingLayer !== null}
                  onClick={handleAddQueueTracks}
                  className="bg-well text-muted-foreground hover:bg-knob hover:text-foreground grid size-5 place-items-center rounded transition-colors disabled:opacity-40"
                >
                  <Plus className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="left">Add audio loops or tracks</TooltipContent>
            </Tooltip>
          </div>

          {queue.length === 0 ? (
            <button
              type="button"
              onClick={handleAddQueueTracks}
              className={cn(
                "w-full rounded-lg border border-dashed px-2 py-2.5 text-center text-[10px] transition-colors",
                isLoopsDropActive
                  ? "border-primary text-primary bg-primary/10"
                  : "border-border/70 text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              {isLoopsDropActive ? "Drop audio to add loops" : "Drop audio or + to add loops"}
            </button>
          ) : (
            <>
              <div className="flex max-h-[168px] flex-col gap-1 overflow-y-auto pr-0.5">
                {queue.map((track, idx) => {
                  const isCurrent = idx === currentQueueIdx;
                  const isLoadingThis = loadingQueueIdx === idx;
                  const isLayer2 = percMeta?.path === track.path;
                  const inSlot1 = grooveSlots[0]?.meta.path === track.path;
                  const inSlot2 = grooveSlots[1]?.meta.path === track.path;
                  const isBeingDragged =
                    draggedLoop?.queueIndex === idx && !draggedLoop.externalPaths;
                  const metaParts = [
                    track.detectedBpm ? `${track.detectedBpm} BPM` : null,
                    track.keyName ?? null,
                  ].filter(Boolean);
                  const meta = metaParts.join(" • ");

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
                            meta: meta || undefined,
                          },
                          e.clientX,
                          e.clientY,
                        );
                      }}
                      onClick={() => {
                        if (consumeSuppressedClick()) return;
                        if (isCurrent) {
                          void togglePlay();
                        } else {
                          void playQueueIndex(idx, true, { loopFull: true });
                        }
                      }}
                      title="Click to play & loop, or drag onto Play / Waveform / PRC"
                      className={cn(
                        "group flex cursor-grab items-center gap-1.5 rounded-md border px-1.5 py-1 transition-colors select-none active:cursor-grabbing",
                        isBeingDragged && "opacity-40",
                        isCurrent
                          ? "border-primary/40 bg-primary/15"
                          : "border-transparent bg-well/80 hover:bg-knob/70",
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-3.5 shrink-0 place-items-center",
                          isCurrent ? "text-primary" : "text-muted-foreground/70",
                        )}
                      >
                        {isLoadingThis ? (
                          <Loader2 className="size-3 animate-spin text-primary" />
                        ) : isCurrent && telemetry.is_playing ? (
                          <Play className="size-2.5 fill-current" />
                        ) : (
                          <GripVertical className="size-3" />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-[10px] font-medium leading-tight">
                            {track.title}
                          </span>
                          {inSlot1 && (
                            <span className="bg-primary/20 text-primary shrink-0 rounded px-1 font-mono text-[8px]">
                              1
                            </span>
                          )}
                          {inSlot2 && (
                            <span className="bg-primary/20 text-primary shrink-0 rounded px-1 font-mono text-[8px]">
                              2
                            </span>
                          )}
                          {isLayer2 && (
                            <span className="bg-primary/20 text-primary shrink-0 rounded px-1 font-mono text-[8px]">
                              L2
                            </span>
                          )}
                        </div>
                        {meta && (
                          <div className="truncate font-mono tabular text-[8px] text-muted-foreground">
                            {meta}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          aria-label={`Stage ${track.title} in Slot 1`}
                          title="Stage in Slot 1 (RAM)"
                          onClick={(e) => {
                            e.stopPropagation();
                            void stageLoopInSlot(0, track.path);
                          }}
                          className={cn(
                            "grid size-4 place-items-center rounded font-mono text-[8px] font-semibold transition-colors",
                            inSlot1
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:bg-panel hover:text-foreground",
                          )}
                        >
                          1
                        </button>
                        <button
                          type="button"
                          aria-label={`Stage ${track.title} in Slot 2`}
                          title="Stage in Slot 2 (RAM)"
                          onClick={(e) => {
                            e.stopPropagation();
                            void stageLoopInSlot(1, track.path);
                          }}
                          className={cn(
                            "grid size-4 place-items-center rounded font-mono text-[8px] font-semibold transition-colors",
                            inSlot2
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:bg-panel hover:text-foreground",
                          )}
                        >
                          2
                        </button>
                        <button
                          type="button"
                          aria-label={`Load ${track.title} to Layer 2`}
                          title="Send to Layer 2 Percussion"
                          disabled={loadingLayer !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void loadPercussionFromPath(track.path, true);
                          }}
                          className={cn(
                            "grid size-4 place-items-center rounded transition-colors",
                            isLayer2
                              ? "bg-primary/20 text-primary"
                              : "text-muted-foreground hover:bg-panel hover:text-foreground",
                          )}
                        >
                          <Layers className="size-2.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${track.title}`}
                          title="Remove from loops"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveQueue(idx);
                          }}
                          className="text-muted-foreground hover:bg-panel hover:text-destructive grid size-4 place-items-center rounded transition-colors"
                        >
                          <X className="size-2.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 text-center text-[9px] text-muted-foreground/75">
                {isLoopsDropActive
                  ? "Release to add to Loops"
                  : "Drag to Slot 1/2, Play, or PRC"}
              </div>
            </>
          )}
        </div>
      </Section>

      {/* Knobs */}
      <div className="grid grid-cols-2 gap-2">
        <Panel>
          <Knob
            size={70}
            label="Bass Level"
            min={-12}
            max={12}
            step={0.5}
            bipolar
            value={eqLow}
            readout={`${eqLow > 0 ? "+" : ""}${eqLow.toFixed(1)} dB`}
            onChange={(v) => updateEq(v, eqMid, eqHigh)}
            onReset={() => updateEq(0, eqMid, eqHigh)}
          />
        </Panel>
        <Panel>
          <Knob
            size={70}
            label="Output Level"
            min={0}
            max={1.25}
            step={0.01}
            value={masterVol}
            readout={gainToDb(masterVol)}
            disabled={!powerOn}
            onChange={handleSetMasterVol}
            onReset={() => handleSetMasterVol(0.9)}
          />
        </Panel>
      </div>

      {/* Vocal / noise controls */}
      <Section title="Noise Controls">
        <div className="grid grid-cols-3 gap-1 pt-1">
          {VOCAL_MODES.map(({ id, label, Icon }) => {
            const active = vocalMode === id;
            return (
              <Tooltip key={id}>
                <TooltipTrigger asChild>
                  <button
                    onClick={() => handleSetVocalMode(id)}
                    className="flex flex-col items-center gap-1.5"
                  >
                    <span
                      className={cn(
                        "knob-shadow grid size-10 place-items-center rounded-full transition-colors",
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-knob text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-4" strokeWidth={1.8} />
                    </span>
                    <span
                      className={cn(
                        "text-[10px]",
                        active ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {label}
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">
                  {id === "off"
                    ? "Full mix — vocals untouched"
                    : id === "on"
                      ? "Duck the centre vocal for live singing"
                      : "Partial duck, bass-safe"}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        <label className="mt-2 flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5">
          <Switch
            checked={preserveFormants}
            onCheckedChange={handleTogglePreserveFormants}
            aria-label="Preserve formants when transposing"
          />
          <span className="text-[11px]">Natural vocals</span>
        </label>
      </Section>

      {/* Equaliser */}
      <Section
        title="Equalizer"
        action={
          <Select
            value={activeScene}
            onValueChange={(id) => {
              const scene = MIX_SCENES.find((s) => s.id === id);
              if (scene) handleApplyScene(scene);
            }}
          >
            <SelectTrigger className="h-6 max-w-[112px] text-[10px]" aria-label="Mix scene">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {MIX_SCENES.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <div className="flex items-stretch gap-3 pt-2">
          <Knob
            size={62}
            label="Warmth"
            min={0}
            max={1}
            value={padWarmth}
            readout={`${Math.round(padWarmth * 100)}%`}
            onChange={handleSetPadWarmth}
            onReset={() => handleSetPadWarmth(0.55)}
            className="shrink-0 self-center"
          />

          {/* dB scale */}
          <div className="flex h-[112px] flex-col justify-between pb-7 pt-0.5">
            {[10, 0, -10].map((t) => (
              <span key={t} className="font-mono tabular text-[8px] text-muted-foreground">
                {t}
              </span>
            ))}
          </div>

          <div className="flex h-[112px] flex-1 justify-around">
            <Fader
              label="Low"
              min={-12}
              max={12}
              value={eqLow}
              readout={`${eqLow > 0 ? "+" : ""}${eqLow}`}
              onChange={(v) => updateEq(v, eqMid, eqHigh)}
              onReset={() => updateEq(0, eqMid, eqHigh)}
            />
            <Fader
              label="Mid"
              min={-12}
              max={12}
              value={eqMid}
              readout={`${eqMid > 0 ? "+" : ""}${eqMid}`}
              onChange={(v) => updateEq(eqLow, v, eqHigh)}
              onReset={() => updateEq(eqLow, 0, eqHigh)}
            />
            <Fader
              label="High"
              min={-12}
              max={12}
              value={eqHigh}
              readout={`${eqHigh > 0 ? "+" : ""}${eqHigh}`}
              onChange={(v) => updateEq(eqLow, eqMid, v)}
              onReset={() => updateEq(eqLow, eqMid, 0)}
            />
          </div>
        </div>

        <button
          className="text-muted-foreground hover:text-foreground mt-2 w-full rounded-md py-1 text-[10px]"
          onClick={() => updateEq(0, 0, 0)}
        >
          Reset to flat
        </button>
      </Section>

      <div className="flex items-center justify-between px-1 pb-1">
        <span className="etch-label">Master peak</span>
        <span className="font-mono tabular text-[10px] text-muted-foreground">
          {gainToDb(Math.max(telemetry.master_peak, 0.0001))}
        </span>
      </div>
    </aside>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-panel rounded-xl border border-border/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="etch-label">{title}</span>
        {action}
      </div>
      {children}
    </section>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-panel grid place-items-center rounded-xl border border-border/60 p-2.5">
      {children}
    </div>
  );
}

function ConnectionRow({
  Icon,
  name,
  detail,
  connected,
}: {
  Icon: typeof Headphones;
  name: string;
  detail?: string;
  connected: boolean;
}) {
  return (
    <div className="mt-2 flex items-center gap-2">
      <div
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-lg",
          connected ? "bg-primary/20 text-primary" : "bg-well text-muted-foreground",
        )}
      >
        <Icon className="size-3.5" strokeWidth={1.8} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11px]">{name}</div>
        {detail && (
          <div className="truncate font-mono tabular text-[9px] text-muted-foreground">
            {detail}
          </div>
        )}
      </div>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 text-[9px]",
          connected ? "text-online" : "text-muted-foreground",
        )}
      >
        <span
          className={cn(
            "size-1.5 rounded-full",
            connected ? "bg-online" : "bg-muted-foreground",
          )}
        />
        {connected ? "Connected" : "Idle"}
      </span>
    </div>
  );
}
