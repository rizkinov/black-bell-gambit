import * as THREE from '../../vendor/three.module.js';

/**
 * Creature animation.
 *
 * Layered, allocation-free, and driven by the same authored clock the combat
 * system uses (`design-action-combat`). Structure:
 *
 *   base state (crossfaded)  ->  additive layers  ->  secondary springs  ->  bones
 *
 * Locomotion advances on DISTANCE TRAVELLED, not time, so feet never skate no
 * matter how far a piece has to walk. One-shot states (windup, strike, death)
 * are phase-driven by the caller, so animation can never invent a hit — it only
 * reflects a phase the simulation already resolved.
 */

export const ARCH = { HUMANOID: 'humanoid', QUADRUPED: 'quadruped', SPECTRE: 'spectre' };

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) * (1 - t);
const easeIn = (t) => t * t;
const bell = (t) => Math.sin(clamp01(t) * Math.PI);
/**
 * A beat that rises and falls inside [a,b] — used to sequence a leap.
 * The parameter is smoothed first: a raw sine bell has slope pi at its edges,
 * which makes the pose snap on at the start of a window.
 */
const win = (ph, a, b) => bell(smooth(clamp01((ph - a) / (b - a))));
/** A beat that rises inside [a,b] and stays. */
const ramp = (ph, a, b) => smooth(clamp01((ph - a) / (b - a)));

/** Deterministic per-creature noise so no two bodies breathe together. */
function hash(n) {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
}

// ── pose buffer ───────────────────────────────────────────────────
// Flat Float32Array: [rx, ry, rz, px, py, pz] per bone. Nothing allocates.

const STRIDE = 6;

class Pose {
  constructor(index) {
    this.index = index;                       // Map<name, slot>
    this.data = new Float32Array(index.size * STRIDE);
  }

  reset() { this.data.fill(0); }

  rot(name, x, y = 0, z = 0) {
    const i = this.index.get(name);
    if (i === undefined) return;
    const o = i * STRIDE;
    this.data[o] = x; this.data[o + 1] = y; this.data[o + 2] = z;
  }

  add(name, x, y = 0, z = 0) {
    const i = this.index.get(name);
    if (i === undefined) return;
    const o = i * STRIDE;
    this.data[o] += x; this.data[o + 1] += y; this.data[o + 2] += z;
  }

  pos(name, x, y = 0, z = 0) {
    const i = this.index.get(name);
    if (i === undefined) return;
    const o = i * STRIDE;
    this.data[o + 3] = x; this.data[o + 4] = y; this.data[o + 5] = z;
  }

  addPos(name, x, y = 0, z = 0) {
    const i = this.index.get(name);
    if (i === undefined) return;
    const o = i * STRIDE;
    this.data[o + 3] += x; this.data[o + 4] += y; this.data[o + 5] += z;
  }

  /** out = a*(1-t) + b*t, in place on this buffer. */
  blend(a, b, t) {
    const A = a.data, B = b.data, O = this.data;
    for (let i = 0; i < O.length; i++) O[i] = A[i] + (B[i] - A[i]) * t;
  }

  copy(a) { this.data.set(a.data); }
}

// ── shared pose fragments ─────────────────────────────────────────

/** Arms hanging with a natural outward flare and slight elbow bend. */
function armsAtRest(p, flare = 0.22, bend = 0.30) {
  p.rot('shoulderL', 0.06, 0, -flare);
  p.rot('shoulderR', 0.06, 0, flare);
  p.rot('elbowL', bend, 0, -0.06);
  p.rot('elbowR', bend, 0, 0.06);
}

/**
 * One leg through a walk cycle. `ph` 0..1: 0 = contact, 0.5 = toe-off.
 * Returns the vertical lift so the caller can drive the pelvis from it.
 */
function legCycle(p, side, ph, amp, kneeAmp) {
  const a = ph * TAU;
  const swing = Math.sin(a);
  const lift = Math.max(0, -Math.sin(a + 0.35));
  p.rot(`hip${side}`, swing * amp, 0, 0);
  p.rot(`knee${side}`, lift * kneeAmp + 0.06, 0, 0);
  p.rot(`foot${side}`, -swing * amp * 0.45 + lift * 0.25, 0, 0);
  return lift;
}

/** A quadruped limb. Front and back share the shape, not the phase. */
function quadLimb(p, upper, mid, endBone, ph, amp, bend) {
  const a = ph * TAU;
  const swing = Math.sin(a);
  const lift = Math.max(0, -Math.sin(a + 0.4));
  p.rot(upper, swing * amp, 0, 0);
  p.rot(mid, lift * bend + 0.12, 0, 0);
  if (endBone) p.rot(endBone, -swing * amp * 0.4, 0, 0);
}

// ── state library ─────────────────────────────────────────────────
// Every evaluator writes an ABSOLUTE pose. Additive layers come later.

