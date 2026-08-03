/**
 * Shared creature dressing.
 *
 * Every helper takes the RigBuilder and a palette, and adds geometry to named
 * bones. Builders compose these and then add whatever makes their creature
 * itself. Nothing here places a socket — the creature owns its own contract.
 *
 * All measurements are in normalised units where the finished creature is 1.0
 * tall, so a helper reads the same on a wretch and on a warden.
 */

const TAU = Math.PI * 2;

/** Slight per-part jitter, seeded by name so a rebuild is identical. */
export function wobble(seed, amt = 1) {
  const x = Math.sin(seed * 127.1) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 2 * amt;
}

// ── torso ─────────────────────────────────────────────────────────

/**
 * Chest, abdomen and pelvis as tapered volumes.
 * `o.build`: 'lean' | 'normal' | 'heavy' changes mass, not proportions.
 */
export function torso(b, P, o = {}) {
  const build = o.build || 'normal';
  const k = build === 'heavy' ? 1.14 : build === 'lean' ? 0.80 : 1;
  const chest = o.chest ?? P.bands.chest;
  const waist = o.waist ?? P.bands.waist;

  b.prism('chest', {
    rt: 0.092 * k, rb: 0.070 * k, h: 0.135, y: 0.008,
    color: chest, scale: [1, 1, o.depth ?? 0.62],
  });
  b.prism('spine', {
    rt: 0.068 * k, rb: 0.060 * k, h: 0.095, y: 0.015,
    color: o.belly ?? waist, scale: [1, 1, o.depth ?? 0.60],
  });
  b.prism('hips', {
    rt: 0.070 * k, rb: 0.062 * k, h: 0.075, y: -0.008,
    color: waist, scale: [1, 1, 0.70],
  });
  if (o.collar !== false) {
    b.prism('neck', {
      rt: 0.026, rb: 0.040, h: 0.05, y: -0.018,
      color: o.collarColor ?? P.dark, scale: [1, 1, 0.85],
    });
  }
}

/** Plate armour over the chest: a breastplate with a raised central ridge. */
export function breastplate(b, P, o = {}) {
  const c = o.color ?? P.bands.chest;
  const trim = o.trim ?? P.accent;
  const k = o.scale ?? 1;
  b.plate('chest', {
    size: [0.150 * k, 0.140 * k], thick: 0.028, y: 0.008, z: 0.052,
    color: c, rot: [0.06, 0, 0],
  });
  b.prism('chest', { rt: 0.010, rb: 0.019, h: 0.135, y: 0.008, z: 0.066, color: trim, scale: [1, 1, 0.42] });
  b.box('chest', { size: [0.11 * k, 0.012, 0.016], y: 0.068 * k, z: 0.058, color: trim });
  if (o.belt !== false) {
    b.box('hips', { size: [0.152 * k, 0.028, 0.108 * k], y: 0.026, color: o.beltColor ?? P.dark });
    b.box('hips', { size: [0.036, 0.036, 0.018], y: 0.026, z: 0.058 * k, color: trim });
  }
}

// ── head ──────────────────────────────────────────────────────────

/** A closed helm with a lit visor slit. Returns nothing; adds to `head`. */
export function helm(b, P, o = {}) {
  const c = o.color ?? P.bands.crown;
  const trim = o.trim ?? P.accent;
  const glow = o.glow ?? 0x9fd8ff;
  const k = o.scale ?? 1;

  b.prism('head', { rt: 0.030 * k, rb: 0.048 * k, h: 0.088 * k, y: 0.032, color: c, scale: [1, 1, 0.94] });
  b.prism('head', { rt: 0.048 * k, rb: 0.040 * k, h: 0.042 * k, y: -0.014, color: c, scale: [1, 1, 1.0] });
  // visor slit — the only light in the whole head
  b.box('head', {
    size: [0.062 * k, 0.013, 0.014], y: 0.020, z: 0.046 * k,
    color: 0x0a0c10, emissive: glow, emissiveIntensity: o.glowIntensity ?? 1.5,
  });
  if (o.crest) {
    b.cone('head', { r: 0.014 * k, h: 0.072 * k, seg: 4, y: 0.094 * k, color: trim });
  }
  if (o.horns) {
    b.each((side, s) => {
      b.horn('head', {
        len: 0.11 * k, r: 0.017, curve: 1.1,
        x: 0.05 * k * s, y: 0.05, rot: [0, 0, -s * 0.55], color: o.hornColor ?? P.light,
      });
    });
  }
  if (o.jaw !== false) {
    b.box('head', { size: [0.044 * k, 0.016, 0.026], y: -0.014, z: 0.040 * k, color: trim });
  }
}

