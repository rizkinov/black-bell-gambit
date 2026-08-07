import * as THREE from '../../vendor/three.module.js';

/**
 * Procedural creature rigs for Black Bell.
 *
 * Per `build-game-monster-system`: +Y up, +Z forward, metres, ground-contact
 * root, and a `root -> motion -> body` chain shared by every monster. Parts are
 * authored in a bone's local space, baked into bind space, and rigidly skinned,
 * so one creature is ONE draw call while still articulating at every joint.
 *
 * Authoring units are normalised: build everything as if the creature were
 * exactly 1.0 tall, then `build({ height })` scales it once at the boundary.
 */

// ── skeletons ─────────────────────────────────────────────────────
// [name, parent, x, y, z] in normalised units, rest pose.

export const HUMANOID = [
  ['root', null, 0, 0, 0],
  ['motion', 'root', 0, 0, 0],
  ['hips', 'motion', 0, 0.48, 0],
  ['spine', 'hips', 0, 0.09, 0],
  ['chest', 'spine', 0, 0.10, 0],
  ['neck', 'chest', 0, 0.09, 0],
  ['head', 'neck', 0, 0.06, 0],
  ['shoulderL', 'chest', 0.115, 0.075, 0],
  ['elbowL', 'shoulderL', 0, -0.16, 0],
  ['handL', 'elbowL', 0, -0.15, 0],
  ['shoulderR', 'chest', -0.115, 0.075, 0],
  ['elbowR', 'shoulderR', 0, -0.16, 0],
  ['handR', 'elbowR', 0, -0.15, 0],
  ['hipL', 'hips', 0.062, -0.03, 0],
  ['kneeL', 'hipL', 0, -0.23, 0],
  ['footL', 'kneeL', 0, -0.20, 0],
  ['hipR', 'hips', -0.062, -0.03, 0],
  ['kneeR', 'hipR', 0, -0.23, 0],
  ['footR', 'kneeR', 0, -0.20, 0],
  ['cloak', 'chest', 0, 0.03, -0.07],
  ['cloakLow', 'cloak', 0, -0.22, -0.02],
];

export const QUADRUPED = [
  ['root', null, 0, 0, 0],
  ['motion', 'root', 0, 0, 0],
  ['hips', 'motion', 0, 0.60, -0.22],
  ['spine', 'hips', 0, 0.02, 0.22],
  ['chest', 'spine', 0, 0.03, 0.22],
  ['neck', 'chest', 0, 0.07, 0.13],
  ['head', 'neck', 0, 0.03, 0.14],
  ['shoulderL', 'chest', 0.105, -0.06, 0.02],
  ['elbowL', 'shoulderL', 0, -0.23, 0],
  ['footL', 'elbowL', 0, -0.23, 0.03],
  ['shoulderR', 'chest', -0.105, -0.06, 0.02],
  ['elbowR', 'shoulderR', 0, -0.23, 0],
  ['footR', 'elbowR', 0, -0.23, 0.03],
  ['hipL', 'hips', 0.11, -0.05, -0.02],
  ['kneeL', 'hipL', 0, -0.22, -0.04],
  ['pawL', 'kneeL', 0, -0.22, 0.06],
  ['hipR', 'hips', -0.11, -0.05, -0.02],
  ['kneeR', 'hipR', 0, -0.22, -0.04],
  ['pawR', 'kneeR', 0, -0.22, 0.06],
  ['tail1', 'hips', 0, 0.03, -0.13],
  ['tail2', 'tail1', 0, 0, -0.13],
  ['tail3', 'tail2', 0, 0, -0.11],
];

