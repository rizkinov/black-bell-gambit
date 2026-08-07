import * as THREE from '../../vendor/three.module.js';
import { Animator, ARCH, strideAt, CONTACT_AT } from '../gfx/anim.js';
import { CREATURES, CREATURE_IDS } from '../gfx/characters/index.js';
import { ROSTER, PIECE_ORDER, FACTIONS, KILL_RITE } from '../data/manifest.js';
import { temperamentOf } from '../data/temperament.js';
import { voxelise, sharedLitres, skinTo, boneGroups, partComponentBoxes, insideParts, partVolume } from './overlap.js';
import { TIMING, GAIT, PIECE_SCALE, moveDuration, travelProfile, MAX_PIECE_WIDTH, MAX_PIECE_DEPTH, MELEE_RANGE, LUNGE_LENGTH } from '../gfx/pieces.js';

/**
 * The quality audit.
 *
 * Runs against the live game and reports structured findings. Everything here
 * is a check that can actually fail — no check exists to be reassuring. Severity:
 *   blocker  the game is wrong or broken
 *   major    a player would notice and be annoyed
 *   minor    polish
 */

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

const SEV = { BLOCKER: 'blocker', MAJOR: 'major', MINOR: 'minor' };

class Report {
  constructor() { this.findings = []; this.stats = {}; }
  add(severity, area, id, detail, data) {
    this.findings.push({ severity, area, id, detail, data });
  }
  blocker(area, id, detail, data) { this.add(SEV.BLOCKER, area, id, detail, data); }
  major(area, id, detail, data) { this.add(SEV.MAJOR, area, id, detail, data); }
  minor(area, id, detail, data) { this.add(SEV.MINOR, area, id, detail, data); }
  note(key, value) { this.stats[key] = value; }
  get counts() {
    const c = { blocker: 0, major: 0, minor: 0 };
    for (const f of this.findings) c[f.severity]++;
    return c;
  }
}

const ARCH_OF = {};
for (const f of FACTIONS) {
  for (const t of PIECE_ORDER) {
    const d = ROSTER[f.id][t];
    ARCH_OF[d.sprite] = {
      arch: d.arch || ARCH.HUMANOID, weight: d.weight, idle: d.idle, type: t,
      height: d.height * PIECE_SCALE,
    };
  }
}

// ── A. rig + animation ────────────────────────────────────────────

/**
 * Every state, every phase: finite, bounded, continuous, and not underground.
 */
function auditAnimation(rep) {
  const PHASES = 24;
  const LIMIT = 3.3;                  // radians; beyond this a joint has inverted
  const LOOPS = new Set(['idle', 'idleStoop', 'walk', 'guard']);

  for (const id of CREATURE_IDS) {
    const meta = ARCH_OF[id];
    if (!meta) { rep.minor('anim', 'unrostered', `creature "${id}" is not on the roster`); continue; }

    const rig = CREATURES[id]({ height: meta.height });
    const mesh = new THREE.SkinnedMesh(rig.geometry, new THREE.MeshBasicMaterial());
    mesh.add(rig.rootBone);
    mesh.bind(rig.skeleton);

    const anim = new Animator(rig, {
      archetype: meta.arch, weight: meta.weight, height: meta.height, id: 7,
      temperament: temperamentOf(id),
    });

    for (const state of anim.available) {
      // Measure every state from a clean animator: leftover foot-IK weight from
      // the previous state fights the new pose and reads as a discontinuity.
      anim.reset();
      anim.play(state, { fade: 0 });
      anim.blend = 1;

      let prev = null;
      let maxJump = 0, jumpAt = 0;
      let minFootY = Infinity, maxAbs = 0, maxAbsBone = '';
      let nonFinite = 0;

      for (let i = 0; i <= PHASES; i++) {
        const ph = i / PHASES;
        anim.setPhase(ph);
        if (LOOPS.has(state)) anim.gaitPhase = ph;
        anim.update(1 / 60, ph * 2, null);
        mesh.updateMatrixWorld(true);

        const snap = [];
        for (const b of rig.skeleton.bones) {
          const r = b.rotation;
          if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z)) nonFinite++;
          const m = Math.max(Math.abs(r.x), Math.abs(r.y), Math.abs(r.z));
          if (m > maxAbs) { maxAbs = m; maxAbsBone = b.name; }
          snap.push(r.x, r.y, r.z);

          if (/^(foot|paw)/.test(b.name)) {
            b.getWorldPosition(_v);
            if (_v.y < minFootY) minFootY = _v.y;
          }
        }

        if (prev) {
          let jump = 0;
          for (let k = 0; k < snap.length; k++) jump = Math.max(jump, Math.abs(snap[k] - prev[k]));
          if (jump > maxJump) { maxJump = jump; jumpAt = ph; }
        }
        prev = snap;
      }

      if (nonFinite) {
        rep.blocker('anim', 'nan', `${id}/${state}: ${nonFinite} non-finite bone rotations`);
      }
      if (maxAbs > LIMIT) {
        rep.major('anim', 'joint-limit',
          `${id}/${state}: "${maxAbsBone}" reaches ${maxAbs.toFixed(2)} rad (limit ${LIMIT})`);
      }
      // A pose should never teleport between adjacent phases.
      if (maxJump > 0.85) {
        rep.major('anim', 'discontinuity',
          `${id}/${state}: pose jumps ${maxJump.toFixed(2)} rad at phase ${jumpAt.toFixed(2)}`);
      }
      // Feet may lift; they may not sink through the causeway.
      // death sinks, dissolveOut rises, spawn climbs out of the stone, and a leap
      // is airborne — the root is lifted by the mover, so local feet go below 0.
      const SINKS = state === 'death' || state === 'dissolveOut'
        || state === 'spawn' || state === 'leap';
      if (!SINKS && Number.isFinite(minFootY) && minFootY < -0.055) {
        rep.major('anim', 'ground-penetration',
          `${id}/${state}: a foot reaches y=${minFootY.toFixed(3)}`);
      }
    }

    // Missing states are a hard failure — the sequencer will call them.
    for (const required of ['idle', 'walk', 'windup', 'strike', 'recover', 'hurt', 'death', 'spawn', 'guard']) {
      if (!anim.available.includes(required)) {
        rep.blocker('anim', 'missing-state', `${meta.arch} has no "${required}" state (needed by ${id})`);
      }
    }
    if (meta.idle && !anim.available.includes(meta.idle)) {
      rep.major('anim', 'missing-idle', `${id} asks for idle variant "${meta.idle}" which does not exist`);
    }

    rig.geometry.dispose();
  }
}


