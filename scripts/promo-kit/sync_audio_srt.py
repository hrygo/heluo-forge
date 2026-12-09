#!/usr/bin/env python3
"""
Config-driven millisecond-accurate audio & SRT synchronizer.
Reads a project.json timeline, slices & tempo-adjusts raw voiceover per scene with overflow assertions,
synthesizes synced SFX cues, and writes locked vo_synced.wav, sfx_synced.wav, and subtitles.srt.

Usage:
  python3 scripts/promo-kit/sync_audio_srt.py <path/to/project.json>
"""
import json
import os
import subprocess
import sys
import numpy as np
import soundfile as sf

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from promo_kit.assets import resolve as resolve_asset
from promo_kit.engine import FFMPEG
from promo_kit.sfx import SfxMixer

SR = 48000


def fmt_srt_time(sec: float) -> str:
    ms = max(0, int(round(sec * 1000)))
    h = ms // 3600000
    ms %= 3600000
    m = ms // 60000
    ms %= 60000
    s = ms // 1000
    ms %= 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def resolve_path(base_dir: str, rel_or_abs: str) -> str:
    """Resolve project paths; ``@kit/...`` points at the repo-tracked promo assets."""
    return resolve_asset(rel_or_abs, base_dir)


def ensure_parent(path: str) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: python3 sync_audio_srt.py <project.json>")
        sys.exit(1)

    cfg_path = os.path.abspath(sys.argv[1])
    base_dir = os.path.dirname(cfg_path)
    with open(cfg_path, encoding="utf-8") as f:
        cfg = json.load(f)

    cover_lead = float(cfg.get("cover_lead_sec", 0.40))
    scenes = cfg["scenes"]
    total_scene_dur = sum(float(sc["duration"]) for sc in scenes)
    total_dur = round(cover_lead + total_scene_dur, 4)

    assets_dir = resolve_path(base_dir, cfg.get("assets_dir", "assets"))
    tmp_dir = os.path.join(assets_dir, "vo_parts")
    os.makedirs(tmp_dir, exist_ok=True)

    src_vo = resolve_path(base_dir, cfg["source_vo"])
    if not os.path.exists(src_vo):
        raise FileNotFoundError(f"Source voiceover not found: {src_vo}")

    out_vo = resolve_path(base_dir, cfg["synced_vo"]) if "synced_vo" in cfg else os.path.join(assets_dir, "vo_synced.wav")
    out_sfx = resolve_path(base_dir, cfg["synced_sfx"]) if "synced_sfx" in cfg else os.path.join(assets_dir, "sfx_synced.wav")
    out_srt = resolve_path(base_dir, cfg.get("srt_file", "subtitles-zh.srt"))
    for p in (out_vo, out_sfx, out_srt):
        ensure_parent(p)

    vo_master = np.zeros((int(round(SR * total_dur)), 2), dtype=np.float64)
    srt_entries: list[str] = []
    cue_idx = 1
    cursor = 0.0

    for sc in scenes:
        name = sc["id"]
        v_dur = float(sc["duration"])
        v_start = cursor
        cursor += v_dur

        vo = sc.get("vo")
        if not vo:
            continue

        s0 = float(vo["src_start"])
        s1 = float(vo["src_end"])
        if s1 <= s0:
            raise ValueError(f"{name}: invalid VO slice src_start={s0} >= src_end={s1}")

        offset = float(vo.get("offset", 0.25))
        tempo = float(vo.get("atempo", 1.0))
        if not (0.5 <= tempo <= 2.0):
            raise ValueError(f"{name}: atempo={tempo:.4f} outside valid FFmpeg range [0.5, 2.0]")
        if tempo > 1.06 or tempo < 0.95:
            print(f"[WARN] {name}: atempo={tempo:.2f} outside recommended natural range [0.95, 1.06]")

        part_wav = os.path.join(tmp_dir, f"{name}.wav")
        subprocess.check_call([
            FFMPEG, "-y", "-v", "error",
            "-ss", f"{s0:.3f}", "-to", f"{s1:.3f}",
            "-i", src_vo,
            "-af", (
                f"aresample={SR},aformat=channel_layouts=stereo,"
                f"atempo={tempo:.4f},afade=t=in:st=0:d=0.03,"
                f"areverse,afade=t=in:st=0:d=0.03,areverse"
            ),
            "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le",
            part_wav,
        ])
        seg, sr_seg = sf.read(part_wav)
        if sr_seg != SR:
            raise RuntimeError(f"{name}: expected {SR}Hz, got {sr_seg}Hz")
        seg_dur = len(seg) / SR
        place_t = cover_lead + v_start + offset
        if place_t < 0.0:
            raise ValueError(f"{name}: negative placement time place_t={place_t:.3f}s")
        end_t = place_t + seg_dur
        scene_end_t = cover_lead + v_start + v_dur
        print(
            f"Synced {name:6s}: video [{cover_lead+v_start:6.2f}s -> {scene_end_t:6.2f}s] | "
            f"VO [{place_t:6.2f}s -> {end_t:6.2f}s] (dur={seg_dur:5.2f}s, atempo={tempo:.2f})"
        )
        if end_t > scene_end_t + 0.05:
            raise AssertionError(
                f"VO overflow in {name}: {end_t:.2f}s > {scene_end_t:.2f}s. "
                f"Extend scene duration or adjust atempo slightly."
            )

        i0 = int(round(place_t * SR))
        i1 = min(len(vo_master), i0 + len(seg))
        if i1 > i0:
            vo_master[i0:i1] += seg[:i1 - i0]

        for sub in sc.get("subtitles", []):
            f0, f1, text = float(sub[0]), float(sub[1]), str(sub[2])
            t_a = min(total_dur, place_t + seg_dur * f0)
            t_b = min(total_dur, place_t + seg_dur * f1)
            if t_b > t_a:
                srt_entries.append(f"{cue_idx}\n{fmt_srt_time(t_a)} --> {fmt_srt_time(t_b)}\n{text}\n")
                cue_idx += 1

    vo_master = np.clip(vo_master, -1.0, 1.0)
    sf.write(out_vo, vo_master, SR, subtype="PCM_16")
    with open(out_srt, "w", encoding="utf-8") as f:
        f.write("\n".join(srt_entries))

    mixer = SfxMixer(duration_sec=total_dur, sr=SR, cover_lead=cover_lead)
    for cue in cfg.get("sfx_cues", []):
        kind = cue["type"]
        ts = float(cue["t"])
        gain = float(cue.get("gain", 0.18))
        if kind == "click":
            sig = mixer.click(float(cue.get("dur", 0.055)), float(cue.get("freq", 1350.0)))
        elif kind == "toggle":
            sig = mixer.toggle(float(cue.get("dur", 0.065)), float(cue.get("freq", 980.0)))
        elif kind == "pop":
            sig = mixer.pop(float(cue.get("dur", 0.060)), float(cue.get("freq", 680.0)))
        elif kind == "keytick":
            sig = mixer.keytick(float(cue.get("dur", 0.028)), float(cue.get("freq", 1650.0)))
        elif kind == "confirm":
            freqs = tuple(float(x) for x in cue.get("freqs", [659.25, 987.77]))
            sig = mixer.confirm(float(cue.get("dur", 0.24)), freqs)
        elif kind == "chime":
            freqs = tuple(float(x) for x in cue.get("freqs", [523.25, 659.25, 783.99, 1046.5]))
            sig = mixer.chime(float(cue.get("dur", 0.75)), freqs)
        elif kind == "whoosh":
            sig = mixer.whoosh(
                float(cue.get("dur", 0.9)),
                float(cue.get("f0", 180.0)),
                float(cue.get("f1", 1200.0)),
                bool(cue.get("down", False)),
            )
        elif kind == "pulse_low":
            sig = mixer.pulse_low(float(cue.get("dur", 0.65)), float(cue.get("freq", 110.0)))
        else:
            raise ValueError(f"Unknown SFX type: {kind}")
        mixer.add(ts, sig, gain=gain)
    mixer.save(out_sfx)

    print(f"Done: total={total_dur:.2f}s | VO={out_vo} | SFX={out_sfx} | SRT={out_srt} ({cue_idx-1} cues)")


if __name__ == "__main__":
    main()