const HUMANOID_STATES = {
  idle(p, ph, c) {
    const t = c.time * (0.72 + c.light * 0.3) + c.seed;
    const breath = Math.sin(t * 1.05);
    const drift = Math.sin(t * 0.41 + c.seed * 2.1);
    const shift = Math.sin(t * 0.27 + c.seed);      // slow weight transfer

    p.rot('hips', 0.01, drift * 0.05, shift * 0.035);
    p.rot('spine', 0.02 + breath * 0.018, -drift * 0.04, -shift * 0.02);
    p.rot('chest', -0.03 + breath * 0.022, -drift * 0.03, 0);
    p.rot('neck', 0.02 - breath * 0.012, drift * 0.06, 0);
    p.rot('head', -0.04, drift * 0.10, -shift * 0.02);

    armsAtRest(p, 0.20 + c.bulk * 0.14, 0.30);
    p.add('shoulderL', breath * 0.02, 0, -Math.abs(shift) * 0.02);
    p.add('shoulderR', breath * 0.02, 0, Math.abs(shift) * 0.02);

    // knees never lock; the weighted leg straightens
    p.rot('hipL', -0.02 + shift * 0.05, 0, shift * 0.02);
    p.rot('hipR', -0.02 - shift * 0.05, 0, shift * 0.02);
    p.rot('kneeL', 0.10 - shift * 0.05);
    p.rot('kneeR', 0.10 + shift * 0.05);
    p.rot('footL', -0.05); p.rot('footR', -0.05);

    p.pos('motion', 0, breath * 0.006 * c.height, 0);
  },

  /** Stooped, dragging — used by wretches and anything carrying its own grave. */
  idleStoop(p, ph, c) {
    HUMANOID_STATES.idle(p, ph, c);
    p.add('spine', 0.20, 0, 0);
    p.add('chest', 0.16, 0, 0.04);
    p.add('neck', -0.10, 0, 0);
    p.add('head', 0.14, 0, 0);
    p.add('shoulderL', 0.16, 0, -0.10);
    p.add('shoulderR', 0.16, 0, 0.10);
    p.add('hipL', 0.10); p.add('hipR', 0.10);
    p.add('kneeL', 0.22); p.add('kneeR', 0.22);
  },

  walk(p, ph, c) {
    const amp = 0.76 * c.gaitAmp;
    const kneeAmp = 1.05 * c.gaitAmp;
    legCycle(p, 'L', ph, amp, kneeAmp);
    legCycle(p, 'R', ph + 0.5, amp, kneeAmp);

    const a = ph * TAU;
    // Pelvis: counter-rotation, roll toward the stance leg, two bobs per cycle.
    p.rot('hips', 0.03, Math.sin(a) * 0.13, Math.cos(a) * 0.07);
    p.rot('spine', 0.04, -Math.sin(a) * 0.10, -Math.cos(a) * 0.04);
    p.rot('chest', -0.02, -Math.sin(a) * 0.07, 0);
    p.rot('neck', 0.03, 0, 0);
    p.rot('head', -0.05, Math.sin(a) * 0.03, 0);

    // Arms swing in opposition to the legs.
    const sw = Math.sin(a) * 0.42 * c.gaitAmp;
    p.rot('shoulderL', -sw, 0, -0.18 - c.bulk * 0.12);
    p.rot('shoulderR', sw, 0, 0.18 + c.bulk * 0.12);
    p.rot('elbowL', 0.34 + Math.max(0, -sw) * 0.5, 0, 0);
    p.rot('elbowR', 0.34 + Math.max(0, sw) * 0.5, 0, 0);

    p.pos('motion', Math.sin(a) * 0.012 * c.height,
      (Math.abs(Math.sin(a * 2 + 0.6)) - 0.4) * 0.030 * c.height * c.gaitAmp, 0);
  },

  /** A vault: crouch, drive off both legs, tuck, then absorb on landing. */
  leap(p, ph, c) {
    const gather = win(ph, 0.00, 0.28);
    const drive = win(ph, 0.14, 0.46);
    const fly = win(ph, 0.30, 0.86);
    const land = ramp(ph, 0.82, 1.0);

    p.rot('root', -0.18 * drive + 0.14 * land, 0, 0);
    p.rot('hips', 0.36 * gather - 0.12 * drive + 0.34 * fly + 0.32 * land, 0, 0);
    p.rot('spine', 0.28 * gather - 0.20 * drive + 0.16 * fly + 0.24 * land, 0, 0);
    p.rot('chest', 0.20 * gather - 0.16 * drive, 0, 0);
    p.rot('head', -0.30 * gather + 0.22 * drive - 0.26 * land, 0, 0);

    p.rot('shoulderL', -0.60 * gather - 1.30 * drive + 0.70 * fly + 0.72 * land, 0, -0.30);
    p.rot('shoulderR', -0.57 * gather - 1.24 * drive + 0.66 * fly + 0.68 * land, 0, 0.30);
    p.rot('elbowL', 0.62 * gather + 0.32 * drive + 0.60 * fly, 0, 0);
    p.rot('elbowR', 0.60 * gather + 0.30 * drive + 0.57 * fly, 0, 0);

    const thigh = 1.00 * gather - 0.60 * drive + 1.35 * fly + 0.90 * land;
    const shin = 1.50 * gather - 0.35 * drive + 1.45 * fly + 1.15 * land;
    p.rot('hipL', -thigh, 0, 0); p.rot('hipR', -thigh * 0.93, 0, 0);
    p.rot('kneeL', Math.max(0, shin), 0, 0); p.rot('kneeR', Math.max(0, shin * 0.94), 0, 0);
    p.rot('footL', -0.38 * drive + 0.32 * land); p.rot('footR', -0.36 * drive + 0.30 * land);

    p.pos('motion', 0, (-0.24 * gather + 0.08 * drive - 0.26 * land) * c.height, 0);
  },

  windup(p, ph, c) {
    const e = easeIn(ph);
    const heavy = c.bulk;
    p.rot('hips', -0.06 * e, -0.30 * e, 0);
    p.rot('spine', -0.20 * e, -0.38 * e, 0.06 * e);
    p.rot('chest', -0.16 * e, -0.28 * e, 0);
    p.rot('neck', 0.10 * e, 0.16 * e, 0);
    p.rot('head', 0.06 * e, 0.30 * e, 0);          // eyes stay on the target

    // Weapon arm cocks back and up; the off arm counterbalances.
    p.rot('shoulderR', (-1.55 - heavy * 0.5) * e, 0.30 * e, (0.42 + heavy * 0.2) * e);
    p.rot('elbowR', (0.85 + heavy * 0.35) * e, 0, 0);
    p.rot('shoulderL', 0.42 * e, -0.20 * e, -0.62 * e);
    p.rot('elbowL', 0.70 * e, 0, 0);

    // Load the back leg.
    p.rot('hipL', -0.28 * e, 0, 0.05 * e);
    p.rot('kneeL', 0.46 * e);
    p.rot('hipR', 0.20 * e, 0, 0);
    p.rot('kneeR', 0.16 * e);
    p.rot('footL', 0.16 * e); p.rot('footR', -0.10 * e);

    p.pos('motion', 0, -0.045 * e * c.height, -0.05 * e * c.height);
  },

  strike(p, ph, c) {
    const e = easeOut(clamp01(ph * 1.25));
    const heavy = c.bulk;
    p.rot('hips', 0.05, 0.34 * e - 0.30 * (1 - e), 0);
    p.rot('spine', lerp(-0.20, 0.26, e), lerp(-0.38, 0.40, e), 0);
    p.rot('chest', lerp(-0.16, 0.20, e), lerp(-0.28, 0.30, e), 0);
    p.rot('neck', lerp(0.10, -0.06, e), lerp(0.16, -0.10, e), 0);
    p.rot('head', lerp(0.06, 0.16, e), lerp(0.30, -0.10, e), 0);

    p.rot('shoulderR', lerp(-1.55 - heavy * 0.5, 1.05, e), lerp(0.30, -0.34, e), lerp(0.42, 0.16, e));
    p.rot('elbowR', lerp(0.85 + heavy * 0.35, 0.10, e), 0, 0);
    p.rot('shoulderL', lerp(0.42, -0.34, e), lerp(-0.20, 0.10, e), lerp(-0.62, -0.78, e));
    p.rot('elbowL', lerp(0.70, 0.30, e), 0, 0);

    p.rot('hipL', lerp(-0.28, 0.52, e), 0, 0);
    p.rot('kneeL', lerp(0.46, -0.06, e));
    p.rot('hipR', lerp(0.20, -0.38, e), 0, 0);
    p.rot('kneeR', lerp(0.16, 0.78, e));
    p.rot('footL', lerp(0.16, -0.20, e)); p.rot('footR', lerp(-0.10, 0.30, e));

    p.pos('motion', 0, lerp(-0.045, 0.015, e) * c.height, lerp(-0.05, 0.12, e) * c.height);
  },

  recover(p, ph, c) {
    const e = smooth(clamp01(ph));
    const idlePose = c.scratch;
    idlePose.reset();
    HUMANOID_STATES.idle(idlePose, 0, c);
    HUMANOID_STATES.strike(p, 1, c);
    p.blend(p, idlePose, e);
  },

  hurt(p, ph, c) {
    const d = Math.exp(-ph * 4.2);
    const shake = Math.sin(ph * 46) * d;
    p.rot('hips', -0.10 * d, shake * 0.06, shake * 0.05);
    p.rot('spine', -0.34 * d, 0, 0.16 * d + shake * 0.05);
    p.rot('chest', -0.24 * d, 0, 0.10 * d);
    p.rot('neck', -0.18 * d, 0, 0);
    p.rot('head', -0.40 * d, shake * 0.12, 0.22 * d);
    p.rot('shoulderL', 0.62 * d, 0, -0.72 * d);
    p.rot('shoulderR', 0.58 * d, 0, 0.70 * d);
    p.rot('elbowL', 0.90 * d); p.rot('elbowR', 0.86 * d);
    p.rot('hipL', -0.16 * d); p.rot('hipR', -0.10 * d);
    p.rot('kneeL', 0.36 * d); p.rot('kneeR', 0.30 * d);
    p.pos('motion', shake * 0.02 * c.height, -0.05 * d * c.height, -0.06 * d * c.height);
  },

  /**
   * Death, in three beats: the legs go first, then the body folds, then it
   * lands. `ph` runs 0..1 across the whole collapse.
   */
  death(p, ph, c) {
    const buckle = smooth(clamp01(ph / 0.30));
    const fold = smooth(clamp01((ph - 0.22) / 0.42));
    const land = smooth(clamp01((ph - 0.62) / 0.38));
    const dir = c.deathDir;
    const flail = Math.sin(ph * 22) * Math.exp(-ph * 5) * (1 - land);

    p.rot('hips', 0.30 * buckle + 0.55 * fold, dir * 0.30 * fold, dir * (0.24 * fold + 0.40 * land));
    p.rot('spine', 0.26 * buckle + 0.50 * fold - 0.18 * land, dir * 0.20 * fold, dir * 0.26 * fold);
    p.rot('chest', 0.20 * buckle + 0.34 * fold, dir * 0.14 * fold, dir * 0.18 * fold);
    p.rot('neck', -0.30 * buckle - 0.20 * fold + 0.30 * land, 0, dir * 0.20 * fold);
    p.rot('head', -0.55 * buckle + 0.85 * land, dir * 0.40 * fold, dir * 0.35 * fold);

    // Arms give up before the legs do.
    p.rot('shoulderL', 1.15 * buckle + 0.55 * fold + flail * 0.3, -0.25 * fold, -1.05 * buckle - 0.35 * land);
    p.rot('shoulderR', 1.05 * buckle + 0.50 * fold - flail * 0.3, 0.25 * fold, 1.00 * buckle + 0.35 * land);
    p.rot('elbowL', 0.95 * buckle + 0.65 * fold);
    p.rot('elbowR', 0.90 * buckle + 0.60 * fold);

    p.rot('hipL', -1.35 * buckle - 0.55 * fold, 0, 0.22 * fold);
    p.rot('kneeL', 1.95 * buckle + 0.55 * fold);
    p.rot('hipR', -1.05 * buckle - 0.75 * fold, 0, -0.18 * fold);
    p.rot('kneeR', 1.55 * buckle + 0.75 * fold);
    p.rot('footL', -0.5 * buckle); p.rot('footR', -0.4 * buckle);

    p.pos('motion',
      dir * (0.06 * fold + 0.16 * land) * c.height,
      -(0.24 * buckle + 0.22 * fold) * c.height,
      -(0.04 * fold + 0.10 * land) * c.height);
    p.rot('root', 0.10 * land, 0, dir * 0.70 * land);
  },

  /** Rising out of the stone. Used on spawn and promotion. */
  spawn(p, ph, c) {
    const e = smooth(clamp01(ph));
    HUMANOID_STATES.idle(p, 0, c);
    const crouch = 1 - e;
    p.add('hips', 0.34 * crouch, 0, 0);
    p.add('spine', 0.30 * crouch, 0, 0);
    p.add('chest', 0.22 * crouch, 0, 0);
    p.add('head', -0.40 * crouch, 0, 0);
    p.add('hipL', -0.95 * crouch); p.add('kneeL', 1.55 * crouch);
    p.add('hipR', -0.95 * crouch); p.add('kneeR', 1.55 * crouch);
    p.add('shoulderL', 0.5 * crouch, 0, -0.4 * crouch);
    p.add('shoulderR', 0.5 * crouch, 0, 0.4 * crouch);
    p.addPos('motion', 0, -0.55 * crouch * c.height, 0);
  },

  /** The king when it is answered for. Braced, shield up, refusing. */
  guard(p, ph, c) {
    HUMANOID_STATES.idle(p, ph, c);
    p.add('spine', 0.10, 0.16, 0);
    p.add('chest', 0.06, 0.12, 0);
    p.add('shoulderL', -0.75, 0.25, -0.30);
    p.add('elbowL', 1.15, 0, 0);
    p.add('shoulderR', -0.30, -0.20, 0.20);
    p.add('elbowR', 0.55, 0, 0);
    p.add('hipL', -0.18); p.add('kneeL', 0.30);
    p.add('hipR', 0.14); p.add('kneeR', 0.12);
  },
};

