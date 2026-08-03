import { RigBuilder, SPECTRE } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, hood, arms, cloak, bell, wobble } from './_parts.js';

/**
 * TOLLVEIL WRAITH — the Tollveil crown.
 *
 * Reference: a legless mourner in layered black-and-plum veils, a beaked plum
 * mask with two violet burns where a face should be, heavy tollbells hanging on
 * chain loops that bow out wider than its shoulders, and a torn hem tapering to
 * a weighted point. Nothing touches the ground and nothing hangs straight.
 *
 * From the board camera it is the only piece read as a narrow ribbon of a body
 * slung between two lateral chain loops, with a beak breaking the head profile.
 */
export function build({ height = 1.74 } = {}) {
  const p = P.tollveil_wraith;
  const VEIL = p.bands.chest;     // 0x2d2a2e
  const VEIL_DK = p.dark;         // 0x120c0d
  const PLUM = p.bands.waist;     // 0x302536 — the robe's violet
  const PLUM_DK = p.bands.legs;   // 0x2f2235
  const MASK = p.palette[2];      // 0x453443 — the mask plate, and the mantle trim
  const TRIM = p.palette[3];      // 0x7c594d — the lit edge on mask, beak, claws
  const BRONZE = p.mid;           // 0x553b27
  const BRASS = p.light;          // 0xbd946e
  const GOLD = p.accent;          // 0xf7c77c
  // The one hardcode. Every violet the sampler found on this plate is a dark
  // cloth tone; the eye-burn exists in the art only as bloom, above its range.
  const EYE = 0xb455ff;

  const b = new RigBuilder(SPECTRE, { color: VEIL });

  // ── body: cloth wrapped around an absence ───────────────────────
  torso(b, p, { build: 'lean', chest: VEIL, waist: PLUM, belly: VEIL_DK, collar: false, depth: 0.66 });

  // the mantle — tiers of cloth falling off the shoulders, each wider than the last
  b.cloth('chest', { wTop: 0.15, wBot: 0.25, h: 0.080, thick: 0.075, y: 0.088, color: VEIL_DK });
  b.cloth('chest', { wTop: 0.21, wBot: 0.30, h: 0.085, thick: 0.105, y: 0.034, color: VEIL });
  b.cloth('spine', { wTop: 0.25, wBot: 0.31, h: 0.095, thick: 0.125, y: 0.062, color: PLUM });
  // torn tips on the lowest tier
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.4;
    b.cone('spine', {
      r: 0.026, h: 0.075 + Math.abs(wobble(i * 2.9)) * 0.05, seg: 3,
      x: Math.cos(a) * 0.128, z: Math.sin(a) * 0.128, y: -0.030,
      rot: [0, 0, Math.PI], color: i % 2 ? VEIL_DK : PLUM,
    });
  }

  // an upturned funeral collar — widens toward the hood, not away from it
  b.prism('neck', { rt: 0.086, rb: 0.042, h: 0.090, y: 0.020, color: VEIL_DK, scale: [1, 1, 0.82] });
  b.torus('neck', { r: 0.070, tube: 0.007, seg: 4, tubeSeg: 7, y: 0.055, rot: [Math.PI / 2, 0, 0], color: BRONZE });

  // ── head: a beaked mask under a cowl ────────────────────────────
  // hood() seats its own eye points behind the cowl prism, where nothing can see
  // them; its glow is off here and the burns go on the mask, out in the open.
  hood(b, p, { color: VEIL_DK, glow: EYE, glowIntensity: 0, scale: 1.06 });
  // the mask plate, standing proud of the cowl mouth, and the beak under it
  b.prism('head', { rt: 0.052, rb: 0.030, h: 0.090, y: 0.012, z: 0.062, color: MASK, scale: [1, 1, 0.58] });
  b.prism('head', { rt: 0.028, rb: 0.006, h: 0.070, y: -0.048, z: 0.082, rot: [-0.30, 0, 0], color: MASK, scale: [1, 1, 0.62] });
  b.prism('head', { rt: 0.010, rb: 0.004, h: 0.074, y: -0.048, z: 0.094, rot: [-0.30, 0, 0], color: TRIM, scale: [1, 1, 0.9] });
  // the two burns, set into the mask face with no brow overhanging them
  b.each((side, s) => {
    b.box('head', {
      size: [0.038, 0.018, 0.014], x: 0.027 * s, y: 0.024, z: 0.090,
      rot: [0, 0, -s * 0.40], color: 0x140820, emissive: EYE, emissiveIntensity: 4.6,
    });
  });
  // brow ridge, and the cowl's peak leaning back like it is being pulled
  b.box('head', { size: [0.096, 0.012, 0.016], y: 0.052, z: 0.090, rot: [0.22, 0, 0], color: TRIM });
  b.cone('head', { r: 0.030, h: 0.105, seg: 4, y: 0.115, z: -0.030, rot: [0.42, 0, 0], color: VEIL_DK });
  // the veil off the back of the cowl
  b.cloth('head', { wTop: 0.14, wBot: 0.19, h: 0.150, thick: 0.045, y: 0.050, z: -0.052, rot: [-0.16, 0, 0], color: PLUM });
  b.each((side, s) => {
    b.cloth('head', {
      wTop: 0.05, wBot: 0.03, h: 0.130, thick: 0.018,
      x: 0.060 * s, y: 0.020, z: -0.010, rot: [0, 0, s * 0.14], color: VEIL,
    });
  });

  // the outer shroud, on its own bones so it lags behind the body
  cloak(b, p, { color: PLUM, lower: VEIL_DK, tatters: true, scale: 0.92 });
  b.each((side, s) => {
    b.box('cloak', { size: [0.016, 0.230, 0.016], x: 0.098 * s, y: -0.100, z: 0.012, rot: [0, 0, s * 0.10], color: BRONZE });
  });

  // ── arms: the reach is all in the hands ─────────────────────────
  // arms() scales limb girth, never length, so the span comes from long fingers
  // and longer claws hung off the hand bone, where the animator can swing them.
  arms(b, p, { upper: VEIL, lower: VEIL_DK, hand: 0x1a1620, scale: 0.86 });
  b.each((side, s) => {
    // sleeve over the upper arm, and a torn cuff that hangs past the wrist
    b.cloth(`shoulder${side}`, {
      wTop: 0.11, wBot: 0.13, h: 0.155, thick: 0.055,
      x: 0.006 * s, y: 0.030, rot: [0, 0, s * 0.10], color: side === 'L' ? PLUM : VEIL,
    });
    b.cloth(`elbow${side}`, { wTop: 0.09, wBot: 0.11, h: 0.130, thick: 0.042, x: 0.012 * s, y: 0.020, color: VEIL_DK });
    // strips clear the trail, which is deliberately narrow through this band
    for (let i = 0; i < 3; i++) {
      b.box(`elbow${side}`, {
        size: [0.020, 0.070 + Math.abs(wobble(i * 4.3 + side.charCodeAt(0))) * 0.055, 0.014],
        x: (i - 1) * 0.026 + 0.032 * s, y: -0.140, rot: [0, 0, wobble(i * 6.1, 0.22)], color: PLUM,
      });
    }
    // a bronze arm ring where the sleeve is bound
    b.torus(`elbow${side}`, { r: 0.038, tube: 0.006, seg: 4, tubeSeg: 6, y: -0.012, rot: [Math.PI / 2, 0, 0], color: BRONZE });
    // the hand: long knuckles, three fingers, then claws off the fingertips
    b.prism(`hand${side}`, { rt: 0.026, rb: 0.018, h: 0.058, x: 0.030 * s, y: -0.030, color: 0x3a3040, scale: [1, 1, 0.7] });
    for (let i = 0; i < 3; i++) {
      b.prism(`hand${side}`, {
        rt: 0.009, rb: 0.005, h: 0.070, x: (i - 1) * 0.022 + 0.030 * s, y: -0.092, z: 0.008,
        rot: [0.12, 0, wobble(i * 9.1 + side.charCodeAt(0), 0.14)], color: 0x3a3040,
      });
      // curve stays low: horn() rotates each segment about the horn's own origin,
      // so a hard curve on few segments pulls the tip off the shaft.
      b.horn(`hand${side}`, {
        len: 0.100, r: 0.009, curve: 0.85,
        x: (i - 1) * 0.022 + 0.030 * s, y: -0.120, z: 0.012,
        rot: [Math.PI * 0.94, 0, 0], color: TRIM,
      });
    }
    // the thumb hooks back the other way
    b.horn(`hand${side}`, {
      len: 0.082, r: 0.009, curve: 0.85,
      x: 0.004 * s, y: -0.058, z: -0.010, rot: [Math.PI * 0.86, 0, 0], color: TRIM,
    });
  });

  // ── the trail: three veils, each more ruined than the one above ─
  // Narrow on purpose: the arms hang outside it, and from above a thin ribbon
  // under a wide loop is what tells this piece from the other robed casters.
  b.cloth('tail1', { wTop: 0.20, wBot: 0.20, h: 0.180, thick: 0.100, y: 0.055, color: VEIL });
  b.cloth('tail2', { wTop: 0.19, wBot: 0.17, h: 0.180, thick: 0.095, y: 0.040, color: PLUM });
  b.cloth('tail3', { wTop: 0.16, wBot: 0.06, h: 0.115, thick: 0.075, y: 0.030, color: VEIL_DK });
  // front and back panels, hanging longer than the body they cover
  b.plate('tail1', { size: [0.088, 0.230], thick: 0.020, y: -0.070, z: 0.080, rot: [0.05, 0, 0], color: MASK });
  b.plate('tail1', { size: [0.110, 0.200], thick: 0.020, y: -0.060, z: -0.078, rot: [-0.05, 0, 0], color: VEIL_DK });
  b.each((side, s) => {
    b.plate('tail1', {
      size: [0.052, 0.260], thick: 0.018, x: 0.066 * s, y: -0.085, z: 0.020,
      rot: [0, 0, s * 0.08], color: side === 'L' ? VEIL : PLUM_DK,
    });
  });
  // gold chevrons stamped down the front panel
  for (let i = 0; i < 3; i++) {
    b.box('tail1', {
      size: [0.034, 0.010, 0.012], y: -0.030 - i * 0.058, z: 0.092,
      rot: [0, 0, Math.PI / 4], color: GOLD, emissive: GOLD, emissiveIntensity: 0.3,
    });
  }
  // ragged strips off the second veil
  for (let i = 0; i < 5; i++) {
    b.box('tail2', {
      size: [0.026, 0.100 + Math.abs(wobble(i * 3.1)) * 0.070, 0.016],
      x: (i - 2) * 0.040, y: -0.150, z: wobble(i * 8.7, 0.030),
      rot: [wobble(i * 2.3, 0.10), 0, wobble(i * 5.9, 0.14)], color: i % 2 ? PLUM : VEIL,
    });
  }
  // the hem gathers to a weighted bronze point — the only thing that hangs straight
  b.cone('tail3', { r: 0.044, h: 0.078, seg: 4, y: -0.048, rot: [0, Math.PI / 4, 0], color: PLUM_DK });
  b.prism('tail3', { rt: 0.018, rb: 0.004, h: 0.052, y: -0.098, color: BRONZE });
  // the plumb-stone, set on the bare point below the hem where nothing covers it
  b.box('tail3', { size: [0.026, 0.026, 0.016], y: -0.104, z: 0.020, rot: [0, 0, Math.PI / 4], color: GOLD, emissive: EYE, emissiveIntensity: 1.6 });

  // ── the bells, and the chain loops they toll on ─────────────────
  bell(b, p, { bone: 'chest', bronze: BRONZE, trim: BRASS, glow: GOLD, glowIntensity: 1.8, scale: 0.44, y: -0.055, z: 0.095 });
  // a hot band on its shoulder — bell()'s clapper sits inside the skirt, unseen
  b.torus('chest', {
    r: 0.020, tube: 0.006, seg: 4, tubeSeg: 7, y: -0.030, z: 0.095,
    rot: [Math.PI / 2, 0, 0], color: BRASS, emissive: GOLD, emissiveIntensity: 0.7,
  });
  b.each((side, s) => {
    // a loop swinging out past the shoulder and forward, then down to the bell.
    // Loop and bell share the chest bone: split across chest and shoulder they
    // tear apart the moment the arm poses.
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      b.box('chest', {
        size: [0.020, 0.044, 0.020],
        x: (0.120 + Math.sin(t * 1.35) * 0.135) * s,
        y: 0.078 - t * 0.230,
        z: 0.030 + Math.sin(t * Math.PI) * 0.045,
        rot: [0, 0, s * (0.70 - t * 0.35)], color: i % 2 ? BRONZE : BRASS,
      });
    }
    // the heavy tollbell at the low end — mouth down, tollfire banked in the rim
    // (a clapper glows only from underneath; the board camera looks down at 37°)
    b.cone('chest', { r: 0.050, h: 0.086, seg: 5, x: 0.252 * s, y: -0.212, z: 0.030, rot: [0, 0, -s * 0.12], color: BRONZE });
    b.torus('chest', {
      r: 0.049, tube: 0.010, seg: 4, tubeSeg: 7, x: 0.252 * s, y: -0.250, z: 0.030,
      rot: [Math.PI / 2, 0, 0], color: BRASS, emissive: GOLD, emissiveIntensity: 0.7,
    });
    b.sphere('chest', { r: 0.015, seg: 5, rings: 4, x: 0.252 * s, y: -0.272, z: 0.030, color: 0x120a06 });
    // a lighter bell knotted onto the loop where it has cleared the sleeve
    b.cone('chest', { r: 0.030, h: 0.052, seg: 4, x: 0.220 * s, y: -0.106, z: 0.062, rot: [0, 0, -s * 0.16], color: BRASS });
    b.torus('chest', {
      r: 0.029, tube: 0.007, seg: 4, tubeSeg: 6, x: 0.220 * s, y: -0.130, z: 0.062,
      rot: [Math.PI / 2, 0, 0], color: BRONZE, emissive: GOLD, emissiveIntensity: 0.55,
    });
  });

  b.socket('weapon', 'handR', { pos: [-0.030, -0.20, 0.02] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.20] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.024, 0.100] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
