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

    def click(self, dur: float = 0.055, freq: float = 1350.0) -> np.ndarray:
        """Crisp tactile mouse/button click: micro-transient + pitch-drop body."""
        n = max(1, int(self.sr * dur))
        t = np.linspace(0, dur, n, endpoint=False)
        # Pitch-drop transient (macOS/Keynote tactile click feel)
        f_inst = freq * np.exp(-t * 48.0) + 260.0
        phase = 2 * np.pi * np.cumsum(f_inst) / self.sr
        body = np.sin(phase) * np.exp(-t * 95.0)
        # Short crisp attack snap
        rng = np.random.default_rng(101)
        snap = rng.normal(0, 1, n) * np.exp(-t * 320.0) * 0.45
        sig = body * 0.85 + snap
        peak = np.max(np.abs(sig))
        return sig / max(1e-6, peak)

    def toggle(self, dur: float = 0.065, freq: float = 980.0) -> np.ndarray:
        """Clean two-step UI switch-on sound."""
        n = max(1, int(self.sr * dur))
        t = np.linspace(0, dur, n, endpoint=False)
        s1 = np.sin(2 * np.pi * freq * t) * np.exp(-t * 110.0)
        delay = int(0.018 * self.sr)
        s2 = np.zeros_like(t)
        if delay < n:
            td = t[:n - delay]
            s2[delay:] = np.sin(2 * np.pi * (freq * 1.42) * td) * np.exp(-td * 85.0)
        sig = s1 * 0.55 + s2 * 0.85
        return sig / max(1e-6, np.max(np.abs(sig)))

    def pop(self, dur: float = 0.060, freq: float = 680.0) -> np.ndarray:
        """Soft upward UI card/pill pop."""
        n = max(1, int(self.sr * dur))
        t = np.linspace(0, dur, n, endpoint=False)
        f_inst = freq * (1.0 + 0.65 * (1.0 - np.exp(-t * 90.0)))
        phase = 2 * np.pi * np.cumsum(f_inst) / self.sr
        env = (1.0 - np.exp(-t * 280.0)) * np.exp(-t * 85.0)
        sig = np.sin(phase) * env
        return sig / max(1e-6, np.max(np.abs(sig)))

    def keytick(self, dur: float = 0.028, freq: float = 1650.0) -> np.ndarray:
        """Subtle mechanical keystroke tick."""
        n = max(1, int(self.sr * dur))
        t = np.linspace(0, dur, n, endpoint=False)
        rng = np.random.default_rng(int(freq))
        thock = np.sin(2 * np.pi * 420.0 * t) * np.exp(-t * 190.0) * 0.6
        tap = np.sin(2 * np.pi * freq * t) * np.exp(-t * 240.0) * 0.5
        noise = rng.normal(0, 1, n) * np.exp(-t * 360.0) * 0.35
        sig = thock + tap + noise
        return sig / max(1e-6, np.max(np.abs(sig)))

    def confirm(self, dur: float = 0.24, freqs: tuple[float, ...] = (659.25, 987.77)) -> np.ndarray:
        """Crisp two-note confirmation lock (E5 -> B5)."""
        n = max(1, int(self.sr * dur))
        t = np.linspace(0, dur, n, endpoint=False)
        s = np.sin(2 * np.pi * freqs[0] * t) * (1.0 - np.exp(-t * 160.0)) * np.exp(-t * 18.0) * 0.7
        d = int(0.065 * self.sr)
        if d < n and len(freqs) > 1:
            td = t[:n - d]
            s[d:] += np.sin(2 * np.pi * freqs[1] * td) * (1.0 - np.exp(-td * 160.0)) * np.exp(-td * 12.0)
        return s / max(1e-6, np.max(np.abs(s)))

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