const QUADRUPED_STATES = {
  idle(p, ph, c) {
    const t = c.time * 0.9 + c.seed;
    const breath = Math.sin(t * 1.35);
    const drift = Math.sin(t * 0.5 + c.seed * 3.1);
    p.rot('hips', 0.02 + breath * 0.02, drift * 0.04, 0);
    p.rot('spine', -0.02 + breath * 0.02, drift * 0.05, 0);
    p.rot('chest', 0.02, drift * 0.05, 0);
    p.rot('neck', -0.06 - breath * 0.04, drift * 0.14, 0);
    p.rot('head', 0.06, drift * 0.20, drift * 0.06);
    p.rot('shoulderL', -0.06); p.rot('shoulderR', -0.02);
    p.rot('elbowL', 0.12); p.rot('elbowR', 0.10);
    p.rot('hipL', 0.06); p.rot('hipR', 0.02);
    p.rot('kneeL', 0.18); p.rot('kneeR', 0.16);
    p.rot('tail1', 0.12, Math.sin(t * 1.7) * 0.22, 0);
    p.rot('tail2', 0.10, Math.sin(t * 1.7 - 0.5) * 0.26, 0);
    p.rot('tail3', 0.08, Math.sin(t * 1.7 - 1.0) * 0.30, 0);
    p.pos('motion', 0, breath * 0.005 * c.height, 0);
  },

  /** A bound, not a walk — these things do not stroll. */
  walk(p, ph, c) {
    const a = ph * TAU;
    const amp = 0.80 * c.gaitAmp;
    quadLimb(p, 'shoulderL', 'elbowL', 'footL', ph, amp, 1.0);
    quadLimb(p, 'shoulderR', 'elbowR', 'footR', ph + 0.10, amp, 1.0);
    quadLimb(p, 'hipL', 'kneeL', 'pawL', ph + 0.48, amp * 1.1, 1.2);
    quadLimb(p, 'hipR', 'kneeR', 'pawR', ph + 0.58, amp * 1.1, 1.2);

    const flex = Math.sin(a * 2);
    p.rot('hips', 0.06 + flex * 0.16, 0, 0);
    p.rot('spine', -0.04 - flex * 0.20, Math.sin(a) * 0.05, 0);
    p.rot('chest', 0.02 + flex * 0.12, 0, 0);
    p.rot('neck', -0.10 - flex * 0.10, 0, 0);
    p.rot('head', 0.10 + flex * 0.08, 0, 0);
    p.rot('tail1', -0.20 - flex * 0.25, Math.sin(a) * 0.18, 0);
    p.rot('tail2', -0.14 - flex * 0.22, Math.sin(a - 0.6) * 0.20, 0);
    p.rot('tail3', -0.10 - flex * 0.18, Math.sin(a - 1.2) * 0.24, 0);
    p.pos('motion', 0, (Math.abs(flex) - 0.4) * 0.05 * c.height * c.gaitAmp, 0);
  },

  /**
   * The bound. A hound crosses its move in one jump, so this has to read as a
   * jump and not as a walk that happens to be airborne: gather, drive, fly with
   * the legs reaching, then absorb on the front pair.
   */
  leap(p, ph, c) {
    // Beats, not a sum: each window rises and falls so the body actually passes
    // through gather -> drive -> flight -> reach -> absorb.
    const gather = win(ph, 0.00, 0.26);
    const drive = win(ph, 0.12, 0.42);
    const fly = win(ph, 0.26, 0.86);
    const reach = win(ph, 0.62, 0.96);
    const land = ramp(ph, 0.84, 1.0);

    // Nose up off the ground, nose down into the landing.
    p.rot('root', -0.34 * drive + 0.30 * reach + 0.12 * land, 0, 0);
    p.rot('hips', 0.40 * gather - 0.20 * drive + 0.16 * fly + 0.34 * land, 0, 0);
    p.rot('spine', 0.32 * gather - 0.30 * drive - 0.24 * fly + 0.26 * land, 0, 0);
    p.rot('chest', 0.26 * gather - 0.18 * drive - 0.16 * fly + 0.22 * land, 0, 0);
    p.rot('neck', -0.30 * gather + 0.30 * drive + 0.12 * fly - 0.34 * land, 0, 0);
    p.rot('head', -0.20 * gather + 0.26 * drive - 0.10 * fly - 0.30 * land, 0, 0);

    // Front pair coils, is thrown forward, extends in the air, then catches.
    const frontUpper = 0.70 * gather - 1.25 * drive - 1.05 * fly + 0.95 * reach + 0.30 * land;
    const frontLower = 1.00 * gather + 0.20 * drive + 0.30 * fly + 0.10 * reach + 1.15 * land;
    // Back pair drives, then trails out behind.
    const backUpper = 0.75 * gather + 1.15 * drive + 0.95 * fly - 0.30 * reach + 0.60 * land;
    const backLower = 1.20 * gather - 0.55 * drive - 0.35 * fly + 0.25 * reach + 1.05 * land;

    p.rot('shoulderL', frontUpper, 0, 0);
    p.rot('shoulderR', frontUpper * 0.9, 0, 0);
    p.rot('elbowL', Math.max(0, frontLower), 0, 0);
    p.rot('elbowR', Math.max(0, frontLower * 0.93), 0, 0);
    p.rot('hipL', backUpper, 0, 0);
    p.rot('hipR', backUpper * 0.93, 0, 0);
    p.rot('kneeL', Math.max(0, backLower), 0, 0);
    p.rot('kneeR', Math.max(0, backLower * 0.95), 0, 0);

    p.rot('tail1', -0.50 * drive - 0.45 * fly + 0.45 * land, 0, 0);
    p.rot('tail2', -0.46 * drive - 0.52 * fly + 0.38 * land, 0, 0);
    p.rot('tail3', -0.40 * drive - 0.60 * fly + 0.32 * land, 0, 0);

    p.pos('motion', 0,
      (-0.20 * gather + 0.09 * drive - 0.24 * land) * c.height,
      (-0.06 * gather + 0.05 * drive) * c.height);
  },

  windup(p, ph, c) {
    const e = easeIn(ph);
    p.rot('hips', 0.30 * e, 0, 0);
    p.rot('spine', 0.34 * e, -0.16 * e, 0);
    p.rot('chest', 0.20 * e, -0.12 * e, 0);
    p.rot('neck', -0.42 * e, 0.14 * e, 0);
    p.rot('head', -0.30 * e, 0.12 * e, 0);
    p.rot('shoulderL', 0.42 * e); p.rot('shoulderR', 0.38 * e);
    p.rot('elbowL', 0.72 * e); p.rot('elbowR', 0.68 * e);
    p.rot('hipL', -0.55 * e); p.rot('kneeL', 1.05 * e);
    p.rot('hipR', -0.50 * e); p.rot('kneeR', 1.00 * e);
    p.rot('tail1', -0.5 * e); p.rot('tail2', -0.4 * e); p.rot('tail3', -0.3 * e);
    p.pos('motion', 0, -0.10 * e * c.height, -0.08 * e * c.height);
  },

  /** The pounce. Everything extends at once. */
  strike(p, ph, c) {
    const e = easeOut(clamp01(ph * 1.3));
    p.rot('hips', lerp(0.30, -0.30, e), 0, 0);
    p.rot('spine', lerp(0.34, -0.34, e), lerp(-0.16, 0.10, e), 0);
    p.rot('chest', lerp(0.20, -0.22, e), 0, 0);
    p.rot('neck', lerp(-0.42, 0.30, e), 0, 0);
    p.rot('head', lerp(-0.30, 0.45, e), 0, 0);   // jaw leads
    p.rot('shoulderL', lerp(0.42, -0.95, e)); p.rot('shoulderR', lerp(0.38, -0.88, e));
    p.rot('elbowL', lerp(0.72, 0.10, e)); p.rot('elbowR', lerp(0.68, 0.12, e));
    p.rot('hipL', lerp(-0.55, 0.85, e)); p.rot('kneeL', lerp(1.05, 0.15, e));
    p.rot('hipR', lerp(-0.50, 0.80, e)); p.rot('kneeR', lerp(1.00, 0.18, e));
    p.rot('tail1', lerp(-0.5, 0.45, e));
    p.rot('tail2', lerp(-0.4, 0.40, e));
    p.rot('tail3', lerp(-0.3, 0.35, e));
    p.pos('motion', 0, lerp(-0.10, 0.18, e) * c.height, lerp(-0.08, 0.20, e) * c.height);
  },

  recover(p, ph, c) {
    const e = smooth(clamp01(ph));
    const idlePose = c.scratch;
    idlePose.reset();
    QUADRUPED_STATES.idle(idlePose, 0, c);
    QUADRUPED_STATES.strike(p, 1, c);
    p.blend(p, idlePose, e);
  },

  hurt(p, ph, c) {
    const d = Math.exp(-ph * 4.2);
    const shake = Math.sin(ph * 44) * d;
    p.rot('hips', 0.28 * d, shake * 0.08, 0);
    p.rot('spine', 0.34 * d, shake * 0.10, 0.10 * d);
    p.rot('chest', 0.20 * d, 0, 0);
    p.rot('neck', 0.34 * d, shake * 0.14, 0);
    p.rot('head', 0.30 * d, shake * 0.18, 0);
    p.rot('elbowL', 0.7 * d); p.rot('elbowR', 0.65 * d);
    p.rot('kneeL', 0.6 * d); p.rot('kneeR', 0.55 * d);
    p.pos('motion', shake * 0.02 * c.height, -0.05 * d * c.height, -0.05 * d * c.height);
  },

  death(p, ph, c) {
    const buckle = smooth(clamp01(ph / 0.3));
    const fold = smooth(clamp01((ph - 0.2) / 0.45));
    const land = smooth(clamp01((ph - 0.6) / 0.4));
    const dir = c.deathDir;
    const spasm = Math.sin(ph * 26) * Math.exp(-ph * 6) * (1 - land);

    p.rot('hips', 0.55 * buckle + 0.30 * fold, dir * 0.25 * fold, dir * (0.5 * fold + 0.7 * land));
    p.rot('spine', 0.40 * buckle - 0.30 * fold, dir * 0.30 * fold, dir * 0.35 * fold);
    p.rot('chest', 0.30 * buckle - 0.20 * fold, dir * 0.20 * fold, dir * 0.25 * fold);
    p.rot('neck', 0.45 * buckle + 0.35 * fold + spasm * 0.4, dir * 0.30 * fold, 0);
    p.rot('head', 0.30 * buckle + 0.50 * land, dir * 0.45 * fold, dir * 0.30 * fold);
    p.rot('shoulderL', -0.85 * buckle - 0.35 * fold + spasm * 0.5);
    p.rot('shoulderR', -0.80 * buckle - 0.30 * fold - spasm * 0.5);
    p.rot('elbowL', 1.35 * buckle); p.rot('elbowR', 1.30 * buckle);
    p.rot('hipL', -0.95 * buckle - 0.35 * fold); p.rot('kneeL', 1.65 * buckle);
    p.rot('hipR', -0.90 * buckle - 0.30 * fold); p.rot('kneeR', 1.60 * buckle);
    p.rot('tail1', 0.5 * buckle + spasm * 0.6, dir * 0.4 * fold, 0);
    p.rot('tail2', 0.4 * buckle, dir * 0.5 * fold, 0);
    p.rot('tail3', 0.3 * buckle, dir * 0.6 * fold, 0);
    p.pos('motion', dir * 0.12 * land * c.height, -(0.30 * buckle + 0.16 * fold) * c.height, 0);
    p.rot('root', 0, 0, dir * 0.85 * land);
  },

  spawn(p, ph, c) {
    const e = smooth(clamp01(ph));
    QUADRUPED_STATES.idle(p, 0, c);
    const crouch = 1 - e;
    p.add('hips', 0.5 * crouch); p.add('spine', 0.4 * crouch);
    p.add('elbowL', 1.1 * crouch); p.add('elbowR', 1.1 * crouch);
    p.add('kneeL', 1.2 * crouch); p.add('kneeR', 1.2 * crouch);
    p.addPos('motion', 0, -0.45 * crouch * c.height, 0);
  },

  guard(p, ph, c) {
    QUADRUPED_STATES.idle(p, ph, c);
    p.add('hips', 0.18); p.add('spine', 0.12);
    p.add('neck', -0.18); p.add('head', -0.12);
    p.add('elbowL', 0.30); p.add('elbowR', 0.28);
    p.add('kneeL', 0.34); p.add('kneeR', 0.32);
  },
};

