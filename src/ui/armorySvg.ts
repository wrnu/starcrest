import { isEnergyOnlyWeapon, WEAPONS } from '../game/config';
import type { ArmorClassId, PackId, WeaponId } from '../game/types';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export const PACK_TACTICAL_META: Record<PackId, { tag: string; spec: string }> = {
  energy: {
    tag: 'PASSIVE',
    spec: 'PASSIVE +55% EN REGEN • +15 MAX EN • POWERS LASER',
  },
  shield: {
    tag: 'SHIELD',
    spec: 'ABSORBS 100% DMG VIA EN • BLASTER/ELF/IMPACT BYPASS',
  },
  repair: {
    tag: 'REPAIR',
    spec: 'REPAIR BEAM 38 HP/S • SELF-HEAL 12 HP/S',
  },
  ammo_pack: {
    tag: 'AMMO',
    spec: '+50% AMMO CAP • [Q] DROPS TEAM AMMO CRATE',
  },
  deploy_turret: {
    tag: 'TURRET',
    spec: 'DEPLOYS FIELD AUTO-TURRET [Q] • PLASMA',
  },
  deploy_inv: {
    tag: 'ARMORY',
    spec: 'DEPLOYS REMOTE INV STATION [Q] • GEN LINK',
  },
  deploy_sensor: {
    tag: 'RADAR',
    spec: 'DEPLOYS PULSE SENSOR [Q] • WIDE IFF SWEEP',
  },
  sensor_jammer: {
    tag: 'ECM',
    spec: 'ACTIVE STEALTH ECM [Q] • JAMS TURRETS/IFF',
  },
};

const WEAPON_ROLE_TAG: Record<WeaponId, string> = {
  discus: 'SPLASH',
  chaingun: 'CHAIN',
  grenade: 'ARC',
  laser: 'HITSCAN',
  mortar: 'HEAVY ARC',
  plasma: 'PLASMA',
  elf: 'EN DRAIN',
  blaster: 'RICOCHET',
  targeter: 'PAINT',
};

export function getWeaponOrdnanceTag(wid: WeaponId): string {
  const role = WEAPON_ROLE_TAG[wid];
  if (isEnergyOnlyWeapon(wid)) return `${role} • EN`;
  return `${role} • ${WEAPONS[wid].maxAmmo}`;
}

export function getClassShortTag(cls: ArmorClassId): string {
  if (cls === 'light') return 'LT';
  if (cls === 'medium') return 'MD';
  return 'HV';
}

/**
 * Generates a pure-DOM holographic SVG Exo-Trooper silhouette with tactical range rings
 * tailored per armor class (Strider Light, Vanguard Medium, Juggernaut Heavy).
 */