/** A drifting body with no legs — wraiths, and anything that hovers. */
export const SPECTRE = [
  ['root', null, 0, 0, 0],
  ['motion', 'root', 0, 0, 0],
  ['hips', 'motion', 0, 0.50, 0],
  ['spine', 'hips', 0, 0.09, 0],
  ['chest', 'spine', 0, 0.10, 0],
  ['neck', 'chest', 0, 0.09, 0],
  ['head', 'neck', 0, 0.06, 0],
  ['shoulderL', 'chest', 0.115, 0.07, 0],
  ['elbowL', 'shoulderL', 0, -0.16, 0],
  ['handL', 'elbowL', 0, -0.15, 0],
  ['shoulderR', 'chest', -0.115, 0.07, 0],
  ['elbowR', 'shoulderR', 0, -0.16, 0],
  ['handR', 'elbowR', 0, -0.15, 0],
  ['tail1', 'hips', 0, -0.10, 0],
  ['tail2', 'tail1', 0, -0.16, 0],
  ['tail3', 'tail2', 0, -0.16, 0],
  ['cloak', 'chest', 0, 0.03, -0.06],
  ['cloakLow', 'cloak', 0, -0.24, -0.02],
];

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _col = new THREE.Color();

function toLinear(hex) {
  _col.setHex(hex, THREE.SRGBColorSpace);
  return [_col.r, _col.g, _col.b];
}

