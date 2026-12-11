import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { MidiPanel } from "@/components/console/MidiPanel";
import { type ClickRouting } from "@/api/engine";
import { useConsole } from "@/state/console";
import { ViewShell } from "@/views/LibraryView";

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"],
  ["Tab", "Switch between queued Loop Slot 1 ↔ Slot 2"],
  ["← / →", "Nudge ±5 seconds"],
  ["[ / ]", "Drop loop point A / B"],
  ["L", "Toggle the A–B loop"],
  ["P", "Toggle the ambient pad"],
  ["B", "Arm the bar-sync percussion lift"],
  ["T", "Tap four beats to set the Stage tempo"],
  ["1 – 4", "Fire one-shot FX pads"],
  ["Shift-drag", "Draw an A–B region on the waveform"],
  ["⌘/Ctrl-scroll", "Zoom the waveform at the cursor"],
];

export function SettingsView() {
  const {
    engineInfo,
    outputDevices,
    diskCacheStats,
    handleClearDiskCache,
    switchingDevice,
    handleRefreshDevices,
    handleSelectOutputDevice,
    baseBpm,
    handleSetBaseBpm,
    handleTapBaseBpm,
    autoResetOnLoad,
    setAutoResetOnLoad,
    metroEnabled,
    metroVol,
    countInBars,
    clickRouting,
    handleClickRouting,
    handleTestClick,
    powerOn,
    updateMetronome,
    preserveFormants,
    handleTogglePreserveFormants,
    grooveFollowKey,
    handleToggleGrooveFollowKey,
    theme,
    setTheme,
  } = useConsole();
  const channels = engineInfo?.output_channels ?? 0;
  const requiredChannels = clickRouting === "aux" ? 3 : clickRouting === "split" ? 2 : 1;

  return (
    <ViewShell title="Settings" subtitle="Engine, click track and stage behaviour">
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto">
        <div className="bg-panel flex flex-col gap-3 rounded-xl border border-border/60 p-3">
          <span className="etch-label">Audio engine</span>
          <SettingRow
            label="Output device"
            hint="Switch headphones, audio interface or PA live without restarting"
          >
            <div className="flex items-center gap-1">
              <Select
                value={engineInfo?.device_name ?? ""}
                disabled={switchingDevice || outputDevices.length === 0}
                onValueChange={handleSelectOutputDevice}
              >
                <SelectTrigger className="w-[170px] text-[11px]" aria-label="Audio output device">
                  <SelectValue placeholder={engineInfo?.device_name ?? "Default output"} />
                </SelectTrigger>
                <SelectContent align="end">
                  {outputDevices.map((name) => (
                    <SelectItem key={name} value={name} className="text-[11px]">
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="secondary"
                size="icon-sm"
                onClick={handleRefreshDevices}
                disabled={switchingDevice}
                aria-label="Refresh audio output devices"
                title="Rescan connected audio interfaces & headphones"
              >
                <RefreshCw className={`size-3.5 ${switchingDevice ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </SettingRow>
          <Readout
            label="Sample rate"
            value={engineInfo ? `${engineInfo.sample_rate.toLocaleString()} Hz` : "—"}
          />
          <Separator />
          <SettingRow
            label="Base BPM"
            hint="Overrides the detected tempo used by the master clock"
          >
            <div className="flex items-center gap-1">
              <Input
                type="number"
                className="w-16 font-mono tabular"
                min={40}
                max={220}
                value={baseBpm}
                onChange={(e) => {
                  const bpm = Number(e.target.value);
                  if (Number.isFinite(bpm) && bpm >= 40 && bpm <= 220) handleSetBaseBpm(bpm);
                }}
              />
              <Button variant="secondary" size="xs" className="font-mono" onClick={() => handleSetBaseBpm(baseBpm / 2)}>
                ÷2
              </Button>
              <Button variant="secondary" size="xs" className="font-mono" onClick={() => handleSetBaseBpm(baseBpm * 2)}>
                ×2
              </Button>
              <Button variant="secondary" size="xs" onClick={handleTapBaseBpm} title="Tap to calibrate the source BPM">
                Calibrate
              </Button>
            </div>
          </SettingRow>
          <SettingRow
            label="Auto-reset Tempo & Pitch"
            hint="Resets speed and pitch on load. A tapped tempo stays active until reset."
          >
            <Switch
              checked={autoResetOnLoad}
              onCheckedChange={setAutoResetOnLoad}
            />
          </SettingRow>
          <SettingRow
            label="Preserve formants"
            hint="Keeps vocal character natural when transposing"
          >
            <Switch
              checked={preserveFormants}
              onCheckedChange={handleTogglePreserveFormants}
            />
          </SettingRow>
          <SettingRow
            label="Groove pitch lock"
            hint="Off keeps drums at original pitch when transposing"
          >
            <Switch
              checked={grooveFollowKey}
              onCheckedChange={handleToggleGrooveFollowKey}
            />
          </SettingRow>
          <SettingRow
            label="Audio disk cache"
            hint="Caches decoded PCM, BPM, key & waveform on SSD so tracks open instantly next time"
          >
            <div className="flex items-center gap-2">
              <span className="font-mono tabular text-[10px] text-muted-foreground">
                {diskCacheStats
                  ? `${diskCacheStats.files} file${diskCacheStats.files === 1 ? "" : "s"} • ${(diskCacheStats.total_bytes / (1024 * 1024)).toFixed(0)} MB`
                  : "0 files"}
              </span>
              <Button
                variant="secondary"
                size="xs"
                disabled={!diskCacheStats || diskCacheStats.files === 0}
                onClick={handleClearDiskCache}
              >
                Clear
              </Button>
            </div>
          </SettingRow>
          <SettingRow label="Light chassis" hint="Flip the console to a light finish">
            <Switch
              checked={theme === "light"}
              onCheckedChange={(on) => setTheme(on ? "light" : "dark")}
            />
          </SettingRow>
        </div>

        <div className="flex flex-col gap-2">
          <div className="bg-panel flex flex-col gap-3 rounded-xl border border-border/60 p-3">
            <span className="etch-label">Click track</span>
            <SettingRow label="Click output" hint={
              channels < requiredChannels
                ? `Click muted. This route needs ${requiredChannels} output channels.`
                : clickRouting === "aux"
                  ? "House on 1–2, click and count-in on 3"
                  : clickRouting === "split"
                    ? "House on the left, click and count-in on the right"
                    : "Click and count-in share the house mix"
            }>
              <div className="flex items-center gap-1.5">
                <Select value={clickRouting} onValueChange={(route) => void handleClickRouting(route as ClickRouting)}>
                  <SelectTrigger className="h-7 w-[132px] text-[11px]" aria-label="Click output">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="main">Main mix</SelectItem>
                    <SelectItem value="split" disabled={channels < 2}>Split left / right</SelectItem>
                    <SelectItem value="aux" disabled={channels < 3}>Output 3</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={channels < requiredChannels || !powerOn || metroVol === 0}
                  onClick={handleTestClick}
                >
                  Test click
                </Button>
              </div>
            </SettingRow>
            <SettingRow label="Metronome" hint="Audible click on every beat">
              <Switch
                checked={metroEnabled}
                onCheckedChange={(on) => updateMetronome(on, metroVol, countInBars)}
              />
            </SettingRow>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between">
                <span className="etch-label">Click level</span>
                <span className="font-mono tabular text-[10px]">
                  {Math.round(metroVol * 100)}%
                </span>
              </div>
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={[metroVol]}
                onValueChange={([v]) => updateMetronome(metroEnabled, v, countInBars)}
                aria-label="Click level"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between">
                <span className="etch-label">Count-in bars</span>
                <span className="font-mono tabular text-[10px]">{countInBars}</span>
              </div>
              <Slider
                min={1}
                max={4}
                step={1}
                value={[countInBars]}
                onValueChange={([v]) => updateMetronome(metroEnabled, metroVol, v)}
                aria-label="Count-in bars"
              />
            </div>
          </div>

          <MidiPanel />

          <div className="bg-panel flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-xl border border-border/60 p-3">
            <span className="etch-label">Stage shortcuts</span>
            <dl className="flex flex-col gap-1">
              {SHORTCUTS.map(([key, desc]) => (
                <div key={key} className="flex items-center justify-between gap-3">
                  <dt className="bg-well font-mono tabular shrink-0 rounded px-1.5 py-0.5 text-[10px]">
                    {key}
                  </dt>
                  <dd className="truncate text-[11px] text-muted-foreground">{desc}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </ViewShell>
  );
}

function Readout({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="etch-label">{label}</span>
      <span className="truncate font-mono tabular text-[11px]">{value}</span>
    </div>
  );
}

function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-[11px]">{label}</div>
        <div className="text-[10px] leading-tight text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  );
}
