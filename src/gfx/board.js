import * as THREE from '../../vendor/three.module.js';
import { TEXTURE, FACTIONS } from '../data/manifest.js';

export const TILE = 1.0;
export const BOARD_HALF = 4 * TILE;
/**
 * The single authoritative height of the walking surface. Tiles are 0.22 thick
 * and centred on y=0, so their tops sit here. Everything that stands on, marks,
 * or hovers over the board is layered off this one number.
 */
export const SURFACE_Y = 0.11;
export const LAYER = {
  blood: SURFACE_Y + 0.014,
  overlay: SURFACE_Y + 0.021,
  pieces: SURFACE_Y + 0.001,
};

const _v = new THREE.Vector3();
const _c = new THREE.Color();

/** Seconds between uploads of the stain canvas. See `_syncBlood`. */
const BLOOD_UPLOAD_PERIOD = 0.1;

/**
 * Where on the stain canvas a world point lands. Returns null off the board.
 *
 * The canvas is uploaded flipped — THREE.CanvasTexture sets flipY, which is what
 * makes an image look upright on a plane's default UVs — so the texture's v = 0
 * is the canvas's LAST row, not its first. Painting straight at `v * size` put
 * every drop on the wrong side of the causeway: a body that fell on the first
 * rank pooled on the eighth, and the blood always ran from whoever was standing
 * opposite. Rank mirrored, file correct, which is why it read as "the other
 * side" rather than as noise.
 *
 * Exported for the test: this is arithmetic, and it can be checked without a
 * canvas, a renderer or a screen.
 */
export function bloodCanvasPoint(worldX, worldZ, size) {
  const u = worldX / (TILE * 8) + 0.5;
  const v = 0.5 - worldZ / (TILE * 8);
  if (u < -0.06 || u > 1.06 || v < -0.06 || v > 1.06) return null;
  return { cx: u * size, cy: (1 - v) * size };
}

/** Engine square index (0 = a1, 63 = h8) -> world position of the tile centre. */
export function tileToWorld(i, out = new THREE.Vector3()) {
  return out.set(((i & 7) - 3.5) * TILE, 0, (3.5 - (i >> 3)) * TILE);
}

/** World point -> engine square index, or -1 if off the board. */
export function worldToTile(p) {
  const f = Math.floor(p.x / TILE + 4);
  const r = Math.floor(3.5 - p.z / TILE + 0.5);
  if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
  return (r << 3) | f;
}

