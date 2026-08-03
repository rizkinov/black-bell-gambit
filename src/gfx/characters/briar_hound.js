import { RigBuilder, QUADRUPED } from '../rig.js';
import P from '../../data/palettes.js';
import { quadBody, quadLegs, beastHead, wobble } from './_parts.js';

/**
 * BRIAR HOUND — the Oathbound knight.
 *
 * Reference: a bark-dark beast grown through with dead briar. Thorns crest the
 * neck, back and haunches, antler-like branches sweep off the skull, and the
 * tail ends in a splayed brush of twigs. Moss cakes the shoulders; the eyes and
 * the gaps between hide plates burn cold cyan. Heavier at the shoulder than a
 * rimefen hound and pitched forward onto its forelegs.
 */
export function build({ height = 1.05 } = {}) {
  const p = P.briar_hound;
  const HIDE = p.bands.waist;     // 0x2e2524 — near-black bark hide
  const HIDE_LO = p.dark;         // 0x0e0c07 — belly and the deep creases
  const BARK = p.bands.legs;      // 0x432f26 — limb bark
  const BARK_LT = p.mid;          // 0x493c36 — lit bark faces
  const WOOD = p.light;           // 0x7b6c59 — dead, sun-bleached briar
  const THORN = 0x6d5b45;         // pale thorn tips; the sampler averaged these away
  const MOSS = 0x4d5a33;          // the green crusting the plates in the reference
  const CYAN = p.accent;          // 0x61fff9

  const b = new RigBuilder(QUADRUPED, { color: HIDE });

  // One briar thorn. `pitch` sweeps it along the body, `roll` splays it out.
  const thorn = (bone, o) => b.cone(bone, {
    r: (o.len ?? 0.05) * 0.24, h: o.len ?? 0.05, seg: 3,
    x: o.x ?? 0, y: o.y ?? 0, z: o.z ?? 0,
    rot: [o.pitch ?? 0, 0, o.roll ?? 0],
    color: o.color ?? WOOD,
  });

  // A branch grown from `at`. Euler order is XYZ, so the roll is applied first
  // and the pitch sweeps the already-splayed stick back — yaw would do nothing.
  // Returns a point just short of the tip, so the next segment or the terminal
  // thorn lands inside the wood instead of floating off the end of it.
  const branch = (bone, o) => {
    const [x, y, z] = o.at, h = o.h;
    const ax = -Math.sin(o.roll);
    const ay = Math.cos(o.roll) * Math.cos(o.pitch);
    const az = Math.cos(o.roll) * Math.sin(o.pitch);
    b.prism(bone, {
      rt: o.rt ?? 0.005, rb: o.rb ?? 0.014, h,
      x: x + ax * h * 0.5, y: y + ay * h * 0.5, z: z + az * h * 0.5,
      rot: [o.pitch, 0, o.roll], color: o.color ?? BARK_LT,
    });
    return [x + ax * h * 0.9, y + ay * h * 0.9, z + az * h * 0.9];
  };

  // ── body ────────────────────────────────────────────────────────
  quadBody(b, p, { color: HIDE, belly: HIDE_LO, neck: HIDE, scale: 1.06 });
  // a deeper forequarter — this hound carries its weight over the front legs
  b.prism('chest', { rt: 0.115, rb: 0.10, h: 0.20, rot: [Math.PI / 2, 0, 0], y: 0.012, z: 0.02, color: HIDE, scale: [1, 1, 0.9] });
  b.prism('chest', { rt: 0.088, rb: 0.072, h: 0.10, rot: [1.30, 0, 0], y: -0.045, z: 0.10, color: HIDE_LO, scale: [1, 1, 0.8] });

  quadLegs(b, p, { upper: BARK, lower: BARK_LT, paw: HIDE_LO, scale: 1.04 });
  beastHead(b, p, { color: HIDE, jaw: HIDE_LO, ear: BARK, glow: CYAN, glowIntensity: 3.6, scale: 1.05 });

  // ── the ridge: thorns from skull to tail, longest over the shoulders ──
  const RIDGE = [
    ['neck', 0.055, 0.10, 0.052, -0.30],
    ['neck', 0.062, 0.02, 0.070, -0.42],
    ['chest', 0.108, 0.10, 0.086, -0.52],
    ['chest', 0.112, 0.01, 0.098, -0.60],
    ['chest', 0.110, -0.08, 0.092, -0.66],
    ['spine', 0.104, 0.07, 0.080, -0.70],
    ['spine', 0.100, -0.02, 0.072, -0.74],
    ['spine', 0.096, -0.10, 0.062, -0.78],
    ['hips', 0.098, 0.06, 0.056, -0.82],
    ['hips', 0.094, -0.03, 0.048, -0.88],
    ['hips', 0.086, -0.07, 0.038, -0.96],
  ];
  RIDGE.forEach(([bone, y, z, len, pitch], i) => {
    thorn(bone, { y, z, len: len * (1 + wobble(i * 3.1, 0.14)), pitch, roll: wobble(i * 8.7, 0.12) });
    // paired shorter thorns flanking the crest
    b.each((side, s) => thorn(bone, {
      x: 0.036 * s, y: y - 0.018, z, len: len * 0.55,
      pitch: pitch * 0.7, roll: -s * (0.55 + wobble(i * 5.3, 0.18)), color: THORN,
    }));
  });

  // ── shoulder briar: the heaviest growth, splaying up and out. It is rooted in
  // the withers, on `chest` — hung off `shoulder*` it would swing with the
  // foreleg on every stride.
  b.each((side, s) => {
    for (let i = 0; i < 3; i++) {
      const t = i / 2;
      const tip = branch('chest', {
        at: [0.075 * s, 0.060, 0.030 - t * 0.070],
        pitch: -0.35 - t * 0.5, roll: -s * (0.75 + t * 0.3),
        h: 0.11 + t * 0.05, rt: 0.006, rb: 0.015, color: BARK_LT,
      });
      thorn('chest', {
        x: tip[0], y: tip[1], z: tip[2],
        len: 0.052, pitch: -0.6 - t * 0.4, roll: -s * 1.15, color: WOOD,
      });
    }
    // a moss-crusted plate over the withers, under the growth
    b.plate('chest', { size: [0.062, 0.070], thick: 0.022, x: 0.098 * s, y: 0.036, z: 0.02, rot: [0, s * 0.5, 0], color: MOSS });
  });

  // ── skull briar: branching antlers, swept back over the neck ──
  b.each((side, s) => {
    const fork = branch('head', {
      at: [0.034 * s, 0.046, -0.005], pitch: -0.72, roll: -s * 0.42,
      h: 0.155, rt: 0.007, rb: 0.017, color: BARK_LT,
    });
    const tip = branch('head', {
      at: fork, pitch: -1.05, roll: -s * 0.95, h: 0.095, rt: 0.005, rb: 0.011, color: WOOD,
    });
    thorn('head', { x: fork[0], y: fork[1], z: fork[2], len: 0.062, pitch: -0.5, roll: -s * 0.2, color: WOOD });
    thorn('head', { x: tip[0], y: tip[1], z: tip[2], len: 0.05, pitch: -0.9, roll: -s * 1.3, color: THORN });
    // brow spurs over the eyes
    thorn('head', { x: 0.034 * s, y: 0.040, z: 0.044, len: 0.042, pitch: 0.45, roll: -s * 0.5, color: THORN });
    // a tusk breaking upward out of the lower jaw
    thorn('head', { x: 0.024 * s, y: -0.024, z: 0.098, len: 0.038, pitch: 0.2, roll: -s * 0.25, color: WOOD });
  });
  // muzzle bridge — a split ridge of bark down the long jaw
  b.prism('head', { rt: 0.012, rb: 0.020, h: 0.12, rot: [1.48, 0, 0], y: 0.028, z: 0.072, color: BARK_LT, scale: [1, 1, 0.6] });

  // ── flank and haunch thorns ──
  b.each((side, s) => {
    for (let i = 0; i < 3; i++) {
      thorn('chest', { x: 0.086 * s, y: 0.052 - i * 0.030, z: 0.08 - i * 0.09, len: 0.046 + wobble(i * 2.9, 0.008), pitch: -0.5, roll: -s * (1.0 + i * 0.12), color: THORN });
    }
    for (let i = 0; i < 2; i++) {
      thorn('hips', { x: 0.082 * s, y: 0.040 - i * 0.034, z: 0.02 - i * 0.08, len: 0.050, pitch: -0.8, roll: -s * 1.1, color: WOOD });
    }
    // knotted bark knuckles — they also close the seam the leg helper leaves
    // between the upper and lower segment of each limb
    b.sphere(`elbow${side}`, { r: 0.044, seg: 5, rings: 4, scale: [1, 0.9, 1], color: BARK });
    b.sphere(`knee${side}`, { r: 0.047, seg: 5, rings: 4, scale: [1, 0.9, 1], color: BARK });
    // pasterns — the paw is its own bone and does not otherwise reach the shin
    b.prism(`foot${side}`, { rt: 0.022, rb: 0.028, h: 0.10, y: 0.055, z: -0.018, rot: [0.18, 0, 0], color: BARK_LT });
    b.prism(`paw${side}`, { rt: 0.024, rb: 0.030, h: 0.10, y: 0.055, z: -0.030, rot: [0.32, 0, 0], color: BARK_LT });
    // limb spurs — briar grows out of every joint
    thorn(`elbow${side}`, { x: 0.024 * s, y: -0.055, z: -0.024, len: 0.048, pitch: -1.3, roll: -s * 0.5, color: WOOD });
    thorn(`elbow${side}`, { x: 0.020 * s, y: -0.135, z: 0.020, len: 0.034, pitch: 1.1, roll: -s * 0.4, color: THORN });
    thorn(`knee${side}`, { x: 0.024 * s, y: -0.060, z: -0.028, len: 0.052, pitch: -1.35, roll: -s * 0.5, color: WOOD });
    thorn(`hip${side}`, { x: 0.036 * s, y: -0.055, z: -0.030, len: 0.040, pitch: -1.1, roll: -s * 0.8, color: THORN });
    // splayed bark claws
    for (let i = 0; i < 3; i++) {
      const dx = (i - 1) * 0.018;
      b.cone(`foot${side}`, { r: 0.008, h: 0.036, seg: 3, x: dx, y: -0.002, z: 0.058, rot: [2.0, 0, dx * 6], color: WOOD });
      b.cone(`paw${side}`, { r: 0.008, h: 0.036, seg: 3, x: dx, y: -0.002, z: 0.058, rot: [2.0, 0, dx * 6], color: WOOD });
    }
  });

  // ── tail: a bare branch that frays into a brush of twigs ──
  // the root, which is what ties the whole tail chain back onto the hips
  b.prism('tail1', { rt: 0.050, rb: 0.038, h: 0.13, rot: [Math.PI / 2, 0, 0], z: 0.035, color: HIDE });
  b.each((side, s) => {
    thorn('tail1', { x: 0.024 * s, y: 0.012, z: -0.06, len: 0.048, pitch: -1.0, roll: -s * 0.9, color: WOOD });
    thorn('tail2', { x: 0.018 * s, y: 0.010, z: -0.06, len: 0.042, pitch: -1.1, roll: -s * 1.0, color: THORN });
  });
  thorn('tail1', { y: 0.030, z: -0.05, len: 0.052, pitch: -0.9, color: WOOD });
  thorn('tail2', { y: 0.024, z: -0.05, len: 0.044, pitch: -1.0, color: WOOD });
  // the twig fan — the splay has to be the roll, not the yaw: yaw spins a stick
  // about its own axis and every twig would come out pointing the same way
  for (let i = 0; i < 5; i++) {
    const a = (i - 2) * 0.44;
    const pitch = -0.78 + wobble(i * 6.1, 0.16);
    const h = 0.078 + wobble(i * 4.4, 0.014);
    const tip = branch('tail3', { at: [0, 0, -0.048], pitch, roll: a, h, rt: 0.003, rb: 0.009, color: WOOD });
    thorn('tail3', { x: tip[0], y: tip[1], z: tip[2], len: 0.034, pitch, roll: a, color: THORN });
  }

  // ── moss and lichen crusting the back plates. These ride proud of the hide:
  // sunk flush they are inside a solid body and read as nothing from above. ──
  b.plate('chest', { size: [0.10, 0.075], thick: 0.026, y: 0.112, z: 0.03, rot: [1.44, 0.22, 0], color: MOSS });
  b.plate('spine', { size: [0.085, 0.070], thick: 0.024, y: 0.080, z: -0.05, rot: [1.50, -0.30, 0], color: MOSS });
  b.plate('hips', { size: [0.070, 0.060], thick: 0.024, y: 0.086, z: 0.00, rot: [1.52, 0.18, 0], color: MOSS });
  b.each((side, s) => {
    b.box(`hip${side}`, { size: [0.030, 0.055, 0.032], x: 0.030 * s, y: -0.070, z: 0.006, rot: [0, 0, -s * 0.2], color: MOSS });
    b.box('neck', { size: [0.026, 0.040, 0.022], x: 0.042 * s, y: 0.018, z: 0.030, rot: [0.4, 0, -s * 0.3], color: MOSS });
  });

  // ── cold light in the seams. Every one of these has to break the surface it
  // sits on — the board camera looks straight down. ──
  b.box('head', { size: [0.052, 0.018, 0.030], y: 0.054, z: 0.036, color: 0x04100f, emissive: CYAN, emissiveIntensity: 2.6 });
  b.box('chest', { size: [0.018, 0.024, 0.15], y: 0.114, z: -0.03, color: 0x061012, emissive: CYAN, emissiveIntensity: 1.2 });
  b.box('spine', { size: [0.016, 0.022, 0.13], y: 0.080, z: -0.02, color: 0x061012, emissive: CYAN, emissiveIntensity: 1.0 });
  b.box('hips', { size: [0.014, 0.020, 0.09], y: 0.086, z: -0.02, color: 0x061012, emissive: CYAN, emissiveIntensity: 0.8 });
  // the mouth, lit from inside, set below the snout so it is not swallowed by it
  b.box('head', { size: [0.032, 0.014, 0.066], y: -0.062, z: 0.086, color: 0x04100f, emissive: CYAN, emissiveIntensity: 2.0 });
  b.each((side, s) => {
    b.box(`shoulder${side}`, { size: [0.012, 0.052, 0.014], x: 0.046 * s, y: -0.030, color: 0x061012, emissive: CYAN, emissiveIntensity: 0.9 });
  });

  b.socket('weapon', 'head', { pos: [0, -0.02, 0.13] });
  b.socket('contact', 'chest', { pos: [0, 0.01, 0.16] });
  b.socket('vfx', 'chest', { pos: [0, 0.06, 0] });
  b.socket('eye', 'head', { pos: [0, 0.022, 0.06] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