/** Minimal indexed merge — avoids pulling in three/examples. */
function mergeGeoms(list) {
  let vCount = 0, iCount = 0;
  for (const g of list) {
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const emi = new Float32Array(vCount * 3);
  const si = new Uint16Array(vCount * 4);
  const sw = new Float32Array(vCount * 4);
  const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);

  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal;
    const c = g.attributes.color, e = g.attributes.aEmissive;
    const a = g.attributes.skinIndex, b = g.attributes.skinWeight;
    const count = p.count;
    pos.set(p.array, vo * 3);
    nor.set(n.array, vo * 3);
    col.set(c.array, vo * 3);
    emi.set(e.array, vo * 3);
    si.set(a.array, vo * 4);
    sw.set(b.array, vo * 4);
    if (g.index) {
      const src = g.index.array;
      for (let i = 0; i < src.length; i++) idx[io + i] = src[i] + vo;
      io += src.length;
    } else {
      for (let i = 0; i < count; i++) idx[io + i] = vo + i;
      io += count;
    }
    vo += count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('aEmissive', new THREE.BufferAttribute(emi, 3));
  out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/**
 * Composes primitives into a skinned creature.
 *
 * Every add* method takes `bone` (a name from the skeleton spec) plus an options
 * object. Positions and rotations are in that bone's LOCAL space, so a shoulder
 * pauldron authored at the origin follows the shoulder without extra maths.
 */
export class RigBuilder {
  constructor(skeletonSpec, opts = {}) {
    this.spec = skeletonSpec;
    this.parts = [];
    this.sockets = [];
    this.bones = new Map();
    this.boneOrder = [];
    this.defaultColor = opts.color ?? 0x8a8078;

    // Build the bone hierarchy and cache each bone's bind-space matrix.
    const objs = new Map();
    for (const [name, parent, x, y, z] of skeletonSpec) {
      const bone = new THREE.Bone();
      bone.name = name;
      bone.position.set(x, y, z);
      if (parent) {
        const p = objs.get(parent);
        if (!p) throw new Error(`rig: bone "${name}" references unknown parent "${parent}"`);
        p.add(bone);
      }
      objs.set(name, bone);
      this.bones.set(name, bone);
      this.boneOrder.push(bone);
    }
    this.rootBone = objs.get(skeletonSpec[0][0]);
    this.rootBone.updateMatrixWorld(true);
    this._bind = new Map();
    for (const [name, bone] of this.bones) this._bind.set(name, bone.matrixWorld.clone());
  }

  _boneIndex(name) {
    const b = this.bones.get(name);
    if (!b) throw new Error(`rig: unknown bone "${name}"`);
    return this.boneOrder.indexOf(b);
  }

  _push(geo, bone, o) {
    const count = geo.attributes.position.count;

    // local placement inside the bone
    const px = o.x ?? (o.pos ? o.pos[0] : 0);
    const py = o.y ?? (o.pos ? o.pos[1] : 0);
    const pz = o.z ?? (o.pos ? o.pos[2] : 0);
    const rot = o.rot || [0, 0, 0];
    const sc = o.scale;
    _e.set(rot[0], rot[1], rot[2]);
    _q.setFromEuler(_e);
    _v.set(px, py, pz);
    const s = Array.isArray(sc) ? new THREE.Vector3(sc[0], sc[1], sc[2])
      : new THREE.Vector3(sc ?? 1, sc ?? 1, sc ?? 1);
    _m4.compose(_v, _q, s);
    geo.applyMatrix4(_m4);

    // bake into bind space
    geo.applyMatrix4(this._bind.get(bone));
    if (!geo.attributes.normal) geo.computeVertexNormals();

    const rgb = toLinear(o.color ?? this.defaultColor);
    const emi = o.emissive != null ? toLinear(o.emissive) : [0, 0, 0];
    const eScale = o.emissiveIntensity ?? 1;
    const col = new Float32Array(count * 3);
    const em = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      col[i * 3] = rgb[0]; col[i * 3 + 1] = rgb[1]; col[i * 3 + 2] = rgb[2];
      em[i * 3] = emi[0] * eScale; em[i * 3 + 1] = emi[1] * eScale; em[i * 3 + 2] = emi[2] * eScale;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aEmissive', new THREE.BufferAttribute(em, 3));

    const bi = this._boneIndex(bone);
    const si = new Uint16Array(count * 4);
    const sw = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) { si[i * 4] = bi; sw[i * 4] = 1; }
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));

    this.parts.push(geo);
    return this;
  }

  // ── primitives ──────────────────────────────────────────────────

  /** Rectangular volume. `size: [w, h, d]`. */
  box(bone, o = {}) {
    const [w, h, d] = o.size || [0.1, 0.1, 0.1];
    return this._push(new THREE.BoxGeometry(w, h, d), bone, o);
  }

  /** Tapered volume: a cylinder with few sides reads as carved stone or plate. */
  cyl(bone, o = {}) {
    const g = new THREE.CylinderGeometry(
      o.rt ?? 0.05, o.rb ?? 0.05, o.h ?? 0.2, o.seg ?? 6, 1, o.open ?? false,
    );
    return this._push(g, bone, o);
  }

  /** Four-sided tapered prism — limbs, blades, spires. */
  prism(bone, o = {}) {
    const g = new THREE.CylinderGeometry(
      (o.rt ?? 0.05) * Math.SQRT2, (o.rb ?? 0.06) * Math.SQRT2, o.h ?? 0.2, 4, 1, false,
    );
    g.rotateY(Math.PI / 4);
    return this._push(g, bone, o);
  }

  sphere(bone, o = {}) {
    const g = new THREE.SphereGeometry(o.r ?? 0.06, o.seg ?? 8, o.rings ?? 6);
    return this._push(g, bone, o);
  }

  cone(bone, o = {}) {
    const g = new THREE.ConeGeometry(o.r ?? 0.05, o.h ?? 0.12, o.seg ?? 6);
    return this._push(g, bone, o);
  }

  torus(bone, o = {}) {
    const g = new THREE.TorusGeometry(o.r ?? 0.08, o.tube ?? 0.015, o.seg ?? 5, o.tubeSeg ?? 10);
    return this._push(g, bone, o);
  }

  /** Thin slab: armour plates, shields, cloth panels, tomb lids. */
  plate(bone, o = {}) {
    const [w, h] = o.size || [0.14, 0.18];
    return this._push(new THREE.BoxGeometry(w, h, o.thick ?? 0.018), bone, o);
  }

  /** A blade: tapered, edged, with an optional fuller ridge. */
  blade(bone, o = {}) {
    const len = o.len ?? 0.34, w = o.w ?? 0.045, t = o.thick ?? 0.014;
    const g = new THREE.CylinderGeometry(w * 0.18, w, len, 4, 1);
    g.rotateY(Math.PI / 4);
    g.scale(1, 1, t / w);
    g.translate(0, len * 0.5, 0);
    return this._push(g, bone, o);
  }

  /** A curved horn / claw / hook. */
  horn(bone, o = {}) {
    const len = o.len ?? 0.12, r = o.r ?? 0.02, seg = o.segs ?? 4;
    const curve = o.curve ?? 0.9;
    const parts = [];
    for (let i = 0; i < seg; i++) {
      const t0 = i / seg, t1 = (i + 1) / seg;
      const s = new THREE.CylinderGeometry(r * (1 - t1), r * (1 - t0), len / seg, 5);
      s.translate(0, len * (t0 + t1) * 0.5, 0);
      const bend = new THREE.Matrix4().makeRotationX(curve * t0 * t0);
      s.applyMatrix4(bend);
      parts.push(s);
    }
    const merged = parts.reduce((acc, g) => {
      if (!acc) return g;
      const a = acc.attributes.position.array, b = g.attributes.position.array;
      const combined = new THREE.BufferGeometry();
      const p = new Float32Array(a.length + b.length);
      p.set(a, 0); p.set(b, a.length);
      combined.setAttribute('position', new THREE.BufferAttribute(p, 3));
      const ia = acc.index ? acc.index.array : null;
      const ib = g.index ? g.index.array : null;
      if (ia && ib) {
        const off = acc.attributes.position.count;
        const ix = new Uint16Array(ia.length + ib.length);
        ix.set(ia, 0);
        for (let i = 0; i < ib.length; i++) ix[ia.length + i] = ib[i] + off;
        combined.setIndex(new THREE.BufferAttribute(ix, 1));
      }
      combined.computeVertexNormals();
      acc.dispose(); g.dispose();
      return combined;
    }, null);
    return this._push(merged, bone, o);
  }

  /** Hanging cloth: a tapered panel that the cloak bones can swing. */
  cloth(bone, o = {}) {
    const wTop = o.wTop ?? 0.2, wBot = o.wBot ?? 0.26, h = o.h ?? 0.3;
    const g = new THREE.CylinderGeometry(wBot * 0.5, wTop * 0.5, h, 4, 2, true);
    g.rotateY(Math.PI / 4);
    g.scale(1, 1, (o.thick ?? 0.03) / (wTop * 0.5));
    g.translate(0, -h * 0.5, 0);
    return this._push(g, bone, o);
  }

  /** Run a callback once per side, with the x-axis mirrored. */
  each(fn) {
    fn('L', 1);
    fn('R', -1);
    return this;
  }

  /** Named attachment point — contact origins, VFX, audio, targeting. */
  socket(name, bone, o = {}) {
    this.sockets.push({ name, bone, pos: o.pos || [o.x ?? 0, o.y ?? 0, o.z ?? 0] });
    return this;
  }

  /**
   * Bake. Returns { geometry, skeleton, bones, sockets, height } — the caller
   * owns the material so a whole faction can share one program.
   */
  build(opts = {}) {
    if (!this.parts.length) throw new Error('rig: nothing was built');
    const geo = mergeGeoms(this.parts);
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;

    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const rawH = Math.max(0.0001, bb.max.y - bb.min.y);
    const targetH = opts.height ?? 1;
    const k = targetH / rawH;

    // Normalise: ground contact at y = 0, exact requested height.
    const norm = new THREE.Matrix4().makeTranslation(0, -bb.min.y, 0).premultiply(
      new THREE.Matrix4().makeScale(k, k, k),
    );
    geo.applyMatrix4(norm);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    // Bones move with the geometry so bind poses stay coherent.
    for (const [, bone] of this.bones) {
      bone.position.multiplyScalar(k);
    }
    this.rootBone.position.y -= bb.min.y * k;
    this.rootBone.updateMatrixWorld(true);

    const skeleton = new THREE.Skeleton(this.boneOrder);

    const sockets = new Map();
    for (const s of this.sockets) {
      const holder = new THREE.Object3D();
      holder.name = `socket:${s.name}`;
      holder.position.set(s.pos[0] * k, s.pos[1] * k, s.pos[2] * k);
      this.bones.get(s.bone).add(holder);
      sockets.set(s.name, holder);
    }

    // `bb` aliases geo.boundingBox, which the recompute above already updated
    // to post-normalisation values — read it directly, do not re-apply k.
    return {
      geometry: geo,
      skeleton,
      rootBone: this.rootBone,
      bones: this.bones,
      sockets,
      height: targetH,
      width: geo.boundingBox.max.x - geo.boundingBox.min.x,
      depth: geo.boundingBox.max.z - geo.boundingBox.min.z,
      // How far the body reaches in FRONT of its own origin. A yaw of zero looks
      // down +z, so this is the half that meets whatever it is walking at.
      //
      // Not the same as half the depth, and the difference goes both ways: the
      // Iron Penitent reaches 0.414 forward against a half-depth of 0.309, and a
      // hound's 0.747 half-depth is mostly the tail behind it. Anything spacing
      // two bodies has to use this, not the box.
      front: geo.boundingBox.max.z,
      back: -geo.boundingBox.min.z,
      triangles: geo.index.count / 3,
    };
  }
}