// ── A2. bodies inside each other ──────────────────────────────────

/**
 * Thresholds, in litres of shared surface.
 *
 * Calibrated against cases measured on this roster rather than chosen. The two
 * hounds nose to nose on the same file share 2.4 L and it is plainly visible;
 * a killer standing where its corpse lay shared 5-24 L and was the worst thing
 * on the board. At the other end, a hand grazing a cloak hem is tens of
 * millilitres and nobody will ever see it. So half a litre is the line where a
 * player would point at the screen, and 0.15 is where it becomes worth knowing.
 */
const OVERLAP_MAJOR = 0.5;
const OVERLAP_MINOR = 0.15;

/** Cloaks and veils wrap the body on purpose; they are not clipping through it. */
const GARMENT = /cloak|veil/i;

/**
 * Litres of a prop that may be inside the body carrying it, per creature.
 *
 * A RATCHET seeded from what the roster does today, with a little headroom.
 * The worst on the board came down from 8.94L to 2.22L, and the Gravebound
 * Stalker to nothing at all, by taking the fold out of the death, hurt, guard,
 * spawn, windup and strike poses and by rolling the weapon arm OUT as it cocks
 * rather than in. What is left is small fractions of large parts, and squeezing
 * further flattens the poses rather than cleaning them.
 *
 * The Iron Penitent is the stubborn one and the reason is worth writing down:
 * it carries a maul on a long haft, its weight pins its flare near the floor,
 * and its flinch leans the chest back over hips that stay put — so the hip
 * walks into a maul that has not moved. Easing the recoil is what helped.
 * Widening its arms was measured too, and is worth recording as a warning: it
 * had been a clear win against the OLD poses, and once those poses were fixed
 * the same override made both the clip AND the body's width worse. Re-measure
 * an override after changing what it compensates for.
 *
 * Lower one of these after genuinely improving a pose — that is what it is for.
 */
const SELF_CLIP_CEILING = {
  ashstrider: 0.40, bell_warden: 1.15, briar_hound: 0.90, cinder_seer: 0.85,
  gravebound_stalker: 0.15, iron_penitent: 1.95, lantern_wretch: 0.15,
  mire_bulwark: 1.40, oathward_knight: 1.15, rimefen_hound: 0.45,
  sorcerer: 1.00, tollveil_wraith: 0.45,
};

/**
 * Overlap that is known, measured, and NOT fixed — with the reason.
 *
 * These are recorded rather than silenced. Both are bodies genuinely larger than
 * the square they stand on, and both were reduced as far as the spacing caps can
 * go without shrinking a creature into a different creature:
 *
 *   the two hounds       3.10L -> 0.51L   they are dogs, and a dog is longer
 *                                         than it is tall; clearing the rest
 *                                         needs a knight shorter than a pawn
 *   the two rooks        unfixed, ~1.8L   a tower shield beside a maul. Three
 *                                         levers were measured and all cost
 *                                         more than they buy: a width cap tight
 *                                         enough to clear it drops the Bell
 *                                         Warden from the second tallest body
 *                                         to the fourth; carrying the props
 *                                         forward instead of at the side moved
 *                                         1.75L to 1.54L and created a NEW 0.76L
 *                                         between the Penitent and the Warden;
 *                                         and the flare is already at its floor.
 *                                         What is left is the two props' own
 *                                         geometry, which is art, not spacing.
 *
 * Raise one of these only with a measurement and a sentence saying why.
 */
/**
 * How far a landing blow may reach into the body it lands on before it stops
 * reading as a blow and starts reading as two bodies in the same place.
 *
 * Far above the half-litre used for two pieces standing apart, because at the
 * moment of a kill some intersection is the entire point — the previous version
 * of this game resolved contact across up to 3.46 units of empty air and that
 * was the worst thing about its combat. Set from the measured distribution: the
 * deepest matchup on the roster reaches 4.1L at the contact frame, and pulling
 * the bodies further apart to satisfy a tighter number would put the weapon
 * back in the air. This exists to catch a body sinking INTO another, not a
 * weapon arriving on one.
 */
