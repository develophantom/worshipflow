import { cn } from "@/lib/utils";

interface LevelMeterProps {
  level: number;
  segments?: number;
  orientation?: "horizontal" | "vertical";
  className?: string;
}

/** Segmented peak meter — green below -6 dBFS, amber approaching, red at clip. */
export function LevelMeter({
  level,
  segments = 14,
  orientation = "horizontal",
  className,
}: LevelMeterProps) {
  const lit = Math.round(Math.min(1, Math.max(0, level)) * segments);

  return (
    <div
      aria-hidden
      className={cn(
        "flex gap-[2px]",
        orientation === "horizontal"
          ? "h-1.5 w-full"
          : "h-full w-1.5 flex-col-reverse",
        className,
      )}
    >
      {Array.from({ length: segments }, (_, i) => {
        const on = i < lit;
        const hot = i >= segments - 2;
        const warm = i >= segments - 5;
        return (
          <div
            key={i}
            className={cn(
              "flex-1 rounded-[1px] transition-colors duration-75",
              !on && "bg-well",
              on && !warm && "bg-online",
              on && warm && !hot && "bg-warn",
              on && hot && "bg-destructive",
            )}
          />
        );
      })}
    </div>
  );
}