const SPECTRE_STATES = {
  idle(p, ph, c) {
    const t = c.time * 0.62 + c.seed;
    const s1 = Math.sin(t), s2 = Math.sin(t * 1.43 + 1.1), s3 = Math.sin(t * 0.71 + 2.3);
    p.rot('hips', s3 * 0.06, s1 * 0.10, s2 * 0.05);
    p.rot('spine', s2 * 0.05, -s1 * 0.06, s3 * 0.04);
    p.rot('chest', -0.04 + s1 * 0.04, -s2 * 0.05, 0);
    p.rot('neck', 0.03, s2 * 0.10, 0);
    p.rot('head', -0.06, s1 * 0.16, s2 * 0.05);
    p.rot('shoulderL', -0.25 + s1 * 0.08, 0, -0.40 - s2 * 0.06);
    p.rot('shoulderR', -0.22 + s2 * 0.08, 0, 0.40 + s1 * 0.06);
    p.rot('elbowL', 0.55 + s2 * 0.10); p.rot('elbowR', 0.52 + s1 * 0.10);
    // the trailing veil never stops moving
    p.rot('tail1', s1 * 0.16, s2 * 0.14, s3 * 0.10);
    p.rot('tail2', s2 * 0.20, s3 * 0.18, s1 * 0.12);
    p.rot('tail3', s3 * 0.24, s1 * 0.22, s2 * 0.14);
    p.pos('motion', s2 * 0.012 * c.height, (0.03 + s1 * 0.025) * c.height, 0);
  },

  walk(p, ph, c) {
    const a = ph * TAU;
    SPECTRE_STATES.idle(p, ph, c);
    p.add('hips', -0.10, Math.sin(a) * 0.10, 0);
    p.add('spine', -0.08, 0, 0);
    p.add('shoulderL', -0.20, 0, -0.10);
    p.add('shoulderR', -0.18, 0, 0.10);
    p.add('tail1', -0.30 - Math.sin(a) * 0.12, 0, 0);
    p.add('tail2', -0.28 - Math.sin(a - 0.7) * 0.16, 0, 0);
    p.add('tail3', -0.26 - Math.sin(a - 1.4) * 0.20, 0, 0);
    p.addPos('motion', 0, 0.02 * c.height, 0);
  },

  /** No legs to push with — it gathers and surges, veil trailing. */
  leap(p, ph, c) {
    const gather = smooth(clamp01(ph / 0.20));
    const surge = smooth(clamp01((ph - 0.18) / 0.30));
    const settle = smooth(clamp01((ph - 0.78) / 0.22));
    SPECTRE_STATES.idle(p, ph, c);
    p.add('chest', -0.24 * gather + 0.26 * surge - 0.10 * settle, 0, 0);
    p.add('head', -0.30 * gather + 0.22 * surge, 0, 0);
    p.add('shoulderL', -0.70 * gather - 0.50 * surge, 0, -0.25 * surge);
    p.add('shoulderR', -0.68 * gather - 0.48 * surge, 0, 0.25 * surge);
    p.add('tail1', 0.40 * gather - 0.55 * surge, 0, 0);
    p.add('tail2', 0.50 * gather - 0.62 * surge, 0, 0);
    p.add('tail3', 0.60 * gather - 0.70 * surge, 0, 0);
    p.addPos('motion', 0, (-0.10 * gather + 0.14 * surge - 0.06 * settle) * c.height, 0);
  },

  windup(p, ph, c) {
    const e = easeIn(ph);
    p.rot('hips', -0.10 * e, -0.34 * e, 0);
    p.rot('spine', -0.22 * e, -0.30 * e, 0);
    p.rot('chest', -0.14 * e, -0.22 * e, 0);
    p.rot('head', 0.10 * e, 0.34 * e, 0);
    p.rot('shoulderR', -1.75 * e, 0.30 * e, 0.40 * e);
    p.rot('elbowR', 0.55 * e);
    p.rot('shoulderL', -1.30 * e, -0.25 * e, -0.45 * e);
    p.rot('elbowL', 0.50 * e);
    p.rot('tail1', 0.24 * e); p.rot('tail2', 0.30 * e); p.rot('tail3', 0.36 * e);
    p.pos('motion', 0, (0.03 + 0.09 * e) * c.height, -0.06 * e * c.height);
  },

  strike(p, ph, c) {
    const e = easeOut(clamp01(ph * 1.3));
    p.rot('hips', 0.06, lerp(-0.34, 0.40, e), 0);
    p.rot('spine', lerp(-0.22, 0.28, e), lerp(-0.30, 0.34, e), 0);
    p.rot('chest', lerp(-0.14, 0.22, e), lerp(-0.22, 0.26, e), 0);
    p.rot('head', lerp(0.10, 0.22, e), lerp(0.34, -0.12, e), 0);
    p.rot('shoulderR', lerp(-1.75, 1.10, e), lerp(0.30, -0.30, e), lerp(0.40, 0.10, e));
    p.rot('elbowR', lerp(0.55, 0.05, e));
    p.rot('shoulderL', lerp(-1.30, 0.85, e), lerp(-0.25, 0.20, e), lerp(-0.45, -0.20, e));
    p.rot('elbowL', lerp(0.50, 0.10, e));
    p.rot('tail1', lerp(0.24, -0.40, e));
    p.rot('tail2', lerp(0.30, -0.46, e));
    p.rot('tail3', lerp(0.36, -0.52, e));
    p.pos('motion', 0, lerp(0.12, 0.02, e) * c.height, lerp(-0.06, 0.20, e) * c.height);
  },

  recover(p, ph, c) {
    const e = smooth(clamp01(ph));
    const idlePose = c.scratch;
    idlePose.reset();
    SPECTRE_STATES.idle(idlePose, 0, c);
    SPECTRE_STATES.strike(p, 1, c);
    p.blend(p, idlePose, e);
  },

  hurt(p, ph, c) {
    const d = Math.exp(-ph * 4.0);
    const shake = Math.sin(ph * 50) * d;
    SPECTRE_STATES.idle(p, ph, c);
    p.add('spine', -0.30 * d, shake * 0.10, 0.14 * d);
    p.add('chest', -0.22 * d, 0, 0.10 * d);
    p.add('head', -0.36 * d, shake * 0.16, 0.20 * d);
    p.add('shoulderL', 0.55 * d, 0, -0.5 * d);
    p.add('shoulderR', 0.52 * d, 0, 0.5 * d);
    p.add('tail1', shake * 0.2, shake * 0.2, 0);
    p.add('tail2', shake * 0.26, shake * 0.26, 0);
    p.add('tail3', shake * 0.32, shake * 0.32, 0);
    p.addPos('motion', shake * 0.02 * c.height, 0, -0.05 * d * c.height);
  },

  /** It does not fall. It comes apart. */
  death(p, ph, c) {
    const unravel = smooth(clamp01(ph / 0.55));
    const sink = smooth(clamp01((ph - 0.4) / 0.6));
    const dir = c.deathDir;
    const throe = Math.sin(ph * 18) * Math.exp(-ph * 3.5);

    p.rot('hips', 0.20 * unravel, dir * 0.5 * unravel, dir * 0.3 * unravel);
    p.rot('spine', -0.30 * unravel + throe * 0.2, dir * 0.4 * unravel, dir * 0.25 * unravel);
    p.rot('chest', -0.40 * unravel, dir * 0.3 * unravel, 0);
    p.rot('neck', -0.50 * unravel, 0, 0);
    p.rot('head', -0.75 * unravel, dir * 0.5 * unravel, 0);
    p.rot('shoulderL', -1.85 * unravel + throe * 0.4, -0.4 * unravel, -0.9 * unravel);
    p.rot('shoulderR', -1.80 * unravel - throe * 0.4, 0.4 * unravel, 0.9 * unravel);
    p.rot('elbowL', 0.3 * unravel); p.rot('elbowR', 0.3 * unravel);
    p.rot('tail1', 0.5 * unravel + throe * 0.3, dir * 0.6 * unravel, 0);
    p.rot('tail2', 0.7 * unravel + throe * 0.4, dir * 0.8 * unravel, 0);
    p.rot('tail3', 0.9 * unravel + throe * 0.5, dir * 1.0 * unravel, 0);
    p.pos('motion', dir * 0.10 * sink * c.height, (0.03 - 0.34 * sink) * c.height, 0);
  },

  spawn(p, ph, c) {
    const e = smooth(clamp01(ph));
    SPECTRE_STATES.idle(p, 0, c);
    const gather = 1 - e;
    p.add('chest', -0.4 * gather); p.add('head', -0.5 * gather);
    p.add('shoulderL', -1.2 * gather, 0, -0.5 * gather);
    p.add('shoulderR', -1.2 * gather, 0, 0.5 * gather);
    p.add('tail1', 0.6 * gather); p.add('tail2', 0.8 * gather); p.add('tail3', 1.0 * gather);
    p.addPos('motion', 0, -0.40 * gather * c.height, 0);
  },

  guard(p, ph, c) {
    SPECTRE_STATES.idle(p, ph, c);
    p.add('shoulderL', -0.9, 0.2, -0.3);
    p.add('shoulderR', -0.85, -0.2, 0.3);
    p.add('elbowL', 0.6); p.add('elbowR', 0.6);
    p.add('chest', -0.1, 0, 0);
  },
};