const CONTACT_ALLOWED = 5.0;

const RESIDUAL = {
  'briar_hound|rimefen_hound': 0.7,
  'iron_penitent|mire_bulwark': 2.0,
};

/** The eight ways two occupied squares can sit next to each other. */
const NEIGHBOURS = [
  { name: 'ahead on the file', dx: 0, dz: -1 },
  { name: 'behind on the file', dx: 0, dz: 1 },
  { name: 'beside on the rank', dx: 1, dz: 0 },
  { name: 'diagonal', dx: 1, dz: -1 },
];

function poseBody(b, state, phase, pos, yaw, time = 0.7) {
  b.holder.position.set(pos[0], 0, pos[1]);
  b.holder.rotation.y = yaw;
  b.anim.reset();
  b.anim.play(state, { fade: 0 });
  b.anim.blend = 1;
  b.anim.setPhase(phase);
  for (let i = 0; i < 5; i++) b.anim.update(1 / 60, time, null);
  b.holder.updateMatrixWorld(true);
  b.mesh.updateMatrixWorld(true);
  return voxelise(skinTo(b.mesh, b.rig.geometry, b.xyz), b.rig.geometry);
}


/**
 * Overlap the SEQUENCER causes — two bodies driven together by the turn
 * presentation rather than by standing next to each other.
 *
 * Neither of these can be found by looking at squares, because in both cases a
 * body is somewhere no square is.
 */
function auditSequencedOverlap(rep, bodies, poseBody) {
  // ── castling ──
  // playMove moves the KING first and then walks the rook past it: kingside the
  // king lands on g1 and the rook crosses h1 -> f1 straight through it, and
  // queenside the king lands on c1 and the rook crosses a1 -> d1 through that.
  // The rook's own square is empty; the king's is not.
  const CASTLE_BOW = 1.15;   // must match presentCastle in main.js
  const CASTLES = [
    { name: 'kingside', rookFrom: 3.5, rookTo: 1.5, kingAt: 2.5 },
    { name: 'queenside', rookFrom: -3.5, rookTo: -0.5, kingAt: -1.5 },
  ];
  for (const side of [{ rook: 'mire_bulwark', king: 'oathward_knight' },
    { rook: 'iron_penitent', king: 'bell_warden' }]) {
    const R = bodies.get(side.rook), K = bodies.get(side.king);
    if (!R || !K) continue;
    for (const c of CASTLES) {
      const dur = moveDuration(Math.abs(c.rookTo - c.rookFrom), (GAIT.r || { speed: 1.3 }).speed);
      let worst = 0, at = 0;
      const vk = poseBody(K, 'idle', 0, [c.kingAt, 0], Math.PI);
      for (let i = 0; i <= 12; i++) {
        const k = i / 12;
        const x = c.rookFrom + (c.rookTo - c.rookFrom) * travelProfile(k, dur);
        // The same bow presentCastle walks: out toward the back edge and back.
        const z = 3.5 + Math.pow(Math.sin(Math.PI * k), 0.55) * CASTLE_BOW;
        const vr = poseBody(R, 'walk', (k * 3) % 1, [x, z - 3.5], Math.PI);
        const r = sharedLitres(vr, vk);
        if (r.litres > worst) { worst = r.litres; at = k; }
      }
      rep.note(`castle:${side.rook}/${c.name}`, +worst.toFixed(2));
      if (worst > OVERLAP_MAJOR) {
        rep.major('overlap', 'castle-through-king',
          `${c.name}: the ${side.rook} passes ${worst.toFixed(2)}L through the ${side.king} at ${(at * 100).toFixed(0)}% of its walk`);
      }
    }
  }

  // ── the killing blow ──
  // Some intersection here is CORRECT: a blow that lands is supposed to reach
  // into the body it lands on. What is not correct is two bodies merging, so
  // this is judged against a looser line than two pieces standing apart.
  let worstHit = null;
  for (const [ai, A] of bodies) {
    // A caster never closes — KILL_RITE gives the bishop and the queen a `cast`
    // block and presentKill passes close:false for them, so simulating a melee
    // lunge for one is measuring an attack it does not make. The Tollveil Wraith
    // is the enemy queen and every one of its "merged bodies" was this.
    if (KILL_RITE[ARCH_OF[ai].type] && KILL_RITE[ARCH_OF[ai].type].cast) continue;
    for (const [bi, B] of bodies) {
      if (A === B) continue;
      const stand = Math.max(MELEE_RANGE, A.rig.front + B.rig.front + 0.24);   // matches presentKill
      const gap = stand - LUNGE_LENGTH * (1 - Math.pow(1 - CONTACT_AT, 3));
      const va = poseBody(A, 'strike', CONTACT_AT, [0, 0], Math.PI);
      const vb = poseBody(B, 'hurt', 0.12, [0, -gap], 0);
      const r = sharedLitres(va, vb);
      if (!worstHit || r.litres > worstHit.litres) worstHit = { litres: r.litres, ai, bi, gap };
      if (r.litres > CONTACT_ALLOWED) {
        rep.major('overlap', 'blow-merges-bodies',
          `${ai} striking ${bi}: ${r.litres.toFixed(2)}L overlap at contact, ${gap.toFixed(2)} apart`);
      }
    }
  }
  if (worstHit) {
    rep.note('worstContactOverlap',
      `${worstHit.ai}->${worstHit.bi} ${worstHit.litres.toFixed(2)}L at ${worstHit.gap.toFixed(2)}`);
  }
}

