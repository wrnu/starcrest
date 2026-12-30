#!/usr/bin/env python3
"""
Starcrest v19.3b — Two-Stage VoiceDesign -> Locked-Speaker ICL Neural Squad Voice & Death Scream Pack Builder
(STARCREST-038, STARCREST-141, STARCREST-160)

Stage 1: Uses Apple Silicon MLX (`mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit`) to generate
         4 canonical locked studio reference WAVs (`assets_raw/voices/ref_<persona>.wav`) verified
         for distinct gender/register F0 separation.
Stage 2: Loads `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-4bit` (Apache-2.0) and synthesizes ALL 78 clips
         (8 map-specific deploy lines across all 4 maps + 26 tactical callouts + 32 per-persona
         Quick-Comms + 12 zero-PTT raw helmet death screams) via zero-shot ICL voice cloning from
         each persona's single locked reference WAV, gated by automated voiced F0 + 13-dim MFCC/log-mel
         spectral cosine similarity checks and mastered via `ffmpeg` (zero pitch shifting).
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
from scipy.fft import dct

VOICE_DESIGN_MODEL_ID = "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit"
BASE_CLONE_MODEL_ID = "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-4bit"
ENGINE_TAG = "qwen3-tts-12hz-1.7b-icl-clone"
MANIFEST_VERSION = 5
BUDGET_MIB = 1.75

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "public" / "audio" / "voices"
REF_DIR = PROJECT_ROOT / "assets_raw" / "voices"

PERSONA_ORDER = ("vanguard_f", "recon_f", "command_m", "heavy_m")

PERSONA_GENDER: dict[str, str] = {
    "vanguard_f": "female",
    "recon_f": "female",
    "command_m": "male",
    "heavy_m": "male",
}

# Stage 1 canonical studio reference voice design prompts, scripts, and F0 target bands (Hz)
PERSONA_REF_SPECS: dict[str, dict] = {
    "vanguard_f": {
        "instruct": (
            "Warm low alto female voice in her early 30s, calm confident American accent, "
            "rich grounded mezzo-alto register, clear steady studio delivery, not shouting."
        ),
        "text": (
            "Drop jets ready. Keep formation along the ridge and lock down the central relay."
        ),
        "f0_range": (185.0, 245.0),
        "base_seed": 5101,
    },
    "recon_f": {
        "instruct": (
            "Bright lively young female voice in her early 20s, clear crisp American accent, "
            "agile higher register, quick focused studio delivery."
        ),
        "text": (
            "Eyes on target. Rails locked in across the flank, stay sharp and keep moving."
        ),
        "f0_range": (230.0, 288.0),
        "base_seed": 5207,
    },
    "command_m": {
        "instruct": (
            "Seasoned male commander in his late 30s, calm authoritative British accent, "
            "composed resonant baritone voice, steady clear studio delivery."
        ),
        "text": (
            "Attention all units. Hold the perimeter, keep radio discipline, and secure the high ground."
        ),
        "f0_range": (95.0, 150.0),
        "base_seed": 5313,
    },
    "heavy_m": {
        "instruct": (
            "Very deep low bass male voice in his late 40s, slow gruff gravelly American accent, "
            "heavy chest-resonant bass baritone, calm menacing studio delivery."
        ),
        "text": (
            "Armor plating sealed and mortar loaded. Hold the line and crush their base defenses."
        ),
        "f0_range": (75.0, 122.0),
        "base_seed": 5421,
    },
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
    ("01", "Aaaargh!", 0.76, 0.38, 1.38),
    ("02", "Nooo—aaagh!", 0.96, 0.42, 1.48),
    ("03", "Uuuurgh! Aah!", 0.74, 0.38, 1.38),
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


# ---------------------------------------------------------------------------
# Acoustic F0 (YIN) & 13-dim MFCC / Log-Mel Speaker-Match Verification Gate
# ---------------------------------------------------------------------------

def estimate_voiced_f0(audio: np.ndarray, sr: int, fmin: float = 65.0, fmax: float = 440.0) -> tuple[float, float]:
    """
    YIN cumulative mean normalized difference pitch estimator over voiced active frames.
    Returns (median_f0_hz, voiced_fraction). Returns (0.0, 0.0) if unvoiced.
    """
    trimmed = trim_silence_np(audio, sr, thresh_db=-38.0, pad_sec=0.01)
    if trimmed.size < int(sr * 0.06):
        return 0.0, 0.0

    frame_len = int(sr * 0.036)
    hop = int(sr * 0.010)
    min_lag = max(2, int(sr / fmax))
    max_lag = min(frame_len // 2, int(sr / fmin))
    if max_lag <= min_lag + 2 or trimmed.size < frame_len:
        return 0.0, 0.0

    global_rms = float(np.sqrt(np.mean(trimmed ** 2))) + 1e-8
    rms_floor = max(0.012, global_rms * 0.16)

    f0_vals: list[float] = []
    active_frames = 0
    for start in range(0, trimmed.size - frame_len + 1, hop):
        seg = trimmed[start : start + frame_len].astype(np.float64)
        rms = float(np.sqrt(np.mean(seg * seg)))
        if rms < rms_floor:
            continue
        active_frames += 1
        seg = seg - np.mean(seg)
        # Difference function via FFT autocorrelation: d(tau) = E(0) + E(tau) - 2*r(tau)
        n_fft = 1 << int(math.ceil(math.log2(frame_len * 2)))
        spec = np.fft.rfft(seg, n=n_fft)
        acf = np.fft.irfft(spec * np.conj(spec), n=n_fft)[: max_lag + 1]
        sq = seg * seg
        cs = np.concatenate(([0.0], np.cumsum(sq)))
        # Energy of x[0 : frame_len - tau] and x[tau : frame_len]
        taus = np.arange(0, max_lag + 1)
        e0 = cs[frame_len - taus]
        e1 = cs[frame_len] - cs[taus]
        diff = np.maximum(0.0, e0 + e1 - 2.0 * acf)
        diff[0] = 0.0
        # Cumulative mean normalized difference (CMNDF)
        cmnd = np.ones_like(diff)
        running = np.cumsum(diff[1:])
        denom = np.where(running > 1e-12, running, 1e-12)
        cmnd[1:] = diff[1:] * np.arange(1, max_lag + 1) / denom

        search = cmnd[min_lag : max_lag + 1]
        # First local minimum below YIN threshold (0.24), else global minimum if < 0.34
        cand = np.flatnonzero(search < 0.24)
        if cand.size > 0:
            idx = int(cand[0])
            while idx + 1 < search.size and search[idx + 1] < search[idx]:
                idx += 1
            best_lag = min_lag + idx
            min_val = float(search[idx])
        else:
            idx = int(np.argmin(search))
            min_val = float(search[idx])
            if min_val > 0.34:
                continue
            best_lag = min_lag + idx

        # Parabolic interpolation around best_lag
        lag_f = float(best_lag)
        if min_lag < best_lag < max_lag:
            y0, y1, y2 = cmnd[best_lag - 1], cmnd[best_lag], cmnd[best_lag + 1]
            den = y0 - 2.0 * y1 + y2
            if abs(den) > 1e-9:
                lag_f += 0.5 * (y0 - y2) / den
        if lag_f > 0:
            f0 = sr / lag_f
            if fmin <= f0 <= fmax:
                f0_vals.append(f0)

    if not f0_vals or active_frames == 0:
        return 0.0, 0.0
    return float(np.median(f0_vals)), float(len(f0_vals) / active_frames)


def _hz_to_mel(hz: np.ndarray) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + hz / 700.0)


def _mel_to_hz(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


_MEL_BANK_CACHE: dict[tuple[int, int, int], np.ndarray] = {}


def _get_mel_filterbank(sr: int, n_fft: int, n_mels: int = 26) -> np.ndarray:
    key = (sr, n_fft, n_mels)
    cached = _MEL_BANK_CACHE.get(key)
    if cached is not None:
        return cached
    f_lo = 120.0
    f_hi = min(7600.0, sr * 0.48)
    mels = np.linspace(_hz_to_mel(np.array([f_lo]))[0], _hz_to_mel(np.array([f_hi]))[0], n_mels + 2)
    hz = _mel_to_hz(mels)
    bins = np.floor((n_fft + 1) * hz / sr).astype(int)
    bank = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float64)
    for m in range(1, n_mels + 1):
        b_l, b_c, b_r = bins[m - 1], bins[m], bins[m + 1]
        if b_c > b_l:
            bank[m - 1, b_l:b_c] = (np.arange(b_l, b_c) - b_l) / float(b_c - b_l)
        if b_r > b_c:
            bank[m - 1, b_c:b_r] = (b_r - np.arange(b_c, b_r)) / float(b_r - b_c)
    _MEL_BANK_CACHE[key] = bank
    return bank


def compute_speaker_embedding(audio: np.ndarray, sr: int) -> np.ndarray:
    """
    Computes a 13-dim MFCC vocal-tract timbre vector (c1..c13, energy-invariant) over active voiced
    frames so cosine similarity reliably reflects speaker identity rather than loudness.
    """
    trimmed = trim_silence_np(audio, sr, thresh_db=-38.0, pad_sec=0.01)
    if trimmed.size < 256:
        return np.zeros(13, dtype=np.float64)
    # Preserve natural vocal-tract spectral tilt without harsh 0.97 flattening
    sig = trimmed.astype(np.float64)
    n_fft = 1024
    win_len = int(sr * 0.025)
    hop = int(sr * 0.010)
    if sig.size < win_len:
        sig = np.pad(sig, (0, win_len - sig.size))
    window = np.hanning(win_len)
    mel_bank = _get_mel_filterbank(sr, n_fft, n_mels=26)

    global_rms = float(np.sqrt(np.mean(sig * sig))) + 1e-8
    floor = max(0.008, global_rms * 0.14)

    mfccs: list[np.ndarray] = []
    for start in range(0, sig.size - win_len + 1, hop):
        seg = sig[start : start + win_len]
        if float(np.sqrt(np.mean(seg * seg))) < floor:
            continue
        spec = np.fft.rfft(seg * window, n=n_fft)
        power = (np.abs(spec) ** 2) / n_fft
        mel_e = np.maximum(1e-10, mel_bank @ power)
        log_mel = np.log(mel_e)
        ceps = dct(log_mel, type=2, norm="ortho")
        mfccs.append(ceps[1:14])  # 13-dim c1..c13 (exclude c0 loudness)

    if not mfccs:
        return np.zeros(13, dtype=np.float64)
    return np.mean(np.stack(mfccs, axis=0), axis=0)


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na < 1e-9 or nb < 1e-9:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


def verify_speaker_match(
    audio: np.ndarray,
    sr: int,
    persona: str,
    ref_f0: float,
    ref_emb: np.ndarray,
    is_scream: bool,
) -> tuple[bool, dict]:
    """
    Automated acoustic speaker-match gate (STARCREST-160):
    - Enforces gender F0 boundary (female >= 160Hz, male <= 195Hz)
    - Enforces octave proximity (<= 0.65 oct speech, <= 0.95 oct strained scream)
    - Enforces 13-dim MFCC spectral envelope cosine similarity (>= 0.82 speech, >= 0.72 scream)
    """
    clip_f0, voiced_frac = estimate_voiced_f0(audio, sr)
    clip_emb = compute_speaker_embedding(audio, sr)
    sim = cosine_similarity(clip_emb, ref_emb)
    gender = PERSONA_GENDER[persona]

    reasons: list[str] = []
    if clip_f0 <= 0.0:
        reasons.append("unvoiced")
        oct_diff = 9.9
    else:
        if gender == "female" and clip_f0 < 160.0:
            reasons.append(f"female_f0_low({clip_f0:.1f}Hz)")
        if gender == "male" and clip_f0 > 195.0:
            reasons.append(f"male_f0_high({clip_f0:.1f}Hz)")
        oct_diff = abs(math.log2(clip_f0 / max(ref_f0, 40.0)))
        max_oct = 0.95 if is_scream else 0.65
        if oct_diff > max_oct:
            reasons.append(f"oct_diff({oct_diff:.2f}>{max_oct:.2f})")

    min_sim = 0.72 if is_scream else 0.82
    if sim < min_sim:
        reasons.append(f"sim_low({sim:.3f}<{min_sim:.2f})")

    passed = len(reasons) == 0
    return passed, {
        "f0": round(clip_f0, 1),
        "voiced": round(voiced_frac, 2),
        "oct_diff": round(oct_diff, 3),
        "sim": round(sim, 3),
        "speaker_ok": passed,
        "speaker_reasons": reasons,
    }


def evaluate_take(audio: np.ndarray, sr: int, text: str) -> tuple[bool, float, dict]:
    if audio.size == 0 or not np.all(np.isfinite(audio)):
        return False, -999.0, {"dur": 0.0, "peak": 0.0, "rms": 0.0, "active": 0.0}

    trimmed = trim_silence_np(audio, sr, thresh_db=-38.0)
    dur = trimmed.size / float(sr)
    peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0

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
    min_dur = 0.28 if words == 1 else 0.45
    max_dur = max(2.4, words * 0.52 + 1.2)
    target_dur = max(0.55, words * 0.30 + 0.38)

    ok = (
        peak >= 0.05
        and rms >= 0.015
        and active_ratio >= 0.25
        and min_dur <= dur <= max_dur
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
    score = 10.0 - dur_err * 2.5 + active_ratio * 2.0 - bound_pen
    stats = {
        "dur": round(dur, 3),
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "active": round(active_ratio, 3),
        "bounds": [round(min_dur, 2), round(max_dur, 2)],
    }
    return ok, score, stats


def evaluate_death_scream_take(audio: np.ndarray, sr: int, entry_id: str) -> tuple[bool, float, dict]:
    if audio.size == 0 or not np.all(np.isfinite(audio)):
        return False, -999.0, {"dur": 0.0, "peak": 0.0, "rms": 0.0, "active": 0.0}

    trimmed = trim_silence_np(audio, sr, thresh_db=-36.0, pad_sec=0.01)
    dur = trimmed.size / float(sr)
    peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0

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
        and rms >= 0.022
        and active_ratio >= 0.32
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
    if rms < 0.022:
        bound_pen += (0.022 - rms) * 200.0
    if active_ratio < 0.32:
        bound_pen += (0.32 - active_ratio) * 12.0
    score = 10.0 - dur_err * 3.0 + active_ratio * 2.5 + min(rms, 0.25) * 10.0 - bound_pen
    stats = {
        "dur": round(dur, 3),
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "active": round(active_ratio, 3),
        "bounds": [round(min_dur, 2), round(max_dur, 2)],
    }
    return ok, score, stats


def master_helmet_radio(raw_wav: Path, out_mp3: Path, bitrate: str = "64k") -> None:
    """
    Starcrest helmet-radio DSP chain (220-4800Hz presence + subtle visor cavity
    slapback + broadcast loudness -13.5 LUFS + crisp 42ms PTT chirp & 32ms release click).
    ZERO artificial pitch shifting — preserves locked ICL voice actor identity.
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
    Starcrest raw helmet-resonance death scream DSP chain:
    - ZERO PTT chirp and ZERO release click (< 15ms onset latency)
    - ZERO artificial pitch shifting — preserves locked ICL voice actor identity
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