const LIBRARY = {
  [ARCH.HUMANOID]: HUMANOID_STATES,
  [ARCH.QUADRUPED]: QUADRUPED_STATES,
  [ARCH.SPECTRE]: SPECTRE_STATES,
};

/** Bones that lag behind the body: cloth, tails, anything hanging. */
const SECONDARY = {
  [ARCH.HUMANOID]: [
    { name: 'cloak', k: 42, d: 9.5, gain: 0.55, sag: 0.05 },
    { name: 'cloakLow', k: 30, d: 8.0, gain: 0.85, sag: 0.09 },
  ],
  [ARCH.QUADRUPED]: [
    { name: 'tail1', k: 46, d: 9.0, gain: 0.45, sag: 0.03 },
    { name: 'tail2', k: 34, d: 7.5, gain: 0.70, sag: 0.05 },
    { name: 'tail3', k: 26, d: 6.5, gain: 0.95, sag: 0.07 },
  ],
  [ARCH.SPECTRE]: [
    { name: 'cloak', k: 30, d: 7.0, gain: 0.7, sag: 0.02 },
    { name: 'cloakLow', k: 22, d: 6.0, gain: 1.0, sag: 0.04 },
    { name: 'tail1', k: 26, d: 6.0, gain: 0.6, sag: 0.0 },
    { name: 'tail2', k: 20, d: 5.2, gain: 0.85, sag: 0.0 },
    { name: 'tail3', k: 15, d: 4.4, gain: 1.15, sag: 0.0 },
  ],
};