/**
 * Two bodies standing on neighbouring squares, and one body inside itself.
 *
 * White faces -z and black +z, so a pair on the same file meet front to front
 * and a pair of the same colour meet front to back. Both happen constantly.
 */
function auditOverlap(rep) {
  const ids = CREATURE_IDS.filter((id) => ARCH_OF[id]);
  const bodies = new Map();
  for (const id of ids) {
    const meta = ARCH_OF[id];
    // Built the way PieceFactory builds them, cap and all. Measuring the raw
    // builder would be measuring a creature the game never puts on the board.
    let h = meta.height;
    let rig = CREATURES[id]({ height: h });
    const shrink = Math.min(
      MAX_PIECE_WIDTH / Math.max(MAX_PIECE_WIDTH, rig.width),
      MAX_PIECE_DEPTH / Math.max(MAX_PIECE_DEPTH, rig.depth),
    );
    if (shrink < 0.999) {
      h *= shrink;
      rig.geometry.dispose();
      rig = CREATURES[id]({ height: h });
    }
    const mesh = new THREE.SkinnedMesh(rig.geometry, new THREE.MeshBasicMaterial());
    mesh.add(rig.rootBone);
    mesh.bind(rig.skeleton);
    const holder = new THREE.Group();
    holder.add(mesh);
    const anim = new Animator(rig, {
      archetype: meta.arch, weight: meta.weight, height: h, id: 7,
      temperament: temperamentOf(id),
    });
    const groups = boneGroups(rig.geometry, rig.skeleton);
    const vol = new Map();
    for (const [bi, tris] of groups) {
      const bone = rig.skeleton.bones[bi];
      if (bone) vol.set(bone.name, partVolume(rig.geometry, tris) * 1000);
    }
    bodies.set(id, {
      id, rig, mesh, holder, anim, groups, vol,
      xyz: new Float64Array(rig.geometry.attributes.position.count * 3),
      comps: partComponentBoxes(rig.geometry, groups),
    });
  }

  // ── a body inside itself: a prop through the owner carrying it ──
  //
  // This is the one that matters to a player looking at a piece. It is measured
  // as SOLID containment, not surface contact: a part's own primitives, tested
  // against another part's posed vertices. Three cheaper instruments were tried
  // and all three ranked it wrong — vertex count says a hand and a maul are
  // comparable, a whole-part box says the Iron Penitent's maul is four hundred
  // litres because a long diagonal object's box is mostly air, and surface
  // co-location puts a hand resting on a hip above a shield through a chest.
  //
  // Garments are excluded on both sides. A cloak that wraps the hips is the
  // garment working, and with them in the list they ARE the list.
  //
  // The intersection is described by the SMALLER part, because which one is
  // "inside" the other is an artefact of which box you test against, and the
  // smaller one is the intruder.
  for (const [id, b] of bodies) {
    poseBody(b, 'idle', 0, [0, 0], 0);
    const base = new Map();
    for (const p of insideParts(b.mesh, b.rig.geometry, b.rig.skeleton, b.comps, 0.01)) {
      base.set(p.part + '>' + p.inside, p.fraction);
    }
    const arch = ARCH_OF[id].arch;
    // GAIT.leap > 0.4 is the knight alone and both knights are quadrupeds, so
    // the humanoid and spectre leaps are authored and never played.
    const reachable = b.anim.available.filter((st) => !(st === 'leap' && arch !== ARCH.QUADRUPED));
    let worst = 0, at = '', pair = '';
    for (const state of reachable) {
      for (const ph of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
        poseBody(b, state, ph, [0, 0], 0);
        for (const p of insideParts(b.mesh, b.rig.geometry, b.rig.skeleton, b.comps, 0.05)) {
          if (GARMENT.test(p.part) || GARMENT.test(p.inside)) continue;
          const gain = p.fraction - (base.get(p.part + '>' + p.inside) || 0);
          if (gain <= 0.06) continue;
          const buried = gain * Math.min(b.vol.get(p.part) || 0, b.vol.get(p.inside) || 0);
          if (buried > worst) {
            worst = buried;
            at = `${state}@${ph}`;
            pair = (b.vol.get(p.part) <= b.vol.get(p.inside))
              ? `${p.part} in ${p.inside}` : `${p.inside} in ${p.part}`;
          }
        }
      }
    }
    rep.note(`selfClip:${id}`, +worst.toFixed(2));
    const ceiling = SELF_CLIP_CEILING[id];
    if (ceiling !== undefined && worst > ceiling) {
      rep.major('overlap', 'self-clip',
        `${id}: ${worst.toFixed(2)}L of "${pair}" at ${at}, past its recorded ${ceiling}`);
    }
  }

  // ── two bodies on neighbouring squares ──
  let worstPair = null;
  for (const a of ids) {
    for (const c of ids) {
      for (const nb of NEIGHBOURS) {
        const A = bodies.get(a), B = bodies.get(c);
        if (A === B) continue;                       // one mesh cannot pose twice
        const va = poseBody(A, ARCH_OF[a].idle && A.anim.states[ARCH_OF[a].idle] ? ARCH_OF[a].idle : 'idle', 0, [0, 0], Math.PI);
        // facing: an enemy ahead faces back down the file, everything else is
        // the same colour and faces the same way
        const yawB = nb.dz === -1 ? 0 : Math.PI;
        const vb = poseBody(B, ARCH_OF[c].idle && B.anim.states[ARCH_OF[c].idle] ? ARCH_OF[c].idle : 'idle', 0, [nb.dx, nb.dz], yawB);
        const r = sharedLitres(va, vb);
        if (r.litres > (worstPair ? worstPair.litres : 0)) {
          worstPair = { litres: r.litres, a, c, how: nb.name };
        }
        const allowed = RESIDUAL[[a, c].sort().join('|')] || 0;
        if (r.litres > Math.max(OVERLAP_MAJOR, allowed)) {
          rep.major('overlap', 'bodies-intersect',
            `${a} and ${c} ${nb.name}: ${r.litres.toFixed(2)}L of one inside the other`);
        }
      }
    }
  }
  if (worstPair) {
    rep.note('worstNeighbourOverlap',
      `${worstPair.a}/${worstPair.c} ${worstPair.how} ${worstPair.litres.toFixed(2)}L`);
  }

  auditSequencedOverlap(rep, bodies, poseBody);

  for (const [, b] of bodies) b.rig.geometry.dispose();
}

