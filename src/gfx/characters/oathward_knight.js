import { RigBuilder, HUMANOID } from '../rig.js';
import P from '../../data/palettes.js';
import { torso, breastplate, helm, arms, pauldrons, legs, cloak, tabard, sword, shield } from './_parts.js';

/**
 * OATHWARD KNIGHT — the Oathbound crown.
 *
 * Reference: navy plate over a deep red tabard, gold trim, a spiked helm with a
 * cold light behind the visor, a kite shield and a longsword. Geometry is
 * original; the palette is sampled from the reference plate.
 */
export function build({ height = 1.9 } = {}) {
  const p = P.oathward_knight;
  const NAVY = 0x2c3448;
  const NAVY_DARK = 0x1c2231;
  const GOLD = p.accent;          // 0xcf9f38
  const RED = 0x6e222c;
  const STEEL = 0x8f9aa8;

  const b = new RigBuilder(HUMANOID, { color: NAVY });

  torso(b, p, { build: 'heavy', chest: NAVY, waist: NAVY_DARK, belly: NAVY, collarColor: RED, depth: 0.78 });
  breastplate(b, p, { color: NAVY, trim: GOLD, beltColor: 0x40301f, scale: 1.06 });

  // the gorget: a red collar under the helm
  b.prism('neck', { rt: 0.058, rb: 0.07, h: 0.035, y: -0.03, color: RED });
  b.torus('neck', { r: 0.066, tube: 0.009, seg: 5, tubeSeg: 9, y: -0.045, rot: [Math.PI / 2, 0, 0], color: GOLD });

  helm(b, p, { color: NAVY, trim: GOLD, glow: 0xbfe4ff, glowIntensity: 2.6, crest: true, scale: 1.02 });
  // a second spike, longer, so the silhouette reads at board distance
  b.cone('head', { r: 0.012, h: 0.11, seg: 4, y: 0.155, color: GOLD });

  arms(b, p, { upper: NAVY, lower: NAVY_DARK, hand: 0x3b3026, scale: 1.05 });
  pauldrons(b, p, { color: NAVY, trim: GOLD, spike: true, scale: 1.12 });
  legs(b, p, { thigh: NAVY_DARK, shin: NAVY, boot: 0x241d18, kneeGuard: true, trim: GOLD, scale: 1.05 });

  tabard(b, p, { color: RED, trim: GOLD });
  cloak(b, p, { color: RED, lower: 0x561a22, tatters: true, scale: 0.95 });

  sword(b, p, { bone: 'handR', steel: STEEL, gold: GOLD, len: 0.40, rot: [0.18, 0, 0.1] });
  shield(b, p, { bone: 'handL', face: NAVY, trim: GOLD, scale: 1.05 });
  // the shield's red band
  b.box('handL', { size: [0.155, 0.028, 0.012], y: -0.03, z: 0.052, color: RED });

  b.socket('weapon', 'handR', { pos: [0, 0.34, 0] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.24] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.022, 0.06] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });

  return b.build({ height });
}