export function createChassisSilhouetteSvg(armorClass: ArmorClassId): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 140 132',
    class: `term-holo-svg class-${armorClass}`,
    'aria-hidden': 'true',
  });

  // Tactical targeting rings & reticle ticks
  svg.append(
    svgEl('circle', {
      cx: 70,
      cy: 66,
      r: 54,
      fill: 'none',
      stroke: 'rgba(82, 229, 255, 0.16)',
      'stroke-width': 1,
      'stroke-dasharray': '4 4',
    }),
    svgEl('circle', {
      cx: 70,
      cy: 66,
      r: 38,
      fill: 'none',
      stroke: 'rgba(69, 255, 154, 0.14)',
      'stroke-width': 0.9,
    }),
    svgEl('line', {
      x1: 12,
      y1: 66,
      x2: 26,
      y2: 66,
      stroke: 'rgba(82, 229, 255, 0.35)',
      'stroke-width': 1,
    }),
    svgEl('line', {
      x1: 114,
      y1: 66,
      x2: 128,
      y2: 66,
      stroke: 'rgba(82, 229, 255, 0.35)',
      'stroke-width': 1,
    }),
    svgEl('line', {
      x1: 24,
      y1: 118,
      x2: 116,
      y2: 118,
      stroke: 'rgba(82, 229, 255, 0.32)',
      'stroke-width': 1.2,
    }),
    svgEl('polygon', {
      points: '34,118 44,112 96,112 106,118',
      fill: 'rgba(69, 255, 154, 0.08)',
      stroke: 'rgba(69, 255, 154, 0.34)',
      'stroke-width': 0.9,
    })
  );

  const g = svgEl('g', {
    fill: 'rgba(82, 229, 255, 0.16)',
    stroke: '#78f2ff',
    'stroke-width': 1.35,
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
  });

  if (armorClass === 'light') {
    // STRIDER (Light): swept aerodynamic jet wings, sleek crested helm, agile limbs
    g.append(
      // Swept jetpack wings
      svgEl('polygon', {
        points: '58,40 31,27 36,44 56,52',
        fill: 'rgba(69, 255, 154, 0.14)',
        stroke: '#45ff9a',
      }),
      svgEl('polygon', {
        points: '82,40 109,27 104,44 84,52',
        fill: 'rgba(69, 255, 154, 0.14)',
        stroke: '#45ff9a',
      }),
      // Helmet + aero fin
      svgEl('polygon', { points: '70,15 77,22 76,33 64,33 63,22' }),
      svgEl('line', { x1: 65, y1: 25, x2: 75, y2: 25, stroke: '#45ff9a', 'stroke-width': 1.8 }),
      // Lean torso + waist
      svgEl('polygon', { points: '57,36 83,36 78,64 62,64' }),
      svgEl('polygon', { points: '62,64 78,64 76,74 64,74' }),
      // Agile arms
      svgEl('polygon', { points: '57,38 49,47 46,66 52,67 56,51' }),
      svgEl('polygon', { points: '83,38 91,47 94,66 88,67 84,51' }),
      // Ski-blade legs
      svgEl('polygon', { points: '63,74 69,74 65,112 57,112 59,92' }),
      svgEl('polygon', { points: '71,74 77,74 81,92 83,112 75,112' }),
      // Chest reactor core
      svgEl('polygon', {
        points: '70,42 75,47 70,53 65,47',
        fill: 'rgba(69, 255, 154, 0.55)',
        stroke: '#68f5c7',
      })
    );
  } else if (armorClass === 'medium') {
    // VANGUARD (Medium): balanced tactical pauldrons, dual thruster pack, armored torso
    g.append(
      // Dorsal thruster pack silhouettes
      svgEl('rect', {
        x: 50,
        y: 34,
        width: 8,
        height: 22,
        rx: 1,
        fill: 'rgba(69, 255, 154, 0.13)',
        stroke: '#45ff9a',
      }),
      svgEl('rect', {
        x: 82,
        y: 34,
        width: 8,
        height: 22,
        rx: 1,
        fill: 'rgba(69, 255, 154, 0.13)',
        stroke: '#45ff9a',
      }),
      // Tactical visor helmet
      svgEl('polygon', { points: '63,17 77,17 79,26 76,34 64,34 61,26' }),
      svgEl('polygon', {
        points: '64,23 76,23 74,28 66,28',
        fill: 'rgba(69, 255, 154, 0.65)',
        stroke: '#45ff9a',
      }),
      // Angled shoulder pauldrons
      svgEl('polygon', { points: '44,37 58,34 57,49 45,49' }),
      svgEl('polygon', { points: '96,37 82,34 83,49 95,49' }),
      // Armored chestplate + belt
      svgEl('polygon', { points: '55,36 85,36 81,66 59,66' }),
      svgEl('rect', { x: 60, y: 66, width: 20, height: 8 }),
      // Forearms
      svgEl('polygon', { points: '46,49 54,49 51,71 43,70' }),
      svgEl('polygon', { points: '86,49 94,49 97,70 89,71' }),
      // Armored greaves
      svgEl('polygon', { points: '60,74 69,74 66,112 56,112 58,92' }),
      svgEl('polygon', { points: '71,74 80,74 82,92 84,112 74,112' }),
      // Core chevron
      svgEl('polyline', {
        points: '63,46 70,52 77,46',
        fill: 'none',
        stroke: '#45ff9a',
        'stroke-width': 1.8,
      })
    );
  } else {
    // JUGGERNAUT (Heavy): massive shoulder armor cowls, dorsal fusion pack, heavy greaves
    g.append(
      // Oversized dorsal fusion pack + vents
      svgEl('polygon', {
        points: '44,24 96,24 100,44 40,44',
        fill: 'rgba(255, 200, 92, 0.14)',
        stroke: '#ffd166',
      }),
      // Recessed heavy helm
      svgEl('polygon', { points: '61,18 79,18 81,31 76,35 64,35 59,31' }),
      svgEl('rect', {
        x: 64,
        y: 24,
        width: 12,
        height: 4,
        fill: 'rgba(255, 209, 102, 0.72)',
        stroke: '#ffd166',
      }),
      // Broad armored pauldrons
      svgEl('polygon', { points: '35,34 55,30 55,54 37,54' }),
      svgEl('polygon', { points: '105,34 85,30 85,54 103,54' }),
      // Heavy breastplate + codpiece
      svgEl('polygon', { points: '51,35 89,35 85,70 55,70' }),
      svgEl('polygon', { points: '56,70 84,70 80,79 60,79' }),
      // Heavy gauntlets
      svgEl('polygon', { points: '38,54 51,54 49,77 36,75' }),
      svgEl('polygon', { points: '89,54 102,54 104,75 91,77' }),
      // Heavy dreadnought legs
      svgEl('polygon', { points: '56,79 68,79 66,113 51,113 53,94' }),
      svgEl('polygon', { points: '72,79 84,79 87,94 89,113 74,113' }),
      // Fusion chest core
      svgEl('rect', {
        x: 63,
        y: 44,
        width: 14,
        height: 12,
        fill: 'rgba(255, 209, 102, 0.35)',
        stroke: '#ffd166',
      })
    );
  }

  svg.appendChild(g);
  return svg;
}

