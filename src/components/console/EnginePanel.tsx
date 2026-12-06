import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useConsole } from "@/state/console";

export function EnginePanel() {
  const {
    tempoPercent,
    handleSetTempoPercent,
    handleSetTargetBpm,
    handleResetTempo,
    handleSetBaseBpm,
    handleTapBpm,
    countInBars,
    metroEnabled,
    metroVol,
    updateMetronome,
    baseBpm,
    computedLiveBpm,
  } = useConsole();

  return (
    <div className="bg-panel flex w-[238px] shrink-0 flex-col gap-2 rounded-xl border border-border/60 p-2.5">
      {/* Continuous Tempo Control + Reset */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-1">
          <span className="etch-label">
            Tempo <strong className="font-mono tabular text-foreground">{tempoPercent.toFixed(1)}%</strong>
          </span>
          <Button
            variant="ghost"
            size="xs"
            className="h-5 px-1.5 text-[10px]"
            disabled={Math.abs(tempoPercent - 100) < 0.05}
            onClick={handleResetTempo}
          >
            Reset
          </Button>
        </div>
        <Slider
          min={50}
          max={150}
          step={0.5}
          value={[tempoPercent]}
          onValueChange={([v]) => handleSetTempoPercent(v)}
          aria-label="Playback speed percent"
        />
      </div>

      {/* Direct Target BPM Nudge & Entry */}
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="xs"
          className="h-6 px-1.5 font-mono text-[10px]"
          onClick={() => handleSetTargetBpm(computedLiveBpm - 1)}
          title="Decrease target BPM by 1"
        >
          −1
        </Button>
        <Input
          type="number"
          className="h-6 flex-1 px-1.5 text-center font-mono tabular text-[11px]"
          min={Math.round(baseBpm * 0.5)}
          max={Math.round(baseBpm * 1.5)}
          value={computedLiveBpm}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 30 && v <= 240) handleSetTargetBpm(v);
          }}
          aria-label="Target BPM"
          title="Type an exact target BPM (e.g. 110)"
        />
        <Button
          variant="secondary"
          size="xs"
          className="h-6 px-1.5 font-mono text-[10px]"
          onClick={() => handleSetTargetBpm(computedLiveBpm + 1)}
          title="Increase target BPM by 1"
        >
          +1
        </Button>
        <Button
          variant="secondary"
          size="xs"
          className="h-6 px-1.5 text-[10px]"
          onClick={handleTapBpm}
          title="Tap repeatedly to calibrate original BPM"
        >
          Tap
        </Button>
      </div>

      {/* Original BPM calibration (half / double time) */}
      <div className="flex items-center justify-between gap-1">
        <span className="etch-label">Orig BPM</span>
        <div className="flex items-center gap-1">
          <span className="font-mono tabular text-[10px] text-muted-foreground">{baseBpm}</span>
          <Button
            variant="secondary"
            size="xs"
            className="h-5 px-1.5 font-mono text-[10px]"
            onClick={() => handleSetBaseBpm(baseBpm / 2)}
            title="Half-time original BPM (÷2)"
          >
            ÷2
          </Button>
          <Button
            variant="secondary"
            size="xs"
            className="h-5 px-1.5 font-mono text-[10px]"
            onClick={() => handleSetBaseBpm(baseBpm * 2)}
            title="Double-time original BPM (×2)"
          >
            ×2
          </Button>
        </div>
      </div>

      <Row label="Count-in">
        <Select
          value={String(countInBars)}
          onValueChange={(v) => updateMetronome(metroEnabled, metroVol, Number(v))}
        >
          <SelectTrigger className="h-6 w-[84px] font-mono tabular text-[10px]">
            <SelectValue>
              {countInBars} bar{countInBars > 1 ? "s" : ""}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            {[1, 2, 4].map((b) => (
              <SelectItem key={b} value={String(b)}>
                {b} bar{b > 1 ? "s" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>

      <Row label="Click track">
        <Switch
          checked={metroEnabled}
          onCheckedChange={(on) => updateMetronome(on, metroVol, countInBars)}
          aria-label="Metronome"
        />
      </Row>

      <div className="bg-well mt-auto flex items-center justify-between rounded-md px-2 py-1">
        <span className="etch-label">Live BPM</span>
        <span className="font-mono tabular text-[11px]">
          {Math.abs(tempoPercent - 100) < 0.05
            ? `${computedLiveBpm}`
            : `${baseBpm}→${computedLiveBpm}`}
          <span className="ml-1 text-[9px] text-muted-foreground">BPM</span>
        </span>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="etch-label">{label}</span>
      {children}
    </div>
  );
}
