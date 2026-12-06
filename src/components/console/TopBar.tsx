import {
  Download,
  FolderOpen,
  Hand,
  Loader2,
  Minus,
  MousePointer2,
  Music4,
  Plus,
  SkipBack,
  SkipForward,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

const ZOOM_STEPS = [1, 2, 4, 8, 16, 32];

export function TopBar() {
  const {
    tool,
    setTool,
    zoom,
    setZoom,
    handlePrevTrack,
    handleNextTrack,
    handleExportWav,
    isExporting,
    exportBitDepth,
    setExportBitDepth,
    handlePickTrack,
    loadingLayer,
    loadingTitle,
    queue,
  } = useConsole();

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
      <div className="bg-primary/15 text-primary grid size-7 place-items-center rounded-lg">
        <Music4 className="size-4" strokeWidth={2} />
      </div>

      <Separator orientation="vertical" className="mx-1 h-5" />

      {/* Tools */}
      <div className="bg-well flex items-center gap-0.5 rounded-lg p-0.5">
        {([
          { id: "select" as const, Icon: MousePointer2, label: "Select / scrub (click to seek, shift-drag for A–B)" },
          { id: "hand" as const, Icon: Hand, label: "Hand — drag to pan the timeline" },
        ]).map(({ id, Icon, label }) => (
          <Tooltip key={id}>
            <TooltipTrigger asChild>
              <button
                aria-label={label}
                onClick={() => setTool(id)}
                className={cn(
                  "grid size-7 place-items-center rounded-md transition-colors",
                  tool === id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" strokeWidth={1.9} />
              </button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        ))}
      </div>

      {/* Zoom */}
      <div className="bg-well flex items-center rounded-lg">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom out"
          disabled={zoom <= 1}
          onClick={() => setZoom(Math.max(1, zoom / 2))}
        >
          <Minus className="size-3.5" />
        </Button>
        <Select
          value={String(zoom)}
          onValueChange={(v) => setZoom(Number(v))}
        >
          <SelectTrigger className="h-7 w-[86px] border-0 bg-transparent font-mono tabular hover:bg-transparent">
            <SelectValue>{Math.round(zoom * 100)}%</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {ZOOM_STEPS.map((z) => (
              <SelectItem key={z} value={String(z)} className="font-mono tabular">
                {z * 100}%
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom in"
          disabled={zoom >= 32}
          onClick={() => setZoom(Math.min(32, zoom * 2))}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>

      <div className="flex-1" />

      {loadingLayer !== null && (
        <div
          role="status"
          className="bg-primary/15 text-primary flex items-center gap-1.5 rounded-full border border-primary/30 px-2.5 py-1 text-[10px] font-medium"
        >
          <Loader2 className="size-3 animate-spin" />
          <span className="max-w-[160px] truncate">
            Loading {loadingTitle ?? "track"}…
          </span>
        </div>
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous track"
            onClick={handlePrevTrack}
          >
            <SkipBack className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Previous track</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next track"
            disabled={queue.length === 0}
            onClick={handleNextTrack}
          >
            <SkipForward className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Next track</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open an audio file"
            disabled={loadingLayer !== null}
            onClick={() => handlePickTrack("groove")}
          >
            {loadingLayer !== null ? (
              <Loader2 className="size-3.5 animate-spin text-primary" />
            ) : (
              <FolderOpen className="size-3.5" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>Open an audio file</TooltipContent>
      </Tooltip>

      <Select
        value={String(exportBitDepth)}
        onValueChange={(v) => setExportBitDepth(Number(v) as 16 | 24)}
      >
        <SelectTrigger className="font-mono tabular" aria-label="Export bit depth">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="16">16-bit</SelectItem>
          <SelectItem value="24">24-bit</SelectItem>
        </SelectContent>
      </Select>

      <Button size="sm" disabled={isExporting} onClick={handleExportWav}>
        <Download className="size-3.5" />
        {isExporting ? "Exporting…" : "Export"}
      </Button>
    </header>
  );
}