# ---------------------------------------------------------------------------
# Stage 1: Canonical Locked Studio Reference Generation (VoiceDesign-4bit)
# ---------------------------------------------------------------------------

def ensure_reference_voices(rebuild_refs: bool) -> dict[str, dict]:
    """
    Ensures all 4 canonical locked studio reference WAVs exist in `assets_raw/voices/ref_<persona>.wav`
    and computes their canonical voiced F0 and 13-dim MFCC speaker embeddings.
    """
    REF_DIR.mkdir(parents=True, exist_ok=True)
    missing = [
        p for p in PERSONA_ORDER
        if rebuild_refs or not (REF_DIR / f"ref_{p}.wav").exists()
    ]

    if missing:
        from mlx_audio.tts.utils import load_model

        print(f"=== Stage 1: Generating {len(missing)} Canonical Reference Voice(s) via {VOICE_DESIGN_MODEL_ID} ===", flush=True)
        t0 = time.perf_counter()
        vd_model = load_model(VOICE_DESIGN_MODEL_ID)
        print(f"  Loaded VoiceDesign model in {time.perf_counter() - t0:.2f}s", flush=True)

        for persona in missing:
            spec = PERSONA_REF_SPECS[persona]
            lo_f0, hi_f0 = spec["f0_range"]
            mid_f0 = 0.5 * (lo_f0 + hi_f0)
            best_audio: np.ndarray | None = None
            best_sr = 24000
            best_score = -1e9
            best_info: dict = {}

            for take in range(8):
                seed = spec["base_seed"] + take * 131
                mx.random.seed(seed)
                np.random.seed(seed)
                chunks: list[np.ndarray] = []
                sr = 24000
                for res in vd_model.generate_voice_design(
                    text=spec["text"],
                    instruct=spec["instruct"],
                    language="English",
                    temperature=0.58 + (take % 3) * 0.06,
                    max_tokens=260,
                    verbose=False,
                ):
                    chunks.append(np.array(res.audio, dtype=np.float32).reshape(-1))
                    sr = int(res.sample_rate)
                audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
                trimmed = trim_silence_np(audio, sr, thresh_db=-40.0, pad_sec=0.05)
                dur = trimmed.size / float(sr)
                peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
                rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0
                f0, voiced = estimate_voiced_f0(trimmed, sr)

                in_band = lo_f0 <= f0 <= hi_f0
                dur_ok = 3.0 <= dur <= 6.2
                ok = in_band and dur_ok and peak >= 0.08 and rms >= 0.02 and voiced >= 0.45
                f0_pen = 0.0 if in_band else abs(f0 - mid_f0) * 0.15
                dur_pen = 0.0 if dur_ok else abs(dur - 5.0) * 4.0
                score = (10.0 if ok else 0.0) - f0_pen - dur_pen - abs(f0 - mid_f0) * 0.02 + voiced * 2.0

                if score > best_score and trimmed.size > sr:
                    best_score = score
                    best_audio = trimmed
                    best_sr = sr
                    best_info = {"f0": round(f0, 1), "dur": round(dur, 2), "voiced": round(voiced, 2), "take": take, "ok": ok}
                if ok:
                    break

            assert best_audio is not None
            # Peak-normalize reference WAV to -1.5 dBFS cleanly
            peak = float(np.max(np.abs(best_audio)))
            if peak > 1e-4:
                best_audio = best_audio * (0.84 / peak)
            ref_path = REF_DIR / f"ref_{persona}.wav"
            sf.write(str(ref_path), best_audio.astype(np.float32), best_sr)
            print(
                f"  [REF] {persona:<10} -> {ref_path.name} "
                f"f0={best_info['f0']:.1f}Hz (target {lo_f0:.0f}-{hi_f0:.0f}Hz) "
                f"dur={best_info['dur']:.2f}s voiced={best_info['voiced']:.2f} take={best_info['take']} ok={best_info['ok']}",
                flush=True,
            )

        del vd_model
        gc.collect()
        if hasattr(mx, "clear_cache"):
            mx.clear_cache()

    refs: dict[str, dict] = {}
    for persona in PERSONA_ORDER:
        ref_path = REF_DIR / f"ref_{persona}.wav"
        audio, sr = sf.read(str(ref_path), dtype="float32")
        if audio.ndim > 1:
            audio = np.mean(audio, axis=1)
        f0, voiced = estimate_voiced_f0(audio, sr)
        emb = compute_speaker_embedding(audio, sr)
        refs[persona] = {
            "path": ref_path,
            "text": PERSONA_REF_SPECS[persona]["text"],
            "sr": sr,
            "dur": round(audio.size / float(sr), 2),
            "f0": round(f0, 1),
            "voiced": round(voiced, 2),
            "emb": emb,
        }
        print(
            f"  [LOCKED REF] {persona:<10}: f0={f0:.1f}Hz dur={refs[persona]['dur']:.2f}s voiced={voiced:.2f}",
            flush=True,
        )
    return refs


