import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, arms, pauldrons, legs, cloak, wobble } from './_parts.js';

/**
 * GRAVEBOUND STALKER — the Oathbound rank and file.
 *
 * Reference: a lean thing dug back out of the causeway. Black scale over
 * verdigris grave-wrappings, a hood pulled to a peak over a plated mask, an
 * open ribcage lit from inside, and a long hooked blade hanging off a dropped
 * arm. Cheap on purpose — eight of these stand on the board.
 */

/**
 * A hooked blade, built as a real chain: every link spans the chord between two
 * points of one arc, so consecutive links share an end. `horn()` in _parts spins
 * each of its links about the hand instead, which at this length and curvature
 * tears the blade into shards with 4cm and 10cm of open air between them.
 * `edge` welds the lit edge to the same arc, so the glow can never drift off it.
 */
function hookBlade(b, bone, o) {
  const { len, r, segs, curve, x = 0, color, edge, glow, edgeFrom = 1 } = o;
  const step = len / segs;
  let y = o.y ?? 0, z = o.z ?? 0;
  for (let i = 0; i < segs; i++) {
    const phi = curve * (i + 0.5) / segs;          // chord heading, 0 = straight down
    const dy = -Math.cos(phi), dz = Math.sin(phi);
    const my = y + dy * step * 0.5, mz = z + dz * step * 0.5;
    const rb = r * (1 - i / segs);
    b.prism(bone, {
      rt: r * (1 - (i + 1) / segs), rb, h: step,
      x, y: my, z: mz, rot: [Math.PI - phi, 0, 0], color,
    });
    if (edge && i / segs >= edgeFrom) {
      b.box(bone, {
        size: [0.007, step * 1.04, rb * 2.4], x, y: my, z: mz,
        rot: [Math.PI - phi, 0, 0], color: edge, emissive: glow, emissiveIntensity: 2.1,
      });
    }
    y += dy * step; z += dz * step;
  }
}

