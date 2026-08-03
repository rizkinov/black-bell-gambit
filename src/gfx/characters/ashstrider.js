import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, hood, arms, pauldrons, legs, wobble } from './_parts.js';

/**
 * ASHSTRIDER — the Oathbound bishop.
 *
 * Reference: a lean faceted scout in blue-black plate under a crimson mantle,
 * copper strapping, a cold cyan slit where a face should be, a shortbow carried
 * in the bow hand and arrows over the shoulder. Geometry is original; the
 * palette is sampled from the reference plate.
 */
export function build({ height = 1.66 } = {}) {
  const p = P.ashstrider;
  const INK = 0x252631;           // faceted plate
  const INK_DARK = p.bands.legs;  // 0x181b26
  const SOOT = p.dark;            // 0x130b0b
  const CRIM = 0x923637;
  const CRIM_DARK = 0x521f1f;
  const SLATE = p.mid;            // 0x435264
  const STEEL = p.light;          // 0x919da2
  const CYAN = p.accent;          // 0x27f2fd
  // The sampler averaged the strapping into the plate; the reference shows a
  // warm copper leather and a pale bow stave.
  const COPPER = 0x8a5b33;
  const WOOD = 0x5d3c22;
  const EMBER = 0xd8362b;         // the phial at the hip

  const b = new RigBuilder(HUMANOID, { color: INK });

  // the crimson gorget replaces the stock collar, so torso() does not add one
  torso(b, p, { build: 'lean', chest: INK, waist: INK_DARK, belly: SOOT, collar: false, depth: 0.58 });

  // layered wrapped cloth — four bands, each canted a little off true
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    b.box('spine', {
      size: [0.128 - t * 0.012, 0.020, 0.082],
      y: 0.052 - i * 0.036, z: 0.004,
      rot: [0.04, 0, wobble(i * 4.3, 0.13)],
      color: i % 2 ? INK_DARK : SLATE,
    });
  }
  // a bandolier strap running shoulder to opposite hip
  b.box('chest', { size: [0.030, 0.185, 0.020], x: 0.018, y: 0.010, z: 0.052, rot: [0, 0, 0.42], color: COPPER });
  b.box('chest', { size: [0.030, 0.155, 0.020], x: 0.012, y: 0.006, z: -0.048, rot: [0, 0, -0.38], color: COPPER });

  // belt, buckle, the phial on the left hip and the sword hanger beside it
  b.box('hips', { size: [0.138, 0.026, 0.098], y: 0.030, color: COPPER });
  b.box('hips', { size: [0.030, 0.030, 0.014], y: 0.030, z: 0.078, rot: [0, 0, Math.PI / 4], color: STEEL });
  b.sphere('hips', {
    r: 0.026, seg: 6, rings: 5, x: 0.080, y: -0.020, z: 0.058, scale: [1, 1.25, 1],
    color: 0x2a0806, emissive: EMBER, emissiveIntensity: 2.2,
  });
  b.cone('hips', { r: 0.014, h: 0.020, seg: 4, x: 0.080, y: 0.010, z: 0.058, color: COPPER });
  b.box('hips', { size: [0.044, 0.024, 0.032], x: 0.082, y: 0.026, z: -0.006, color: COPPER });

  // crimson tabard down the front, ragged at the hem — the reference's one
  // large block of colour below the mantle
  b.plate('spine', { size: [0.098, 0.150], thick: 0.020, y: -0.030, z: 0.062, color: CRIM_DARK });
  b.plate('hips', { size: [0.104, 0.140], thick: 0.020, y: -0.062, z: 0.066, color: CRIM });
  for (let i = 0; i < 3; i++) {
    b.cone('hips', {
      r: 0.026, h: 0.070 + Math.abs(wobble(i * 5.9)) * 0.050, seg: 3,
      x: (i - 1) * 0.036, y: -0.150, z: 0.066,
      rot: [0, 0, Math.PI + wobble(i * 2.1, 0.14)], color: CRIM,
    });
  }

  // crimson mantle: a flared collar with hanging points, tipped forward
  b.prism('chest', { rt: 0.052, rb: 0.132, h: 0.078, y: 0.082, z: 0.004, rot: [0.09, 0, 0], color: CRIM_DARK, scale: [1, 1, 0.86] });
  b.prism('chest', { rt: 0.048, rb: 0.104, h: 0.048, y: 0.106, z: 0.006, rot: [0.09, 0, 0], color: CRIM, scale: [1, 1, 0.88] });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    b.cone('chest', {
      r: 0.032, h: 0.084, seg: 3,
      x: Math.cos(a) * 0.098, y: 0.038, z: Math.sin(a) * 0.078,
      rot: [0, 0, Math.PI], color: CRIM_DARK,
    });
  }
  // the point that runs forward over the chest, and the clasp holding it shut
  b.cone('chest', { r: 0.046, h: 0.096, seg: 3, y: 0.036, z: 0.086, rot: [0.24, 0, Math.PI], color: CRIM_DARK });
  b.box('chest', { size: [0.032, 0.032, 0.016], y: 0.098, z: 0.080, rot: [0, 0, Math.PI / 4], color: COPPER });
  b.prism('neck', { rt: 0.036, rb: 0.052, h: 0.044, y: -0.012, color: CRIM, scale: [1, 1, 0.9] });

  // hood, with the peak raked back off the brow
  hood(b, p, { color: INK_DARK, glow: CYAN, glowIntensity: 3.6, scale: 1.02 });
  b.cone('head', { r: 0.040, h: 0.098, seg: 4, y: 0.104, z: -0.030, rot: [-0.62, 0, 0], color: INK_DARK });
  b.prism('head', { rt: 0.014, rb: 0.038, h: 0.052, y: 0.058, z: 0.046, rot: [0.75, 0, 0], color: INK });
  // faceted mask plate, standing proud of the hood so the slit is never buried
  b.prism('head', { rt: 0.046, rb: 0.032, h: 0.058, y: -0.004, z: 0.034, color: INK, scale: [1, 1, 0.80] });
  b.box('head', {
    size: [0.072, 0.014, 0.024], y: 0.018, z: 0.066,
    color: 0x05070a, emissive: CYAN, emissiveIntensity: 3.4,
  });
  // cold edge light along the brow — the only glow that reads from directly above
  b.box('head', {
    size: [0.058, 0.008, 0.012], y: 0.050, z: 0.074, rot: [0.75, 0, 0],
    color: 0x061014, emissive: CYAN, emissiveIntensity: 2.2,
  });
  // hood tails falling behind the neck
  b.cloth('neck', { wTop: 0.09, wBot: 0.05, h: 0.13, thick: 0.02, z: -0.048, rot: [-0.22, 0, 0], color: INK_DARK });

  arms(b, p, { upper: INK, lower: INK_DARK, hand: SOOT, scale: 0.88 });
  pauldrons(b, p, { color: INK_DARK, trim: COPPER, trimBand: false, scale: 0.92 });
  // narrow angular shoulder caps and copper forearm wraps
  b.each((side, s) => {
    b.prism(`shoulder${side}`, { rt: 0.020, rb: 0.042, h: 0.034, y: 0.026, x: 0.006 * s, rot: [0, 0, -s * 0.30], color: SLATE });
    b.box(`elbow${side}`, { size: [0.042, 0.024, 0.040], y: -0.108, color: COPPER });
    b.box(`elbow${side}`, { size: [0.044, 0.018, 0.042], y: -0.058, color: SOOT });
  });
  // the bracer on the bow arm is heavier than its twin
  b.prism('elbowR', { rt: 0.028, rb: 0.032, h: 0.080, y: -0.086, color: SLATE });

  legs(b, p, { thigh: INK_DARK, shin: INK, boot: SOOT, kneeGuard: true, trim: COPPER, scale: 0.86 });
  b.each((side, s) => {
    b.box(`knee${side}`, { size: [0.050, 0.016, 0.046], y: -0.170, color: COPPER });
    // pointed boots — the scout's toe runs well ahead of the ankle
    b.cone(`foot${side}`, { r: 0.026, h: 0.062, seg: 4, y: 0.010, z: 0.078, rot: [Math.PI / 2, 0, 0], color: INK_DARK });
    b.box(`foot${side}`, { size: [0.038, 0.014, 0.030], y: -0.006, z: 0.040, color: COPPER });
  });

  // half-cape over the right shoulder only — the asymmetry that breaks the outline
  b.cloth('cloak', { wTop: 0.15, wBot: 0.18, h: 0.24, thick: 0.026, x: -0.044, rot: [0, 0, 0.10], color: CRIM_DARK });
  b.cloth('cloakLow', { wTop: 0.18, wBot: 0.14, h: 0.24, thick: 0.026, x: -0.058, rot: [0, 0, 0.16], color: 0x3d1618 });
  for (let i = 0; i < 4; i++) {
    b.box('cloakLow', {
      size: [0.030, 0.055 + Math.abs(wobble(i * 6.1)) * 0.075, 0.018],
      x: -0.020 - i * 0.032, y: -0.262, z: -0.008,
      rot: [0, 0, wobble(i * 2.9, 0.20)], color: 0x3d1618,
    });
  }

  // quiver over the left shoulder, arrows fanning past the hood
  {
    const rx = 0.25, rz = 0.30;
    const dir = [-Math.sin(rz), Math.cos(rz) * Math.cos(rx), Math.cos(rz) * Math.sin(rx)];
    const Q = [0.105, 0.030, -0.115];
    const at = (t, dx) => [Q[0] + dir[0] * t + dx, Q[1] + dir[1] * t, Q[2] + dir[2] * t];
    b.prism('chest', { rt: 0.040, rb: 0.032, h: 0.220, pos: Q, rot: [rx, 0, rz], color: SOOT });
    b.torus('chest', { r: 0.040, tube: 0.007, seg: 4, tubeSeg: 7, pos: at(0.098, 0), rot: [rx + Math.PI / 2, 0, rz], color: COPPER });
    b.box('chest', { size: [0.070, 0.018, 0.058], pos: at(-0.070, 0), rot: [rx, 0, rz], color: COPPER });
    for (let i = 0; i < 4; i++) {
      const dx = (i - 1.5) * 0.024 + wobble(i * 8.7, 0.008);
      b.prism('chest', { rt: 0.005, rb: 0.005, h: 0.185, pos: at(0.180, dx), rot: [rx, 0, rz], color: WOOD });
      b.cone('chest', { r: 0.016, h: 0.052, seg: 3, pos: at(0.262, dx), rot: [rx, 0, rz + wobble(i * 3.3, 0.25)], color: STEEL });
    }
  }

  // curved blade on the left hip, hung clear of the cape, a cold line down its edge
  {
    const L = 0.075;
    let x = 0.096, y = 0.020, z = -0.010;
    for (let i = 0; i < 3; i++) {
      const th = -(2.55 + 0.16 * i);
      const dy = Math.cos(th), dz = Math.sin(th);
      const my = y + dy * L * 0.5, mz = z + dz * L * 0.5;
      b.blade('hips', { len: L, w: 0.030 - i * 0.007, thick: 0.011, x, y, z, rot: [th, 0, 0], color: STEEL });
      b.box('hips', {
        size: [0.005, L * 0.94, 0.004], x: x + 0.026 - i * 0.006, y: my, z: mz, rot: [th, 0, 0],
        color: 0x061014, emissive: CYAN, emissiveIntensity: 1.4,
      });
      y += dy * L; z += dz * L;
    }
    // grip and guard, riding above the first segment
    const th0 = -2.55, gy = Math.cos(th0), gz = Math.sin(th0);
    b.prism('hips', { rt: 0.012, rb: 0.010, h: 0.070, x: 0.096, y: 0.020 - gy * 0.042, z: -0.010 - gz * 0.042, rot: [th0, 0, 0], color: SOOT });
    b.box('hips', { size: [0.052, 0.014, 0.020], x: 0.096, y: 0.020, z: -0.010, rot: [th0, 0, 0], color: COPPER });
  }

  // shortbow, gripped in the bow hand and carried canted across the front
  {
    const R = 0.34, A = 0.58, N = 9;              // arc radius, half-angle, segments
    const T = 0.24, PSI = -0.80;                  // roll in the frontal plane, then yaw
    const GX = -0.046, GY = -0.012, GZ = 0.048;   // the grip, sitting in the fist
    const cT = Math.cos(T), sT = Math.sin(T);
    const cP = Math.cos(PSI), sP = Math.sin(PSI);
    // canonical arc bulges outboard from the grip; roll cants it, yaw turns the
    // plane off frontal so the stave still reads as a bow from above.
    const place = (u, v) => {
      const xr = u * cT - v * sT, yr = u * sT + v * cT;
      return [GX + xr * cP, GY + yr, GZ - xr * sP];
    };
    const bulge = R * (1 - Math.cos(A)), halfChord = R * Math.sin(A);
    for (let i = 0; i < N; i++) {
      const a = -A + ((i + 0.5) / N) * 2 * A;
      const taper = 1 - 0.55 * Math.abs(a) / A;
      b.prism('handR', {
        rt: 0.014 * taper, rb: 0.014 * taper, h: (2 * R * A) / N + 0.006,
        pos: place(R * (1 - Math.cos(a)), R * Math.sin(a)),
        rot: [0, PSI, T - a], color: i === 4 ? COPPER : WOOD,
      });
    }
    b.box('handR', {
      size: [0.006, 2 * halfChord, 0.006],
      pos: place(bulge, 0), rot: [0, PSI, T], color: STEEL,
    });
    b.cone('handR', { r: 0.011, h: 0.026, seg: 3, pos: place(bulge, halfChord), rot: [0, PSI, T - A], color: SOOT });
    b.cone('handR', { r: 0.011, h: 0.026, seg: 3, pos: place(bulge, -halfChord), rot: [0, PSI, T + A + Math.PI], color: SOOT });
    // riser block, so the stave is held rather than floating beside the fist
    b.box('handR', { size: [0.056, 0.044, 0.058], x: GX * 0.5, y: GY, z: GZ * 0.46, color: WOOD });
  }

  b.socket('weapon', 'handR', { pos: [-0.046, -0.012, 0.048] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.20] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.018, 0.072] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
