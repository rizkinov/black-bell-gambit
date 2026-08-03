/**
 * Rig conformance checks. Runs in plain Node — geometry and skeleton work needs
 * no WebGL context, so every creature can be validated without a browser.
 *
 *   node tests/rig.mjs
 */
import * as THREE from '../vendor/three.module.js';
import { RigBuilder, HUMANOID, QUADRUPED, SPECTRE } from '../src/gfx/rig.js';
import { CREATURES } from '../src/gfx/characters/index.js';
import { ROSTER, PIECE_ORDER } from '../src/data/manifest.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`PASS  ${label}`); }
  else { fail++; console.log(`FAIL  ${label}${extra ? `  ${extra}` : ''}`); }
};

// ── the builder itself ────────────────────────────────────────────
{
  const b = new RigBuilder(HUMANOID);
  b.box('chest', { size: [0.3, 0.3, 0.2], color: 0x884422 });
  b.box('head', { size: [0.14, 0.14, 0.14], color: 0x224488, emissive: 0xff0000 });
  b.socket('weaponR', 'handR', { pos: [0, -0.02, 0.05] });
  const r = b.build({ height: 1.5 });

  ok(r.geometry.attributes.position.count > 0, 'builder emits geometry');
  ok(!!r.geometry.attributes.skinIndex && !!r.geometry.attributes.skinWeight, 'geometry is skinned');
  ok(!!r.geometry.attributes.aEmissive, 'geometry carries the emissive channel');
  ok(!!r.geometry.attributes.color, 'geometry carries vertex colours');
  ok(r.geometry.index !== null, 'geometry is indexed');

  const bb = r.geometry.boundingBox;
  ok(Math.abs(bb.max.y - bb.min.y - 1.5) < 1e-4, 'height normalises exactly', `got ${(bb.max.y - bb.min.y).toFixed(4)}`);
  ok(Math.abs(bb.min.y) < 1e-4, 'ground contact sits at y = 0', `got ${bb.min.y.toFixed(4)}`);
  ok(r.sockets.has('weaponR'), 'sockets are exposed by name');
  ok(r.skeleton.bones.length === HUMANOID.length, 'every bone survives the bake');

  // Skin weights must be exactly 1 on the first influence, 0 elsewhere.
  const sw = r.geometry.attributes.skinWeight.array;
  let weightsOk = true;
  for (let i = 0; i < sw.length; i += 4) {
    if (Math.abs(sw[i] - 1) > 1e-6 || sw[i + 1] || sw[i + 2] || sw[i + 3]) { weightsOk = false; break; }
  }
  ok(weightsOk, 'rigid binding: one influence at full weight');

  // Every skinIndex must address a real bone.
  const si = r.geometry.attributes.skinIndex.array;
  let idxOk = true;
  for (let i = 0; i < si.length; i += 4) {
    if (si[i] >= r.skeleton.bones.length) { idxOk = false; break; }
  }
  ok(idxOk, 'skin indices address real bones');
}

// ── joint propagation ─────────────────────────────────────────────
{
  const b = new RigBuilder(HUMANOID);
  b.box('handR', { size: [0.06, 0.06, 0.06] });
  const r = b.build({ height: 1.6 });
  const mesh = new THREE.SkinnedMesh(r.geometry, new THREE.MeshBasicMaterial());
  mesh.add(r.rootBone);
  mesh.bind(r.skeleton);
  mesh.updateMatrixWorld(true);

  const hand = r.bones.get('handR');
  const before = hand.getWorldPosition(new THREE.Vector3()).clone();
  r.bones.get('shoulderR').rotation.x = 1.2;
  mesh.updateMatrixWorld(true);
  const after = hand.getWorldPosition(new THREE.Vector3());
  ok(before.distanceTo(after) > 0.1, 'shoulder rotation propagates through elbow to hand',
    `moved ${before.distanceTo(after).toFixed(3)}`);
}

// ── skeleton archetypes ───────────────────────────────────────────
for (const [name, spec] of [['HUMANOID', HUMANOID], ['QUADRUPED', QUADRUPED], ['SPECTRE', SPECTRE]]) {
  const names = new Set(spec.map((s) => s[0]));
  ok(spec[0][0] === 'root' && spec[0][1] === null, `${name}: starts at a parentless root`);
  ok(spec[1][0] === 'motion' && spec[1][1] === 'root', `${name}: root -> motion is preserved`);
  ok(spec.every(([, p]) => p === null || names.has(p)), `${name}: every parent exists`);
  ok(names.size === spec.length, `${name}: no duplicate bone names`);
}

// ── every roster creature ─────────────────────────────────────────
const REQUIRED_SOCKETS = ['weapon', 'contact', 'vfx', 'eye'];
const seen = new Set();
for (const factionId of Object.keys(ROSTER)) {
  for (const type of PIECE_ORDER) {
    const def = ROSTER[factionId][type];
    const id = def.sprite;
    if (seen.has(id)) continue;
    seen.add(id);

    const make = CREATURES[id];
    if (!make) { ok(false, `creature "${id}" has a builder`); continue; }

    let r;
    try {
      r = make({ height: def.height });
    } catch (err) {
      ok(false, `creature "${id}" builds`, err.message);
      continue;
    }

    const bb = r.geometry.boundingBox;
    const h = bb.max.y - bb.min.y;
    const w = bb.max.x - bb.min.x;
    ok(Math.abs(h - def.height) < 1e-3, `${id}: height matches the roster`, `got ${h.toFixed(3)} want ${def.height}`);
    ok(Math.abs(bb.min.y) < 1e-3, `${id}: stands on y = 0`, `got ${bb.min.y.toFixed(4)}`);
    ok(w > 0.12 && w < def.height * 2.4, `${id}: plausible width`, `got ${w.toFixed(3)}`);
    ok(r.triangles > 90 && r.triangles < 6000, `${id}: triangle budget`, `got ${r.triangles}`);
    for (const s of REQUIRED_SOCKETS) {
      ok(r.sockets.has(s), `${id}: socket "${s}"`);
    }
    // colour identity actually varies — a single flat colour means a lazy build
    const col = r.geometry.attributes.color.array;
    const uniq = new Set();
    for (let i = 0; i < col.length; i += 3) {
      uniq.add(`${col[i].toFixed(3)},${col[i + 1].toFixed(3)},${col[i + 2].toFixed(3)}`);
      if (uniq.size > 4) break;
    }
    ok(uniq.size >= 4, `${id}: uses at least 4 distinct colours`, `got ${uniq.size}`);

    const emi = r.geometry.attributes.aEmissive.array;
    let glow = 0;
    for (let i = 0; i < emi.length; i++) if (emi[i] > 0.01) { glow++; }
    ok(glow > 0, `${id}: something on it glows`);
  }
}

console.log(`\n${fail === 0 ? 'ALL GREEN' : 'FAILURES'}  —  ${pass}/${pass + fail} checks passed`);
process.exit(fail === 0 ? 0 : 1);
