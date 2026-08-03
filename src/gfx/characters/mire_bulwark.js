import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, breastplate, helm, arms, pauldrons, legs, wobble } from './_parts.js';

/**
 * MIRE BULWARK — the Oathbound rook.
 *
 * Reference: a squat wall in black stone plate, moss growing in every seam, a
 * bronze-framed tower shield planted in front of it like a door and a flanged
 * mace hanging near the ground. Shoulders wider than the thing is tall, and no
 * neck at all. Geometry is original; the palette is sampled from the plate.
 */
export function build({ height = 1.52 } = {}) {
  const p = P.mire_bulwark;
  const IRON = p.palette[0];    // 0x1b1a17 — plate in shadow
  const SLATE = p.palette[1];   // 0x2d2a21 — plate catching light
  const VOID = p.dark;          // 0x0b0a0a — seams, gaps, leather
  const MOSS = p.mid;           // 0x483e2c — old growth, dried out
  const MOSS_LIT = 0x46532c;    // the live moss on the reference is greener than the sampler's average
  const BRONZE = p.palette[4];  // 0x735f41 — frame, rivets, banding
  const GOLD = p.accent;        // 0xe8b74f — the shield boss, and only the boss
  const TAN = p.light;          // 0xb39f7a — worn edges

  const b = new RigBuilder(HUMANOID, { color: IRON });

  // ── body: courses of masonry, not a torso ─────────────────────────
  torso(b, p, { build: 'heavy', chest: SLATE, waist: IRON, belly: IRON, collarColor: VOID, depth: 0.92 });
  breastplate(b, p, { color: SLATE, trim: BRONZE, beltColor: VOID, scale: 1.34 });

  // the courses run back as far as they run wide — from above this is a block,
  // not a plank. Faces stay where the breastplate sits; the mass grows rearward.
  b.plate('chest', { size: [0.330, 0.070], thick: 0.214, y: 0.052, z: -0.011, color: SLATE });
  b.plate('chest', { size: [0.306, 0.062], thick: 0.198, y: -0.014, z: -0.007, color: IRON });
  b.plate('spine', { size: [0.262, 0.064], thick: 0.188, y: 0.012, z: -0.009, color: SLATE });
  b.plate('hips', { size: [0.238, 0.058], thick: 0.178, y: 0.014, z: -0.015, color: IRON });

  // bevelled corners so the courses read as cut stone from above
  b.each((side, s) => {
    b.prism('chest', { rt: 0.032, rb: 0.040, h: 0.128, x: 0.164 * s, y: 0.018, z: -0.011, rot: [0, 0, s * 0.10], color: IRON, scale: [1, 1, 2.9] });
    b.prism('hips', { rt: 0.026, rb: 0.032, h: 0.070, x: 0.118 * s, y: 0.014, z: -0.015, color: SLATE, scale: [1, 1, 2.6] });
  });

  // rivet course proud of the chest face, not sunk into it
  for (let i = 0; i < 5; i++) {
    b.box('chest', { size: [0.019, 0.019, 0.017], x: (i - 2) * 0.062, y: 0.082, z: 0.100, color: BRONZE });
  }
  // moss caught on every upward-facing ledge — a band across the full depth of the course
  for (let i = 0; i < 4; i++) {
    b.plate('chest', {
      size: [0.052 + wobble(i * 7.7, 0.018), 0.011], thick: 0.226,
      x: (i - 1.5) * 0.072 + wobble(i * 3.1, 0.012), y: 0.088, z: -0.011 + wobble(i * 5.5, 0.012),
      color: i % 2 ? MOSS : MOSS_LIT,
    });
  }

  // ── tassets: a heavy skirt that eats most of the thigh ────────────
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.062;
    b.plate('hips', {
      size: [0.056, 0.150 + wobble(i * 11.3, 0.018)], thick: 0.028,
      x, y: -0.082, z: 0.072 - Math.abs(i - 2) * 0.014,
      rot: [0.04, wobble(i * 2.9, 0.10), 0], color: i % 2 ? IRON : SLATE,
    });
  }
  b.each((side, s) => {
    b.plate('hips', { size: [0.040, 0.140], thick: 0.100, x: 0.132 * s, y: -0.076, rot: [0, 0, -s * 0.10], color: SLATE });
  });
  b.box('hips', { size: [0.062, 0.046, 0.024], y: 0.024, z: 0.084, color: BRONZE });
  b.box('hips', { size: [0.026, 0.026, 0.016], y: 0.024, z: 0.094, rot: [0, 0, Math.PI / 4], color: TAN });
  // rear skirt — the back of a wall is still a wall
  for (let i = 0; i < 3; i++) {
    b.plate('hips', {
      size: [0.078, 0.132], thick: 0.030, x: (i - 1) * 0.078, y: -0.070, z: -0.092,
      rot: [-0.05, 0, 0], color: i % 2 ? SLATE : IRON,
    });
  }

  // ── shoulders: the widest thing on the board ──────────────────────
  arms(b, p, { upper: SLATE, lower: IRON, hand: VOID, scale: 1.5 });
  pauldrons(b, p, { color: IRON, trim: BRONZE, scale: 1.30, trimBand: false });
  b.each((side, s) => {
    b.plate(`shoulder${side}`, { size: [0.158, 0.098], thick: 0.212, x: 0.052 * s, y: 0.022, rot: [0, 0, -s * 0.16], color: SLATE });
    b.plate(`shoulder${side}`, { size: [0.138, 0.078], thick: 0.190, x: 0.068 * s, y: -0.048, rot: [0, 0, -s * 0.26], color: IRON });
    b.cone(`shoulder${side}`, { r: 0.028, h: 0.078, seg: 4, x: 0.126 * s, y: 0.042, rot: [0, 0, -s * 1.05], color: BRONZE });
    for (let i = 0; i < 3; i++) {
      b.box(`shoulder${side}`, { size: [0.015, 0.015, 0.015], x: (0.022 + i * 0.040) * s, y: 0.062, z: 0.084, color: BRONZE });
    }
    // merlons on the shoulder ledge — what makes this a fortification from above
    for (let i = 0; i < 2; i++) {
      b.box(`shoulder${side}`, { size: [0.036, 0.034, 0.062], x: (0.034 + i * 0.060) * s, y: 0.086, z: (i - 0.5) * 0.070, color: IRON });
    }
    b.plate(`shoulder${side}`, { size: [0.070, 0.010], thick: 0.150, x: 0.062 * s, y: 0.074, z: -0.014, color: MOSS_LIT });
    // upper arm: a column, not a limb
    b.plate(`shoulder${side}`, { size: [0.094, 0.096], thick: 0.096, x: 0.028 * s, y: -0.098, color: SLATE });
    b.torus(`shoulder${side}`, { r: 0.056, tube: 0.009, seg: 4, tubeSeg: 6, x: 0.028 * s, y: -0.148, rot: [Math.PI / 2, 0, 0], color: BRONZE });
    // vambrace: a cuff wider than the arm inside it
    b.plate(`elbow${side}`, { size: [0.092, 0.084], thick: 0.090, y: -0.086, color: SLATE });
    b.torus(`elbow${side}`, { r: 0.050, tube: 0.008, seg: 4, tubeSeg: 6, y: -0.126, rot: [Math.PI / 2, 0, 0], color: BRONZE });
  });

  // ── head: a blockhouse dropped onto the shoulders ─────────────────
  // gorget instead of a neck — wider than the helm, so the head sits in a trough
  // it has to reach the helm, or the head floats: top of the trough overlaps the skull
  b.prism('neck', { rt: 0.096, rb: 0.112, h: 0.092, y: 0.002, color: IRON, scale: [1, 1, 0.88] });
  b.torus('neck', { r: 0.100, tube: 0.011, seg: 4, tubeSeg: 7, y: 0.022, rot: [Math.PI / 2, 0, 0], color: BRONZE });

  // the visor outburns the boss: the face is where the eye lands first
  helm(b, p, { color: SLATE, trim: BRONZE, glow: 0xffe4a0, glowIntensity: 4.2, scale: 1.16 });
  b.plate('head', { size: [0.112, 0.030], thick: 0.104, y: 0.070, color: IRON });
  b.box('head', { size: [0.017, 0.086, 0.022], y: 0.020, z: 0.052, color: BRONZE });  // nasal bar splits the visor into two eyes
  b.each((side, s) => {
    b.plate('head', { size: [0.019, 0.078], thick: 0.088, x: 0.054 * s, y: 0.014, color: IRON });
    b.box('head', { size: [0.015, 0.015, 0.015], x: 0.054 * s, y: 0.046, z: 0.030, color: BRONZE });
  });
  b.plate('head', { size: [0.048, 0.010], thick: 0.070, x: 0.026, y: 0.086, z: -0.008, color: MOSS });

  // ── legs: short, planted wide, ending in slabs ────────────────────
  legs(b, p, { thigh: IRON, shin: SLATE, boot: VOID, kneeGuard: true, trim: BRONZE, scale: 1.52 });
  b.each((side, s) => {
    b.plate(`hip${side}`, { size: [0.108, 0.150], thick: 0.118, x: 0.018 * s, y: -0.104, color: SLATE });
    b.plate(`knee${side}`, { size: [0.094, 0.116], thick: 0.104, x: 0.016 * s, y: -0.088, color: IRON });
    b.torus(`knee${side}`, { r: 0.048, tube: 0.009, seg: 4, tubeSeg: 6, x: 0.012 * s, y: -0.014, rot: [Math.PI / 2, 0, 0], color: BRONZE });
    // sabaton: a paving stone with a bevelled toe
    b.box(`foot${side}`, { size: [0.098, 0.046, 0.124], x: 0.020 * s, y: 0.002, z: 0.014, color: IRON });
    // the toe bevel sits ON the sole — it must not become the ground contact
    b.prism(`foot${side}`, { rt: 0.030, rb: 0.046, h: 0.052, x: 0.020 * s, y: 0.024, z: 0.078, rot: [Math.PI / 2, 0, 0], color: SLATE, scale: [1, 1, 0.86] });
    b.box(`foot${side}`, { size: [0.098, 0.014, 0.022], x: 0.020 * s, y: 0.024, z: 0.052, color: BRONZE });
    b.plate(`foot${side}`, { size: [0.042, 0.009], thick: 0.052, x: 0.048 * s, y: 0.026, z: -0.012, color: MOSS_LIT });
  });

  // ── the tower shield: a door with a bronze frame ──────────────────
  const SX = 0.094, SY = -0.075, SZ = 0.140;
  b.plate('handL', { size: [0.320, 0.660], thick: 0.052, x: SX, y: SY, z: SZ, color: IRON });
  b.prism('handL', { rt: 0.118, rb: 0.160, h: 0.096, x: SX, y: SY + 0.372, z: SZ, scale: [1, 1, 0.163], color: IRON });
  b.plate('handL', { size: [0.286, 0.600], thick: 0.056, x: SX, y: SY, z: SZ, color: SLATE });

  // frame
  b.each((side, s) => {
    b.plate('handL', { size: [0.030, 0.700], thick: 0.062, x: SX + 0.145 * s, y: SY + 0.020, z: SZ, color: BRONZE });
  });
  b.plate('handL', { size: [0.320, 0.030], thick: 0.062, x: SX, y: SY - 0.315, z: SZ, color: BRONZE });
  b.plate('handL', { size: [0.300, 0.026], thick: 0.062, x: SX, y: SY + 0.330, z: SZ, color: BRONZE });
  for (let i = 0; i < 6; i++) {
    const y = SY - 0.270 + i * 0.118;
    b.each((side, s) => {
      b.box('handL', { size: [0.017, 0.017, 0.016], x: SX + 0.145 * s, y, z: SZ + 0.032, color: TAN });
    });
  }

  // the mark: a long bronze cross, point down
  b.plate('handL', { size: [0.052, 0.470], thick: 0.066, x: SX, y: SY + 0.010, z: SZ, color: BRONZE });
  b.plate('handL', { size: [0.210, 0.050], thick: 0.066, x: SX, y: SY + 0.104, z: SZ, color: BRONZE });
  b.cone('handL', { r: 0.038, h: 0.076, seg: 4, x: SX, y: SY - 0.262, z: SZ + 0.008, rot: [0, 0, Math.PI], color: BRONZE });
  b.each((side, s) => {
    b.cone('handL', { r: 0.026, h: 0.052, seg: 3, x: SX + 0.120 * s, y: SY + 0.104, z: SZ + 0.008, rot: [0, 0, -s * Math.PI / 2], color: BRONZE });
  });

  // gold boss at the crossing — the only gold on the whole creature
  b.cone('handL', { r: 0.048, h: 0.052, seg: 6, x: SX, y: SY + 0.104, z: SZ + 0.058, rot: [Math.PI / 2, 0, 0], color: GOLD });
  b.torus('handL', { r: 0.055, tube: 0.010, seg: 4, tubeSeg: 8, x: SX, y: SY + 0.104, z: SZ + 0.040, color: GOLD });
  b.sphere('handL', {
    r: 0.019, seg: 6, rings: 4, x: SX, y: SY + 0.104, z: SZ + 0.088,
    color: 0x2a1c06, emissive: GOLD, emissiveIntensity: 1.5,
  });

  // moss climbing the shield from the bottom edge
  for (let i = 0; i < 4; i++) {
    b.plate('handL', {
      size: [0.060 + wobble(i * 4.3, 0.024), 0.030 + Math.abs(wobble(i * 9.1, 0.05))], thick: 0.068,
      x: SX + (i - 1.5) * 0.078, y: SY - 0.240 + wobble(i * 6.7, 0.03), z: SZ,
      rot: [0, 0, wobble(i * 2.3, 0.14)], color: i % 2 ? MOSS : MOSS_LIT,
    });
  }
  b.plate('handL', { size: [0.230, 0.016], thick: 0.070, x: SX, y: SY + 0.352, z: SZ, color: MOSS_LIT });

  // straps and the grip block that actually carries it — the block spans from the
  // fist to the shield's back face, so the door is held rather than hovering
  b.each((side, s) => {
    b.box('handL', { size: [0.026, 0.140, 0.020], x: SX - 0.040 * s, y: SY + 0.040, z: SZ - 0.042, rot: [0, 0, s * 0.5], color: VOID });
  });
  b.box('handL', { size: [0.108, 0.040, 0.106], x: SX - 0.052, y: -0.014, z: SZ * 0.5, color: VOID });
  b.box('handL', { size: [0.084, 0.030, 0.092], x: SX - 0.044, y: SY + 0.095, z: SZ * 0.52, color: IRON });

  // ── the mace, hung low ────────────────────────────────────────────
  const TILT = -0.46;
  const dx = Math.sin(TILT), dy = -Math.cos(TILT);
  const along = (t) => ({ x: dx * t, y: dy * t, rot: [0, 0, TILT] });
  b.prism('handR', { ...along(0.175), rt: 0.014, rb: 0.017, h: 0.360, color: VOID });
  b.torus('handR', { ...along(0.030), r: 0.026, tube: 0.008, seg: 4, tubeSeg: 6, rot: [Math.PI / 2, 0, TILT], color: BRONZE });
  b.prism('handR', { ...along(0.318), rt: 0.048, rb: 0.040, h: 0.056, color: SLATE });
  b.sphere('handR', { ...along(0.372), r: 0.052, seg: 6, rings: 5, color: IRON });
  // flanges
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2 + 0.4;
    b.cone('handR', {
      r: 0.020, h: 0.062, seg: 4,
      x: dx * 0.372 + Math.cos(a) * 0.048, y: dy * 0.372 + Math.sin(a) * 0.030, z: Math.sin(a) * 0.048,
      rot: [Math.sin(a) * 1.4, 0, TILT + Math.cos(a) * 1.4], color: TAN,
    });
  }
  b.cone('handR', { x: dx * 0.432, y: dy * 0.432, r: 0.024, h: 0.058, seg: 4, rot: [0, 0, TILT + Math.PI], color: TAN });
  b.plate('handR', { ...along(0.330), size: [0.070, 0.012], thick: 0.060, color: MOSS });

  b.socket('weapon', 'handR', { pos: [dx * 0.40, dy * 0.40, 0] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.17] });   // the shield face, not thin air
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.020, 0.070] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