// Deterministic per-tile jitter so the causeway is broken but never re-rolls.
function hash01(n) {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const OVERLAY_VERT = /* glsl */`
  attribute vec4 aState;      // x select, y legal, z threat, w lastmove
  attribute float aIndex;
  attribute float aHover;
  varying vec2 vUv;
  varying vec4 vState;
  varying float vIndex;
  varying float vHover;
  void main() {
    vUv = uv;
    vState = aState;
    vIndex = aIndex;
    vHover = aHover;
    vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const OVERLAY_FRAG = /* glsl */`
  precision highp float;
  uniform float uTime;
  uniform vec3 uSelect;
  uniform vec3 uLegal;
  uniform vec3 uThreat;
  uniform vec3 uLast;
  uniform vec3 uHover;
  varying vec2 vUv;
  varying vec4 vState;
  varying float vIndex;
  varying float vHover;

  /** Corner brackets — a cursor, not another ring to confuse with the others. */
  float brackets(vec2 uv, float len, float thick) {
    vec2 e = min(uv, 1.0 - uv);
    float d = min(e.x, e.y);
    float onEdge = smoothstep(thick, thick * 0.3, d);
    float nearCorner = step(max(e.x, e.y), len);
    return onEdge * nearCorner;
  }

  float ring(vec2 uv, float r, float w) {
    float d = length(uv - 0.5);
    return smoothstep(w, 0.0, abs(d - r));
  }
  float frame(vec2 uv, float t) {
    vec2 e = min(uv, 1.0 - uv);
    float d = min(e.x, e.y);
    return smoothstep(t, t * 0.35, d);
  }

  void main() {
    vec3 col = vec3(0.0);
    float a = 0.0;

    // legal destination: a low sunken glyph that breathes
    if (vState.y > 0.001) {
      float pulse = 0.72 + 0.28 * sin(uTime * 2.6 + vIndex * 0.9);
      float dot_ = smoothstep(0.19, 0.05, length(vUv - 0.5));
      float rim = ring(vUv, 0.40, 0.035);
      float m = (dot_ * 0.85 + rim * 0.5) * pulse * vState.y;
      col += uLegal * m; a = max(a, m * 0.85);
    }
    // capture target: a bleeding frame with cross-hatch
    if (vState.z > 0.001) {
      float pulse = 0.6 + 0.4 * sin(uTime * 7.0 + vIndex);
      float f = frame(vUv, 0.16);
      vec2 q = vUv - 0.5;
      float x = smoothstep(0.035, 0.0, abs(abs(q.x) - abs(q.y))) * step(length(q), 0.42);
      float m = (f * 1.0 + x * 0.55) * pulse * vState.z;
      col += uThreat * m; a = max(a, m);
    }
    // origin of the selected piece
    if (vState.x > 0.001) {
      float f = frame(vUv, 0.1);
      float sweep = 0.5 + 0.5 * sin(uTime * 3.4);
      float m = f * (0.7 + 0.3 * sweep) * vState.x;
      col += uSelect * m; a = max(a, m);
    }
    // last move trail
    if (vState.w > 0.001) {
      float f = frame(vUv, 0.055);
      float m = f * vState.w * 0.85;
      col += uLast * m; a = max(a, m * 0.7);
    }

    // pointer / keyboard cursor
    if (vHover > 0.001) {
      float b = brackets(vUv, 0.30, 0.055);
      float pulse = 0.78 + 0.22 * sin(uTime * 4.4);
      float m = b * pulse * vHover;
      col += uHover * m * 1.35; a = max(a, m * 0.95);
    }

    if (a < 0.004) discard;
    gl_FragColor = vec4(col, a);
  }
`;

export class Arena {
  constructor(scene, textures, opts = {}) {
    this.scene = scene;
    this.tex = textures;
    this.quality = opts.quality || 'high';
    this.group = new THREE.Group();
    this.group.name = 'arena';
    scene.add(this.group);

    this._time = 0;
    this._state = new Float32Array(64 * 4);
    this._hover = new Float32Array(64);
    this._hoverSquare = -1;
    this._flicker = [];
    this._disposables = [];

    this._buildFloor();
    this._buildTiles();
    this._buildOverlay();
    this._buildBloodLayer();
    this._buildRim();
    this._buildArchitecture();
    this._buildBackdrop();
    this._buildLights();
    this._buildAsh();
  }

  _track(...objs) { this._disposables.push(...objs); return objs[0]; }

  _repeat(tex, n) {
    const t = tex.clone();
    t.needsUpdate = true;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(n, n);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    this._track(t);
    return t;
  }

  // ── the causeway the board sits on ──────────────────────────────
  _buildFloor() {
    const g = new THREE.PlaneGeometry(70, 70, 1, 1);
    g.rotateX(-Math.PI / 2);
    // Material colours here are MULTIPLIERS over an already-dark albedo map
    // (the flagstone plate averages ~0.09 linear). Keep them near white and let
    // the lighting make the causeway dark, not the albedo.
    const m = new THREE.MeshStandardMaterial({
      map: this._repeat(this.tex.flagstone, 22),
      color: 0x8d8375,
      roughness: 0.98,
      metalness: 0.0,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.y = -0.26;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this._track(g, m);
  }

  // ── 64 broken flagstones ────────────────────────────────────────
  _buildTiles() {
    const g = new THREE.BoxGeometry(TILE * 0.985, 0.22, TILE * 0.985);
    const m = new THREE.MeshStandardMaterial({
      map: this._repeat(this.tex.flagstone, 1),
      roughness: 0.92,
      metalness: 0.03,
      vertexColors: false,
    });
    const mesh = new THREE.InstancedMesh(g, m, 64);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const dummy = new THREE.Object3D();
    const light = new THREE.Color(0xd8cab3);   // bone-lit stone
    const dark = new THREE.Color(0x7a6e5d);    // char-stained stone, ~2:1 darker

    this.tileHeights = new Float32Array(64);
    for (let i = 0; i < 64; i++) {
      const f = i & 7, r = i >> 3;
      tileToWorld(i, _v);
      const h = (hash01(i * 3.1) - 0.5) * 0.014;
      this.tileHeights[i] = h;
      dummy.position.set(_v.x, h, _v.z);
      dummy.rotation.set(
        (hash01(i * 7.7) - 0.5) * 0.022,
        (hash01(i * 11.3) - 0.5) * 0.05,
        (hash01(i * 5.9) - 0.5) * 0.022,
      );
      const s = 1 - hash01(i * 2.3) * 0.02;
      dummy.scale.set(s, 1, s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      const isLight = ((f + r) & 1) === 1;
      _c.copy(isLight ? light : dark);
      const grime = 0.86 + hash01(i * 13.7) * 0.22;
      _c.multiplyScalar(grime);
      mesh.setColorAt(i, _c);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    this.tiles = mesh;
    this.group.add(mesh);
    this._track(g, m);
  }

  // ── state overlay (select / legal / threat / last) ──────────────
  _buildOverlay() {
    const g = new THREE.PlaneGeometry(TILE, TILE);
    g.rotateX(-Math.PI / 2);
    const state = new THREE.InstancedBufferAttribute(this._state, 4);
    state.setUsage(THREE.DynamicDrawUsage);
    const index = new THREE.InstancedBufferAttribute(new Float32Array(64).map((_, i) => i), 1);
    const hover = new THREE.InstancedBufferAttribute(this._hover, 1);
    hover.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aState', state);
    g.setAttribute('aIndex', index);
    g.setAttribute('aHover', hover);

    const m = new THREE.ShaderMaterial({
      vertexShader: OVERLAY_VERT,
      fragmentShader: OVERLAY_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uSelect: { value: new THREE.Color(0xffb066) },
        uLegal: { value: new THREE.Color(0xc98a44) },
        uThreat: { value: new THREE.Color(0xd41f2c) },
        uLast: { value: new THREE.Color(0x6f8f86) },
        uHover: { value: new THREE.Color(0xfff0d0) },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });

    const mesh = new THREE.InstancedMesh(g, m, 64);
    mesh.frustumCulled = false;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 64; i++) {
      tileToWorld(i, _v);
      dummy.position.set(_v.x, LAYER.overlay, _v.z);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;

    this.overlay = mesh;
    this.overlayAttr = state;
    this.hoverAttr = hover;
    this.overlayMat = m;
    this.group.add(mesh);
    this._track(g, m);
  }

  /** Blood accrues on the stones and never washes off. */
  _buildBloodLayer() {
    const size = 1024;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const ctx = cv.getContext('2d', { willReadFrequently: false });
    ctx.clearRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;

    const g = new THREE.PlaneGeometry(TILE * 8, TILE * 8);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false,
      blending: THREE.NormalBlending, opacity: 1,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.y = LAYER.blood;
    mesh.renderOrder = 2;
    this.group.add(mesh);

    this.blood = { canvas: cv, ctx, tex, mesh, size, count: 0, sinceDry: 0, dirty: false, sinceUpload: 9 };
    this._track(g, m, tex);
  }

  /**
   * Paint a persistent gore stain at a board square.
   * `amount` 0..2 scales radius and splatter count. `hue` picks the faction's ichor.
   */
  stainTile(squareIndex, amount = 1, colorHex = 0x8e1420, seed = Math.random()) {
    const f = squareIndex & 7, r = squareIndex >> 3;
    // Jitter within the tile: a kill lands where the body fell, not on a grid.
    const jx = (seed * 7.13 % 1 - 0.5) * 0.42;
    const jz = (seed * 3.71 % 1 - 0.5) * 0.42;
    this.stainWorld((f - 3.5 + jx) * TILE, (3.5 - r + jz) * TILE, amount, colorHex, seed);
  }

  /**
   * Paint a stain at a world XZ point. This is the real entry point — blood
   * lands where it lands.
   */
  stainWorld(worldX, worldZ, amount = 1, colorHex = 0x8e1420, seed = Math.random()) {
    const { ctx, size, tex } = this.blood;
    const p = bloodCanvasPoint(worldX, worldZ, size);
    if (!p) return;
    const { cx, cy } = p;
    const px = size / 8;

    const col = new THREE.Color(colorHex);
    const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;

    let s = seed;
    const rnd = () => (s = (s * 16807 + 0.371) % 1);

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';

    // core pool
    const R = px * (0.17 + 0.19 * amount);
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    grad.addColorStop(0, `rgba(${rgb},0.98)`);
    grad.addColorStop(0.42, `rgba(${rgb},0.78)`);
    grad.addColorStop(0.78, `rgba(${rgb},0.34)`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    // irregular lobed pool rather than a clean disc
    const lobes = 11;
    for (let i = 0; i <= lobes; i++) {
      const a = (i / lobes) * Math.PI * 2;
      const rr = R * (0.52 + rnd() * 0.78);
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    // cast-off droplets
    const drops = Math.round(14 * amount) + 6;
    for (let i = 0; i < drops; i++) {
      const a = rnd() * Math.PI * 2;
      const d = px * (0.2 + rnd() * 0.95 * amount);
      const rr = px * (0.012 + rnd() * 0.055 * amount);
      ctx.fillStyle = `rgba(${rgb},${0.35 + rnd() * 0.5})`;
      ctx.beginPath();
      ctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rr, rr * (0.5 + rnd()), a, 0, Math.PI * 2);
      ctx.fill();
    }

    // an arterial streak, because something let go
    if (amount > 0.7) {
      const a = rnd() * Math.PI * 2;
      const len = px * (0.5 + rnd() * 0.9);
      ctx.strokeStyle = `rgba(${rgb},0.55)`;
      ctx.lineWidth = px * 0.03;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(
        cx + Math.cos(a) * len * 0.6 + (rnd() - 0.5) * px * 0.3,
        cy + Math.sin(a) * len * 0.6 + (rnd() - 0.5) * px * 0.3,
        cx + Math.cos(a) * len, cy + Math.sin(a) * len,
      );
      ctx.stroke();
    }

    // wet sheen: a bright rim just inside the pool, so it reads as fluid on
    // near-black stone instead of as a hole punched in the board
    // A wet highlight offset from the pool centre, shaped by the same lobes so
    // it never reads as a perfect circle.
    const hx = cx - R * 0.26, hy = cy - R * 0.24;
    const sheen = ctx.createRadialGradient(hx, hy, R * 0.03, hx, hy, R * 0.7);
    sheen.addColorStop(0, `rgba(${Math.min(255, Math.round(col.r * 255) + 70)},${Math.min(255, Math.round(col.g * 255) + 26)},${Math.min(255, Math.round(col.b * 255) + 26)},0.42)`);
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = sheen;
    ctx.beginPath();
    for (let i = 0; i <= lobes; i++) {
      const a = (i / lobes) * Math.PI * 2 + 0.4;
      const rr = R * 0.72 * (0.6 + ((seed * (i + 3) * 13.1) % 1) * 0.55);
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.restore();
    this.blood.dirty = true;
    this.blood.count++;

    // Blood dries. Without this the causeway saturates to a flat red carpet
    // after a dozen kills and the board stops reading as a board.
    if (++this.blood.sinceDry >= 70) {
      this.blood.sinceDry = 0;
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.13)';
      ctx.fillRect(0, 0, size, size);
      ctx.restore();
    }
  }

  clearBlood() {
    const { ctx, size, tex } = this.blood;
    ctx.clearRect(0, 0, size, size);
    tex.needsUpdate = true;
    this.blood.count = 0;
    this.blood.sinceDry = 0;
    this.blood.dirty = false;
    this.blood.sinceUpload = 0;
  }

  /**
   * Hand the stain canvas to the GPU, but not more than ten times a second.
   *
   * The canvas is a megabyte of texture and every upload regenerates its whole
   * mip chain. One spray marks the stones on thirty consecutive frames, and
   * paying for thirty uploads to show what is really one accumulating pool is
   * the part a phone feels. Blood only ever adds to itself and never animates,
   * so a stain that lands a frame or two late is a stain nobody can tell from
   * one that landed on time.
   */
  _syncBlood(dt) {
    const b = this.blood;
    b.sinceUpload += dt;
    if (!b.dirty || b.sinceUpload < BLOOD_UPLOAD_PERIOD) return;
    b.tex.needsUpdate = true;
    b.dirty = false;
    b.sinceUpload = 0;
  }

  // ── board rim ───────────────────────────────────────────────────
  _buildRim() {
    const wallTex = this._repeat(this.tex.ruinWall, 4);
    const m = new THREE.MeshStandardMaterial({
      map: wallTex, color: 0xc4b7a6, roughness: 0.95, metalness: 0.06,
    });
    const rim = new THREE.Group();
    const T = 0.34, H = 0.30, L = TILE * 8 + T * 2;
    const specs = [
      [0, 0, -(BOARD_HALF + T / 2), L, T],
      [0, 0, (BOARD_HALF + T / 2), L, T],
      [-(BOARD_HALF + T / 2), 0, 0, T, TILE * 8],
      [(BOARD_HALF + T / 2), 0, 0, T, TILE * 8],
    ];
    for (const [x, , z, w, d] of specs) {
      const g = new THREE.BoxGeometry(w, H, d);
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(x, -0.06, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      rim.add(mesh);
      this._track(g);
    }
    // corner cairns
    const cg = new THREE.CylinderGeometry(0.2, 0.26, 0.62, 6);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const mesh = new THREE.Mesh(cg, m);
      mesh.position.set(sx * (BOARD_HALF + 0.17), 0.05, sz * (BOARD_HALF + 0.17));
      mesh.rotation.y = Math.random() * Math.PI;
      mesh.castShadow = true; mesh.receiveShadow = true;
      rim.add(mesh);
    }
    this.group.add(rim);
    this._track(cg, m);
  }

  // ── columns, tombs, sconces ─────────────────────────────────────
  _buildArchitecture() {
    const basalt = new THREE.MeshStandardMaterial({
      map: this._repeat(this.tex.basalt, 2), color: 0x9c9184, roughness: 0.94, metalness: 0.05,
    });
    const tomb = new THREE.MeshStandardMaterial({
      map: this._repeat(this.tex.tombBasalt, 2), color: 0xc6bcae, roughness: 0.96, metalness: 0.04,
    });
    const iron = new THREE.MeshStandardMaterial({
      map: this._repeat(this.tex.iron, 1), color: 0x9c9186, roughness: 0.62, metalness: 0.65,
    });
    this._track(basalt, tomb, iron);

    const arch = new THREE.Group();

    // four cathedral columns, deliberately unequal — three still stand
    const colPositions = [[-6.6, -6.6, 1], [6.6, -6.6, 1], [-6.6, 6.6, 0.62], [6.6, 6.6, 1]];
    for (const [x, z, scale] of colPositions) {
      arch.add(this._column(basalt, x, z, scale));
    }

    // crypt tombs flanking the causeway — where the dead get stacked
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const g = new THREE.BoxGeometry(1.5, 0.62, 2.5);
        const mesh = new THREE.Mesh(g, tomb);
        mesh.position.set(sx * (BOARD_HALF + 1.75), 0.05, -3.0 + i * 3.0);
        mesh.rotation.y = (Math.random() - 0.5) * 0.09;
        mesh.castShadow = true; mesh.receiveShadow = true;
        arch.add(mesh);
        const lg = new THREE.BoxGeometry(1.62, 0.14, 2.62);
        const lid = new THREE.Mesh(lg, tomb);
        lid.position.set(mesh.position.x + (Math.random() - 0.5) * 0.3, 0.42, mesh.position.z + (Math.random() - 0.5) * 0.2);
        lid.rotation.y = mesh.rotation.y + (Math.random() - 0.5) * 0.2;
        lid.castShadow = true; lid.receiveShadow = true;
        arch.add(lid);
        this._track(g, lg);
      }
    }

    // ember sconces: the only real light on the causeway
    this.sconces = [];
    const sconceSpots = [
      [-5.4, -5.4], [5.4, -5.4], [-5.4, 5.4], [5.4, 5.4],
      [0, -7.4], [0, 7.4],
    ];
    for (const [x, z] of sconceSpots) {
      arch.add(this._sconce(iron, x, z));
    }

    this.group.add(arch);
  }

  _column(mat, x, z, scale) {
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.78, 0.42, 8), mat);
    base.position.y = 0.21; g.add(base);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.52, 6.4 * scale, 10, 1, true), mat);
    shaft.position.y = 0.42 + 3.2 * scale; g.add(shaft);
    // fluting: thin ribs so the silhouette reads at distance
    const rib = new THREE.BoxGeometry(0.07, 6.2 * scale, 0.07);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = new THREE.Mesh(rib, mat);
      r.position.set(Math.cos(a) * 0.47, 0.42 + 3.15 * scale, Math.sin(a) * 0.47);
      g.add(r);
    }
    if (scale > 0.8) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.5, 0.55, 8), mat);
      cap.position.y = 0.42 + 6.4 * scale + 0.27; g.add(cap);
      cap.castShadow = true;
    } else {
      // sheared off; rubble at the foot
      for (let i = 0; i < 4; i++) {
        const rg = new THREE.BoxGeometry(0.3 + Math.random() * 0.5, 0.24, 0.3 + Math.random() * 0.4);
        const r = new THREE.Mesh(rg, mat);
        r.position.set((Math.random() - 0.5) * 2.4, 0.1, (Math.random() - 0.5) * 2.4);
        r.rotation.set(Math.random(), Math.random(), Math.random());
        r.castShadow = true; r.receiveShadow = true;
        g.add(r); this._track(rg);
      }
    }
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    g.position.set(x, 0, z);
    g.rotation.y = Math.random() * Math.PI;
    this._track(rib);
    return g;
  }

  /**
   * A teardrop flame, drawn once. The sconces previously used an untextured
   * SpriteMaterial, which renders as a literal square — this is the fix.
   */
  _flameTexture() {
    if (this._flameTex) return this._flameTex;
    const S = 128;
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const c = cv.getContext('2d');

    // Teardrop: wide and round at the base, drawn to a point at the tip.
    for (let y = 0; y < S; y++) {
      const t = y / (S - 1);              // 0 = tip, 1 = base
      // width profile — pinched at the top, bulging low, tucked at the very base
      const w = Math.pow(t, 0.62) * (1 - Math.pow(Math.max(0, t - 0.82) / 0.18, 2) * 0.55);
      const halfW = w * S * 0.42;
      if (halfW < 0.5) continue;
      const cx = S / 2;
      const grad = c.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
      // hotter toward the core and toward the base
      const heat = Math.pow(t, 0.8);
      const coreA = 0.30 + heat * 0.70;
      grad.addColorStop(0.00, 'rgba(255,90,10,0)');
      grad.addColorStop(0.22, `rgba(255,${Math.round(70 + heat * 60)},18,${(coreA * 0.35).toFixed(3)})`);
      grad.addColorStop(0.50, `rgba(255,${Math.round(190 + heat * 55)},${Math.round(120 + heat * 110)},${coreA.toFixed(3)})`);
      grad.addColorStop(0.78, `rgba(255,${Math.round(70 + heat * 60)},18,${(coreA * 0.35).toFixed(3)})`);
      grad.addColorStop(1.00, 'rgba(255,90,10,0)');
      c.fillStyle = grad;
      c.fillRect(cx - halfW, y, halfW * 2, 1);
    }

    // a soft heat bloom so it does not end on a hard silhouette
    c.globalCompositeOperation = 'lighter';
    const halo = c.createRadialGradient(S / 2, S * 0.76, 0, S / 2, S * 0.76, S * 0.44);
    halo.addColorStop(0, 'rgba(255,170,80,0.42)');
    halo.addColorStop(0.5, 'rgba(255,110,30,0.13)');
    halo.addColorStop(1, 'rgba(255,90,10,0)');
    c.fillStyle = halo;
    c.fillRect(0, 0, S, S);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this._flameTex = tex;
    this._track(tex);
    return tex;
  }

  _sconce(mat, x, z) {
    const g = new THREE.Group();
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 2.1, 6), mat);
    post.position.y = 1.05; post.castShadow = true; g.add(post);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.11, 0.22, 8), mat);
    bowl.position.y = 2.16; bowl.castShadow = true; g.add(bowl);

    const light = new THREE.PointLight(0xff7a2e, 2.2, 8.5, 2.0);
    light.position.set(0, 2.42, 0);
    if (this.quality === 'high') {
      light.castShadow = false; // point shadows are the single most expensive thing here
    }
    g.add(light);

    // the tallow stub the flame actually sits on
    const wax = new THREE.Mesh(
      new THREE.CylinderGeometry(0.075, 0.095, 0.17, 7),
      new THREE.MeshStandardMaterial({ color: 0xc9b48c, roughness: 0.86, metalness: 0.0 }),
    );
    wax.position.y = 2.30;
    wax.castShadow = true;
    g.add(wax);
    this._track(wax.material);

    // Three layered flames at different scales and phases: an outer envelope, a
    // body, and a small white-hot core. One sprite reads flat; three breathe.
    const flameTex = this._flameTexture();
    const layers = [];
    const spec = [
      { s: [0.32, 0.54], col: 0xff5a12, op: 0.44, rate: 1.00 },
      { s: [0.20, 0.36], col: 0xffa64a, op: 0.72, rate: 1.63 },
      { s: [0.095, 0.19], col: 0xfff2d2, op: 0.92, rate: 2.41 },
    ];
    for (const sp of spec) {
      const m = new THREE.SpriteMaterial({
        map: flameTex, color: sp.col, transparent: true, opacity: sp.op,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true,
        toneMapped: false, rotation: 0,
      });
      const spr = new THREE.Sprite(m);
      spr.scale.set(sp.s[0], sp.s[1], 1);
      spr.center.set(0.5, 0.04);               // pivot at the wick, so it dances from the base
      spr.position.y = 2.395;
      spr.renderOrder = 9;
      g.add(spr);
      layers.push({ spr, base: sp.s, op: sp.op, rate: sp.rate });
      this._track(m);
    }

    g.position.set(x, 0, z);
    this.sconces.push({
      light, layers, base: 2.2,
      seed: Math.random() * 100,
      pos: new THREE.Vector3(x, 2.42, z),
    });
    return g;
  }

  // ── backdrop + sky ──────────────────────────────────────────────
  _buildBackdrop() {
    const t = this.tex.backdrop.clone();
    t.needsUpdate = true;
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.repeat.x = 3;
    const g = new THREE.CylinderGeometry(30, 30, 26, 40, 1, true);
    const m = new THREE.MeshBasicMaterial({
      map: t, side: THREE.BackSide, color: 0x8a7f70, fog: true,
      transparent: true, opacity: 0.9, depthWrite: false,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.y = 8;
    mesh.renderOrder = -10;
    this.group.add(mesh);
    this._track(g, m, t);

    // a hanging pall of smoke above the causeway
    const pt = this.tex.threshold.clone();
    pt.needsUpdate = true;
    pt.colorSpace = THREE.SRGBColorSpace;
    const pg = new THREE.PlaneGeometry(60, 60);
    pg.rotateX(Math.PI / 2);
    const pm = new THREE.MeshBasicMaterial({
      map: pt, transparent: true, opacity: 0.30, color: 0x6a5c50,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    const pall = new THREE.Mesh(pg, pm);
    pall.position.y = 13;
    pall.renderOrder = -9;
    this.group.add(pall);
    this.pall = pall;
    this._track(pg, pm, pt);
  }

  // ── lighting ────────────────────────────────────────────────────
  _buildLights() {
    const amb = new THREE.AmbientLight(0x59647f, 2.45);
    this.scene.add(amb);

    const hemi = new THREE.HemisphereLight(0x6f7d9a, 0x2e231c, 1.45);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffe6cc, 3.35);
    key.position.set(6.5, 13, 8.5);
    key.castShadow = true;
    const S = this.quality === 'high' ? 2048 : this.quality === 'medium' ? 1024 : 512;
    key.shadow.mapSize.set(S, S);
    key.shadow.camera.left = -9; key.shadow.camera.right = 9;
    key.shadow.camera.top = 9; key.shadow.camera.bottom = -9;
    key.shadow.camera.near = 1; key.shadow.camera.far = 34;
    key.shadow.bias = -0.0016;
    key.shadow.normalBias = 0.028;
    key.shadow.radius = 2.4;
    this.scene.add(key);
    this.keyLight = key;

    // A cool back fill so a body turned away from the key never goes to pure
    // black — the causeway is dark, but the dead still have to be readable.
    const back = new THREE.DirectionalLight(0x9fc4ff, 1.45);
    back.position.set(-5, 8, -9);
    this.scene.add(back);
    this.backLight = back;

    // faction rim lights: warm behind White's back rank, cold behind Black's
    const warm = new THREE.PointLight(FACTIONS[0].rimLight, 1.7, 20, 1.7);
    warm.position.set(0, 3.2, 9.5);
    this.scene.add(warm);
    const cold = new THREE.PointLight(FACTIONS[1].rimLight, 1.5, 20, 1.7);
    cold.position.set(0, 3.2, -9.5);
    this.scene.add(cold);
    this.rimLights = [warm, cold];

    // a low blood-red fill that swells when something dies
    const gore = new THREE.PointLight(0xd41220, 0.0, 16, 2.0);
    gore.position.set(0, 1.4, 0);
    this.scene.add(gore);
    this.goreLight = gore;
    this._goreLevel = 0;
  }

  // ── falling ash ─────────────────────────────────────────────────
  _buildAsh() {
    // Additive points are pure overdraw. Two thousand of them cost more fill
    // than the entire board, and a dense field of bright specks is also what
    // makes a half-res bloom look like a grid.
    const N = this.quality === 'low' ? 220 : this.quality === 'medium' ? 420 : 680;
    const pos = new Float32Array(N * 3);
    const spd = new Float32Array(N);
    const siz = new Float32Array(N);
    const pha = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 34;
      pos[i * 3 + 1] = Math.random() * 16;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 34;
      spd[i] = 0.16 + Math.random() * 0.5;
      // Smaller, and only a few are live embers — the rest are dull ash.
      siz[i] = 0.5 + Math.random() * 1.7;
      pha[i] = Math.random() * 6.283;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSpeed', new THREE.BufferAttribute(spd, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(siz, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(pha, 1));

    const m = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 }, uEmber: { value: new THREE.Color(0xff7a34) } },
      vertexShader: /* glsl */`
        attribute float aSpeed; attribute float aSize; attribute float aPhase;
        uniform float uTime; uniform float uPR;
        varying float vE; varying float vA;
        void main(){
          vec3 p = position;
          float fall = mod(p.y - uTime * aSpeed, 16.0);
          p.y = fall;
          p.x += sin(uTime * 0.28 + aPhase) * 1.1 + sin(uTime * 0.9 + aPhase * 3.0) * 0.16;
          p.z += cos(uTime * 0.21 + aPhase * 1.7) * 0.9;
          vE = step(1.94, aSize);            // only the largest motes are live embers
          vA = smoothstep(0.0, 2.0, fall) * smoothstep(16.0, 11.0, fall);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = aSize * uPR * (26.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        precision mediump float;
        uniform vec3 uEmber; varying float vE; varying float vA;
        void main(){
          vec2 q = gl_PointCoord - 0.5;
          float d = smoothstep(0.5, 0.06, length(q));
          if (d < 0.02) discard;
          vec3 col = mix(vec3(0.42,0.40,0.38), uEmber, vE);
          gl_FragColor = vec4(col, d * vA * mix(0.26, 0.85, vE));
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(g, m);
    pts.frustumCulled = false;
    this.group.add(pts);
    this.ash = { points: pts, mat: m };
    this._track(g, m);
  }

  // ── per-tile highlight state ────────────────────────────────────
  setTileState(i, select, legal, threat, last) {
    const o = i * 4;
    this._state[o] = select; this._state[o + 1] = legal;
    this._state[o + 2] = threat; this._state[o + 3] = last;
    this.overlayAttr.needsUpdate = true;
  }

  /** Mark the square the pointer or the keyboard cursor is on. -1 clears it. */
  setHoverSquare(i) {
    if (i === this._hoverSquare) return;
    if (this._hoverSquare >= 0) this._hover[this._hoverSquare] = 0;
    this._hoverSquare = i;
    if (i >= 0) this._hover[i] = 1;
    this.hoverAttr.needsUpdate = true;
  }

  clearTileStates(keepLast = true) {
    for (let i = 0; i < 64; i++) {
      const o = i * 4;
      this._state[o] = 0; this._state[o + 1] = 0; this._state[o + 2] = 0;
      if (!keepLast) this._state[o + 3] = 0;
    }
    this.overlayAttr.needsUpdate = true;
  }

  /** Swell the crimson fill light; decays on its own. */
  pulseGore(amount = 1) {
    this._goreLevel = Math.min(2.5, this._goreLevel + amount);
  }

  setPixelRatio(pr) { this.ash.mat.uniforms.uPR.value = pr; }

  update(dt, t) {
    this._time = t;
    this.overlayMat.uniforms.uTime.value = t;
    this.ash.mat.uniforms.uTime.value = t;

    for (const s of this.sconces) {
      const n = Math.sin(t * 11.3 + s.seed) * 0.5 + Math.sin(t * 27.1 + s.seed * 2.3) * 0.3
        + Math.sin(t * 3.7 + s.seed) * 0.2;
      const k = 1 + n * 0.22;
      s.light.intensity = s.base * k;
      // the light rides up and down with the flame it belongs to
      s.light.position.y = 2.42 + n * 0.035;

      for (let i = 0; i < s.layers.length; i++) {
        const L = s.layers[i];
        const ph = t * L.rate * 5.2 + s.seed * (i + 1.7);
        const wob = Math.sin(ph) * 0.5 + Math.sin(ph * 2.31 + 1.1) * 0.32 + Math.sin(ph * 0.61) * 0.18;
        const stretch = 1 + wob * 0.20 + n * 0.10;
        L.spr.scale.set(L.base[0] * (1 - wob * 0.10), L.base[1] * stretch, 1);
        // lean: the flame is pushed around by the draught coming off the causeway
        L.spr.material.rotation = wob * 0.16 + Math.sin(t * 0.8 + s.seed) * 0.06;
        L.spr.material.opacity = L.op * (0.72 + 0.28 * (0.5 + wob * 0.5)) * (0.85 + n * 0.15);
        L.spr.position.x = Math.sin(ph * 0.73) * 0.012 * (i + 1);
      }
    }

    this._syncBlood(dt);

    this._goreLevel = Math.max(0, this._goreLevel - dt * 2.1);
    this.goreLight.intensity = this._goreLevel * 5.5;

    if (this.pall) this.pall.rotation.y += dt * 0.006;
  }

  dispose() {
    for (const d of this._disposables) if (d && d.dispose) d.dispose();
    this.scene.remove(this.group);
    this.group.traverse((o) => { if (o.isMesh || o.isPoints) { o.geometry?.dispose?.(); } });
  }
}
