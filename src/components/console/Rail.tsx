import {
  AudioWaveform,
  FolderOpen,
  Layers,
  ListMusic,
  Settings,
  Sun,
  Moon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useConsole, type ViewId } from "@/state/console";

const NAV: { id: ViewId; label: string; Icon: typeof AudioWaveform }[] = [
  { id: "stage", label: "Stage", Icon: AudioWaveform },
  { id: "library", label: "Up Next queue", Icon: FolderOpen },
  { id: "mixer", label: "Layer mixer", Icon: Layers },
  { id: "setlist", label: "Setlist presets", Icon: ListMusic },
  { id: "settings", label: "Settings", Icon: Settings },
];

export function Rail() {
  const { view, setView, theme, setTheme, telemetry } = useConsole();

  return (
    <nav className="bg-rail flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-border py-3">
      {NAV.map(({ id, label, Icon }) => {
        const active = view === id;
        return (
          <Tooltip key={id}>
            <TooltipTrigger asChild>
              <button
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={() => setView(id)}
                className={cn(
                  "relative grid size-9 place-items-center rounded-lg transition-colors",
                  active
                    ? "bg-knob text-foreground"
                    : "text-muted-foreground hover:bg-knob/60 hover:text-foreground",
                )}
              >
                <Icon className="size-[17px]" strokeWidth={1.75} />
                {active && (
                  <span className="bg-primary absolute left-[-10px] h-4 w-[2px] rounded-r-full" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{label}</TooltipContent>
          </Tooltip>
        );
      })}

      <div className="flex-1" />

      <div className="flex flex-col items-center gap-2 pb-1">
        <span className="etch-label">Mode</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Toggle light and dark chassis"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="bg-well relative flex h-[18px] w-8 items-center rounded-full px-[2px] transition-colors"
            >
              {theme === "dark" ? (
                <Moon className="text-muted-foreground absolute left-[4px] size-2.5" />
              ) : (
                <Sun className="text-muted-foreground absolute right-[4px] size-2.5" />
              )}
              <span
                className={cn(
                  "bg-primary size-3.5 rounded-full transition-transform",
                  theme === "light" && "translate-x-[14px]",
                )}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">
            {theme === "dark" ? "Switch to light chassis" : "Switch to dark chassis"}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                "mt-1 grid size-8 place-items-center rounded-full border text-[10px] font-semibold transition-colors",
                telemetry.is_playing
                  ? "border-online/60 text-online"
                  : "border-border text-muted-foreground",
              )}
            >
              GS
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">
            {telemetry.is_playing ? "Transport running" : "Transport idle"}
          </TooltipContent>
        </Tooltip>
      </div>
    </nav>
  );
}