/**
 * Foot skate: during the stance half of a stride the planted foot must stay put
 * in world space. Anything above a few centimetres per second reads as sliding.
 */
function auditFootSkate(rep) {
  for (const id of CREATURE_IDS) {
    const meta = ARCH_OF[id];
    if (!meta || meta.arch === ARCH.SPECTRE) continue;   // it has no feet

    const rig = CREATURES[id]({ height: meta.height });
    const mesh = new THREE.SkinnedMesh(rig.geometry, new THREE.MeshBasicMaterial());
    mesh.add(rig.rootBone);
    mesh.bind(rig.skeleton);
    const holder = new THREE.Group();
    holder.add(mesh);

    const anim = new Animator(rig, {
      archetype: meta.arch, weight: meta.weight, height: meta.height, id: 3,
      temperament: temperamentOf(id),
    });
    anim.play('walk', { fade: 0 });
    anim.blend = 1;

    // Judge stance using the animator's own definition, not a guess from Y:
    // the whole point is that the leg the solver considers planted is planted.
    const last = new Map();
    let worstSkate = 0, worstFoot = '';
    const dt = 1 / 60;
    const speed = 2.4;                       // board units per second

    for (let i = 0; i < 150; i++) {
      holder.position.z += speed * dt;
      holder.updateMatrixWorld(true);
      anim.update(dt, i * dt, holder.position);
      mesh.updateMatrixWorld(true);

      for (const leg of anim._legs) {
        const ph = (anim.gaitPhase + leg.phase) % 1;
        // Ignore the two frames either side of a plant/lift boundary.
        const stance = ph >= 0.30 && ph < 0.70;
        leg.foot.getWorldPosition(_v);
        const prev = last.get(leg.foot.name);
        if (prev && stance && prev.stance && i > 40) {
          const skate = Math.hypot(_v.x - prev.x, _v.z - prev.z) / dt;
          if (skate > worstSkate) { worstSkate = skate; worstFoot = leg.foot.name; }
        }
        last.set(leg.foot.name, { x: _v.x, z: _v.z, stance });
      }
    }

    // Cadence, in gait cycles per second.
    //
    // This used to divide the AUTHORED GAIT.speed by the stride — a speed the
    // game only ever reaches on short moves, because moveDuration caps how long
    // a crossing may take and therefore silently overrides it. A queen really
    // crossing seven tiles ran at 7.0 cycles/s while this reported 2.28 and
    // passed. So sample the real thing: the effective speed at the distances a
    // piece actually moves, through the same duration and stride-warp maths the
    // game uses.
    const gait = GAIT[meta.type] || { speed: 2, leap: 0 };
    rep.note(`stride:${id}`, +anim.stride.toFixed(3));

    // A real move, driven through the same speed profile the game uses, so the
    // numbers below are the ones a player actually sees rather than the ones a
    // constant-velocity treadmill produces. The loop above is a controlled test
    // of the solver; this is a test of the move.
    if (gait.leap <= 0.4) {
      const dist = 5;
      const dur = moveDuration(dist, gait.speed);
      const anim2 = new Animator(rig, {
        archetype: meta.arch, weight: meta.weight, height: meta.height, id: 3,
        temperament: temperamentOf(id),
      });
      anim2.play('walk', { fade: 0 });
      anim2.blend = 1;
      const holder2 = new THREE.Group();
      holder2.add(mesh);
      const steps = Math.max(2, Math.round(dur * 60));
      let peakCadence = 0, prevPh = null;
      for (let i = 0; i <= steps; i++) {
        const k = i / steps;
        holder2.position.z = travelProfile(k, dur) * dist;
        holder2.updateMatrixWorld(true);
        anim2.update(dur / steps, k * dur, holder2.position);
        if (prevPh !== null) {
          let dp = anim2.gaitPhase - prevPh;
          if (dp < 0) dp += 1;
          peakCadence = Math.max(peakCadence, dp / (dur / steps));
        }
        prevPh = anim2.gaitPhase;
      }
      rep.note(`peakCadence:${id}`, +peakCadence.toFixed(2));
      // The cruise of a real move, not its average. This is the number that was
      // reporting 2.28 while a queen ran at 7.0.
      if (peakCadence > 2.4) {
        rep.major('anim', 'peak-cadence',
          `${id}: peaks at ${peakCadence.toFixed(2)} gait cycles/s mid-move`);
      }
    }

    if (gait.leap > 0.4) {
      rep.note(`gait:${id}`, 'leap');   // a bound, not a walk — cadence is moot
    } else {
      let worst = 0, worstAt = 0, worstFpc = Infinity;
      for (const dist of [1, 1.414, 2, 3, 5, 7]) {
        const dur = moveDuration(dist, gait.speed);
        // PEAK speed, not average. travelProfile cruises at 1/(1-r) times the
        // mean, and the legs have to keep up with the cruise, not with the
        // average of a move that starts and ends stopped. Judging the average
        // is how the old check reported 2.28 for a queen really running at 7.0.
        const r = Math.min(0.5, Math.max(0.12, 0.22 / dur));
        const speed = (dist / dur) / (1 - r);
        const cadence = speed / strideAt(anim.stride, speed, anim._stretchMax);
        if (cadence > worst) { worst = cadence; worstAt = dist; }
        worstFpc = Math.min(worstFpc, 60 / cadence);
      }
      rep.note(`cadence:${id}`, +worst.toFixed(2));
      rep.note(`framesPerCycle:${id}`, +worstFpc.toFixed(1));
      // A resting human walks near 1 cycle/s and runs near 1.8. Past 2.2 the
      // legs are covering ground by spinning rather than by striding.
      if (worst > 2.2) {
        rep.major('anim', 'cadence',
          `${id}: ${worst.toFixed(2)} gait cycles/s over ${worstAt} tiles — too frantic`);
      } else if (worst < 0.55) {
        rep.minor('anim', 'cadence', `${id}: ${worst.toFixed(2)} gait cycles/s — sluggish`);
      }
      // Below about twelve frames a stride the walk reads as a strobe however
      // correct its geometry is.
      if (worstFpc < 12) {
        rep.major('anim', 'gait-strobe',
          `${id}: only ${worstFpc.toFixed(1)} frames per gait cycle at 60fps`);
      }
    }

    // Perfect anti-skate is impossible without IK; anything under ~40% of body
    // speed reads as planted at board distance.
    const ratio = worstSkate / speed;
    rep.note(`skate:${id}`, +ratio.toFixed(2));
    if (ratio > 1.6) {
      rep.major('anim', 'foot-skate',
        `${id}: planted "${worstFoot}" slides at ${ratio.toFixed(2)}x body speed`);
    } else if (ratio > 1.0) {
      rep.minor('anim', 'foot-skate',
        `${id}: planted "${worstFoot}" slides at ${ratio.toFixed(2)}x body speed`);
    }
    rig.geometry.dispose();
  }
}

