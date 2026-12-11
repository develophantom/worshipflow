import { useEffect, useState, type FormEvent } from "react";
import { engineApi, formatTime, presetStore, type ClipMetadata, type LoopRegion, type SongSection } from "@/api/engine";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useConsole } from "@/state/console";

function matches(section: SongSection, region: LoopRegion | null) {
  return region !== null
    && Math.abs(region.a_sec - section.startSec) < 0.001
    && Math.abs(region.b_sec - section.endSec) < 0.001;
}

function regionFor(section: SongSection, enabled: boolean): LoopRegion {
  return { a_sec: section.startSec, b_sec: section.endSec, enabled };
}

export function SectionBar({ track }: { track: ClipMetadata }) {
  const { telemetry, loopRegion, updateLoop, flashStatus, loadingLayer } = useConsole();
  const [sections, setSections] = useState<SongSection[]>([]);
  const [ready, setReady] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftId, setDraftId] = useState("");
  const [name, setName] = useState("");
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState("0");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    presetStore.loadSections(track.path).then((saved) => {
      if (mounted) {
        setSections(saved);
        setReady(true);
      }
    }).catch((err) => {
      if (mounted) setError(`Could not load sections: ${err}`);
    });
    return () => { mounted = false; };
  }, [track.path]);

  const current = sections.find((section) =>
    telemetry.position_sec >= section.startSec - 0.0001
      && telemetry.position_sec < section.endSec
  );
  const queued = sections.find((section) => matches(section, telemetry.pending_section));
  const holding = current !== undefined && loopRegion.enabled && matches(current, loopRegion);
  const following = current && sections[sections.indexOf(current) + 1];
  const unavailable = loadingLayer === "groove" || !ready || saving;

  const cue = async (section: SongSection | null) => {
    try {
      await engineApi.cueSection(section ? regionFor(section, false) : null);
    } catch (err) {
      flashStatus(`Could not cue section: ${err}`);
    }
  };

  const toggleHold = async () => {
    if (!current) return;
    try {
      if (holding && following) await cue(following);
      else await updateLoop(regionFor(current, !holding));
    } catch (err) {
      flashStatus(`Could not change section hold: ${err}`);
    }
  };

  const useLoopBounds = () => {
    setStart(loopRegion.a_sec.toFixed(3));
    setEnd(Math.min(track.duration_sec, loopRegion.b_sec).toFixed(3));
  };

  const editSection = (id: string) => {
    setDraftId(id);
    setError("");
    const section = sections.find((item) => item.id === id);
    setName(section?.name ?? "");
    if (section) {
      setStart(String(section.startSec));
      setEnd(String(section.endSec));
    } else {
      useLoopBounds();
    }
  };

  const save = async (next: SongSection[]) => {
    setSaving(true);
    setError("");
    try {
      await presetStore.saveSections(track.path, next);
      setSections(next);
      if (queued?.id === draftId) await cue(null);
      editSection("");
      setEditing(false);
    } catch (err) {
      setError(`Could not save sections: ${err}`);
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !ready) return;
    const startSec = Number(start);
    const endSec = Math.min(Number(end), track.duration_sec);
    if (!name.trim() || start === "" || end === "" || !Number.isFinite(startSec)
      || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec + 0.05) {
      setError("Enter a name and a valid time range.");
      return;
    }
    const others = sections.filter((section) => section.id !== draftId);
    if (others.some((section) => startSec < section.endSec && endSec > section.startSec)) {
      setError("Sections must have separate time ranges.");
      return;
    }
    void save([...others, {
      id: draftId || crypto.randomUUID(),
      name: name.trim(),
      startSec,
      endSec,
    }].sort((a, b) => a.startSec - b.startSec));
  };

  return (
    <section data-native-tab aria-label="Song sections" className="bg-panel flex shrink-0 flex-col gap-1.5 rounded-xl border border-border/60 px-2.5 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-3 text-[11px]" aria-live="polite">
          <span className="min-w-0 truncate">
            <span className="mr-1 text-muted-foreground">Now</span>
            {current?.name ?? "—"}
          </span>
          <span className="min-w-0 truncate text-primary">
            <span className="mr-1 text-muted-foreground">Next</span>
            {queued?.name ?? "—"}
          </span>
        </div>
        {queued && <Button variant="ghost" size="xs" onClick={() => void cue(null)}>Cancel cue</Button>}
        {current && (
          <Button variant={holding ? "default" : "secondary"} size="xs" disabled={unavailable} onClick={toggleHold}>
            {holding ? (following ? "Cue exit" : "Release hold") : "Hold section"}
          </Button>
        )}
        <Button variant="secondary" size="xs" disabled={unavailable} aria-expanded={editing} onClick={() => {
          if (!editing) editSection("");
          setEditing(!editing);
        }}>
          {editing ? "Close editor" : sections.length ? "Edit sections" : "Add section"}
        </Button>
      </div>
      {sections.length > 0 && (
        <div className="flex gap-1 overflow-x-auto">
          {sections.map((section) => (
            <button
              type="button"
              key={section.id}
              disabled={unavailable}
              aria-current={current?.id === section.id ? "true" : undefined}
              onClick={() => editing ? editSection(section.id) : void cue(section)}
              title={`${formatTime(section.startSec)}–${formatTime(section.endSec)}`}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-[10px] focus-visible:outline focus-visible:outline-primary",
                queued?.id === section.id || (editing && draftId === section.id)
                  ? "border-primary bg-primary/15 text-primary"
                  : current?.id === section.id
                    ? "border-primary/50 bg-well"
                    : "border-border/60 bg-well text-muted-foreground hover:text-foreground",
              )}
            >
              {section.name}
              <span className="font-mono text-[9px] text-muted-foreground">{formatTime(section.startSec)}</span>
            </button>
          ))}
        </div>
      )}
      {editing && (
        <form onSubmit={saveDraft} className="flex flex-wrap items-end gap-1.5">
          <label className="min-w-24 flex-1 text-[10px] text-muted-foreground">
            Name
            <Input className="h-7" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder="Chorus" required />
          </label>
          <label className="w-[78px] text-[10px] text-muted-foreground">
            Start (sec)
            <Input className="h-7 font-mono" type="number" min={0} step="any" required value={start} onChange={(event) => setStart(event.target.value)} />
          </label>
          <label className="w-[78px] text-[10px] text-muted-foreground">
            End (sec)
            <Input className="h-7 font-mono" type="number" min={0} step="any" required value={end} onChange={(event) => setEnd(event.target.value)} />
          </label>
          <Button type="button" variant="secondary" size="xs" onClick={useLoopBounds}>Use A–B</Button>
          {draftId && (
            <>
              <Button type="button" variant="ghost" size="xs" onClick={() => editSection("")}>New</Button>
              <Button type="button" variant="ghost" size="xs" disabled={saving} onClick={() => void save(sections.filter((section) => section.id !== draftId))}>Delete</Button>
            </>
          )}
          <Button type="submit" size="xs" disabled={unavailable}>Save section</Button>
        </form>
      )}
      {error && <p role="alert" className="text-[10px] text-destructive">{error}</p>}
    </section>
  );
}