# ---------------------------------------------------------------------------
# Stage 2: Single-Speaker Zero-Shot ICL Voice Cloning (Base-4bit)
# ---------------------------------------------------------------------------

def generate_icl_line_audio(
    model,
    entry: dict[str, str],
    ref_info: dict,
    line_idx: int,
    max_takes: int,
) -> tuple[np.ndarray, int, dict]:
    is_scream = entry["category"] == "death_scream"
    spoken_text = entry["text"].replace("—", " " if is_scream else ", ")
    persona = entry["persona"]

    best_audio: np.ndarray | None = None
    best_sr = 24000
    best_score = -1e9
    best_meta: dict = {}

    effective_takes = max(max_takes, 7) if is_scream else max(max_takes, 5)
    scream_temps = [0.68, 0.74, 0.62, 0.78, 0.65, 0.72, 0.76]
    speech_temps = [0.62, 0.56, 0.68, 0.52, 0.72]

    for take in range(effective_takes):
        seed = 9200 + line_idx * 41 + take * 1013
        mx.random.seed(seed)
        np.random.seed(seed)
        t0 = time.perf_counter()
        chunks: list[np.ndarray] = []
        sr = 24000
        temp = (
            scream_temps[take % len(scream_temps)]
            if is_scream
            else speech_temps[take % len(speech_temps)]
        )
        for metal_attempt in range(5):
            chunks = []
            try:
                for res in model.generate(
                    text=spoken_text,
                    ref_audio=str(ref_info["path"]),
                    ref_text=ref_info["text"],
                    lang_code="english",
                    temperature=temp,
                    top_p=0.90,
                    repetition_penalty=1.08,
                    max_tokens=160 if is_scream else 320,
                    verbose=False,
                ):
                    arr = np.array(res.audio, dtype=np.float32).reshape(-1)
                    chunks.append(arr)
                    sr = int(res.sample_rate)
                break
            except RuntimeError as exc:
                msg = str(exc)
                if metal_attempt < 4 and ("METAL" in msg or "Impacting Interactivity" in msg or "Command buffer" in msg):
                    if hasattr(mx, "clear_cache"):
                        mx.clear_cache()
                    gc.collect()
                    wait_s = 2.0 + metal_attempt * 1.5
                    print(f"    [METAL RETRY {metal_attempt + 1}/4] {entry['id']} take={take} after {wait_s:.1f}s: {msg.splitlines()[0]}", flush=True)
                    time.sleep(wait_s)
                    continue
                raise
            finally:
                if hasattr(mx, "clear_cache"):
                    mx.clear_cache()
        audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        gen_s = round(time.perf_counter() - t0, 2)

        if is_scream:
            dur_ok, base_score, stats = evaluate_death_scream_take(audio, sr, entry["id"])
        else:
            dur_ok, base_score, stats = evaluate_take(audio, sr, entry["text"])

        spk_ok, spk_stats = verify_speaker_match(
            audio, sr, persona, ref_info["f0"], ref_info["emb"], is_scream
        )
        stats.update(spk_stats)
        stats["seed"] = seed
        stats["take"] = take
        stats["gen_s"] = gen_s

        # Combined selection score strongly favors passing BOTH quality and speaker gates
        total_score = (
            base_score
            + spk_stats["sim"] * 12.0
            - spk_stats["oct_diff"] * 6.0
            + (25.0 if (dur_ok and spk_ok) else 0.0)
            + (12.0 if spk_ok else -15.0)
        )
        if total_score > best_score:
            best_score = total_score
            best_audio = audio
            best_sr = sr
            best_meta = stats
        if dur_ok and spk_ok:
            break

    assert best_audio is not None
    return best_audio, best_sr, best_meta


