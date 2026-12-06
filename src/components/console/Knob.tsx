import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

interface KnobProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  size?: number;
  label?: string;
  readout?: string;
  /** Draw the arc from the 12 o'clock centre instead of from the minimum. */
  bipolar?: boolean;
  disabled?: boolean;
  onChange: (value: number) => void;
  onReset?: () => void;
  className?: string;
}

const SWEEP = 270; // degrees of travel, centred on 12 o'clock
const START = -135;

export function Knob({
  value,
  min,
  max,
  step = 0.01,
  size = 76,
  label,
  readout,
  bipolar = false,
  disabled = false,
  onChange,
  onReset,
  className,
}: KnobProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef({ y: 0, value: 0 });

  const norm = Math.min(1, Math.max(0, (value - min) / (max - min || 1)));
  const angle = START + norm * SWEEP;

  const quantize = useCallback(
    (raw: number) => {
      const clamped = Math.min(max, Math.max(min, raw));
      const snapped = Math.round(clamped / step) * step;
      return Math.min(max, Math.max(min, Number(snapped.toFixed(6))));
    },
    [min, max, step],
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    dragRef.current = { y: e.clientY, value };
    setDragging(true);
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const delta = dragRef.current.y - e.clientY;
      const scale = e.shiftKey ? 600 : 180; // pixels for full travel
      onChange(quantize(dragRef.current.value + (delta / scale) * (max - min)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, max, min, onChange, quantize]);

  const handleWheel = (e: React.WheelEvent) => {
    if (disabled) return;
    const dir = e.deltaY > 0 ? -1 : 1;
    onChange(quantize(value + dir * (max - min) * 0.02));
  };

  // Arc geometry
  const r = size / 2 - 5;
  const c = size / 2;
  const polar = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(rad), c + r * Math.sin(rad)] as const;
  };
  const arcFrom = bipolar ? START + SWEEP / 2 : START;
  const [ax, ay] = polar(Math.min(arcFrom, angle));
  const [bx, by] = polar(Math.max(arcFrom, angle));
  const large = Math.abs(angle - arcFrom) > 180 ? 1 : 0;

  return (
    <div className={cn("flex flex-col items-center gap-1.5", className)}>
      <div
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        tabIndex={disabled ? -1 : 0}
        className={cn(
          "relative touch-none outline-none",
          disabled ? "cursor-not-allowed opacity-40" : "cursor-ns-resize",
          "focus-visible:ring-2 focus-visible:ring-ring rounded-full",
        )}
        style={{ width: size, height: size }}
        onPointerDown={handlePointerDown}
        onWheel={handleWheel}
        onDoubleClick={onReset}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") {
            e.preventDefault();
            onChange(quantize(value + (max - min) * 0.02));
          } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
            e.preventDefault();
            onChange(quantize(value - (max - min) * 0.02));
          }
        }}
      >
        <svg width={size} height={size} className="absolute inset-0">
          {/* travel track */}
          <path
            d={`M ${polar(START)[0]} ${polar(START)[1]} A ${r} ${r} 0 1 1 ${polar(START + SWEEP)[0]} ${polar(START + SWEEP)[1]}`}
            fill="none"
            stroke="hsl(var(--console-etch))"
            strokeWidth={2}
            strokeLinecap="round"
          />
          {/* value arc */}
          <path
            d={`M ${ax} ${ay} A ${r} ${r} 0 ${large} 1 ${bx} ${by}`}
            fill="none"
            stroke="hsl(var(--primary))"
            strokeWidth={2}
            strokeLinecap="round"
            opacity={Math.abs(angle - arcFrom) < 0.5 ? 0 : 1}
          />
        </svg>

        {/* knob body */}
        <div
          className="bg-knob knob-shadow absolute rounded-full"
          style={{ inset: 10 }}
        >
          <div
            className="absolute inset-0 transition-transform duration-75"
            style={{ transform: `rotate(${angle}deg)` }}
          >
            <div className="bg-foreground absolute left-1/2 top-[14%] h-[30%] w-[2px] -translate-x-1/2 rounded-full" />
          </div>
          <div className="bg-foreground/80 absolute left-1/2 top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full" />
        </div>
      </div>

      {(label || readout) && (
        <div className="flex flex-col items-center gap-0.5">
          {readout && (
            <span className="font-mono tabular text-[10px] text-foreground/80">
              {readout}
            </span>
          )}
          {label && <span className="etch-label">{label}</span>}
        </div>
      )}
    </div>
  );
}
