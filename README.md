# STARCREST // High-Velocity Ski-Jet Combat

**Starcrest** is a high-velocity, browser-native 3D ski-jet arena shooter inspired by 1998 *Starsiege: Tribes*, built with TypeScript, Three.js (WebGL2 + PBR + CSM + N8AO), Web Audio 3D HRTF, and an authoritative Node/WebSocket multiplayer server (`Protocol v5`).

---

## Core Features (v18.6)

- **Authentic 1998 *Starsiege: Tribes* (T1) Movement & Tap-to-Ski Physics:** Shared-pool WASD jetpack thrust vectoring (`sidePower` / `upForce` / `sideForce` scaled against class `jetForwardSpeed`, with `minJetEnergy` ignition hysteresis and pure-vertical liftoff), simultaneous **`Space + RMB` Jump-Jetting**, pure ballistic unpowered air flight, pure geometric slope projection & perpendicular ski-edge carving (strict **Tap-to-Ski** — tap `Space` repeatedly on slopes), progressive touchdown ground traction, steep-slope sliding, T1 linear-dominant air drag glide, biome-tinted **Ski Carve Tracks**, and 50% weapon velocity inheritance.
- **4 Distinct Maps & Biomes:**
  - **Mistfall Valley** — High-altitude alpine snow peaks, glacial ski bowls, and twin fortified mountain bases.
  - **Skybridge Canyon** — Twilight volcanic basalt monoliths, elevated central skybridge span, and sheer gorge runs (zero snow).
  - **Sunscorch Basin** — Arid red-rock sandstone mesas, ochre arroyo bowls, and high-visibility desert sightlines (zero snow).
  - **Starfall Caldera** — Volcanic obsidian rollercoaster ski bowl with twin half-pipe capper chutes, glowing 2-octave magma veins, and rising ember plumes.
- **6 Classic Game Modes + Sudden Death Overtime + Ski Time-Trial PB Ghost:**
  - **Capture the Flag (CTF)**, **Capture & Hold (C&H)**, **Defend & Destroy (D&D)**, **Rabbit**, **Deathmatch (FFA)**, and **Ski Time-Trial**.
  - **Ski Time-Trial PB Ghost Runner:** 10Hz holographic Personal Best / Gold-Par ghost racer, live per-gate `±0.00s` split deltas, and a 3D next-gate chevron beacon.
  - Tied CTF, C&H, and D&D matches at `0:00` automatically enter **120-second Sudden Death Overtime** (next score wins immediately), synchronized over `Protocol v5`.
- **Multiplayer Live Voice Comms + Post-Match Map & Mode Voting:**
  - **Zero-dependency WebRTC P2P Opus Audio Mesh** signaled over `/ws` (`Protocol v5` wire-compatible) with **Team** (strict sender-side isolation), **All Room**, and **Proximity 3D** (live HRTF `PannerNode` spatialization) channels.
  - Listen-first zero-popup opt-in, **Push-to-Talk (`L-Alt`, `180 ms` hangover)** & **Open Mic (VAD)**, instant Mic Mute (`N`), Deafen, optional Helmet Radio EQ + PTT squelch, live active-speaker HUD with 5-bar RMS meters, 3D IFF / Scoreboard speaking indicators, MP Pause per-player mute roster, and optional `VOICE_ICE_SERVERS_JSON` / `TURN_URL` server config.
  - Authoritative Node/WebSocket server (`Protocol v5`) with seamless in-room map/mode rotation after post-match voting, late-join sync, and live room cards in the Multiplayer Lobby.
- **AAA Brutalist Architecture, 1K PBR Materials & Diegetic In-Game Armory Terminal:**
  - Sculpted brutalist bases, PBR armor/weapon/vehicle liveries with `[I]` **Weapon Inspect**, and **100% solid physical colliders** across all environmental props (granite boulders, basalt canyon spires, sandstone mesas, obsidian columns, alpine pine trunks & inner canopies, and crest boundary beacons) plus base Inventory Stations, Tokamak Generators, Vehicle Pad Pedestals, Skybridge Pier Footings/Cross-Ties, Turrets, Bunker Radar, Midfield Outpost, and field Deployables — accelerated by a deterministic 32m 2D spatial hash grid shared identically by client and server.
  - **Diegetic Exo-Suit Armory Terminal (`[E]`):** Chamfered holographic military HUD featuring live per-class SVG chassis schematics, segmented telemetry bars, 5 Quick-Rig presets, 8 Pack tiles with SVG glyphs, interactive Weapon Hardpoint Rack (`[1–5]`), clickable SVG Ordnance Matrix, and `[Enter]` instant equip.
- **3 Exo-Trooper Armor Classes & 9 Sculpted Weapons:**
  - **Strider (Light)**, **Vanguard (Medium)**, and **Juggernaut (Heavy)** with distinct sculpted silhouettes, team-colored **1P Armored Gauntlets**, and 3/4/5-slot loadout customization.
  - **Arc Discus**, **Chaingun**, **Grenade Launcher**, **Laser Rifle** (1998 T1 pure-energy sniper requiring Energy Pack, flushing 100% capacitor energy with linear damage scaling), **Fusion Mortar**, **Plasma Gun** (physical ammo, zero energy drain), **ELF Projector**, **Ricochet Blaster** (pure energy, bypasses Shield Pack), and **Targeting Laser** (plus optical zoom scope `[Z]`, ballistic lead caret, and Mortar arc hints).
