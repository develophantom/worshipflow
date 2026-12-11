//! MIDI input — control surface for the live console.
//!
//! Design notes:
//!
//! * Bindings are resolved **in Rust**, on the MIDI callback thread, and pushed
//!   straight into the existing `EngineCmd` ring. Routing through the webview
//!   would add IPC latency to every pad hit.
//! * The engine's command producer is `rtrb` (single-producer), so the MIDI
//!   thread shares it behind the same `Mutex<AudioEngineHandle>` the Tauri
//!   commands use. That is safe here because no command handler holds that
//!   lock across slow work — decoding happens before the lock is taken — so a
//!   lock is only ever held for a drain-and-push.
//! * Continuous controls use soft-takeover: an incoming CC is ignored until it
//!   crosses the value the control already has, so recalling a scene and then
//!   nudging a fader cannot jump the level through the PA.

use midir::{MidiInput, MidiInputConnection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::audio::types::{EngineCmd, LayerId};

/// What a piece of hardware sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MidiTrigger {
    Note { channel: u8, note: u8 },
    Cc { channel: u8, controller: u8 },
    ProgramChange { channel: u8, program: u8 },
}

impl MidiTrigger {
    pub fn label(&self) -> String {
        match self {
            MidiTrigger::Note { channel, note } => format!("Note {note} · ch{}", channel + 1),
            MidiTrigger::Cc {
                channel,
                controller,
            } => format!("CC {controller} · ch{}", channel + 1),
            MidiTrigger::ProgramChange { channel, program } => {
                format!("PC {program} · ch{}", channel + 1)
            }
        }
    }

    #[inline]
    fn is_continuous(&self) -> bool {
        matches!(self, MidiTrigger::Cc { .. })
    }
}

/// What the console should do about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MidiAction {
    TogglePlay,
    TapTempo,
    Stop,
    TriggerOneShot { id: u8 },
    ApplyScene { index: u8 },
    ArmPercussionBarSync,
    TogglePad,
    TriggerCountIn,
    SetMasterVolume,
    SetLayerVolume { layer: LayerId },
    SetLayerFilter { layer: LayerId },
    /// Play one of the step sequencer's drum voices by hand.
    TriggerDrum { voice: u8 },
    /// Arm or disarm step-record.
    TogglePatternRecord,
}

