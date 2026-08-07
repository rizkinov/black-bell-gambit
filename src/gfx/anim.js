import * as THREE from '../../vendor/three.module.js';
import { DEFAULT as TEMPER_DEFAULT } from '../data/temperament.js';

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

/**
 * Stride warping.
 *
 * A body that has to cross the causeway quickly takes LONGER steps; it does not
 * take more of them. Without this, distance-driven gait has only one way to
 * cover ground faster, which is to spin the legs — and the duration cap on a
 * slider move asks it to cover seven tiles in about two seconds.
 *
 * So pick the cadence first, from speed, and let the stride fall out of it.
 * The floor is an amble, the ceiling is a run; a resting human walks near one
 * cycle a second, which is the reference the audit already names.
 */
const CADENCE_REST = 0.85;
const CADENCE_GAIN = 0.22;
const CADENCE_MAX = 1.75;
/** How far the step may stretch past the rig's own measured one, for reach. */
const STRIDE_STRETCH = { min: 0.75, max: 2.0 };

/**
 * The step a body takes at a given speed, given the step its rig measures at
 * rest. Exported so the audit judges the same number the game walks on.
 */
export function strideAt(base, speed, maxScale = STRIDE_STRETCH.max) {
  const cadence = clamp(CADENCE_REST + speed * CADENCE_GAIN, CADENCE_REST, CADENCE_MAX);
  const want = speed > 0.05 ? speed / cadence : base;
  return base * clamp(want / base, STRIDE_STRETCH.min, maxScale);
}


/**
 * Fraction of the move that has to elapse before the blow lands.
 *
 * Lives here, not in the TIMING table, because the POSE is what has to be at
 * full extension when the sequencer resolves the hit — pieces.js imports this
 * for TIMING.contactAt so the two can never drift apart. They used to: the pose
 * reached full reach at phase 0.80 while contact fired at 0.46, so every cue,
 * every hitstop and every camera push landed with the arm 27 degrees short.
 */
export const CONTACT_AT = 0.46;

/**
 * How far through its swing a strike is at phase `ph`. Full reach exactly at
 * contact, a little past it on the follow-through, then giving back — so
 * `recover` inherits a pose that is already moving instead of a dead stop.
 */
const STRIKE_PEAK = 0.62;
function strikeCurve(ph) {
  // Full reach lands just PAST contact, not on it. Peaking exactly at contact
  // sounds right and is wrong: easeOut is flat at its own end, so the weapon
  // arrived at the blow with zero angular velocity — stationary on the one frame
  // it is supposed to be fastest. A body follows through THROUGH what it hits,
  // so at contact the swing is 93% extended and still travelling.
  if (ph <= STRIKE_PEAK) return easeOut(ph / STRIKE_PEAK);
  return 1 - 0.16 * smooth((ph - STRIKE_PEAK) / (1 - STRIKE_PEAK));
}

/**
 * Did a wrapping 0..1 phase pass `x` going forwards between `a` and `b`?
 *
 * A wrap has to be a real wrap, not merely any decrease. Treating every b < a as
 * one meant a phase that had not moved at all — or had moved backwards by a
 * rounding error — reported a crossing, and on a stalled frame that fires a
 * footstep for every leg, every frame.
 */
function crossedUp(a, b, x) {
  return b < a - 0.5 ? (a < x || b >= x) : (a < x && b >= x);
}

/**
 * A breath, not a sine. In and out are not the same gesture: the draw is quick
 * and the release is long, and a symmetric sine reads as a machine idling.
 * Returns -1..1 with the same amplitude a sine would have.
 */
function breathe(t) {
  const u = (t / TAU) % 1;
  const p = u < 0 ? u + 1 : u;
  // Both halves are written to run 0..1 and are mapped together, so the curve
  // meets itself at the wrap. Mapping only the release — the obvious way to
  // write this — leaves it ending at -1 and restarting at 0, a snap once per
  // breath that is too small for the audit's discontinuity gate to catch.
  const shape = p < 0.38
    ? Math.sin((p / 0.38) * Math.PI * 0.5)
    : Math.cos(((p - 0.38) / 0.62) * Math.PI * 0.5);
  return shape * 2 - 1;
}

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

/**
 * Arms hanging with a natural outward flare and a slight elbow bend.
 *
 * The signs were inverted, so the flare pulled the arms IN. Measured on the
 * Bell Warden standing in plain idle on its home square, before a single move:
 * shoulders 0.384 apart, hands 0.000 apart — both forearms converging on the
 * centreline and disappearing into the abdomen. Same for the Mire Bulwark. It
 * is the first frame of every game and it is on the two widest bodies on the
 * roster, which is exactly where an arm has the most torso to sink into.
 */
