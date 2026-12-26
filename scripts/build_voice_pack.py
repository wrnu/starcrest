#!/usr/bin/env python3
"""
Starcrest v8 — Local Neural Sci-Fi Helmet-Radio Squad Voice Pack Builder (STARCREST-038)

Uses Apple Silicon MLX (`mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit`, Apache-2.0)
plus `ffmpeg` broadcast helmet-radio mastering to generate all 40 tactical squad callouts
across 4 distinct acted personas into `public/audio/voices/*.mp3` + `manifest.json`.
"""

from __future__ import annotations

import argparse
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

MODEL_ID = "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit"
ENGINE_TAG = "qwen3-tts-12hz-1.7b-voicedesign"
BUDGET_MIB = 0.90

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "public" / "audio" / "voices"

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

VOICE_LINES: list[dict[str, str]] = [
    # deploy (4) — played once at match start
    {"id": "deploy_01", "persona": "vanguard_f", "category": "deploy", "text": "Drop-jets hot! Mistfall Valley is ours."},
    {"id": "deploy_02", "persona": "command_m", "category": "deploy", "text": "Systems green—hit the ridge!"},
    {"id": "deploy_03", "persona": "recon_f", "category": "deploy", "text": "Ski-rails locked. Moving out!"},
    {"id": "deploy_04", "persona": "heavy_m", "category": "deploy", "text": "All units, push the valley floor!"},
    # flag_grab (4)
    {"id": "flag_grab_01", "persona": "vanguard_f", "category": "flag_grab", "text": "I've got their flag! Escort me home!"},
    {"id": "flag_grab_02", "persona": "recon_f", "category": "flag_grab", "text": "Flag secured—burning back to base!"},
    {"id": "flag_grab_03", "persona": "command_m", "category": "flag_grab", "text": "Alert! Enemy took our flag—intercept!"},
    {"id": "flag_grab_04", "persona": "heavy_m", "category": "flag_grab", "text": "Our flag is loose, cut them off!"},
    # flag_drop (2) — NEW v10
    {"id": "flag_drop_01", "persona": "recon_f", "category": "flag_drop", "text": "Enemy flag is loose—grab it!"},
    {"id": "flag_drop_02", "persona": "command_m", "category": "flag_drop", "text": "Our flag is down in the valley—return it now!"},
    # flag_return (2) — NEW v10
    {"id": "flag_return_01", "persona": "vanguard_f", "category": "flag_return", "text": "Our flag is back on the stand!"},
    {"id": "flag_return_02", "persona": "command_m", "category": "flag_return", "text": "Flag returned—stand is secure!"},
    # flag_capture (4)
    {"id": "flag_capture_01", "persona": "vanguard_f", "category": "flag_capture", "text": "Touchdown! Point on the board!"},
    {"id": "flag_capture_02", "persona": "command_m", "category": "flag_capture", "text": "Flag captured—keep the pressure on!"},
    {"id": "flag_capture_03", "persona": "recon_f", "category": "flag_capture", "text": "Objective complete! Outstanding run!"},
    {"id": "flag_capture_04", "persona": "heavy_m", "category": "flag_capture", "text": "Score confirmed—re-arm and push!"},
    # gen_down (2) — NEW v10
    {"id": "gen_down_01", "persona": "command_m", "category": "gen_down", "text": "Our generator is down! Terminals and turrets offline!"},
    {"id": "gen_down_02", "persona": "heavy_m", "category": "gen_down", "text": "Enemy generator destroyed! Push their base now!"},
    # gen_up (2) — NEW v10
    {"id": "gen_up_01", "persona": "vanguard_f", "category": "gen_up", "text": "Generator back online—base defenses active!"},
    {"id": "gen_up_02", "persona": "command_m", "category": "gen_up", "text": "Base power restored—terminals are live!"},
    # base_attack (2) — NEW v10
    {"id": "base_attack_01", "persona": "heavy_m", "category": "base_attack", "text": "Hostiles breaching our base perimeter!"},
    {"id": "base_attack_02", "persona": "command_m", "category": "base_attack", "text": "Enemy raider at our generator—need backup!"},
    # carrier_down (2) — NEW v10
    {"id": "carrier_down_01", "persona": "recon_f", "category": "carrier_down", "text": "Enemy flag carrier eliminated!"},
    {"id": "carrier_down_02", "persona": "vanguard_f", "category": "carrier_down", "text": "Carrier down! Recover our flag!"},
    # skyshot (4)
    {"id": "skyshot_01", "persona": "vanguard_f", "category": "skyshot", "text": "Mid-air direct! Skyshot confirmed!"},
    {"id": "skyshot_02", "persona": "recon_f", "category": "skyshot", "text": "Bullseye in flight—incredible shot!"},
    {"id": "skyshot_03", "persona": "command_m", "category": "skyshot", "text": "Pulled him right out of the sky!"},
    {"id": "skyshot_04", "persona": "heavy_m", "category": "skyshot", "text": "Clean airshot! That's going on the reel!"},
    # repair_gen (2) — NEW v10
    {"id": "repair_gen_01", "persona": "command_m", "category": "repair_gen", "text": "Moving to repair our generator—cover me!"},
    {"id": "repair_gen_02", "persona": "vanguard_f", "category": "repair_gen", "text": "Patching up base power now!"},
    # quick_comms (8) — expanded VGS
    {"id": "quick_comms_01", "persona": "vanguard_f", "category": "quick_comms", "text": "Scrap!"},
    {"id": "quick_comms_02", "persona": "vanguard_f", "category": "quick_comms", "text": "I have the flag—cover me!"},
    {"id": "quick_comms_03", "persona": "vanguard_f", "category": "quick_comms", "text": "Defend our flag!"},
    {"id": "quick_comms_04", "persona": "vanguard_f", "category": "quick_comms", "text": "Thanks—owe you one!"},
    {"id": "quick_comms_05", "persona": "vanguard_f", "category": "quick_comms", "text": "Attack their base!"},
    {"id": "quick_comms_06", "persona": "vanguard_f", "category": "quick_comms", "text": "Need cover, coming in hot!"},
    {"id": "quick_comms_07", "persona": "vanguard_f", "category": "quick_comms", "text": "Repair our generator!"},
    {"id": "quick_comms_08", "persona": "vanguard_f", "category": "quick_comms", "text": "Flag is loose—grab it!"},
]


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


