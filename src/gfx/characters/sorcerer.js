import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, pauldrons, legs, chains, wobble } from './_parts.js';

/**
 * SORCERER — the Oathbound queen.
 *
 * Reference: an evensong arcanist under a tall peaked hood, black robes cut with
 * deep crimson and bronze diamonds, a staff crowned with a burning shard. Narrow
 * through the shoulders, flared to a wedge at the hem, and utterly still — one
 * arm raised to the staff, the other lower and open around a lit splinter.
 * Geometry is original; the palette is sampled from the reference plate.
 */
export function build({ height = 1.8 } = {}) {
  const p = P.sorcerer;
  const ROBE = p.bands.chest;          // 0x282427
  const ROBE_DARK = p.bands.legs;      // 0x221d1e
  const HOOD = p.bands.crown;          // 0x2b292c
  const CRIMSON = 0x7d2029;            // the mantle reads far brighter than the sampled average
  const CRIMSON_DEEP = p.bands.waist;  // 0x481318
  const BRONZE = 0x9a7038;             // trim: the sampler folded the bronze into p.light
  const BRONZE_DARK = 0x5a4020;
  const EMBER = p.accent;              // 0xfc5623
  const SHARD = 0x2b0703;
  const GLOVE = 0x191315;

  // Arm geometry is authored raised/lowered inside the bones — the rest pose
  // hangs straight, the caster does not.
  const AL = 0.72;                     // open hand: forearm angle off vertical-down
  const AR = 0.55;                     // staff hand: forearm angle off vertical-up
  const GRIP = [-0.055, 0.286, 0.084]; // where handR's fingers actually close, in bone space
  const STAFF = 0.062;                 // lifts the ferrule clear of the sole plane

  const b = new RigBuilder(HUMANOID, { color: ROBE });

  // ── body ────────────────────────────────────────────────────────
  torso(b, p, {
    build: 'lean', chest: ROBE, waist: ROBE_DARK, belly: CRIMSON_DEEP,
    collarColor: CRIMSON_DEEP, depth: 0.72,
  });
  b.prism('chest', { rt: 0.086, rb: 0.098, h: 0.15, color: ROBE, scale: [1, 1, 0.70] });
  b.prism('spine', { rt: 0.096, rb: 0.108, h: 0.11, color: ROBE_DARK, scale: [1, 1, 0.70] });

  // the crimson mantle: a shawl over the shoulders, pointed front and back
  b.prism('chest', { rt: 0.076, rb: 0.126, h: 0.088, y: 0.070, color: CRIMSON, scale: [1, 1, 0.80] });
  b.cone('chest', { r: 0.064, h: 0.125, seg: 4, y: 0.005, z: 0.032, rot: [Math.PI, 0.785, 0], color: CRIMSON, scale: [1, 1, 0.52] });
  b.cone('chest', { r: 0.058, h: 0.105, seg: 4, y: 0.012, z: -0.034, rot: [Math.PI, 0.785, 0], color: CRIMSON_DEEP, scale: [1, 1, 0.5] });
  b.torus('chest', { r: 0.116, tube: 0.008, seg: 4, tubeSeg: 8, y: 0.030, rot: [Math.PI / 2, 0, 0], color: BRONZE_DARK, scale: [1, 0.8, 1] });
  // bronze piping down the mantle's V, and the clasp that holds it shut
  b.each((side, s) => {
    b.box('chest', { size: [0.012, 0.115, 0.012], x: 0.036 * s, y: 0.052, z: 0.062, rot: [0.1, 0, s * 0.52], color: BRONZE });
  });
  b.box('chest', { size: [0.030, 0.030, 0.014], y: 0.104, z: 0.058, rot: [0, 0, 0.785], color: BRONZE });
  // the crimson under-robe showing between mantle and belt
  b.plate('spine', { size: [0.056, 0.115], thick: 0.016, y: 0.010, z: 0.078, rot: [-0.10, 0, 0], color: CRIMSON_DEEP });
  b.box('spine', { size: [0.022, 0.022, 0.012], y: 0.048, z: 0.088, rot: [0, 0, 0.785], color: BRONZE_DARK });

  // ── head ────────────────────────────────────────────────────────
  // the hood shell is authored here, not taken from hood() — that helper buries
  // its own pair of eyes inside this recess, which would double the face lights
  b.prism('head', { rt: 0.030, rb: 0.078, h: 0.115, y: 0.030, color: HOOD, scale: [1, 1, 1.05] });
  b.prism('head', { rt: 0.070, rb: 0.052, h: 0.050, y: -0.020, z: 0.012, color: HOOD, scale: [1, 1, 1.1] });
  // the peak: a tall faceted pyramid, the whole reason this reads as a caster
  b.cone('head', { r: 0.056, h: 0.13, seg: 4, y: 0.115, rot: [0, 0.785, 0], color: HOOD, scale: [1, 1, 0.94] });
  b.cone('head', { r: 0.030, h: 0.085, seg: 4, y: 0.212, rot: [0, 0.785, 0], color: ROBE_DARK });
  // brow plate over an unlit recess — the only things in there are the two lights
  b.plate('head', { size: [0.076, 0.040], thick: 0.016, y: 0.058, z: 0.044, rot: [0.34, 0, 0], color: HOOD });
  b.box('head', { size: [0.072, 0.011, 0.018], y: 0.040, z: 0.052, color: BRONZE_DARK });
  b.box('head', { size: [0.068, 0.044, 0.010], y: 0.012, z: 0.056, color: 0x05060a });
  b.each((side, s) => {
    b.box('head', {
      size: [0.013, 0.019, 0.012], x: 0.017 * s, y: 0.017, z: 0.060,
      color: SHARD, emissive: EMBER, emissiveIntensity: 3.0,
    });
  });
  b.torus('head', { r: 0.080, tube: 0.008, seg: 4, tubeSeg: 7, y: -0.036, rot: [Math.PI / 2, 0, 0], color: BRONZE, scale: [1, 0.9, 1] });
  b.prism('head', { rt: 0.070, rb: 0.058, h: 0.030, y: -0.052, color: CRIMSON_DEEP, scale: [1, 1, 1.05] });

  // ── shoulders ───────────────────────────────────────────────────
  pauldrons(b, p, { color: ROBE_DARK, trim: BRONZE_DARK, spike: false, scale: 1.06 });
  b.each((side, s) => {
    b.prism(`shoulder${side}`, { rt: 0.028, rb: 0.060, h: 0.048, y: 0.036, x: 0.012 * s, rot: [0, 0, -s * 0.30], color: ROBE });
    b.plate(`shoulder${side}`, { size: [0.072, 0.048], thick: 0.020, y: 0.020, z: 0.028, rot: [0.24, 0, -s * 0.30], color: BRONZE_DARK });
    b.box(`shoulder${side}`, { size: [0.020, 0.020, 0.014], y: 0.030, z: 0.040, rot: [0, 0, 0.785], color: BRONZE });
    b.cloth(`shoulder${side}`, { wTop: 0.075, wBot: 0.055, h: 0.085, thick: 0.022, x: 0.030 * s, y: -0.014, color: CRIMSON_DEEP });
  });

  // ── arms: right raised to the staff, left lower and open ────────
  const cl = Math.cos(AL), sl = Math.sin(AL);
  const cr = Math.cos(AR), sr = Math.sin(AR);

  b.prism('shoulderL', { rt: 0.030, rb: 0.026, h: 0.150, y: -0.078, x: 0.010, rot: [0, 0, -0.18], color: ROBE });
  b.prism('elbowL', { rt: 0.021, rb: 0.026, h: 0.155, x: 0.022, y: -0.0775 * cl, z: 0.0775 * sl, rot: [Math.PI - AL, 0, 0], color: ROBE_DARK });
  b.prism('elbowL', { rt: 0.070, rb: 0.046, h: 0.105, x: 0.022, y: -0.0525 * cl, z: 0.0525 * sl, rot: [Math.PI - AL, 0, 0], color: ROBE });
  b.prism('elbowL', { rt: 0.072, rb: 0.062, h: 0.020, x: 0.022, y: -0.108 * cl, z: 0.108 * sl, rot: [Math.PI - AL, 0, 0], color: p.mid });

  b.prism('shoulderR', { rt: 0.030, rb: 0.026, h: 0.150, y: -0.078, rot: [0, 0, 0.10], color: ROBE });
  b.prism('elbowR', { rt: 0.021, rb: 0.026, h: 0.170, y: 0.085 * cr, z: 0.085 * sr, rot: [AR, 0, 0], color: ROBE_DARK });
  b.prism('elbowR', { rt: 0.040, rb: 0.068, h: 0.110, y: 0.055 * cr, z: 0.055 * sr, rot: [AR, 0, 0], color: ROBE });
  b.prism('elbowR', { rt: 0.070, rb: 0.058, h: 0.022, y: 0.012 * cr, z: 0.012 * sr, rot: [AR, 0, 0], color: p.mid });

  // ── hands ───────────────────────────────────────────────────────
  // open palm, tilted up under a splinter of the same fire as the staff
  const hlX = 0.028, hlY = 0.150 - 0.150 * cl, hlZ = 0.150 * sl;
  b.plate('handL', { size: [0.052, 0.058], thick: 0.024, x: hlX, y: hlY, z: hlZ, rot: [0.95, 0, 0], color: GLOVE });
  for (let i = 0; i < 3; i++) {
    b.box('handL', {
      size: [0.013, 0.042, 0.013], x: hlX + (i - 1) * 0.018, y: hlY + 0.020, z: hlZ + 0.030,
      rot: [1.25 + wobble(i * 3.1, 0.12), 0, 0], color: GLOVE,
    });
  }
  b.box('handL', { size: [0.013, 0.034, 0.013], x: hlX - 0.028, y: hlY + 0.004, z: hlZ + 0.014, rot: [0.9, 0, -0.7], color: GLOVE });
  b.cone('handL', { r: 0.020, h: 0.048, seg: 4, x: hlX, y: hlY + 0.078, z: hlZ + 0.024, rot: [0, 0.785, 0], color: SHARD, emissive: EMBER, emissiveIntensity: 3.0, scale: [1, 1, 0.7] });
  b.cone('handL', { r: 0.020, h: 0.030, seg: 4, x: hlX, y: hlY + 0.039, z: hlZ + 0.024, rot: [Math.PI, 0.785, 0], color: SHARD, emissive: EMBER, emissiveIntensity: 3.0, scale: [1, 1, 0.7] });

  // closed fist around the shaft
  b.box('handR', { size: [0.044, 0.052, 0.040], x: GRIP[0], y: GRIP[1], z: GRIP[2], rot: [0.2, 0, 0], color: GLOVE });
  b.box('handR', { size: [0.016, 0.020, 0.046], x: GRIP[0] + 0.020, y: GRIP[1] + 0.012, z: GRIP[2], color: GLOVE });
  b.torus('handR', { r: 0.030, tube: 0.007, seg: 4, tubeSeg: 6, x: GRIP[0], y: GRIP[1] + 0.030, z: GRIP[2], rot: [Math.PI / 2, 0, 0], color: BRONZE_DARK });

  // ── robe: the wedge ─────────────────────────────────────────────
  b.box('hips', { size: [0.196, 0.038, 0.150], y: 0.046, color: CRIMSON_DEEP });
  b.torus('hips', { r: 0.104, tube: 0.010, seg: 4, tubeSeg: 8, y: 0.046, rot: [Math.PI / 2, 0, 0], color: BRONZE, scale: [1, 0.78, 1] });
  b.prism('hips', { rt: 0.108, rb: 0.156, h: 0.200, y: -0.130, color: ROBE, scale: [1, 1, 0.78] });
  b.prism('hips', { rt: 0.152, rb: 0.198, h: 0.185, y: -0.245, color: ROBE_DARK, scale: [1, 1, 0.66] });
  b.prism('hips', { rt: 0.192, rb: 0.206, h: 0.046, y: -0.318, color: ROBE, scale: [1, 1, 0.64] });
  // the crimson under-robe, hanging past the black hem to a point
  b.plate('hips', { size: [0.086, 0.310], thick: 0.020, y: -0.215, z: 0.130, rot: [-0.16, 0, 0], color: CRIMSON });
  b.cone('hips', { r: 0.048, h: 0.070, seg: 4, y: -0.386, z: 0.140, rot: [Math.PI, 0.785, 0], color: CRIMSON, scale: [1, 1, 0.34] });
  b.each((side, s) => {
    b.plate('hips', { size: [0.070, 0.225], thick: 0.018, x: 0.118 * s, y: -0.220, z: 0.058, rot: [-0.10, s * 0.5, 0], color: CRIMSON_DEEP });
  });
  // bronze seams where one robe layer overlaps the next
  b.each((side, s) => {
    b.plate('hips', { size: [0.125, 0.018], thick: 0.014, x: 0.062 * s, y: -0.226, z: 0.104, rot: [-0.14, 0, -s * 0.30], color: BRONZE_DARK });
    b.plate('hips', { size: [0.150, 0.018], thick: 0.014, x: 0.086 * s, y: -0.313, z: 0.098, rot: [-0.14, 0, -s * 0.22], color: p.palette[1] });
  });
  // bronze diamonds down the placket
  for (let i = 0; i < 4; i++) {
    b.box('hips', {
      size: [0.030, 0.030, 0.014], y: -0.108 - i * 0.070, z: 0.136 + i * 0.011,
      rot: [-0.16, 0, 0.785], color: i % 2 ? BRONZE_DARK : BRONZE,
    });
  }
  // belt studs
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    b.box('hips', { size: [0.026, 0.026, 0.012], x: t * 0.082, y: 0.046, z: 0.096 - Math.abs(t) * 0.030, rot: [0, 0, 0.785], color: BRONZE });
  }
  chains(b, p, { bone: 'hips', links: 3, x: -0.062, y: 0.026, z: 0.086, color: BRONZE_DARK });
  b.cone('hips', { r: 0.018, h: 0.050, seg: 4, x: -0.062, y: -0.076, z: 0.086, rot: [Math.PI, 0.785, 0], color: BRONZE });

  // hem points — the robe ends in blades, not a line. They stop above the sole:
  // the walk IK plants the foot BONE at y=0, so the boot owns ground contact.
  for (let i = 0; i < 9; i++) {
    const t = (i - 4) / 4;
    const front = i < 6;
    b.cone('hips', {
      r: 0.030, h: 0.090 + wobble(i * 4.3, 0.026), seg: 4,
      x: t * (front ? 0.150 : 0.110), y: -0.325, z: front ? 0.098 - Math.abs(t) * 0.045 : -0.096,
      rot: [Math.PI, 0.785, 0], color: i % 3 === 1 ? CRIMSON_DEEP : ROBE, scale: [1, 1, 0.7],
    });
  }

  // ── legs, mostly swallowed by the robe ──────────────────────────
  legs(b, p, { thigh: ROBE_DARK, shin: p.dark, boot: p.dark, scale: 0.85 });
  b.each((side, s) => {
    // the boot: a sole flush with the foot bone, and a long pointed toe
    b.box(`foot${side}`, { size: [0.052, 0.020, 0.092], y: 0.007, z: 0.026, color: p.dark });
    b.cone(`foot${side}`, { r: 0.026, h: 0.105, seg: 4, y: 0.016, z: 0.114, rot: [Math.PI / 2, 0.785, 0], color: p.dark });
    b.box(`foot${side}`, { size: [0.038, 0.013, 0.028], y: 0.030, z: 0.030, color: BRONZE_DARK });
    // a bronze cuff, so the boot separates from the near-black hem above it
    b.prism(`knee${side}`, { rt: 0.030, rb: 0.026, h: 0.020, y: -0.170, color: BRONZE_DARK });
  });

  // the outer robe, hung off the cloak chain so the secondary springs drive
  // something visible — cloak()'s panels sit inside this skirt and never show
  b.cloth('cloak', { wTop: 0.200, wBot: 0.260, h: 0.240, thick: 0.045, z: -0.045, color: ROBE_DARK });
  b.cloth('cloakLow', { wTop: 0.260, wBot: 0.330, h: 0.300, thick: 0.052, z: -0.055, color: ROBE });
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    b.cone('cloakLow', {
      r: 0.026, h: 0.090 + wobble(i * 6.1, 0.028), seg: 4,
      x: t * 0.108, y: -0.310, z: -0.052 - Math.abs(t) * 0.018,
      rot: [Math.PI, 0.785, 0], color: i % 2 ? CRIMSON_DEEP : ROBE_DARK, scale: [1, 1, 0.7],
    });
  }

  // ── the staff: shaft to the floor, a burning shard above the hood ──
  b.prism('handR', { rt: 0.013, rb: 0.016, h: 0.940, x: GRIP[0], y: 0.085 + STAFF, z: GRIP[2], color: 0x191416 });
  b.cone('handR', { r: 0.022, h: 0.090, seg: 4, x: GRIP[0], y: -0.430 + STAFF, z: GRIP[2], rot: [Math.PI, 0.785, 0], color: BRONZE });
  b.torus('handR', { r: 0.024, tube: 0.008, seg: 4, tubeSeg: 6, x: GRIP[0], y: -0.372 + STAFF, z: GRIP[2], rot: [Math.PI / 2, 0, 0], color: BRONZE_DARK });
  b.torus('handR', { r: 0.024, tube: 0.008, seg: 4, tubeSeg: 6, x: GRIP[0], y: 0.100 + STAFF, z: GRIP[2], rot: [Math.PI / 2, 0, 0], color: p.light });
  // the head: a bronze fork, two swept wings, and the shard between them
  b.prism('handR', { rt: 0.034, rb: 0.024, h: 0.060, x: GRIP[0], y: 0.462 + STAFF, z: GRIP[2], color: BRONZE });
  b.each((side, s) => {
    b.blade('handR', {
      len: 0.140, w: 0.028, thick: 0.020, x: GRIP[0] + 0.042 * s, y: 0.480 + STAFF, z: GRIP[2],
      rot: [0, 0, -s * 0.24], color: BRONZE,
    });
    b.cone('handR', { r: 0.013, h: 0.044, seg: 4, x: GRIP[0] + 0.052 * s, y: 0.466 + STAFF, z: GRIP[2], rot: [Math.PI, 0, -s * 0.5], color: BRONZE_DARK });
  });
  b.cone('handR', { r: 0.046, h: 0.105, seg: 4, x: GRIP[0], y: 0.562 + STAFF, z: GRIP[2], rot: [0, 0.785, 0], color: SHARD, emissive: EMBER, emissiveIntensity: 4.0, scale: [1, 1, 0.62] });
  b.cone('handR', { r: 0.046, h: 0.075, seg: 4, x: GRIP[0], y: 0.524 + STAFF, z: GRIP[2], rot: [Math.PI, 0.785, 0], color: SHARD, emissive: EMBER, emissiveIntensity: 4.0, scale: [1, 1, 0.62] });
  b.sphere('handR', { r: 0.023, seg: 6, rings: 4, x: GRIP[0], y: 0.552 + STAFF, z: GRIP[2], color: SHARD, emissive: p.palette[4], emissiveIntensity: 2.4 });

  b.socket('weapon', 'handR', { pos: [GRIP[0], 0.562 + STAFF, GRIP[2]] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.20] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.018, 0.056] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
