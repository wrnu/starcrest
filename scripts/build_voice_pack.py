#!/usr/bin/env python3
"""
Starcrest v19.3b — Single-Stage Full-Precision VoiceDesign Neural Squad Voice & Death Scream Pack Builder
(STARCREST-038, STARCREST-141, STARCREST-160)

Uses Apple Silicon MLX (`mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16`, Apache-2.0)
plus `ffmpeg` mastering (proven v4 helmet-radio & raw death-scream DSP chains) to synthesize
all 78 voice clips (8 map-specific deploy lines across all 4 maps + 26 tactical callouts +
32 per-persona Quick-Comms + 12 zero-PTT raw helmet death screams) into
`public/audio/voices/*.mp3` + `manifest.json` (version 5).

Supports `--only <id1,id2,...>` for targeted regeneration of specific clips while preserving
all untouched MP3s and emitting a complete, `ffprobe`-accurate 78-entry `manifest.json`.
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import mlx.core as mx
import numpy as np
import soundfile as sf

MODEL_ID = "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16"
ENGINE_TAG = "qwen3-tts-12hz-1.7b-voicedesign"
MANIFEST_VERSION = 5
BUDGET_MIB = 1.75
MIN_SPEECH_HARMONICITY = 0.52

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "public" / "audio" / "voices"

PERSONA_ORDER = ("vanguard_f", "recon_f", "command_m", "heavy_m")

PERSONA_GENDER: dict[str, str] = {
    "vanguard_f": "female",
    "recon_f": "female",
    "command_m": "male",
    "heavy_m": "male",
}

# Proven v4 high-energy combat radio persona instructions
PERSONA_INSTRUCTIONS: dict[str, str] = {
    "vanguard_f": (
        "Confident young female tactical ski-jet pilot in her late 20s, crisp American accent, "
        "urgent high-adrenaline combat comms delivery, clear enunciation, energetic and decisive."
    ),
    "command_m": (
        "Seasoned authoritative male squad commander in his mid-30s, calm British tactical cadence, "
        "deep composed baritone, decisive battlefield radio clarity and focus."
    ),
    "recon_f": (
        "Agile sharp female recon scout in her mid-20s, energetic crisp inflection, "
        "fast excited high-velocity tactical callouts, bright focused tone."
    ),
    "heavy_m": (
        "Gruff deep-voiced veteran heavy-armor trooper in his 40s, grounded gritty American accent, "
        "intense gravelly delivery under heavy fire, punchy and steady."
    ),
}

# Proven v4 raw agonized battlefield death scream persona instructions
PERSONA_DEATH_SCREAM_INSTRUCTIONS: dict[str, str] = {
    "vanguard_f": (
        "Young female tactical pilot in her late 20s with an American voice, "
        "shouting an agonized, desperate battlefield death scream as armor fails, "
        "raw strained vocal cry, sudden explosive onset, trailing off sharply."
    ),
    "recon_f": (
        "Agile sharp-voiced female recon scout in her mid-20s with a bright high voice, "
        "shouting an agonized, desperate battlefield death scream as armor fails, "
        "raw strained vocal cry, sudden explosive onset, trailing off sharply."
    ),
    "command_m": (
        "Seasoned authoritative male commander in his mid-30s with a deep British baritone voice, "
        "shouting an agonized, desperate battlefield death scream as armor fails, "
        "raw strained vocal cry, sudden explosive onset, trailing off sharply."
    ),
    "heavy_m": (
        "Gruff deep-voiced veteran heavy-armor male trooper in his 40s with a gritty gravelly American bass voice, "
        "shouting an agonized, desperate battlefield death scream as armor fails, "
        "raw strained vocal cry, sudden explosive onset, trailing off sharply."
    ),
}

QUICK_COMMS_SCRIPTS: list[tuple[str, str]] = [
    ("01", "Scrap!"),
    ("02", "I have the flag—cover me!"),
    ("03", "Defend our flag!"),
    ("04", "Thanks—owe you one!"),
    ("05", "Attack their base!"),
    ("06", "Need cover, coming in hot!"),
    ("07", "Repair our generator!"),
    ("08", "Flag is loose—grab it!"),
]

DEATH_SCREAM_VARIANTS: list[tuple[str, str, float, float, float]] = [
    # (suffix, text, target_dur, min_dur, max_dur)
    ("01", "Aaaargh!", 0.72, 0.38, 1.35),
    ("02", "Nooo—aaagh!", 0.96, 0.42, 1.48),
    ("03", "Uuuurgh! Aah!", 0.70, 0.38, 1.35),
]

RETIRED_FILES = (
    "deploy_02.mp3",
    "deploy_03.mp3",
    "deploy_04.mp3",
)

VOICE_LINES: list[dict[str, str]] = [
    # deploy (8) — 2 distinct personas (1F + 1M) per map across all 4 maps (STARCREST-160)
    {
        "id": "deploy_01",
        "persona": "vanguard_f",
        "category": "deploy",
        "mapId": "mistfall_valley",
        "text": "Drop-jets hot! Mistfall Valley is ours.",
    },
    {
        "id": "deploy_mistfall_02",
        "persona": "command_m",
        "category": "deploy",
        "mapId": "mistfall_valley",
        "text": "Alpine bowls ahead—hit the Mistfall ridge and take their flag!",
    },
    {
        "id": "deploy_skybridge_01",
        "persona": "recon_f",
        "category": "deploy",
        "mapId": "skybridge_canyon",
        "text": "Jets online! Seize the Skybridge span and own the canyon!",
    },
    {
        "id": "deploy_skybridge_02",
        "persona": "command_m",
        "category": "deploy",
        "mapId": "skybridge_canyon",
        "text": "Skybridge Canyon is live—control the high span and watch the gorge!",
    },
    {
        "id": "deploy_sunscorch_01",
        "persona": "heavy_m",
        "category": "deploy",
        "mapId": "sunscorch_basin",
        "text": "Sunscorch Basin is ours! Carve the red-rock bowls and push hard!",
    },
    {
        "id": "deploy_sunscorch_02",
        "persona": "vanguard_f",
        "category": "deploy",
        "mapId": "sunscorch_basin",
        "text": "Thermal updrafts hot—burn across Sunscorch Basin and lock the spire!",
    },
    {
        "id": "deploy_starfall_01",
        "persona": "command_m",
        "category": "deploy",
        "mapId": "starfall_caldera",
        "text": "Dropping into Starfall Caldera—seize the volcanic core!",
    },
    {
        "id": "deploy_starfall_02",
        "persona": "recon_f",
        "category": "deploy",
        "mapId": "starfall_caldera",
        "text": "Obsidian slopes locked in! Ride the Starfall rim and move out!",
    },
    # flag_grab (4)
    {"id": "flag_grab_01", "persona": "vanguard_f", "category": "flag_grab", "text": "I've got their flag! Escort me home!"},
    {"id": "flag_grab_02", "persona": "recon_f", "category": "flag_grab", "text": "Flag secured—burning back to base!"},
    {"id": "flag_grab_03", "persona": "command_m", "category": "flag_grab", "text": "Alert! Enemy took our flag—intercept!"},
    {"id": "flag_grab_04", "persona": "heavy_m", "category": "flag_grab", "text": "Our flag is loose, cut them off!"},
    # flag_drop (2) — map-neutralized flag_drop_02
    {"id": "flag_drop_01", "persona": "recon_f", "category": "flag_drop", "text": "Enemy flag is loose—grab it!"},
    {"id": "flag_drop_02", "persona": "command_m", "category": "flag_drop", "text": "Our flag is down in the field—return it now!"},
    # flag_return (2)
    {"id": "flag_return_01", "persona": "vanguard_f", "category": "flag_return", "text": "Our flag is back on the stand!"},
    {"id": "flag_return_02", "persona": "command_m", "category": "flag_return", "text": "Flag returned—stand is secure!"},
    # flag_capture (4)
    {"id": "flag_capture_01", "persona": "vanguard_f", "category": "flag_capture", "text": "Touchdown! Point on the board!"},
    {"id": "flag_capture_02", "persona": "command_m", "category": "flag_capture", "text": "Flag captured—keep the pressure on!"},
    {"id": "flag_capture_03", "persona": "recon_f", "category": "flag_capture", "text": "Objective complete! Outstanding run!"},
    {"id": "flag_capture_04", "persona": "heavy_m", "category": "flag_capture", "text": "Score confirmed—re-arm and push!"},
    # gen_down (2)
    {"id": "gen_down_01", "persona": "command_m", "category": "gen_down", "text": "Our generator is down! Terminals and turrets offline!"},
    {"id": "gen_down_02", "persona": "heavy_m", "category": "gen_down", "text": "Enemy generator destroyed! Push their base now!"},
    # gen_up (2)
    {"id": "gen_up_01", "persona": "vanguard_f", "category": "gen_up", "text": "Generator back online—base defenses active!"},
    {"id": "gen_up_02", "persona": "command_m", "category": "gen_up", "text": "Base power restored—terminals are live!"},
    # base_attack (2)
    {"id": "base_attack_01", "persona": "heavy_m", "category": "base_attack", "text": "Hostiles breaching our base perimeter!"},
    {"id": "base_attack_02", "persona": "command_m", "category": "base_attack", "text": "Enemy raider at our generator—need backup!"},
    # carrier_down (2)
    {"id": "carrier_down_01", "persona": "recon_f", "category": "carrier_down", "text": "Enemy flag carrier eliminated!"},
    {"id": "carrier_down_02", "persona": "vanguard_f", "category": "carrier_down", "text": "Carrier down! Recover our flag!"},
    # skyshot (4)
    {"id": "skyshot_01", "persona": "vanguard_f", "category": "skyshot", "text": "Mid-air direct! Skyshot confirmed!"},
    {"id": "skyshot_02", "persona": "recon_f", "category": "skyshot", "text": "Bullseye in flight—incredible shot!"},
    {"id": "skyshot_03", "persona": "command_m", "category": "skyshot", "text": "Pulled him right out of the sky!"},
    {"id": "skyshot_04", "persona": "heavy_m", "category": "skyshot", "text": "Clean airshot! That's going on the reel!"},
    # repair_gen (2)
    {"id": "repair_gen_01", "persona": "command_m", "category": "repair_gen", "text": "Moving to repair our generator—cover me!"},
    {"id": "repair_gen_02", "persona": "vanguard_f", "category": "repair_gen", "text": "Patching up base power now!"},
    # quick_comms (8 vanguard_f — backward compatible IDs)
    *[
        {"id": f"quick_comms_{num}", "persona": "vanguard_f", "category": "quick_comms", "text": text}
        for num, text in QUICK_COMMS_SCRIPTS
    ],
    # quick_comms (24 per-persona VGS)
    *[
        {
            "id": f"quick_comms_{persona}_{num}",
            "persona": persona,
            "category": "quick_comms",
            "text": text,
        }
        for persona in ("recon_f", "command_m", "heavy_m")
        for num, text in QUICK_COMMS_SCRIPTS
    ],
    # death_scream (12 persona-matched raw helmet death screams)
    *[
        {
            "id": f"death_scream_{persona}_{suffix}",
            "persona": persona,
            "category": "death_scream",
            "text": text,
        }
        for persona in PERSONA_ORDER
        for suffix, text, _target, _lo, _hi in DEATH_SCREAM_VARIANTS
    ],
]

VALID_LINE_IDS: frozenset[str] = frozenset(entry["id"] for entry in VOICE_LINES)

DEATH_SCREAM_BOUNDS: dict[str, tuple[float, float, float]] = {
    f"death_scream_{persona}_{suffix}": (target, lo, hi)
    for persona in PERSONA_ORDER
    for suffix, _text, target, lo, hi in DEATH_SCREAM_VARIANTS
}


def resolve_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    hb = f"/opt/homebrew/bin/{name}"
    if os.path.exists(hb):
        return hb
    raise RuntimeError(f"Required binary '{name}' not found in PATH or /opt/homebrew/bin")


FFMPEG = resolve_bin("ffmpeg")
FFPROBE = resolve_bin("ffprobe")


def ffprobe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            FFPROBE,
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    dur = float(out)
    return round(dur, 3) if math.isfinite(dur) else 1.5


def trim_silence_np(audio: np.ndarray, sr: int, thresh_db: float = -38.0, pad_sec: float = 0.03) -> np.ndarray:
    if audio.size == 0:
        return audio
    thresh = 10.0 ** (thresh_db / 20.0)
    mask = np.abs(audio) > thresh
    if not np.any(mask):
        return audio
    idx = np.flatnonzero(mask)
    pad = int(pad_sec * sr)
    lo = max(0, int(idx[0]) - pad)
    hi = min(audio.size, int(idx[-1]) + pad)
    return audio[lo:hi]


def compute_harmonicity(audio: np.ndarray, sr: int) -> tuple[float, float]:
    """Return (median_harmonicity, median_f0_hz) on voiced frames via normalized autocorrelation."""
    x = trim_silence_np(audio, sr, thresh_db=-36.0)
    frame = int(0.04 * sr)
    hop = int(0.02 * sr)
    min_lag = max(2, int(sr / 420.0))
    max_lag = int(sr / 65.0)
    harms: list[float] = []
    f0s: list[float] = []
    for start in range(0, max(0, x.size - frame), hop):
        seg = x[start : start + frame].astype(np.float64)
        seg = seg - np.mean(seg)
        energy = float(np.dot(seg, seg))
        if energy < 1e-4:
            continue
        ac = np.correlate(seg, seg, mode="full")[frame - 1 :]
        if ac[0] <= 1e-9:
            continue
        ac = ac / ac[0]
        window = ac[min_lag : min(max_lag, ac.size)]
        if window.size == 0:
            continue
        pk_idx = int(np.argmax(window))
        pk_val = float(window[pk_idx])
        if pk_val > 0.30:
            harms.append(pk_val)
            f0s.append(sr / float(min_lag + pk_idx))
    if not harms:
        return 0.0, 0.0
    return round(float(np.median(harms)), 3), round(float(np.median(f0s)), 1)


def evaluate_take(audio: np.ndarray, sr: int, text: str, persona: str) -> tuple[bool, float, dict]:
    if audio.size == 0 or not np.all(np.isfinite(audio)):
        return False, -999.0, {"dur": 0.0, "peak": 0.0, "rms": 0.0, "active": 0.0, "harm": 0.0, "f0": 0.0}

    trimmed = trim_silence_np(audio, sr, thresh_db=-38.0)
    dur = trimmed.size / float(sr)
    peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0
    harm, f0 = compute_harmonicity(trimmed, sr)

    frame = max(1, int(0.02 * sr))
    n_frames = max(1, trimmed.size // frame)
    active_cnt = 0
    floor = max(0.01, peak * 0.04)
    for i in range(n_frames):
        seg = trimmed[i * frame : (i + 1) * frame]
        if float(np.sqrt(np.mean(seg ** 2))) > floor:
            active_cnt += 1
    active_ratio = active_cnt / float(n_frames)

    words = max(1, len(text.replace("—", " ").replace("-", " ").split()))
    min_dur = 0.28 if words == 1 else max(0.55, words * 0.16)
    max_dur = max(2.2, words * 0.50 + 1.1)
    target_dur = max(0.55, words * 0.29 + 0.36)

    gender = PERSONA_GENDER[persona]
    gender_ok = (f0 >= 155.0) if gender == "female" else (0.0 < f0 <= 200.0)

    ok = (
        peak >= 0.05
        and rms >= 0.015
        and active_ratio >= 0.25
        and min_dur <= dur <= max_dur
        and harm >= MIN_SPEECH_HARMONICITY
        and gender_ok
    )
    dur_err = abs(dur - target_dur)
    bound_pen = 0.0
    if dur < min_dur:
        bound_pen += (min_dur - dur) * 10.0
    if dur > max_dur:
        bound_pen += (dur - max_dur) * 6.0
    if peak < 0.05:
        bound_pen += 20.0
    if active_ratio < 0.25:
        bound_pen += (0.25 - active_ratio) * 10.0
    if harm < MIN_SPEECH_HARMONICITY:
        bound_pen += (MIN_SPEECH_HARMONICITY - harm) * 25.0
    if not gender_ok:
        bound_pen += 8.0
    score = 10.0 - dur_err * 2.2 + active_ratio * 2.0 + harm * 5.0 - bound_pen
    stats = {
        "dur": round(dur, 3),
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "active": round(active_ratio, 3),
        "harm": harm,
        "f0": f0,
        "bounds": [round(min_dur, 2), round(max_dur, 2)],
    }
    return ok, score, stats


def evaluate_death_scream_take(audio: np.ndarray, sr: int, entry_id: str) -> tuple[bool, float, dict]:
    if audio.size == 0 or not np.all(np.isfinite(audio)):
        return False, -999.0, {"dur": 0.0, "peak": 0.0, "rms": 0.0, "active": 0.0, "harm": 0.0, "f0": 0.0}

    trimmed = trim_silence_np(audio, sr, thresh_db=-36.0, pad_sec=0.01)
    dur = trimmed.size / float(sr)
    peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0
    harm, f0 = compute_harmonicity(trimmed, sr)

    frame = max(1, int(0.02 * sr))
    n_frames = max(1, trimmed.size // frame)
    active_cnt = 0
    floor = max(0.012, peak * 0.06)
    for i in range(n_frames):
        seg = trimmed[i * frame : (i + 1) * frame]
        if float(np.sqrt(np.mean(seg ** 2))) > floor:
            active_cnt += 1
    active_ratio = active_cnt / float(n_frames)

    target_dur, min_dur, max_dur = DEATH_SCREAM_BOUNDS.get(entry_id, (0.78, 0.38, 1.48))
    ok = (
        peak >= 0.08
        and rms >= 0.025
        and active_ratio >= 0.35
        and min_dur <= dur <= max_dur
    )
    dur_err = abs(dur - target_dur)
    bound_pen = 0.0
    if dur < min_dur:
        bound_pen += (min_dur - dur) * 14.0
    if dur > max_dur:
        bound_pen += (dur - max_dur) * 10.0
    if peak < 0.08:
        bound_pen += 20.0
    if rms < 0.025:
        bound_pen += (0.025 - rms) * 200.0
    if active_ratio < 0.35:
        bound_pen += (0.35 - active_ratio) * 12.0
    score = 10.0 - dur_err * 3.0 + active_ratio * 2.5 + min(rms, 0.25) * 10.0 + harm * 2.0 - bound_pen
    stats = {
        "dur": round(dur, 3),
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "active": round(active_ratio, 3),
        "harm": harm,
        "f0": f0,
        "bounds": [round(min_dur, 2), round(max_dur, 2)],
    }
    return ok, score, stats


def master_helmet_radio(raw_wav: Path, out_mp3: Path, bitrate: str = "64k") -> None:
    """
    Proven v4 Starcrest helmet-radio DSP chain (220-4800Hz presence + subtle visor cavity
    slapback + broadcast loudness -13.5 LUFS + crisp 42ms PTT chirp & 32ms release click).
    """
    filter_complex = ";".join(
        [
            (
                "[0:a]aresample=24000,aformat=channel_layouts=mono,"
                "silenceremove=start_periods=1:start_threshold=-40dB:"
                "stop_periods=-1:stop_duration=0.06:stop_threshold=-40dB,"
                "highpass=f=220,lowpass=f=4800,equalizer=f=2100:t=q:w=1.2:g=3.5,"
                "aecho=0.86:0.90:9:0.14,"
                "acompressor=threshold=-16dB:ratio=4.0:attack=4:release=55,"
                "loudnorm=I=-13.5:TP=-1.0:LRA=6[speech]"
            ),
            (
                "aevalsrc=exprs='(if(lt(t,0.020),sin(2*PI*1480*t),sin(2*PI*1960*t))"
                "*0.20*(1-exp(-t*480))*exp(-max(0,t-0.030)*190))':s=24000:d=0.042[tone]"
            ),
            (
                "anoisesrc=c=white:r=24000:d=0.024:a=0.12,"
                "highpass=f=1100,lowpass=f=4200,afade=t=out:st=0.007:d=0.017[tick]"
            ),
            "[tone][tick]amix=inputs=2:duration=first:normalize=0[ptt]",
            "aevalsrc=exprs='sin(2*PI*1180*t)*0.14*exp(-t*120)':s=24000:d=0.032[rel_tone]",
            (
                "anoisesrc=c=white:r=24000:d=0.032:a=0.09,"
                "highpass=f=950,lowpass=f=3600,afade=t=out:st=0.005:d=0.027[rel_noise]"
            ),
            "[rel_tone][rel_noise]amix=inputs=2:duration=first:normalize=0[rel]",
            "[ptt][speech][rel]concat=n=3:v=0:a=1,alimiter=limit=0.95[out]",
        ]
    )
    subprocess.run(
        [
            FFMPEG,
            "-y",
            "-v", "error",
            "-i", str(raw_wav),
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-ac", "1",
            "-ar", "24000",
            "-codec:a", "libmp3lame",
            "-b:a", bitrate,
            str(out_mp3),
        ],
        check=True,
    )


def master_death_scream(raw_wav: Path, out_mp3: Path, bitrate: str = "64k") -> None:
    """
    Proven v4 raw helmet-resonance death scream DSP chain:
    - ZERO PTT chirp and ZERO release click (< 15ms onset latency)
    - Wide visceral vocal spectrum (140-6800Hz + 2.4kHz bite) + -12.5 LUFS
    """
    af = (
        "aresample=24000,aformat=channel_layouts=mono,"
        "silenceremove=start_periods=1:start_threshold=-36dB:"
        "stop_periods=-1:stop_duration=0.05:stop_threshold=-38dB,"
        "atrim=end=1.45,"
        "highpass=f=140,lowpass=f=6800,equalizer=f=2400:t=q:w=1.1:g=2.5,"
        "aecho=0.88:0.86:14:0.16,"
        "acompressor=threshold=-15dB:ratio=3.5:attack=2:release=45,"
        "loudnorm=I=-12.5:TP=-1.0:LRA=7,"
        "alimiter=limit=0.95"
    )
    subprocess.run(
        [
            FFMPEG,
            "-y",
            "-v", "error",
            "-i", str(raw_wav),
            "-af", af,
            "-ac", "1",
            "-ar", "24000",
            "-codec:a", "libmp3lame",
            "-b:a", bitrate,
            str(out_mp3),
        ],
        check=True,
    )


def generate_line_audio(
    model,
    entry: dict[str, str],
    line_idx: int,
    max_takes: int,
    seed_offset: int = 0,
) -> tuple[np.ndarray, int, dict]:
    is_scream = entry["category"] == "death_scream"
    spoken_text = entry["text"].replace("—", " " if is_scream else ", ")
    instruct = (
        PERSONA_DEATH_SCREAM_INSTRUCTIONS[entry["persona"]]
        if is_scream
        else PERSONA_INSTRUCTIONS[entry["persona"]]
    )
    best_audio: np.ndarray | None = None
    best_sr = 24000
    best_score = -1e9
    best_meta: dict = {}

    effective_takes = max(max_takes, 5) if is_scream else max(max_takes, 3)
    scream_temps = [0.76, 0.84, 0.68, 0.90, 0.62]
    radio_temps = [0.60, 0.54, 0.66, 0.58, 0.70]

    for take in range(effective_takes):
        seed = 8100 + seed_offset + line_idx * 37 + take * 1009
        mx.random.seed(seed)
        np.random.seed(seed)
        t0 = time.perf_counter()
        chunks: list[np.ndarray] = []
        sr = 24000
        temp = (
            scream_temps[take % len(scream_temps)]
            if is_scream
            else radio_temps[take % len(radio_temps)]
        )
        for metal_attempt in range(4):
            chunks = []
            try:
                for res in model.generate_voice_design(
                    text=spoken_text,
                    instruct=instruct,
                    language="English",
                    temperature=temp,
                    max_tokens=150 if is_scream else 320,
                    verbose=False,
                ):
                    arr = np.array(res.audio, dtype=np.float32).reshape(-1)
                    chunks.append(arr)
                    sr = int(res.sample_rate)
                break
            except RuntimeError as exc:
                msg = str(exc)
                if metal_attempt < 3 and ("METAL" in msg or "Impacting Interactivity" in msg or "Command buffer" in msg):
                    if hasattr(mx, "clear_cache"):
                        mx.clear_cache()
                    gc.collect()
                    wait_s = 2.0 + metal_attempt * 1.5
                    print(
                        f"    [METAL RETRY {metal_attempt + 1}/3] {entry['id']} take={take} after {wait_s:.1f}s",
                        flush=True,
                    )
                    time.sleep(wait_s)
                    continue
                raise
            finally:
                if hasattr(mx, "clear_cache"):
                    mx.clear_cache()

        audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        gen_s = round(time.perf_counter() - t0, 2)
        if is_scream:
            ok, score, stats = evaluate_death_scream_take(audio, sr, entry["id"])
        else:
            ok, score, stats = evaluate_take(audio, sr, entry["text"], entry["persona"])
        stats["seed"] = seed
        stats["take"] = take
        stats["gen_s"] = gen_s
        stats["ok"] = ok
        if score > best_score:
            best_score = score
            best_audio = audio
            best_sr = sr
            best_meta = stats
        if ok:
            break

    assert best_audio is not None
    return best_audio, best_sr, best_meta


def parse_only_ids(raw: str, parser: argparse.ArgumentParser) -> set[str] | None:
    if not raw or not raw.strip():
        return None
    requested = [s.strip() for s in raw.split(",") if s.strip()]
    if not requested:
        parser.error("--only requires at least one valid clip ID")
    unknown = sorted(set(requested) - VALID_LINE_IDS)
    if unknown:
        parser.error(
            f"Unknown clip ID(s) in --only: {', '.join(unknown)}. "
            f"Valid IDs include: {', '.join(sorted(VALID_LINE_IDS)[:10])} ..."
        )
    return set(requested)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build Starcrest v19.3b full-precision VoiceDesign neural squad voice & death scream pack."
    )
    parser.add_argument(
        "--only",
        type=str,
        default="",
        help="Optional comma-separated subset of clip IDs to synthesize while preserving untouched MP3s.",
    )
    parser.add_argument(
        "--ids",
        type=str,
        default="",
        help="Alias for --only (comma-separated subset of clip IDs).",
    )
    parser.add_argument("--bitrate", type=str, default="64k", help="Output MP3 bitrate (default: 64k).")
    parser.add_argument("--max-takes", type=int, default=5, help="Max candidate takes per line (default: 5).")
    parser.add_argument("--seed-offset", type=int, default=0, help="Optional seed offset for rerolling takes.")
    parser.add_argument(
        "--save-raw-dir",
        type=str,
        default="",
        help="Optional directory to save raw pre-DSP WAVs of synthesized clips for acoustic auditing.",
    )
    args = parser.parse_args()

    if args.only and args.ids:
        parser.error("Pass either --only or --ids, not both.")
    subset = parse_only_ids(args.only or args.ids, parser)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    raw_save_dir = Path(args.save_raw_dir).resolve() if args.save_raw_dir else None
    if raw_save_dir is not None:
        raw_save_dir.mkdir(parents=True, exist_ok=True)

    target_count = len(subset) if subset else len(VOICE_LINES)
    print(
        f"=== Starcrest v19.3b — VoiceDesign-bf16 Neural Voice Pack ({target_count}/{len(VOICE_LINES)} clip(s)) ===",
        flush=True,
    )
    print(f"  Model: {MODEL_ID}", flush=True)

    from mlx_audio.tts.utils import load_model

    t_load = time.perf_counter()
    model = load_model(MODEL_ID)
    print(f"  Loaded Qwen3-TTS VoiceDesign-bf16 model in {time.perf_counter() - t_load:.2f}s", flush=True)

    lines_out: list[dict] = []
    t_all = time.perf_counter()

    with tempfile.TemporaryDirectory(prefix="starcrest-v19-3b-vd-bf16-") as tmp:
        tmp_dir = Path(tmp)
        for idx, entry in enumerate(VOICE_LINES):
            lid = entry["id"]
            out_mp3 = OUT_DIR / f"{lid}.mp3"

            if subset and lid not in subset:
                if not out_mp3.exists():
                    raise FileNotFoundError(
                        f"Untouched clip '{lid}' is missing at {out_mp3}; cannot preserve in --only mode."
                    )
                dur = ffprobe_duration(out_mp3)
                row = {
                    "id": lid,
                    "persona": entry["persona"],
                    "category": entry["category"],
                    "text": entry["text"],
                    "file": f"audio/voices/{lid}.mp3",
                    "durationSec": dur,
                }
                if "mapId" in entry:
                    row["mapId"] = entry["mapId"]
                lines_out.append(row)
                continue

            audio, sr, meta = generate_line_audio(
                model, entry, idx, args.max_takes, seed_offset=args.seed_offset
            )
            raw_wav = tmp_dir / f"{lid}.wav"
            sf.write(str(raw_wav), audio, sr)
            if raw_save_dir is not None:
                shutil.copy2(raw_wav, raw_save_dir / f"{lid}.wav")

            if entry["category"] == "death_scream":
                master_death_scream(raw_wav, out_mp3, bitrate=args.bitrate)
            else:
                master_helmet_radio(raw_wav, out_mp3, bitrate=args.bitrate)

            dur = ffprobe_duration(out_mp3)
            sz = out_mp3.stat().st_size

            row = {
                "id": lid,
                "persona": entry["persona"],
                "category": entry["category"],
                "text": entry["text"],
                "file": f"audio/voices/{lid}.mp3",
                "durationSec": dur,
            }
            if "mapId" in entry:
                row["mapId"] = entry["mapId"]
            lines_out.append(row)
            status_tag = "OK" if meta.get("ok") else "WARN"
            print(
                f"  [{idx + 1:02d}/{len(VOICE_LINES)}] {lid:<24} ({entry['persona']:<10}) "
                f"take={meta['take']} harm={meta['harm']:.3f} f0={meta['f0']:5.1f}Hz "
                f"raw={meta['dur']:.2f}s out={dur:.2f}s rms={meta['rms']:.3f} "
                f"{sz / 1024:.1f}KB ({meta['gen_s']:.1f}s) [{status_tag}]",
                flush=True,
            )

    if not subset:
        for retired in RETIRED_FILES:
            p = OUT_DIR / retired
            if p.exists():
                p.unlink()
                print(f"  [RETIRED] Removed obsolete {retired}", flush=True)

    manifest_path = OUT_DIR / "manifest.json"
    manifest = {
        "version": MANIFEST_VERSION,
        "engine": ENGINE_TAG,
        "count": len(lines_out),
        "lines": lines_out,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum((OUT_DIR / f"{row['id']}.mp3").stat().st_size for row in lines_out)
    total_mib = total_bytes / (1024 * 1024)
    print(
        f"Done in {time.perf_counter() - t_all:.1f}s: {len(lines_out)} voice MP3s in manifest "
        f"({total_bytes / 1024:.1f} KB = {total_mib:.3f} MiB / {BUDGET_MIB:.2f} MiB budget)",
        flush=True,
    )
    if total_mib > BUDGET_MIB:
        raise RuntimeError(f"Voice pack exceeded {BUDGET_MIB:.2f} MiB budget: {total_mib:.3f} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