def trim_silence_np(audio: np.ndarray, sr: int, thresh_db: float = -38.0) -> np.ndarray:
    if audio.size == 0:
        return audio
    thresh = 10.0 ** (thresh_db / 20.0)
    mask = np.abs(audio) > thresh
    if not np.any(mask):
        return audio
    idx = np.flatnonzero(mask)
    pad = int(0.03 * sr)
    lo = max(0, int(idx[0]) - pad)
    hi = min(audio.size, int(idx[-1]) + pad)
    return audio[lo:hi]


def evaluate_take(audio: np.ndarray, sr: int, text: str) -> tuple[bool, float, dict]:
    if audio.size == 0 or not np.all(np.isfinite(audio)):
        return False, -999.0, {"dur": 0.0, "peak": 0.0, "rms": 0.0, "active": 0.0}

    trimmed = trim_silence_np(audio, sr, thresh_db=-38.0)
    dur = trimmed.size / float(sr)
    peak = float(np.max(np.abs(trimmed))) if trimmed.size else 0.0
    rms = float(np.sqrt(np.mean(trimmed ** 2))) if trimmed.size else 0.0

    # Active speech ratio (20ms frames above -34dB relative to peak)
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
    max_dur = max(2.2, words * 0.52 + 1.1)
    target_dur = max(0.55, words * 0.30 + 0.38)

    ok = (
        peak >= 0.05
        and rms >= 0.015
        and active_ratio >= 0.25
        and min_dur <= dur <= max_dur
    )
    # Higher score is better: reward clean duration match + solid speech density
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


