import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, arms, pauldrons, legs, chains, wobble } from './_parts.js';

/**
 * IRON PENITENT — the Tollveil rook.
 *
 * Reference: a stooped brute welded into black riveted plate, a featureless
 * mask with two slits of furnace light, one shoulder heaped far higher than the
 * other, chains off both wrists and the belt, and a great maul carried across
 * the body. Rust-orange is the only warm colour on it.
 */
export function build({ height = 1.55 } = {}) {
  const p = P.iron_penitent;
  const IRON = 0x2f2627;          // p.palette[0] — the bulk of the plate
  const IRON_DARK = 0x1e1413;
  const PITCH = 0x0d0706;         // p.dark — joints, the inside of the mask
  const PLATE = 0x312826;         // p.bands.crown — the outer, lighter shells
  const STEEL = 0x454243;         // chain and manacle iron
  const RUST = p.accent;          // 0xc4642d — rivets and banding
  const RUST_DEEP = 0x63392d;     // the haft's oiled wood-and-rust; between accent and dark
  const ASH = 0x7e6d63;           // p.light — worn edges
  const SACK = 0x2f1316;          // p.bands.waist — the loincloth
  const EMBER = 0xffa63a;         // the mask light; hotter than any sampled pixel
  const SEAM = 0x120806;          // char under the split plate; darker than p.dark

  const b = new RigBuilder(HUMANOID, { color: IRON });

  torso(b, p, { build: 'heavy', chest: IRON, waist: IRON_DARK, belly: PLATE, collarColor: PITCH, depth: 0.86 });

  // stoop: the chest shell pitched forward, the back heaped up behind it
  b.prism('chest', { rt: 0.100, rb: 0.084, h: 0.150, y: 0.010, z: 0.022, rot: [0.24, 0, 0], color: PLATE, scale: [1, 1, 0.74] });
  b.prism('chest', { rt: 0.062, rb: 0.092, h: 0.135, x: 0.026, y: 0.036, z: -0.052, rot: [-0.38, 0, 0.10], color: IRON_DARK, scale: [1.25, 1, 0.80] });
  // bolts ride the hump's own axis, standing off its back rather than sinking in
  const HUMP = -0.38, hAxis = [Math.cos(HUMP), Math.sin(HUMP)], hBack = [Math.sin(HUMP), -Math.cos(HUMP)];
  for (let i = 0; i < 3; i++) {
    const t = 0.048 - i * 0.044, d = 0.057 + i * 0.008;
    b.box('chest', {
      size: [0.030, 0.022, 0.030], x: 0.026 + wobble(i * 2.3, 0.008),
      y: 0.036 + hAxis[0] * t + hBack[0] * d, z: -0.052 + hAxis[1] * t + hBack[1] * d,
      rot: [0, wobble(i * 5.1, 0.3), 0], color: ASH,
    });
  }

  // riveted breastplate — one slab, bolted on rather than fitted
  b.plate('chest', { size: [0.172, 0.150], thick: 0.030, y: 0.012, z: 0.064, rot: [0.16, 0, 0], color: IRON });
  b.box('chest', { size: [0.020, 0.148, 0.014], y: 0.012, z: 0.082, rot: [0.16, 0, 0], color: RUST_DEEP });
  for (let i = 0; i < 6; i++) {
    const row = i < 3 ? 1 : -1, col = (i % 3) - 1;
    b.box('chest', {
      size: [0.016, 0.016, 0.012], x: col * 0.062, y: 0.012 + row * 0.062,
      z: (col ? 0.080 : 0.090) + row * 0.010,   // the centre pair rides the raised ridge
      rot: [0.16, 0, wobble(i * 3.9, 0.18)], color: RUST,
    });
  }
  // the seam under the plate never cooled — kept dim so the mask stays the eye
  b.box('chest', { size: [0.076, 0.009, 0.010], y: -0.056, z: 0.078, color: SEAM, emissive: RUST, emissiveIntensity: 0.9 });

  // belt, and the sacking hung off it
  b.box('hips', { size: [0.176, 0.036, 0.126], y: 0.028, color: IRON_DARK });
  b.box('hips', { size: [0.038, 0.030, 0.020], y: 0.028, z: 0.066, color: RUST });
  b.cloth('hips', { wTop: 0.10, wBot: 0.085, h: 0.24, thick: 0.020, y: 0.006, z: 0.060, color: SACK });
  for (let i = 0; i < 3; i++) {
    b.box('hips', {
      size: [0.026, 0.055 + Math.abs(wobble(i * 4.4)) * 0.06, 0.016], x: (i - 1) * 0.030, y: -0.250, z: 0.060,
      rot: [0, 0, wobble(i * 6.7, 0.14)], color: SACK,
    });
  }

  // ── the mask: no face, only rivets and two slits ────────────────
  b.prism('neck', { rt: 0.052, rb: 0.066, h: 0.052, y: -0.020, color: PITCH });
  b.torus('neck', { r: 0.066, tube: 0.011, seg: 4, tubeSeg: 6, y: -0.006, rot: [Math.PI / 2, 0, 0], color: STEEL });

  b.box('head', { size: [0.108, 0.128, 0.104], y: 0.030, z: 0.010, color: IRON });
  b.prism('head', { rt: 0.034, rb: 0.058, h: 0.052, y: 0.112, z: 0.006, color: IRON_DARK, scale: [1, 1, 0.92] });
  b.plate('head', { size: [0.088, 0.104], thick: 0.024, y: 0.028, z: 0.062, color: PLATE });
  b.box('head', { size: [0.096, 0.018, 0.016], y: 0.076, z: 0.064, color: RUST_DEEP });
  for (let i = 0; i < 6; i++) {
    const col = (i % 2) ? 1 : -1;
    b.box('head', {
      size: [0.013, 0.013, 0.010], x: col * 0.038, y: 0.062 - Math.floor(i / 2) * 0.040, z: 0.074,
      rot: [0, 0, wobble(i * 8.3, 0.22)], color: RUST,
    });
  }
  // slits
  b.each((side, s) => {
    b.box('head', {
      size: [0.030, 0.014, 0.014], x: 0.021 * s, y: 0.036, z: 0.077,
      color: PITCH, emissive: EMBER, emissiveIntensity: 3.4,
    });
  });
  // breathing grille, welded shut
  for (let i = 0; i < 3; i++) {
    b.box('head', { size: [0.009, 0.042, 0.010], x: (i - 1) * 0.020, y: -0.008, z: 0.074, color: PITCH });
  }
  b.box('head', { size: [0.092, 0.020, 0.062], y: -0.034, z: 0.030, color: IRON_DARK });
  b.plate('head', { size: [0.084, 0.090], thick: 0.018, y: 0.030, z: -0.048, color: IRON_DARK });
  b.each((side, s) => {
    b.box('head', { size: [0.014, 0.014, 0.012], x: 0.030 * s, y: 0.030, z: -0.062, color: ASH });
  });

  // ── shoulders: the left is heaped, the right barely covered ──────
  pauldrons(b, p, { color: PLATE, trim: RUST, trimBand: false, scale: 1.10 });
  for (let i = 0; i < 3; i++) {
    b.plate('shoulderL', {
      size: [0.108 + i * 0.024, 0.038], thick: 0.086, x: 0.022, y: 0.086 - i * 0.038,
      rot: [0, 0, -0.30 + i * 0.06], color: i === 1 ? IRON : PLATE,
    });
  }
  b.cone('shoulderL', { r: 0.022, h: 0.100, seg: 4, x: 0.060, y: 0.148, rot: [0, 0, -0.72], color: ASH });
  // rivets on the heap's face, not inside it
  b.box('shoulderL', { size: [0.016, 0.016, 0.014], x: 0.030, y: 0.086, z: 0.049, color: RUST });
  b.box('shoulderL', { size: [0.016, 0.016, 0.014], x: 0.056, y: 0.010, z: 0.049, color: RUST });
  b.plate('shoulderR', { size: [0.104, 0.044], thick: 0.078, x: -0.012, y: -0.028, rot: [0, 0, 0.22], color: IRON_DARK });
  b.torus('shoulderR', { r: 0.026, tube: 0.008, seg: 4, tubeSeg: 6, x: -0.046, y: -0.070, rot: [0, Math.PI / 2, 0], color: STEEL });

  arms(b, p, { upper: IRON, lower: IRON_DARK, hand: PITCH, scale: 1.44 });
  b.each((side, s) => {
    b.box(`elbow${side}`, { size: [0.074, 0.078, 0.074], y: -0.020, color: PLATE });
    b.torus(`hand${side}`, { r: 0.042, tube: 0.011, seg: 4, tubeSeg: 6, y: 0.004, rot: [Math.PI / 2, 0, 0], color: STEEL });
  });
  chains(b, p, { bone: 'handL', links: 5, y: -0.052, z: 0.006, color: STEEL });
  chains(b, p, { bone: 'handR', links: 3, y: -0.052, z: -0.020, color: STEEL });
  // belt runs hang clear of the thigh plates, not through them
  chains(b, p, { bone: 'hips', links: 4, x: 0.086, y: 0.012, z: 0.082, color: STEEL });
  chains(b, p, { bone: 'hips', links: 3, x: -0.090, y: 0.012, z: 0.078, color: STEEL });

  legs(b, p, { thigh: IRON_DARK, shin: IRON, boot: PITCH, kneeGuard: true, trim: RUST_DEEP, scale: 1.40 });
  b.each((side, s) => {
    b.plate(`hip${side}`, { size: [0.078, 0.130], thick: 0.030, x: 0.010 * s, y: -0.090, z: 0.042, color: PLATE });
    b.box(`knee${side}`, { size: [0.014, 0.014, 0.012], y: -0.012, z: 0.038, color: RUST });
    b.box(`foot${side}`, { size: [0.062, 0.038, 0.046], y: 0.014, z: 0.070, color: PLATE });
    b.box(`foot${side}`, { size: [0.056, 0.020, 0.016], y: 0.000, z: 0.094, color: STEEL });
  });

  // ── the maul, carried across the body ───────────────────────────
  // One frame for the whole weapon: U runs up the haft, V crosses the head, W
  // is the head's depth. Every fitting is placed on those three axes, so a band
  // meant for a face cannot end up buried inside the block it belongs to.
  // STANDOFF holds the haft forward of the sackcloth and the shins.
  const TILT = 0.55, LEAN = 0.14, STANDOFF = 0.155;
  const HROT = [LEAN, 0, TILT];
  const cT = Math.cos(TILT), sT = Math.sin(TILT), cL = Math.cos(LEAN), sL = Math.sin(LEAN);
  const U = [-sT, cT * cL, cT * sL];
  const V = [cT, sT * cL, sT * sL];
  const W = [0, -sL, cL];
  const on = (a, c = 0, d = 0) => [
    U[0] * a + V[0] * c + W[0] * d,
    U[1] * a + V[1] * c + W[1] * d,
    U[2] * a + V[2] * c + W[2] * d + STANDOFF,
  ];

  const HEAD_S = 0.256;

  b.prism('handR', { rt: 0.017, rb: 0.020, h: 0.68, pos: on(-0.075), rot: HROT, color: RUST_DEEP });
  b.box('handR', { size: [0.046, 0.070, 0.046], pos: on(0), rot: HROT, color: PITCH });
  b.box('handR', { size: [0.044, 0.026, 0.044], pos: on(0.096), rot: HROT, color: STEEL });
  b.box('handR', { size: [0.044, 0.026, 0.044], pos: on(-0.180), rot: HROT, color: STEEL });

  // head: a block hung crosswise, striking faces out along V
  b.box('handR', { size: [0.226, 0.148, 0.156], pos: on(HEAD_S), rot: HROT, color: IRON });
  b.each((side, s) => {
    b.plate('handR', { size: [0.030, 0.136], thick: 0.148, pos: on(HEAD_S, 0.126 * s), rot: HROT, color: IRON_DARK });
    b.cone('handR', {
      r: 0.030, h: 0.040, seg: 4, pos: on(HEAD_S, 0.156 * s),
      rot: [LEAN, 0, TILT - s * Math.PI / 2], color: RUST,
    });
  });
  // strapping across both broad faces of the head, studded at the ends
  for (let i = 0; i < 4; i++) {
    const a = (i < 2 ? 1 : -1), c = (i % 2 ? 1 : -1);
    b.box('handR', {
      size: [0.216, 0.011, 0.013], pos: on(HEAD_S + a * 0.052, 0, c * 0.082), rot: HROT, color: RUST_DEEP,
    });
    b.box('handR', {
      size: [0.018, 0.018, 0.012], pos: on(HEAD_S + a * 0.052, -0.094, c * 0.084), rot: HROT, color: RUST,
    });
  }
  b.box('handR', { size: [0.172, 0.030, 0.164], pos: on(HEAD_S + 0.070), rot: HROT, color: RUST_DEEP });

  // butt spike, hanging a hand's width off the flags
  b.box('handR', { size: [0.042, 0.030, 0.042], pos: on(-0.376), rot: HROT, color: STEEL });
  b.cone('handR', { r: 0.028, h: 0.072, seg: 4, pos: on(-0.436), rot: [LEAN + Math.PI, 0, -TILT], color: ASH });

  b.socket('weapon', 'handR', { pos: on(HEAD_S) });
  b.socket('contact', 'chest', { pos: [0, 0, 0.26] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.036, 0.082] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
