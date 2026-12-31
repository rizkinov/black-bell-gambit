import * as THREE from '../../vendor/three.module.js';
import { tileToWorld, LAYER } from './board.js';
import { createCreatureMaterial, createCreatureDepthMaterial } from './rig.js';
import { CREATURES } from './characters/index.js';
import { Animator, ARCH, CONTACT_AT } from './anim.js';
import { FACTIONS, pieceDef, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING } from '../data/manifest.js';
import { temperamentOf } from '../data/temperament.js';

/**
 * Combat timing, in seconds. Authored here and nowhere else — AI, audio, VFX
 * and the renderer all read this one clock (`design-action-combat`).
 */
export const TIMING = {
  windup:   0.34,
  strike:   0.20,
  contactAt: CONTACT_AT,   // owned by anim.js: the pose decides when contact is
  recover:  0.34,
  hurt:     0.30,
  hitstop:  0.085,
  collapse: 0.95,    // the body goes down
  dissolve: 0.85,    // the body goes away (only when it is not left as a corpse)
  spawn:    0.60,
};

/**
 * How big a rank badge is on screen, in CSS pixels: a fraction of the shorter
 * side of the viewport, between two hard bounds.
 *
 * A badge is a label, not scenery, so it is sized in pixels and not in board
 * units. As a fixed world quad it inherited whatever distance the camera fit
 * solve happened to settle on, and on a phone that is brutal: fitToAspect pulls
 * back to 17.7 units in portrait, landing the plate at 11 CSS px with about 5 px
 * of ink in it. The same quad is 26 px on a desktop window.
 *
 * The shorter side, because that is the one that decides how large the board can
 * be drawn at all. Measured against height alone, a portrait phone — narrow, but
 * tall — asked for a 31 px badge on a board only 49 px to a file, and the pieces
 * disappeared under their own labels.
 *
 * The floor is the readability one and the ceiling stops a large window turning
 * the board into a sheet of icons. On a short landscape phone the floor is
 * larger than the back rank's on-screen spacing, so the last two ranks overlap
 * slightly; a legible badge partly covered by the one in front of it beats a
 * clear one nobody can read, and the badge that stays whole is the near one,
 * which is the piece the player is reaching for.
 */
const BADGE_PX = { frac: 0.038, min: 24, max: 44 };
/** The quad size the framing was authored around, on a normal desktop window. */
const BADGE_BASE = 0.27;

/**
 * How close a body comes before it swings, in board units.
 *
 * Near enough that the weapon arrives on the other body, far enough that the
 * two are not standing inside each other — 0.70 was inside the forward mesh
 * extent of the deepest creatures on the roster, so the heaviest matchups met
 * already interpenetrating. The lunge covers most of what is left.
 */
export const MELEE_RANGE = 0.82;

/**
 * How far a body presses forward as it swings, and how far it settles back to
 * load the blow. Both are LENGTHS in board units, converted to a fraction of
 * whatever gap this particular attack spans.
 */
export const LUNGE_LENGTH = 0.34;
export const PULL_LENGTH = 0.07;

/** Board units. Roster heights are multiplied by this to sit on a 1.0 tile. */
export const PIECE_SCALE = 0.88;
/**
 * A body has to fit the square it stands on, in both directions.
 *
 * WIDTH was capped at 1.12, which is wider than a tile and therefore capped
 * nothing that mattered. DEPTH was not capped at all, which is how the two
 * hounds came to be 1.49 and 1.34 long on a 1.0 grid.
 *
 * Both numbers are as tight as they can be without changing what the roster
 * looks like beside itself. Tighter still is possible and was measured: a width
 * cap of 0.94 takes the last litre out of two rooks standing side by side, and
 * costs the Bell Warden — the Tollveil king, and the largest thing in the game —
 * eight per cent of its height, dropping it from the second tallest body on the
 * board to the fourth. That is a change to what the creature IS, so it is not
 * taken, and the residual is recorded in the audit instead of being hidden.
 */
export const MAX_PIECE_WIDTH = 1.00;
export const MAX_PIECE_DEPTH = 1.25;
const MAX_CORPSES = 22;

/** How each piece crosses the causeway. Exported so the audit can judge cadence. */
export const GAIT = {
  [PAWN]:   { speed: 1.45, arcs: 2, sfx: 'move_slide',   leap: 0 },
  [KNIGHT]: { speed: 3.0, arcs: 2, sfx: 'move_gallop',  leap: 0.86 },
  [BISHOP]: { speed: 1.35, arcs: 2, sfx: 'move_slide',   leap: 0 },
  [ROOK]:   { speed: 1.30, arcs: 2, sfx: 'castle_stone', leap: 0 },
  [QUEEN]:  { speed: 1.40, arcs: 2, sfx: 'move_slide',   leap: 0 },
  [KING]:   { speed: 1.25, arcs: 2, sfx: 'move_slide',   leap: 0 },
};

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * How long a body takes to cross `dist` at its authored speed.
 *
 * The old form capped every move at 1.35s flat, which is fine for a pawn and a
 * lie for a queen: seven tiles in 1.35s is 5.2 units a second, four times the
 * speed the roster actually authored for her, and the legs had to strobe to
 * cover it. The cap now grows with distance, so a long move stays brisk without
 * asking the body to sprint — a seven-tile crossing takes 2.1s rather than 1.35.
 */
