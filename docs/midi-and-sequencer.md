# MIDI & Step Sequencer — Development Plan

Status: **design only, nothing implemented**
Audience: whoever builds this next (assumes no prior MIDI experience)
Last updated: 2026-12-06

---

## 1. What this document covers

Two related features that are often confused for one:

| | Feature | What it gives you | Rough size |
|---|---|---|---|
| **A** | **MIDI input** — control surface | Drive the console you already built from a footswitch or pad controller | Small |
| **B** | **MIDI clock out** | Sync lighting desks / other players' gear to WorshipFlow's tempo | Small |
| **C** | **MIDI output** | Drive external synths from WorshipFlow | Medium, optional |
| **D** | **Step sequencer** | "Create your own loops" — program a percussion pattern in-app | Medium-large |

They are deliberately separated because **D does not need MIDI at all**, and shipping A first makes everything already in the app usable on stage.

---

## 2. MIDI in ninety seconds

MIDI is not audio. It carries no sound — only small event messages, typically 3 bytes, saying *what happened*, never *what it sounds like*. A MIDI cable from a keyboard says "note 60 pressed, fairly hard"; the receiving device decides what that means.

The handful of messages that matter here:

| Message | Bytes | Meaning for us |
|---|---|---|
| **Note On** | `0x9n`, note, velocity | A pad was hit / key pressed. `n` = channel 0–15. Velocity 0 means "off". |
| **Note Off** | `0x8n`, note, velocity | Released. |
| **Control Change (CC)** | `0xBn`, controller, value | A knob, fader, or footswitch moved. Value 0–127. |
| **Program Change** | `0xCn`, program | "Recall preset N" — a natural fit for scenes. |
| **Clock** | `0xF8` | Tempo tick. Sent **24 times per quarter note** (24 PPQN). |
| **Start / Stop / Continue** | `0xFA` / `0xFC` / `0xFB` | Transport control. |

Things worth internalising before writing code:

- **Values are 0–127.** A CC knob has 128 positions, which is coarse. For a filter sweep, map it non-linearly and smooth the result — we already have `SmoothedParam` for exactly this.
- **MIDI has no "absolute" knob position.** Most controllers send the knob's own position, so when you load a preset the physical knob and the on-screen value disagree. This is the *pickup / soft-takeover* problem; see §5.4.
- **Timing jitter is real.** USB MIDI typically lands within ~1–3 ms. Fine for "change scene". **Not** fine for playing tight drums — which is the main reason the sequencer (D) runs off our internal sample clock rather than off incoming MIDI notes.
- **MIDI is 7-bit and stateless.** There is no "what is the knob at right now?" query. You only learn a control's value when it moves.

---

## 3. What already exists (verified, with references)

This is the part that makes the work small. Everything below was read from the source, not assumed.

**The command channel** — `src-tauri/src/audio/types.rs`

`EngineCmd` is already a complete enum of every action the engine can perform: `Play`, `Seek`, `SetLayerVolume`, `ArmLayerBarSync`, `ApplyScene`, `TriggerOneShot`, `SetPadEnabled`, and the rest. Tauri commands push into it; nothing else is needed for MIDI to reach the engine.

**The engine handle** — `src-tauri/src/audio/engine.rs:943`

```rust
pub struct AudioEngineHandle {
    pub cmd_tx: Producer<EngineCmd>,        // rtrb — commands in
    pub gc_rx: Consumer<Arc<AudioClip>>,    // clips returned to be dropped off-thread
    pub telemetry_rx: Option<Output<Telemetry>>, // triple_buffer — state out
    pub sample_rate: u32,
    pub device_name: String,
    _stream: Option<cpal::Stream>,
}
```

Note `gc_rx`: the engine already hands `Arc`s back so they're dropped off the audio thread. The codebase takes real-time discipline seriously, and new work must match that standard — **no allocation, no locking, no I/O on the audio thread.**

**Bar-synced actions already work** — `engine.rs`

```rust
percussion_sync_pending: Option<bool>,
```

The arm-now-fire-on-the-downbeat pattern exists and is tested. MIDI triggers inherit it for free, which is the difference between a stage tool and a toy: a footswitch stomped slightly early still lands on the bar line.

**Polyphonic one-shot synthesis already works** — `src-tauri/src/audio/oneshot.rs`