/**
 * Leg chains for foot locking. `phase` is the offset into the gait cycle at
 * which this leg plants, matching the pose evaluators above.
 */
const LEGS = {
  [ARCH.HUMANOID]: [
    { hip: 'hipL', knee: 'kneeL', foot: 'footL', phase: 0.0, side: 1 },
    { hip: 'hipR', knee: 'kneeR', foot: 'footR', phase: 0.5, side: -1 },
  ],
  [ARCH.QUADRUPED]: [
    { hip: 'shoulderL', knee: 'elbowL', foot: 'footL', phase: 0.0, side: 1 },
    { hip: 'shoulderR', knee: 'elbowR', foot: 'footR', phase: 0.10, side: -1 },
    { hip: 'hipL', knee: 'kneeL', foot: 'pawL', phase: 0.48, side: 1 },
    { hip: 'hipR', knee: 'kneeR', foot: 'pawR', phase: 0.58, side: -1 },
  ],
  [ARCH.SPECTRE]: [],
};

const _v = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const DOWN = new THREE.Vector3(0, -1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);

export class Animator {
  /**
   * @param {object} rig  baked rig from RigBuilder.build()
   * @param {object} opts { archetype, weight 0..1, seed, height, stride }
   */
  constructor(rig, opts = {}) {
    this.rig = rig;
    this.arch = opts.archetype || ARCH.HUMANOID;
    this.states = LIBRARY[this.arch];
    this.height = opts.height || 1.5;
    this.weight = clamp(opts.weight ?? 0.5, 0, 1);
    this.seed = opts.seed ?? hash(opts.id ?? 1) * 100;

    // Heavier bodies move less and slower; lighter ones are quick and loose.
    this.ctx = {
      time: 0,
      seed: this.seed,
      height: this.height,
      bulk: this.weight,
      light: 1 - this.weight,
      gaitAmp: lerp(1.1, 0.72, this.weight),
      deathDir: 1,
      scratch: null,
    };

    // Stride length is MEASURED from the rig, not guessed: a guessed stride is
    // the single largest cause of foot skate.
    this.stride = opts.stride ?? 0.5 * this.height;

    this.boneList = [];
    this.index = new Map();
    let slot = 0;
    for (const [name, bone] of rig.bones) {
      this.index.set(name, slot++);
      this.boneList.push(bone);
    }

    this.poseA = new Pose(this.index);
    this.poseB = new Pose(this.index);
    this.poseOut = new Pose(this.index);
    this.ctx.scratch = new Pose(this.index);

    this._rest = rig.bones;
    this._restPos = new Map();
    for (const [name, bone] of rig.bones) this._restPos.set(name, bone.position.clone());

    this.state = 'idle';
    this.prevState = 'idle';
    this.blend = 1;
    this.blendRate = 8;
    this.phase = 0;
    this.gaitPhase = 0;

    this.lookYaw = 0; this.lookPitch = 0;
    this._lookYaw = 0; this._lookPitch = 0;
    this.hitAmount = 0;

    this._springs = (SECONDARY[this.arch] || []).map((s) => ({
      ...s, ax: 0, vx: 0, az: 0, vz: 0,
    }));

    // Foot locking: a rotation-only gait always slides, so the stance foot is
    // pinned in world space and the leg is solved back to it.
    this._legs = (LEGS[this.arch] || []).map((L) => {
      const hip = rig.bones.get(L.hip);
      const knee = rig.bones.get(L.knee);
      const foot = rig.bones.get(L.foot);
      if (!hip || !knee || !foot) return null;
      return {
        ...L, hip, knee, foot,
        L1: knee.position.length(),
        L2: foot.position.length(),
        restX: 0, restY: 0, restZ: 0,
      };
    }).filter(Boolean);
    this._ikWeight = 0;
    this._captureFootRest();

    this.stride = opts.stride ?? this._measureStride();
    this._lastPos = new THREE.Vector3();
    this._hasLast = false;
    this._accel = new THREE.Vector3();
    this._vel = new THREE.Vector3();
  }