export function moveDuration(dist, speed) {
  return Math.max(0.34, Math.min(Math.max(1.35, dist * 0.30), dist / speed));
}

/**
 * Distance covered at normalised time `k` under a trapezoidal speed profile:
 * accelerate for `r`, hold, decelerate for `r`. The ramps are smoothstepped, so
 * acceleration is continuous and the body has something to lean against.
 *
 * easeInOutCubic — what this replaces — peaks at exactly three times its own
 * average speed and spends most of the move barely moving at either end. Since
 * the gait advances on distance, that is what made a walk pile all its steps
 * into the middle of the move and freeze at both ends.
 */
export function travelProfile(k, dur) {
  const r = Math.min(0.5, Math.max(0.12, 0.22 / Math.max(0.01, dur)));
  const V = 1 / (1 - r);
  if (k < r) { const u = k / r; return V * r * (u * u * u - 0.5 * u * u * u * u); }
  if (k > 1 - r) { const w = (1 - k) / r; return 1 - V * r * (w * w * w - 0.5 * w * w * w * w); }
  return V * (r * 0.5 + (k - r));
}
/** Deterministic 0..1 from an integer — the same body staggers the same way. */
function hash(n) {
  const x = Math.sin(n * 91.7 + 3.1) * 43758.5453;
  return x - Math.floor(x);
}

const shortAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _bq = new THREE.Quaternion();
const _rq = new THREE.Quaternion();

/**
 * Standard chess glyphs. The creatures are distinct from each other but not
 * self-evidently chess, so every body carries its rank on a badge at its feet.
 */
const GLYPH = {
  [KING]: '\u265A', [QUEEN]: '\u265B', [ROOK]: '\u265C',
  [BISHOP]: '\u265D', [KNIGHT]: '\u265E', [PAWN]: '\u265F',
};
const GLYPH_LETTER = { [KING]: 'K', [QUEEN]: 'Q', [ROOK]: 'R', [BISHOP]: 'B', [KNIGHT]: 'N', [PAWN]: 'P' };

/**
 * Draw one glyph as large as the plate will hold.
 *
 * A font size is an em box, and the ink inside it is only ever some fraction of
 * that — a different fraction per glyph, and different again on whichever font
 * the platform actually has. Sizing by font alone therefore left the plate
 * mostly empty: the old 0.62em chess glyph inked about 0.41 of the badge.
 * Measuring the ink and scaling to it is what makes "fills the plate" true
 * instead of hopeful, and it costs nothing — this runs twelve times, at boot.
 *
 * The ink box has to sit inside a circle, so it is the diagonal that binds:
 * `radius` is the circle the ink's bounding box must fit within.
 */
function fillGlyph(c, glyph, font, cx, cy, radius) {
  c.font = font(100);
  const m = c.measureText(glyph);
  const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
  const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const diag = Math.hypot(w, h);
  // No ink metrics is a broken measure, not a small glyph: fall back to the em box.
  c.font = font(diag > 1 ? (100 * radius * 2) / diag : radius * 1.2);

  const q = c.measureText(glyph);
  const qw = q.actualBoundingBoxLeft + q.actualBoundingBoxRight;
  const qh = q.actualBoundingBoxAscent + q.actualBoundingBoxDescent;
  if (!(qw > 0) || !(qh > 0)) {
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(glyph, cx, cy);
    return;
  }
  // Centre the ink, not the em box — the two are not the same point, which is
  // what the old hand-tuned baseline nudges were compensating for.
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  c.fillText(glyph,
    cx - (q.actualBoundingBoxRight - q.actualBoundingBoxLeft) / 2,
    cy + (q.actualBoundingBoxAscent - q.actualBoundingBoxDescent) / 2);
}