/** A bare skull. Grim option for anything that lost its face. */
export function skull(b, P, o = {}) {
  const bone = o.color ?? 0xbdae94;
  const k = o.scale ?? 1;
  const glow = o.glow ?? P.accent;
  b.sphere('head', { r: 0.055 * k, seg: 7, rings: 5, y: 0.022, scale: [1, 1.05, 0.95], color: bone });
  b.box('head', { size: [0.058 * k, 0.03, 0.055 * k], y: -0.018, z: 0.018, color: bone });
  b.each((side, s) => {
    b.sphere('head', {
      r: 0.016 * k, seg: 6, rings: 4, x: 0.021 * k * s, y: 0.028, z: 0.042 * k,
      color: 0x07080a, emissive: glow, emissiveIntensity: o.glowIntensity ?? 2.2,
    });
  });
  // a mouth that is mostly gap
  b.box('head', { size: [0.04 * k, 0.012, 0.014], y: -0.012, z: 0.046 * k, color: 0x0b0a09 });
}

/** A hood: cloth over an absence. */
export function hood(b, P, o = {}) {
  const c = o.color ?? P.bands.crown;
  const k = o.scale ?? 1;
  b.prism('head', { rt: 0.03 * k, rb: 0.078 * k, h: 0.115 * k, y: 0.03, color: c, scale: [1, 1, 1.05] });
  b.prism('head', { rt: 0.07 * k, rb: 0.052 * k, h: 0.05, y: -0.02, z: 0.012, color: c, scale: [1, 1, 1.1] });
  // the dark inside the hood, and whatever is looking out of it
  b.box('head', { size: [0.062 * k, 0.05, 0.012], y: 0.012, z: 0.046 * k, color: 0x05060a });
  b.each((side, s) => {
    b.sphere('head', {
      r: 0.011 * k, seg: 5, rings: 4, x: 0.017 * k * s, y: 0.018, z: 0.05 * k,
      color: 0x000000, emissive: o.glow ?? P.accent, emissiveIntensity: o.glowIntensity ?? 3,
    });
  });
}

// ── limbs ─────────────────────────────────────────────────────────

export function arms(b, P, o = {}) {
  const upper = o.upper ?? P.bands.chest;
  const lower = o.lower ?? P.mid;
  const hand = o.hand ?? P.dark;
  const k = o.scale ?? 1;
  b.each((side, s) => {
    b.prism(`shoulder${side}`, { rt: 0.030 * k, rb: 0.024 * k, h: 0.145, y: -0.078, color: upper });
    b.prism(`elbow${side}`, { rt: 0.024 * k, rb: 0.019 * k, h: 0.135, y: -0.072, color: lower });
    b.box(`hand${side}`, { size: [0.034 * k, 0.042, 0.032 * k], y: -0.016, color: hand });
  });
}

/** Angular pauldrons that catch the ember light. */
export function pauldrons(b, P, o = {}) {
  const c = o.color ?? P.bands.chest;
  const trim = o.trim ?? P.accent;
  const k = o.scale ?? 1;
  b.each((side, s) => {
    b.prism(`shoulder${side}`, {
      rt: 0.036 * k, rb: 0.058 * k, h: 0.060 * k, y: 0.010, x: 0.010 * s,
      rot: [0, 0, -s * 0.24], color: c,
    });
    if (o.spike) {
      b.cone(`shoulder${side}`, {
        r: 0.014 * k, h: 0.055 * k, seg: 4, x: 0.046 * k * s, y: 0.028,
        rot: [0, 0, -s * 0.95], color: trim,
      });
    }
    if (o.trimBand !== false) {
      b.torus(`shoulder${side}`, {
        r: 0.044 * k, tube: 0.006, seg: 4, tubeSeg: 8, y: -0.020,
        rot: [Math.PI / 2, 0, 0], color: trim,
      });
    }
  });
}

export function legs(b, P, o = {}) {
  const thigh = o.thigh ?? P.bands.legs;
  const shin = o.shin ?? P.bands.legs;
  const boot = o.boot ?? P.dark;
  const k = o.scale ?? 1;
  b.each((side, s) => {
    b.prism(`hip${side}`, { rt: 0.036 * k, rb: 0.028 * k, h: 0.215, y: -0.108, color: thigh });
    b.prism(`knee${side}`, { rt: 0.027 * k, rb: 0.021 * k, h: 0.185, y: -0.095, color: shin });
    b.box(`foot${side}`, { size: [0.042 * k, 0.030, 0.078 * k], y: 0.012, z: 0.020, color: boot });
    if (o.kneeGuard) {
      b.prism(`knee${side}`, { rt: 0.022, rb: 0.032, h: 0.038, y: -0.006, z: 0.012, color: o.trim ?? P.accent });
    }
  });
}