```rust
pub struct OneShotPool { /* ... */ }
impl OneShotPool {
    pub fn trigger(&mut self, id: u8);
    pub fn render_frame(&mut self) -> (f32, f32);
}
```

This is the step sequencer's sound source, already written and already mixed per-frame.

**The metronome is the sequencer's precedent.** It is already a clock-driven event generator that synthesises a sound on beat boundaries, and it already has a regression test for the nastiest edge case (`mod.rs`: `metronome_clicks_cleanly_on_loop_wrap_without_double_trigger_on_padded_tail`). A step sequencer is a generalisation of it.

### 3.1 Two findings that change the design

**Finding 1 — `rtrb` is single-producer.** `cmd_tx` is an SPSC ring buffer. A MIDI thread cannot also push to it. Options in §5.2; the recommendation is a second dedicated ring.

**Finding 2 — the beat clock is *derived*, not free-running.** This is the important one. From `engine.rs:248`:

```rust
let pos_sec    = self.active_groove().position_sec();
let anchor_sec = self.active_groove().loop_anchor_sec();
let base_bpm   = self.effective_base_bpm() as f64;
let delta_beats = (pos_sec - anchor_sec) * (base_bpm / 60.0);
let phase = delta_beats.rem_euclid(4.0);
```

`beat_phase` is computed from the **groove deck's playback position**. There is no independent clock. Consequences:

- With no groove clip loaded, there is no beat.
- With the transport stopped, there is no beat.
- Therefore **you cannot currently program or audition a pattern standalone** — which is precisely what "create your own loops" means.

So the step sequencer has a hard prerequisite: a free-running internal clock (§7.1). Budget for it; do not discover it halfway through.

---

## 4. Architecture

```
┌────────────────┐   midir callback (OS MIDI thread)
│ MIDI hardware  │──────────────┐
└────────────────┘              ▼
                        ┌───────────────┐
                        │ MIDI router   │  binding map, learn mode,
                        │ (own thread)  │  CC smoothing, soft-takeover
                        └───────┬───────┘
                                │ MidiEvent (lock-free)
┌────────────────┐              ▼
│ Tauri commands │──► cmd_tx ──────► ┌──────────────────┐
└────────────────┘    (rtrb)  midi_tx│  AUDIO THREAD    │
                              (rtrb) │  drains both,    │──► cpal out
                                     │  renders frames  │
                                     └────────┬─────────┘
                                              │ triple_buffer
                                              ▼
                                        Telemetry → UI (30 Hz)
```

Principles, all of which the existing code already follows:

1. The audio thread never blocks, allocates, or locks.
2. MIDI parsing, binding lookup and smoothing happen on the **router thread**, not the audio thread. Only resolved commands cross the ring.
3. The MIDI path reuses `EngineCmd`. MIDI is a second *input* to the existing model, not a parallel feature.

---

## 5. Part A — MIDI input (control surface)

### 5.1 Dependency

```toml
# src-tauri/Cargo.toml
midir = "0.10"
```

`midir` wraps CoreMIDI on macOS, WinMM on Windows, ALSA on Linux. It gives a callback per incoming message with a microsecond timestamp.

> **Verify before relying on it:** whether Tauri's hardened runtime / code signing needs anything extra for CoreMIDI device access on macOS. CoreMIDI does *not* use the microphone entitlement, but this has not been tested here. Check early — it is cheap to test and expensive to discover at release.

### 5.2 Getting events to the audio thread

`cmd_tx` is SPSC, so the MIDI thread cannot share it. Three options:

| Option | Verdict |
|---|---|
| Lock the existing `Mutex<AudioEngineHandle>` from the MIDI thread | Works — the audio thread only *consumes* — but a slow Tauri command holding the lock would stall MIDI. Rejected. |
| Swap `rtrb` for an MPSC queue | Touches the hot path for everything. Rejected. |
| **Add a second SPSC ring just for MIDI** | **Recommended.** Lock-free, isolated, and lets MIDI events carry their own timestamp for quantisation. |

```rust
// engine.rs
pub struct AudioEngineHandle {
    pub cmd_tx: Producer<EngineCmd>,
    pub midi_tx: Producer<MidiEvent>,   // new
    // ...
}

pub struct MidiEvent {
    pub cmd: EngineCmd,
    pub quantize: Quantize,
}

pub enum Quantize { Immediate, NextBeat, NextBar }
```

