import { RigBuilder, QUADRUPED } from '../rig.js';
import P from '../../data/palettes.js';
import { quadBody, quadLegs, beastHead, wobble } from './_parts.js';

/**
 * RIMEFEN HOUND — the Tollveil knight.
 *
 * Reference: a long, low, slate-plated wolf carrying a swept crest of pale ice
 * over its skull, a ridge of frost blades down the spine, a rime-crusted muzzle
 * hung with too many teeth, and one cold cyan eye burning in each side of the
 * skull. The eye is the hero light; everything else only glimmers.
 * Geometry is original; the palette is sampled from the reference plate.
 */
export function build({ height = 1.02 } = {}) {
  const p = P.rimefen_hound;
  const HIDE = 0x353b52;          // plated flank
  const HIDE_DARK = 0x1b2032;     // the shadowed underside of every plate
  const FROST = p.bands.legs;     // 0x2d4864 — the blue that pools in the seams
  const RIME = p.light;           // 0xd9d2cf — the pale crest
  const ICE = 0x9fb6c4;
  const CYAN = p.accent;          // 0x4debf3
  const TOOTH = 0xe4eef2;
  const CLAW = 0x8d99a6;
  const SEAM = 0x08131c;          // near-black backing so the glow reads as a crack

  const b = new RigBuilder(QUADRUPED, { color: HIDE });

  quadBody(b, p, { color: HIDE, belly: FROST, neck: HIDE_DARK, scale: 0.94 });
  quadLegs(b, p, { upper: HIDE, lower: HIDE_DARK, paw: FROST, scale: 0.92 });
  beastHead(b, p, { color: HIDE_DARK, jaw: FROST, ear: ICE, glow: CYAN, glowIntensity: 4.2, scale: 1.05 });

  // lower and longer than the briar hound: a stretched barrel and a dropped chest
  b.prism('spine', { rt: 0.088, rb: 0.084, h: 0.30, rot: [Math.PI / 2, 0, 0], y: -0.012, color: HIDE, scale: [1, 1, 0.74] });
  b.prism('chest', { rt: 0.086, rb: 0.074, h: 0.13, rot: [Math.PI / 2, 0, 0], y: -0.05, z: 0.03, color: FROST, scale: [1, 1, 0.7] });
  b.prism('neck', { rt: 0.046, rb: 0.062, h: 0.13, rot: [1.32, 0, 0], y: -0.01, z: 0.09, color: HIDE_DARK, scale: [1.05, 1, 0.9] });

  // dorsal ridge of ice blades — tallest over the shoulders, sweeping back.
  // `y` is the barrel surface at that station, so every socket breaks the skin.
  const ridge = [
    ['neck', 0.06, 0.074, 0.075],
    ['chest', 0.10, 0.086, 0.115],
    ['chest', 0.01, 0.090, 0.135],
    ['spine', 0.06, 0.078, 0.125],
    ['spine', -0.05, 0.074, 0.105],
    ['hips', 0.03, 0.080, 0.085],
    ['hips', -0.07, 0.070, 0.062],
  ];
  ridge.forEach(([bone, z, y, len], i) => {
    b.prism(bone, {
      rt: 0.003, rb: 0.020, h: len, y: y + len * 0.42, z,
      rot: [-0.62 + wobble(i * 3.1, 0.14), 0, wobble(i * 9.4, 0.09)],
      color: i % 2 ? RIME : ICE, scale: [0.78, 1, 1],
    });
    // paired half-blades either side, so the ridge still draws a line from above
    b.each((side, s) => {
      b.prism(bone, {
        rt: 0.003, rb: 0.012, h: len * 0.52, x: 0.042 * s, y: y * 0.80 + len * 0.16, z: z - 0.010,
        rot: [-0.70, 0, -s * 0.62], color: i % 2 ? ICE : RIME, scale: [0.7, 1, 1],
      });
    });
    // the dark socket each blade is driven into
    b.box(bone, { size: [0.034, 0.020, 0.038], y: y - 0.004, z, color: SEAM, emissive: CYAN, emissiveIntensity: 0.5 });
  });

  // shoulder frost: a fan swept up and out, the widest point of the whole animal
  b.each((side, s) => {
    for (let i = 0; i < 3; i++) {
      b.prism(`shoulder${side}`, {
        rt: 0.003, rb: 0.014 - i * 0.002, h: 0.115 - i * 0.022,
        x: (0.040 + i * 0.008) * s, y: 0.030 - i * 0.024, z: 0.020 - i * 0.034,
        rot: [-0.75 - i * 0.18, 0, -s * (0.85 + i * 0.14)],
        color: i === 1 ? RIME : ICE, scale: [0.55, 1, 1],
      });
    }
    // rime scab over the shoulder plate, and the seam under it
    b.plate(`shoulder${side}`, { size: [0.072, 0.090], thick: 0.030, x: 0.026 * s, y: -0.012, rot: [0, 0, -s * 0.22], color: HIDE });
    b.box(`shoulder${side}`, { size: [0.012, 0.078, 0.030], x: 0.052 * s, y: -0.030, color: SEAM, emissive: CYAN, emissiveIntensity: 0.5 });
    // haunch plate and its crack
    b.plate(`hip${side}`, { size: [0.078, 0.100], thick: 0.034, x: 0.020 * s, y: -0.030, rot: [0, 0, s * 0.16], color: HIDE });
    b.box(`hip${side}`, { size: [0.012, 0.086, 0.028], x: 0.048 * s, y: -0.050, color: SEAM, emissive: CYAN, emissiveIntensity: 0.5 });
    // glacial joint at knee and elbow — a glimmer in the gap, not a lamp
    b.sphere(`elbow${side}`, { r: 0.021, seg: 5, rings: 4, y: 0.004, color: SEAM, emissive: CYAN, emissiveIntensity: 0.4, scale: [1, 0.8, 1] });
    b.sphere(`knee${side}`, { r: 0.021, seg: 5, rings: 4, y: 0.004, color: SEAM, emissive: CYAN, emissiveIntensity: 0.4, scale: [1, 0.8, 1] });
    // ice shards growing backwards out of the forelegs
    b.cone(`elbow${side}`, { r: 0.009, h: 0.055, seg: 3, x: 0.014 * s, y: -0.07, z: -0.020, rot: [-2.1, 0, 0], color: ICE });
  });

  // Four planted feet. `drop` is the distance from the bone to the ground, and
  // the rear foot bone rides 0.02 higher than the front one.
  const foot = (bone, drop) => {
    b.prism(bone, { rt: 0.026, rb: 0.032, h: drop - 0.008, y: (0.048 - drop) / 2, color: HIDE_DARK });
    b.box(bone, { size: [0.058, 0.030, 0.070], y: -(drop - 0.015), z: 0.014, color: HIDE_DARK });
    for (let i = 0; i < 3; i++) {
      const dx = (i - 1) * 0.020;
      b.box(bone, { size: [0.018, 0.018, 0.038], x: dx, y: -(drop - 0.009), z: 0.052, rot: [0, -dx * 3.2, 0], color: FROST });
      b.cone(bone, { r: 0.008, h: 0.040, seg: 3, x: dx * 1.2, y: -(drop - 0.014), z: 0.074, rot: [2.05, 0, 0], color: CLAW });
    }
  };
  b.each((side) => { foot(`foot${side}`, 0.127); foot(`paw${side}`, 0.107); });

  // frost-crusted muzzle: rime grown over the snout in broken slabs
  b.prism('head', { rt: 0.030, rb: 0.040, h: 0.12, rot: [1.46, 0, 0], y: 0.008, z: 0.095, color: RIME, scale: [1.02, 1, 0.82] });
  b.box('head', { size: [0.062, 0.020, 0.052], y: 0.024, z: 0.082, rot: [0.16, 0, 0], color: ICE });
  for (let i = 0; i < 4; i++) {
    b.box('head', {
      size: [0.030, 0.016, 0.024], x: (i % 2 ? 0.040 : -0.040), y: 0.004 - i * 0.004, z: 0.070 + i * 0.028,
      rot: [wobble(i * 4.3, 0.3), wobble(i * 6.7, 0.4), 0], color: i % 2 ? RIME : ICE,
    });
  }
  b.cone('head', { r: 0.013, h: 0.030, seg: 4, y: 0.038, z: 0.135, rot: [-0.5, 0, 0], color: RIME });

  // too many teeth — a dense saw hanging clear of the jawline, every fang in air
  b.each((side, s) => {
    for (let i = 0; i < 7; i++) {
      b.cone('head', {
        r: 0.0060, h: 0.048 - (i % 2) * 0.016 - i * 0.002, seg: 3,
        x: 0.022 * s, y: -0.048, z: 0.038 + i * 0.0155,
        rot: [wobble(i * 2.9, 0.18), 0, Math.PI], color: TOOTH,
      });
    }
    // the gum line the saw is set into, lit from inside the mouth
    b.box('head', { size: [0.008, 0.014, 0.082], x: 0.031 * s, y: -0.042, z: 0.082, color: SEAM, emissive: CYAN, emissiveIntensity: 1.2 });
  });

  // the crest: long ice blades swept back off the skull, the piece's silhouette
  b.each((side, s) => {
    b.prism('head', {
      rt: 0.004, rb: 0.024, h: 0.30, x: 0.030 * s, y: 0.100, z: -0.045,
      rot: [-1.05, 0, -s * 0.28], color: RIME, scale: [0.42, 1, 1],
    });
    b.prism('head', {
      rt: 0.004, rb: 0.017, h: 0.20, x: 0.048 * s, y: 0.050, z: -0.030,
      rot: [-1.30, 0, -s * 0.55], color: ICE, scale: [0.42, 1, 1],
    });
  });
  b.prism('head', { rt: 0.004, rb: 0.020, h: 0.24, y: 0.105, z: -0.020, rot: [-0.78, 0, 0], color: ICE, scale: [0.46, 1, 1] });

  // THE EYE. A slit cut into the side of the skull, brighter than anything else
  // on the animal, with a brow shelf over it so it still reads from above.
  b.each((side, s) => {
    b.box('head', { size: [0.018, 0.034, 0.048], x: 0.050 * s, y: 0.019, z: 0.043, rot: [0, 0, -s * 0.18], color: HIDE_DARK });
    b.box('head', { size: [0.012, 0.015, 0.038], x: 0.061 * s, y: 0.021, z: 0.044, rot: [0, 0, -s * 0.18], color: SEAM, emissive: CYAN, emissiveIntensity: 5.0 });
    b.box('head', { size: [0.026, 0.013, 0.052], x: 0.048 * s, y: 0.042, z: 0.041, rot: [0, 0, -s * 0.34], color: HIDE_DARK });
  });
  // the cold burning behind the brow — the head's read from directly above
  b.box('head', { size: [0.054, 0.014, 0.032], y: 0.056, z: 0.040, color: SEAM, emissive: CYAN, emissiveIntensity: 2.2 });

  // hairline cracks in the flank plates, set proud of the barrel so they show
  b.each((side, s) => {
    for (let i = 0; i < 3; i++) {
      b.box('chest', {
        size: [0.014, 0.052, 0.011], x: 0.098 * s, y: 0.026 + wobble(i * 3.3, 0.012), z: 0.052 - i * 0.052,
        rot: [0, 0, -s * 0.12], color: SEAM, emissive: CYAN, emissiveIntensity: 0.5,
      });
      b.box('spine', {
        size: [0.014, 0.046, 0.010], x: 0.090 * s, y: 0.022 + wobble(i * 7.9, 0.012), z: 0.058 - i * 0.058,
        rot: [0, 0, -s * 0.10], color: SEAM, emissive: CYAN, emissiveIntensity: 0.45,
      });
    }
  });

  // tail: barbed with frost down its length
  for (let i = 0; i < 4; i++) {
    const bone = i < 2 ? 'tail2' : 'tail3';
    b.cone(bone, {
      r: 0.010 - i * 0.001, h: 0.048 - i * 0.008, seg: 3,
      y: 0.014, z: -0.03 - (i % 2) * 0.055,
      rot: [-2.3 + wobble(i * 5.5, 0.2), 0, 0], color: i % 2 ? ICE : RIME,
    });
  }
  b.cone('tail3', { r: 0.014, h: 0.070, seg: 4, y: 0.004, z: -0.12, rot: [-1.75, 0, 0], color: RIME });

  b.socket('weapon', 'head', { pos: [0, -0.04, 0.15] });
  b.socket('contact', 'chest', { pos: [0, 0.02, 0.16] });
  b.socket('vfx', 'chest', { pos: [0, 0.06, 0] });
  b.socket('eye', 'head', { pos: [0, 0.021, 0.052] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