// ── B. gameplay ───────────────────────────────────────────────────

/** The board the engine believes in must equal the board the player can see. */
function auditBoardSync(VF, rep) {
  const { state, Chess } = VF;
  let mismatches = 0;
  const detail = [];
  for (let i = 0; i < 64; i++) {
    const p = state.game.board[i];
    const rig = state.rigs.get(i);
    if (!!p !== !!rig) {
      mismatches++;
      if (detail.length < 6) {
        detail.push(`${Chess.squareName(i)}: engine=${p ? p.color + p.type : 'empty'} view=${rig ? rig.side + rig.type : 'empty'}`);
      }
      continue;
    }
    if (p && (p.type !== rig.type || p.color !== rig.side)) {
      mismatches++;
      if (detail.length < 6) {
        detail.push(`${Chess.squareName(i)}: engine=${p.color}${p.type} view=${rig.side}${rig.type}`);
      }
    }
  }
  if (mismatches) {
    rep.blocker('gameplay', 'board-desync',
      `${mismatches} square(s) disagree between the engine and the scene`, detail);
  }

  // Rigs must also not be orphaned off-board.
  for (const [sq, rig] of state.rigs) {
    if (rig.dead || rig.isCorpse) {
      rep.major('gameplay', 'dead-rig-on-board', `a dead body is still mapped to ${Chess.squareName(sq)}`);
    }
    if (rig.square !== sq) {
      rep.blocker('gameplay', 'rig-square-drift',
        `rig thinks it is on ${Chess.squareName(rig.square)} but is mapped to ${Chess.squareName(sq)}`);
    }
  }
}

