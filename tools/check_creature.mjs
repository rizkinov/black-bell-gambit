/**
 * Validate one procedural creature against docs/CREATURES.md.
 *
 *   node tools/check_creature.mjs <id> [height]
 *
 * Runs headless — geometry and skeleton work needs no WebGL.
 */
import { HUMANOID, QUADRUPED, SPECTRE } from '../src/gfx/rig.js';
import * as THREE from '../vendor/three.module.js';

const id = process.argv[2];
const heightArg = Number(process.argv[3]);
if (!id) {
  console.error('usage: node tools/check_creature.mjs <id> [height]');
  process.exit(2);
}

const REQUIRED_SOCKETS = ['weapon', 'contact', 'vfx', 'eye', 'ground'];
const SKELETONS = { HUMANOID, QUADRUPED, SPECTRE };

let mod;
try {
  mod = await import(`../src/gfx/characters/${id}.js`);
} catch (err) {
  console.error(`FAIL  cannot import src/gfx/characters/${id}.js`);
  console.error(`      ${err.message}`);
  process.exit(1);
}

if (typeof mod.build !== 'function') {
  console.error(`FAIL  ${id}.js must export a function named "build"`);
  process.exit(1);
}

const height = Number.isFinite(heightArg) ? heightArg : 1.5;
let rig;
try {
  rig = mod.build({ height });
} catch (err) {
  console.error(`FAIL  build() threw: ${err.message}`);
  console.error(err.stack.split('\n').slice(1, 4).join('\n'));
  process.exit(1);
}

const problems = [];
const note = (cond, msg) => { if (!cond) problems.push(msg); };
// Names starting with "_" are internal (the placeholder), and are deliberately
// crude — they are exempt from the richness bars, not from the rig contract.
const internal = id.startsWith('_');

const bb = rig.geometry.boundingBox;
const h = bb.max.y - bb.min.y;
const w = bb.max.x - bb.min.x;
const d = bb.max.z - bb.min.z;

note(Math.abs(h - height) < 1e-3, `height is ${h.toFixed(4)}, expected ${height}`);
note(Math.abs(bb.min.y) < 1e-3, `ground contact is ${bb.min.y.toFixed(4)}, expected 0`);
note(w > height * 0.14, `too narrow: width ${w.toFixed(3)} vs height ${height}`);
note(w < height * 2.6, `too wide: width ${w.toFixed(3)} vs height ${height}`);
note(d > height * 0.08, `too flat: depth ${d.toFixed(3)}`);
note(internal || rig.triangles >= 300, `only ${rig.triangles} triangles — under-built (min 300)`);
note(rig.triangles <= 3000, `${rig.triangles} triangles exceeds the 3000 budget`);

for (const s of REQUIRED_SOCKETS) note(rig.sockets.has(s), `missing socket "${s}"`);

const known = Object.entries(SKELETONS).find(([, spec]) => spec.length === rig.skeleton.bones.length
  && spec.every(([n], i) => rig.skeleton.bones[i].name === n));
note(!!known, 'skeleton does not match HUMANOID / QUADRUPED / SPECTRE');

const col = rig.geometry.attributes.color.array;
const uniq = new Set();
for (let i = 0; i < col.length; i += 3) {
  uniq.add(`${col[i].toFixed(3)},${col[i + 1].toFixed(3)},${col[i + 2].toFixed(3)}`);
}
note(internal || uniq.size >= 6, `only ${uniq.size} distinct colours — needs at least 6`);

const emi = rig.geometry.attributes.aEmissive.array;
let glowVerts = 0;
for (let i = 0; i < emi.length; i += 3) {
  if (emi[i] > 0.01 || emi[i + 1] > 0.01 || emi[i + 2] > 0.01) glowVerts++;
}
note(glowVerts > 0, 'nothing on this creature glows — add an emissive element');

// Skinning integrity: rigid, one influence, addressing real bones.
const sw = rig.geometry.attributes.skinWeight.array;
const si = rig.geometry.attributes.skinIndex.array;
let badWeight = 0, badIndex = 0, usedBones = new Set();
for (let i = 0; i < sw.length; i += 4) {
  if (Math.abs(sw[i] - 1) > 1e-5) badWeight++;
  if (si[i] >= rig.skeleton.bones.length) badIndex++;
  usedBones.add(si[i]);
}
note(badWeight === 0, `${badWeight} vertices are not rigidly bound`);
note(badIndex === 0, `${badIndex} vertices reference a bone that does not exist`);
note(usedBones.size >= 5, `geometry only uses ${usedBones.size} bones — it will not articulate`);

// Joints must actually move geometry.
const mesh = new THREE.SkinnedMesh(rig.geometry, new THREE.MeshBasicMaterial());
mesh.add(rig.rootBone);
mesh.bind(rig.skeleton);
mesh.updateMatrixWorld(true);
const probeBone = rig.bones.get('chest') || rig.bones.get('spine');
const before = probeBone.getWorldPosition(new THREE.Vector3()).clone();
rig.bones.get('hips').rotation.x = 0.8;
mesh.updateMatrixWorld(true);
const after = probeBone.getWorldPosition(new THREE.Vector3());
note(before.distanceTo(after) > 0.01, 'hips rotation does not propagate up the spine');

const skelName = known ? known[0] : '?';
console.log(`${id}`);
console.log(`  skeleton   ${skelName} (${rig.skeleton.bones.length} bones, ${usedBones.size} used)`);
console.log(`  size       h ${h.toFixed(3)}  w ${w.toFixed(3)}  d ${d.toFixed(3)}`);
console.log(`  geometry   ${rig.triangles} tris, ${uniq.size} colours, ${glowVerts} glowing verts`);
console.log(`  sockets    ${[...rig.sockets.keys()].join(', ')}`);

if (problems.length) {
  console.log('');
  for (const p of problems) console.log(`  FAIL  ${p}`);
  console.log(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log('\nOK');