function armsAtRest(p, flare = 0.10, bend = 0.30, fwd = 0.06) {
  p.rot('shoulderL', fwd, 0, flare);
  p.rot('shoulderR', fwd, 0, -flare);
  p.rot('elbowL', bend, 0, 0.06);
  p.rot('elbowR', bend, 0, -0.06);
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

/**
 * An idle break: every so often, a body does something other than breathe.
 *
 * Returns 0 almost always, and rises to 1 for about a second at intervals that
 * never line up between two bodies. Without it an idle is three sines and a
 * creature is a metronome — the single clearest tell that nothing on the board
 * is alive rather than looping.
 *
 * Deterministic in `seed`, so the same piece breaks at the same moments every
 * time and the review page can be trusted; the period is irrational per body so
 * two of them never fall into step.
 */
function idleBreak(t, seed, every) {
  const p = (t / every + hash(seed) * 7.13) % 1;
  return p < 0.22 ? bell(p / 0.22) : 0;
}

// ── state library ─────────────────────────────────────────────────
// Every evaluator writes an ABSOLUTE pose. Additive layers come later.

const HUMANOID_STATES = {
  idle(p, ph, c) {
    // The breath rate carries a per-body jitter, not just a per-body phase. The
    // old form put the seed inside `t`, which is a pure offset — so a rank of
    // eight identical footmen breathed at one identical tempo forever, drifting
    // apart never. A few percent of RATE is what breaks a chorus.
    const t = c.time * (0.72 + c.light * 0.3) * c.breathRate + c.seed;
    // ...and 1.05 was about eight breaths a minute. A body at rest takes twelve
    // to twenty; the amplitudes below were near a degree, under the threshold of
    // being seen at board distance at all.
    const breath = breathe(t * 1.55);
    const drift = Math.sin(t * 0.41 + c.seed * 2.1);
    const shift = Math.sin(t * 0.27 + c.seed);      // slow weight transfer

    // Two breaks on different clocks: a slow look about, and a quicker settle of
    // the weight from one leg to the other. Neither is large; both are the
    // difference between a body waiting and a body looping.
    const glance = idleBreak(t, c.seed + 1, 9.4) * c.settleLook;
    const weight = idleBreak(t, c.seed + 2, 6.1);
    const gDir = hash(c.seed * 5.3) < 0.5 ? -1 : 1;

    p.rot('hips', 0.01, drift * 0.05 + glance * 0.05 * gDir, shift * 0.035 + weight * 0.045 * gDir);
    p.rot('spine', 0.02 + breath * 0.034 * c.breathDepth, -drift * 0.04 + glance * 0.06 * gDir,
      -shift * 0.02 - weight * 0.03 * gDir);
    p.rot('chest', -0.03 + breath * 0.042 * c.breathDepth, -drift * 0.03 + glance * 0.08 * gDir, 0);
    p.rot('neck', 0.02 - breath * 0.022 * c.breathDepth, drift * 0.06 + glance * 0.16 * gDir, 0);
    // The head leads the turn and arrives first, the way a look actually works.
    p.rot('head', -0.04 - glance * 0.05, drift * 0.10 + glance * 0.34 * gDir,
      -shift * 0.02 - weight * 0.02 * gDir);

    armsAtRest(p, c.armFlare, 0.30, c.armForward);
    p.add('shoulderL', breath * 0.034 * c.breathDepth, 0, -Math.abs(shift) * 0.02);
    p.add('shoulderR', breath * 0.034 * c.breathDepth, 0, Math.abs(shift) * 0.02);

    // knees never lock; the weighted leg straightens
    p.rot('hipL', -0.02 + shift * 0.05 + weight * 0.05 * gDir, 0, shift * 0.02);
    p.rot('hipR', -0.02 - shift * 0.05 - weight * 0.05 * gDir, 0, shift * 0.02);
    p.rot('kneeL', 0.10 - shift * 0.05 - weight * 0.07 * gDir);
    p.rot('kneeR', 0.10 + shift * 0.05 + weight * 0.07 * gDir);
    p.rot('footL', -0.05); p.rot('footR', -0.05);

    p.pos('motion', 0, breath * 0.013 * c.breathDepth * c.height, 0);
  },

  /** Stooped, dragging — used by wretches and anything carrying its own grave. */
  idleStoop(p, ph, c) {
    HUMANOID_STATES.idle(p, ph, c);
    p.add('spine', 0.20, 0, 0);
    p.add('chest', 0.16, 0, 0.04);
    p.add('neck', -0.10, 0, 0);
    p.add('head', 0.14, 0, 0);
    // Forward, not inward. The -0.10/+0.10 pulled both arms toward the
    // centreline, and on the Iron Penitent — whose flare is near the floor
    // because it is wide — the two hands ended up inside each other.
    p.add('shoulderL', 0.16, 0, 0.02);
    p.add('shoulderR', 0.16, 0, -0.02);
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
    // Same carriage as standing. These read -0.18 - bulk*0.12, which on this
    // rig is INWARD — the walk was pulling the arms across the pelvis, and on
    // the Ashstrider and the Iron Penitent the whole hand ended up inside the
    // hips for part of every stride. Walking does not change how wide a body
    // hangs its arms; it swings them fore and aft.
    p.rot('shoulderL', -sw, 0, c.armFlare);
    p.rot('shoulderR', sw, 0, -c.armFlare);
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
    // `m` flips every left-right term for a creature that leads with its other
    // hand. The Lantern Wretch carries its lantern on the left and had been
    // swinging its empty fist at everything it killed.
    const W = c.lead, O = c.off, m = c.mirror;
    p.rot('hips', -0.06 * e, -0.30 * e * m, 0);
    p.rot('spine', -0.20 * e, -0.38 * e * m, 0.06 * e * m);
    p.rot('chest', -0.16 * e, -0.28 * e * m, 0);
    p.rot('neck', 0.10 * e, 0.16 * e * m, 0);
    p.rot('head', 0.06 * e, 0.30 * e * m, 0);      // eyes stay on the target

    // Weapon arm cocks back and up; the off arm counterbalances.
    // The 0.42 + heavy*0.2 term reads as INWARD on the corrected convention, so
    // the weapon arm rolled across the body as it cocked — dragging a maul or a
    // shield through the hip it passed. It cocks OUT.
    p.rot('shoulder' + W, (-1.55 - heavy * 0.5) * e, 0.30 * e * m,
      (-c.armFlare - (0.42 + heavy * 0.2) * e) * m);
    p.rot('elbow' + W, (0.85 + heavy * 0.35) * e, 0, 0);
    // -0.62 rolled the off arm hard across the chest and, on a wide body, into
    // it: measured 0.097 from the centreline against a torso half-width near
    // 0.15. It still counterbalances; it just does not pass through the ribs.
    p.rot('shoulder' + O, 0.42 * e, -0.20 * e * m, (c.armFlare - 0.08 * e) * m);
    p.rot('elbow' + O, 0.70 * e, 0, 0);

    // Load the back leg.
    p.rot('hipL', -0.28 * e, 0, 0.05 * e);
    p.rot('kneeL', 0.46 * e);
    p.rot('hipR', 0.20 * e, 0, 0);
    p.rot('kneeR', 0.16 * e);
    p.rot('footL', 0.16 * e); p.rot('footR', -0.10 * e);

    p.pos('motion', 0, -0.045 * e * c.height, -0.05 * e * c.height);
  },

  strike(p, ph, c) {
    const e = strikeCurve(ph);
    const heavy = c.bulk;
    const W = c.lead, O = c.off, m = c.mirror;
    p.rot('hips', 0.05, (0.34 * e - 0.30 * (1 - e)) * m, 0);
    p.rot('spine', lerp(-0.20, 0.26, e), lerp(-0.38, 0.40, e) * m, 0);
    p.rot('chest', lerp(-0.16, 0.20, e), lerp(-0.28, 0.30, e) * m, 0);
    p.rot('neck', lerp(0.10, -0.06, e), lerp(0.16, -0.10, e) * m, 0);
    p.rot('head', lerp(0.06, 0.16, e), lerp(0.30, -0.10, e) * m, 0);

    // The resting roll for the WEAPON side is -flare — it is the right arm when
    // the mirror is +1, and armsAtRest gives the right arm -flare. Starting from
    // +flare added the resting spread to the swing instead of preserving it,
    // which is how a forearm ended up inside a hip.
    p.rot('shoulder' + W, lerp(-1.55 - heavy * 0.5, 1.05, e), lerp(0.30, -0.34, e) * m,
      (-c.armFlare - lerp(0.42, 0.16, e)) * m);
    p.rot('elbow' + W, lerp(0.85 + heavy * 0.35, 0.10, e), 0, 0);
    // The off arm swung to -0.78 across the body, putting the elbow 0.042 from
    // the chest centreline — inside the torso, on the one frame hitstop stops
    // the clock to make the player look at it.
    // Outward at the finish, not inward. As the torso rotates through the blow
    // the off arm trails wide; rolling it further in at the end put the elbow
    // 0.088 beside and 0.055 BEHIND the chest centre, which is inside the ribs.
    // ...and the OFF side rests at +flare, so it starts there.
    p.rot('shoulder' + O, lerp(0.42, -0.34, e), lerp(-0.20, 0.10, e) * m,
      (c.armFlare + lerp(-0.12, 0.04, e)) * m);
    p.rot('elbow' + O, lerp(0.70, 0.30, e), 0, 0);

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
    // The chest recoils over hips that stay put, so every degree of this walks
    // the hip toward whatever the hands are holding beside it. The recoil still
    // reads; it just stops short of the maul.
    p.rot('hips', -0.14 * d, shake * 0.06, shake * 0.05);
    p.rot('spine', -0.22 * d, 0, 0.16 * d + shake * 0.05);
    p.rot('chest', -0.24 * d, 0, 0.10 * d);
    p.rot('neck', -0.18 * d, 0, 0);
    p.rot('head', -0.40 * d, shake * 0.12, 0.22 * d);
    // -0.72/+0.70 folded both arms across the pelvis. A flinch pulls them in,
    // and stops at the body.
    // Relative to how this body carries its arms, not absolute. Setting the
    // roll outright throws away the resting flare, so two arms swinging forward
    // together meet at the centreline — and on a narrow body the two hands end
    // up inside each other.
    // A flinch is the body recoiling, not the arms reaching. 0.62 of forward
    // swing carried whatever the hands hold — a maul, a shield — into the hip
    // it swung past. The recoil below does the reading; the arms only follow.
    // No inward term at all. Even 0.06 of it swung the Iron Penitent's maul
    // across to the OPPOSITE hip. The arms simply stay where the body carries
    // them and go along for the recoil.
    p.rot('shoulderL', 0.20 * d, 0, c.armFlare);
    p.rot('shoulderR', 0.19 * d, 0, -c.armFlare);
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
    // 1.70 radians of forward swing threw the arms up over the head — on the
    // Sorcerer the whole staff hand ended up inside her own skull — and the
    // roll folded them across the pelvis on the way. A body that gives up drops
    // its arms. The corpse holds whatever this ends on, so it is the pose on
    // screen longest.
    p.rot('shoulderL', 0.44 * buckle + 0.18 * fold + flail * 0.3, -0.25 * fold,
      c.armFlare + 0.10 * buckle + 0.04 * land);
    p.rot('shoulderR', 0.40 * buckle + 0.17 * fold - flail * 0.3, 0.25 * fold,
      -c.armFlare - 0.09 * buckle - 0.03 * land);
    p.rot('elbowL', 0.95 * buckle + 0.65 * fold);
    p.rot('elbowR', 0.90 * buckle + 0.60 * fold);

    // -1.35 - 0.55 is 109 degrees of thigh, which folds the knee up through the
    // ribs — and the corpse holds it for the rest of the game. A body that goes
    // down folds; it does not put its own leg through its own chest.
    p.rot('hipL', -0.92 * buckle - 0.34 * fold, 0, 0.22 * fold);
    p.rot('kneeL', 1.95 * buckle + 0.55 * fold);
    p.rot('hipR', -0.74 * buckle - 0.46 * fold, 0, -0.18 * fold);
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
    p.add('shoulderL', 0.28 * crouch, 0, 0.20 * crouch);
    p.add('shoulderR', 0.28 * crouch, 0, -0.20 * crouch);
    p.addPos('motion', 0, -0.55 * crouch * c.height, 0);
  },

  /** The king when it is answered for. Braced, shield up, refusing. */
  guard(p, ph, c) {
    HUMANOID_STATES.idle(p, ph, c);
    p.add('spine', 0.10, 0.16, 0);
    p.add('chest', 0.06, 0.12, 0);
    // Held for as long as the crown is answered for, so it is the pose with the
    // most time to be looked at. The shield comes up in front of the body, not
    // into it.
    p.add('shoulderL', -0.75, 0.25, 0.16);
    p.add('elbowL', 0.72, 0, 0);
    p.add('shoulderR', -0.30, -0.20, -0.14);
    p.add('elbowR', 0.48, 0, 0);
    p.add('hipL', -0.18); p.add('kneeL', 0.30);
    p.add('hipR', 0.14); p.add('kneeR', 0.12);
  },
};

const QUADRUPED_STATES = {
  idle(p, ph, c) {
    const t = c.time * 0.9 * c.breathRate + c.seed;
    const breath = breathe(t * 1.35);
    const drift = Math.sin(t * 0.5 + c.seed * 3.1);
    p.rot('hips', 0.02 + breath * 0.02 * c.breathDepth, drift * 0.04, 0);
    p.rot('spine', -0.02 + breath * 0.02 * c.breathDepth, drift * 0.05, 0);
    p.rot('chest', 0.02, drift * 0.05, 0);
    p.rot('neck', -0.06 - breath * 0.04 * c.breathDepth, drift * 0.14, 0);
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
    const e = strikeCurve(ph);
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
    const t = c.time * 0.62 * c.breathRate + c.seed;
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
    const e = strikeCurve(ph);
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
const _v2 = new THREE.Vector3();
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
    const temper = { ...TEMPER_DEFAULT, ...(opts.temperament || null) };
    this.temper = temper;

    // Heavier bodies move less and slower; lighter ones are quick and loose.
    this.ctx = {
      time: 0,
      seed: this.seed,
      height: this.height,
      bulk: this.weight,
      light: 1 - this.weight,
      gaitAmp: lerp(1.1, 0.72, this.weight),
      // Per-creature tempo from the temperament, times a few percent of
      // per-INSTANCE jitter. Both are needed: the first is what makes a Bell
      // Warden breathe unlike a Wretch, the second is what stops a rank of eight
      // identical footmen pulsing as one metronome.
      breathRate: temper.breath * (0.94 + hash(this.seed * 3.7) * 0.13),
      breathDepth: temper.depth,
      // Which hand the weapon is in, and the sign that mirrors every asymmetric
      // term in windup/strike with it.
      lead: temper.lead === 'L' ? 'L' : 'R',
      off: temper.lead === 'L' ? 'R' : 'L',
      mirror: temper.lead === 'L' ? -1 : 1,
      look: temper.look,
      // A caster holds still on purpose; a skirmisher cannot.
      settleLook: temper.look,
      // How far the arms hang from the body.
      //
      // This used to scale UP with bulk, which is backwards: the heavy bodies
      // are the wide ones, and on this roster the widest of them carry a tower
      // shield and a maul that swing out with the shoulder. Measured across the
      // roster, taking the flare from 0 to 0.34 moved the worst pair of
      // neighbours from 1.6 to 5.3 litres of one body inside the other, and the
      // whole of that came from the Bulwark and the Penitent. A slim body can
      // hang its arms wide and reach nothing; a wide one cannot.
      armFlare: temper.armFlare ?? Math.max(0.02, 0.26 - this.weight * 0.24),
      // And how far in front of the body it carries them. A creature holding a
      // tower shield or a maul cannot hang it at its side on a one-tile square
      // without putting it in the next square; carried forward, the same prop
      // occupies its own ground.
      armForward: temper.armForward ?? 0.06,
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
    // Which way the body is pointing, so world-space momentum can be rotated
    // into the frame the pose is authored in. Written by the owner each frame.
    this.facing = 0;
    this._leanF = 0; this._leanS = 0;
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
    // Which legs planted this frame. Drained by the owner every frame; audio,
    // dust and camera all read the same list, so a footstep can never be heard
    // where a foot did not land.
    this.footfalls = [];
    // Float64, not Float32: the stored phase is compared against a double, and
    // the round-trip perturbs it by about 1e-8 — upwards half the time, which
    // reads as the phase having gone backwards.
    this._legPh = new Float64Array(this._legs.length).fill(-1);
    // Stand-in for a body that has no feet, so the drift of a spectre still
    // reaches whatever is listening. `foot` is the name the consumers read.
    this._legPh0 = -1;
    this._drift = this._legs.length ? null
      : { foot: rig.rootBone, side: 0, phase: 0, drift: true };
    this._captureFootRest();

    this.stride = (opts.stride ?? this._measureStride()) * temper.stride;
    // The step the body is actually taking this frame. Everything that has to
    // agree about where a foot goes — the phase advance and the solver's stance
    // sweep — reads THIS, never `stride`, or the anti-skate guarantee breaks.
    this.strideNow = this.stride;
    this._strideScale = 1;
    this._baseGaitAmp = this.ctx.gaitAmp;
    // Four legs at fixed phase offsets cannot all absorb a longer step either:
    // stretching a hound's stride took its planted paw from 0.24 to 0.91 of body
    // speed. Measured, so the hounds walk at exactly the step their rig gives
    // them. They cross their move in one bound anyway.
    this._stretchMax = this.arch === ARCH.QUADRUPED ? 1 : STRIDE_STRETCH.max;
    this._lastPos = new THREE.Vector3();
    this._hasLast = false;
    this._accel = new THREE.Vector3();
    this._vel = new THREE.Vector3();
  }

  /**
   * Walk one full gait cycle in place and measure how far one foot travels
   * fore-and-aft relative to the body.
   *
   * That excursion is one STEP, not one stride. A cycle contains two of them —
   * left plants, then right — so the body must advance TWICE the excursion per
   * cycle for a planted foot to stay put in world space. The doubling at the
   * end is that second step, and it is not cosmetic: it is the difference
   * between a body that walks and a body that minces.
   *
   * Reading the excursion as the whole stride is self-consistent (the solver
   * derives its stance sweep from the same number, so the foot still does not
   * skate) but it halves the step and therefore doubles the cadence needed to
   * cover any distance. That is what put a queen crossing the board at 7.0 gait
   * cycles a second — nine rendered frames per stride, which at board distance
   * is a strobe rather than a walk.
   */
  _measureStride() {
    const feet = [];
    for (const [name] of this.rig.bones) if (/^(foot|paw)[LR]$/.test(name)) feet.push(name);
    // A legless body (a spectre) has nothing to measure, so it takes the roster
    // average: across the walking creatures the measured cycle comes to about
    // 0.72 of body height. This tracked the OLD single-step number and was left
    // at 0.5, which after the doubling made the wraith's cycle rate half again
    // as fast as everything else on the board.
    if (!feet.length || !this.states.walk) return 0.72 * this.height;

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
    // Two steps a cycle is a BIPED fact. The quadruped cycle here is a bound —
    // LEGS phases 0, 0.10, 0.48, 0.58, front pair then rear pair — not two
    // alternating steps, and doubling it tripled the hounds' measured paw skate
    // (0.09 to 0.30 of body speed). They keep the excursion they measure.
    const perCycle = this.arch === ARCH.QUADRUPED ? 1 : 2;
    return Math.max(0.15 * perCycle * this.height, travel * perCycle);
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

  /**
   * Which way this body falls, as a signed amount rather than a bare side.
   * A blow taken square-on rolls the body less than one taken across it, so the
   * magnitude carries through — the caller passes the lateral component of the
   * actual blow. The floor keeps a head-on hit from collapsing straight down.
   */
  setDeathDir(d) {
    const s = d >= 0 ? 1 : -1;
    this.ctx.deathDir = s * clamp(Math.abs(d), 0.45, 1);
  }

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

        // Choose the cadence from speed, then let the step length follow it.
        // Eased into, so a body accelerating out of a square opens its stride
        // over a few frames instead of switching gait between one and the next.
        const scale = strideAt(this.stride, this._vel.length(), this._stretchMax) / this.stride;
        // Asymmetric, and that asymmetry is the whole point. A single rate lags
        // the acceleration ramp, so the body was up to speed while its stride
        // was still short and the legs spun to make up the difference: measured
        // peak cadence 2.25-2.67 against a cruise of about 1.8. A body opens its
        // stride the moment it pushes off and closes it gradually, so opening is
        // quick and closing is not.
        const rate = scale > this._strideScale ? 16 : 5;
        this._strideScale += (scale - this._strideScale) * (1 - Math.exp(-rate * dt));
        this.strideNow = this.stride * this._strideScale;
        // The legs have to actually reach as far as they are being asked to.
        c.gaitAmp = this._baseGaitAmp * (0.62 + 0.38 * this._strideScale);

        // Anti-skate: advance the cycle by distance, never by wall clock.
        this.gaitPhase = (this.gaitPhase + dist / this.strideNow) % 1;
        this._lastStep = dist;
      }
      this._lastPos.copy(worldPos);
      this._hasLast = true;
    } else {
      this._lastStep = 0;
    }

    // Plant detection, against the same 0.25 boundary _solveFeet calls stance.
    this.footfalls.length = 0;
    const walking = this.state === 'walk';
    if (this._legs.length) {
      for (let i = 0; i < this._legs.length; i++) {
        const L = this._legs[i];
        const ph = (this.gaitPhase + L.phase) % 1;
        const was = this._legPh[i];
        this._legPh[i] = walking ? ph : -1;
        if (walking && was >= 0 && crossedUp(was, ph, 0.25)) this.footfalls.push(L);
      }
    } else if (this._drift) {
      // A spectre has no legs, and the events are what movement sound and dust
      // now hang off — so tying them to feet alone struck the Tollveil queen
      // dumb and dustless the moment the old fixed two-per-move firing went
      // away. It still has a gait phase; it just crosses the ground rather than
      // stepping on it, so it gets one event a cycle instead of one a foot.
      const was = this._legPh0;
      this._legPh0 = walking ? this.gaitPhase : -1;
      if (walking && was >= 0 && crossedUp(was, this.gaitPhase, 0.25)) {
        this.footfalls.push(this._drift);
      }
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
    // A hound whips its head round; a Bell Warden turns it like a door. One
    // gain and one time constant for the whole roster is what made the board
    // sweep as a single body whenever the camera moved.
    const g = c.look;
    const lk = 1 - Math.exp(-7 * g * dt);
    this._lookYaw += (this.lookYaw - this._lookYaw) * lk;
    this._lookPitch += (this.lookPitch - this._lookPitch) * lk;
    if (Math.abs(this._lookYaw) > 0.002 || Math.abs(this._lookPitch) > 0.002) {
      this.poseOut.add('neck', this._lookPitch * 0.35 * g, this._lookYaw * 0.35 * g, 0);
      this.poseOut.add('head', this._lookPitch * 0.65 * g, this._lookYaw * 0.65 * g, 0);
    }

    // ── momentum lean ───────────────────────────────────────────
    // Velocity and acceleration were computed every frame and read by nothing
    // but the cloth springs, so no body on this board ever leaned into or out of
    // its own mass — every piece set off and stopped bolt upright. Acceleration
    // is rotated into the body's own frame first, or the two factions (which
    // face opposite ways) lean opposite ways for identical motion.
    {
      const cy = Math.cos(this.facing), sy = Math.sin(this.facing);
      const aF = this._accel.x * sy + this._accel.z * cy;
      const aS = this._accel.x * cy - this._accel.z * sy;
      const heavy = 0.6 + this.weight * 0.8;
      const tF = clamp(-aF * 0.013 * heavy, -0.20, 0.20);
      const tS = clamp(-aS * 0.009 * heavy, -0.13, 0.13);
      const lk2 = 1 - Math.exp(-9 * this.temper.settle * dt);
      this._leanF += (tF - this._leanF) * lk2;
      this._leanS += (tS - this._leanS) * lk2;
      if (Math.abs(this._leanF) > 0.001 || Math.abs(this._leanS) > 0.001) {
        this.poseOut.add('hips', this._leanF * 0.30, 0, this._leanS * 0.35);
        this.poseOut.add('spine', this._leanF * 0.45, 0, this._leanS * 0.40);
        this.poseOut.add('chest', this._leanF * 0.25, 0, this._leanS * 0.25);
        // The head fights it. That counter-beat is what reads as a body with
        // mass rather than a rigid figure tipped over.
        this.poseOut.add('head', -this._leanF * 0.35, 0, -this._leanS * 0.30);
      }
    }

    // impact flinch, decaying
    if (this.hitAmount > 0.001) {
      this.hitAmount = Math.max(0, this.hitAmount - dt * 5.5 * this.temper.settle);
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
    this._ikWeight += (wantIK - this._ikWeight) * (1 - Math.exp(-9 * dt));
    if (this._ikWeight > 0.01 && this._legs.length) {
      this._solveFeet();
    }

    // ── secondary motion, applied on top of the written rotations ──
    if (this._springs.length) {
      // Body frame, not world frame. These end up on body-local bone axes, so
      // feeding them raw world X and Z meant a cloak dragged correctly only when
      // the body happened to be walking down -Z — and the two factions start
      // facing opposite ways, so they got opposite drag for identical motion.
      const cy = Math.cos(this.facing), sy = Math.sin(this.facing);
      const ax = clamp(-(this._accel.x * cy - this._accel.z * sy) * 0.045, -1.4, 1.4);
      const az = clamp(-(this._accel.x * sy + this._accel.z * cy) * 0.045, -1.4, 1.4);
      const vz = clamp(-(this._vel.x * sy + this._vel.z * cy) * 0.12, -0.9, 0.9);
      const vx = clamp(-(this._vel.x * cy - this._vel.z * sy) * 0.12, -0.9, 0.9);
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

  /**
   * Where each foot rests, in the rig's own frame. Measured once, at bind.
   *
   * There is deliberately no stride cap derived from leg length. At rest a leg
   * is very nearly straight, so sqrt(L^2 - dy^2) is close to zero and any such
   * cap collapses to nothing — measured, it produced a 0.072 stride for every
   * creature on the roster. Horizontal reach is not a fixed budget: it is bought
   * by dropping the pelvis, which is what _solveFeet does.
   */
  _captureFootRest() {
    const root = this.rig.rootBone;
    root.updateMatrixWorld(true);
    _m.copy(root.matrixWorld).invert();
    for (const leg of this._legs) {
      _v.setFromMatrixPosition(leg.foot.matrixWorld).applyMatrix4(_m);
      // Stance width. A Bulwark plants wide and a Skirmisher stands narrow, and
      // it costs one multiply here because the solver drives every foot from
      // these rest points.
      leg.restX = _v.x * this.temper.stance;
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
  /** Where this leg's foot wants to be, in the rig's own frame, at phase `ph`. */
  _footTarget(leg, q, lift, out) {
    const ph = (this.gaitPhase + leg.phase) % 1;
    let z, y;
    if (ph >= 0.25 && ph < 0.75) {
      z = q - 2 * q * ((ph - 0.25) / 0.5);
      y = 0;
    } else {
      const t = ph >= 0.75 ? (ph - 0.75) / 0.5 : (ph + 0.25) / 0.5;
      z = -q + 2 * q * smooth(t);
      // Rise fast, hold, and come down with zero slope so the foot settles onto
      // the stone instead of arriving at it with speed. A plain sine bell lands
      // at full descent rate, which is what made every step a small stamp.
      y = (t < 0.42 ? smooth(t / 0.42) : Math.pow(Math.cos((t - 0.42) / 0.58 * Math.PI * 0.5), 2)) * lift;
    }
    out.set(leg.restX, leg.restY + y, leg.restZ + z);
    return ph;
  }

  _solveFeet() {
    const root = this.rig.rootBone;
    root.updateMatrixWorld(true);
    // Half the ground-contact sweep. Stance lasts half a cycle, over which the
    // body advances strideNow/2, so the foot must travel 2q = strideNow/2
    // backwards relative to it. Same number the phase advance used, or the two
    // disagree and the "planted" foot slides.
    const q = this.strideNow * 0.25;
    const lift = this.height * 0.085 * (0.7 + 0.3 * this._strideScale);
    const w = this._ikWeight;

    // A longer step is only free if the leg is long enough to take it. Where it
    // is not, the solver used to shorten the leg toward the hip — which is a
    // planted foot sliding forwards, and it was firing on roughly half of all
    // walk frames. Drop the pelvis instead, by exactly the shortfall of the
    // worst leg. That is also what a body does: you sink to take a long stride.
    const motion = this._rest.get('motion');
    if (motion) {
      let over = 0, vertical = 1;
      for (const leg of this._legs) {
        this._footTarget(leg, q, lift, _tgt);
        _v.copy(_tgt).applyMatrix4(root.matrixWorld);
        _m2.copy(leg.hip.parent.matrixWorld).invert();
        _v.applyMatrix4(_m2).sub(leg.hip.position);
        const d = _v.length();
        const short = d - (leg.L1 + leg.L2) * 0.995;
        if (short > over) { over = short; vertical = d > 1e-5 ? Math.abs(_v.y) / d : 1; }
      }
      if (over > 1e-4) {
        // `over` is how much too FAR the target is along the hip->foot line, but
        // the correction is applied straight down. Those are only the same thing
        // for a vertical leg: at the ends of a long stride the line is well off
        // vertical, so a drop of `over` closes less than `over` of the gap and
        // the clamp went on firing on most leg-frames. Divide by how vertical
        // the line actually is, with a floor so a near-horizontal reach cannot
        // ask for an unbounded drop.
        const drop = over / Math.max(0.4, vertical);
        motion.position.y -= Math.min(drop, this.height * 0.16) * w;
        root.updateMatrixWorld(true);
      }
    }

    for (const leg of this._legs) {
      this._footTarget(leg, q, lift, _tgt);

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
    this._strideScale = 1;
    this.strideNow = this.stride;
    this.ctx.gaitAmp = this._baseGaitAmp;
    if (this._legPh) this._legPh.fill(-1);
    this._legPh0 = -1;
    this._lookYaw = this._lookPitch = 0;
    this._leanF = this._leanS = 0;
    for (const s of this._springs) { s.ax = s.vx = s.az = s.vz = 0; }
    this._ikWeight = 0;
    this._lastStep = 0;
  }

  /** Names of every state this archetype supports. */
  get available() { return Object.keys(this.states); }
}