function makeGlyphTexture(type, faction) {
  const S = 192;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d');
  const accent = `#${faction.rimLight.toString(16).padStart(6, '0')}`;
  // The plate fills the quad it is mapped onto. Every pixel of padding here is
  // a pixel the badge occupies on screen without carrying any rank in it.
  const R = S * 0.47;

  // a struck plate, so the glyph reads on both light and dark flagstones
  c.beginPath();
  c.arc(S / 2, S / 2, R, 0, Math.PI * 2);
  c.fillStyle = 'rgba(6,7,9,0.86)';
  c.fill();
  c.lineWidth = S * 0.03;
  c.strokeStyle = accent;
  c.globalAlpha = 0.9;
  c.stroke();
  c.globalAlpha = 1;

  c.fillStyle = '#f2e9da';
  const glyph = GLYPH[type];
  c.font = `100px "Apple Symbols", "Segoe UI Symbol", "DejaVu Sans", serif`;
  // Some platforms have no chess glyphs; fall back to algebraic letters.
  const has = c.measureText(glyph).width > 12;
  const inner = R * 0.88;   // clear of the ring
  if (has) {
    fillGlyph(c, glyph, (px) => `${px}px "Apple Symbols", "Segoe UI Symbol", "DejaVu Sans", serif`,
      S / 2, S / 2, inner);
  } else {
    fillGlyph(c, GLYPH_LETTER[type], (px) => `700 ${px}px ui-monospace, Menlo, monospace`,
      S / 2, S / 2, inner);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Soft contact shadow, generated once and shared by every body. */
function makeBlobTexture() {
  const s = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.72)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.42)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Builds and owns every body on the causeway. */
export class PieceFactory {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.quality = opts.quality || 'high';
    this.group = new THREE.Group();
    this.group.name = 'pieces';
    // Every body stands on the stone, not in it. Piece-local maths stays 0-based.
    this.group.position.y = LAYER.pieces;
    scene.add(this.group);

    this.blobGeo = new THREE.PlaneGeometry(1, 1);
    this.blobGeo.rotateX(-Math.PI / 2);
    this.blobTex = makeBlobTexture();

    // Gameplay collision: a simple upright volume, deliberately independent of
    // the render geometry (`build-threejs-enemy-systems`).
    this.hitGeo = new THREE.CylinderGeometry(0.4, 0.4, 1, 8, 1, true);
    this.hitGeo.translate(0, 0.5, 0);
    this.hitMat = new THREE.MeshBasicMaterial({ visible: false });

    // Upright: the badge is billboarded to the camera every frame, so it must
    // NOT be pre-rotated into the ground plane.
    this.badgeGeo = new THREE.PlaneGeometry(1, 1);
    this._badgeTex = new Map();
    // World units per unit of distance, per badge pixel. Solved once a frame
    // from the live lens, since fitToAspect moves the fov as the window turns.
    this.viewportW = opts.viewportW || (typeof window !== 'undefined' ? window.innerWidth : 1440);
    this.viewportH = opts.viewportH || (typeof window !== 'undefined' ? window.innerHeight : 900);
    this.badgeUnit = BADGE_BASE / 11;
    this._camPos = new THREE.Vector3();
    this._camDir = new THREE.Vector3(0, 0, -1);

    this.hitboxes = [];
    this.rigs = new Set();
    this.corpses = [];
    this._nextSeed = 0;
    this.missing = new Set();
  }

  badgeTexture(type, faction) {
    const key = `${faction.id}:${type}`;
    let t = this._badgeTex.get(key);
    if (!t) { t = makeGlyphTexture(type, faction); this._badgeTex.set(key, t); }
    return t;
  }

  /**
   * Build one body. Each instance needs its own skeleton, so each is baked
   * fresh; a missing builder falls back to an unmistakable placeholder rather
   * than silently substituting another creature.
   */
  _bake(spriteId, height) {
    const make = CREATURES[spriteId];
    if (make) return make({ height });
    if (!this.missing.has(spriteId)) {
      this.missing.add(spriteId);
      console.warn(`[bbg] no creature builder for "${spriteId}" — placeholder in use`);
    }
    return CREATURES.__placeholder({ height });
  }

  create(side, type, square, id) {
    const faction = FACTIONS[side];
    const def = pieceDef(side, type);

    let h = def.height * PIECE_SCALE;
    let fresh = this._bake(def.sprite, h);
    // A body has to fit the square it stands on, in BOTH directions.
    //
    // Only width was ever capped, and loosely. Nothing capped depth at all, so
    // the two hounds are 1.49 and 1.34 long on a 1.0 grid and any two knights
    // on the same file stand inside each other — measured at 3.1 litres of one
    // body within the other, the largest overlap on the board. Shrinking to
    // clear it completely would put a knight below pawn height, so the cap is
    // set where it takes most of the intrusion out without changing what the
    // roster looks like next to itself.
    const shrink = Math.min(
      MAX_PIECE_WIDTH / Math.max(MAX_PIECE_WIDTH, fresh.width),
      MAX_PIECE_DEPTH / Math.max(MAX_PIECE_DEPTH, fresh.depth),
    );
    if (shrink < 0.999) {
      h *= shrink;
      fresh.geometry.dispose();
      fresh = this._bake(def.sprite, h);
    }

    const mat = createCreatureMaterial(faction, { height: h });
    const depth = createCreatureDepthMaterial(mat.userData.u);

    const mesh = new THREE.SkinnedMesh(fresh.geometry, mat);
    mesh.add(fresh.rootBone);
    mesh.bind(fresh.skeleton);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = depth;
    mesh.frustumCulled = false;

    const root = new THREE.Group();
    root.add(mesh);
    tileToWorld(square, _v1);
    root.position.copy(_v1);
    root.rotation.y = side === 0 ? Math.PI : 0;   // face the other host

    const blobMat = new THREE.MeshBasicMaterial({
      map: this.blobTex, transparent: true, opacity: 0.62,
      depthWrite: false, color: 0x000000,
    });
    const blob = new THREE.Mesh(this.blobGeo, blobMat);
    blob.scale.set(fresh.width * 1.35 + 0.18, 1, Math.max(fresh.depth, h * 0.3) * 1.5 + 0.18);
    blob.position.y = 0.004;
    blob.renderOrder = 3;
    root.add(blob);

    // Rank badge: sits on the stones and slides around the base to stay in
    // front of the body whichever way the camera is orbiting.
    const badgeMat = new THREE.MeshBasicMaterial({
      map: this.badgeTexture(type, faction),
      transparent: true, depthWrite: false, opacity: 0.9, toneMapped: false,
    });
    const badge = new THREE.Mesh(this.badgeGeo, badgeMat);
    badge.scale.setScalar(0.27);
    badge.position.set(0, h + 0.15, 0);
    badge.renderOrder = 6;
    badge.frustumCulled = false;
    root.add(badge);

    const hitbox = new THREE.Mesh(this.hitGeo, this.hitMat);
    hitbox.scale.set(Math.max(0.62, fresh.width * 0.9), Math.max(0.7, h), Math.max(0.62, fresh.width * 0.9));
    hitbox.visible = false;
    root.add(hitbox);

    const animator = new Animator(fresh, {
      archetype: def.arch || ARCH.HUMANOID,
      weight: def.weight,
      height: h,
      id: id ?? ++this._nextSeed,
      temperament: temperamentOf(def.sprite),
    });

    const piece = new PieceRig({
      id, side, type, square, faction, def,
      root, mesh, blob, blobMat, badge, badgeMat, hitbox, rig: fresh, animator,
      uniforms: mat.userData.u, material: mat, depthMaterial: depth,
      height: h, factory: this,
    });

    hitbox.userData.rig = piece;
    this.hitboxes.push(hitbox);
    this.group.add(root);
    this.rigs.add(piece);
    this.onCreate?.(piece);
    return piece;
  }

  /** Leave the body on the stones. Returns true if a corpse was kept. */
  retire(piece, { keepBody = true } = {}) {
    this.rigs.delete(piece);
    const hi = this.hitboxes.indexOf(piece.hitbox);
    if (hi >= 0) this.hitboxes.splice(hi, 1);

    if (!keepBody) {
      this.group.remove(piece.root);
      piece.dispose();
      return false;
    }

    // Lay the body off the centre of its square, along the way it fell.
    //
    // The killer claims that square a moment later, and used to end its turn
    // standing at exactly the same point as the body it had just made — root to
    // root, 0.000 apart — with a measured tens of litres of one inside the
    // other, on screen for the rest of the game. A recapture then dropped a
    // second corpse onto the first at the same point again, so the stagger is
    // per-body rather than a constant.
    const fall = piece._killDir ?? 0;
    const f = piece._facing;
    const h = hash(piece.id ?? 0);
    const side = (fall >= 0 ? 1 : -1) * (0.26 + h * 0.10);
    const back = 0.10 + hash(1 + (piece.id ?? 0)) * 0.12;
    piece.root.position.x += Math.cos(f) * side - Math.sin(f) * back;
    piece.root.position.z += -Math.sin(f) * side - Math.cos(f) * back;

    piece.isCorpse = true;
    piece.uniforms.uGrim.value = 0.55;
    piece.uniforms.uBlood.value = Math.max(0.6, piece.uniforms.uBlood.value);
    piece.uniforms.uRim.value = 0.10;
    piece.blobMat.opacity = 0.34;
    piece.badge.visible = false;
    piece.mesh.castShadow = false;
    this.corpses.push(piece);

    // The causeway only holds so many. The oldest burn away — but they stay on
    // the list while they do it.
    //
    // Shifting them off here is what used to strand them: `update` only calls
    // updateCorpse for bodies still in this array, so a shifted body's fade
    // never advanced, `gone` never became true, and it stood at full corpse
    // opacity for the rest of the game and was never disposed. Past thirty
    // captures that is eight permanent, un-updatable bodies.
    let over = this.corpses.length - MAX_CORPSES;
    for (let i = 0; i < this.corpses.length && over > 0; i++) {
      if (this.corpses[i]._fade > 0) continue;   // already going
      this.corpses[i].fadeAway();
      over--;
    }
    return true;
  }

  clearCorpses() {
    for (const c of this.corpses) {
      this.group.remove(c.root);
      c.dispose();
    }
    this.corpses.length = 0;
  }

  remove(piece) {
    if (piece.isCorpse) return;
    this.rigs.delete(piece);
    const hi = this.hitboxes.indexOf(piece.hitbox);
    if (hi >= 0) this.hitboxes.splice(hi, 1);
    this.group.remove(piece.root);
    piece.dispose();
  }

  clear() {
    for (const p of Array.from(this.rigs)) this.remove(p);
    this.rigs.clear();
    this.hitboxes.length = 0;
    this.clearCorpses();
  }

  /** The canvas is the window, so the badge floor is in window pixels. */
  setViewport(w, h) {
    if (w > 0) this.viewportW = w;
    if (h > 0) this.viewportH = h;
  }

  update(dt, t, camera) {
    this._syncBadgeMetric(camera);
    for (const p of this.rigs) p.update(dt, t, camera);
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      c.updateCorpse(dt, t);
      if (c.gone) {
        this.group.remove(c.root);
        c.dispose();
        this.corpses.splice(i, 1);
      }
    }
  }

  /**
   * How wide one badge pixel is, one world unit from the lens. A badge a given
   * distance away then scales by nothing more than a multiply.
   *
   * The size is chosen off the shorter side but converted through the vertical
   * fov and the viewport height, since that is the axis the projection divides
   * by. The drawing buffer's pixel ratio deliberately plays no part: a badge is
   * measured against the window the player is looking at, not against however
   * many samples the quality governor is currently spending on it.
   */
  _syncBadgeMetric(camera) {
    if (!camera) return;
    const side = Math.min(this.viewportW, this.viewportH);
    const px = Math.min(BADGE_PX.max, Math.max(BADGE_PX.min, side * BADGE_PX.frac));
    this.badgeUnit = (px * 2 * Math.tan(camera.fov * Math.PI / 360)) / this.viewportH;
    camera.getWorldPosition(this._camPos);
    camera.getWorldDirection(this._camDir);
    // Every body hangs off this one group, so resolve it once rather than
    // letting thirty-two rigs each walk the same branch back up to the scene.
    this.group.updateWorldMatrix(true, false);
  }

  dispose() {
    this.clear();
    this.blobGeo.dispose(); this.blobTex.dispose();
    this.badgeGeo.dispose();
    for (const [, t] of this._badgeTex) t.dispose();
    this._badgeTex.clear();
    this.hitGeo.dispose(); this.hitMat.dispose();
    this.scene.remove(this.group);
  }
}

