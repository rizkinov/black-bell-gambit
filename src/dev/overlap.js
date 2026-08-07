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
