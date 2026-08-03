import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, arms, legs, cloak, wobble } from './_parts.js';

/**
 * LANTERN WRETCH — the Tollveil rank and file.
 *
 * Reference: a starved thing folded over on itself in rust-brown wrappings, the
 * skull craned out of a drooping peaked hood, two amber pinpricks for eyes, and
 * a heavy iron lantern dragging on a chain from one long arm. Everything is
 * near-black umber so the lantern is the only read at board distance.
 *
 * The lantern is swung out ahead of the body rather than hung plumb: plumb it
 * sits directly under the arm and the pauldron eats the glow from any camera
 * pitched steeply over the board, which is the one thing this piece cannot lose.
 */
export function build({ height = 1.3 } = {}) {
  const p = P.lantern_wretch;
  const RAG = p.bands.chest;      // 0x1f1512
  const RAG_D = p.bands.waist;    // 0x18110d
  const HOOD = p.bands.crown;     // 0x211713
  const LEGRAG = p.bands.legs;    // 0x1a100c
  const RUST = p.mid;             // 0x4a291b — the bindings
  const EMBER = p.palette[4];     // 0x854923 — scorched hem
  const AMBER = p.accent;         // 0xfbb82b
  const PALE = p.light;           // 0xedbb51
  const BONE = 0x8e7a5e;          // grey-tan skin in the plate; the sampler missed it
  const IRON = 0x241f1b;          // lantern ironwork, below every sampled band

  // The head is craned forward of the chest — the hunch is authored, not posed.
  const HZ = 0.088, HY = -0.032;
  // Lantern centre in handL space: low, and forward of the arm's shadow.
  const LX = 0.018, LY = -0.238, LZ = 0.086;
  const RAKE = 0.98;              // the hanging chain's lean, shared by every link

  const b = new RigBuilder(HUMANOID, { color: RAG });

  torso(b, p, { build: 'lean', chest: RAG, waist: RAG_D, belly: LEGRAG, depth: 0.56, collar: false });

  // the hump: a curled spine pushed up and back out of the wrappings
  b.prism('chest', { rt: 0.050, rb: 0.076, h: 0.115, y: 0.026, z: -0.050, rot: [0.44, 0, 0], color: HOOD, scale: [1.15, 1, 0.78] });
  for (let i = 0; i < 2; i++) {
    b.cone('chest', { r: 0.011, h: 0.034, seg: 3, y: 0.058 - i * 0.038, z: -0.086 + i * 0.006, rot: [-1.15, 0, 0], color: BONE });
  }
  // starved ribs, on the chest above the wrapping line where they still show
  b.each((side, s) => {
    for (let i = 0; i < 2; i++) {
      b.box('chest', { size: [0.052, 0.009, 0.020], x: 0.026 * s, y: -i * 0.030, z: 0.048 - i * 0.004, rot: [0, 0, -s * 0.22], color: BONE });
    }
  });

  // a thin neck cranked forward and down
  b.prism('neck', { rt: 0.019, rb: 0.030, h: 0.086, y: -0.004, z: 0.034, rot: [0.86, 0, 0], color: BONE });

  // hood: a long drooping peak, brim, and the dark it hides
  b.prism('head', { rt: 0.011, rb: 0.062, h: 0.130, y: HY + 0.048, z: HZ - 0.034, rot: [0.52, 0, 0], color: HOOD });
  b.prism('head', { rt: 0.062, rb: 0.046, h: 0.050, y: HY - 0.012, z: HZ + 0.008, rot: [0.34, 0, 0], color: RAG_D, scale: [1.06, 1, 1.06] });
  b.box('head', { size: [0.058, 0.044, 0.012], y: HY - 0.002, z: HZ + 0.042, rot: [0.30, 0, 0], color: 0x050403 });
  b.prism('head', { rt: 0.017, rb: 0.026, h: 0.038, y: HY - 0.038, z: HZ + 0.028, rot: [1.32, 0, 0], color: BONE });
  b.each((side, s) => {
    b.sphere('head', {
      r: 0.011, seg: 4, rings: 3, x: 0.017 * s, y: HY + 0.004, z: HZ + 0.048,
      color: 0x000000, emissive: AMBER, emissiveIntensity: 3.6,
    });
    // torn hood shards, flared wide enough to break the hood's own outline
    for (let i = 0; i < 2; i++) {
      b.cone('head', {
        r: 0.016, h: 0.070 + Math.abs(wobble(i * 3.1 + s * 2.7)) * 0.028, seg: 3,
        x: 0.058 * s, y: HY + 0.022 - i * 0.030, z: HZ - 0.040 - i * 0.016,
        rot: [Math.PI * 0.80, 0, -s * 0.88], color: i ? RAG_D : RAG,
      });
    }
  });

  // shoulders sag forward under layered rag shards
  b.each((side, s) => {
    b.plate(`shoulder${side}`, { size: [0.070, 0.086], thick: 0.014, x: 0.012 * s, y: -0.012, z: 0.006, rot: [0.30, 0, -s * 0.55], color: RAG });
    b.plate(`shoulder${side}`, { size: [0.056, 0.068], thick: 0.012, x: 0.020 * s, y: -0.058, z: 0.012, rot: [0.20, 0, -s * 0.80], color: RAG_D });
  });

  arms(b, p, { upper: RAG, lower: BONE, hand: BONE, scale: 0.60 });
  legs(b, p, { thigh: LEGRAG, shin: RAG_D, boot: p.dark, scale: 0.66 });

  b.each((side, s) => {
    // forearm binding
    b.box(`elbow${side}`, { size: [0.040, 0.016, 0.038], y: -0.036, rot: [0, 0, wobble(s * 2.3, 0.26)], color: RUST });
    // long grasping fingers
    for (let i = 0; i < 3; i++) {
      b.cone(`hand${side}`, {
        r: 0.007, h: 0.052 + i * 0.007, seg: 3, x: (i - 1) * 0.014, y: -0.052, z: 0.008,
        rot: [Math.PI + wobble(i * 4.4 + s, 0.20), 0, 0], color: BONE,
      });
    }
    // shin bindings and a splayed, pointed foot
    b.box(`knee${side}`, { size: [0.046, 0.018, 0.042], y: -0.062, color: RUST });
    b.cone(`foot${side}`, { r: 0.026, h: 0.070, seg: 4, y: 0.006, z: 0.052, rot: [1.92, 0, 0], color: p.dark });
  });

  cloak(b, p, { color: RAG_D, lower: LEGRAG, tatters: true, scale: 0.80 });

  // front wrappings, sash and a scorched hem
  b.plate('spine', { size: [0.110, 0.130], thick: 0.016, y: -0.012, z: 0.044, rot: [0.16, 0, 0.06], color: RAG });
  b.plate('hips', { size: [0.100, 0.100], thick: 0.014, y: -0.030, z: 0.044, rot: [0.10, 0, -0.09], color: RAG_D });
  b.plate('hips', { size: [0.084, 0.076], thick: 0.012, y: -0.092, z: 0.036, rot: [0, 0, 0.14], color: LEGRAG });
  b.box('hips', { size: [0.104, 0.022, 0.078], y: 0.020, rot: [0, 0, 0.07], color: RUST });
  for (let i = 0; i < 2; i++) {
    b.box('hips', { size: [0.030, 0.048, 0.012], x: (i ? -0.036 : 0.030), y: -0.128, z: 0.036, rot: [0, 0, wobble(i * 8.3, 0.22)], color: EMBER });
  }

  // a toll-marker swung clear of the hip: the chain this one never got out of
  b.box('hips', { size: [0.012, 0.052, 0.012], x: -0.078, y: -0.026, z: 0.042, color: IRON });
  b.cone('hips', { r: 0.016, h: 0.044, seg: 4, x: -0.078, y: -0.072, z: 0.042, rot: [0, 0, Math.PI], color: IRON });

  // ── the lantern: dragged low, swung forward, clear of the leg and the arm ──
  for (let i = 0; i < 3; i++) {
    const t = 0.24 + i * 0.26;
    b.torus('handL', {
      r: 0.016, tube: 0.006, seg: 4, tubeSeg: 4,
      x: LX * t, y: -0.028 - 0.124 * t, z: 0.004 + 0.082 * t,
      rot: [i % 2 ? RAKE - Math.PI / 2 : RAKE, 0, wobble(i * 5.3, 0.18)], color: IRON,
    });
  }
  b.torus('handL', { r: 0.018, tube: 0.005, seg: 4, tubeSeg: 5, x: LX, y: LY + 0.086, z: LZ, rot: [RAKE, 0, 0], color: IRON });
  b.cone('handL', { r: 0.050, h: 0.046, seg: 4, x: LX, y: LY + 0.062, z: LZ, color: IRON });
  // roof plate, cooked through by the flame — from a steep camera the cone hides
  // the glass, so the corners of this are the only glow left overhead
  b.box('handL', { size: [0.088, 0.010, 0.088], x: LX, y: LY + 0.040, z: LZ, color: 0x2a1a0c, emissive: AMBER, emissiveIntensity: 2.2 });
  b.prism('handL', {
    rt: 0.036, rb: 0.040, h: 0.086, x: LX, y: LY, z: LZ,
    color: 0x1a0d03, emissive: AMBER, emissiveIntensity: 3.8,
  });
  b.cone('handL', { r: 0.017, h: 0.050, seg: 4, x: LX, y: LY - 0.012, z: LZ, color: 0x2a1503, emissive: PALE, emissiveIntensity: 5.2 });
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    b.box('handL', { size: [0.011, 0.096, 0.011], x: LX + Math.cos(a) * 0.046, z: LZ + Math.sin(a) * 0.046, y: LY, color: IRON });
  }
  b.cone('handL', { r: 0.048, h: 0.038, seg: 4, x: LX, y: LY - 0.058, z: LZ, rot: [0, 0, Math.PI], color: IRON });
  b.cone('handL', { r: 0.014, h: 0.034, seg: 4, x: LX, y: LY - 0.092, z: LZ, rot: [0, 0, Math.PI], color: RUST });

  b.socket('weapon', 'handL', { pos: [LX, LY, LZ] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.13] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, HY + 0.004, HZ + 0.05] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
