import { useMemo } from "react";

interface FadeCurveProps {
  /** Crossfade length in seconds — sets the x axis. */
  seconds: number;
  /** 0 = linear, 1 = fully equal-power. */
  shape: number;
  height?: number;
}

/** Preview of the gain envelope the engine applies during a scene crossfade. */
export function FadeCurve({ seconds, shape, height = 58 }: FadeCurveProps) {
  const { pathOut, pathIn } = useMemo(() => {
    const N = 48;
    const pts: { x: number; up: number; down: number }[] = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const eq = Math.sin((t * Math.PI) / 2);
      const up = (1 - shape) * t + shape * eq;
      pts.push({ x: t * 100, up, down: 1 - up });
    }
    const toPath = (key: "up" | "down") =>
      pts
        .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${(100 - p[key] * 100).toFixed(2)}`)
        .join(" ");
    return { pathOut: toPath("down"), pathIn: toPath("up") };
  }, [shape]);

  return (
    <div className="flex gap-1.5">
      <div className="flex flex-col justify-between py-px">
        {["1.0", "0.5", "0"].map((t) => (
          <span key={t} className="font-mono tabular text-[8px] text-muted-foreground">
            {t}
          </span>
        ))}
      </div>
      <div className="bg-well relative flex-1 overflow-hidden rounded-md" style={{ height }}>
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
        >
          {[25, 50, 75].map((y) => (
            <line
              key={y}
              x1="0"
              y1={y}
              x2="100"
              y2={y}
              stroke="hsl(var(--console-etch))"
              strokeWidth="0.6"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path
            d={pathOut}
            fill="none"
            stroke="hsl(var(--muted-foreground))"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={pathIn}
            fill="none"
            stroke="hsl(var(--primary))"
            strokeWidth="1.75"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span className="absolute bottom-0.5 right-1 font-mono tabular text-[8px] text-muted-foreground">
          {seconds.toFixed(1)}s
        </span>
      </div>
    </div>
  );
}
