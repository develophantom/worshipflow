import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";

interface FaderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  label: string;
  readout?: string;
  onChange: (value: number) => void;
  onReset?: () => void;
  className?: string;
}

/** Vertical channel fader with an engraved label underneath. */
export function Fader({
  value,
  min,
  max,
  step = 0.5,
  label,
  readout,
  onChange,
  onReset,
  className,
}: FaderProps) {
  return (
    <div className={cn("flex h-full flex-col items-center gap-2", className)}>
      <div className="flex min-h-[40px] w-4 flex-1 justify-center" onDoubleClick={onReset}>
        <Slider
          orientation="vertical"
          value={[value]}
          min={min}
          max={max}
          step={step}
          onValueChange={([v]) => onChange(v)}
          aria-label={label}
        />
      </div>
      {readout && (
        <span className="font-mono tabular text-[9px] text-muted-foreground">
          {readout}
        </span>
      )}
      <span className="etch-label">{label}</span>
    </div>
  );
}