/**
 * One body. Owns its animation timeline; every transition is awaited by the turn
 * sequencer so simulation and presentation can never disagree.
 */
export class PieceRig {
  constructor(o) {
    Object.assign(this, o);
    this.state = 'idle';
    this.alive = true;
    this.dead = false;
    this.isCorpse = false;
    this.gone = false;
    this.hitFlash = 0;
    this.selected = false;
    this.meta = { aspect: this.rig.width / this.height };

    this._anim = null;
    this._resolve = null;
    this._gait = GAIT[this.type];
    this._basePos = new THREE.Vector3().copy(this.root.position);
    this._from = new THREE.Vector3();
    this._to = new THREE.Vector3();
    this._lungeF = 0.3; this._pullF = 0.06;
    this._facing = this.root.rotation.y;
    this._baseFacing = this.root.rotation.y;
    this._targetFacing = this._facing;
    this._lookTarget = null;
    this._fade = 0;
    this._idleState = this.def.idle && this.animator.states[this.def.idle] ? this.def.idle : 'idle';

    this.animator.play(this._idleState, { fade: 0 });
  }

  // ── plumbing ────────────────────────────────────────────────────
  _begin(kind, dur, extra) {
    if (this._resolve) { const r = this._resolve; this._resolve = null; r(); }
    this._anim = Object.assign({ kind, t: 0, dur, fired: {} }, extra);
    this.state = kind;
    return new Promise((res) => { this._resolve = res; });
  }

