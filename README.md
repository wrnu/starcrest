# STARCREST // High-Velocity Ski-Jet Combat

**Starcrest** is a high-velocity, browser-native 3D ski-jet arena shooter inspired by 1998 *Starsiege: Tribes*, built with TypeScript, Three.js (WebGL2 + PBR + CSM + N8AO), Web Audio 3D HRTF, and an authoritative Node/WebSocket multiplayer server (`Protocol v5`).

---

## Core Features (v15)

- **Authentic Tap-to-Ski Momentum Physics:** Press **`Space`** to jump and **tap `Space` repeatedly on landing** to ski down slopes with zero-friction momentum preservation, jetpack carving (`RMB` / `Shift`), and 50% weapon velocity inheritance.
- **3 Distinct Maps & Biomes:**
  - **Mistfall Valley** — High-altitude alpine snow peaks, glacial ski bowls, and twin fortified mountain bases.
  - **Skybridge Canyon** — Twilight volcanic basalt monoliths, elevated central skybridge span, and sheer gorge runs (zero snow).
  - **Sunscorch Basin** — Arid red-rock sandstone mesas, ochre arroyo bowls, and high-visibility desert sightlines (zero snow).
- **6 Classic Game Modes + Sudden Death Overtime:**
  - **Capture the Flag (CTF)**, **Capture & Hold (C&H)**, **Defend & Destroy (D&D)**, **Rabbit**, **Deathmatch (FFA)**, and **Ski Time-Trial**.
  - Tied CTF, C&H, and D&D matches at `0:00` automatically enter **120-second Sudden Death Overtime** (next score wins immediately), synchronized over `Protocol v5`.
- **3 Exo-Trooper Armor Classes & 9 Sculpted Weapons:**
  - **Strider (Light)**, **Vanguard (Medium)**, and **Juggernaut (Heavy)** with distinct sculpted silhouettes, team-colored **1P Armored Gauntlets**, and 3-class loadout customization at Inventory Terminals.
  - **Arc Discus**, **Chaingun**, **Grenade Launcher**, **Laser Rifle**, **Fusion Mortar**, **Plasma Gun**, **ELF Projector**, **Ricochet Blaster**, and **Targeting Laser** (plus optical zoom scope `[Z]`, ballistic lead caret, and Mortar arc hints).
- **Tactical Packs, Deployables & Base Warfare:**
  - **6 Tactical Packs:** Energy, Shield, Repair, Ammo Pack, Sensor Jammer (active ECM stealth), and Field Deployables (Deployable Turret, Remote Inventory Station, Pulse Sensor).
  - **Proximity Mines (`[X]`)**, **Homing/Waypoint Beacons (`[B]`)**, **Belt Grenades (`[G]`)**, **Repair Kits (`[H]`)**, and **Flag Passing (`[F]`)**.
  - **Fortified Indoor Bases & Midfield Outpost:** Destructible Base Generators, Armory Force Fields, Inventory Terminals, Base Vehicle Pads, 4 distinct Turret Archetypes (Watchtower Rocket Homing, Watchtower Plasma, Indoor Ricochet Blaster, Outpost Ballistic Mortar), and **Command Circuit (`[O]`)** remote turret piloting & team orders.
- **Aerial Dropships (`[E]` at Vehicle Pad):**
  - Flyable **Shrike Scout** (1-seat interceptor), **Valkyrie LPC** (3-seat troop dropship), and **Goliath HPC** (5-seat gunship carrier) with continuous `[Space]` hover-climb, boost thrusters, and seat boarding/eject.
- **Combat Feedback & Controls:**
  - **Homing Missile Lock (`⚠ MISSILE LOCK`)** HUD + cockpit radar chirp, friendly Force-Field pass shimmer, momentum-preserving death ragdoll + Killcam, post-match Accolades, full Keybind remapping, **Hardware Gamepad** (with rumble), and **Mobile Touch Controls**.
- **Studio Neural Audio & Dynamic Music:**
  - 68-key Stable Audio 3 neural SFX & loop bank + deterministic offline Web Audio procedural fallback, 3D HRTF spatialization with Doppler & canyon reverb, continuous dropship `vehicle_hover_loop`, biome-tuned wind beds, spoken `[V]` quick-comms voice pack, and dynamic **Menu / Overtime / Victory / Defeat** music with persisted volume controls.

---

## Controls

| Action | Keyboard / Mouse | Gamepad |
|---|---|---|
| Move / Carve | `W A S D` | Left Stick |
| Jump / **Tap to Ski** / Vehicle Climb | `Space` (tap on landing to ski; hold in vehicle to climb) | `LB` / `A` |
| Jetpack / Vehicle Boost | `RMB` or `Shift` | `LT` |
| Fire Weapon | `LMB` | `RT` |
| Weapons (9 Total) | `1`–`5` or Mouse Wheel | `Y` |
| Activate Pack / Belt Grenade | `Q` / `G` | `B` / `RB` |
| Mine / Beacon / Repair Kit | `X` / `B` / `H` | D-Pad |
| Interact (Terminal / Vehicle / Outpost) | `E` | `X` |
| Command Circuit / Optical Scope | `O` / `Z` | `View` / `RS` |
| Pass Flag / 1P-3P Cam / Chat | `F` / `C` / `T` | `X` |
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

See **[DEPLOYMENT.md](./DEPLOYMENT.md)** for full Docker, `docker compose`, Fly.io, Render, Railway, Caddy, and Nginx instructions.