/** Four legs for the hounds. */
export function quadLegs(b, P, o = {}) {
  const upper = o.upper ?? P.bands.chest;
  const lower = o.lower ?? P.bands.legs;
  const paw = o.paw ?? P.dark;
  const k = o.scale ?? 1;
  b.each((side, s) => {
    // front
    b.prism(`shoulder${side}`, { rt: 0.042 * k, rb: 0.03 * k, h: 0.22, y: -0.11, color: upper });
    b.prism(`elbow${side}`, { rt: 0.026 * k, rb: 0.02 * k, h: 0.21, y: -0.105, color: lower });
    b.box(`foot${side}`, { size: [0.045 * k, 0.03, 0.07 * k], y: 0.012, z: 0.014, color: paw });
    // back
    b.prism(`hip${side}`, { rt: 0.05 * k, rb: 0.032 * k, h: 0.21, y: -0.105, color: upper });
    b.prism(`knee${side}`, { rt: 0.028 * k, rb: 0.021 * k, h: 0.20, y: -0.10, color: lower });
    b.box(`paw${side}`, { size: [0.045 * k, 0.03, 0.07 * k], y: 0.012, z: 0.014, color: paw });
  });
}

/** A hound's body: barrel chest, narrow hips, a long neck. */
export function quadBody(b, P, o = {}) {
  const c = o.color ?? P.bands.chest;
  const belly = o.belly ?? P.bands.waist;
  const k = o.scale ?? 1;
  b.prism('chest', { rt: 0.10 * k, rb: 0.11 * k, h: 0.26, rot: [Math.PI / 2, 0, 0], z: -0.02, color: c, scale: [1, 1, 0.86] });
  b.prism('spine', { rt: 0.095 * k, rb: 0.09 * k, h: 0.24, rot: [Math.PI / 2, 0, 0], color: belly, scale: [1, 1, 0.82] });
  b.prism('hips', { rt: 0.088 * k, rb: 0.096 * k, h: 0.20, rot: [Math.PI / 2, 0, 0], z: 0.02, color: c, scale: [1, 1, 0.9] });
  b.prism('neck', { rt: 0.05 * k, rb: 0.075 * k, h: 0.15, rot: [1.15, 0, 0], z: 0.05, y: 0.01, color: o.neck ?? c });
  if (o.tail !== false) {
    b.prism('tail1', { rt: 0.026, rb: 0.036, h: 0.13, rot: [Math.PI / 2, 0, 0], z: -0.062, color: belly });
    b.prism('tail2', { rt: 0.016, rb: 0.026, h: 0.13, rot: [Math.PI / 2, 0, 0], z: -0.062, color: belly });
    b.prism('tail3', { rt: 0.006, rb: 0.016, h: 0.11, rot: [Math.PI / 2, 0, 0], z: -0.055, color: belly });
  }
}

/** A long jawed head for the hounds. */
export function beastHead(b, P, o = {}) {
  const c = o.color ?? P.bands.crown;
  const glow = o.glow ?? P.accent;
  const k = o.scale ?? 1;
  b.prism('head', { rt: 0.05 * k, rb: 0.058 * k, h: 0.09, rot: [Math.PI / 2, 0, 0], z: 0.02, color: c });
  b.prism('head', { rt: 0.026 * k, rb: 0.046 * k, h: 0.11, rot: [1.42, 0, 0], z: 0.085, y: -0.012, color: c });
  b.box('head', { size: [0.05 * k, 0.02, 0.09 * k], y: -0.03, z: 0.082, color: o.jaw ?? P.dark });
  b.each((side, s) => {
    b.sphere('head', {
      r: 0.013 * k, seg: 5, rings: 4, x: 0.03 * k * s, y: 0.022, z: 0.05,
      color: 0x000000, emissive: glow, emissiveIntensity: o.glowIntensity ?? 3,
    });
    b.cone('head', { r: 0.015 * k, h: 0.05 * k, seg: 4, x: 0.032 * k * s, y: 0.055, rot: [-0.3, 0, -s * 0.3], color: o.ear ?? c });
    // teeth
    for (let i = 0; i < 3; i++) {
      b.cone('head', {
        r: 0.006, h: 0.022, seg: 3, x: 0.018 * k * s, y: -0.028, z: 0.06 + i * 0.022,
        rot: [0, 0, Math.PI], color: 0xd8cbb4,
      });
    }
  });
}