  _finish() {
    this._anim = null;
    this.state = this.dead ? 'dead' : 'idle';
    if (!this.dead) this.animator.play(this._idleState, { fade: 0.22 });
    const r = this._resolve;
    this._resolve = null;
    if (r) r();
  }

  setSquare(square) {
    this.square = square;
    tileToWorld(square, this._basePos);
    if (!this._anim) this.root.position.copy(this._basePos);
  }

  snapTo(square) {
    this.setSquare(square);
    this.root.position.copy(this._basePos);
    this.animator.reset();
  }

  setSelected(on) { this.selected = on; }

  /** Turn the body toward a square (yaw only). */
  lookAtSquare(square) {
    tileToWorld(square, _v1);
    this._targetFacing = Math.atan2(
      _v1.x - this.root.position.x,
      _v1.z - this.root.position.z,
    );
  }

  /**
   * Turn to face a world point and STAY facing it.
   *
   * lookAtSquare alone cannot do this: an idle body rewrites _targetFacing from
   * _baseFacing every frame, and _baseFacing is written exactly once, at spawn.
   * That is why a victim was physically incapable of turning toward its killer.
   */
  facePoint(worldPos) {
    this._targetFacing = Math.atan2(
      worldPos.x - this.root.position.x,
      worldPos.z - this.root.position.z,
    );
    this._baseFacing = this._targetFacing;
  }

  /** Keep the head aimed at a world point until cleared. */
  watch(worldPos) {
    this._lookTarget = worldPos ? _v2.copy(worldPos).clone() : null;
  }

  // ── animations ──────────────────────────────────────────────────

  spawn() {
    this.animator.play('spawn', { fade: 0 });
    return this._begin('spawn', TIMING.spawn);
  }

  moveTo(square, opts = {}) {
    const g = this._gait;
    this._from.copy(this.root.position);
    tileToWorld(square, this._to);
    const dist = this._from.distanceTo(this._to);
    const dur = moveDuration(dist, g.speed);
    this.square = square;
    this._basePos.copy(this._to);
    this.lookAtSquare(square);
    const leaping = g.leap > 0.4;
    this.animator.play(leaping ? 'leap' : 'walk', { fade: leaping ? 0.06 : 0.14 });
    return this._begin('move', dur, {
      dist,
      onStep: opts.onStep || null,
      onLaunch: opts.onLaunch || null,
      onLand: opts.onLand || null,
      steps: g.arcs,
      leap: g.leap,
      bow: opts.bow || 0,
      bowX: opts.bowX || 0,
      bowZ: opts.bowZ || 0,
    });
  }