// ── material ──────────────────────────────────────────────────────

const NOISE = /* glsl */`
  float vf_hash3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float vf_noise3(vec3 p){
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000=vf_hash3(i), n100=vf_hash3(i+vec3(1,0,0)), n010=vf_hash3(i+vec3(0,1,0)), n110=vf_hash3(i+vec3(1,1,0));
    float n001=vf_hash3(i+vec3(0,0,1)), n101=vf_hash3(i+vec3(1,0,1)), n011=vf_hash3(i+vec3(0,1,1)), n111=vf_hash3(i+vec3(1,1,1));
    return mix(mix(mix(n000,n100,f.x), mix(n010,n110,f.x), f.y),
               mix(mix(n001,n101,f.x), mix(n011,n111,f.x), f.y), f.z);
  }
  float vf_fbm3(vec3 p){ float a=0.5,s=0.0; for(int i=0;i<3;i++){ s+=a*vf_noise3(p); p*=2.07; a*=0.5; } return s; }
`;

/**
 * Shared creature shader. Handles the faction grade, wounds, the dissolve burn,
 * hit flash, selection rim, and the per-vertex emissive channel.
 */
export function createCreatureMaterial(faction, opts = {}) {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: opts.roughness ?? 0.72,
    metalness: opts.metalness ?? 0.18,
    side: THREE.FrontSide,
  });

  const u = {
    uTime: { value: 0 },
    uSeed: { value: Math.random() * 97 },
    uHeight: { value: opts.height ?? 1 },
    uDissolve: { value: 0 },
    uEmber: { value: new THREE.Color(faction.ember) },
    uHit: { value: 0 },
    uHitColor: { value: new THREE.Color(0xffe8d0) },
    uBlood: { value: 0 },
    uBloodColor: { value: new THREE.Color(faction.blood) },
    uSelect: { value: 0 },
    uSelectColor: { value: new THREE.Color(0xffc07a) },
    uGrim: { value: 0 },
    uRim: { value: 0.22 },
    uRimColor: { value: new THREE.Color(faction.rimLight) },
    uFaction: { value: new THREE.Color(faction.tint) },
    uFactionGrade: { value: opts.grade ?? 0.16 },
    uEmissiveGain: { value: opts.emissiveGain ?? 2.4 },
    uAlbedoLift: { value: opts.albedoLift ?? 1.95 },
  };

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 aEmissive;
        uniform float uHeight;
        varying vec3 vEmi;
        varying float vUp;
        varying vec3 vLocal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vEmi = aEmissive;
        vUp = clamp(position.y / max(0.001, uHeight), 0.0, 1.0);
        vLocal = position;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        ${NOISE}
        uniform float uTime; uniform float uSeed; uniform float uHeight;
        uniform float uDissolve; uniform vec3 uEmber;
        uniform float uHit; uniform vec3 uHitColor;
        uniform float uBlood; uniform vec3 uBloodColor;
        uniform float uSelect; uniform vec3 uSelectColor;
        uniform float uGrim; uniform float uRim; uniform vec3 uRimColor;
        uniform vec3 uFaction; uniform float uFactionGrade;
        uniform float uEmissiveGain; uniform float uAlbedoLift;
        varying vec3 vEmi; varying float vUp; varying vec3 vLocal;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // The causeway is lit dimly on purpose, so creature albedo has to sit
        // higher than a daylight asset would. Lift centrally, not per builder.
        diffuseColor.rgb *= uAlbedoLift;
        // faction grade: pull each host toward one identity without flattening it
        {
          float gl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(diffuseColor.rgb, gl * uFaction * 1.6, uFactionGrade);
        }
        // wounds run downward from wherever the body was opened
        if (uBlood > 0.001) {
          float streak = vf_fbm3(vec3(vLocal.xz * 22.0, vLocal.y * 4.0) + uSeed);
          float runoff = smoothstep(0.72, 0.02, vUp + streak * 0.34 - uBlood * 0.95);
          float wet = clamp(runoff, 0.0, 1.0) * uBlood;
          diffuseColor.rgb = mix(diffuseColor.rgb, uBloodColor, wet * 0.92);
          diffuseColor.rgb += uBloodColor * wet * 0.35;
        }
        if (uGrim > 0.001) {
          float gl2 = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(gl2) * 0.62, uGrim);
        }
        // dissolve: burns upward from the feet, ember-hot at the boundary
        if (uDissolve > 0.0001) {
          float n = vf_fbm3(vLocal * 9.0 + uSeed);
          float d = n + vUp * 0.55 - uDissolve * 1.75;
          if (d < 0.0) discard;
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vEmi * uEmissiveGain;
        if (uDissolve > 0.0001) {
          float n2 = vf_fbm3(vLocal * 9.0 + uSeed);
          float d2 = n2 + vUp * 0.55 - uDissolve * 1.75;
          totalEmissiveRadiance += uEmber * (1.0 - smoothstep(0.0, 0.16, d2)) * 6.0;
        }`)
      .replace('#include <opaque_fragment>', `
        {
          // Real fresnel now that these bodies have normals. Use "normal", not
          // vNormal: flatShading derives the normal in the fragment stage.
          float fres = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0);
          outgoingLight += uRimColor * fres * uRim;
          outgoingLight += uSelectColor * fres * uSelect * (1.2 + 0.5 * sin(uTime * 5.2));
          outgoingLight = mix(outgoingLight, uHitColor * 1.4, uHit * 0.8);
        }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'vf-creature';
  mat.userData.u = u;
  return mat;
}

/** Depth material that agrees with the creature's dissolve, for correct shadows. */
export function createCreatureDepthMaterial(u) {
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  d.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uDissolve: u.uDissolve, uSeed: u.uSeed, uHeight: u.uHeight,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uHeight;
        varying float vUp; varying vec3 vLocal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vUp = clamp(position.y / max(0.001, uHeight), 0.0, 1.0);
        vLocal = position;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        ${NOISE}
        uniform float uDissolve; uniform float uSeed;
        varying float vUp; varying vec3 vLocal;`)
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
        if (uDissolve > 0.0001) {
          float n = vf_fbm3(vLocal * 9.0 + uSeed);
          if (n + vUp * 0.55 - uDissolve * 1.75 < 0.0) discard;
        }`);
  };
  d.customProgramCacheKey = () => 'vf-creature-depth';
  return d;
}
