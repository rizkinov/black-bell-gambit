import { RigBuilder, HUMANOID } from '../rig.js';

/**
 * The honest fallback (`build-threejs-enemy-systems`): when a creature builder
 * is missing, stand something here that preserves footprint, height, pivot,
 * sockets and facing — and that nobody could mistake for finished work.
 */
export function build({ height = 1.5 } = {}) {
  const b = new RigBuilder(HUMANOID, { color: 0xff00ff });
  const MAGENTA = 0xff00c8;
  const BLACK = 0x101014;

  b.prism('chest', { rt: 0.09, rb: 0.07, h: 0.14, color: MAGENTA });
  b.prism('spine', { rt: 0.07, rb: 0.06, h: 0.10, color: BLACK });
  b.prism('hips', { rt: 0.07, rb: 0.06, h: 0.08, color: MAGENTA });
  b.box('head', { size: [0.10, 0.10, 0.10], y: 0.03, color: BLACK });
  b.box('head', {
    size: [0.06, 0.02, 0.012], y: 0.03, z: 0.05,
    color: 0x000000, emissive: MAGENTA, emissiveIntensity: 4,
  });
  b.each((side, s) => {
    b.prism(`shoulder${side}`, { rt: 0.028, rb: 0.022, h: 0.14, y: -0.08, color: s > 0 ? MAGENTA : BLACK });
    b.prism(`elbow${side}`, { rt: 0.022, rb: 0.018, h: 0.13, y: -0.07, color: s > 0 ? BLACK : MAGENTA });
    b.box(`hand${side}`, { size: [0.03, 0.04, 0.03], y: -0.016, color: MAGENTA });
    b.prism(`hip${side}`, { rt: 0.034, rb: 0.026, h: 0.21, y: -0.105, color: BLACK });
    b.prism(`knee${side}`, { rt: 0.026, rb: 0.02, h: 0.18, y: -0.09, color: MAGENTA });
    b.box(`foot${side}`, { size: [0.04, 0.03, 0.07], y: 0.012, z: 0.02, color: BLACK });
  });

  b.socket('weapon', 'handR', { pos: [0, -0.03, 0.04] });
  b.socket('contact', 'chest', { pos: [0, 0, 0.2] });
  b.socket('vfx', 'chest', { pos: [0, 0.02, 0] });
  b.socket('eye', 'head', { pos: [0, 0.03, 0.055] });
  b.socket('ground', 'root', { pos: [0, 0, 0] });
  return b.build({ height });
}