  /**
   * Walk one full gait cycle in place and measure how far the planted foot
   * travels. That distance IS the stride: advance the cycle by it and the foot
   * stays put in world space.
   */
  _measureStride() {
    const feet = [];
    for (const [name] of this.rig.bones) if (/^(foot|paw)[LR]$/.test(name)) feet.push(name);
    if (!feet.length || !this.states.walk) return 0.5 * this.height;

    const root = this.rig.rootBone;
    const saveRot = [];
    for (const [, b] of this.rig.bones) saveRot.push(b.rotation.x, b.rotation.y, b.rotation.z);

    const track = new Map(feet.map((f) => [f, { min: Infinity, max: -Infinity }]));
    const probe = new THREE.Vector3();
    const STEPS = 48;
    for (let i = 0; i < STEPS; i++) {
      const ph = i / STEPS;
      this.poseA.reset();
      this.states.walk(this.poseA, ph, this.ctx);
      const D = this.poseA.data;
      let k = 0;
      for (const [name, bone] of this.rig.bones) {
        const o = k * STRIDE;
        bone.rotation.set(D[o], D[o + 1], D[o + 2]);
        const rest = this._restPos.get(name);
        bone.position.set(rest.x + D[o + 3], rest.y + D[o + 4], rest.z + D[o + 5]);
        k++;
      }
      root.updateMatrixWorld(true);
      for (const f of feet) {
        this.rig.bones.get(f).getWorldPosition(probe);
        const t = track.get(f);
        if (probe.z < t.min) t.min = probe.z;
        if (probe.z > t.max) t.max = probe.z;
      }
    }

    // restore the rest pose
    let k = 0;
    for (const [name, bone] of this.rig.bones) {
      bone.rotation.set(saveRot[k * 3], saveRot[k * 3 + 1], saveRot[k * 3 + 2]);
      bone.position.copy(this._restPos.get(name));
      k++;
    }
    root.updateMatrixWorld(true);

    let travel = 0;
    for (const [, t] of track) travel = Math.max(travel, t.max - t.min);
    return Math.max(0.15 * this.height, travel);
  }

  /** Crossfade into a state. One-shot states expect setPhase() each frame. */
  play(name, { fade = 0.16 } = {}) {
    if (!this.states[name]) name = 'idle';
    if (name === this.state) return;
    this.prevState = this.state;
    this.state = name;
    this.blend = 0;
    this.blendRate = 1 / Math.max(0.02, fade);
    if (name === 'walk') this.gaitPhase = 0.12;   // start mid-stride, not planted
  }

  setPhase(p) { this.phase = clamp01(p); }

  /** Which way this body falls. Set once, before playing 'death'. */
  setDeathDir(d) { this.ctx.deathDir = d >= 0 ? 1 : -1; }

  /** Aim the head. Angles are relative to the body's facing, in radians. */
  lookAt(yaw, pitch = 0) {
    this.lookYaw = clamp(yaw, -1.1, 1.1);
    this.lookPitch = clamp(pitch, -0.5, 0.5);
  }

  flash(amount = 1) { this.hitAmount = Math.max(this.hitAmount, amount); }