  /**
   * Cross the ground between here and the victim, stopping a weapon's length
   * short. Does NOT claim the square — the body is only closing to melee.
   *
   * Without this the lunge was a FRACTION of the move distance, so the standoff
   * scaled with how far away the victim was: measured, a pawn taking diagonally
   * resolved contact across 0.64 units of empty air and a queen six squares out
   * across 3.46. Every capture past adjacency was a mime.
   */
  approach(square, standoff = MELEE_RANGE, opts = {}) {
    tileToWorld(square, _v1);
    this._from.copy(this.root.position);
    const d = this._from.distanceTo(_v1);
    if (d <= standoff + 0.04) return Promise.resolve();

    this._to.copy(this._from).lerp(_v1, (d - standoff) / d);
    this._basePos.copy(this._to);
    this.lookAtSquare(square);
    const dist = this._from.distanceTo(this._to);
    const leaping = this._gait.leap > 0.4;
    this.animator.play(leaping ? 'leap' : 'walk', { fade: leaping ? 0.06 : 0.14 });
    // A charge, not a stroll: closing on something it intends to kill, a body
    // covers the ground faster than it crosses an empty square.
    return this._begin('move', moveDuration(dist, this._gait.speed * 1.3), {
      dist,
      onStep: opts.onStep || null,
      onLaunch: opts.onLaunch || null,
      onLand: opts.onLand || null,
      leap: this._gait.leap,
    });
  }

  async strike(targetSquare, opts = {}) {
    if (opts.close !== false) await this.approach(targetSquare, opts.range ?? MELEE_RANGE, opts);
    if (opts.onClose) opts.onClose();
    this.lookAtSquare(targetSquare);
    tileToWorld(targetSquare, this._to);
    this._from.copy(this.root.position);
    this.watch(this._to);

    // The lunge is a DISTANCE, not a share of the journey.
    //
    // It was 46% of the gap to the victim, which is harmless while something
    // closes to melee first and bounds that gap — and catastrophic the moment
    // something does not. A caster works from where it stands, so its gap is the
    // whole move: an Evensong Sorcerer casting seven tiles slid 3.22 units, most
    // of the way across the board, in the middle of a spell.
    const gap = this._from.distanceTo(this._to);
    const lunge = opts.lunge ?? LUNGE_LENGTH;
    this._lungeF = gap > 1e-4 ? Math.min(0.46, lunge / gap) : 0;
    this._pullF = gap > 1e-4 ? Math.min(0.10, PULL_LENGTH * (lunge / LUNGE_LENGTH) / gap) : 0;

    this.animator.play('windup', { fade: 0.10 });
    await this._begin('windup', TIMING.windup, { target: targetSquare });

    this.animator.play('strike', { fade: 0.05 });
    await this._begin('strike', TIMING.strike, {
      target: targetSquare,
      onContact: opts.onContact || null,
      advance: opts.advance !== false,
    });

    this.animator.play('recover', { fade: 0.08 });
    await this._begin('recover', TIMING.recover, { advance: opts.advance !== false });
    this.watch(null);
  }

  flinch(amount = 1, dur = TIMING.hurt) {
    this.hitFlash = 1;
    this.animator.flash(amount);
    this.animator.play('hurt', { fade: 0.06 });
    return this._begin('hurt', dur, { amount });
  }

  /** Keep whatever way the body is pointing now as its resting facing. */
  holdFacing() { this._baseFacing = this._targetFacing = this._facing; }

  /** Brace. Used by a king that has been answered for. */
  guard(on) {
    if (this._anim) return;
    this.animator.play(on ? 'guard' : this._idleState, { fade: 0.3 });
  }

  die(opts = {}) {
    this.alive = false;
    this.hitFlash = 1;
    const dir = opts.dir ?? (Math.random() - 0.5);
    this.animator.setDeathDir(dir);
    this.animator.play('death', { fade: 0.05 });
    this._killDir = dir;
    const keepBody = opts.keepBody !== false;
    return this._begin('die', keepBody ? TIMING.collapse : TIMING.collapse + TIMING.dissolve, {
      onCollapsed: opts.onCollapsed || null,
      onGone: opts.onGone || null,
      keepBody,
    });
  }

  /** Leave without dying — promotion consumes the footman rather than killing it. */
  dissolveOut() {
    this.alive = false;
    return this._begin('dissolveOut', 0.6);
  }

  /** An old corpse burning off the board. */
  fadeAway() {
    this._fade = 0.0001;
  }