The audio thread drains `midi_tx` in the same place it drains `cmd_tx`. `Immediate` events apply at once; quantised ones go into a small fixed-capacity pending array (**no `Vec`** — preallocate, e.g. 16 slots) and fire when `beat_phase` crosses the boundary.

### 5.3 Binding model

```rust
pub enum MidiTrigger {
    Note { channel: u8, note: u8 },
    Cc   { channel: u8, controller: u8 },
    ProgramChange { channel: u8, program: u8 },
}

pub enum MidiAction {
    TogglePlay,
    Stop,
    TriggerOneShot(u8),
    ApplyScene(usize),
    ArmPercussionBarSync,
    TogglePad,
    ToggleLoop,
    SetLayerVolume(LayerId),   // continuous — driven by CC value
    SetMasterVolume,
    SetLayerFilter(LayerId),
    TapTempo,
}

pub struct Binding {
    pub trigger: MidiTrigger,
    pub action: MidiAction,
    pub quantize: Quantize,
}
```

Sensible defaults, so a controller is useful before anyone configures anything:

- Notes 36–39 (the standard bottom row on most pad controllers) → one-shots A–D, `Immediate`
- Program Change 0–4 → the five mix scenes, `NextBar`
- CC 7 → master volume
- Sustain pedal (CC 64) → arm percussion bar-sync, `NextBar`

### 5.4 Soft-takeover (do not skip this)

When a scene recalls a layer to 40% but the physical fader is at 90%, the next nudge jumps the level 50% and it is audible through the PA. Standard fix: ignore an incoming CC until it **crosses** the current value, then attach.

```rust
enum Takeover { Waiting { approaching_from_above: bool }, Latched }
```

Make this per-binding and default it **on** for every continuous control. For a live tool this is not polish; it is the difference between usable and dangerous.

### 5.5 MIDI Learn

Flow: click a control in the UI → it enters learn mode → wiggle the hardware → the first message received binds. Fits the existing console aesthetic; a learning control should pulse.

New Tauri commands:

```
list_midi_inputs() -> Vec<MidiPortInfo>
set_midi_input(port_id: String)
start_midi_learn(action: MidiAction)
cancel_midi_learn()
clear_midi_binding(action: MidiAction)
list_midi_bindings() -> Vec<Binding>
```

Persist bindings with `tauri-plugin-store`, alongside the existing setlist and queue (see `src/api/engine.ts`, `presetStore`). Key them by **device name** so swapping controllers doesn't silently mis-map.

### 5.6 Telemetry additions

```rust
pub struct Telemetry {
    // ...
    pub midi_connected: bool,
    pub midi_activity: bool,       // pulse an indicator on recent traffic
    pub midi_learning: bool,
}
```

### 5.7 UI

A **MIDI** panel in Settings:

- Input device dropdown + connection status (matches the existing Connection rows in `RightRack.tsx`)
- Binding table: Action | Trigger | Quantize | Learn | Clear
- A live activity LED using the existing `LevelMeter` visual language

---

## 6. Part B — MIDI clock out

Cheap, and genuinely useful for churches syncing lighting or a second player.

- MIDI clock is **24 ticks per quarter note**. At 120 BPM that is 48 ticks/second.
- Ticks must be emitted from a timing source, not a sleep loop. Derive tick boundaries from `beat_phase` on the audio thread, push tick events out through a ring to a sender thread.
- Send `0xFA` Start on play, `0xFC` Stop on stop, `0xF8` per tick.

> **Do not attempt MIDI clock *in* (slaving WorshipFlow to external tempo) in this phase.** It means resampling the groove deck against a jittery external clock and is a project in itself.

---

## 7. Part D — Step sequencer

### 7.1 Prerequisite: a free-running clock

Per Finding 2, the beat clock currently only exists while a groove clip plays. Required change:

```rust
struct MasterClock {
    beat_phase: f64,     // 0.0..4.0
    bar_count: u32,
    bpm: f64,
    source: ClockSource,
}

enum ClockSource {
    /// Current behaviour: phase derived from the groove deck position.
    GrooveDeck,
    /// Free-running: phase advances by sample_rate/bpm every frame.
    Internal,
}
```

Rules:

- A groove clip is loaded **and** playing → `GrooveDeck` (preserves today's behaviour exactly).
- Otherwise → `Internal`, advancing from `base_bpm`.
- Switching sources must not jump the phase — carry it across.

This is the riskiest part of the whole plan because it touches existing, tested timing behaviour. Do it as **its own milestone with its own tests**, before any sequencer work. Every existing test in `audio/mod.rs` must still pass unchanged.

### 7.2 Where the sequencer lives

**Make it an alternative source for Layer 2 (Percussion Lift).** Today Layer 2 is a `Deck` playing an audio clip. Give it a choice:

```rust
enum PercussionSource {
    Clip(Deck),
    Pattern(StepSequencer),
}
```

This inherits, for free:

- The layer strip — volume, LPF, shimmer send (`LayerStrip`)
- Bar-sync in/out (`percussion_sync_pending`)
- Scene control (scenes already address layer 2's volume/filter/send)
- Mute, solo, and metering in the mixer UI you already have

A new fourth layer would duplicate all of it. Strongly prefer the source swap.

### 7.3 Data model

```rust
pub const MAX_STEPS: usize = 32;
pub const NUM_VOICES: usize = 8;

#[derive(Clone, Copy)]
pub struct Step {
    pub on: bool,
    pub velocity: u8,   // 0..127
    pub accent: bool,
}

pub struct Pattern {
    pub steps_per_bar: u8,          // 16 = sixteenth notes
    pub length_steps: u8,           // 1..=MAX_STEPS
    pub swing: f32,                 // 0.0..=0.75, delays odd steps
    pub grid: [[Step; MAX_STEPS]; NUM_VOICES],
}
```

Fixed-size arrays, `Copy` where possible — no allocation on the audio thread. A whole pattern is a few hundred bytes, so it can be sent through the command ring by value.

### 7.4 Firing steps

Mirror the metronome. Each frame:

1. Compute `step_pos = beat_phase / 4.0 * steps_per_bar * (length_steps / steps_per_bar)`.
2. Detect a crossing into a new step index (the metronome's `last_beat_index` guard is the pattern to copy — it exists specifically to prevent double-triggering on loop wrap).
3. For each voice with `step.on`, call `OneShotPool::trigger(voice_id)` scaled by velocity.

Swing: delay odd-numbered steps by `swing * (step_duration / 2)`.

**Reuse the existing `metronome_clicks_cleanly_on_loop_wrap...` test as the template** for the sequencer's own loop-wrap test. That bug class will recur.

### 7.5 Voices

Start with synthesis, not samples — `oneshot.rs` already proves the approach and it keeps the app dependency-free and small:

| Voice | Synthesis |
|---|---|
| Kick | Sine with fast pitch envelope (~120 Hz → 45 Hz) + click transient |
| Snare | Filtered noise burst + tuned body tone |
| Closed hat | HP-filtered noise, very short decay |
| Open hat | Same, longer decay, choked by closed hat |
| Rim / clap | Short noise bursts, slight stagger |
| Tom ×2 | Sine with slower pitch envelope |
| Shaker | Band-passed noise, soft attack |

Sample loading can come later; the architecture does not change.

### 7.6 Commands and telemetry

```rust
// EngineCmd additions
SetPercussionSource { source: PercussionSourceKind },
LoadPattern(Box<Pattern>),
SetPatternStep { voice: u8, step: u8, value: Step },
SetPatternSwing(f32),
SetPatternLength(u8),
ClearPattern,
```

```rust
// Telemetry additions
pub current_step: u8,        // drives the playhead in the step grid
pub pattern_active: bool,
```

### 7.7 Offline export

`ExportRequest` renders offline and **must** include the pattern, or exported WAVs will silently omit the drums the user programmed. Add:

```rust
pub percussion_pattern: Option<Pattern>,
```

Easy to forget; it is a data-loss bug from the user's point of view.

### 7.8 UI

A drum-machine panel, **not** a piano roll — it must speak the same language as the rest of the console:

```
        1 e + a 2 e + a 3 e + a 4 e + a
KICK   [█][ ][ ][ ][█][ ][ ][ ][█][ ][ ][ ][█][ ][ ][ ]
SNARE  [ ][ ][ ][ ][█][ ][ ][ ][ ][ ][ ][ ][█][ ][ ][ ]
HAT    [█][ ][█][ ][█][ ][█][ ][█][ ][█][ ][█][ ][█][ ]
                     ▲ playhead
  LENGTH 16   SWING ◓ 12%   [ CLEAR ]  [ BAR-SYNC IN ]
```

- Reuse `Knob` for swing, the existing step/segment visual language for the grid
- Playhead driven by `telemetry.current_step`
- Velocity/accent via right-click or shift-click, so the common case stays one click
- Lives in `MixerView` as Layer 2's source, with a Clip / Pattern toggle

---

## 8. Milestones

Each is independently shippable and independently revertable.

| # | Milestone | Depends on | Risk |
|---|---|---|---|
| 1 | `midir` dependency, device enumeration, log incoming messages | — | Low |
| 2 | Second SPSC ring + `MidiEvent`, audio thread drains it | 1 | Low |
| 3 | Fixed default bindings (pads → one-shots, PC → scenes) | 2 | Low |
| 4 | MIDI Learn, persistence, settings UI | 3 | Low |
| 5 | Soft-takeover for continuous controls | 4 | Medium |
| 6 | MIDI clock out + transport | 2 | Low |
| 7 | **Free-running `MasterClock`** | — | **High — touches tested timing** |
| 8 | `StepSequencer` + drum voices, Layer 2 source swap | 7 | Medium |
| 9 | Step grid UI | 8 | Low |
| 10 | Pattern in offline export | 8 | Low |
| 11 | MIDI out to external synths | 6 | Medium, optional |

Recommended order: **1 → 2 → 3 → 4 → 5 → 6**, ship and use it live, then reassess whether 7–10 are still wanted. Milestones 1–6 make everything already built usable on stage; 7–10 add a new capability with meaningfully more risk.

---

## 9. Testing

The engine has real tests in `audio/mod.rs` — match that bar.

- **Clock refactor (milestone 7):** every existing timing test must pass unchanged. Add tests for phase continuity when switching `ClockSource`, and for no clip loaded.
- **Sequencer:** loop-wrap double-trigger (copy the metronome test), swing accuracy, step firing at pattern boundaries, tempo changes mid-pattern.
- **MIDI routing:** bindings resolve to the right `EngineCmd`; quantised events fire on the bar, not on receipt.
- **Soft-takeover:** crossing from above and from below both latch; no jump before latching.
- **Real-time safety:** assert no allocation on the audio thread for the new paths. The existing `gc_rx` pattern shows the standard to hold.

---

## 10. Risks and open questions

**Risks**

1. **The clock refactor (milestone 7) is the real risk.** It changes behaviour that currently works and is tested. It is isolated as its own milestone for exactly this reason.
2. **CoreMIDI access under Tauri's hardened runtime is unverified.** Test in milestone 1, not at release.
3. **Scope creep toward a DAW.** The step grid must stay a drum-machine panel. A piano roll, automation lanes, or multi-pattern song mode would pull this product away from live performance, where it is strong, and into competition with Ableton, where it is not.
4. **`midir` adds a thread and a dependency** to a currently clean single-engine design.

**Open questions for the product owner**

1. **MIDI out (part C) — is it actually wanted?** It was raised but never decided. It is a real feature with its own design, not a bolt-on.
2. **Should the sequencer replace Layer 2's clip, or should there be a fourth layer?** This plan strongly recommends replacing, but it is a product call.
3. **Samples or synthesis for drum voices?** Plan assumes synthesis to start.
4. **Does the free-running clock change what happens with no track loaded?** Today the app is inert without a groove clip. A free-running clock means the metronome and pattern could run standalone — probably desirable, but it is a behaviour change worth confirming.

---

## 11. Glossary

| Term | Meaning |
|---|---|
| **CC** | Control Change — a MIDI knob/fader/switch message, value 0–127 |
| **PPQN** | Pulses Per Quarter Note; MIDI clock is fixed at 24 |
| **Soft-takeover / pickup** | Ignoring a physical control until it crosses the current value, to avoid jumps |
| **SPSC** | Single-producer single-consumer queue; what `rtrb` provides |
| **Quantize** | Delay an action to the next musical boundary (beat or bar) |
| **Swing** | Delaying every other step to create a shuffled feel |
| **Step** | One cell of the pattern grid; 16 steps per bar = sixteenth notes |
| **Voice** | One drum sound (kick, snare…); also one simultaneous note in a polyphonic pool |
| **Choke** | One voice cutting another off — e.g. a closed hat silencing an open hat |
