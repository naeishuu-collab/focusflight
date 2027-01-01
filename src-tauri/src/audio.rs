//! Ambience, aircraft and chimes, synthesised in real time. No audio files:
//! noise that is generated never loops, so there is no seam to hear.

use std::f32::consts::TAU;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::legs::{self, *};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Sound {
    Boarding,
    Depart,
    Break,
    Arrival,
    Seatbelt,
    Flaps,
    Gear,
    Touchdown,
}
use Sound::*;

/// Where the flight is, so the engines can follow it without being told again.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flight {
    pub ends: [u64; LEGS],
    pub focus_ms: u64,
    /// Focus is running: false during a break.
    pub moving: bool,
}

pub enum Msg {
    /// Gains for cabin, engine, rain, white, brown, already scaled by volume.
    Mix([f32; 5]),
    Play(bool),
    Mute(bool),
    Chime(Sound, f32),
    /// `None` holds the steady cruise sound throughout.
    Flight(Option<Flight>),
    /// Loudness of moving parts, and of the seat-belt chime.
    Parts(f32, f32),
    /// The terminal around the boarding pass.
    Gate(f32),
    /// Teeth of the perforation giving way; true when the last one goes.
    Rip(u32, bool, f32),
    /// The pass coming out of the printer.
    Print(f32),
}

/// The printer feeds in eight pulls and then cuts, in seconds. src/Pass.tsx moves the paper by the same numbers.
const FEED: (usize, f32, f32) = (8, 0.11, 0.078);

/// What is heard at which point of a leg. The page moves the same parts at the
/// same moments (flight/path.ts).
const CUES: [(usize, f32, Sound); 9] = [
    (TAXI, 0.2, Flaps),
    (LIFTOFF, 0.65, Gear),
    (CLIMB, 0.03, Flaps),
    (CLIMB, 0.55, Seatbelt),
    (DESCENT, 0.4, Seatbelt),
    (DESCENT, 0.8, Flaps),
    (APPROACH, 0.12, Gear),
    (APPROACH, 0.45, Flaps),
    (LANDING, 0.15, Touchdown),
];

/// (start seconds, frequency)
fn notes(s: Sound) -> &'static [(f32, f32)] {
    match s {
        Boarding => &[(0.0, 659.3), (0.45, 523.3)],
        Depart | Seatbelt => &[(0.0, 523.3)],
        Break => &[(0.0, 523.3), (0.35, 587.3)],
        Arrival => &[(0.0, 523.3), (0.28, 659.3), (0.56, 784.0)],
        Flaps | Gear | Touchdown => &[],
    }
}

/// How the aircraft sounds: engine speed, air over the skin, wheels on tarmac.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Air {
    spool: f32,
    wind: f32,
    wheels: f32,
}

const STEADY: Air = Air {
    spool: 0.6,
    wind: 1.0,
    wheels: 0.0,
};

