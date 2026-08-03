import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, breastplate, helm, arms, pauldrons, legs, cloak, wobble } from './_parts.js';

const TAU = Math.PI * 2;

/**
 * BELL WARDEN — the Tollveil crown, and the heaviest thing on the board.
 *
 * Reference: blackened plate buried under great bronze pauldrons, a crenellated
 * crown helm with one burning slit, a greatsword planted point-down, and a
 * cracked bell swinging off the left shoulder. Bronze and plate are sampled from
 * the reference; the tabard crimson and the eye are not — see below.
 */
export function build({ height = 1.88 } = {}) {
  const p = P.bell_warden;
  const BRONZE = p.palette[3];      // 0x724c38 — the pauldron body
  const BRONZE_LT = p.light;        // 0xab7b5d — lit edges and lames
  const BRONZE_DK = p.bands.crown;  // 0x4e2a15 — shadowed bronze
  const GOLD = p.accent;            // 0xfc9334 — rivets and finials
  const PLATE = p.bands.chest;      // 0x2a2a33 — blackened steel
  const PLATE_DK = p.bands.waist;
  const BLACK = p.dark;
  const IRON = p.mid;
  const GREAVE = p.bands.legs;
  const RED = 0x6b1e26;             // tabard — too narrow a band for the sampler to catch
  const RED_DK = 0x431218;
  const EYE = 0xff2a10;             // the slit and the bell's crack; nothing else runs this hot

  const b = new RigBuilder(HUMANOID, { color: PLATE });

  torso(b, p, { build: 'heavy', chest: PLATE, waist: PLATE_DK, belly: PLATE_DK, collarColor: BLACK, depth: 0.86 });
  breastplate(b, p, { color: PLATE, trim: BRONZE, beltColor: BLACK, scale: 1.18 });

  // stacked bronze bands across the gut — the warden is banded like a bell itself.
  // Wider than the tabard that hangs over them, or they never show.
  for (let i = 0; i < 3; i++) {
    b.box('spine', {
      size: [0.150 - i * 0.016, 0.017, 0.020], y: 0.036 - i * 0.036, z: 0.052,
      color: i % 2 ? BRONZE_DK : BRONZE,
    });
  }
  b.each((side, s) => {
    b.plate('chest', { size: [0.072, 0.052], thick: 0.024, x: 0.046 * s, y: 0.056, z: 0.054, rot: [0.12, 0, -s * 0.36], color: BRONZE });
  });

  // gorget: black steel under a bronze collar ring
  b.prism('neck', { rt: 0.062, rb: 0.084, h: 0.044, y: -0.030, color: BLACK });
  b.torus('neck', { r: 0.074, tube: 0.011, seg: 4, tubeSeg: 8, y: -0.048, rot: [Math.PI / 2, 0, 0], color: BRONZE });

  // The mask swallows the helper's visor whole — it has to be deep enough that
  // the two front faces are nowhere near coplanar, or they z-fight at distance.
  helm(b, p, { color: BLACK, trim: BRONZE_DK, glow: EYE, glowIntensity: 4.4, scale: 1.14, jaw: false });
  b.plate('head', { size: [0.086, 0.094], thick: 0.030, y: 0.004, z: 0.052, color: BLACK });
  b.box('head', { size: [0.104, 0.020, 0.018], y: 0.050, z: 0.060, rot: [0.24, 0, 0], color: BRONZE });
  // the eye: one slit, cut proud of the mask so it is the first thing seen
  b.box('head', { size: [0.090, 0.015, 0.014], y: 0.023, z: 0.066, color: 0x0a0605, emissive: EYE, emissiveIntensity: 5.2 });
  b.each((side, s) => {
    b.plate('head', { size: [0.026, 0.074], thick: 0.032, x: 0.047 * s, y: 0.006, z: 0.034, rot: [0, -s * 0.42, 0], color: BRONZE_DK });
  });

  // the crown: a flared bronze band carrying eight merlons, alternating height
  b.cyl('head', { rt: 0.062, rb: 0.048, h: 0.032, seg: 8, y: 0.072, color: BRONZE });
  b.torus('head', { r: 0.062, tube: 0.008, seg: 4, tubeSeg: 8, y: 0.086, rot: [Math.PI / 2, 0, 0], color: BRONZE_LT });
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * TAU;
    const h = (i % 2 ? 0.086 : 0.052) + wobble(i * 3.1, 0.010);
    b.box('head', {
      size: [0.028, h, 0.024], rot: [0, Math.PI / 2 - a, 0],
      x: Math.cos(a) * 0.054, z: Math.sin(a) * 0.054, y: 0.090 + h * 0.5,
      color: i % 2 ? BRONZE_LT : BRONZE,
    });
  }

  arms(b, p, { upper: PLATE, lower: BLACK, hand: IRON, scale: 1.22 });
  b.each((side, s) => {
    b.prism(`elbow${side}`, { rt: 0.038, rb: 0.029, h: 0.100, y: -0.098, color: BRONZE_DK });
    b.torus(`elbow${side}`, { r: 0.038, tube: 0.009, seg: 4, tubeSeg: 6, y: -0.022, rot: [Math.PI / 2, 0, 0], color: BRONZE });
    b.cone(`elbow${side}`, { r: 0.026, h: 0.058, seg: 4, y: -0.022, z: -0.026, rot: [-2.05, 0, 0], color: BRONZE_LT });
    b.box(`hand${side}`, { size: [0.048, 0.020, 0.042], y: 0.006, z: 0.008, color: BRONZE });
  });

  // PAULDRONS — the silhouette. Three lames a side, and the bell side is heavier.
  pauldrons(b, p, { color: BRONZE, trim: GOLD, spike: true, scale: 1.38, trimBand: false });
  b.each((side, s) => {
    const big = side === 'L' ? 1.18 : 1.0;
    for (let i = 0; i < 3; i++) {
      b.prism(`shoulder${side}`, {
        rt: (0.072 - i * 0.006) * big, rb: (0.084 - i * 0.004) * big, h: 0.038,
        x: (0.016 + i * 0.017) * s, y: 0.026 - i * 0.044,
        rot: [0, 0, -s * (0.22 + i * 0.13)], scale: [1, 1, 0.84],
        color: i === 0 ? BRONZE_LT : i === 1 ? BRONZE : BRONZE_DK,
      });
    }
    for (let i = 0; i < 3; i++) {
      b.box(`shoulder${side}`, { size: [0.013, 0.013, 0.013], x: (0.022 + i * 0.025) * s, y: 0.044, z: 0.032 - i * 0.032, color: GOLD });
    }
    b.cone(`shoulder${side}`, { r: 0.019 * big, h: 0.090 * big, seg: 4, x: 0.058 * s * big, y: 0.052, rot: [0, 0, -s * 0.62], color: BRONZE_LT });
  });

  legs(b, p, { thigh: PLATE_DK, shin: GREAVE, boot: BLACK, kneeGuard: true, trim: BRONZE, scale: 1.24 });
  b.each((side, s) => {
    b.plate('hips', { size: [0.076, 0.115], thick: 0.028, x: 0.074 * s, y: -0.058, z: 0.018, rot: [0, 0, -s * 0.13], color: PLATE });
    b.box('hips', { size: [0.078, 0.014, 0.034], x: 0.074 * s, y: -0.114, z: 0.018, color: BRONZE_DK });
    b.torus(`knee${side}`, { r: 0.036, tube: 0.008, seg: 4, tubeSeg: 6, y: -0.100, rot: [Math.PI / 2, 0, 0], color: BRONZE_DK });
    b.box(`foot${side}`, { size: [0.056, 0.024, 0.032], y: 0.006, z: 0.062, color: BRONZE_DK });
  });

  // tabard: a long crimson drop with gold lozenges and a torn hem
  b.plate('spine', { size: [0.108, 0.200], thick: 0.018, y: -0.020, z: 0.072, color: RED });
  b.plate('hips', { size: [0.100, 0.160], thick: 0.018, y: -0.078, z: 0.064, color: RED_DK });
  for (let i = 0; i < 3; i++) {
    b.box('hips', {
      size: [0.028, 0.072 + wobble(i * 5.5, 0.022), 0.016],
      x: (i - 1) * 0.033, y: -0.190, z: 0.064, rot: [0, 0, wobble(i * 2.3, 0.11)], color: RED_DK,
    });
  }
  for (let i = 0; i < 2; i++) {
    b.box('spine', { size: [0.032, 0.032, 0.012], y: 0.012 - i * 0.066, z: 0.084, rot: [0, 0, Math.PI / 4], color: GOLD });
  }
  b.box('hips', { size: [0.028, 0.028, 0.012], y: -0.062, z: 0.076, rot: [0, 0, Math.PI / 4], color: BRONZE_LT });

  cloak(b, p, { color: PLATE_DK, lower: BLACK, tatters: true, scale: 1.16 });

  // GREATSWORD, planted point-down. The wrist sits directly under the bracer, so
  // the whole hilt rides forward of the arm: grip through the fist, guard under
  // the gauntlet, pommel capping off proud of the vambrace. SW is that offset.
  const SW = 0.024;
  b.prism('handR', { rt: 0.016, rb: 0.018, h: 0.086, y: -0.020, z: SW, color: BLACK });
  b.cyl('handR', { rt: 0.026, rb: 0.020, h: 0.018, seg: 6, y: 0.030, z: SW, color: GOLD });
  b.box('handR', { size: [0.138, 0.021, 0.032], y: -0.072, z: SW, color: BRONZE });
  b.each((side, s) => {
    b.cone('handR', { r: 0.017, h: 0.046, seg: 4, x: 0.074 * s, y: -0.072, z: SW, rot: [0, 0, -s * 1.57], color: BRONZE_LT });
  });
  b.box('handR', { size: [0.030, 0.030, 0.040], y: -0.072, z: SW, rot: [0, 0, Math.PI / 4], color: 0x150404, emissive: EYE, emissiveIntensity: 3.4 });
  b.blade('handR', { len: 0.330, w: 0.054, thick: 0.019, y: -0.082, z: SW, rot: [0, 0, Math.PI], color: IRON });
  // the fuller is a second, thinner blade so the glow tapers with the steel
  // instead of punching out through both faces near the point
  b.blade('handR', { len: 0.300, w: 0.017, thick: 0.0235, y: -0.082, z: SW, rot: [0, 0, Math.PI], color: 0x120404, emissive: EYE, emissiveIntensity: 1.9 });

  // THE CRACKED BELL, slung off the left pauldron on three iron links
  const bx = 0.132, by = -0.118;
  for (let i = 0; i < 3; i++) {
    b.torus('shoulderL', {
      r: 0.014, tube: 0.005, seg: 3, tubeSeg: 6,
      x: bx - 0.004 * i, y: -0.018 - i * 0.026, rot: [i % 2 ? 0 : Math.PI / 2, 0, 0], color: IRON,
    });
  }
  b.prism('shoulderL', { rt: 0.030, rb: 0.086, h: 0.126, x: bx, y: by, color: BRONZE });
  b.prism('shoulderL', { rt: 0.088, rb: 0.079, h: 0.022, x: bx, y: by - 0.072, color: BRONZE_DK });
  b.torus('shoulderL', { r: 0.085, tube: 0.010, seg: 4, tubeSeg: 8, x: bx, y: by - 0.080, rot: [Math.PI / 2, 0, 0], color: BRONZE_LT });
  b.sphere('shoulderL', { r: 0.027, seg: 6, rings: 4, x: bx, y: by - 0.056, color: IRON });
  // the crack — a wedge missing from the lip, still glowing from the last toll
  b.box('shoulderL', { size: [0.016, 0.104, 0.016], x: bx + 0.052, y: by - 0.028, z: 0.030, rot: [0, -0.50, 0.28], color: BLACK });
  b.box('shoulderL', { size: [0.008, 0.088, 0.010], x: bx + 0.050, y: by - 0.028, z: 0.035, rot: [0, -0.50, 0.28], color: 0x180603, emissive: EYE, emissiveIntensity: 2.6 });

  // a small answering bell on the right pauldron
  b.torus('shoulderR', { r: 0.012, tube: 0.005, seg: 3, tubeSeg: 6, x: -0.112, y: -0.040, rot: [Math.PI / 2, 0, 0], color: IRON });
  b.prism('shoulderR', { rt: 0.017, rb: 0.042, h: 0.064, x: -0.112, y: -0.092, color: BRONZE_DK });
  b.sphere('shoulderR', { r: 0.015, seg: 5, rings: 4, x: -0.112, y: -0.126, color: 0x141010, emissive: GOLD, emissiveIntensity: 1.4 });

  b.socket('weapon', 'handR', { pos: [0, -0.38, SW] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.24] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.023, 0.076] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
