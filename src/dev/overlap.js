import * as THREE from '../../vendor/three.module.js';

/**
 * Overlap measurement — where bodies stand inside each other, and where a body
 * stands inside itself.
 *
 * WHY NOT BOUNDING BOXES. The obvious test is wrong, and wrong in both
 * directions on this roster's own headline pairs. The Mire Bulwark is 1.067
 * wide and the Bell Warden 1.020, on a 1.0 tile: by boxes they collide by 43mm,
 * and their meshes do not touch at all — a body is that wide only at the
 * shoulders and the box corners are air. The two hounds go the other way: they
 * are 1.49 and 1.34 DEEP, and the box understates what their skulls do to each
 * other because the box is axis-aligned around a body that is mostly tail.
 *
 * So this voxelises the real skinned geometry of both bodies and counts cells
 * that are inside both. Triangles are sampled across their interiors rather
 * than at their vertices, because these meshes are chunky and low-poly: a large
 * flat slab has very few vertices and would fall between cells.
 *
 * WHY VOLUME AND NOT DEPTH. A signed penetration depth does not exist for an
 * open shell, and 43 of the clusters on this roster are open shells — a cloak,
 * an apron, a veil. Volume is defined for all of them and is what a player
 * actually sees: a litre of one body inside another is a hole, a millilitre is
 * a seam.
 */

/** Voxel edge, in world units. 3cm on a body 0.9-1.9 tall. */
const CELL = 0.03;
const CELL_L = CELL * CELL * CELL * 1000;    // litres per cell

/**
 * A body is allowed to touch itself where it is jointed. Bones that are
 * parent and child share space at the joint by construction, and a shoulder
 * pauldron is authored to sit on the upper arm. Only pairs further apart than
 * this in the skeleton count.
 */
function related(a, b, depth = 2) {
  let x = a;
  for (let i = 0; i <= depth && x; i++, x = x.parent) if (x === b) return true;
  let y = b;
  for (let i = 0; i <= depth && y; i++, y = y.parent) if (y === a) return true;
  return false;
}

/** World-space skinned vertex positions for a posed SkinnedMesh. */
export function skinTo(mesh, geo, out) {
  const pa = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pa.count; i++) {
    v.fromBufferAttribute(pa, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
  }
  return out;
}

/** Occupied voxel keys for a triangle range, sampling triangle interiors. */
function fill(set, xyz, idx, from, to) {
  for (let t = from; t < to; t += 3) {
    const a = idx.getX(t) * 3, b = idx.getX(t + 1) * 3, c = idx.getX(t + 2) * 3;
    const ax = xyz[a], ay = xyz[a + 1], az = xyz[a + 2];
    const bx = xyz[b], by = xyz[b + 1], bz = xyz[b + 2];
    const cx = xyz[c], cy = xyz[c + 1], cz = xyz[c + 2];
    const e1 = Math.hypot(bx - ax, by - ay, bz - az);
    const e2 = Math.hypot(cx - ax, cy - ay, cz - az);
    const n = Math.min(10, Math.max(1, Math.ceil(Math.max(e1, e2) / CELL)));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const u = i / n, w = j / n, k = 1 - u - w;
        set.add(
          Math.round((ax * k + bx * u + cx * w) / CELL) + ',' +
          Math.round((ay * k + by * u + cy * w) / CELL) + ',' +
          Math.round((az * k + bz * u + cz * w) / CELL));
      }
    }
  }
}

export function voxelise(xyz, geo) {
  const set = new Set();
  fill(set, xyz, geo.index, 0, geo.index.count);
  return set;
}

/** Litres shared between two occupancy sets. */
export function sharedLitres(a, b) {
  const small = a.size < b.size ? a : b;
  const big = a.size < b.size ? b : a;
  let n = 0;
  for (const k of small) if (big.has(k)) n++;
  return { litres: n * CELL_L, cells: n, fraction: n / Math.max(1, small.size) };
}

/**
 * Triangle ranges per bone. Skinning here is rigid — rig.js writes one bone per
 * vertex at weight 1 — so a triangle whose three vertices agree belongs wholly
 * to that bone, and the few that straddle a seam are simply skipped.
 */
export function boneGroups(geo, skeleton) {
  const si = geo.attributes.skinIndex;
  const idx = geo.index;
  const groups = new Map();
  for (let t = 0; t < idx.count; t += 3) {
    const b0 = si.getX(idx.getX(t));
    if (b0 !== si.getX(idx.getX(t + 1)) || b0 !== si.getX(idx.getX(t + 2))) continue;
    let g = groups.get(b0);
    if (!g) { g = []; groups.set(b0, g); }
    g.push(t);
  }
  return groups;
}