  // ── frame ───────────────────────────────────────────────────────
  update(dt, t, camera) {
    const u = this.uniforms;
    u.uTime.value = t;

    this.hitFlash = Math.max(0, this.hitFlash - dt * 6.5);
    u.uHit.value = this.hitFlash;
    u.uSelect.value += ((this.selected ? 1 : 0) - u.uSelect.value) * (1 - Math.exp(-10 * dt));

    const a = this._anim;
    // Held across _finish(), which nulls this._anim on the last frame of a move
    // — and the drain below runs after it, so the final plant of every single
    // move was being thrown away.
    const onStep = a && a.onStep;
    if (a) {
      a.t += dt;
      const k = clamp01(a.t / a.dur);
      switch (a.kind) {
        case 'spawn': this._animSpawn(k); break;
        case 'move': this._animMove(k, a); break;
        case 'windup': this._animWindup(k); break;
        case 'strike': this._animStrike(k, a); break;
        case 'recover': this._animRecover(k, a); break;
        case 'hurt': this._animHurt(k, a); break;
        case 'die': this._animDie(k, a); break;
        case 'dissolveOut': this._animDissolveOut(k); break;
      }
      if (a.t >= a.dur) this._finish();
    } else if (!this.dead) {
      this.root.position.lerp(this._basePos, 1 - Math.exp(-10 * dt));
      this._targetFacing = this._baseFacing;
    }

    // Turn the body. Fast enough to read, slow enough to look deliberate.
    const df = shortAngle(this._targetFacing - this._facing);
    this._facing += df * (1 - Math.exp(-8 * dt));
    this.root.rotation.y = this._facing;

    // Badge: orbit it around the base so the body never hides it, and keep the
    // glyph upright from wherever the player is looking.
    if (camera && this.badge.visible) {
      // Face the viewer exactly, at any camera angle. The badge lives under a
      // root that yaws with the body, so undo that before applying the camera's
      // orientation — otherwise the glyph turns with the creature.
      camera.getWorldQuaternion(_bq);
      this.root.getWorldQuaternion(_rq).invert();
      this.badge.quaternion.copy(_rq).multiply(_bq);

      // Hold the same size on screen wherever the body stands, so a back-rank
      // badge reads as well as a front-rank one and neither depends on how far
      // the fit solve had to pull the camera back for this window.
      // Perspective divides by depth along the view axis, not by how far away
      // the piece is, so that is what the size has to track: measured by
      // distance instead, a badge out at the corner of a wide window came back
      // a tenth larger than one in the middle.
      const f = this.factory;
      _v2.copy(this.root.position);
      _v2.y += this.height;
      _v2.applyMatrix4(f.group.matrixWorld);
      const size = f.badgeUnit * Math.max(0.5, _v2.sub(f._camPos).dot(f._camDir));
      this.badge.scale.setScalar(size);

      // It rides above the head, so nothing can ever occlude it: anything
      // nearer to the camera is also lower on screen. How high depends on the
      // angle — looking straight down, a tall badge is thrown outward by
      // perspective, so it drops to just clear the crown. Growth is anchored to
      // the bottom edge, so a bigger badge rises off the head instead of
      // settling over it.
      _v1.set(0, 1, 0).applyQuaternion(_bq);
      const upright = Math.min(1, Math.abs(_v1.y));
      this.badge.position.y = this.height + 0.055 + 0.105 * upright
        + (size - BADGE_BASE) * 0.5;
    }

    // Head tracking: the target if there is one, otherwise the camera.
    if (this._lookTarget) {
      this._aimHead(this._lookTarget);
    } else if (camera && !this.dead) {
      camera.getWorldPosition(_v1);
      this._aimHead(_v1, 0.45);
    }

    this.animator.facing = this._facing;
    this.animator.update(dt, t, this.root.position);

    // Drain the frame's plants. This is the whole reason footsteps now line up:
    // the old path fired a fixed two sounds at fractions of the move's DURATION,
    // while the legs planted on gait-phase boundaries advanced by DISTANCE — so
    // a two-tile pawn took seven steps and was heard to take two, neither of
    // them where a foot met stone.
    const ff = this.animator.footfalls;
    if (ff.length && onStep) {
      for (let i = 0; i < ff.length; i++) onStep(ff[i]);
    }
  }

  _aimHead(worldPos, gain = 1) {
    _v1.copy(worldPos).sub(this.root.position);
    const yaw = shortAngle(Math.atan2(_v1.x, _v1.z) - this._facing);
    const flat = Math.hypot(_v1.x, _v1.z);
    const pitch = Math.atan2(_v1.y - this.height * 0.8, Math.max(0.2, flat));
    this.animator.lookAt(yaw * gain, -pitch * 0.5 * gain);
  }

  _animSpawn(k) {
    this.animator.setPhase(k);
    this.uniforms.uDissolve.value = Math.max(0, 1 - k * 1.4);
  }

  // A leap is three beats, not one slide: it gathers in place, flies, and lands
  // in place. Translating across the whole window is what made it look like a
  // walk that happened to be off the ground.
  static LEAP_LAUNCH = 0.20;
  static LEAP_TOUCH = 0.86;