/**
 * Generates a crisp 16x16 inline SVG tactical glyph for each of the 8 packs.
 */
export function createPackGlyphSvg(pack: PackId): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 16 16',
    class: 'term-pack-svg',
    'aria-hidden': 'true',
  });
  const g = svgEl('g', {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.4,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });

  switch (pack) {
    case 'energy':
      g.appendChild(svgEl('polygon', { points: '9,1.5 3.5,9 7.8,9 6.8,14.5 12.5,7 8.2,7', fill: 'currentColor' }));
      break;
    case 'shield':
      g.appendChild(svgEl('path', { d: 'M8 1.8 L13.5 4 V8.4 C13.5 11.4 11.2 13.4 8 14.5 C4.8 13.4 2.5 11.4 2.5 8.4 V4 Z' }));
      g.appendChild(svgEl('line', { x1: 8, y1: 4.5, x2: 8, y2: 11.2 }));
      break;
    case 'repair':
      g.appendChild(svgEl('path', { d: 'M6 2.5 H10 V6 H13.5 V10 H10 V13.5 H6 V10 H2.5 V6 H6 Z' }));
      break;
    case 'ammo_pack':
      g.append(
        svgEl('rect', { x: 2.5, y: 5, width: 2.4, height: 8.5, rx: 0.6 }),
        svgEl('rect', { x: 6.8, y: 3.2, width: 2.4, height: 10.3, rx: 0.6 }),
        svgEl('rect', { x: 11.1, y: 5, width: 2.4, height: 8.5, rx: 0.6 })
      );
      break;
    case 'deploy_turret':
      g.append(
        svgEl('rect', { x: 4, y: 3.5, width: 6, height: 4.2, rx: 0.8 }),
        svgEl('line', { x1: 10, y1: 4.8, x2: 14.2, y2: 4.8 }),
        svgEl('line', { x1: 10, y1: 6.8, x2: 14.2, y2: 6.8 }),
        svgEl('polyline', { points: '3,13.5 7,8 11,13.5' }),
        svgEl('line', { x1: 7, y1: 8, x2: 7, y2: 13.5 })
      );
      break;
    case 'deploy_inv':
      g.append(
        svgEl('polyline', { points: '2.5,13.5 2.5,5 5,2.5 11,2.5 13.5,5 13.5,13.5' }),
        svgEl('line', { x1: 1.5, y1: 13.5, x2: 14.5, y2: 13.5 }),
        svgEl('rect', { x: 6, y: 6.5, width: 4, height: 4.5 })
      );
      break;
    case 'deploy_sensor':
      g.append(
        svgEl('line', { x1: 8, y1: 7.5, x2: 8, y2: 14 }),
        svgEl('line', { x1: 5, y1: 14, x2: 11, y2: 14 }),
        svgEl('circle', { cx: 8, cy: 6.2, r: 1.4, fill: 'currentColor' }),
        svgEl('path', { d: 'M4.8 4.2 A4.5 4.5 0 0 1 11.2 4.2' }),
        svgEl('path', { d: 'M2.8 2.4 A7.2 7.2 0 0 1 13.2 2.4' })
      );
      break;
    case 'sensor_jammer':
      g.append(
        svgEl('path', { d: 'M4 5.5 A5.5 5.5 0 0 1 12 5.5' }),
        svgEl('path', { d: 'M6 8 A3 3 0 0 1 10 8' }),
        svgEl('circle', { cx: 8, cy: 11, r: 1.3, fill: 'currentColor' }),
        svgEl('line', { x1: 2.5, y1: 13.5, x2: 13.5, y2: 2.5 })
      );
      break;
  }

  svg.appendChild(g);
  return svg;
}

/**
 * Generates a distinct 40x16 inline SVG weapon silhouette for all 9 Starcrest weapons.
 */
