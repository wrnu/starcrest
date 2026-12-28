#!/usr/bin/env python3
"""
Starcrest v8 — Local Neural Combat, Foley & Seamless Loop SFX Pack Builder (STARCREST-039)

Uses Apple Silicon MLX (`mlx-community/stable-audio-3-small-sfx`, Stability AI Community License)
with automated multi-seed quality scoring and `ffmpeg` mastering to generate all 32 core
neural SFX keys (26 one-shots + 6 seamless loops) into `public/audio/sfx/*.mp3` + `manifest.json`.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

import mlx.core as mx
import numpy as np
import soundfile as sf

MODEL_ID = "mlx-community/stable-audio-3-small-sfx"
ENGINE_TAG = "stable-audio-3-small-sfx"
BUDGET_MIB = 2.25
SAMPLE_RATE = 44100

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "public" / "audio" / "sfx"


@dataclass(frozen=True)
class SfxSpec:
    key: str
    prompt: str
    variants: int
    loop: bool
    gen_dur: float
    out_dur: float  # max dur for one-shots, exact loop dur for loops
    min_dur: float  # minimum dur for one-shots
    bitrate: str
    target_lufs: float
    stereo: bool = False
    fade_sec: float = 0.60  # overlap-add fade for loops
    eq_filter: str = "highpass=f=35"
    gain_scale: float = 1.0
    seed_base: int = 100
    centroid_range: tuple[float, float] = (250.0, 9000.0)


SFX_SPECS: list[SfxSpec] = [
    # --- Weapons (3 keys, 3 variants each = 9) ---
    SfxSpec(
        key="fire_discus",
        prompt=(
            "Sci-fi electromagnetic railgun plasma disc launcher firing, crisp high-energy magnetic snap, "
            "spinning plasma disc whoosh, punchy pneumatic recoil, tight isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=2.2, out_dur=0.85, min_dur=0.30,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=40,equalizer=f=95:t=q:w=1.1:g=2.5,equalizer=f=2800:t=q:w=1.2:g=2.0",
        seed_base=137, centroid_range=(600.0, 7500.0),
    ),
    SfxSpec(
        key="fire_chaingun",
        prompt=(
            "Single sharp heavy rotary chaingun cannon gunshot blast, tight punchy ballistic crack, "
            "mechanical bolt snap, dry close-mic military weapon fire, isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.4, out_dur=0.28, min_dur=0.10,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=55,equalizer=f=150:t=q:w=1.2:g=2.0,equalizer=f=2400:t=q:w=1.3:g=2.5",
        seed_base=211, centroid_range=(700.0, 7500.0),
    ),
    SfxSpec(
        key="fire_grenade",
        prompt=(
            "Tactical 40mm grenade launcher firing, deep hollow pneumatic tube thump, mechanical drum click, "
            "compressed air pop, crisp isolated weapon sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.8, out_dur=0.52, min_dur=0.22,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=38,equalizer=f=110:t=q:w=1.0:g=3.0,equalizer=f=1800:t=q:w=1.2:g=1.5",
        seed_base=307, centroid_range=(300.0, 5500.0),
    ),

    # --- Handling (4 keys, 1+1+1+2 = 5) ---
    SfxSpec(
        key="weapon_switch_discus",
        prompt=(
            "Futuristic sci-fi weapon equip latch click with brief electromagnetic capacitor charge hum, "
            "crisp mechanical lock, short isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.38, min_dur=0.12,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=120,equalizer=f=2600:t=q:w=1.4:g=2.0",
        seed_base=401, centroid_range=(700.0, 8000.0),
    ),
    SfxSpec(
        key="weapon_switch_chaingun",
        prompt=(
            "Heavy steel rotary minigun bolt rack and mechanical metal clack latch when equipping weapon, "
            "tight dry foley sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.40, min_dur=0.12,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=100,equalizer=f=1800:t=q:w=1.3:g=2.0",
        seed_base=421, centroid_range=(600.0, 7500.0),
    ),
    SfxSpec(
        key="weapon_switch_grenade",
        prompt=(
            "Tactical rotary grenade launcher cylinder click and breech lock snap, "
            "crisp dry mechanical metal handling foley sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.38, min_dur=0.12,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=100,equalizer=f=2100:t=q:w=1.3:g=2.0",
        seed_base=443, centroid_range=(600.0, 7500.0),
    ),
    SfxSpec(
        key="dry_fire",
        prompt=(
            "Sharp metallic empty firearm trigger dry fire click snap, "
            "very short crisp dry mechanical pin click sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.0, out_dur=0.22, min_dur=0.06,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=180,equalizer=f=3200:t=q:w=1.4:g=2.5",
        seed_base=467, centroid_range=(900.0, 9500.0),
    ),

    # --- Explosions (2 keys, 3 each = 6) ---
    SfxSpec(
        key="explode_discus",
        prompt=(
            "Sci-fi plasma disc explosion impact, sharp high-energy shockwave crack, deep sub-bass boom, "
            "electric ionized crackle and alpine snow debris tail, isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=3.0, out_dur=1.75, min_dur=0.70,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=28,equalizer=f=70:t=q:w=0.9:g=2.5,equalizer=f=3200:t=q:w=1.2:g=2.0",
        seed_base=509, centroid_range=(350.0, 6500.0),
    ),
    SfxSpec(
        key="explode_grenade",
        prompt=(
            "Powerful military fragmentation grenade explosion outdoors in snowy mountains, massive sub-bass "
            "concussion boom, sharp shrapnel shock crack, flying snow gravel and debris tail, no music"
        ),
        variants=3, loop=False, gen_dur=3.2, out_dur=2.05, min_dur=0.85,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=26,equalizer=f=60:t=q:w=0.9:g=3.0,equalizer=f=2600:t=q:w=1.2:g=2.0",
        seed_base=19, centroid_range=(280.0, 6000.0),
    ),

    # --- Impacts & Bounces (6 keys: 3x3 + 3x2 = 15) ---
    SfxSpec(
        key="impact_bullet_snow",
        prompt=(
            "Bullet striking packed snow bank, crisp soft snowy thud and icy powder puff impact, "
            "short isolated foley sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.2, out_dur=0.34, min_dur=0.09,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=60,lowpass=f=9000",
        seed_base=601, centroid_range=(300.0, 6000.0),
    ),
    SfxSpec(
        key="impact_bullet_rock",
        prompt=(
            "Bullet impact ricochet hitting hard granite cliff rock, sharp stone chip crack and pebble scatter, "
            "short dry foley sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.2, out_dur=0.34, min_dur=0.09,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=85,equalizer=f=2200:t=q:w=1.2:g=2.0",
        seed_base=631, centroid_range=(600.0, 8000.0),
    ),
    SfxSpec(
        key="impact_bullet_metal",
        prompt=(
            "Bullet striking thick steel armor plate, sharp metallic ricochet ping spark and crisp clink, "
            "short isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.3, out_dur=0.38, min_dur=0.10,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=120,equalizer=f=3400:t=q:w=1.4:g=2.5",
        seed_base=661, centroid_range=(800.0, 9500.0),
    ),
    SfxSpec(
        key="bounce_snow",
        prompt=(
            "Heavy metal grenade canister bouncing once off packed alpine snow, muted low thump and snowy crunch, "
            "short isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.2, out_dur=0.35, min_dur=0.10,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=50,lowpass=f=7500",
        seed_base=701, centroid_range=(250.0, 5500.0),
    ),
    SfxSpec(
        key="bounce_rock",
        prompt=(
            "Metal grenade canister bouncing once off hard granite rock, sharp dense clack and stone knock, "
            "short isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.2, out_dur=0.35, min_dur=0.10,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=75,equalizer=f=1400:t=q:w=1.3:g=2.0",
        seed_base=727, centroid_range=(450.0, 7500.0),
    ),
    SfxSpec(
        key="bounce_metal",
        prompt=(
            "Heavy steel grenade canister bouncing once off hollow metal deck plate, resonant metallic clank clang, "
            "short isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.42, min_dur=0.12,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=90,equalizer=f=1900:t=q:w=1.3:g=2.0",
        seed_base=751, centroid_range=(550.0, 8500.0),
    ),

    # --- Projectile Whiz (1 key, 3 variants = 3) ---
    SfxSpec(
        key="whiz_by",
        prompt=(
            "High-speed sci-fi projectile flying closely past ear, fast sharp Doppler air tear whoosh whiz pass-by, "
            "brief dramatic flyby sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.4, out_dur=0.48, min_dur=0.16,
        bitrate="80k", target_lufs=-16.0,
        eq_filter="highpass=f=80,equalizer=f=1800:t=q:w=1.1:g=2.0",
        seed_base=809, centroid_range=(500.0, 8000.0),
    ),

    # --- Footsteps & Landings (6 keys: 3x3 + 3x2 = 15) ---
    SfxSpec(
        key="footstep_snow",
        prompt=(
            "Single armored tactical boot footstep crunching in crisp alpine snow, clean close foley step, "
            "isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.1, out_dur=0.30, min_dur=0.09,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=65,equalizer=f=1600:t=q:w=1.0:g=1.5",
        seed_base=907, centroid_range=(350.0, 7500.0),
    ),
    SfxSpec(
        key="footstep_rock",
        prompt=(
            "Single heavy armored tactical boot footstep on solid granite rock gravel, crisp gritty heel strike, "
            "isolated foley sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.1, out_dur=0.28, min_dur=0.08,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=70,equalizer=f=1400:t=q:w=1.2:g=1.5",
        seed_base=937, centroid_range=(450.0, 7500.0),
    ),
    SfxSpec(
        key="footstep_metal",
        prompt=(
            "Single heavy armored boot footstep on industrial steel catwalk grating, firm metallic thud clank, "
            "isolated foley sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.1, out_dur=0.30, min_dur=0.09,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=70,equalizer=f=1200:t=q:w=1.3:g=2.0",
        seed_base=967, centroid_range=(400.0, 8000.0),
    ),
    SfxSpec(
        key="land_snow",
        prompt=(
            "Heavy armored sci-fi trooper landing hard from jump onto deep alpine snow, punchy low impact thud "
            "and snow crunch spray, isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.5, out_dur=0.48, min_dur=0.16,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=40,equalizer=f=90:t=q:w=1.0:g=2.5",
        seed_base=1009, centroid_range=(250.0, 6500.0),
    ),
    SfxSpec(
        key="land_rock",
        prompt=(
            "Heavy armored trooper landing hard from jump onto rocky mountain ground, solid low impact thump "
            "and gravel stone crunch, isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.5, out_dur=0.45, min_dur=0.15,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=45,equalizer=f=100:t=q:w=1.0:g=2.5",
        seed_base=1031, centroid_range=(300.0, 6500.0),
    ),
    SfxSpec(
        key="land_metal",
        prompt=(
            "Heavy armored sci-fi soldier landing hard onto steel base platform, deep metallic clang impact "
            "and armor rattle, isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.6, out_dur=0.50, min_dur=0.18,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=45,equalizer=f=110:t=q:w=1.0:g=2.0,equalizer=f=1500:t=q:w=1.3:g=1.5",
        seed_base=1061, centroid_range=(350.0, 7500.0),
    ),

    # --- Movement & Jet One-Shots (4 keys, 2 each = 8) ---
    SfxSpec(
        key="jump_push",
        prompt=(
            "Sci-fi powered armor leg servo boost jump push-off, quick pneumatic hydraulic burst and boot lift, "
            "short punchy sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.38, min_dur=0.12,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=55,equalizer=f=220:t=q:w=1.1:g=2.0",
        seed_base=1103, centroid_range=(350.0, 7000.0),
    ),
    SfxSpec(
        key="ski_catch_bite",
        prompt=(
            "Sharp ski metal edge biting hard into icy alpine snow slope while carving, crisp short icy scrape "
            "shing and snow spray burst, isolated foley sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.40, min_dur=0.14,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=120,equalizer=f=2600:t=q:w=1.2:g=2.0",
        seed_base=1129, centroid_range=(700.0, 9000.0),
    ),
    SfxSpec(
        key="jet_ignite",
        prompt=(
            "Compact tactical jetpack thruster ignition whoomph, sudden flame afterburner burst and compressed "
            "turbine spool start, isolated sci-fi sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.6, out_dur=0.52, min_dur=0.18,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=40,equalizer=f=120:t=q:w=1.0:g=2.5",
        seed_base=1151, centroid_range=(300.0, 6500.0),
    ),
    SfxSpec(
        key="jet_stop",
        prompt=(
            "Compact tactical jetpack thruster shutoff vent hiss, brief pressurized steam air release and quick "
            "turbine wind-down, isolated sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.42, min_dur=0.14,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=140,equalizer=f=2200:t=q:w=1.2:g=1.5",
        seed_base=1181, centroid_range=(500.0, 8500.0),
    ),

    # --- Continuous Seamless Loops (6 keys, 1 each = 6) ---
    SfxSpec(
        key="ski_snow_loop",
        prompt=(
            "Continuous steady fast downhill skiing carving across crisp packed alpine snow, constant smooth "
            "snow glide hiss and subtle icy edge friction, uniform seamless texture, no music, no voices"
        ),
        variants=1, loop=True, gen_dur=6.5, out_dur=3.4, min_dur=3.0,
        bitrate="96k", target_lufs=-16.5, fade_sec=0.62,
        eq_filter="highpass=f=110,equalizer=f=2400:t=q:w=1.0:g=1.5",
        seed_base=202, centroid_range=(700.0, 9500.0),
    ),
    SfxSpec(
        key="ski_rock_loop",
        prompt=(
            "Continuous steady metal ski blades scraping rapidly over rough rocky alpine gravel and stone, "
            "constant gritty sliding friction texture, uniform steady intensity, no music, no voices"
        ),
        variants=1, loop=True, gen_dur=6.5, out_dur=3.4, min_dur=3.0,
        bitrate="96k", target_lufs=-16.5, fade_sec=0.62,
        eq_filter="highpass=f=95,equalizer=f=1400:t=q:w=1.1:g=1.5",
        seed_base=1217, centroid_range=(500.0, 8500.0),
    ),
    SfxSpec(
        key="ski_metal_loop",
        prompt=(
            "Continuous steady steel ski rails gliding smoothly at high speed over industrial metal deck ramp, "
            "constant metallic rail slide hum and bright friction hiss, uniform steady texture, no music"
        ),
        variants=1, loop=True, gen_dur=6.5, out_dur=3.4, min_dur=3.0,
        bitrate="96k", target_lufs=-16.5, fade_sec=0.62,
        eq_filter="highpass=f=120,equalizer=f=2600:t=q:w=1.2:g=1.5",
        seed_base=1249, centroid_range=(650.0, 9500.0),
    ),
    SfxSpec(
        key="jet_loop",
        prompt=(
            "Continuous steady sci-fi tactical jetpack rocket thruster burn and turbine afterburner roar, "
            "powerful constant jet engine exhaust thrust, smooth uniform steady intensity, no music, no voices"
        ),
        variants=1, loop=True, gen_dur=6.5, out_dur=3.4, min_dur=3.0,
        bitrate="96k", target_lufs=-16.0, fade_sec=0.62,
        eq_filter="highpass=f=45,equalizer=f=160:t=q:w=1.0:g=2.0,equalizer=f=1800:t=q:w=1.2:g=1.5",
        seed_base=55, centroid_range=(220.0, 6500.0),
    ),
    SfxSpec(
        key="chaingun_spin_loop",
        prompt=(
            "Continuous steady electric rotary gatling chaingun barrel motor spinning freely without firing, "
            "smooth mechanical whirring turbine hum and gear whirr, uniform constant RPM, no gunshots, no music"
        ),
        variants=1, loop=True, gen_dur=5.5, out_dur=2.4, min_dur=2.0,
        bitrate="96k", target_lufs=-17.0, fade_sec=0.50,
        eq_filter="highpass=f=70,equalizer=f=650:t=q:w=1.2:g=2.0",
        seed_base=1301, centroid_range=(250.0, 6500.0),
    ),
    SfxSpec(
        key="wind_alpine_loop",
        prompt=(
            "Continuous stereo high-altitude alpine mountain ridge wind blowing steadily across snowy peaks, "
            "spacious cold howling air ambience, smooth steady gust texture, no music, no voices, no birds"
        ),
        variants=1, loop=True, gen_dur=7.5, out_dur=4.2, min_dur=3.8,
        bitrate="112k", target_lufs=-18.0, stereo=True, fade_sec=0.65,
        eq_filter="highpass=f=40,lowpass=f=7000",
        seed_base=1361, centroid_range=(180.0, 5500.0),
    ),

    # --- Starcrest v11 Expansion SFX (11 keys, 23 clips: STARCREST-055) ---
    SfxSpec(
        key="fire_laser",
        prompt=(
            "Sci-fi high-voltage sniper rail-laser rifle firing, crisp electric plasma crack, "
            "sharp capacitor discharge snap and tight high-energy beam whine, isolated weapon sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.8, out_dur=0.55, min_dur=0.22,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=90,equalizer=f=3200:t=q:w=1.3:g=2.5,equalizer=f=6800:t=q:w=1.2:g=1.5",
        seed_base=1409, centroid_range=(900.0, 8800.0),
    ),
    SfxSpec(
        key="fire_plasma",
        prompt=(
            "Sci-fi superheated plasma rifle bolt launch, punchy magnetic chamber thump with bright sizzling "
            "thermal plasma arc hiss, tight energetic weapon shot, isolated sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=1.6, out_dur=0.45, min_dur=0.18,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=55,equalizer=f=220:t=q:w=1.1:g=2.0,equalizer=f=3600:t=q:w=1.3:g=2.0",
        seed_base=1451, centroid_range=(650.0, 8200.0),
    ),
    SfxSpec(
        key="fire_mortar",
        prompt=(
            "Heavy sci-fi artillery fusion mortar cannon firing, deep resonant hollow tube thoomp, "
            "massive pneumatic breech recoil thud and metallic launcher ring, isolated weapon sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=2.2, out_dur=0.80, min_dur=0.35,
        bitrate="96k", target_lufs=-15.0,
        eq_filter="highpass=f=32,equalizer=f=78:t=q:w=1.0:g=3.5,equalizer=f=1400:t=q:w=1.2:g=1.5",
        seed_base=1511, centroid_range=(220.0, 4800.0),
    ),
    SfxSpec(
        key="explode_mortar",
        prompt=(
            "Massive seismic sci-fi fusion mortar artillery detonation, thunderous sub-bass shockwave blast, "
            "heavy plasma concussion boom with echoing metallic debris and canyon rumble, isolated explosion sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=3.2, out_dur=1.65, min_dur=0.75,
        bitrate="96k", target_lufs=-14.5,
        eq_filter="highpass=f=28,equalizer=f=65:t=q:w=0.95:g=4.0,equalizer=f=1800:t=q:w=1.2:g=1.5",
        seed_base=1571, centroid_range=(180.0, 4500.0),
    ),
    SfxSpec(
        key="explode_plasma",
        prompt=(
            "Superheated sci-fi plasma splash detonation, crisp thermal burst crackle, hot energy flare pop "
            "and short sizzle hiss, tight isolated impact explosion sound effect, no music"
        ),
        variants=3, loop=False, gen_dur=2.0, out_dur=0.70, min_dur=0.28,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=50,equalizer=f=140:t=q:w=1.1:g=2.0,equalizer=f=3400:t=q:w=1.3:g=2.0",
        seed_base=1619, centroid_range=(500.0, 8200.0),
    ),
    SfxSpec(
        key="pack_energy_surge",
        prompt=(
            "Sci-fi exo-suit turbine power-cell energy boost surge, rapid rising electric capacitor whine "
            "and clean magnetic pulse whoosh, crisp isolated tech sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.8, out_dur=0.65, min_dur=0.25,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=110,equalizer=f=2400:t=q:w=1.2:g=2.0",
        seed_base=1667, centroid_range=(600.0, 8200.0),
    ),
    SfxSpec(
        key="pack_shield_activate",
        prompt=(
            "Sci-fi personal energy forcefield shield activation, resonant harmonic plasma barrier power-up hum "
            "and crisp crystalline lock-in chime, isolated tech sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.8, out_dur=0.65, min_dur=0.25,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=90,equalizer=f=1200:t=q:w=1.1:g=2.0,equalizer=f=3800:t=q:w=1.3:g=1.5",
        seed_base=1721, centroid_range=(450.0, 8000.0),
    ),
    SfxSpec(
        key="pack_shield_hit",
        prompt=(
            "Bright electric sci-fi energy barrier shield impact deflection crackle, sharp plasma spark zap "
            "and brief metallic forcefield ricochet ping, tight isolated sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.35, min_dur=0.12,
        bitrate="80k", target_lufs=-16.0,
        eq_filter="highpass=f=140,equalizer=f=3600:t=q:w=1.3:g=2.5",
        seed_base=1777, centroid_range=(900.0, 8800.0),
    ),
    SfxSpec(
        key="pack_repair_loop",
        prompt=(
            "Continuous steady focused sci-fi plasma welder nano-repair beam harmonic hum, smooth electric arc "
            "buzz and steady warm resonant beam energy texture, uniform intensity, no music, no voices"
        ),
        variants=1, loop=True, gen_dur=5.5, out_dur=2.40, min_dur=2.0,
        bitrate="80k", target_lufs=-17.5, fade_sec=0.50,
        eq_filter="highpass=f=85,equalizer=f=950:t=q:w=1.2:g=2.0,lowpass=f=7500",
        seed_base=1823, centroid_range=(350.0, 6800.0),
    ),
    SfxSpec(
        key="weapon_switch_heavy",
        prompt=(
            "Heavy sci-fi ordnance cannon mechanical breech latch clack and solid steel lock snap "
            "when equipping heavy weapon, tight dry foley sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.32, min_dur=0.12,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=85,equalizer=f=1500:t=q:w=1.2:g=2.0",
        seed_base=1871, centroid_range=(450.0, 7200.0),
    ),
    SfxSpec(
        key="blue_plate_chime",
        prompt=(
            "Iconic crystalline harmonic bell chime blended with bright metallic plasma disc ring resonance, "
            "crisp triumphant high-register sci-fi midair accolade ding, short clean isolated UI sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.8, out_dur=0.75, min_dur=0.30,
        bitrate="96k", target_lufs=-15.5,
        eq_filter="highpass=f=220,equalizer=f=2800:t=q:w=1.3:g=2.5,equalizer=f=5400:t=q:w=1.4:g=2.0",
        seed_base=1931, centroid_range=(1100.0, 9200.0),
    ),

    # --- v12A Tactical Weapons, Mines, Beacons, Deployables & Foley (13 keys) ---
    SfxSpec(
        key="elf_zap",
        prompt=(
            "Crackling high-voltage sci-fi Tesla arc projector electric discharge beam zap, "
            "sharp violet lightning snap and ionized buzz, tight isolated weapon sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.4, out_dur=0.38, min_dur=0.14,
        bitrate="80k", target_lufs=-16.0,
        eq_filter="highpass=f=120,equalizer=f=3200:t=q:w=1.2:g=2.5",
        seed_base=2011, centroid_range=(700.0, 9000.0),
    ),
    SfxSpec(
        key="blaster_fire",
        prompt=(
            "Crisp high-tech sci-fi ruby laser prism blaster carbine shot, snappy crystalline energy pulse "
            "with bright metallic chirp, tight isolated weapon sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.3, out_dur=0.32, min_dur=0.11,
        bitrate="80k", target_lufs=-15.5,
        eq_filter="highpass=f=110,equalizer=f=2600:t=q:w=1.2:g=2.2",
        seed_base=2063, centroid_range=(700.0, 8800.0),
    ),
    SfxSpec(
        key="blaster_ricochet",
        prompt=(
            "Sharp sci-fi laser energy bolt metallic ricochet ping deflecting off armored steel wall, "
            "high-pitched resonant laser zing, short isolated sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.2, out_dur=0.34, min_dur=0.10,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=220,equalizer=f=4200:t=q:w=1.4:g=2.5",
        seed_base=2113, centroid_range=(900.0, 9500.0),
    ),
    SfxSpec(
        key="targeter_paint",
        prompt=(
            "Tactical military laser target designator lock-on confirmation electronic chirp beep, "
            "clean precise optical rangefinder telemetry ping, short isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.30, min_dur=0.10,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=260,equalizer=f=2400:t=q:w=1.4:g=2.0",
        seed_base=2161, centroid_range=(800.0, 8500.0),
    ),
    SfxSpec(
        key="mine_throw",
        prompt=(
            "Tactical metallic proximity mine frisbee tossed through air, quick mechanical arming flick "
            "and compact aerodynamic whoosh, dry isolated foley sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.32, min_dur=0.10,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=110,equalizer=f=1600:t=q:w=1.2:g=1.8",
        seed_base=2207, centroid_range=(450.0, 7500.0),
    ),
    SfxSpec(
        key="mine_arm",
        prompt=(
            "Sci-fi proximity landmine metallic magnetic lock clack followed by crisp two-tone electronic "
            "armed status chirp, tight isolated foley sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.3, out_dur=0.38, min_dur=0.14,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=160,equalizer=f=2800:t=q:w=1.3:g=2.0",
        seed_base=2251, centroid_range=(600.0, 8500.0),
    ),
    SfxSpec(
        key="mine_disc_boom",
        prompt=(
            "Massive synchronized sci-fi proximity mine and plasma disc combo detonation explosion, "
            "thunderous sub-bass shockwave boom with brilliant electric plasma burst, isolated sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=2.4, out_dur=1.05, min_dur=0.45,
        bitrate="96k", target_lufs=-14.0,
        eq_filter="highpass=f=32,equalizer=f=75:t=q:w=1.0:g=3.5,equalizer=f=2200:t=q:w=1.2:g=2.0",
        seed_base=2297, centroid_range=(280.0, 6500.0),
    ),
    SfxSpec(
        key="beacon_place",
        prompt=(
            "Futuristic tactical holographic waypoint beacon deployed onto ground, metallic anchor clamp "
            "with rising crystalline hologram activation chime, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.4, out_dur=0.44, min_dur=0.18,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=140,equalizer=f=2200:t=q:w=1.2:g=2.0",
        seed_base=2347, centroid_range=(550.0, 8200.0),
    ),
    SfxSpec(
        key="deploy_place",
        prompt=(
            "Heavy armored sci-fi field turret or inventory station unfolding and locking onto metal deck, "
            "solid hydraulic thump and mechanical servo latch, tight isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.5, out_dur=0.48, min_dur=0.20,
        bitrate="80k", target_lufs=-16.0,
        eq_filter="highpass=f=55,equalizer=f=140:t=q:w=1.1:g=2.5,equalizer=f=1800:t=q:w=1.3:g=1.8",
        seed_base=2393, centroid_range=(350.0, 7200.0),
    ),
    SfxSpec(
        key="repair_kit",
        prompt=(
            "Sci-fi portable nano-repair medkit injection hiss and uplifting harmonic healing synth chime, "
            "clean futuristic armor restoration sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.5, out_dur=0.52, min_dur=0.22,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=140,equalizer=f=2400:t=q:w=1.2:g=2.0",
        seed_base=2441, centroid_range=(600.0, 8200.0),
    ),
    SfxSpec(
        key="drop_pickup",
        prompt=(
            "Crisp tactical ammo supply crate pickup, metallic magazine snap and brief upbeat electronic "
            "resupply confirmation chime, short isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.30, min_dur=0.10,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=150,equalizer=f=2600:t=q:w=1.3:g=2.0",
        seed_base=2477, centroid_range=(600.0, 8200.0),
    ),
    SfxSpec(
        key="crater_thud",
        prompt=(
            "Heavy armored sci-fi trooper high-velocity hard slam impact cratering into rocky ground, "
            "deep heavy body armor crunch and earth impact thud, isolated sound effect, no music"
        ),
        variants=2, loop=False, gen_dur=1.5, out_dur=0.48, min_dur=0.18,
        bitrate="80k", target_lufs=-15.0,
        eq_filter="highpass=f=35,equalizer=f=85:t=q:w=1.0:g=3.0",
        seed_base=2531, centroid_range=(220.0, 4800.0),
    ),
    SfxSpec(
        key="turret_link",
        prompt=(
            "Sci-fi command circuit remote turret uplink handshake, crisp digital telemetry sweep "
            "and optical camera engagement click, short isolated UI sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.3, out_dur=0.40, min_dur=0.15,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=180,equalizer=f=2200:t=q:w=1.3:g=2.2",
        seed_base=2579, centroid_range=(600.0, 8400.0),
    ),

    # --- v14 / v15 Vehicles, Outpost, ECM, Force-Field & Missile Lock (8 keys) ---
    SfxSpec(
        key="vehicle_spawn",
        prompt=(
            "Futuristic sci-fi dropship materializing on holographic vehicle pad, resonant energy beam materialize "
            "and VTOL turbine spool-up whoosh, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=2.0, out_dur=0.85, min_dur=0.35,
        bitrate="80k", target_lufs=-15.5,
        eq_filter="highpass=f=45,equalizer=f=180:t=q:w=1.1:g=2.2,equalizer=f=2400:t=q:w=1.2:g=1.8",
        seed_base=2621, centroid_range=(350.0, 7600.0),
    ),
    SfxSpec(
        key="vehicle_board",
        prompt=(
            "Sci-fi fighter dropship cockpit hydraulic canopy sealing shut with crisp avionics power-up chime, "
            "tight mechanical lock and electronic startup tone, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.5, out_dur=0.52, min_dur=0.20,
        bitrate="80k", target_lufs=-16.0,
        eq_filter="highpass=f=80,equalizer=f=1800:t=q:w=1.2:g=2.0",
        seed_base=2671, centroid_range=(450.0, 7800.0),
    ),
    SfxSpec(
        key="vehicle_eject",
        prompt=(
            "Explosive pneumatic fighter jet cockpit canopy release hiss and emergency booster ejection launch pop, "
            "punchy sci-fi air burst, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.5, out_dur=0.48, min_dur=0.18,
        bitrate="80k", target_lufs=-15.5,
        eq_filter="highpass=f=60,equalizer=f=160:t=q:w=1.1:g=2.5,equalizer=f=2600:t=q:w=1.2:g=2.0",
        seed_base=2719, centroid_range=(450.0, 8200.0),
    ),
    SfxSpec(
        key="vehicle_hover_loop",
        prompt=(
            "Continuous steady futuristic sci-fi VTOL hover dropship anti-gravity turbine hum, "
            "smooth deep jet engine drone with subtle harmonic thrust airflow, uniform steady texture, no music, no voices"
        ),
        variants=1, loop=True, gen_dur=7.5, out_dur=4.00, min_dur=3.0,
        bitrate="80k", target_lufs=-17.5, fade_sec=0.65,
        eq_filter="highpass=f=42,equalizer=f=145:t=q:w=1.1:g=2.0,lowpass=f=4200",
        seed_base=2767, centroid_range=(180.0, 4200.0),
    ),
    SfxSpec(
        key="outpost_capture",
        prompt=(
            "Resonant futuristic tactical base control switch captured power surge chord, "
            "deep electromagnetic relay engage with victorious bright harmonic chime, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=2.0, out_dur=0.90, min_dur=0.35,
        bitrate="80k", target_lufs=-15.5,
        eq_filter="highpass=f=55,equalizer=f=220:t=q:w=1.1:g=2.0,equalizer=f=2400:t=q:w=1.2:g=2.0",
        seed_base=2819, centroid_range=(350.0, 7800.0),
    ),
    SfxSpec(
        key="sensor_jammer_on",
        prompt=(
            "Crisp sci-fi electronic countermeasure radar jammer activation scramble pulse, "
            "filtered digital phase sweep and stealth cloak hum, short isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.4, out_dur=0.45, min_dur=0.16,
        bitrate="80k", target_lufs=-16.5,
        eq_filter="highpass=f=140,equalizer=f=2100:t=q:w=1.2:g=2.2",
        seed_base=2861, centroid_range=(550.0, 8200.0),
    ),
    SfxSpec(
        key="forcefield_pass",
        prompt=(
            "Airy sci-fi electrostatic plasma energy doorway forcefield shimmer whoosh as armored soldier steps through, "
            "crystalline electric curtain ripple, isolated sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.4, out_dur=0.42, min_dur=0.16,
        bitrate="80k", target_lufs=-17.0,
        eq_filter="highpass=f=180,equalizer=f=3000:t=q:w=1.3:g=2.2",
        seed_base=2909, centroid_range=(700.0, 8800.0),
    ),
    SfxSpec(
        key="missile_lock_warn",
        prompt=(
            "Urgent fighter jet cockpit radar missile lock-on warning double electronic chirp alarm beep, "
            "sharp high-contrast military avionics alert tone, tight isolated UI sound effect, no music"
        ),
        variants=1, loop=False, gen_dur=1.2, out_dur=0.30, min_dur=0.12,
        bitrate="80k", target_lufs=-15.5,
        eq_filter="highpass=f=320,equalizer=f=2600:t=q:w=1.5:g=2.5",
        seed_base=2957, centroid_range=(900.0, 8500.0),
    ),

    # --- v15 Dynamic Music & Match Stings (4 stereo tracks) ---
    SfxSpec(
        key="music_menu_loop",
        prompt=(
            "Atmospheric heroic sci-fi alpine synth orchestral ambient menu music loop, wide shimmering pads, "
            "subtle deep pulsing analog bass arpeggio, soaring futuristic horizon mood, steady seamless tempo, instrumental, no vocals"
        ),
        variants=1, loop=True, stereo=True, gen_dur=19.0, out_dur=15.0, min_dur=10.0,
        bitrate="96k", target_lufs=-20.0, fade_sec=1.4,
        eq_filter="highpass=f=35,equalizer=f=120:t=q:w=1.0:g=1.5,lowpass=f=14000",
        seed_base=3011, centroid_range=(220.0, 6500.0),
    ),
    SfxSpec(
        key="music_overtime_loop",
        prompt=(
            "Driving sudden-death futuristic sci-fi arena combat tension pulse music loop, "
            "tight pulsing synth bass ostinato, urgent cinematic percussion rhythm, high-stakes adrenaline, instrumental, no vocals"
        ),
        variants=1, loop=True, stereo=True, gen_dur=14.0, out_dur=10.0, min_dur=8.0,
        bitrate="80k", target_lufs=-18.0, fade_sec=1.0,
        eq_filter="highpass=f=38,equalizer=f=100:t=q:w=1.0:g=2.0,lowpass=f=13500",
        seed_base=3067, centroid_range=(250.0, 6800.0),
    ),
    SfxSpec(
        key="music_victory",
        prompt=(
            "Bold triumphant sci-fi synth brass and orchestral fanfare match victory music sting, "
            "heroic uplifting chord resolution with shimmering tail, clean 4 second cue, instrumental, no vocals"
        ),
        variants=1, loop=False, stereo=True, gen_dur=6.0, out_dur=4.4, min_dur=2.8,
        bitrate="96k", target_lufs=-16.0,
        eq_filter="highpass=f=38,equalizer=f=140:t=q:w=1.0:g=1.5,equalizer=f=2400:t=q:w=1.2:g=1.5",
        seed_base=3119, centroid_range=(300.0, 7200.0),
    ),
    SfxSpec(
        key="music_defeat",
        prompt=(
            "Solemn resonant sci-fi cinematic synth orchestral match defeat music sting, "
            "deep minor brass swell resolving into atmospheric dark ambient tail, clean 4 second cue, instrumental, no vocals"
        ),
        variants=1, loop=False, stereo=True, gen_dur=6.0, out_dur=4.4, min_dur=2.8,
        bitrate="96k", target_lufs=-16.0,
        eq_filter="highpass=f=35,equalizer=f=110:t=q:w=1.0:g=2.0,lowpass=f=11000",
        seed_base=3169, centroid_range=(200.0, 6000.0),
    ),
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


def spectral_centroid_hz(mono: np.ndarray, sr: int) -> float:
    if mono.size < 64:
        return 0.0
    n = min(mono.size, 65536)
    win = mono[:n] * np.hanning(n)
    mag = np.abs(np.fft.rfft(win))
    freqs = np.fft.rfftfreq(n, d=1.0 / sr)
    total = float(np.sum(mag))
    if total <= 1e-9:
        return 0.0
    return float(np.sum(freqs * mag) / total)


def to_mono(arr: np.ndarray) -> np.ndarray:
    if arr.ndim == 1:
        return arr.astype(np.float32)
    return np.mean(arr, axis=1, dtype=np.float32)


def trim_one_shot(audio: np.ndarray, sr: int, spec: SfxSpec) -> tuple[np.ndarray, dict]:
    """
    Trims a generated one-shot to a crisp < 4ms attack onset and smooth tail fade
    within [spec.min_dur, spec.out_dur]. Preserves stereo channels when spec.stereo is True.
    """
    if spec.stereo:
        if audio.ndim == 1:
            data = np.stack([audio, audio], axis=1).astype(np.float32)
        else:
            data = audio[:, :2].astype(np.float32)
        mono = np.mean(data, axis=1)
    else:
        mono = to_mono(audio)
        data = mono[:, None]

    mono = mono - float(np.mean(mono))
    data = data - np.mean(data, axis=0, keepdims=True)
    peak = float(np.max(np.abs(mono))) if mono.size else 0.0
    if peak < 1e-5:
        out_empty = data if spec.stereo else mono
        return out_empty, {"peak": 0.0, "rms": 0.0, "onset_ms": 999.0, "dur": 0.0, "centroid": 0.0}

    frame = max(1, int(0.002 * sr))
    n_frames = mono.size // frame
    env = np.array(
        [float(np.max(np.abs(mono[i * frame : (i + 1) * frame]))) for i in range(n_frames)],
        dtype=np.float32,
    )
    thresh = max(0.012, peak * 0.055)
    hits = np.flatnonzero(env >= thresh)
    if hits.size > 0:
        onset_frame = int(hits[0])
        onset_sample = max(0, onset_frame * frame - int(0.002 * sr))
    else:
        onset_sample = 0

    sliced = data[onset_sample:]
    max_samples = int(spec.out_dur * sr)
    min_samples = int(spec.min_dur * sr)
    if sliced.shape[0] > max_samples:
        sliced = sliced[:max_samples]

    mono_sl = np.mean(sliced, axis=1)
    tail_thresh = max(0.002, peak * 0.004)
    active_idx = np.flatnonzero(np.abs(mono_sl) >= tail_thresh)
    if active_idx.size > 0:
        end_sample = min(sliced.shape[0], max(min_samples, int(active_idx[-1]) + int(0.045 * sr)))
        sliced = sliced[:end_sample]

    sliced = np.nan_to_num(sliced, nan=0.0, posinf=0.0, neginf=0.0)
    sliced = sliced - np.mean(sliced, axis=0, keepdims=True)

    fade_in = min(int(0.004 * sr if spec.stereo else 0.0015 * sr), sliced.shape[0] // 8)
    if fade_in > 1:
        sliced[:fade_in] *= np.linspace(0.0, 1.0, fade_in, dtype=np.float32)[:, None]

    fade_out_sec = min(0.35 if spec.stereo else 0.11, max(0.025, (sliced.shape[0] / sr) * 0.16))
    fade_out = min(int(fade_out_sec * sr), sliced.shape[0] // 3)
    if fade_out > 1:
        t = np.linspace(0.0, 0.5 * math.pi, fade_out, dtype=np.float32)[:, None]
        sliced[-fade_out:] *= np.cos(t)

    out_mono = np.mean(sliced, axis=1)
    out_peak = float(np.max(np.abs(sliced))) if sliced.size else 0.0
    out_rms = float(np.sqrt(np.mean(sliced ** 2))) if sliced.size else 0.0
    out_hits = np.flatnonzero(np.abs(out_mono) >= max(0.01, out_peak * 0.08))
    onset_ms = (float(out_hits[0]) / sr) * 1000.0 if out_hits.size > 0 else 999.0
    centroid = spectral_centroid_hz(out_mono, sr)

    out_arr = sliced if spec.stereo else sliced[:, 0]
    return out_arr, {
        "peak": round(out_peak, 4),
        "rms": round(out_rms, 4),
        "onset_ms": round(onset_ms, 2),
        "dur": round(sliced.shape[0] / float(sr), 3),
        "centroid": round(centroid, 1),
    }


def make_seamless_loop(audio: np.ndarray, sr: int, spec: SfxSpec) -> tuple[np.ndarray, dict]:
    """
    Selects the steadiest window from a longer neural texture generation and builds a
    mathematically seamless loop using equal-power sin/cos overlap-add + DC removal.
    """
    if spec.stereo:
        if audio.ndim == 1:
            data = np.stack([audio, audio], axis=1).astype(np.float32)
        else:
            data = audio[:, :2].astype(np.float32)
    else:
        data = to_mono(audio)[:, None]

    n_total, ch = data.shape
    loop_n = int(round(spec.out_dur * sr))
    fade_n = int(round(spec.fade_sec * sr))
    win_n = loop_n + fade_n
    if n_total < win_n + 64:
        fade_n = min(fade_n, max(int(0.35 * sr), n_total // 8))
        loop_n = max(int(2.0 * sr), n_total - fade_n - 128)
        win_n = loop_n + fade_n

    # Slide across middle region [0.45s .. end - 0.25s] to avoid generation attack/decay edges
    mono_ref = np.mean(data, axis=1)
    hop = int(0.15 * sr)
    start_min = min(int(0.45 * sr), max(0, n_total - win_n - 1))
    start_max = max(start_min + 1, n_total - win_n - int(0.25 * sr))

    best_start = start_min
    best_cost = 1e9
    best_cv = 1.0

    for st in range(start_min, start_max, hop):
        seg = mono_ref[st : st + win_n]
        # 120ms RMS blocks for steadiness CV
        blk = int(0.12 * sr)
        n_blk = seg.size // blk
        rms_vals = np.array(
            [float(np.sqrt(np.mean(seg[b * blk : (b + 1) * blk] ** 2))) for b in range(n_blk)],
            dtype=np.float32,
        )
        mean_rms = float(np.mean(rms_vals))
        if mean_rms < 0.008:
            continue
        cv = float(np.std(rms_vals) / (mean_rms + 1e-6))
        # Boundary energy & spectral similarity between head fade and tail fade
        head = seg[:fade_n]
        tail = seg[-fade_n:]
        head_rms = float(np.sqrt(np.mean(head ** 2))) + 1e-6
        tail_rms = float(np.sqrt(np.mean(tail ** 2))) + 1e-6
        level_mismatch = abs(math.log(head_rms / tail_rms))
        spec_h = np.abs(np.fft.rfft(head * np.hanning(fade_n)))
        spec_t = np.abs(np.fft.rfft(tail * np.hanning(fade_n)))
        spec_h /= float(np.linalg.norm(spec_h)) + 1e-9
        spec_t /= float(np.linalg.norm(spec_t)) + 1e-9
        spec_dist = float(1.0 - np.dot(spec_h, spec_t))

        cost = cv * 1.4 + level_mismatch * 1.2 + spec_dist * 1.5
        if cost < best_cost:
            best_cost = cost
            best_start = st
            best_cv = cv

    seg = data[best_start : best_start + win_n].copy()
    seg -= np.mean(seg, axis=0, keepdims=True)

    # Equal-power sin/cos overlap-add: fold trailing fade_n onto leading fade_n
    body = seg[:loop_n].copy()
    tail = seg[loop_n : loop_n + fade_n]
    t = np.linspace(0.0, 0.5 * math.pi, fade_n, dtype=np.float32)[:, None]
    w_in = np.sin(t)
    w_out = np.cos(t)
    body[:fade_n] = body[:fade_n] * w_in + tail * w_out

    # Rotate buffer to a clean zero-crossing in channel 0 so even before MP3 framing it starts at ~0
    search_z = min(int(0.05 * sr), loop_n // 10)
    z_idx = int(np.argmin(np.abs(body[:search_z, 0])))
    if z_idx > 0:
        body = np.roll(body, -z_idx, axis=0)

    body = np.nan_to_num(body, nan=0.0, posinf=0.0, neginf=0.0)
    body -= np.mean(body, axis=0, keepdims=True)

    out_mono = np.mean(body, axis=1)
    peak = float(np.max(np.abs(body)))
    rms = float(np.sqrt(np.mean(body ** 2)))
    centroid = spectral_centroid_hz(out_mono, sr)

    if not spec.stereo:
        body = body[:, 0]

    return body, {
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "steady_cv": round(best_cv, 3),
        "seam_cost": round(best_cost, 3),
        "start_s": round(best_start / float(sr), 2),
        "dur": round(loop_n / float(sr), 3),
        "centroid": round(centroid, 1),
    }


def score_candidate(stats: dict, spec: SfxSpec) -> float:
    peak = stats.get("peak", 0.0)
    rms = stats.get("rms", 0.0)
    centroid = stats.get("centroid", 0.0)
    lo_c, hi_c = spec.centroid_range

    if peak < 0.03 or rms < 0.008:
        return -50.0

    score = 10.0
    if centroid < lo_c:
        score -= (lo_c - centroid) / max(100.0, lo_c) * 4.0
    elif centroid > hi_c:
        score -= (centroid - hi_c) / max(500.0, hi_c) * 4.0

    if spec.loop:
        score -= stats.get("seam_cost", 1.0) * 4.0
        score -= stats.get("steady_cv", 1.0) * 2.0
        score += min(1.5, rms * 8.0)
    else:
        onset_ms = stats.get("onset_ms", 999.0)
        if onset_ms <= 4.0:
            score += 2.0
        else:
            score -= (onset_ms - 4.0) * 0.4
        score += min(2.0, rms * 10.0)
    return score


def measure_integrated_lufs(wav_path: Path, eq_filter: str) -> float:
    proc = subprocess.run(
        [
            FFMPEG,
            "-v", "info",
            "-i", str(wav_path),
            "-af", f"{eq_filter},loudnorm=I=-16:TP=-1.0:LRA=7:print_format=json",
            "-f", "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    m = re.search(r'"input_i"\s*:\s*"([-0-9.]+)"', proc.stderr)
    if m:
        val = float(m.group(1))
        if math.isfinite(val) and -70.0 < val < 0.0:
            return val
    return -18.0


def encode_master_mp3(wav_path: Path, out_mp3: Path, spec: SfxSpec) -> None:
    channels = "2" if spec.stereo else "1"
    if spec.loop:
        # Constant-gain LUFS alignment (zero dynamic pumping across the seamless loop boundary!)
        cur_lufs = measure_integrated_lufs(wav_path, spec.eq_filter)
        gain_db = max(-14.0, min(18.0, spec.target_lufs - cur_lufs))
        af = f"{spec.eq_filter},volume={gain_db:.2f}dB,alimiter=limit=0.95"
    else:
        # Measure integrated loudness and apply linear gain + safety peak limiter so transient punch stays intact
        cur_lufs = measure_integrated_lufs(wav_path, spec.eq_filter)
        gain_db = max(-14.0, min(18.0, spec.target_lufs - cur_lufs))
        af = f"{spec.eq_filter},volume={gain_db:.2f}dB,alimiter=limit=0.96"

    subprocess.run(
        [
            FFMPEG,
            "-y",
            "-v", "error",
            "-i", str(wav_path),
            "-af", af,
            "-ac", channels,
            "-ar", str(SAMPLE_RATE),
            "-codec:a", "libmp3lame",
            "-b:a", spec.bitrate,
            str(out_mp3),
        ],
        check=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Starcrest v8 neural SFX & loop pack.")
    parser.add_argument(
        "--keys",
        type=str,
        default="",
        help="Optional comma-separated subset of SoundKeys to regenerate.",
    )
    parser.add_argument(
        "--extra-candidates",
        type=int,
        default=2,
        help="Extra candidate seeds per key for automated quality selection (default: 2).",
    )
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    subset = {s.strip() for s in args.keys.split(",") if s.strip()} if args.keys else None
    all_keys = {s.key for s in SFX_SPECS}
    if subset:
        unknown = subset - all_keys
        if unknown:
            raise SystemExit(f"Unknown SFX keys: {', '.join(sorted(unknown))}")

    print("=== Starcrest v8 — Building 43-Key Neural Combat, Foley & Loop SFX Pack (STARCREST-039 + STARCREST-055) ===")
    print(f"  Model: {MODEL_ID}")

    from mlx_audio.music.utils import load_model

    t_load = time.perf_counter()
    model = load_model(MODEL_ID)
    print(f"  Loaded Stable Audio 3 Small SFX model in {time.perf_counter() - t_load:.2f}s")

    manifest_path = OUT_DIR / "manifest.json"
    existing_entries: dict[str, dict] = {}
    if subset and manifest_path.exists():
        old = json.loads(manifest_path.read_text(encoding="utf-8"))
        existing_entries = old.get("entries", {})

    entries_out: dict[str, dict] = {}
    t_all = time.perf_counter()

    with tempfile.TemporaryDirectory(prefix="starcrest-v8-sfx-") as tmp:
        tmp_dir = Path(tmp)
        for idx, spec in enumerate(SFX_SPECS):
            if subset and spec.key not in subset:
                if spec.key in existing_entries:
                    entries_out[spec.key] = existing_entries[spec.key]
                    continue

            n_candidates = spec.variants + max(1, args.extra_candidates)
            candidates: list[tuple[float, int, np.ndarray, dict]] = []
            t_key = time.perf_counter()

            for c in range(n_candidates):
                seed = spec.seed_base + c * 67
                out_arr = None
                sr = SAMPLE_RATE
                for res in model.generate(
                    spec.prompt,
                    duration=spec.gen_dur,
                    steps=8,
                    seed=seed,
                    cfg_scale=1.0,
                ):
                    out_arr = np.array(res.audio, dtype=np.float32)
                    sr = int(res.sample_rate)

                if out_arr is None:
                    continue
                if spec.loop:
                    processed, stats = make_seamless_loop(out_arr, sr, spec)
                else:
                    processed, stats = trim_one_shot(out_arr, sr, spec)
                sc = score_candidate(stats, spec)
                candidates.append((sc, seed, processed, stats))

            candidates.sort(key=lambda x: x[0], reverse=True)
            chosen = candidates[: spec.variants]
            if len(chosen) < spec.variants:
                raise RuntimeError(f"Failed to generate enough candidates for {spec.key}")

            files: list[str] = []
            kb_total = 0.0
            for v_idx, (sc, seed, processed, stats) in enumerate(chosen):
                fname = f"{spec.key}.mp3" if spec.variants == 1 else f"{spec.key}_{v_idx + 1:02d}.mp3"
                raw_wav = tmp_dir / f"{spec.key}_{v_idx + 1:02d}.wav"
                out_mp3 = OUT_DIR / fname
                sf.write(str(raw_wav), processed, SAMPLE_RATE)
                encode_master_mp3(raw_wav, out_mp3, spec)
                kb_total += out_mp3.stat().st_size / 1024.0
                files.append(f"audio/sfx/{fname}")

            entries_out[spec.key] = {
                "loop": spec.loop,
                "gainScale": spec.gain_scale,
                "files": files,
            }
            best_stats = chosen[0][3]
            kind = "LOOP" if spec.loop else "SHOT"
            extra = (
                f"cv={best_stats.get('steady_cv', 0):.2f} seam={best_stats.get('seam_cost', 0):.2f}"
                if spec.loop
                else f"onset={best_stats.get('onset_ms', 0):.1f}ms dur={best_stats.get('dur', 0):.2f}s"
            )
            print(
                f"  [{idx + 1:02d}/{len(SFX_SPECS)}] {spec.key:<24} ({kind} x{spec.variants}) "
                f"seed={chosen[0][1]:<4} {extra:<24} {kb_total:5.1f}KB ({time.perf_counter() - t_key:.1f}s)",
                flush=True,
            )

    file_count = sum(len(v["files"]) for v in entries_out.values())
    manifest = {
        "version": 1,
        "engine": ENGINE_TAG,
        "keyCount": len(entries_out),
        "fileCount": file_count,
        "entries": entries_out,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum(
        (PROJECT_ROOT / "public" / rel).stat().st_size
        for entry in entries_out.values()
        for rel in entry["files"]
    ) + manifest_path.stat().st_size
    total_mib = total_bytes / (1024 * 1024)
    print(
        f"Done in {time.perf_counter() - t_all:.1f}s: {len(entries_out)} keys / {file_count} neural SFX MP3s -> "
        f"public/audio/sfx/ ({total_bytes / 1024:.1f} KB = {total_mib:.3f} MiB / {BUDGET_MIB:.2f} MiB budget)"
    )
    if total_mib > BUDGET_MIB:
        raise RuntimeError(f"SFX pack exceeded {BUDGET_MIB:.2f} MiB budget: {total_mib:.3f} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