impl MidiAction {
    /// Continuous actions are driven by a CC value; the rest are triggers.
    #[inline]
    pub fn is_continuous(&self) -> bool {
        matches!(
            self,
            MidiAction::SetMasterVolume
                | MidiAction::SetLayerVolume { .. }
                | MidiAction::SetLayerFilter { .. }
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Binding {
    pub trigger: MidiTrigger,
    pub action: MidiAction,
}

#[derive(Debug, Clone, Serialize)]
pub struct MidiPortInfo {
    pub id: String,
    pub name: String,
}

/// Pushed to the frontend so the UI can show activity and complete a Learn.
#[derive(Debug, Clone, Serialize)]
pub struct MidiFeedback {
    pub trigger: MidiTrigger,
    pub label: String,
    pub value: u8,
    /// True when this message was captured to satisfy a pending Learn.
    pub learned: bool,
    pub tap_timestamp_us: Option<u64>,
    pub error: Option<String>,
}

/// Soft-takeover state for one continuous control.
#[derive(Debug, Clone, Copy)]
enum Takeover {
    /// Waiting for the incoming CC to cross the control's current value.
    Waiting { current: f32 },
    Latched,
}

#[derive(Default)]
pub struct MidiState {
    pub bindings: Vec<Binding>,
    /// Set while the UI is waiting to bind the next message received.
    pub learning: Option<MidiAction>,
    takeover: HashMap<String, Takeover>,
    tap_cc_down: bool,
    pub port_name: Option<String>,
}

impl MidiState {
    pub fn replace_bindings(&mut self, bindings: Vec<Binding>) {
        let tap_trigger = |items: &[Binding]| {
            items.iter().find(|b| b.action == MidiAction::TapTempo).map(|b| b.trigger)
        };
        if tap_trigger(&self.bindings) != tap_trigger(&bindings) {
            self.tap_cc_down = false;
        }
        self.bindings = bindings;
    }

    /// The press used for Learn only binds the action. A CC pedal then has
    /// to release before its next press can count as a tap.
    pub fn finish_learning(&mut self, bindings: Vec<Binding>, trigger: MidiTrigger) {
        self.replace_bindings(bindings);
        if self.learning == Some(MidiAction::TapTempo) {
            self.tap_cc_down = trigger.is_continuous();
        }
        self.learning = None;
    }

    pub fn learn_candidate(&self, trigger: MidiTrigger, value: u8) -> Option<Vec<Binding>> {
        let action = self.learning?;
        if action == MidiAction::TapTempo && trigger.is_continuous() && value < 64 {
            return None;
        }
        let mut bindings = self.bindings.clone();
        bindings.retain(|b| b.action != action && b.trigger != trigger);
        bindings.push(Binding { trigger, action });
        Some(bindings)
    }

    fn takeover_key(action: &MidiAction) -> String {
        format!("{action:?}")
    }

    /// Called when a value changes from anywhere other than MIDI, so the next
    /// hardware move has to cross the new value before it takes effect.
    pub fn note_external_value(&mut self, action: MidiAction, value: f32) {
        self.takeover
            .insert(Self::takeover_key(&action), Takeover::Waiting { current: value });
    }

    /// Returns the value to apply, or `None` while the control has not yet
    /// been picked up by the physical fader.
    fn resolve_takeover(&mut self, action: MidiAction, incoming: f32) -> Option<f32> {
        let key = Self::takeover_key(&action);
        match self.takeover.get(&key).copied() {
            None | Some(Takeover::Latched) => {
                self.takeover.insert(key, Takeover::Latched);
                Some(incoming)
            }
            Some(Takeover::Waiting { current }) => {
                // Latch once the hardware passes through the live value.
                if (incoming - current).abs() <= 0.02 {
                    self.takeover.insert(key, Takeover::Latched);
                    Some(incoming)
                } else {
                    None
                }
            }
        }
    }
}

/// Sensible defaults so a controller is useful before anyone configures it.
/// Notes 36-39 are the bottom-left pads on most grid controllers.
pub fn default_bindings() -> Vec<Binding> {
    let mut b = Vec::new();

    // Drum pads follow the General MIDI percussion map, so any drum
    // controller plays the kit correctly with no configuration. Voice order
    // matches `sequencer::VOICE_NAMES`.
    const GM_DRUMS: [(u8, u8); 6] = [
        (36, 0), // Bass Drum 1  -> Kick
        (38, 1), // Acoustic Snare -> Snare
        (42, 2), // Closed Hi-Hat -> Hat
        (46, 3), // Open Hi-Hat   -> Open
        (39, 4), // Hand Clap     -> Clap
        (45, 5), // Low Tom       -> Tom
    ];
    for (note, voice) in GM_DRUMS {
        b.push(Binding {
            trigger: MidiTrigger::Note { channel: 0, note },
            action: MidiAction::TriggerDrum { voice },
        });
    }

    // One-shot FX sit above the drum range (C4 upward) so they cannot collide
    // with a pad controller's percussion notes.
    for i in 0..4u8 {
        b.push(Binding {
            trigger: MidiTrigger::Note {
                channel: 0,
                note: 60 + i,
            },
            action: MidiAction::TriggerOneShot { id: i },
        });
    }
    for i in 0..5u8 {
        b.push(Binding {
            trigger: MidiTrigger::ProgramChange {
                channel: 0,
                program: i,
            },
            action: MidiAction::ApplyScene { index: i },
        });
    }
    b.push(Binding {
        trigger: MidiTrigger::Cc {
            channel: 0,
            controller: 7,
        },
        action: MidiAction::SetMasterVolume,
    });
    // Sustain pedal — the most common footswitch.
    b.push(Binding {
        trigger: MidiTrigger::Cc {
            channel: 0,
            controller: 64,
        },
        action: MidiAction::ArmPercussionBarSync,
    });
    b
}

/// Parses a raw MIDI message into a trigger plus its 0-127 value.
/// Returns `None` for messages this app does not act on (clock, aftertouch…).
pub fn parse_message(bytes: &[u8]) -> Option<(MidiTrigger, u8)> {
    if bytes.is_empty() {
        return None;
    }
    let status = bytes[0];
    let channel = status & 0x0F;
    match status & 0xF0 {
        0x90 if bytes.len() >= 3 => {
            let velocity = bytes[2];
            // Note On with velocity 0 is the conventional Note Off.
            if velocity == 0 {
                None
            } else {
                Some((
                    MidiTrigger::Note {
                        channel,
                        note: bytes[1],
                    },
                    velocity,
                ))
            }
        }
        0xB0 if bytes.len() >= 3 => Some((
            MidiTrigger::Cc {
                channel,
                controller: bytes[1],
            },
            bytes[2],
        )),
        0xC0 if bytes.len() >= 2 => Some((
            MidiTrigger::ProgramChange {
                channel,
                program: bytes[1],
            },
            0,
        )),
        _ => None,
    }
}

/// Maps a resolved action to engine commands. `value01` is the normalised CC
/// position for continuous actions, and is ignored by triggers.
pub fn action_to_commands(action: MidiAction, value01: f32, scenes: &[crate::audio::types::SceneMix]) -> Vec<EngineCmd> {
    match action {
        MidiAction::TogglePlay => vec![EngineCmd::Play],
        // The Stage owns the one-bar gesture. Only pedal taps use its input path.
        MidiAction::TapTempo => Vec::new(),
        MidiAction::Stop => vec![EngineCmd::Stop],
        MidiAction::TriggerCountIn => vec![EngineCmd::TriggerCountIn],
        MidiAction::TriggerOneShot { id } => vec![EngineCmd::TriggerOneShot(id)],
        MidiAction::TriggerDrum { voice } => {
            // Velocity passes through so pads stay dynamic; a note that got
            // this far already had velocity > 0.
            let velocity = ((value01 * 127.0).round() as i32).clamp(1, 127) as u8;
            vec![EngineCmd::TriggerDrumVoice { voice, velocity }]
        }
        MidiAction::TogglePatternRecord => vec![EngineCmd::SetPatternRecord(true)],
        MidiAction::TogglePad => vec![EngineCmd::SetPadEnabled {
            enabled: true,
            ramp_secs: 1.8,
        }],
        MidiAction::ArmPercussionBarSync => vec![EngineCmd::ArmLayerBarSync {
            layer: LayerId::Percussion,
            active: true,
        }],
        MidiAction::ApplyScene { index } => scenes
            .get(index as usize)
            .cloned()
            .map(EngineCmd::ApplyScene)
            .into_iter()
            .collect(),
        MidiAction::SetMasterVolume => {
            vec![EngineCmd::SetMasterVolume(value01 * 1.25)]
        }
        MidiAction::SetLayerVolume { layer } => vec![EngineCmd::SetLayerVolume {
            layer,
            gain: value01 * 1.3,
            ramp_secs: 0.02,
        }],
        MidiAction::SetLayerFilter { layer } => {
            // Log-ish sweep so the usable range is not bunched at the top.
            let hz = 300.0 * (20_000.0f32 / 300.0).powf(value01);
            vec![EngineCmd::SetLayerFilter {
                layer,
                cutoff_hz: hz,
            }]
        }
    }
}

/// Owns the live MIDI connection. Dropping it disconnects.
pub struct MidiHub {
    pub state: Arc<Mutex<MidiState>>,
    connection: Option<MidiInputConnection<()>>,
}

impl Default for MidiHub {
    fn default() -> Self {
        Self::new(default_bindings())
    }
}

impl MidiHub {
    pub fn new(bindings: Vec<Binding>) -> Self {
        Self {
            state: Arc::new(Mutex::new(MidiState {
                bindings,
                ..Default::default()
            })),
            connection: None,
        }
    }

    pub fn list_ports() -> Vec<MidiPortInfo> {
        let Ok(input) = MidiInput::new("worshipflow-scan") else {
            return Vec::new();
        };
        input
            .ports()
            .iter()
            .filter_map(|p| {
                input.port_name(p).ok().map(|name| MidiPortInfo {
                    id: name.clone(),
                    name,
                })
            })
            .collect()
    }

    pub fn disconnect(&mut self) {
        if let Some(conn) = self.connection.take() {
            conn.close();
        }
        if let Ok(mut st) = self.state.lock() {
            st.port_name = None;
            st.tap_cc_down = false;
            st.learning = None;
        }
    }

    pub fn is_connected(&self) -> bool {
        self.connection.is_some()
    }

    /// Opens `port_name` and starts routing. `on_message` runs on the MIDI
    /// callback thread for every actionable message.
    pub fn connect<F>(&mut self, port_name: &str, on_message: F) -> Result<(), String>
    where
        F: Fn(u64, MidiTrigger, u8, Arc<Mutex<MidiState>>) + Send + 'static,
    {
        self.disconnect();

        let mut input = MidiInput::new("worshipflow").map_err(|e| e.to_string())?;
        input.ignore(midir::Ignore::All);

        let port = input
            .ports()
            .into_iter()
            .find(|p| input.port_name(p).map(|n| n == port_name).unwrap_or(false))
            .ok_or_else(|| format!("MIDI input \"{port_name}\" not found"))?;

        let state = Arc::clone(&self.state);
        let conn = input
            .connect(
                &port,
                "worshipflow-in",
                move |timestamp, bytes, _| {
                    if let Some((trigger, value)) = parse_message(bytes) {
                        on_message(timestamp, trigger, value, Arc::clone(&state));
                    }
                },
                (),
            )
            .map_err(|e| e.to_string())?;

        self.connection = Some(conn);
        if let Ok(mut st) = self.state.lock() {
            st.port_name = Some(port_name.to_string());
        }
        Ok(())
    }
}

/// Resolves an incoming message against the bindings. Returns the action and
/// the value to apply, or `None` if unbound or held by soft-takeover.
pub fn resolve(
    state: &mut MidiState,
    trigger: MidiTrigger,
    value: u8,
) -> Option<(MidiAction, f32)> {
    let action = state
        .bindings
        .iter()
        .find(|b| b.trigger == trigger)
        .map(|b| b.action)?;

    let value01 = value as f32 / 127.0;

    if action == MidiAction::TapTempo && trigger.is_continuous() {
        let pressed = value >= 64;
        let was_pressed = std::mem::replace(&mut state.tap_cc_down, pressed);
        if !pressed || was_pressed {
            return None;
        }
    }

    if action.is_continuous() && trigger.is_continuous() {
        let applied = state.resolve_takeover(action, value01)?;
        Some((action, applied))
    } else {
        Some((action, value01))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn learning_a_tap_pedal_ignores_release_and_does_not_count_the_learning_press() {
        let trigger = MidiTrigger::Cc { channel: 0, controller: 64 };
        let mut st = MidiState {
            bindings: default_bindings(),
            learning: Some(MidiAction::TapTempo),
            ..Default::default()
        };
        assert!(st.learn_candidate(trigger, 0).is_none());
        let learned = st.learn_candidate(trigger, 127).expect("learn pedal press");
        let saved = serde_json::to_value(&learned).unwrap();
        let restored: Vec<Binding> = serde_json::from_value(saved).unwrap();
        st.finish_learning(restored, trigger);

        assert!(st.learning.is_none());
        assert!(resolve(&mut st, trigger, 127).is_none());
        assert!(resolve(&mut st, trigger, 0).is_none());
        for _ in 0..4 {
            assert_eq!(resolve(&mut st, trigger, 127), Some((MidiAction::TapTempo, 1.0)));
            assert!(resolve(&mut st, trigger, 115).is_none());
            assert!(resolve(&mut st, trigger, 0).is_none());
        }
    }

    #[test]
    fn parses_the_messages_we_act_on() {
        assert_eq!(
            parse_message(&[0x90, 36, 100]),
            Some((MidiTrigger::Note { channel: 0, note: 36 }, 100))
        );
        assert_eq!(
            parse_message(&[0xB3, 7, 64]),
            Some((MidiTrigger::Cc { channel: 3, controller: 7 }, 64))
        );
        assert_eq!(
            parse_message(&[0xC0, 2]),
            Some((MidiTrigger::ProgramChange { channel: 0, program: 2 }, 0))
        );
    }

    #[test]
    fn note_on_with_zero_velocity_is_a_note_off_and_is_ignored() {
        assert_eq!(parse_message(&[0x90, 36, 0]), None);
    }

    #[test]
    fn clock_and_unknown_status_bytes_are_ignored() {
        assert_eq!(parse_message(&[0xF8]), None);
        assert_eq!(parse_message(&[0xD0, 64]), None);
        assert_eq!(parse_message(&[]), None);
    }

    #[test]
    fn triggers_resolve_without_takeover() {
        let mut st = MidiState {
            bindings: default_bindings(),
            ..Default::default()
        };
        let t = MidiTrigger::Note { channel: 0, note: 60 };
        let (action, _) = resolve(&mut st, t, 100).expect("FX pad should be bound");
        assert_eq!(action, MidiAction::TriggerOneShot { id: 0 });
    }

    /// A drum controller must play the kit, not the transition FX. Note 36 is
    /// General MIDI Bass Drum 1 and had been bound to a cymbal swell.
    #[test]
    fn default_pads_follow_the_general_midi_drum_map() {
        let mut st = MidiState {
            bindings: default_bindings(),
            ..Default::default()
        };
        for (note, voice) in [(36u8, 0u8), (38, 1), (42, 2), (46, 3), (39, 4), (45, 5)] {
            let t = MidiTrigger::Note { channel: 0, note };
            let (action, _) = resolve(&mut st, t, 100)
                .unwrap_or_else(|| panic!("GM note {note} should be bound"));
            assert_eq!(action, MidiAction::TriggerDrum { voice });
        }
    }

    /// The FX pads must live clear of the percussion range.
    #[test]
    fn one_shot_fx_do_not_collide_with_drum_notes() {
        let bindings = default_bindings();
        let drum_notes: Vec<u8> = bindings
            .iter()
            .filter(|b| matches!(b.action, MidiAction::TriggerDrum { .. }))
            .filter_map(|b| match b.trigger {
                MidiTrigger::Note { note, .. } => Some(note),
                _ => None,
            })
            .collect();
        for b in &bindings {
            if matches!(b.action, MidiAction::TriggerOneShot { .. }) {
                if let MidiTrigger::Note { note, .. } = b.trigger {
                    assert!(
                        !drum_notes.contains(&note),
                        "FX note {note} collides with a drum pad"
                    );
                }
            }
        }
    }

    #[test]
    fn drum_hits_carry_velocity_through_to_the_engine() {
        let cmds = action_to_commands(MidiAction::TriggerDrum { voice: 1 }, 100.0 / 127.0, &[]);
        match cmds.as_slice() {
            [EngineCmd::TriggerDrumVoice { voice, velocity }] => {
                assert_eq!(*voice, 1);
                assert_eq!(*velocity, 100);
            }
            other => panic!("expected a single drum trigger, got {} cmds", other.len()),
        }
    }

    /// The core safety property: after a scene recalls a level, a physical
    /// fader must not jump it until the fader crosses the live value.
    #[test]
    fn continuous_control_waits_until_the_fader_crosses_the_live_value() {
        let mut st = MidiState {
            bindings: default_bindings(),
            ..Default::default()
        };
        let cc = MidiTrigger::Cc { channel: 0, controller: 7 };

        // A scene has just set master to 0.25 while the fader sits high.
        st.note_external_value(MidiAction::SetMasterVolume, 0.25);

        // Fader at the top: ignored, no jump.
        assert!(resolve(&mut st, cc, 127).is_none());
        // Still above the live value: ignored.
        assert!(resolve(&mut st, cc, 80).is_none());
        // Crosses 0.25 (≈ value 32): latches and applies.
        let (_, v) = resolve(&mut st, cc, 32).expect("should latch on crossing");
        assert!((v - 32.0 / 127.0).abs() < 1e-6);
        // Once latched it tracks freely.
        let (_, v2) = resolve(&mut st, cc, 110).expect("latched");
        assert!((v2 - 110.0 / 127.0).abs() < 1e-6);
    }

    #[test]
    fn unbound_messages_resolve_to_nothing() {
        let mut st = MidiState {
            bindings: default_bindings(),
            ..Default::default()
        };
        let t = MidiTrigger::Note { channel: 5, note: 99 };
        assert!(resolve(&mut st, t, 100).is_none());
    }
}