- **Tactical Packs, Deployables & Base Warfare:**
  - **8 Tactical Packs:** **Energy Pack** (1998 T1 purely passive +55% regen, +15 max EN, powers Laser Rifle), **Shield Pack** (1998 T1 100% damage absorption via suit energy with overflow to HP; bypassed by Blaster, ELF & cratering), Repair, Ammo Pack, Sensor Jammer (active ECM stealth), and Field Deployables (Deployable Turret, Remote Inventory Station, Pulse Sensor).
  - **Proximity Mines (`[X]`)**, **Homing/Waypoint Beacons (`[B]`)**, **Belt Grenades (`[G]`)**, **Repair Kits (`[H]`)**, and **Flag Passing (`[F]`)**.
  - **Fortified Indoor Bases & Midfield Outpost:** Destructible Base Generators, Armory Force Fields, Inventory Terminals, Base Vehicle Pads, 4 distinct Turret Archetypes (Watchtower Rocket Homing, Watchtower Plasma, Indoor Ricochet Blaster, Outpost Ballistic Mortar), and **Command Circuit (`[O]`)** remote turret piloting & team orders.
- **Aerial Dropships (`[E]` at Vehicle Pad):**
  - Flyable **Shrike Scout** (1-seat interceptor), **Valkyrie LPC** (3-seat troop dropship), and **Goliath HPC** (5-seat gunship carrier) with continuous `[Space]` hover-climb, boost thrusters, and seat boarding/eject.
- **Combat Feedback, Streak Medals & Controls:**
  - Real-time **Combat Streak & Skill Medal Banners** (Killing Spree, Airshot Ace, Blue-Plate Special), **Homing Missile Lock (`⚠ MISSILE LOCK`)** HUD + cockpit radar chirp, friendly Force-Field pass shimmer, momentum-preserving death ragdoll + Killcam, post-match Accolades, full Keybind remapping, **Hardware Gamepad** (with rumble), and **Dual-Stick Mobile Touch Controls** (high-sensitivity `MOVE` stick, dedicated right `LOOK` stick, full-viewport drag-to-aim, simultaneous `FIRE`/`JET` drag-aim, and independent Move & Look sensitivity sliders).
- **Studio Neural Audio & Dynamic Music:**
  - 68-key Stable Audio 3 neural SFX & loop bank + deterministic offline Web Audio procedural fallback, 3D HRTF spatialization with Doppler & canyon reverb, biome-accurate local & remote/bot ski surface foley (`snow` / `rock` / `metal`), continuous dropship `vehicle_hover_loop`, biome-tuned wind beds, spoken `[V]` quick-comms voice pack, and dynamic **Menu / Overtime / Victory / Defeat** music with persisted volume controls.

---

## Controls

| Action | Keyboard / Mouse | Gamepad |
|---|---|---|
| Move / Carve | `W A S D` | Left Stick |
| Jump / **Tap to Ski** / Jump-Jet / Vehicle Climb | `Space` (tap on landing to ski; `Space + RMB` to Jump-Jet; hold in vehicle to climb) | `LB` / `A` |
| Jetpack (WASD Thrust Vector) / Vehicle Boost | `RMB` or `Shift` | `LT` |
| Fire Weapon | `LMB` | `RT` |
| Weapons (9 Total) | `1`–`5` or Mouse Wheel | `Y` |
| Weapon Inspect | `I` | — |
| Activate Pack / Belt Grenade | `Q` / `G` | `B` / `RB` |
| Mine / Beacon / Repair Kit | `X` / `B` / `H` | D-Pad |
| Interact (Terminal / Vehicle / Outpost) | `E` | `X` |
| Terminal Quick-Equip / Hardpoint Select | `Enter` / `1`–`5` (in Armory) | `A` / D-Pad |
| Command Circuit / Optical Scope | `O` / `Z` | `View` / `RS` |
| Pass Flag / 1P-3P Cam / Chat | `F` / `C` / `T` | `X` |
| Push-to-Talk / Mic Mute (MP Voice) | `L-Alt` / `N` | — |
| Radio Comms / Respawn / Scoreboard | `V` / `K` / `Tab` | D-Pad / `View` |
| Mute / Telemetry / Pause | `M` / `F3` / `Esc` | `Menu` |

---

## Local Development

```bash
npm install
npm run dev        # Client dev server (Vite, offline Solo Skirmish)
npm run dev:mp     # Client + Authoritative WebSocket Server (Multiplayer)
```

## Build & Test

```bash
npx tsc --noEmit
npm run server:build
npm run build
npm test
```

## Production Hosting & Deployment

Starcrest ships as a hardened single-origin production server (`dist/` + `/ws` + `/health` + `/ready`) with Brotli/gzip compression, CSP & HTTP security headers, `ETag`/`304` caching, proxy-aware WebSocket rate/origin guards, and non-root Docker / Fly.io / Render configs.

For self-hosted NAT traversal on strict corporate/mobile networks, configure optional `VOICE_ICE_SERVERS_JSON` (JSON array of `{ urls, username?, credential? }`) or `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` environment variables on the server.

See **[DEPLOYMENT.md](./DEPLOYMENT.md)** for full Docker, `docker compose`, Fly.io, Render, Railway, Caddy, and Nginx instructions.