// ── cloth ─────────────────────────────────────────────────────────

export function cloak(b, P, o = {}) {
  const c = o.color ?? P.bands.waist;
  const k = o.scale ?? 1;
  b.cloth('cloak', { wTop: 0.22 * k, wBot: 0.24 * k, h: 0.24, thick: 0.03, color: c });
  b.cloth('cloakLow', { wTop: 0.24 * k, wBot: 0.30 * k, h: 0.26, thick: 0.03, color: o.lower ?? c });
  if (o.tatters !== false) {
    for (let i = 0; i < 5; i++) {
      const x = (i - 2) * 0.048 * k;
      b.box('cloakLow', {
        size: [0.03 * k, 0.06 + Math.abs(wobble(i * 3.7)) * 0.09, 0.02],
        x, y: -0.28, z: -0.01, rot: [0, 0, wobble(i * 7.1, 0.16)], color: o.lower ?? c,
      });
    }
  }
}

/** A tabard hanging down the front — the Oathbound wear these. */
export function tabard(b, P, o = {}) {
  const c = o.color ?? 0x6d2029;
  const trim = o.trim ?? P.accent;
  b.plate('spine', { size: [0.10, 0.20], thick: 0.02, y: -0.01, z: 0.062, color: c });
  b.plate('hips', { size: [0.09, 0.13], thick: 0.02, y: -0.05, z: 0.058, color: c });
  b.cone('hips', { r: 0.045, h: 0.06, seg: 3, y: -0.12, z: 0.058, rot: [0, 0, Math.PI], color: c });
  b.box('spine', { size: [0.03, 0.03, 0.012], y: 0.02, z: 0.075, rot: [0, 0, Math.PI / 4], color: trim });
}

// ── weapons and held things ───────────────────────────────────────

export function sword(b, P, o = {}) {
  const bone = o.bone ?? 'handR';
  const steel = o.steel ?? 0xb9c2cc;
  const gold = o.gold ?? P.accent;
  const grip = o.grip ?? 0x2a211c;
  const len = o.len ?? 0.36;
  const rot = o.rot ?? [0.25, 0, 0];
  b.prism(bone, { rt: 0.011, rb: 0.011, h: 0.085, y: -0.05, rot, color: grip });
  b.box(bone, { size: [0.085, 0.016, 0.022], y: -0.006, rot, color: gold });
  b.sphere(bone, { r: 0.017, seg: 5, rings: 4, y: -0.098, rot, color: gold });
  b.blade(bone, { len, w: o.w ?? 0.026, thick: 0.012, y: 0.004, rot, color: steel });
  if (o.glow) {
    b.box(bone, { size: [0.008, len * 0.86, 0.006], y: len * 0.48, rot, color: 0x120608, emissive: o.glow, emissiveIntensity: 2.2 });
  }
}

export function shield(b, P, o = {}) {
  const face = o.face ?? P.bands.chest;
  const trim = o.trim ?? P.accent;
  const bone = o.bone ?? 'handL';
  const k = o.scale ?? 1;
  b.prism(bone, { rt: 0.10 * k, rb: 0.075 * k, h: 0.20 * k, y: -0.03, z: 0.035, rot: [0, 0, 0], color: face, scale: [1, 1, 0.16] });
  b.cone(bone, { r: 0.085 * k, h: 0.075 * k, seg: 5, y: -0.165 * k, z: 0.035, rot: [0, 0, Math.PI], color: face, scale: [1, 1, 0.16] });
  b.torus(bone, { r: 0.088 * k, tube: 0.011, seg: 4, tubeSeg: 7, y: -0.03, z: 0.035, color: trim });
  b.box(bone, { size: [0.055 * k, 0.02, 0.012], y: -0.03, z: 0.05, rot: [0, 0, Math.PI / 4], color: trim });
}

export function staff(b, P, o = {}) {
  const bone = o.bone ?? 'handR';
  const wood = o.wood ?? 0x3a2b22;
  const glow = o.glow ?? P.accent;
  const len = o.len ?? 0.62;
  b.prism(bone, { rt: 0.011, rb: 0.014, h: len, y: len * 0.24, color: wood });
  b.torus(bone, { r: 0.038, tube: 0.009, seg: 5, tubeSeg: 10, y: len * 0.56, color: o.metal ?? P.mid });
  b.sphere(bone, {
    r: 0.028, seg: 7, rings: 5, y: len * 0.56,
    color: 0x160a06, emissive: glow, emissiveIntensity: o.glowIntensity ?? 4,
  });
  for (let i = 0; i < 3; i++) {
    b.cone(bone, {
      r: 0.008, h: 0.05, seg: 3, y: len * 0.56 + 0.03,
      x: Math.cos(i / 3 * TAU) * 0.032, z: Math.sin(i / 3 * TAU) * 0.032,
      color: o.metal ?? P.mid,
    });
  }
}

