//! Ambience and chimes, synthesised in real time. No audio files: noise that is
//! generated never loops, so there is no seam to hear.

use std::f32::consts::TAU;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Chime {
    Boarding,
    Takeoff,
    Break,
    Arrival,
}

pub enum Msg {
    /// Gains for cabin, engine, rain, white, brown, already scaled by volume.
    Mix([f32; 5]),
    Play(bool),
    Mute(bool),
    Chime(Chime, f32),
}

/// (start seconds, frequency)
fn notes(c: Chime) -> &'static [(f32, f32)] {
    match c {
        Chime::Boarding => &[(0.0, 659.3), (0.45, 523.3)],
        Chime::Takeoff => &[(0.0, 523.3)],
        Chime::Break => &[(0.0, 523.3), (0.35, 587.3)],
        Chime::Arrival => &[(0.0, 523.3), (0.28, 659.3), (0.56, 784.0)],
    }
}

struct Ring {
    chime: Chime,
    gain: f32,
    t: f32,
}

#[derive(Default, Clone, Copy)]
struct Side {
    brown: f32,
    cabin: [f32; 2],
    hiss: f32,
    rumble: [f32; 2],
    rain: [f32; 2],
    drop: f32,
    drop_lp: f32,
}

pub struct Synth {
    rate: f32,
    seed: u32,
    target: [f32; 5],
    gain: [f32; 5],
    playing: bool,
    muted: bool,
    clock: f32,
    phase: [f32; 4],
    side: [Side; 2],
    rings: Vec<Ring>,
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
            phase: [0.0; 4],
            side: [Side::default(); 2],
            rings: Vec::new(),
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
        self.rings.is_empty() && self.gain.iter().all(|g| *g < 1e-4)
    }

    pub fn frame(&mut self) -> [f32; 2] {
        let rate = self.rate;
        // One-pole low-pass coefficient for a cutoff in Hz.
        let k = |hz: f32| 1.0 - (-TAU * hz / rate).exp();
        let ease = 1.0 / (0.35 * rate);
        for i in 0..5 {
            let to = if self.playing { self.target[i] } else { 0.0 };
            self.gain[i] += (to - self.gain[i]) * ease;
        }
        self.clock = (self.clock + 1.0 / rate) % 3600.0;

        // Two fan tones per side, slightly apart, so they beat slowly.
        let mut tone = 0.0;
        if self.gain[1] > 1e-4 {
            for (p, (hz, g)) in
                self.phase
                    .iter_mut()
                    .zip([(86.0, 0.5), (86.6, 0.45), (172.4, 0.16), (258.9, 0.07)])
            {
                *p = (*p + hz / rate).fract();
                tone += (*p * TAU).sin() * g;
            }
        }
        let sway = 1.0 + 0.12 * (self.clock * TAU * 0.07).sin();

        let mut out = [0.0; 2];
        for (ch, sample) in out.iter_mut().enumerate() {
            let (n, n2) = (self.noise(), self.noise());
            let s = &mut self.side[ch];
            let mut v = 0.0;
            if self.gain[0] > 1e-4 {
                // Air conditioning: a low rush with a little hiss on top.
                s.cabin[0] += (n - s.cabin[0]) * k(420.0);
                s.cabin[1] += (s.cabin[0] - s.cabin[1]) * k(700.0);
                s.hiss += (n2 - s.hiss) * k(2600.0);
                v += self.gain[0] * sway * (s.cabin[1] * 2.6 + s.hiss * 0.12);
            }
            if self.gain[1] > 1e-4 {
                s.rumble[0] += (n2 - s.rumble[0]) * k(150.0);
                s.rumble[1] += (s.rumble[0] - s.rumble[1]) * k(150.0);
                v += self.gain[1] * (tone * 0.22 + s.rumble[1] * 6.0 * sway);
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
            *sample = v;
        }

        let mut bell = 0.0;
        let swell = self.noise();
        let side = &mut self.side[0];
        for r in &mut self.rings {
            // The take-off roar is ten seconds long, so it must follow mute and pause.
            if self.muted || (r.chime == Chime::Takeoff && !self.playing) {
                r.gain -= r.gain * ease;
            }
            for &(at, hz) in notes(r.chime) {
                let t = r.t - at;
                if t > 0.0 {
                    let env = (t * 200.0).min(1.0) * (-t * 2.6).exp();
                    bell += r.gain * env * ((t * hz * TAU).sin() + 0.25 * (t * hz * 2.0 * TAU).sin()) * 0.22;
                }
            }
            if r.chime == Chime::Takeoff {
                // Engines spooling up, then falling behind.
                let up = (r.t / 5.0).min(1.0);
                let env = up * up * (1.0 - ((r.t - 6.0) / 4.0).clamp(0.0, 1.0));
                side.drop_lp += (swell - side.drop_lp) * k(120.0 + 520.0 * up);
                bell += r.gain * env * side.drop_lp * 1.4;
            }
            r.t += 1.0 / rate;
        }
        self.rings
            .retain(|r| r.gain > 1e-4 && r.t < if r.chime == Chime::Takeoff { 10.0 } else { 3.5 });
        // Soft limit, so stacked sources never clip.
        out.map(|v| (v + bell).tanh())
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
            match msg {
                Some(Msg::Mix(m)) => s.target = m,
                Some(Msg::Play(on)) => s.playing = on,
                Some(Msg::Mute(on)) => s.muted = on,
                Some(Msg::Chime(chime, gain)) if gain > 0.0 => s.rings.push(Ring { chime, gain, t: 0.0 }),
                _ => {}
            }
            let on = s.playing && s.target.iter().any(|g| *g > 0.0);
            on || !s.silent()
        };
        if std::mem::take(&mut *lost.lock().unwrap()) || !wanted {
            stream = None;
        }
        if wanted && stream.is_none() {
            stream = open(&synth, &lost);
            if stream.is_none() {
                // No output device: drop the chime rather than play it late.
                synth.lock().unwrap().rings.clear();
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
    fn mute_and_pause_cut_the_take_off_roar() {
        for (muted, playing) in [(true, true), (false, false)] {
            let mut s = Synth::new(48_000.0);
            s.playing = true;
            s.rings.push(Ring {
                chime: Chime::Takeoff,
                gain: 0.5,
                t: 0.0,
            });
            assert!(level(&mut s, 4.0).0 > 0.001);
            (s.muted, s.playing) = (muted, playing);
            level(&mut s, 3.5);
            assert!(s.silent(), "muted {muted}, playing {playing}");
        }
    }

    #[test]
    fn chimes_end() {
        let mut s = Synth::new(48_000.0);
        s.rings.push(Ring {
            chime: Chime::Arrival,
            gain: 0.5,
            t: 0.0,
        });
        assert!(level(&mut s, 1.0).0 > 0.01);
        level(&mut s, 3.0);
        assert!(s.silent());
    }
}
