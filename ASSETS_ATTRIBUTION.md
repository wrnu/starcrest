# Starcrest Assets Attribution

All third-party surface textures and sky environments used in Starcrest v5 are sourced under the **CC0 1.0 Universal (Public Domain Dedication)** license from [Poly Haven](https://polyhaven.com/).
All 3D characters, weapons, outpost structures, and gameplay geometry are original Starcrest creations.

| Asset ID | Title | Usage in Starcrest v5 | Authors | License | Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `alps_field` | Alps Field | Alpine Sky & PMREM IBL Environment (2K HDR) | Andreas Mischok | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/alps_field) |
| `snow_02` | Snow 02 | Terrain Biome 0 — Alpine Snow | Rob Tuytel | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/snow_02) |
| `dark_rock_02` | Dark Rock 02 | Terrain Biome 1 — Fractured Alpine Granite Cliff & Sculpted Rocks | Amal Kumar | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/dark_rock_02) |
| `aerial_grass_rock` | Aerial Grass Rock | Terrain Biome 2 — Sub-Alpine Mossy Rocky Meadow | Rob Tuytel | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/aerial_grass_rock) |
| `brushed_concrete_03` | Brushed Concrete 03 | Terrain Biome 3 — Base Concrete Apron & Trim Sheet | Amal Kumar | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/brushed_concrete_03) |
| `pine_bark` | Pine Bark | Alpine Pine Trunk Bark | Dimitrios Savva | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/pine_bark) |
| `metal_plate_02` | Metal Plate 02 | Machined Brushed Steel / Gunmetal (Weapons, Trooper Hardware, Base Trim) | Rob Tuytel | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/metal_plate_02) |
| `blue_metal_plate` | Blue Metal Plate | Scratched Anodized Alloy Sheet (Weapon Receivers, Trooper Armor, Base Trim) | Rob Tuytel | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/blue_metal_plate) |
| `rubber_tiles` | Rubber Tiles | Matte Tactical Polymer / Knurled Grip & Ballistic Undersuit | Amal Kumar | CC0 1.0 | [Poly Haven](https://polyhaven.com/a/rubber_tiles) |

## Runtime Decoders
- **Basis Universal KTX2 Transcoder** (`public/decoders/basis/`): Apache-2.0, bundled from `three@0.172.0`.
- **Meshoptimizer Decoder** (`public/decoders/meshopt_decoder.module.js`): MIT, bundled from `three@0.172.0`.

## Starcrest v6 Procedural & Synthesized Runtime Assets (Original / MIT)
- **`public/textures/mech_carbon_{albedo,normal,orm}.ktx2`**: Procedurally synthesized 1024×1024 2×2 twill/hex woven carbon-fiber PBR atlas (`scripts/process_hero_sculpts.py`).
- **`public/models/{trooper,trooper_lod1,weapon_discus,weapon_chaingun,weapon_grenade,base_*}.glb`**: Original hard-surface Blender 5.3.1 procedural geometry baked with the CC0 1.0 Poly Haven materials listed above (`scripts/process_hero_sculpts.py`, `scripts/build_models.py`).
- **`public/audio/voices/*.mp3` & `manifest.json`**: 40 original Starcrest tactical squad voice callouts synthesized locally via macOS Speech Synthesis + `ffmpeg` helmet-radio DSP (`scripts/build_voice_pack.mjs`).