export function lantern(b, P, o = {}) {
  const bone = o.bone ?? 'handL';
  const iron = o.iron ?? 0x2b2724;
  const glow = o.glow ?? 0xffb02b;
  const k = o.scale ?? 1;
  b.prism(bone, { rt: 0.005, rb: 0.005, h: 0.11, y: 0.05, color: iron });
  b.torus(bone, { r: 0.022, tube: 0.005, seg: 4, tubeSeg: 8, y: 0.105, rot: [Math.PI / 2, 0, 0], color: iron });
  b.prism(bone, { rt: 0.032 * k, rb: 0.038 * k, h: 0.02, y: -0.005, color: iron });
  b.prism(bone, {
    rt: 0.030 * k, rb: 0.030 * k, h: 0.062 * k, y: -0.045,
    color: 0x120a04, emissive: glow, emissiveIntensity: o.glowIntensity ?? 3.4,
  });
  b.prism(bone, { rt: 0.038 * k, rb: 0.030 * k, h: 0.022, y: -0.085, color: iron });
  b.cone(bone, { r: 0.03 * k, h: 0.03, seg: 4, y: -0.104, rot: [0, 0, Math.PI], color: iron });
}

export function bell(b, P, o = {}) {
  const bronze = o.bronze ?? 0x7d6134;
  const bone = o.bone ?? 'chest';
  const k = o.scale ?? 1;
  b.prism(bone, { rt: 0.028 * k, rb: 0.075 * k, h: 0.115 * k, y: o.y ?? 0, z: o.z ?? 0, x: o.x ?? 0, color: bronze });
  b.torus(bone, { r: 0.075 * k, tube: 0.012, seg: 4, tubeSeg: 9, y: (o.y ?? 0) - 0.055 * k, z: o.z ?? 0, x: o.x ?? 0, color: o.trim ?? P.accent });
  b.sphere(bone, {
    r: 0.022 * k, seg: 6, rings: 4, y: (o.y ?? 0) - 0.05 * k, z: o.z ?? 0, x: o.x ?? 0,
    color: 0x141010, emissive: o.glow ?? P.accent, emissiveIntensity: o.glowIntensity ?? 1.4,
  });
}

/** Claws or hooks on a hand. */
export function claws(b, P, o = {}) {
  const bone = o.bone ?? 'handR';
  const c = o.color ?? 0xcfc2a8;
  const n = o.count ?? 3;
  for (let i = 0; i < n; i++) {
    b.horn(bone, {
      len: o.len ?? 0.075, r: 0.008, curve: 1.4,
      x: (i - (n - 1) / 2) * 0.022, y: -0.03, z: 0.012,
      rot: [Math.PI * 0.92, 0, 0], color: c,
    });
  }
}

/** An exposed ribcage — for anything that has stopped pretending. */
export function ribcage(b, P, o = {}) {
  const boneCol = o.color ?? 0xa8987c;
  const k = o.scale ?? 1;
  b.prism('spine', { rt: 0.012, rb: 0.012, h: 0.18, color: boneCol });
  for (let i = 0; i < 4; i++) {
    const y = 0.055 - i * 0.033;
    const w = (0.085 - i * 0.006) * k;
    b.each((side, s) => {
      b.torus('chest', {
        r: w, tube: 0.007, seg: 4, tubeSeg: 7, y, x: 0.004 * s,
        rot: [0, s * 1.15, 0], color: boneCol,
      });
    });
  }
}

/** Chains, because something here is restrained. */
export function chains(b, P, o = {}) {
  const bone = o.bone ?? 'hips';
  const c = o.color ?? 0x4a423a;
  const n = o.links ?? 5;
  for (let i = 0; i < n; i++) {
    b.torus(bone, {
      r: 0.016, tube: 0.005, seg: 4, tubeSeg: 6,
      x: o.x ?? 0, y: (o.y ?? 0) - i * 0.028, z: o.z ?? 0.05,
      rot: [i % 2 ? 0 : Math.PI / 2, 0, wobble(i * 5.3, 0.2)], color: c,
    });
  }
}