/** A body must stand on the square the engine says it is on. */
function auditPlacement(VF, rep) {
  const { state, THREE: T } = VF;
  const TILE = 1;
  let worst = 0, worstAt = null;
  for (const [sq, rig] of state.rigs) {
    const f = sq & 7, r = sq >> 3;
    const wantX = (f - 3.5) * TILE, wantZ = (3.5 - r) * TILE;
    const d = Math.hypot(rig.root.position.x - wantX, rig.root.position.z - wantZ);
    if (d > worst) { worst = d; worstAt = sq; }
    if (Math.abs(rig.root.position.y) > 0.12) {
      rep.major('gameplay', 'floating-piece',
        `piece on ${VF.Chess.squareName(sq)} is at y=${rig.root.position.y.toFixed(3)}`);
    }
  }
  rep.note('worstPlacementDrift', +worst.toFixed(4));
  if (worst > 0.06) {
    rep.major('gameplay', 'placement-drift',
      `a resting piece is ${worst.toFixed(3)} off its tile centre (${VF.Chess.squareName(worstAt)})`);
  }
}

/** Every special move must survive the full presentation path. */
async function auditSpecialMoves(VF, rep) {
  const cases = [
    { name: 'kingside castle', fen: 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1', uci: 'e1g1' },
    { name: 'queenside castle', fen: 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1', uci: 'e1c1' },
    { name: 'en passant', fen: 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', uci: 'e5f6' },
    { name: 'promotion to queen', fen: '8/P6k/8/8/8/8/6K1/8 w - - 0 1', uci: 'a7a8q' },
    { name: 'promotion with capture', fen: '1n6/P6k/8/8/8/8/6K1/8 w - - 0 1', uci: 'a7b8q' },
    { name: 'capture', fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 0 1', uci: 'd8h4' },
  ];

  for (const c of cases) {
    try {
      VF.setFen(c.fen);
      VF.pump(4);
      const before = VF.state.rigs.size;
      await VF.play(c.uci, { suspendAI: true });
      VF.pump(4);
      auditBoardSync(VF, rep);
      if (VF.state.busy) {
        rep.blocker('gameplay', 'stuck-busy', `${c.name}: the turn never released the input lock`);
        VF.state.busy = false;
      }
      rep.note(`special:${c.name}`, `${before} -> ${VF.state.rigs.size}`);
    } catch (err) {
      rep.blocker('gameplay', 'special-move-threw', `${c.name} (${c.uci}) threw: ${err.message}`);
      VF.state.busy = false;
    }
  }
}

/** Undo must restore the exact position, and the scene with it. */
async function auditUndo(VF, rep) {
  VF.setFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const start = VF.Chess.toFEN(VF.state.game);
  await VF.play('e2e4', { suspendAI: true });
  await VF.play('e7e5', { suspendAI: true });
  VF.hud.h.undo?.();
  VF.pump(4);
  const after = VF.Chess.toFEN(VF.state.game);
  if (after !== start) {
    rep.major('gameplay', 'undo-mismatch', `undo did not restore the position`, { start, after });
  }
  auditBoardSync(VF, rep);
}

// ── C. performance and health ─────────────────────────────────────

function auditScene(VF, rep) {
  const info = VF.renderer.info;
  rep.note('drawCalls', info.render.calls);
  rep.note('triangles', info.render.triangles);
  rep.note('geometries', info.memory.geometries);
  rep.note('textures', info.memory.textures);
  rep.note('programs', info.programs?.length ?? 0);

  if (info.memory.geometries > 320) {
    rep.major('perf', 'geometry-count',
      `${info.memory.geometries} geometries resident — something is not being disposed`);
  }
  if (info.memory.textures > 200) {
    rep.major('perf', 'texture-count', `${info.memory.textures} textures resident`);
  }
  if ((info.programs?.length ?? 0) > 40) {
    rep.minor('perf', 'program-count',
      `${info.programs.length} shader programs — check customProgramCacheKey sharing`);
  }

  // Nothing may sit below the causeway or wander off the board.
  let strays = 0;
  for (const rig of VF.factory.rigs) {
    const p = rig.root.position;
    if (Math.abs(p.x) > 6 || Math.abs(p.z) > 6 || p.y < -0.5 || p.y > 4) strays++;
  }
  if (strays) rep.blocker('perf', 'stray-piece', `${strays} piece(s) are outside the board volume`);
}

function auditFrameTime(VF, rep, frames = 120) {
  // Warm up so shader compilation is not measured as frame cost.
  for (let i = 0; i < 10; i++) VF.frameStep(1 / 60);
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) VF.frameStep(1 / 60);
  const ms = (performance.now() - t0) / frames;
  rep.note('msPerFrame', +ms.toFixed(2));
  rep.note('estimatedFps', Math.round(1000 / ms));
  if (ms > 33) {
    rep.major('perf', 'frame-time', `${ms.toFixed(1)}ms per frame (under 30fps)`);
  } else if (ms > 16.7) {
    rep.minor('perf', 'frame-time', `${ms.toFixed(1)}ms per frame (under 60fps)`);
  }
}

function auditAudio(VF, rep) {
  const REQUIRED = [
    'ui_hover', 'ui_click', 'ui_back', 'ui_deny',
    'piece_lift', 'piece_place', 'move_slide', 'move_gallop',
    'capture_slash', 'capture_crush', 'capture_bite', 'capture_arcane', 'capture_swing',
    'bone_crunch', 'blood_splat', 'flesh_tear', 'gore_burst',
    'death_shriek', 'death_gurgle', 'death_collapse', 'soul_rise',
    'check_toll', 'checkmate_bell', 'stalemate_drone', 'promote_ritual',
    'castle_stone', 'enpassant_whisper', 'illegal_move', 'hitstop_thud',
    'ember_crackle', 'wind_gust', 'heartbeat', 'chain_rattle',
    'victory_toll', 'defeat_wail', 'board_ignite', 'bone_settle',
  ];
  const SFX = VF.SFX;
  if (!SFX) { rep.blocker('audio', 'no-sfx', 'the SFX bank is not exposed'); return; }
  const missing = [];
  const warn = console.warn;
  let warned = [];
  console.warn = (...a) => { warned.push(String(a[0])); };
  for (const cue of REQUIRED) {
    warned = [];
    try { SFX.play(cue, { volume: 0 }); } catch (err) {
      rep.blocker('audio', 'cue-threw', `SFX "${cue}" threw: ${err.message}`);
      continue;
    }
    if (warned.some((w) => /unknown|missing/i.test(w))) missing.push(cue);
  }
  console.warn = warn;
  if (missing.length) {
    rep.blocker('audio', 'missing-cue', `${missing.length} cue(s) are not implemented`, missing);
  }
  rep.note('sfxReady', !!SFX.ready);
}

function auditVfx(VF, rep) {
  const vfx = VF.vfx;
  // Fire a lot and confirm the pools hold.
  const before = VF.renderer.info.memory.geometries;
  for (let i = 0; i < 60; i++) {
    _v.set((Math.random() - 0.5) * 6, 0.4, (Math.random() - 0.5) * 6);
    _v2.set(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
    vfx.butcher(_v, _v2, FACTIONS[i & 1], 1.4);
    vfx.plate('fireball', _v, { duration: 0.4 });
    vfx.soulRise(_v);
  }
  for (let i = 0; i < 60; i++) VF.frameStep(1 / 60);
  const after = VF.renderer.info.memory.geometries;
  if (after > before + 4) {
    rep.major('vfx', 'pool-growth',
      `firing 60 kills allocated ${after - before} geometries — the pools are not holding`);
  }
  vfx.clear();
  VF.frameStep(1 / 60);
}

/** Reset must actually reset: no bodies, no blood, no leaked resources. */
function auditReset(VF, rep) {
  const geoBefore = VF.renderer.info.memory.geometries;
  VF.hud.h.restart?.();
  VF.pump(8);
  if (VF.factory.rigs.size !== 32) {
    rep.blocker('gameplay', 'reset-piece-count',
      `after restart there are ${VF.factory.rigs.size} pieces, expected 32`);
  }
  if (VF.factory.corpses.length) {
    rep.major('gameplay', 'reset-corpses', `${VF.factory.corpses.length} corpses survived the restart`);
  }
  if (VF.arena.blood.count !== 0) {
    rep.major('gameplay', 'reset-blood', 'blood stains survived the restart');
  }
  const geoAfter = VF.renderer.info.memory.geometries;
  rep.note('geometryDeltaAcrossReset', geoAfter - geoBefore);
  if (geoAfter > geoBefore + 40) {
    rep.major('perf', 'reset-leak',
      `restart leaked ${geoAfter - geoBefore} geometries`);
  }
}

// ── runner ────────────────────────────────────────────────────────

/**
 * @param {object} VF   the review API on window
 * @param {object} opts { deep: also run the long gameplay passes }
 */
export async function runAudit(VF, opts = {}) {
  const rep = new Report();
  const t0 = performance.now();

  const errors = [];
  const origError = console.error;
  console.error = (...a) => { errors.push(String(a[0])); origError(...a); };

  try {
    auditAnimation(rep);
    auditFootSkate(rep);
    if (opts.overlap !== false) auditOverlap(rep);

    if (VF) {
      auditScene(VF, rep);
      auditBoardSync(VF, rep);
      auditPlacement(VF, rep);
      auditAudio(VF, rep);
      auditVfx(VF, rep);
      auditFrameTime(VF, rep, opts.frames ?? 120);

      if (opts.deep !== false) {
        await auditSpecialMoves(VF, rep);
        await auditUndo(VF, rep);
        auditReset(VF, rep);
      }
    }
  } catch (err) {
    rep.blocker('audit', 'harness-threw', `${err.message}`, (err.stack || '').split('\n').slice(0, 4));
  } finally {
    console.error = origError;
  }

  if (errors.length) {
    rep.blocker('health', 'console-error',
      `${errors.length} console error(s) during the audit`, errors.slice(0, 5));
  }

  rep.note('durationMs', Math.round(performance.now() - t0));
  return {
    counts: rep.counts,
    findings: rep.findings.sort((a, b) => {
      const order = { blocker: 0, major: 1, minor: 2 };
      return order[a.severity] - order[b.severity];
    }),
    stats: rep.stats,
  };
}
