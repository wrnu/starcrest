import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 750, // Every src/ chunk is < 350 kB; vendor Three.js core is ~707 kB
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/postprocessing') || id.includes('node_modules/n8ao')) {
            return 'postfx';
          }
          if (
            id.includes('/src/game/audio.ts') ||
            id.includes('/src/game/audioSynth.ts') ||
            id.includes('/src/game/voice.ts') ||
            id.includes('/src/net/voiceChat.ts')
          ) {
            return 'game-audio';
          }
          if (
            id.includes('/src/game/world.ts') ||
            id.includes('/src/game/materials.ts') ||
            id.includes('/src/game/vfx') ||
            id.includes('/src/game/tacticalVisuals.ts') ||
            id.includes('/src/game/trooperAnim.ts') ||
            id.includes('/src/game/atmosphere.ts') ||
            id.includes('/src/game/assets.ts')
          ) {
            return 'game-render';
          }
          if (
            id.includes('/src/game/sim.ts') ||
            id.includes('/src/game/physics.ts') ||
            id.includes('/src/game/weapons.ts') ||
            id.includes('/src/game/baseSystems.ts') ||
            id.includes('/src/game/bots.ts') ||
            id.includes('/src/game/deployables.ts') ||
            id.includes('/src/game/vehicles.ts') ||
            id.includes('/src/game/ctf.ts') ||
            id.includes('/src/game/modes.ts') ||
            id.includes('/src/game/maps.ts') ||
            id.includes('/src/game/config.ts') ||
            id.includes('/src/game/surface.ts') ||
            id.includes('/src/game/timeTrialGhost.ts') ||
            id.includes('/src/game/combatStreaks.ts')
          ) {
            return 'game-sim';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:8080',
      },
      '/health': {
        target: 'http://127.0.0.1:8080',
      },
    },
  },
});
