import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { MIX_SCENES, useConsole } from "@/state/console";

/**
 * Scene selector laid out as a rail, so the five mixes read as positions along
 * a dynamic arc rather than five unrelated buttons — and so an in-flight
 * crossfade has somewhere visible to happen.
 */
export function SceneRail() {
  const { activeScene, handleApplyScene, sceneMorph, sceneFadeSecs, setSceneFadeSecs } =
    useConsole();

  const activeIdx = Math.max(
    0,
    MIX_SCENES.findIndex((s) => s.id === activeScene),
  );
  const fromIdx = sceneMorph
    ? MIX_SCENES.findIndex((s) => s.id === sceneMorph.fromId)
    : -1;
  const toIdx = sceneMorph
    ? MIX_SCENES.findIndex((s) => s.id === sceneMorph.toId)
    : activeIdx;

  // While morphing the puck travels between the two scenes; otherwise it rests.
  const puckIdx =
    sceneMorph && fromIdx >= 0
      ? fromIdx + (toIdx - fromIdx) * sceneMorph.progress
      : activeIdx;
  const puckPct = (puckIdx / Math.max(1, MIX_SCENES.length - 1)) * 100;

  const remaining = sceneMorph
    ? Math.max(0, sceneMorph.totalSecs * (1 - sceneMorph.progress))
    : 0;

  return (
    <section className="bg-panel rounded-xl border border-border/60 px-3 pb-2 pt-2.5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="etch-label">Mix scenes</span>
        <div className="flex items-center gap-2">
          <span className="etch-label">Fade</span>
          <Slider
            className="w-20"
            min={0.2}
            max={6}
            step={0.1}
            value={[sceneFadeSecs]}
            onValueChange={([v]) => setSceneFadeSecs(v)}
            aria-label="Scene crossfade length"
          />
          <span className="font-mono tabular w-8 text-right text-[10px] text-muted-foreground">
            {sceneFadeSecs.toFixed(1)}s
          </span>
        </div>
      </div>

      {/* Rail */}
      <div className="relative mx-2 h-1 rounded-full bg-well">
        {sceneMorph && fromIdx >= 0 && (
          <div
            className="absolute inset-y-0 rounded-full bg-primary/40"
            style={{
              left: `${(Math.min(fromIdx, toIdx) / Math.max(1, MIX_SCENES.length - 1)) * 100}%`,
              width: `${(Math.abs(toIdx - fromIdx) / Math.max(1, MIX_SCENES.length - 1)) * 100}%`,
            }}
          />
        )}
        <div
          className={cn(
            "bg-primary absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
            !sceneMorph && "transition-all duration-200",
          )}
          style={{ left: `${puckPct}%` }}
        />
      </div>

      {/* Scene stops */}
      <div className="mt-1.5 flex items-start justify-between">
        {MIX_SCENES.map((scene, i) => {
          const isActive = scene.id === activeScene;
          const isTarget = sceneMorph?.toId === scene.id;
          return (
            <button
              key={scene.id}
              onClick={() => handleApplyScene(scene)}
              style={{ flexBasis: `${100 / MIX_SCENES.length}%` }}
              className={cn(
                "group flex flex-col items-center gap-1 rounded-md px-1 py-1 transition-colors",
                i === 0 && "items-start",
                i === MIX_SCENES.length - 1 && "items-end",
              )}
            >
              <span
                className={cn(
                  "truncate text-[10px] font-medium transition-colors",
                  isActive || isTarget
                    ? "text-foreground"
                    : "text-muted-foreground group-hover:text-foreground",
                )}
              >
                {scene.name}
              </span>
              <span className="truncate text-[8px] leading-tight text-muted-foreground">
                {scene.desc}
              </span>
            </button>
          );
        })}
      </div>

      {/* Crossfade progress */}
      <div className="mt-1 flex h-3 items-center gap-2">
        {sceneMorph ? (
          <>
            <span className="etch-label shrink-0">Morphing</span>
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-well">
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${sceneMorph.progress * 100}%` }}
              />
            </div>
            <span className="font-mono tabular shrink-0 text-[9px] text-muted-foreground">
              {remaining.toFixed(1)}s
            </span>
          </>
        ) : (
          <span className="text-[9px] text-muted-foreground">
            {MIX_SCENES[activeIdx]?.name ?? "Custom"} — drag any fader to go off-scene
          </span>
        )}
      </div>
    </section>
  );
}
