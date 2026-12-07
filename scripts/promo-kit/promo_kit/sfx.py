"""Procedural 48kHz stereo SFX synthesizer for clean Apple-Keynote-grade UI & transition cues."""
import numpy as np
import soundfile as sf


class SfxMixer:
    def __init__(self, duration_sec: float, sr: int = 48000, cover_lead: float = 0.40):
        self.sr = sr
        self.duration_sec = duration_sec
        self.cover_lead = cover_lead
        self.n = int(round(sr * duration_sec))
        self.buf = np.zeros((self.n, 2), dtype=np.float64)

    def add(self, t_scene_sec: float, sig: np.ndarray, gain: float = 1.0, use_lead: bool = True) -> None:
        t_abs = t_scene_sec + (self.cover_lead if use_lead else 0.0)
        i0 = int(round(t_abs * self.sr))
        i1 = min(self.n, i0 + len(sig))
        if i0 >= self.n or i1 <= 0:
            return
        src0 = max(0, -i0)
        dst0 = max(0, i0)
        length = i1 - dst0
        self.buf[dst0:dst0 + length, 0] += sig[src0:src0 + length] * gain
        self.buf[dst0:dst0 + length, 1] += sig[src0:src0 + length] * gain

    def click(self, dur: float = 0.025, freq: float = 1900.0) -> np.ndarray:
        t = np.linspace(0, dur, int(self.sr * dur), endpoint=False)
        env = np.exp(-t * 160.0)
        return (np.sin(2 * np.pi * freq * t) * 0.6 + np.sin(2 * np.pi * freq * 1.85 * t) * 0.4) * env

    def chime(self, dur: float = 0.75, freqs: tuple[float, ...] = (523.25, 659.25, 783.99, 1046.5)) -> np.ndarray:
        t = np.linspace(0, dur, int(self.sr * dur), endpoint=False)
        env = (1 - np.exp(-t * 90.0)) * np.exp(-t * 4.5)
        s = sum(np.sin(2 * np.pi * f * t) / (idx + 1.0) for idx, f in enumerate(freqs))
        return s / max(1e-6, np.max(np.abs(s))) * env

    def whoosh(self, dur: float = 0.9, f0: float = 180.0, f1: float = 1200.0, down: bool = False) -> np.ndarray:
        t = np.linspace(0, dur, int(self.sr * dur), endpoint=False)
        rng = np.random.default_rng(42)
        noise = rng.normal(0, 1, len(t))
        f = f1 * (f0 / f1) ** (t / dur) if down else f0 * (f1 / f0) ** (t / dur)
        tone = np.sin(2 * np.pi * np.cumsum(f) / self.sr) * 0.35
        env = np.sin(np.pi * t / dur) ** 1.6
        filt = np.convolve(noise, np.ones(18) / 18, mode="same") * 0.25
        return (tone + filt) * env

    def pulse_low(self, dur: float = 0.65, freq: float = 110.0) -> np.ndarray:
        t = np.linspace(0, dur, int(self.sr * dur), endpoint=False)
        env = (1 - np.exp(-t * 35.0)) * np.exp(-t * 4.2)
        return (np.sin(2 * np.pi * freq * t) * 0.7 + np.sin(2 * np.pi * freq * 2 * t) * 0.3) * env

    def save(self, out_wav: str, max_peak: float = 0.85) -> None:
        peak = float(np.max(np.abs(self.buf)))
        if peak > max_peak:
            self.buf *= (max_peak / peak)
        sf.write(out_wav, self.buf, self.sr, subtype="PCM_16")