def master_helmet_radio(raw_wav: Path, out_mp3: Path, bitrate: str = "64k") -> None:
    """
    Upgraded Starcrest v8 helmet-radio DSP chain (220-4800Hz presence + subtle visor cavity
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


def generate_line_audio(model, entry: dict[str, str], line_idx: int, max_takes: int) -> tuple[np.ndarray, int, dict]:
    spoken_text = entry["text"].replace("—", ", ")
    instruct = PERSONA_INSTRUCTIONS[entry["persona"]]
    best_audio: np.ndarray | None = None
    best_sr = 24000
    best_score = -1e9
    best_meta: dict = {}

    for take in range(max_takes):
        seed = 8100 + line_idx * 37 + take * 1009
        mx.random.seed(seed)
        np.random.seed(seed)
        t0 = time.perf_counter()
        chunks: list[np.ndarray] = []
        sr = 24000
        for res in model.generate_voice_design(
            text=spoken_text,
            instruct=instruct,
            language="English",
            temperature=0.62 if take == 0 else (0.55 if take == 1 else 0.70),
            max_tokens=320,
            verbose=False,
        ):
            arr = np.array(res.audio, dtype=np.float32).reshape(-1)
            chunks.append(arr)
            sr = int(res.sample_rate)
        audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        gen_s = round(time.perf_counter() - t0, 2)
        ok, score, stats = evaluate_take(audio, sr, entry["text"])
        stats["seed"] = seed
        stats["take"] = take
        stats["gen_s"] = gen_s
        if score > best_score:
            best_score = score
            best_audio = audio
            best_sr = sr
            best_meta = stats
        if ok:
            break

    assert best_audio is not None
    return best_audio, best_sr, best_meta


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Starcrest v8 neural squad voice pack.")
    parser.add_argument("--ids", type=str, default="", help="Optional comma-separated subset of voice IDs to regenerate.")
    parser.add_argument("--bitrate", type=str, default="64k", help="Output MP3 bitrate (default: 64k).")
    parser.add_argument("--max-takes", type=int, default=3, help="Max candidate takes per line (default: 3).")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    subset = {s.strip() for s in args.ids.split(",") if s.strip()} if args.ids else None

    print("=== Starcrest v8 — Building 40-Line Neural Squad Voice Pack (STARCREST-038) ===")
    print(f"  Model: {MODEL_ID}")

    from mlx_audio.tts.utils import load_model

    t_load = time.perf_counter()
    model = load_model(MODEL_ID)
    print(f"  Loaded Qwen3-TTS model in {time.perf_counter() - t_load:.2f}s")

    manifest_path = OUT_DIR / "manifest.json"
    existing_by_id: dict[str, dict] = {}
    if subset and manifest_path.exists():
        old = json.loads(manifest_path.read_text(encoding="utf-8"))
        for row in old.get("lines", []):
            existing_by_id[row["id"]] = row

    lines_out: list[dict] = []
    t_all = time.perf_counter()

    with tempfile.TemporaryDirectory(prefix="starcrest-v8-voices-") as tmp:
        tmp_dir = Path(tmp)
        for idx, entry in enumerate(VOICE_LINES):
            lid = entry["id"]
            out_mp3 = OUT_DIR / f"{lid}.mp3"

            if subset and lid not in subset:
                if out_mp3.exists():
                    dur = existing_by_id.get(lid, {}).get("durationSec") or ffprobe_duration(out_mp3)
                    lines_out.append({
                        "id": lid,
                        "persona": entry["persona"],
                        "category": entry["category"],
                        "text": entry["text"],
                        "file": f"audio/voices/{lid}.mp3",
                        "durationSec": dur,
                    })
                    continue

            audio, sr, meta = generate_line_audio(model, entry, idx, args.max_takes)
            raw_wav = tmp_dir / f"{lid}.wav"
            sf.write(str(raw_wav), audio, sr)
            master_helmet_radio(raw_wav, out_mp3, bitrate=args.bitrate)
            dur = ffprobe_duration(out_mp3)
            sz = out_mp3.stat().st_size

            lines_out.append({
                "id": lid,
                "persona": entry["persona"],
                "category": entry["category"],
                "text": entry["text"],
                "file": f"audio/voices/{lid}.mp3",
                "durationSec": dur,
            })
            print(
                f"  [{idx + 1:02d}/{len(VOICE_LINES)}] {lid:<16} ({entry['persona']:<10}) "
                f"take={meta['take']} raw={meta['dur']:.2f}s out={dur:.2f}s "
                f"{sz / 1024:.1f}KB ({meta['gen_s']:.1f}s)",
                flush=True,
            )

    manifest = {
        "version": 3,
        "engine": ENGINE_TAG,
        "count": len(lines_out),
        "lines": lines_out,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum((OUT_DIR / f"{row['id']}.mp3").stat().st_size for row in lines_out)
    total_mib = total_bytes / (1024 * 1024)
    print(
        f"Done in {time.perf_counter() - t_all:.1f}s: {len(lines_out)} neural voice MP3s -> "
        f"public/audio/voices/ ({total_bytes / 1024:.1f} KB = {total_mib:.3f} MiB / {BUDGET_MIB:.2f} MiB budget)"
    )
    if total_mib > BUDGET_MIB:
        raise RuntimeError(f"Voice pack exceeded {BUDGET_MIB:.2f} MiB budget: {total_mib:.3f} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