  _animMove(k, a) {
    if (a.leap > 0.4) {
      const L = PieceRig.LEAP_LAUNCH, T = PieceRig.LEAP_TOUCH;
      // ballistic: constant horizontal speed between launch and touchdown
      const hk = clamp01((k - L) / (T - L));
      this.root.position.lerpVectors(this._from, this._to, hk);
      // a true parabola, not a sine — it leaves fast and falls fast
      this.root.position.y = 4 * hk * (1 - hk) * a.leap * (0.60 + a.dist * 0.13);
      this.animator.setPhase(k);

      if (!a.fired.launch && k >= L) {
        a.fired.launch = 1;
        if (a.onLaunch) a.onLaunch();
      }
      if (!a.fired.land && k >= T) {
        a.fired.land = 1;
        if (a.onLand) a.onLand();
      }
    } else {
      this.root.position.lerpVectors(this._from, this._to, travelProfile(k, a.dur));
      // A bow: step out of the straight line and back into it. Used when the
      // shortest path runs through somebody — a castling rook crosses the square
      // the king has just landed on, and used to walk 56 litres of itself
      // through it.
      if (a.bow) {
        // Fattened, not a plain sine. A sine is already closing at 90% of the
        // walk, and that is exactly where a castling rook draws level with the
        // king it is going round.
        const s = Math.pow(Math.sin(Math.PI * k), 0.55) * a.bow;
        this.root.position.x += a.bowX * s;
        this.root.position.z += a.bowZ * s;
      }
      this.root.position.y = 0;
      // Footfalls are no longer fired from here. They come from the animator,
      // at the phase the solver actually plants a foot — see _drainFootfalls.
    }
    if (k >= 1) {
      this.root.position.copy(this._to);
      this.root.position.y = 0;
    }
  }

  _animWindup(k) {
    this.animator.setPhase(k);
    const e = k * k;
    this.root.position.lerpVectors(this._from, this._to, -this._pullF * e);
  }

  _animStrike(k, a) {
    this.animator.setPhase(k);
    const e = easeOutCubic(k);
    const reach = a.advance ? this._lungeF : this._lungeF * 0.65;
    this.root.position.lerpVectors(this._from, this._to, -this._pullF + (reach + this._pullF) * e);
    if (!a.fired.contact && k >= TIMING.contactAt) {
      a.fired.contact = 1;
      if (a.onContact) a.onContact();
    }
  }

  _animRecover(k, a) {
    this.animator.setPhase(k);
    const e = easeOutCubic(k);
    const start = a.advance ? this._lungeF : this._lungeF * 0.65;
    this.root.position.lerpVectors(this._from, this._to, start * (1 - e));
    if (k >= 1) this.root.position.copy(this._basePos);
  }

  _animHurt(k, a) {
    this.animator.setPhase(k);
    this.uniforms.uBlood.value = Math.min(1, this.uniforms.uBlood.value + 0.004 * a.amount);
  }

  _animDie(k, a) {
    const u = this.uniforms;
    const collapseK = clamp01(a.t / TIMING.collapse);
    this.animator.setPhase(collapseK);

    u.uGrim.value = collapseK * 0.8;
    u.uBlood.value = Math.min(1, 0.35 + collapseK * 0.75);
    u.uRim.value = 0.22 * (1 - collapseK * 0.75);

    if (!a.keepBody) {
      const dK = clamp01((a.t - TIMING.collapse * 0.55) / TIMING.dissolve);
      u.uDissolve.value = dK;
      this.blobMat.opacity = 0.62 * (1 - dK);
    } else {
      this.blobMat.opacity = 0.62 - collapseK * 0.28;
    }

    if (!a.fired.collapsed && collapseK >= 0.34) {
      a.fired.collapsed = 1;
      if (a.onCollapsed) a.onCollapsed();
    }
    if (!a.fired.gone && collapseK >= 0.80) {
      a.fired.gone = 1;
      if (a.onGone) a.onGone();
    }
    if (k >= 1) {
      this.dead = true;
      if (!a.keepBody) this.root.visible = false;
    }
  }

  _animDissolveOut(k) {
    const u = this.uniforms;
    u.uDissolve.value = k;
    this.root.position.y = k * 0.28;
    this.blobMat.opacity = 0.62 * (1 - k);
    if (k >= 1) { this.dead = true; this.root.visible = false; }
  }

  /** Corpses stop animating; they only settle, and eventually burn off. */
  updateCorpse(dt, t) {
    this.uniforms.uTime.value = t;
    if (this._fade > 0) {
      this._fade = Math.min(1, this._fade + dt * 0.75);
      this.uniforms.uDissolve.value = this._fade;
      this.blobMat.opacity = 0.34 * (1 - this._fade);
      if (this._fade >= 1) this.gone = true;
    }
  }

  dispose() {
    this.material.dispose();
    this.depthMaterial.dispose();
    this.blobMat.dispose();
    this.badgeMat.dispose();
    this.mesh.geometry.dispose();
    // Every body is baked with its own skeleton, and three.js gives every
    // skeleton its own bone DataTexture. Disposing a material does not touch the
    // textures hanging off it, so each rebuild of the board stranded exactly one
    // texture per piece — measured at 32 a rebuild, climbing past the audit's own
    // resident-texture ceiling after a dozen new games.
    this.rig.skeleton?.dispose?.();
  }
}