/** Litres of a body inside itself, ignoring joints and anything authored to touch. */
export function selfOverlap(mesh, geo, skeleton, groups, baseline) {
  const xyz = new Float64Array(geo.attributes.position.count * 3);
  skinTo(mesh, geo, xyz);
  const sets = new Map();
  for (const [bone, tris] of groups) {
    const s = new Set();
    for (const t of tris) fill(s, xyz, geo.index, t, t + 3);
    sets.set(bone, s);
  }
  let worst = 0, worstPair = '';
  let total = 0;
  const keys = [...sets.keys()];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const A = skeleton.bones[keys[i]], B = skeleton.bones[keys[j]];
      if (!A || !B || related(A, B)) continue;
      const r = sharedLitres(sets.get(keys[i]), sets.get(keys[j]));
      if (r.cells === 0) continue;
      const pair = A.name + '/' + B.name;
      // Subtract what the body does at rest: a hand resting on a hip is how the
      // creature was authored, not a defect. The baseline alone is not enough —
      // it removes under a fifth of the raw hits — but with it the remainder is
      // motion the animator introduced, which is the thing under review.
      const base = baseline ? (baseline.get(pair) || 0) : 0;
      const excess = Math.max(0, r.litres - base);
      total += excess;
      if (excess > worst) { worst = excess; worstPair = pair; }
    }
  }
  return { worst, worstPair, total, sets };
}

/** The same, but returning every pair's litres — used to build the rest baseline. */
export function selfBaseline(mesh, geo, skeleton, groups) {
  const xyz = new Float64Array(geo.attributes.position.count * 3);
  skinTo(mesh, geo, xyz);
  const sets = new Map();
  for (const [bone, tris] of groups) {
    const s = new Set();
    for (const t of tris) fill(s, xyz, geo.index, t, t + 3);
    sets.set(bone, s);
  }
  const out = new Map();
  const keys = [...sets.keys()];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const A = skeleton.bones[keys[i]], B = skeleton.bones[keys[j]];
      if (!A || !B || related(A, B)) continue;
      const r = sharedLitres(sets.get(keys[i]), sets.get(keys[j]));
      if (r.cells) out.set(A.name + '/' + B.name, r.litres);
    }
  }
  return out;
}

export { CELL };

/**
 * Is this part INSIDE that part?
 *
 * Surface co-location — the voxel test above — answers "do these two surfaces
 * share space", which is the right question for two separate bodies and the
 * wrong one for a body against itself, where a hand resting on a hip is
 * authored contact and scores highly.
 *
 * The question that actually matters for a prop clipping its own owner is
 * whether the prop's solid is inside the body's solid. These parts are blocky
 * and each is rigidly bound to one bone, so a part's own bone-local axis-aligned
 * box is a tight fit for it — far tighter than a world-space box, because the
 * box turns with the limb. So: build each part's box in ITS OWN bone space once,
 * at bind time, then transform the other part's posed vertices into that space
 * and count how many land inside.
 *
 * The answer is a FRACTION of a part's own vertices, which is readable without
 * knowing anything about the creature: "38% of the staff head is inside the
 * pelvis" needs no threshold to be understood.
 */
/**
 * The same, but split into the primitives a part is actually made of.
 *
 * One box around a whole part is mostly air whenever the part is long and
 * diagonal — a staff, a maul, a spear — and testing containment against that
 * box reports the air as solid. The builders compose each part from separate
 * primitives, and separate primitives share no vertices, so the connected
 * components of a bone's triangles ARE those primitives. A box each, and the
 * air goes away.
 */
export function partComponentBoxes(geo, groups) {
  const pa = geo.attributes.position, idx = geo.index;
  const out = new Map();
  for (const [bone, tris] of groups) {
    // union-find over vertex indices touched by this bone
    const parent = new Map();
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const link = (x, y) => { x = find(x); y = find(y); if (x !== y) parent.set(x, y); };
    for (const t of tris) {
      for (let k = 0; k < 3; k++) { const v = idx.getX(t + k); if (!parent.has(v)) parent.set(v, v); }
      link(idx.getX(t), idx.getX(t + 1));
      link(idx.getX(t + 1), idx.getX(t + 2));
    }
    const comps = new Map();
    const v = new THREE.Vector3();
    for (const vi of parent.keys()) {
      const r = find(vi);
      let c = comps.get(r);
      if (!c) { c = { box: new THREE.Box3(), verts: [] }; comps.set(r, c); }
      v.fromBufferAttribute(pa, vi);
      c.box.expandByPoint(v);
      c.verts.push(vi);
    }
    out.set(bone, [...comps.values()]);
  }
  return out;
}