export function createWeaponSilhouetteSvg(weapon: WeaponId): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 40 16',
    class: 'term-wpn-svg',
    'aria-hidden': 'true',
  });
  const g = svgEl('g', {
    fill: 'rgba(120, 242, 255, 0.16)',
    stroke: 'currentColor',
    'stroke-width': 1.25,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });

  switch (weapon) {
    case 'discus':
      // Wide split-rail Spinfusor / Arc Discus launcher with glowing disc core
      g.append(
        svgEl('polygon', { points: '3,6 15,4 37,5 37,7.2 15,7.2 11,11.5 5,11.5' }),
        svgEl('polygon', { points: '15,9.5 37,9 37,11 15,11.5' }),
        svgEl('ellipse', { cx: 24, cy: 8.1, rx: 4.5, ry: 1.3, fill: 'currentColor' })
      );
      break;
    case 'chaingun':
      // Multi-barrel rotary Gatling with under-slung ammo drum
      g.append(
        svgEl('rect', { x: 4, y: 5, width: 14, height: 6.2, rx: 1 }),
        svgEl('line', { x1: 18, y1: 5.5, x2: 37, y2: 5.5 }),
        svgEl('line', { x1: 18, y1: 7.8, x2: 38, y2: 7.8 }),
        svgEl('line', { x1: 18, y1: 10.1, x2: 37, y2: 10.1 }),
        svgEl('line', { x1: 31, y1: 4.6, x2: 31, y2: 11 }),
        svgEl('circle', { cx: 12, cy: 12.2, r: 2.6 })
      );
      break;
    case 'grenade':
      // Chunky rotary-drum grenade launcher
      g.append(
        svgEl('polygon', { points: '3,7 11,5.5 23,5.5 35,6.2 35,9.8 23,10.5 11,10.5 5,13 3,12' }),
        svgEl('circle', { cx: 17.5, cy: 10.2, r: 3.3 }),
        svgEl('line', { x1: 35, y1: 5.2, x2: 35, y2: 10.8 })
      );
      break;
    case 'laser':
      // Long precision sniper rail rifle with top optic scope
      g.append(
        svgEl('polygon', { points: '2,8 14,6.4 39,7.1 39,8.9 14,9.8 9,13 4,13 5,9.5 2,9.5' }),
        svgEl('rect', { x: 11, y: 3.2, width: 11, height: 2.2, rx: 0.6 }),
        svgEl('line', { x1: 14, y1: 5.4, x2: 14, y2: 6.5 }),
        svgEl('line', { x1: 19, y1: 5.4, x2: 19, y2: 6.5 })
      );
      break;
    case 'mortar':
      // Heavy oversized shoulder-mounted Fusion Mortar cannon
      g.append(
        svgEl('polygon', { points: '3,4 28,3.2 37,4.2 37,12.2 28,13 3,11.8' }),
        svgEl('line', { x1: 28, y1: 3.2, x2: 28, y2: 13 }),
        svgEl('line', { x1: 13, y1: 3.8, x2: 13, y2: 12.2 }),
        svgEl('circle', { cx: 20.5, cy: 8.1, r: 2.2, fill: 'currentColor' })
      );
      break;
    case 'plasma':
      // Twin-coil plasma rifle with glowing canister cell
      g.append(
        svgEl('polygon', { points: '3,6.5 14,5 36,5.8 36,10.2 14,10.8 8,13 4,12.5' }),
        svgEl('rect', { x: 17, y: 6.5, width: 8, height: 3, rx: 1, fill: 'currentColor' }),
        svgEl('line', { x1: 29, y1: 4.8, x2: 29, y2: 11.2 }),
        svgEl('line', { x1: 33, y1: 4.8, x2: 33, y2: 11.2 })
      );
      break;
    case 'elf':
      // Forked electromagnetic arc projector emitter
      g.append(
        svgEl('polygon', { points: '3,6.2 22,5.5 26,3.5 36,4.5 28,6.8 28,9.2 36,11.5 26,12.5 22,10.5 3,9.8' }),
        svgEl('polyline', { points: '29,8 33,6.8 34,9.2 38,8', fill: 'none' })
      );
      break;
    case 'blaster':
      // Compact angled energy ricochet carbine
      g.append(
        svgEl('polygon', { points: '6,5.5 29,5.5 34,7.5 29,9.5 16,9.5 13,13.5 8.5,13.5 10.5,9.5 6,9.5' }),
        svgEl('line', { x1: 14, y1: 7.5, x2: 27, y2: 7.5 })
      );
      break;
    case 'targeter':
      // Sleek optical laser designator & beam emitter
      g.append(
        svgEl('polygon', { points: '5,5.5 24,5.5 27,7 27,9.5 15,9.5 12,13 8,13 9.5,9.5 5,9.5' }),
        svgEl('line', { x1: 27, y1: 8.2, x2: 38, y2: 8.2, 'stroke-dasharray': '2.5 2' }),
        svgEl('circle', { cx: 36, cy: 8.2, r: 1.5, fill: 'currentColor' })
      );
      break;
  }

  svg.appendChild(g);
  return svg;
}