  /**
   * @param {number} dt    seconds
   * @param {number} time  scene clock
   * @param {THREE.Vector3} worldPos  the body's world position this frame
   */
  update(dt, time, worldPos) {
    const c = this.ctx;
    c.time = time;

    // Velocity and acceleration drive both the gait phase and the springs.
    if (worldPos) {
      if (this._hasLast) {
        _v.copy(worldPos).sub(this._lastPos);
        const dist = _v.length();
        const inv = dt > 1e-5 ? 1 / dt : 0;
        _prev.copy(this._vel);
        this._vel.copy(_v).multiplyScalar(inv);
        this._accel.copy(this._vel).sub(_prev).multiplyScalar(inv);
        // Anti-skate: advance the cycle by distance, never by wall clock.
        this.gaitPhase = (this.gaitPhase + dist / this.stride) % 1;
        this._lastStep = dist;
      }
      this._lastPos.copy(worldPos);
      this._hasLast = true;
    } else {
      this._lastStep = 0;
    }

    if (this.blend < 1) this.blend = Math.min(1, this.blend + dt * this.blendRate);

    const isLoop = this.state === 'idle' || this.state === 'walk'
      || this.state === 'idleStoop' || this.state === 'guard';
    const ph = this.state === 'walk' ? this.gaitPhase : (isLoop ? 0 : this.phase);

    // base pose (with crossfade from the previous state)
    this.poseA.reset();
    this.states[this.state](this.poseA, ph, c);

    if (this.blend < 1) {
      this.poseB.reset();
      const prevPh = this.prevState === 'walk' ? this.gaitPhase : (this.prevState === 'idle' ? 0 : 1);
      this.states[this.prevState](this.poseB, prevPh, c);
      this.poseOut.blend(this.poseB, this.poseA, smooth(this.blend));
    } else {
      this.poseOut.copy(this.poseA);
    }

    // ── additive layers ─────────────────────────────────────────
    // head look-at, damped so it never snaps
    const lk = Math.min(1, dt * 7);
    this._lookYaw += (this.lookYaw - this._lookYaw) * lk;
    this._lookPitch += (this.lookPitch - this._lookPitch) * lk;
    if (Math.abs(this._lookYaw) > 0.002 || Math.abs(this._lookPitch) > 0.002) {
      this.poseOut.add('neck', this._lookPitch * 0.35, this._lookYaw * 0.35, 0);
      this.poseOut.add('head', this._lookPitch * 0.65, this._lookYaw * 0.65, 0);
    }

    // impact flinch, decaying
    if (this.hitAmount > 0.001) {
      this.hitAmount = Math.max(0, this.hitAmount - dt * 5.5);
      const k = this.hitAmount * this.hitAmount;
      const j = Math.sin(time * 62 + this.seed) * k;
      this.poseOut.add('spine', -0.12 * k, j * 0.08, j * 0.06);
      this.poseOut.add('chest', -0.10 * k, 0, j * 0.05);
      this.poseOut.add('head', -0.18 * k, j * 0.14, 0);
      this.poseOut.addPos('motion', j * 0.012 * this.height, 0, -0.02 * k * this.height);
    }

    // ── write to bones ──────────────────────────────────────────
    const D = this.poseOut.data;
    let i = 0;
    for (const [name, bone] of this._rest) {
      const o = i * STRIDE;
      bone.rotation.set(D[o], D[o + 1], D[o + 2]);
      const rest = this._restPos.get(name);
      bone.position.set(rest.x + D[o + 3], rest.y + D[o + 4], rest.z + D[o + 5]);
      i++;
    }

    // ── foot locking ────────────────────────────────────────────
    // Only while actually walking, and faded in so a transition never snaps.
    const wantIK = this.state === 'walk' ? 1 : 0;
    this._ikWeight += (wantIK - this._ikWeight) * Math.min(1, dt * 9);
    if (this._ikWeight > 0.01 && this._legs.length) {
      this._solveFeet();
    }

    // ── secondary motion, applied on top of the written rotations ──
    if (this._springs.length) {
      const ax = clamp(-this._accel.x * 0.045, -1.4, 1.4);
      const az = clamp(-this._accel.z * 0.045, -1.4, 1.4);
      const vz = clamp(-this._vel.z * 0.12, -0.9, 0.9);
      const vx = clamp(-this._vel.x * 0.12, -0.9, 0.9);
      for (const s of this._springs) {
        const bone = this._rest.get(s.name);
        if (!bone) continue;
        const tx = (az + vz) * s.gain + s.sag;
        const tz = (ax + vx) * s.gain;
        s.vx += (tx - s.ax) * s.k * dt;
        s.vx *= Math.exp(-s.d * dt);
        s.ax += s.vx * dt;
        s.vz += (tz - s.az) * s.k * dt;
        s.vz *= Math.exp(-s.d * dt);
        s.az += s.vz * dt;
        bone.rotation.x += clamp(s.ax, -1.0, 1.0);
        bone.rotation.z += clamp(s.az, -1.0, 1.0);
      }
    }
  }

  /** Where each foot rests, in the rig's own frame. Measured once, at bind. */
  _captureFootRest() {
    const root = this.rig.rootBone;
    root.updateMatrixWorld(true);
    _m.copy(root.matrixWorld).invert();
    for (const leg of this._legs) {
      _v.setFromMatrixPosition(leg.foot.matrixWorld).applyMatrix4(_m);
      leg.restX = _v.x;
      leg.restY = _v.y;
      leg.restZ = _v.z;
    }
  }

  /**
   * Two-bone IK per leg, solved in the rig's own frame.
   *
   * The foot trajectory is a pure function of the gait phase, and the gait
   * phase advances by distance travelled — so during stance the foot's local
   * position moves backwards at exactly the speed the body moves forwards, and
   * it is stationary in the world. No accumulated plant, no handoff to snap.
   */
  _solveFeet() {
    const root = this.rig.rootBone;
    root.updateMatrixWorld(true);
    const q = this.stride * 0.25;         // half the ground contact sweep
    const lift = this.height * 0.085;
    const w = this._ikWeight;

    for (const leg of this._legs) {
      const ph = (this.gaitPhase + leg.phase) % 1;
      const stance = ph >= 0.25 && ph < 0.75;

      let z, y;
      if (stance) {
        const t = (ph - 0.25) / 0.5;
        z = q - 2 * q * t;
        y = 0;
      } else {
        // swing runs 0.75 -> 1.25, remapped to 0..1
        const t = ph >= 0.75 ? (ph - 0.75) / 0.5 : (ph + 0.25) / 0.5;
        const e = smooth(t);
        z = -q + 2 * q * e;
        y = Math.sin(t * Math.PI) * lift;
      }
      _tgt.set(leg.restX, leg.restY + y, leg.restZ + z);

      // rig-local target -> the hip's parent space
      _v.copy(_tgt).applyMatrix4(root.matrixWorld);
      _m2.copy(leg.hip.parent.matrixWorld).invert();
      _v.applyMatrix4(_m2);
      _dir.copy(_v).sub(leg.hip.position);

      const L1 = leg.L1, L2 = leg.L2;
      const reach = (L1 + L2) * 0.995;
      let d = _dir.length();
      if (d < 1e-4) continue;
      if (d > reach) { _dir.multiplyScalar(reach / d); d = reach; }

      const cosKnee = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
      const kneeAngle = Math.PI - Math.acos(cosKnee);
      const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
      const alpha = Math.acos(cosA);

      _dir.normalize();
      _q1.setFromUnitVectors(DOWN, _dir);
      _v.copy(AXIS_X).applyQuaternion(_q1);       // the knee's bend axis
      _q2.setFromAxisAngle(_v, -alpha);           // knee leads forwards
      _q1.premultiply(_q2);

      // Blend in, so entering and leaving the walk never pops.
      leg.hip.quaternion.slerp(_q1, w);
      leg.knee.rotation.x = lerp(leg.knee.rotation.x, kneeAngle, w);
      leg.knee.rotation.y = lerp(leg.knee.rotation.y, 0, w);
      leg.knee.rotation.z = lerp(leg.knee.rotation.z, 0, w);
    }
  }

  /** Snap every spring and blend so a reset frame has no leftover motion. */
  reset() {
    this.blend = 1;
    this.phase = 0;
    this.gaitPhase = 0;
    this.hitAmount = 0;
    this._hasLast = false;
    this._vel.set(0, 0, 0);
    this._accel.set(0, 0, 0);
    this._lookYaw = this._lookPitch = 0;
    for (const s of this._springs) { s.ax = s.vx = s.az = s.vz = 0; }
    this._ikWeight = 0;
    this._lastStep = 0;
  }

  /** Names of every state this archetype supports. */
  get available() { return Object.keys(this.states); }
}
