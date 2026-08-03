import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, arms, legs, cloak, skull, claws, wobble } from './_parts.js';

/**
 * CINDER SEER — the Tollveil bishop.
 *
 * Reference: a tall charred caster in a peaked cowl, black cloth banded with
 * scorched bronze, a red heart-stone at the brow and a forked staff holding a
 * burning crystal. Here the body underneath is burnt through: everything dark
 * is split by seams of coal light, and the face in the hood is a cracked skull.
 *
 * Every seam is placed PROUD of whatever covers that area — armour and cloth
 * are laid out around the cracks, never over them, or the identity vanishes.
 */
export function build({ height = 1.58 } = {}) {
  const p = P.cinder_seer;
  const SOOT = p.dark;            // 0x0c0604
  const CHAR = p.palette[1];      // 0x1f1312
  const ASH = 0x342825;           // dry grey-brown on the raised cloth folds
  const EMBER_DEEP = p.palette[4];// 0x4a0e06 — the colour inside every crack
  const RUST = p.palette[3];      // 0x873c20
  const BRONZE = 0x8a6836;        // the trim reads gold in the plate; the sampler took it as rust
  const COPPER = p.light;         // 0xc3744f
  const CINDER = p.accent;        // 0xf93c15
  const BONE = 0x584639;          // scorched skull, darker than any sampled swatch

  const b = new RigBuilder(HUMANOID, { color: CHAR });

  /** A seam of coal light let into blackened material. The whole identity. */
  const fissure = (bone, o) => b.box(bone, {
    size: o.size, x: o.x ?? 0, y: o.y ?? 0, z: o.z ?? 0,
    rot: o.rot ?? [0, 0, 0], color: EMBER_DEEP,
    emissive: CINDER, emissiveIntensity: o.i ?? 2.4,
  });

  // ── burnt body ────────────────────────────────────────────────────
  torso(b, p, { build: 'lean', chest: CHAR, waist: SOOT, belly: CHAR, collarColor: SOOT, depth: 0.66 });
  arms(b, p, { upper: CHAR, lower: SOOT, hand: BONE, scale: 0.92 });
  legs(b, p, { thigh: SOOT, shin: CHAR, boot: SOOT, scale: 0.88 });

  // the belly is split open below the plates, where nothing covers it
  for (let i = 0; i < 3; i++) {
    fissure('spine', {
      size: [0.012 + Math.abs(wobble(i * 2.3)) * 0.006, 0.028, 0.012],
      x: wobble(i * 5.1, 0.012), y: 0.048 - i * 0.034, z: 0.042,
      rot: [0, 0, wobble(i * 3.9, 0.5)], i: 2.6,
    });
  }
  fissure('chest', { size: [0.014, 0.026, 0.012], y: -0.034, z: 0.050, rot: [0, 0, 0.24], i: 2.8 });
  fissure('hips', { size: [0.048, 0.010, 0.011], y: -0.010, z: 0.074, rot: [0, 0, -0.16], i: 2.0 });
  // and again round the back, so it reads from every board angle
  fissure('chest', { size: [0.044, 0.010, 0.011], y: 0.020, z: -0.050, rot: [0, 0, 0.3], i: 2.2 });
  // light escaping the collar
  fissure('neck', { size: [0.038, 0.009, 0.010], y: -0.020, z: 0.056, i: 2.6 });

  // cracked limbs: the seams burn through the sleeve and down the outer thigh
  b.each((side, s) => {
    fissure(`shoulder${side}`, { size: [0.011, 0.072, 0.012], x: 0.026 * s, y: -0.082, z: 0.048, rot: [0, 0, wobble(s * 9.7, 0.3)] });
    fissure(`elbow${side}`, { size: [0.010, 0.050, 0.011], x: 0.018 * s, y: -0.055, z: 0.036, i: 2.2 });
    fissure(`hip${side}`, { size: [0.011, 0.062, 0.011], x: 0.032 * s, y: -0.110, z: 0.014, i: 2.0 });
  });

  // ── scorched bronze harness ───────────────────────────────────────
  // two chevron plates high on the chest, wings swept off each one
  for (let i = 0; i < 2; i++) {
    const w = 0.128 - i * 0.024;
    b.plate('chest', { size: [w, 0.030], thick: 0.020, y: 0.058 - i * 0.044, z: 0.052, rot: [0.10, 0, 0], color: i ? RUST : BRONZE });
    b.each((side, s) => {
      b.plate('chest', {
        size: [0.034, 0.026], thick: 0.018, x: (w * 0.5 + 0.008) * s, y: 0.050 - i * 0.044, z: 0.040,
        rot: [0.10, -s * 0.5, -s * 0.5], color: BRONZE,
      });
    });
  }
  // a girdle plate and the cracked buckle it carries
  b.plate('hips', { size: [0.112, 0.036], thick: 0.026, y: 0.032, z: 0.040, color: RUST });
  b.box('hips', { size: [0.030, 0.030, 0.014], y: 0.032, z: 0.056, rot: [0, 0, Math.PI / 4], color: BRONZE });
  fissure('hips', { size: [0.014, 0.014, 0.010], y: 0.032, z: 0.068, rot: [0, 0, Math.PI / 4], i: 3.2 });

  // angular pauldrons: two descending scales per side, bronze over black cloth
  b.each((side, s) => {
    b.prism(`shoulder${side}`, { rt: 0.030, rb: 0.056, h: 0.052, x: 0.012 * s, y: 0.014, rot: [0, 0, -s * 0.28], color: CHAR });
    // the scales hang below and outboard of the cap, clear of the sleeve
    for (let i = 0; i < 2; i++) {
      b.plate(`shoulder${side}`, {
        size: [0.078 - i * 0.020, 0.030 - i * 0.002], thick: 0.078 - i * 0.014,
        x: (0.034 + i * 0.018) * s, y: -0.030 - i * 0.040, z: 0,
        rot: [0, 0, -s * (0.46 + i * 0.16)], color: i ? COPPER : BRONZE,
      });
    }
    b.cone(`shoulder${side}`, { r: 0.014, h: 0.062, seg: 4, x: 0.048 * s, y: 0.030, rot: [0, 0, -s * 1.05], color: RUST });
    fissure(`shoulder${side}`, { size: [0.030, 0.008, 0.009], x: 0.030 * s, y: -0.030, z: 0.062, rot: [0, 0, -s * 0.42], i: 2.6 });
  });

  // ── cowl and cracked skull ────────────────────────────────────────
  // a deep hood built from slabs, leaving a V of shadow where a face was
  b.plate('head', { size: [0.130, 0.175], thick: 0.030, y: 0.034, z: -0.052, color: CHAR });
  b.each((side, s) => {
    b.plate('head', {
      size: [0.048, 0.186], thick: 0.078, x: 0.050 * s, y: 0.032, z: -0.004,
      rot: [0, -s * 0.44, s * 0.06], color: CHAR,
    });
    // the twin peaks of the cowl, swept back and slightly apart
    b.prism('head', {
      rt: 0.004, rb: 0.028, h: 0.175, x: 0.034 * s, y: 0.170, z: -0.020,
      rot: [-0.14, 0, -s * 0.09], color: SOOT,
    });
    b.plate('head', { size: [0.030, 0.044], thick: 0.014, x: 0.040 * s, y: 0.108, z: -0.014, rot: [0, -s * 0.5, -s * 0.2], color: BRONZE });
    // the hood itself is burnt through above the brow
    fissure('head', { size: [0.009, 0.040, 0.010], x: 0.045 * s, y: 0.095, z: 0.044, rot: [0, 0, -s * 0.34], i: 2.4 });
  });
  b.prism('head', { rt: 0.028, rb: 0.072, h: 0.070, y: 0.108, z: -0.014, color: SOOT, scale: [1, 1, 0.92] });

  skull(b, p, { color: BONE, glow: CINDER, glowIntensity: 3.4, scale: 0.90 });
  // coals sitting proud in the sockets, so the face still burns from off-axis
  b.each((side, s) => {
    b.box('head', {
      size: [0.016, 0.013, 0.010], x: 0.021 * s, y: 0.029, z: 0.052,
      color: 0x07080a, emissive: CINDER, emissiveIntensity: 3.6,
    });
  });
  // the brow ridge sits above the sockets, and the heart-stone above that
  b.plate('head', { size: [0.086, 0.018], thick: 0.020, y: 0.064, z: 0.048, rot: [0.22, 0, 0], color: BRONZE });
  b.prism('head', {
    rt: 0.021, rb: 0.001, h: 0.030, y: 0.093, z: 0.050, rot: [0, Math.PI / 4, 0], scale: [1, 1, 0.45],
    color: EMBER_DEEP, emissive: CINDER, emissiveIntensity: 3.8,
  });
  b.prism('head', {
    rt: 0.001, rb: 0.021, h: 0.038, y: 0.127, z: 0.050, rot: [0, Math.PI / 4, 0], scale: [1, 1, 0.45],
    color: EMBER_DEEP, emissive: CINDER, emissiveIntensity: 3.8,
  });

  // charred gorget under the jaw
  b.prism('neck', { rt: 0.048, rb: 0.062, h: 0.036, y: -0.026, color: SOOT, scale: [1, 1, 0.88] });
  b.plate('neck', { size: [0.070, 0.020], thick: 0.016, y: 0.004, z: 0.052, rot: [0.3, 0, 0], color: RUST });

  // ── robe ──────────────────────────────────────────────────────────
  cloak(b, p, { color: CHAR, lower: SOOT, tatters: true, scale: 1.06 });
  // a floor-length apron off the pelvis — the column that makes it a bishop.
  // It hangs from `hips`, not the thigh bones, so walking does not tear it open.
  b.cloth('hips', { wTop: 0.14, wBot: 0.19, h: 0.40, thick: 0.045, y: 0.020, z: 0.024, rot: [0, 0, 0.05], color: CHAR });
  b.plate('hips', { size: [0.052, 0.190], thick: 0.024, x: 0.014, y: -0.150, z: 0.050, rot: [0, 0, 0.08], color: ASH });
  // burnt shorter on the right: what is left of the robe still swings on the legs
  b.cloth('hipL', { wTop: 0.090, wBot: 0.110, h: 0.220, thick: 0.038, x: -0.018, y: 0.010, z: -0.012, rot: [0, 0, -0.08], color: SOOT });
  b.cloth('hipR', { wTop: 0.085, wBot: 0.100, h: 0.145, thick: 0.036, x: 0.018, y: 0.010, z: -0.012, rot: [0, 0, 0.10], color: SOOT });
  b.each((side) => {
    b.cone(`knee${side}`, { r: 0.052, h: 0.090, seg: 4, y: -0.150, rot: [0, Math.PI / 4, Math.PI], color: SOOT });
  });
  // the hem glows where it dragged through the fire — front and back
  for (let i = 0; i < 3; i++) {
    fissure('cloakLow', {
      size: [0.034, 0.010, 0.010], x: (i - 1) * 0.070, y: -0.244 + wobble(i * 6.1, 0.012), z: 0.036,
      rot: [0, 0, wobble(i * 4.4, 0.4)], i: 1.8,
    });
  }
  for (let i = 0; i < 2; i++) {
    fissure('hips', {
      size: [0.032, 0.010, 0.010], x: (i - 0.5) * 0.084, y: -0.352 + wobble(i * 3.3, 0.016), z: 0.066,
      rot: [0, 0, wobble(i * 8.8, 0.4)], i: 1.8,
    });
  }
  // sleeves: wide burnt cloth over each upper arm, cut short at the forearm
  b.each((side) => {
    b.cloth(`shoulder${side}`, { wTop: 0.090, wBot: 0.115, h: 0.150, thick: 0.033, y: -0.010, color: CHAR });
    b.cloth(`elbow${side}`, { wTop: 0.076, wBot: 0.092, h: 0.085, thick: 0.030, y: -0.010, color: ASH });
  });

  // ── ember staff ───────────────────────────────────────────────────
  // Held out clear of the sleeve (z 0.062) and planted near the ground, so the
  // pole is a silhouette and not a stick buried in the forearm.
  const SZ = 0.062;
  // ash-grey shaft, not soot: a black pole on a black robe is no silhouette
  b.prism('handR', { rt: 0.011, rb: 0.016, h: 0.875, y: 0.032, z: SZ, color: ASH });
  b.torus('handR', { r: 0.019, tube: 0.005, seg: 4, tubeSeg: 8, y: 0.280, z: SZ, rot: [Math.PI / 2, 0, 0], color: BRONZE });
  b.torus('handR', { r: 0.019, tube: 0.005, seg: 4, tubeSeg: 8, y: -0.180, z: SZ, rot: [Math.PI / 2, 0, 0], color: RUST });
  b.box('handR', { size: [0.040, 0.034, 0.078], y: -0.012, z: 0.032, color: BONE });
  // the fork that cradles the stone, the ring it hangs in, and two chain links
  b.each((side, s) => {
    b.horn('handR', { len: 0.150, r: 0.015, curve: 0.28, segs: 4, x: 0.026 * s, y: 0.470, z: SZ, rot: [0, 0, -s * 0.35], color: BRONZE });
    b.torus('handR', { r: 0.013, tube: 0.004, seg: 4, tubeSeg: 6, x: 0.058 * s, y: 0.520, z: SZ, rot: [Math.PI / 2, 0, 0], color: RUST });
  });
  b.torus('handR', { r: 0.042, tube: 0.006, seg: 4, tubeSeg: 8, y: 0.545, z: SZ, color: BRONZE });
  b.prism('handR', {
    rt: 0.032, rb: 0.001, h: 0.058, y: 0.516, z: SZ, rot: [0, Math.PI / 4, 0], scale: [1, 1, 0.5],
    color: EMBER_DEEP, emissive: CINDER, emissiveIntensity: 4.8,
  });
  b.prism('handR', {
    rt: 0.001, rb: 0.032, h: 0.076, y: 0.583, z: SZ, rot: [0, Math.PI / 4, 0], scale: [1, 1, 0.5],
    color: EMBER_DEEP, emissive: CINDER, emissiveIntensity: 4.8,
  });

  // ── casting hand ──────────────────────────────────────────────────
  claws(b, p, { bone: 'handL', color: BONE, count: 3, len: 0.062 });
  // motes lifting off the open palm, held clear of the robe
  for (let i = 0; i < 3; i++) {
    const m = 0.016 - i * 0.003;
    b.box('handL', {
      size: [m, m, m],
      x: 0.026 + wobble(i * 8.3, 0.026), y: -0.062 - i * 0.040, z: 0.062 + wobble(i * 2.7, 0.018),
      rot: [wobble(i * 1.7, 0.8), wobble(i * 3.3, 0.8), 0],
      color: EMBER_DEEP, emissive: CINDER, emissiveIntensity: 3.2 + i * 0.6,
    });
  }

  b.socket('weapon', 'handR', { pos: [0, 0.545, SZ] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.20] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.029, 0.058] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
