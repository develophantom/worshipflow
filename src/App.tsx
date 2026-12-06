import { Loader2, Music4, Play } from "lucide-react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { Rail } from "@/components/console/Rail";
import { TopBar } from "@/components/console/TopBar";
import { RightRack } from "@/components/console/RightRack";
import { dropTargetLabel } from "@/lib/dragDrop";
import { ConsoleProvider, useConsole } from "@/state/console";
import { StageView } from "@/views/StageView";
import { LibraryView } from "@/views/LibraryView";
import { MixerView } from "@/views/MixerView";
import { SetlistView } from "@/views/SetlistView";
import { SettingsView } from "@/views/SettingsView";
import { cn } from "@/lib/utils";

function BeatLeds() {
  const { telemetry } = useConsole();
  const counting = telemetry.count_in_remaining_beats > 0;
  const live = telemetry.is_playing || counting;

  return (
    <div className="flex items-center gap-2">
      <div className="flex gap-1">
        {[0, 1, 2, 3].map((b) => (
          <span
            key={b}
            className={cn(
              "size-1.5 rounded-full transition-colors",
              live && telemetry.beat_index === b
                ? b === 0
                  ? "bg-destructive"
                  : "bg-primary"
                : "bg-knob",
            )}
          />
        ))}
      </div>
      <span className="font-mono tabular text-[10px] text-muted-foreground">
        {counting ? `IN ${telemetry.count_in_remaining_beats}` : `BAR ${telemetry.bar_count + 1}`}
      </span>
    </div>
  );
}

function StatusBar() {
  const {
    statusMsg,
    loadingLayer,
    computedLiveBpm,
    originalKeyLabel,
    transposedKeyLabel,
  } = useConsole();

  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-border px-3">
      <BeatLeds />
      <span className="flex min-w-0 items-center gap-1.5 truncate text-[10px] text-muted-foreground">
        {loadingLayer !== null && (
          <Loader2 className="text-primary size-3 shrink-0 animate-spin" />
        )}
        <span className="truncate">{statusMsg}</span>
      </span>
      <div className="flex-1" />
      <span className="font-mono tabular text-[10px] text-muted-foreground">
        {computedLiveBpm} BPM
      </span>
      <span className="font-mono tabular text-[10px] text-muted-foreground">
        {originalKeyLabel === transposedKeyLabel
          ? originalKeyLabel
          : `${originalKeyLabel}→${transposedKeyLabel}`}
      </span>
    </footer>
  );
}

function ActiveView() {
  const { view } = useConsole();
  switch (view) {
    case "library":
      return <LibraryView />;
    case "mixer":
      return <MixerView />;
    case "setlist":
      return <SetlistView />;
    case "settings":
      return <SettingsView />;
    default:
      return <StageView />;
  }
}

function DragLoopOverlay() {
  const { draggedLoop, dragPointer, activeDropTarget } = useConsole();
  if (!draggedLoop || !dragPointer) return null;

  const isActionTarget = activeDropTarget !== null;

  return (
    <div
      className="pointer-events-none fixed z-50"
      style={{
        left: Math.min(window.innerWidth - 230, dragPointer.x + 14),
        top: Math.min(window.innerHeight - 68, dragPointer.y + 14),
      }}
    >
      <div
        className={cn(
          "bg-popover/95 flex max-w-[220px] items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-2xl backdrop-blur",
          isActionTarget ? "border-primary ring-1 ring-primary/50" : "border-border",
        )}
      >
        <div
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-md",
            isActionTarget
              ? "bg-primary text-primary-foreground"
              : "bg-primary/15 text-primary",
          )}
        >
          {isActionTarget ? (
            <Play className="size-3 fill-current" />
          ) : (
            <Music4 className="size-3" />
          )}
        </div>
        <div className="min-w-0">
          <div className="truncate text-[11px] font-medium text-foreground">
            {draggedLoop.title}
          </div>
          <div
            className={cn(
              "truncate text-[9px]",
              isActionTarget ? "font-medium text-primary" : "text-muted-foreground",
            )}
          >
            {dropTargetLabel(activeDropTarget)}
          </div>
        </div>
      </div>
    </div>
  );
}

function Console() {
  return (
    // The console fills the OS window edge to edge — no desk inset, so the
    // app reads as the application chrome itself rather than a device mockup.
    <div className="bg-void flex h-full w-full min-w-0 items-stretch overflow-hidden">
      <Rail />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <ActiveView />
        <StatusBar />
      </div>
      <RightRack />
      <DragLoopOverlay />
    </div>
  );
}

export function App() {
  return (
    <ConsoleProvider>
      <TooltipProvider>
        <Console />
      </TooltipProvider>
    </ConsoleProvider>
  );
}

export default App;
