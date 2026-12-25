# Starcrest

High-velocity 3D WebGL alpine ski-jet Capture the Flag built with TypeScript, Vite, and Three.js.

Carve downhill across **Mistfall Valley**, boost over crests with your jetpack, master 50% velocity-inherited projectile combat, and lead **Crimson Talon** against **Azure Spire** in 5v5 CTF.

## Features
- **Skiing & Jetpack Momentum Physics:** Fixed-timestep (`1/60s`) low-friction skiing with slope-tangent momentum redirection, carving, jetpack thrust/energy recharge, and soft valley boundary pushback.
- **Velocity-Inherited Weapons (50% inheritance):**
  - `[1]` **Arc Discus** — High-impulse energy disc launcher supporting disc-boosting and mid-air **SKYSHOT!** direct hits.
  - `[2]` **Chaingun** — Rapid ballistic rotary cannon with spin-up.
  - `[3]` **Grenade Launcher** — Single-bounce high-explosive arc launcher.
- **5v5 Capture the Flag:** Symmetrical Crimson Talon and Azure Spire fortresses with ski ramps, sky beacons, repair pads, flag drop/return/capture rules (first to 5 captures), and role-based ski/jet AI bots (`capper`, `chaser`, `defender`).
- **Procedural Audio & HUD:** Web Audio API synthesized sound effects, 3D-projected IFF markers, live event feed, `Tab` scoreboard, and `V` Quick-Comms.

## Controls
| Key | Action |
|---|---|
| `W A S D` | Move / Carve |
| `Mouse` | Look (Pointer Lock) |
| `Space` (hold) | Ski |
| `Right-Click` / `Shift` (hold) | Jetpack |
| `Left-Click` | Fire |
| `1` / `2` / `3` or `Scroll Wheel` | Switch Weapons |
| `V` then `S` / `C` / `D` / `T` | Quick-Comms |
| `Tab` | Scoreboard |
| `M` | Mute / Unmute Audio |
| `Esc` | Pause / Settings |

## Development
```bash
npm install
npm run dev          # Start offline Vite client at http://localhost:5173
npm run dev:mp       # Start Vite client (:5173) + authoritative 60 Hz WS server (:8080)
npm test             # Run Vitest physics, weapons, CTF, AI, and multiplayer netcode tests
npm run build        # Typecheck and create production client bundle in dist/
npm run server:build # Typecheck and compile authoritative server into server/dist/
npm run server:start # Run single-origin production server (serves dist/ + /ws + /health on :8080)
```

## Multiplayer & Single-Container Deployment
Starcrest v7 runs an authoritative 60 Hz Node.js WebSocket server (`server/`) executing the exact same TypeScript simulation (`src/game/sim.ts`) as offline Solo Skirmish, supporting **5v5 CTF with automatic AI bot backfill** plus **Private "No Bots" duels** (`?room=CODE` invite links, room browser, and synchronized `[V]` tactical voice comms).

### Local / LAN Play
```bash
npm run dev:mp
# Open http://localhost:5173 (or share your LAN IP:5173) -> MULTIPLAYER tab
```

### Single-Container Docker (Fly.io / Railway / Render / VPS)
```bash
docker build -t starcrest .
docker run --rm -p 8080:8080 starcrest
# Open http://localhost:8080 (health check: http://localhost:8080/health)
```
For Fly.io, copy `fly.toml.example` to `fly.toml`, choose your app name/region, and run `fly deploy`.

## License

Starcrest's source code and original assets are licensed under the [MIT License](./LICENSE).

Third-party CC0 1.0 Poly Haven environment/surface textures and bundled runtime decoders (`Basis Universal` under Apache-2.0 and `Meshoptimizer` under MIT) are credited in [ASSETS_ATTRIBUTION.md](./ASSETS_ATTRIBUTION.md).