def print_scorecard(refs: dict[str, dict], records: list[dict]) -> None:
    print("\n=== Per-Persona F0 & Speaker Similarity Scorecard (STARCREST-160) ===")
    header = (
        f"{'Persona':<11} | {'Ref F0':>7} | {'Speech F0 (med / range)':<24} | "
        f"{'Scream F0 (med / range)':<24} | {'Speech Sim (avg/min)':<20} | "
        f"{'Scream Sim (avg/min)':<20} | {'Gate':>7}"
    )
    print(header)
    print("-" * len(header))
    for persona in PERSONA_ORDER:
        p_rows = [r for r in records if r["persona"] == persona]
        sp_rows = [r for r in p_rows if r["category"] != "death_scream"]
        sc_rows = [r for r in p_rows if r["category"] == "death_scream"]

        sp_f0s = [r["f0"] for r in sp_rows if r["f0"] > 0]
        sc_f0s = [r["f0"] for r in sc_rows if r["f0"] > 0]
        sp_sims = [r["sim"] for r in sp_rows]
        sc_sims = [r["sim"] for r in sc_rows]

        sp_f0_str = (
            f"{np.median(sp_f0s):5.1f} ({min(sp_f0s):.0f}-{max(sp_f0s):.0f}Hz)"
            if sp_f0s else "n/a"
        )
        sc_f0_str = (
            f"{np.median(sc_f0s):5.1f} ({min(sc_f0s):.0f}-{max(sc_f0s):.0f}Hz)"
            if sc_f0s else "n/a"
        )
        sp_sim_str = (
            f"{np.mean(sp_sims):.3f} / {min(sp_sims):.3f}"
            if sp_sims else "n/a"
        )
        sc_sim_str = (
            f"{np.mean(sc_sims):.3f} / {min(sc_sims):.3f}"
            if sc_sims else "n/a"
        )
        passed = sum(1 for r in p_rows if r["speaker_ok"])
        print(
            f"{persona:<11} | {refs[persona]['f0']:5.1f}Hz | {sp_f0_str:<24} | "
            f"{sc_f0_str:<24} | {sp_sim_str:<20} | {sc_sim_str:<20} | {passed:>2}/{len(p_rows):<2}"
        )
    print("", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build Starcrest v19.3b two-stage ICL voice-cloned squad voice & death scream pack."
    )
    parser.add_argument("--ids", type=str, default="", help="Optional comma-separated subset of voice IDs to regenerate.")
    parser.add_argument("--bitrate", type=str, default="64k", help="Output MP3 bitrate (default: 64k).")
    parser.add_argument("--max-takes", type=int, default=5, help="Max candidate takes per line (default: 5).")
    parser.add_argument("--rebuild-refs", action="store_true", help="Force regenerate the 4 canonical reference WAVs.")
    parser.add_argument("--resume", action="store_true", help="Reuse cached clips from assets_raw/voices/v19_3b_cache when ref WAVs are unchanged.")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    subset = {s.strip() for s in args.ids.split(",") if s.strip()} if args.ids else None

    print(
        f"=== Starcrest v19.3b — Building {len(VOICE_LINES)}-Line Locked-Speaker ICL Neural Voice Pack ===",
        flush=True,
    )

    refs = ensure_reference_voices(rebuild_refs=args.rebuild_refs)

    from mlx_audio.tts.utils import load_model

    print(f"=== Stage 2: Loading ICL Voice Cloning Base Model ({BASE_CLONE_MODEL_ID}) ===", flush=True)
    t_load = time.perf_counter()
    base_model = load_model(BASE_CLONE_MODEL_ID)
    print(f"  Loaded Qwen3-TTS Base model in {time.perf_counter() - t_load:.2f}s", flush=True)

    manifest_path = OUT_DIR / "manifest.json"
    existing_by_id: dict[str, dict] = {}
    if subset and manifest_path.exists():
        old = json.loads(manifest_path.read_text(encoding="utf-8"))
        for row in old.get("lines", []):
            existing_by_id[row["id"]] = row

    cache_dir = REF_DIR / "v19_3b_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    ref_mtimes = {p: round((REF_DIR / f"ref_{p}.wav").stat().st_mtime, 3) for p in PERSONA_ORDER}

    lines_out: list[dict] = []
    scorecard_records: list[dict] = []
    t_all = time.perf_counter()

    with tempfile.TemporaryDirectory(prefix="starcrest-v19-3b-voices-") as tmp:
        tmp_dir = Path(tmp)
        for idx, entry in enumerate(VOICE_LINES):
            lid = entry["id"]
            out_mp3 = OUT_DIR / f"{lid}.mp3"
            cache_file = cache_dir / f"{lid}.json"

            if args.resume and not subset and out_mp3.exists() and cache_file.exists():
                try:
                    cached = json.loads(cache_file.read_text(encoding="utf-8"))
                    if (
                        cached.get("ref_mtime") == ref_mtimes[entry["persona"]]
                        and cached.get("text") == entry["text"]
                        and cached.get("persona") == entry["persona"]
                    ):
                        row = {
                            "id": lid,
                            "persona": entry["persona"],
                            "category": entry["category"],
                            "text": entry["text"],
                            "file": f"audio/voices/{lid}.mp3",
                            "durationSec": cached["durationSec"],
                        }
                        if "mapId" in entry:
                            row["mapId"] = entry["mapId"]
                        lines_out.append(row)
                        scorecard_records.append(cached["scorecard"])
                        print(
                            f"  [{idx + 1:02d}/{len(VOICE_LINES)}] {lid:<28} ({entry['persona']:<10}) "
                            f"CACHED f0={cached['scorecard']['f0']:5.1f}Hz sim={cached['scorecard']['sim']:.3f}",
                            flush=True,
                        )
                        continue
                except Exception:
                    pass

            if subset and lid not in subset:
                if out_mp3.exists():
                    dur = existing_by_id.get(lid, {}).get("durationSec") or ffprobe_duration(out_mp3)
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

            audio, sr, meta = generate_icl_line_audio(
                base_model, entry, refs[entry["persona"]], idx, args.max_takes
            )
            raw_wav = tmp_dir / f"{lid}.wav"
            sf.write(str(raw_wav), audio, sr)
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

            rec = {
                "id": lid,
                "persona": entry["persona"],
                "category": entry["category"],
                "f0": meta["f0"],
                "sim": meta["sim"],
                "oct_diff": meta["oct_diff"],
                "speaker_ok": meta["speaker_ok"],
                "reasons": meta["speaker_reasons"],
            }
            scorecard_records.append(rec)
            cache_file.write_text(
                json.dumps(
                    {
                        "id": lid,
                        "persona": entry["persona"],
                        "text": entry["text"],
                        "ref_mtime": ref_mtimes[entry["persona"]],
                        "durationSec": dur,
                        "scorecard": rec,
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
            if (idx + 1) % 4 == 0:
                gc.collect()
                if hasattr(mx, "clear_cache"):
                    mx.clear_cache()
            status_tag = "OK" if meta["speaker_ok"] else f"WARN({','.join(meta['speaker_reasons'])})"
            print(
                f"  [{idx + 1:02d}/{len(VOICE_LINES)}] {lid:<28} ({entry['persona']:<10}) "
                f"take={meta['take']} f0={meta['f0']:5.1f}Hz sim={meta['sim']:.3f} "
                f"out={dur:.2f}s {sz / 1024:.1f}KB ({meta['gen_s']:.1f}s) [{status_tag}]",
                flush=True,
            )

    if not subset:
        for retired in RETIRED_FILES:
            p = OUT_DIR / retired
            if p.exists():
                p.unlink()
                print(f"  [RETIRED] Removed obsolete {retired}", flush=True)

    manifest = {
        "version": MANIFEST_VERSION,
        "engine": ENGINE_TAG,
        "count": len(lines_out),
        "lines": lines_out,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    if scorecard_records:
        print_scorecard(refs, scorecard_records)

    total_bytes = sum((OUT_DIR / f"{row['id']}.mp3").stat().st_size for row in lines_out)
    total_mib = total_bytes / (1024 * 1024)
    print(
        f"Done in {time.perf_counter() - t_all:.1f}s: {len(lines_out)} ICL voice MP3s -> "
        f"public/audio/voices/ ({total_bytes / 1024:.1f} KB = {total_mib:.3f} MiB / {BUDGET_MIB:.2f} MiB budget)",
        flush=True,
    )
    if total_mib > BUDGET_MIB:
        raise RuntimeError(f"Voice pack exceeded {BUDGET_MIB:.2f} MiB budget: {total_mib:.3f} MiB")

    # Save scorecard artifact JSON to assets_raw/voices/scorecard.json for auditability
    if scorecard_records:
        scorecard_path = REF_DIR / "scorecard.json"
        scorecard_path.write_text(
            json.dumps(
                {
                    "refs": {
                        p: {"f0": refs[p]["f0"], "dur": refs[p]["dur"], "voiced": refs[p]["voiced"]}
                        for p in PERSONA_ORDER
                    },
                    "records": scorecard_records,
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