fn air(leg: usize, u: f32) -> Air {
    let ramp = |a: f32, b: f32| {
        let t = ((u - a) / (b - a)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let (spool, wind, wheels) = match leg {
        PUSHBACK => (0.24 * ramp(0.3, 1.0), 0.0, 0.12 * ramp(0.0, 0.1)),
        TAXI => (0.24 + 0.05 * (u * 19.0).sin().max(0.0), 0.04, 0.3),
        ROLL => (0.26 + 0.74 * ramp(0.0, 0.3), 0.5 * u, 0.3 + 0.7 * u),
        LIFTOFF => (1.0, 0.5 + 0.12 * u, 1.0 - ramp(0.2, 0.34)),
        CLIMB => (1.0 - 0.36 * ramp(0.05, 1.0), 0.62 + 0.38 * u, 0.0),
        CRUISE => (0.6, 1.0, 0.0),
        DESCENT => (0.6 - 0.28 * ramp(0.0, 0.12), 1.0 - 0.3 * u, 0.0),
        APPROACH => (0.32 + 0.1 * ramp(0.4, 0.7), 0.7 - 0.12 * u, 0.0),
        LANDING => (
            0.42 - 0.24 * ramp(0.02, 0.15) + 0.62 * ramp(0.2, 0.3) - 0.58 * ramp(0.55, 0.75),
            0.55 * (1.0 - u),
            if u < 0.15 {
                0.0
            } else {
                1.0 - 0.7 * ramp(0.15, 0.9)
            },
        ),
        _ => (0.22 * (1.0 - ramp(0.88, 1.0)), 0.0, 0.3 * (1.0 - ramp(0.9, 1.0))),
    };
    Air { spool, wind, wheels }
}

struct Ring {
    sound: Sound,
    gain: f32,
    t: f32,
}

impl Ring {
    fn seconds(&self) -> f32 {
        if self.sound == Gear { 4.2 } else { 3.5 }
    }
}

#[derive(Default, Clone, Copy)]
struct Side {
    brown: f32,
    cabin: [f32; 2],
    hiss: f32,
    rumble: [f32; 2],
    wheels: [f32; 2],
    rain: [f32; 2],
    drop: f32,
    drop_lp: f32,
    gate: [f32; 3],
}

/// Samples between updates of the slow controls.
const BLOCK: u32 = 64;

pub struct Synth {
    rate: f32,
    seed: u32,
    target: [f32; 5],
    gain: [f32; 5],
    playing: bool,
    muted: bool,
    clock: f32,
    block: u32,
    phase: [f32; 5],
    side: [Side; 2],
    rings: Vec<Ring>,
    parts: [f32; 2],
    flight: Option<Flight>,
    /// Focus time as the synth counts it, in milliseconds.
    at: f64,
    cue: usize,
    air: Air,
    gate: [f32; 2],
    babble: [f32; 3],
    rip: f32,
    rip_gain: f32,
    print: f32,
    print_gain: f32,
    rip_lp: [f32; 2],
    grain: f32,
    motor: [f32; 2],
    part_lp: [f32; 2],
}

impl Synth {
    pub fn new(rate: f32) -> Self {
        Self {
            rate,
            seed: 0x9e37_79b9,
            target: [0.0; 5],
            gain: [0.0; 5],
            playing: false,
            muted: false,
            clock: 0.0,
            block: 0,
            phase: [0.0; 5],
            side: [Side::default(); 2],
            rings: Vec::new(),
            parts: [0.0; 2],
            flight: None,
            at: 0.0,
            cue: 0,
            air: STEADY,
            gate: [0.0; 2],
            babble: [0.0; 3],
            rip: 0.0,
            rip_gain: 0.0,
            print: 9.0,
            print_gain: 0.0,
            rip_lp: [0.0; 2],
            grain: 0.0,
            motor: [0.0; 2],
            part_lp: [0.0; 2],
        }
    }

    fn noise(&mut self) -> f32 {
        self.seed ^= self.seed << 13;
        self.seed ^= self.seed >> 17;
        self.seed ^= self.seed << 5;
        self.seed as f32 / u32::MAX as f32 * 2.0 - 1.0
    }

    /// Nothing left to hear, so the device can be released.
    pub fn silent(&self) -> bool {
        self.rings.is_empty()
            && self.gain.iter().all(|g| *g < 1e-4)
            && self.gate[0] < 1e-4
            && self.rip * self.rip_gain < 1e-4
            && self.print > 1.2
    }

    pub fn apply(&mut self, m: Msg) {
        match m {
            Msg::Mix(m) => self.target = m,
            Msg::Play(on) => self.playing = on,
            Msg::Mute(on) => self.muted = on,
            Msg::Parts(a, b) => self.parts = [a, b],
            Msg::Gate(g) => self.gate[1] = g,
            Msg::Chime(sound, gain) if gain > 0.0 => self.rings.push(Ring { sound, gain, t: 0.0 }),
            Msg::Chime(..) => {}
            Msg::Rip(teeth, off, gain) => {
                self.rip = (self.rip + 0.32 * teeth.min(6) as f32 + if off { 0.9 } else { 0.0 }).min(1.6);
                self.rip_gain = gain;
            }
            Msg::Print(gain) => (self.print, self.print_gain) = (0.0, gain),
            Msg::Flight(f) => {
                if let Some(f) = f {
                    let new = self.flight.is_none_or(|old| old.ends != f.ends);
                    // A new flight, a skip or a recovery: do not play what was jumped over.
                    if new || (f.focus_ms as f64 - self.at).abs() > 2_000.0 {
                        let now = legs::locate(&f.ends, f.focus_ms as f64);
                        self.cue = CUES.iter().position(|c| (c.0, c.1) > now).unwrap_or(CUES.len());
                    }
                    self.at = f.focus_ms as f64;
                }
                self.flight = f;
            }
        }
    }

    /// Follows the flight. Everything here changes slowly, so once a block will do.
    fn control(&mut self) {
        let dt = BLOCK as f32 / self.rate;
        let mut to = STEADY;
        if let Some(f) = self.flight {
            if self.playing && f.moving {
                self.at += dt as f64 * 1000.0;
            }
            let (leg, u) = legs::locate(&f.ends, self.at);
            to = air(leg, u);
            while let Some(&(l, at, sound)) = CUES.get(self.cue)
                && (l, at) <= (leg, u)
            {
                self.cue += 1;
                let gain = self.parts[(sound == Seatbelt) as usize];
                // A leg that was skipped has no length, and makes no sound.
                if l == leg && gain > 0.0 && self.playing && !self.muted {
                    self.rings.push(Ring { sound, gain, t: 0.0 });
                }
            }
        }
        let k = 1.0 - (-dt / 0.5).exp();
        self.air.spool += (to.spool - self.air.spool) * k;
        self.air.wind += (to.wind - self.air.wind) * k;
        self.air.wheels += (to.wheels - self.air.wheels) * (1.0 - (-dt / 0.12).exp());
        self.gate[0] += (self.gate[1] - self.gate[0]) * (1.0 - (-dt / 0.7).exp());
        // A hall full of voices is noise that swells and falls in a few bands.
        for i in 0..3 {
            let n = self.noise();
            self.babble[i] += (n - self.babble[i]) * (1.0 - (-dt * (7.0 + 3.0 * i as f32)).exp());
        }
    }

    pub fn frame(&mut self) -> [f32; 2] {
        let rate = self.rate;
        if self.block == 0 {
            self.control();
        }
        self.block = (self.block + 1) % BLOCK;
        // One-pole low-pass coefficient for a cutoff in Hz.
        let k = |hz: f32| 1.0 - (-TAU * hz / rate).exp();
        let ease = 1.0 / (0.35 * rate);
        for i in 0..5 {
            let to = if self.playing { self.target[i] } else { 0.0 };
            self.gain[i] += (to - self.gain[i]) * ease;
        }
        self.clock = (self.clock + 1.0 / rate) % 3600.0;
        let Air { spool, wind, wheels } = self.air;

        // Two fan tones per side, slightly apart, so they beat slowly. They rise
        // with the engines; at cruise the factor is one.
        let mut tone = 0.0;
        let turn = 0.46 + 0.9 * spool;
        if self.gain[1] > 1e-4 {
            for (p, (hz, g)) in self.phase.iter_mut().zip([
                (86.0, 0.5),
                (86.6, 0.45),
                (172.4, 0.16),
                (258.9, 0.07),
                (1130.0, 0.012),
            ]) {
                *p = (*p + hz * turn / rate).fract();
                tone += (*p * TAU).sin() * g;
            }
        }
        let power = (0.06 + spool * 1.567).min(1.6) * (spool * 12.0).min(1.0);
        let sway = 1.0 + 0.12 * (self.clock * TAU * 0.07).sin();

        let mut out = [0.0; 2];
        for (ch, sample) in out.iter_mut().enumerate() {
            let (n, n2) = (self.noise(), self.noise());
            let babble = self.babble;
            let s = &mut self.side[ch];
            let mut v = 0.0;
            if self.gain[0] > 1e-4 {
                // Air conditioning: a low rush, with the slipstream on top.
                s.cabin[0] += (n - s.cabin[0]) * k(420.0);
                s.cabin[1] += (s.cabin[0] - s.cabin[1]) * k(700.0);
                s.hiss += (n2 - s.hiss) * k(2600.0);
                v += self.gain[0]
                    * sway
                    * (s.cabin[1] * 2.6 * (0.5 + 0.5 * wind) + s.hiss * 0.12 * (0.7 + 0.3 * wind));
            }
            if self.gain[1] > 1e-4 {
                s.rumble[0] += (n2 - s.rumble[0]) * k(110.0 + 67.0 * spool);
                s.rumble[1] += (s.rumble[0] - s.rumble[1]) * k(110.0 + 67.0 * spool);
                // Tyres over concrete joints: slow, uneven knocks in low noise.
                s.wheels[0] += (n - s.wheels[0]) * k(46.0);
                s.wheels[1] += (s.wheels[0] - s.wheels[1]) * k(70.0);
                v += self.gain[1]
                    * ((tone * 0.22 + s.rumble[1] * 6.0 * sway) * power + s.wheels[1] * 15.0 * wheels);
            }
            if self.gain[2] > 1e-4 {
                // Band-limited so it stays soft, plus scattered drops.
                s.rain[0] += (n - s.rain[0]) * k(4200.0);
                s.rain[1] += (s.rain[0] - s.rain[1]) * k(500.0);
                if n2 > 1.0 - 90.0 / rate {
                    s.drop = 0.5 + n.abs() * 0.5;
                }
                s.drop *= 1.0 - k(60.0);
                s.drop_lp += (n * s.drop - s.drop_lp) * k(2200.0);
                v += self.gain[2] * ((s.rain[0] - s.rain[1]) * 0.42 + s.drop_lp * 0.8);
            }
            if self.gain[3] > 1e-4 {
                v += self.gain[3] * n * 0.22;
            }
            if self.gain[4] > 1e-4 {
                s.brown = (s.brown + n * 0.02 * (48_000.0 / rate)) * (1.0 - 0.002 * 48_000.0 / rate);
                v += self.gain[4] * s.brown * 2.2;
            }
            if self.gate[0] > 1e-4 {
                s.gate[0] += (n - s.gate[0]) * k(300.0);
                s.gate[1] += (n - s.gate[1]) * k(700.0);
                s.gate[2] += (n - s.gate[2]) * k(1500.0);
                let voice = |i: usize| (babble[i] * 2.6).clamp(0.0, 1.0);
                v += self.gate[0]
                    * (s.gate[0] * 0.5
                        + (s.gate[1] - s.gate[0]) * (0.25 + 0.9 * voice(0))
                        + (s.gate[2] - s.gate[1]) * 0.7 * voice(1 + ch));
            }
            *sample = v;
        }

        // Paper: fibres snapping at random inside a short rush of noise.
        let mut extra = 0.0;
        let (n, dice) = (self.noise(), self.noise());
        if self.rip * self.rip_gain > 1e-4 {
            if dice > 1.0 - 0.055 * self.rip * 48_000.0 / rate {
                self.grain = 0.6 + 0.4 * n.abs();
            }
            self.grain *= 1.0 - k(420.0);
            self.rip_lp[0] += (n - self.rip_lp[0]) * k(6200.0);
            self.rip_lp[1] += (self.rip_lp[0] - self.rip_lp[1]) * k(1100.0);
            extra += (self.rip_lp[0] - self.rip_lp[1]) * (self.grain + 0.22) * self.rip * self.rip_gain * 0.9;
            self.rip *= 1.0 - 1.0 / (0.055 * rate);
        }

        if self.print <= 1.2 {
            let (t, end) = (self.print, FEED.0 as f32 * FEED.1);
            // A stepper's buzz with paper sliding over it, then the cutter and the sheet dropping free.
            let on = if t < end {
                ((FEED.2 - t % FEED.1) * 90.0).clamp(0.0, 1.0) * ((t % FEED.1) * 400.0).min(1.0)
            } else {
                0.0
            };
            let buzz = (t * 196.0 * TAU).sin() * 0.5
                + (t * 392.0 * TAU).sin() * 0.3
                + (t * 1176.0 * TAU).sin() * 0.12;
            let cut = t - end - 0.03;
            let snip = if cut > 0.0 {
                (-cut * 75.0).exp() * 0.5 + (-(cut - 0.09).abs() * 30.0).exp() * 0.12
            } else {
                0.0
            };
            self.rip_lp[0] += (n - self.rip_lp[0]) * k(5200.0);
            self.rip_lp[1] += (self.rip_lp[0] - self.rip_lp[1]) * k(1400.0);
            let hiss = self.rip_lp[0] - self.rip_lp[1];
            extra += (on * (buzz * 0.07 + hiss * 0.28) + snip * hiss) * self.print_gain;
            self.print += 1.0 / rate;
        }

        let mut motor = 0.0;
        for r in &mut self.rings {
            // What belongs to the flight must follow mute and pause.
            let aboard = matches!(r.sound, Flaps | Gear | Touchdown | Seatbelt);
            if self.muted || (aboard && !self.playing) {
                r.gain -= r.gain * ease;
            }
            for &(at, hz) in notes(r.sound) {
                let t = r.t - at;
                if t > 0.0 {
                    let env = (t * 200.0).min(1.0) * (-t * 2.6).exp();
                    extra += r.gain * env * ((t * hz * TAU).sin() + 0.25 * (t * hz * 2.0 * TAU).sin()) * 0.22;
                }
            }
            let t = r.t;
            let knock = |at: f32, hz: f32, fall: f32| {
                let t = t - at;
                if t > 0.0 {
                    (-t * fall).exp() * (t * hz * TAU).sin() * (t * 400.0).min(1.0)
                } else {
                    0.0
                }
            };
            match r.sound {
                Flaps => motor += r.gain * (t / 0.25).min(1.0) * ((3.2 - t) / 0.3).clamp(0.0, 1.0) * 0.55,
                Gear => {
                    let run = (t / 0.4).min(1.0) * ((3.4 - t) / 0.5).clamp(0.0, 1.0);
                    motor += r.gain * run * 0.5;
                    extra += r.gain * (knock(0.05, 71.0, 16.0) * 0.4 + knock(3.3, 58.0, 13.0) * 0.6);
                    extra += r.gain * run * self.part_lp[0] * 1.6;
                }
                Touchdown => {
                    extra += r.gain * (knock(0.0, 43.0, 7.0) * 0.8 + knock(0.34, 51.0, 9.0) * 0.4);
                    extra += r.gain * (-t * 5.0).exp() * self.part_lp[0] * 3.2;
                    extra += r.gain * (t * 60.0).min(1.0) * (-t * 13.0).exp() * self.part_lp[1] * 0.5;
                }
                _ => {}
            }
            r.t += 1.0 / rate;
        }
        self.part_lp[0] += (n - self.part_lp[0]) * k(170.0);
        self.part_lp[1] += (dice - self.part_lp[1]) * k(1900.0);
        if motor > 0.0 {
            // A hydraulic motor behind the floor: two rough tones.
            for (p, hz) in self.motor.iter_mut().zip([118.0, 236.8]) {
                *p = (*p + hz / rate).fract();
            }
            let hum = (self.motor[0] * TAU).sin() * 0.6 + (self.motor[1] * TAU).sin() * 0.3;
            extra += motor * (hum * 0.16 + self.part_lp[0] * 0.5);
        }
        self.rings.retain(|r| r.gain > 1e-4 && r.t < r.seconds());
        // Soft limit, so stacked sources never clip.
        out.map(|v| (v + extra).tanh())
    }
}

/// Runs on its own thread: the stream exists only while there is sound.
pub fn spawn() -> Sender<Msg> {
    let (tx, rx) = channel();
    std::thread::spawn(move || run(rx));
    tx
}

fn run(rx: Receiver<Msg>) {
    let synth = Arc::new(Mutex::new(Synth::new(48_000.0)));
    let lost = Arc::new(Mutex::new(false));
    let mut stream: Option<cpal::Stream> = None;
    loop {
        // Asleep when silent. While playing, look once a second for the end of
        // a fade or a device that went away.
        let msg = if stream.is_some() {
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        } else {
            match rx.recv() {
                Ok(m) => Some(m),
                Err(_) => return,
            }
        };
        let wanted = {
            let mut s = synth.lock().unwrap();
            if let Some(m) = msg {
                s.apply(m);
            }
            let on = s.playing && s.target.iter().any(|g| *g > 0.0);
            on || s.gate[1] > 0.0 || !s.silent()
        };
        if std::mem::take(&mut *lost.lock().unwrap()) || !wanted {
            stream = None;
        }
        if wanted && stream.is_none() {
            stream = open(&synth, &lost);
            if stream.is_none() {
                // No output device: drop the sound rather than play it late.
                let mut s = synth.lock().unwrap();
                s.rings.clear();
                s.rip = 0.0;
                s.print = 9.0;
            }
        }
    }
}
fn open(synth: &Arc<Mutex<Synth>>, lost: &Arc<Mutex<bool>>) -> Option<cpal::Stream> {
    let device = cpal::default_host().default_output_device()?;
    let config = device.default_output_config().ok()?;
    if config.sample_format() != cpal::SampleFormat::F32 {
        return None;
    }
    let config: cpal::StreamConfig = config.into();
    let channels = config.channels as usize;
    synth.lock().unwrap().rate = config.sample_rate as f32;
    let (synth, lost) = (synth.clone(), lost.clone());
    let stream = device
        .build_output_stream(
            config,
            move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                let mut s = synth.lock().unwrap();
                for f in data.chunks_mut(channels) {
                    let [l, r] = s.frame();
                    for (i, v) in f.iter_mut().enumerate() {
                        *v = match (channels, i) {
                            (1, _) => (l + r) * 0.5,
                            (_, 0) => l,
                            (_, 1) => r,
                            _ => 0.0,
                        };
                    }
                }
            },
            move |_| *lost.lock().unwrap() = true,
            None,
        )
        .ok()?;
    stream.play().ok()?;
    Some(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level(s: &mut Synth, seconds: f32) -> (f32, f32) {
        let n = (seconds * s.rate) as usize;
        let (mut sum, mut peak) = (0.0, 0.0f32);
        for _ in 0..n {
            let [l, _] = s.frame();
            sum += l * l;
            peak = peak.max(l.abs());
        }
        ((sum / n as f32).sqrt(), peak)
    }

    fn flying(focus_min: u64, at_ms: u64) -> Synth {
        let mut s = Synth::new(48_000.0);
        s.apply(Msg::Mix([0.0, 0.5, 0.0, 0.0, 0.0]));
        s.apply(Msg::Parts(0.5, 0.5));
        s.apply(Msg::Play(true));
        s.apply(Msg::Flight(Some(Flight {
            ends: legs::ends(focus_min * 60_000, [false; 2]),
            focus_ms: at_ms,
            moving: true,
        })));
        s
    }

    #[test]
    fn every_source_is_audible_and_never_clips() {
        for i in 0..5 {
            let mut s = Synth::new(48_000.0);
            s.playing = true;
            s.target[i] = 1.0;
            level(&mut s, 2.0);
            let (rms, peak) = level(&mut s, 2.0);
            assert!(rms > 0.03 && rms < 0.4, "source {i}: rms {rms}");
            assert!(peak < 1.0, "source {i}: peak {peak}");
        }
    }

    #[test]
    fn stopping_fades_to_silence_without_a_click() {
        let mut s = Synth::new(48_000.0);
        s.playing = true;
        s.target = [1.0; 5];
        level(&mut s, 2.0);
        s.playing = false;
        let mut last = s.gain[0];
        for _ in 0..48_000 * 5 {
            s.frame();
            assert!(last - s.gain[0] < 0.001);
            last = s.gain[0];
        }
        assert!(s.silent());
    }

    #[test]
    fn engines_are_loudest_on_the_runway_and_quiet_at_the_gate() {
        let ends = legs::ends(25 * 60_000, [false; 2]);
        let loud = |at: u64| {
            let mut s = flying(25, at);
            s.parts = [0.0; 2];
            level(&mut s, 3.0);
            level(&mut s, 1.0).0
        };
        let gate = loud(0);
        let roll = loud(ends[ROLL] - 6_000);
        let cruise = loud(ends[CLIMB] + 60_000);
        let idle = loud(ends[CRUISE] + 60_000);
        assert!(gate < cruise * 0.4, "gate {gate} cruise {cruise}");
        assert!(roll > cruise * 1.2, "roll {roll} cruise {cruise}");
        assert!(idle < cruise, "idle {idle} cruise {cruise}");
    }

    #[test]
    fn engine_sound_never_jumps_between_legs() {
        for i in 1..LEGS {
            let (a, b) = (air(i - 1, 1.0), air(i, 0.0));
            assert!((a.spool - b.spool).abs() < 0.06, "leg {i}: {a:?} {b:?}");
            assert!((a.wind - b.wind).abs() < 0.06, "leg {i}: {a:?} {b:?}");
        }
        assert_eq!(air(CRUISE, 0.5), STEADY);
    }

    #[test]
    fn each_cue_sounds_once_even_when_told_the_time_again() {
        let mut s = flying(1, 0);
        let (mut heard, mut had) = (0, 0);
        for i in 0..60_000 / 20 {
            // The engine repeats itself at every change and checkpoint, a little early or late.
            if i % 200 == 0 {
                let f = s.flight.unwrap();
                let late = if i % 400 == 0 { 40 } else { 0 };
                s.apply(Msg::Flight(Some(Flight {
                    focus_ms: (i * 20 - late).max(0) as u64,
                    ..f
                })));
            }
            for _ in 0..960 {
                s.frame();
                heard += s.rings.len().saturating_sub(had);
                had = s.rings.len();
            }
        }
        assert_eq!(heard, CUES.len());
    }

    #[test]
    fn skipped_or_recovered_flights_do_not_play_what_was_missed() {
        let mut s = flying(25, 20 * 60_000);
        level(&mut s, 0.5);
        assert!(s.rings.is_empty());
        let mut s = flying(25, 0);
        level(&mut s, 0.2);
        s.apply(Msg::Flight(Some(Flight {
            ends: legs::ends(25 * 60_000, [true, false]),
            focus_ms: 200,
            moving: true,
        })));
        level(&mut s, 0.5);
        assert!(s.rings.is_empty());
    }

    #[test]
    fn mute_and_pause_cut_moving_parts_short() {
        for (muted, playing) in [(true, true), (false, false)] {
            let mut s = Synth::new(48_000.0);
            s.playing = true;
            s.apply(Msg::Chime(Gear, 0.5));
            assert!(level(&mut s, 0.5).0 > 0.001);
            (s.muted, s.playing) = (muted, playing);
            level(&mut s, 3.4);
            assert!(s.silent(), "muted {muted}, playing {playing}");
        }
    }

    #[test]
    fn paper_tears_audibly_and_then_falls_silent() {
        let mut s = Synth::new(48_000.0);
        for _ in 0..12 {
            s.apply(Msg::Rip(2, false, 0.6));
            assert!(level(&mut s, 0.03).0 > 0.004);
        }
        s.apply(Msg::Rip(1, true, 0.6));
        let (_, peak) = level(&mut s, 0.1);
        assert!(peak > 0.05 && peak < 0.9, "peak {peak}");
        level(&mut s, 1.0);
        assert!(s.silent());
    }

    #[test]
    fn the_printer_pulls_eight_times_then_cuts() {
        let mut s = Synth::new(48_000.0);
        s.apply(Msg::Print(0.6));
        for _ in 0..FEED.0 {
            let pull = level(&mut s, FEED.2).0;
            let rest = level(&mut s, FEED.1 - FEED.2).0;
            assert!(pull > 0.005 && rest < pull / 3.0, "{pull} {rest}");
        }
        let (_, peak) = level(&mut s, 0.2);
        assert!(peak > 0.03 && peak < 0.9, "peak {peak}");
        level(&mut s, 0.5);
        assert!(s.silent());
    }

    #[test]
    fn chimes_end() {
        let mut s = Synth::new(48_000.0);
        s.apply(Msg::Chime(Arrival, 0.5));
        assert!(level(&mut s, 1.0).0 > 0.01);
        level(&mut s, 3.0);
        assert!(s.silent());
    }

    #[test]
    fn the_gate_fades_in_and_out() {
        let mut s = Synth::new(48_000.0);
        s.apply(Msg::Gate(0.5));
        level(&mut s, 2.0);
        assert!(level(&mut s, 2.0).0 > 0.003);
        s.apply(Msg::Gate(0.0));
        level(&mut s, 8.0);
        assert!(s.silent());
    }
}