export function build({ height = 1.34 } = {}) {
  const p = P.gravebound_stalker;
  const IRON = 0x211f20;        // scale plate
  const PITCH = p.dark;         // straps, boots, the inside of the hood
  const WRAP = 0x2e3b41;        // grave cloth
  const WRAP_LIT = 0x465d64;
  const BONE = p.light;         // bone, gone cold and pale green
  const LEATHER = p.mid;
  const CYAN = p.accent;
  // Darker than anything the sampler found — it exists only to sit behind the
  // glow so the emissive reads as light and not as paint.
  const VOID = 0x04080a;

  const TILT = 0.30;            // everything above the waist leans into the walk

  const b = new RigBuilder(HUMANOID, { color: IRON });

  // Shallow on purpose: the front plane of the torso has to sit BEHIND the ribs,
  // or the cavity light ends up buried inside its own chest.
  torso(b, p, { build: 'lean', chest: IRON, waist: p.bands.waist, belly: WRAP, collar: false, depth: 0.46 });

  // the hunch: a shoulder shell hauled up behind the neck, kept clear of the cloak
  b.prism('chest', { rt: 0.050, rb: 0.078, h: 0.112, y: 0.048, z: -0.022, rot: [-0.50, 0, 0], color: IRON, scale: [1.24, 1, 0.50] });

  // ribcage — this one has stopped pretending, and the light gets out.
  // The cavity slab stands proud of the torso plane; the ribs arch in front of it.
  b.box('chest', { size: [0.056, 0.086, 0.020], y: 0.004, z: 0.034, color: VOID, emissive: CYAN, emissiveIntensity: 1.6 });
  b.prism('spine', { rt: 0.008, rb: 0.011, h: 0.13, y: 0.030, z: 0.048, color: BONE });
  b.each((side, s) => {
    for (let i = 0; i < 3; i++) {
      b.box('chest', {
        size: [0.056 - i * 0.005, 0.010, 0.011],
        x: 0.026 * s, y: 0.030 - i * 0.030, z: 0.050 - i * 0.006,
        rot: [0, s * 0.55, s * (0.26 + i * 0.07)], color: BONE,
      });
    }
  });
  b.box('spine', { size: [0.030, 0.030, 0.014], y: -0.030, z: 0.036, rot: [0, 0, Math.PI / 4], color: VOID, emissive: CYAN, emissiveIntensity: 1.1 });

  // wrappings: a strap over one shoulder, a rag down the other side, a throat binding —
  // both routed off the sternum so nothing covers the cavity
  b.cloth('chest', { wTop: 0.078, wBot: 0.058, h: 0.21, thick: 0.03, x: 0.054, y: 0.052, z: 0.026, rot: [0.10, 0, 0.30], color: WRAP });
  b.cloth('chest', { wTop: 0.09, wBot: 0.14, h: 0.16, thick: 0.03, x: -0.058, y: 0.050, z: -0.006, rot: [0, 0, -0.34], color: WRAP_LIT });
  b.prism('neck', { rt: 0.030, rb: 0.044, h: 0.062, y: -0.010, z: 0.006, rot: [0.2, 0, 0], color: WRAP });

  // head: hood pulled to a peak over a plated mask, two slit lights in it
  b.prism('head', { rt: 0.024, rb: 0.058, h: 0.100, y: 0.030, z: -0.004, rot: [TILT, 0, 0], color: PITCH, scale: [1, 1, 0.95] });
  b.cone('head', { r: 0.030, h: 0.070, seg: 4, y: 0.070, z: -0.036, rot: [-0.85, 0, 0], color: IRON });
  b.prism('head', { rt: 0.030, rb: 0.037, h: 0.062, y: 0.004, z: 0.030, rot: [TILT, 0, 0], color: IRON, scale: [1, 1, 0.8] });
  // the face is a stack, front to back: mask plate, then the dark it recesses
  // into, then the slits standing proud of the dark. Nothing here may be flush.
  b.plate('head', { size: [0.062, 0.030], thick: 0.014, y: 0.016, z: 0.061, rot: [TILT, 0, 0], color: VOID });
  b.each((side, s) => {
    b.box('head', {
      size: [0.024, 0.010, 0.014], x: 0.018 * s, y: 0.018, z: 0.070,
      rot: [TILT, 0, -s * 0.30], color: VOID, emissive: CYAN, emissiveIntensity: 3.4,
    });
  });
  b.box('head', { size: [0.062, 0.013, 0.016], y: 0.036, z: 0.058, rot: [TILT, 0, 0], color: IRON });
  b.box('head', { size: [0.046, 0.026, 0.020], y: -0.024, z: 0.034, rot: [TILT, 0, 0], color: WRAP });

  arms(b, p, { upper: IRON, lower: WRAP, hand: PITCH, scale: 0.82 });
  pauldrons(b, p, { color: IRON, trim: BONE, spike: true, trimBand: false, scale: 0.95 });
  b.each((side, s) => {
    b.box(`elbow${side}`, { size: [0.046, 0.030, 0.042], y: -0.100, rot: [0, 0, s * 0.1], color: WRAP_LIT });
  });

  legs(b, p, { thigh: p.bands.legs, shin: IRON, boot: PITCH, scale: 0.82 });
  b.each((side, s) => {
    b.cone(`foot${side}`, { r: 0.010, h: 0.034, seg: 3, y: -0.002, z: 0.058, rot: [1.9, 0, 0], color: BONE });
  });

  // belt, and the rags that hang off it
  b.box('hips', { size: [0.100, 0.020, 0.076], y: 0.020, color: LEATHER });
  // Skirt and rags stay inside the gap between the thighs — they hang off `hips`
  // and the legs swing through anything that strays over them.
  b.cloth('hips', { wTop: 0.105, wBot: 0.082, h: 0.16, thick: 0.03, y: 0.010, z: 0.044, color: WRAP });
  for (let i = 0; i < 3; i++) {
    b.box('hips', {
      size: [0.018, 0.05 + Math.abs(wobble(i * 4.3)) * 0.06, 0.014],
      x: (i - 1) * 0.018, y: -0.160, z: 0.034,
      rot: [0, 0, wobble(i * 9.1, 0.12)], color: WRAP_LIT,
    });
  }
  cloak(b, p, { color: WRAP, lower: p.bands.waist, tatters: false, scale: 0.62 });
  for (let i = 0; i < 3; i++) {
    b.box('cloakLow', {
      size: [0.026, 0.07 + Math.abs(wobble(i * 2.9)) * 0.08, 0.016],
      x: (i - 1) * 0.052, y: -0.270, z: -0.008,
      rot: [0, 0, wobble(i * 6.7, 0.18)], color: p.bands.waist,
    });
  }

  // the hooked blade — held point-down, curling forward, still holding light
  b.prism('handR', { rt: 0.009, rb: 0.011, h: 0.10, y: -0.045, rot: [0.12, 0, 0], color: LEATHER });
  b.box('handR', { size: [0.050, 0.014, 0.022], y: -0.098, rot: [0.12, 0, 0], color: IRON });
  hookBlade(b, 'handR', {
    len: 0.26, r: 0.028, segs: 5, curve: 1.9, y: -0.100, z: 0.006,
    color: BONE, edge: VOID, glow: CYAN, edgeFrom: 0.55,
  });

  // off hand: a shorter hook grown straight out of the wrapped fist
  b.box('handL', { size: [0.042, 0.032, 0.036], y: -0.028, color: WRAP_LIT });
  hookBlade(b, 'handL', { len: 0.17, r: 0.019, segs: 4, curve: 2.0, y: -0.036, z: 0.004, color: BONE });

  // weapon rides the hook's point, where the strike actually lands
  b.socket('weapon', 'handR', { pos: [0, -0.230, 0.188] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.18] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0.04] });
  b.socket('eye', 'head', { pos: [0, 0.017, 0.068] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