/**
 * For every unrelated pair of parts, the largest fraction of one that lies
 * inside the other — tested against the other's PRIMITIVES, not its outline.
 */
export function insideParts(mesh, geo, skeleton, comps, minFraction = 0.08) {
  const pa = geo.attributes.position;
  const posed = new Float64Array(pa.count * 3);
  skinTo(mesh, geo, posed);
  const out = [];
  const keys = [...comps.keys()];
  for (const bi of keys) {
    const bone = skeleton.bones[bi];
    if (!bone) continue;
    _inv.copy(bone.matrixWorld).multiply(skeleton.boneInverses[bi]).invert();
    const boxes = comps.get(bi);
    for (const oi of keys) {
      if (oi === bi) continue;
      const other = skeleton.bones[oi];
      if (!other || related(bone, other)) continue;
      let total = 0, inside = 0;
      for (const c of comps.get(oi)) {
        for (const vi of c.verts) {
          total++;
          _p.set(posed[vi * 3], posed[vi * 3 + 1], posed[vi * 3 + 2]).applyMatrix4(_inv);
          for (const b of boxes) if (b.box.containsPoint(_p)) { inside++; break; }
        }
      }
      const f = inside / Math.max(1, total);
      if (f >= minFraction) out.push({ part: other.name, inside: bone.name, fraction: +f.toFixed(3) });
    }
  }
  return out.sort((a, b) => b.fraction - a.fraction);
}

export function partBoxes(geo, groups) {
  const pa = geo.attributes.position;
  const boxes = new Map();
  for (const [bone, tris] of groups) {
    const idx = geo.index;
    const b = new THREE.Box3();
    const v = new THREE.Vector3();
    const seen = new Set();
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const vi = idx.getX(t + k);
        if (seen.has(vi)) continue;
        seen.add(vi);
        v.fromBufferAttribute(pa, vi);
        b.expandByPoint(v);
      }
    }
    boxes.set(bone, { box: b, verts: [...seen] });
  }
  return boxes;
}

const _p = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/**
 * For every unrelated pair of parts, the largest fraction of one that is inside
 * the other's box. `bindInv` is each bone's inverse bind matrix, which takes a
 * world point back into the space the box was measured in.
 */
export function insidePairs(mesh, geo, skeleton, groups, boxes, minFraction = 0.10) {
  const pa = geo.attributes.position;
  const posed = new Float64Array(pa.count * 3);
  skinTo(mesh, geo, posed);
  const out = [];
  const keys = [...boxes.keys()];
  for (const bi of keys) {
    const bone = skeleton.bones[bi];
    if (!bone) continue;
    // world -> this bone's bind space
    _inv.copy(bone.matrixWorld).multiply(skeleton.boneInverses[bi]).invert();
    const { box } = boxes.get(bi);
    for (const oi of keys) {
      if (oi === bi) continue;
      const other = skeleton.bones[oi];
      if (!other || related(bone, other)) continue;
      const verts = boxes.get(oi).verts;
      let inside = 0;
      for (const vi of verts) {
        _p.set(posed[vi * 3], posed[vi * 3 + 1], posed[vi * 3 + 2]).applyMatrix4(_inv);
        if (box.containsPoint(_p)) inside++;
      }
      const f = inside / Math.max(1, verts.length);
      if (f >= minFraction) {
        out.push({ part: other.name, inside: bone.name, fraction: +f.toFixed(3), verts: verts.length });
      }
    }
  }
  return out.sort((a, b) => b.fraction - a.fraction);
}

/**
 * The true volume of a part, by the divergence theorem.
 *
 * Every part here is a closed box or a small cluster of them, so the signed
 * tetrahedron sum is exact. This matters because the two cheap stand-ins are
 * both badly wrong on this roster: a part's VERTEX COUNT says a hand and a maul
 * are comparable, and a part's AXIS-ALIGNED BOX says the Iron Penitent's maul
 * is four hundred litres, because the box of a long diagonal object is mostly
 * air. Ranking clips by anything other than real volume puts a hand inside a
 * hand above a shield inside a torso.
 */
export function partVolume(geo, tris) {
  const pa = geo.attributes.position, idx = geo.index;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let v6 = 0;
  for (const t of tris) {
    a.fromBufferAttribute(pa, idx.getX(t));
    b.fromBufferAttribute(pa, idx.getX(t + 1));
    c.fromBufferAttribute(pa, idx.getX(t + 2));
    v6 += a.x * (b.y * c.z - b.z * c.y)
        + a.y * (b.z * c.x - b.x * c.z)
        + a.z * (b.x * c.y - b.y * c.x);
  }
  return Math.abs(v6) / 6;
}
