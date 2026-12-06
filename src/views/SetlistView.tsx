import { Save, X } from "lucide-react";

import { formatKeyName } from "@/api/engine";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";
import { EmptyState, ViewShell } from "@/views/LibraryView";

export function SetlistView() {
  const {
    setlist,
    activeSetlistId,
    newSongName,
    setNewSongName,
    handleSaveToSetlist,
    handleRecallSetlist,
    handleDeleteSetlist,
  } = useConsole();

  return (
    <ViewShell
      title="Setlist presets"
      subtitle="Key, tempo, pitch and A–B markers saved for instant recall mid-set"
      actions={
        <div className="flex gap-1.5">
          <Input
            className="w-48"
            placeholder="Preset name…"
            value={newSongName}
            onChange={(e) => setNewSongName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSaveToSetlist();
            }}
          />
          <Button size="sm" onClick={handleSaveToSetlist}>
            <Save className="size-3.5" /> Save current
          </Button>
        </div>
      }
    >
      {setlist.length === 0 ? (
        <EmptyState
          title="No presets saved"
          body="Dial in a song — key, tempo, pitch, loop points — then save it here so you can recall the exact setup on stage."
        />
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="grid grid-cols-2 gap-1.5 pr-2">
            {setlist.map((item) => (
              <div
                key={item.id}
                onClick={() => handleRecallSetlist(item)}
                className={cn(
                  "group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 transition-colors",
                  activeSetlistId === item.id
                    ? "bg-primary/15 ring-1 ring-primary/40"
                    : "bg-panel hover:bg-knob/60",
                )}
              >
                <div className="min-w-0">
                  <div className="truncate text-xs">{item.name}</div>
                  <div className="font-mono tabular text-[10px] text-muted-foreground">
                    {formatKeyName(item.keyMidi, item.isMinor)} •{" "}
                    {Math.round(item.baseBpm * (item.tempoPercent / 100))} BPM (
                    {item.tempoPercent}%)
                    {item.loopRegion.enabled ? " • A–B" : ""}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${item.name}`}
                  className="opacity-0 transition-opacity group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteSetlist(item.id);
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </ScrollArea>
      )}
    </ViewShell>
  );
}
