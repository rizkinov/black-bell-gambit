import * as THREE from '../../vendor/three.module.js';

/**
 * Pooled effects for the causeway. Nothing here allocates after construction:
 * every emitter writes into pre-sized typed arrays and every mesh is reused
 * (`create-game-vfx`). Cleanup is idempotent so reset/pause cannot leak.
 */

const GRAVITY = -13.5;
const MAX_PARTICLES = 1400;
const MAX_CHUNKS = 96;
const MAX_PLATES = 14;
const MAX_RINGS = 10;

const _v = new THREE.Vector3();
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

const PARTICLE_VERT = /* glsl */`
  attribute float aSize;
  attribute float aLife;      // 1 -> 0
  attribute vec3  aColor;
  attribute float aKind;      // 0 blood, 1 ember, 2 soul
  uniform float uPR;
  varying vec3 vColor;
  varying float vLife;
  varying float vKind;
  void main(){
    vColor = aColor; vLife = aLife; vKind = aKind;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float shrink = mix(0.35, 1.0, aLife);
    gl_PointSize = aSize * uPR * shrink * (34.0 / max(0.1, -mv.z));
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = /* glsl */`
  precision mediump float;
  varying vec3 vColor; varying float vLife; varying float vKind;
  void main(){
    vec2 q = gl_PointCoord - 0.5;
    float r = length(q);
    if (vLife <= 0.0) discard;
    float core, alpha;
    if (vKind < 0.5) {
      // blood: a dense droplet with a hard edge, it does not glow
      core = smoothstep(0.5, 0.24, r);
      if (core < 0.03) discard;
      alpha = core * min(1.0, vLife * 2.2);
      gl_FragColor = vec4(vColor * (0.55 + 0.45 * core), alpha);
    } else {
      // embers and souls glow and burn out
      core = smoothstep(0.5, 0.0, r);
      if (core < 0.02) discard;
      alpha = pow(core, 1.7) * vLife;
      gl_FragColor = vec4(vColor * (1.0 + core * 1.6), alpha);
    }
  }
`;

export class VFX {
  constructor(scene, plates, opts = {}) {
    this.scene = scene;
    this.plates = plates;           // name -> THREE.Texture (keyed, additive-ready)
    this.quality = opts.quality || 'high';
    this.gore = opts.gore ?? 2;     // 0 none, 1 some, 2 full
    this.group = new THREE.Group();
    this.group.name = 'vfx';
    scene.add(this.group);

    this.onStain = opts.onStain || null;   // (worldPos, amount, color) when blood lands

    this._buildParticles();
    this._buildChunks();
    this._buildPlates();
    this._buildRings();
  }

  setGore(level) { this.gore = level; }
  setPixelRatio(pr) {
    this.pMat.uniforms.uPR.value = pr;
    this._pr = pr;
  }

  // ── particles (blood / embers / souls) ──────────────────────────
  _buildParticles() {
    const N = this.quality === 'low' ? 500 : MAX_PARTICLES;
    this.pN = N;
    this.pPos = new Float32Array(N * 3);
    this.pVel = new Float32Array(N * 3);
    this.pSize = new Float32Array(N);
    this.pLife = new Float32Array(N);
    this.pMax = new Float32Array(N);
    this.pCol = new Float32Array(N * 3);
    this.pKind = new Float32Array(N);
    this.pDrag = new Float32Array(N);
    this.pStick = new Uint8Array(N);
    this.pCursor = 0;

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aLife', new THREE.BufferAttribute(this.pLife, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aKind', new THREE.BufferAttribute(this.pKind, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, N);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 60);

    // Blood is opaque and dark; embers are additive. Two draws, one buffer.
    this.pMat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.pMatAdd = this.pMat.clone();
    this.pMatAdd.blending = THREE.AdditiveBlending;
    this.pMatAdd.uniforms = this.pMat.uniforms;

    this.points = new THREE.Points(g, this.pMat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.group.add(this.points);

    this.pointsAdd = new THREE.Points(g, this.pMatAdd);
    this.pointsAdd.frustumCulled = false;
    this.pointsAdd.renderOrder = 7;
    this.group.add(this.pointsAdd);

    this.pGeo = g;
  }

  _spawnParticle(x, y, z, vx, vy, vz, size, life, color, kind, drag = 0.6, stick = 0) {
    const i = this.pCursor;
    this.pCursor = (this.pCursor + 1) % this.pN;
    const i3 = i * 3;
    this.pPos[i3] = x; this.pPos[i3 + 1] = y; this.pPos[i3 + 2] = z;
    this.pVel[i3] = vx; this.pVel[i3 + 1] = vy; this.pVel[i3 + 2] = vz;
    this.pSize[i] = size;
    this.pLife[i] = 1; this.pMax[i] = life;
    _c.set(color);
    this.pCol[i3] = _c.r; this.pCol[i3 + 1] = _c.g; this.pCol[i3 + 2] = _c.b;
    this.pKind[i] = kind;
    this.pDrag[i] = drag;
    this.pStick[i] = stick;
  }

  // ── gore chunks ─────────────────────────────────────────────────
  _buildChunks() {
    const geo = new THREE.IcosahedronGeometry(0.055, 0);
    // Deform once so the chunks read as torn rather than faceted spheres.
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setXYZ(i,
        pos.getX(i) * (0.55 + Math.random() * 0.9),
        pos.getY(i) * (0.55 + Math.random() * 0.9),
        pos.getZ(i) * (0.55 + Math.random() * 0.9));
    }
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0x6d0f18, roughness: 0.42, metalness: 0.0,
      emissive: 0x1a0206, transparent: true, opacity: 1,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_CHUNKS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = this.quality === 'high';
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.count = MAX_CHUNKS;
    this.group.add(mesh);

    this.chunks = {
      mesh, geo, mat,
      pos: new Float32Array(MAX_CHUNKS * 3),
      vel: new Float32Array(MAX_CHUNKS * 3),
      spin: new Float32Array(MAX_CHUNKS * 3),
      rot: new Float32Array(MAX_CHUNKS * 3),
      life: new Float32Array(MAX_CHUNKS),
      max: new Float32Array(MAX_CHUNKS),
      scale: new Float32Array(MAX_CHUNKS),
      cursor: 0,
    };
    for (let i = 0; i < MAX_CHUNKS; i++) this._parkChunk(i);
    mesh.instanceMatrix.needsUpdate = true;
  }

  _parkChunk(i) {
    _m.makeScale(0.0001, 0.0001, 0.0001);
    _m.setPosition(0, -900, 0);
    this.chunks.mesh.setMatrixAt(i, _m);
  }

  // ── additive VFX plates ─────────────────────────────────────────
  _buildPlates() {
    this.plateGeo = new THREE.PlaneGeometry(1, 1);
    this.platePool = [];
    for (let i = 0; i < MAX_PLATES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, depthTest: true, opacity: 0,
        side: THREE.DoubleSide, toneMapped: false,
      });
      const mesh = new THREE.Mesh(this.plateGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.group.add(mesh);
      this.platePool.push({ mesh, mat, life: 0, max: 1, from: 1, to: 2, spin: 0, billboard: true });
    }
    this.plateCursor = 0;
  }

  // ── shockwave rings ─────────────────────────────────────────────
  _buildRings() {
    this.ringGeo = new THREE.RingGeometry(0.42, 0.5, 40);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringPool = [];
    for (let i = 0; i < MAX_RINGS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, opacity: 0, side: THREE.DoubleSide, toneMapped: false,
      });
      const mesh = new THREE.Mesh(this.ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.ringPool.push({ mesh, mat, life: 0, max: 1, from: 0.3, to: 2 });
    }
    this.ringCursor = 0;
  }

  // ── public emitters ─────────────────────────────────────────────

  /** Arterial spray from a wound, thrown along `dir`. */
  bloodSpray(pos, dir, amount = 1, color = 0x8e1420) {
    if (this.gore === 0) return this.emberBurst(pos, 0x9a3a2a, amount * 0.5);
    const n = Math.round((this.gore === 1 ? 16 : 40) * amount);
    const dx = dir ? dir.x : 0, dz = dir ? dir.z : 0;
    for (let i = 0; i < n; i++) {
      const spread = 0.85;
      const vx = dx * (2.4 + Math.random() * 3.4) + (Math.random() - 0.5) * spread * 4;
      const vz = dz * (2.4 + Math.random() * 3.4) + (Math.random() - 0.5) * spread * 4;
      const vy = 1.6 + Math.random() * 4.6;
      this._spawnParticle(
        pos.x + (Math.random() - 0.5) * 0.18,
        pos.y + (Math.random() - 0.5) * 0.3,
        pos.z + (Math.random() - 0.5) * 0.18,
        vx, vy, vz,
        2.4 + Math.random() * 5.0,
        0.55 + Math.random() * 0.75,
        Math.random() < 0.22 ? 0xc1121f : color,
        0, 0.45, 1,
      );
    }
  }

  /** Heavier debris: what comes off when something structural gives way. */
  goreChunks(pos, dir, amount = 1) {
    if (this.gore === 0) return;
    const c = this.chunks;
    const n = Math.round((this.gore === 1 ? 5 : 12) * amount);
    for (let i = 0; i < n; i++) {
      const idx = c.cursor;
      c.cursor = (c.cursor + 1) % MAX_CHUNKS;
      const i3 = idx * 3;
      c.pos[i3] = pos.x + (Math.random() - 0.5) * 0.2;
      c.pos[i3 + 1] = pos.y + Math.random() * 0.35;
      c.pos[i3 + 2] = pos.z + (Math.random() - 0.5) * 0.2;
      const dx = dir ? dir.x : 0, dz = dir ? dir.z : 0;
      c.vel[i3] = dx * (1.2 + Math.random() * 2.2) + (Math.random() - 0.5) * 2.6;
      c.vel[i3 + 1] = 2.2 + Math.random() * 3.6;
      c.vel[i3 + 2] = dz * (1.2 + Math.random() * 2.2) + (Math.random() - 0.5) * 2.6;
      c.spin[i3] = (Math.random() - 0.5) * 14;
      c.spin[i3 + 1] = (Math.random() - 0.5) * 14;
      c.spin[i3 + 2] = (Math.random() - 0.5) * 14;
      c.rot[i3] = Math.random() * 6.28; c.rot[i3 + 1] = Math.random() * 6.28; c.rot[i3 + 2] = Math.random() * 6.28;
      c.life[idx] = 1;
      c.max[idx] = 2.6 + Math.random() * 2.2;
      c.scale[idx] = 0.55 + Math.random() * 1.15;
    }
  }

  emberBurst(pos, color = 0xff7a2e, amount = 1) {
    const n = Math.round(24 * amount);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const sp = 0.7 + Math.random() * 2.6;
      this._spawnParticle(
        pos.x, pos.y + Math.random() * 0.4, pos.z,
        Math.cos(a) * sp, 1.2 + Math.random() * 3.2, Math.sin(a) * sp,
        1.6 + Math.random() * 3.4,
        0.6 + Math.random() * 0.9,
        color, 1, 1.5, 0,
      );
    }
  }

  /** What leaves the body afterwards. Rises, slows, goes out. */
  soulRise(pos, color = 0xbfe6ff, amount = 1) {
    const n = Math.round(30 * amount);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const r = Math.random() * 0.28;
      this._spawnParticle(
        pos.x + Math.cos(a) * r, pos.y + 0.2 + Math.random() * 0.7, pos.z + Math.sin(a) * r,
        Math.cos(a) * 0.16, 0.9 + Math.random() * 1.3, Math.sin(a) * 0.16,
        2.0 + Math.random() * 3.6,
        1.5 + Math.random() * 1.4,
        color, 2, 2.4, 0,
      );
    }
  }

  /** Stone dust and grit — a heavy piece landing, a rook grinding across. */
  dust(pos, amount = 1) {
    const n = Math.round(14 * amount);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const sp = 0.4 + Math.random() * 1.5;
      this._spawnParticle(
        pos.x + Math.cos(a) * 0.2, pos.y + 0.05, pos.z + Math.sin(a) * 0.2,
        Math.cos(a) * sp, 0.35 + Math.random() * 0.8, Math.sin(a) * sp,
        3.0 + Math.random() * 5.0,
        0.5 + Math.random() * 0.6,
        0x554b41, 1, 2.2, 0,
      );
    }
  }

  /**
   * Slam one of the VFX plates into the world.
   * `opts.flat` lays it on the stones; otherwise it billboards.
   */
  plate(name, pos, opts = {}) {
    const tex = this.plates[name];
    if (!tex) return;
    const p = this.platePool[this.plateCursor];
    this.plateCursor = (this.plateCursor + 1) % MAX_PLATES;
    p.mat.map = tex;
    p.mat.color.set(opts.color ?? 0xffffff);
    p.mat.needsUpdate = true;
    p.mesh.position.copy(pos);
    p.mesh.visible = true;
    p.life = 1;
    p.max = opts.duration ?? 0.42;
    p.from = opts.from ?? 0.7;
    p.to = opts.to ?? 2.1;
    p.spin = opts.spin ?? 0;
    p.billboard = !opts.flat;
    p.travel = null;      // this slot may have been a bolt a moment ago
    p.rotZ = opts.rotation ?? (Math.random() - 0.5) * 1.2;
    if (opts.flat) {
      p.mesh.rotation.set(-Math.PI / 2, 0, p.rotZ);
    }
    p.mesh.scale.setScalar(p.from);
    p.mat.opacity = 1;
  }

  /**
   * A cast bolt: a plate that crosses the board and arrives, trailing embers.
   *
   * KILL_RITE has carried a `spell` for the bishop and the queen since the
   * roster was written — frost-nova and fireball — and nothing in the codebase
   * ever read it. Both of them walked up and swung like a footman instead. This
   * is the thing that lets a caster cast.
   *
   * Returns the flight time in seconds, so the sequencer can resolve the blow
   * when the bolt lands rather than when the arm moves.
   */
  bolt(name, from, to, opts = {}) {
    const tex = this.plates[name];
    const speed = opts.speed ?? 11;
    const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const flight = Math.max(0.16, Math.min(0.72, dist / speed));
    if (!tex) return flight;

    const p = this.platePool[this.plateCursor];
    this.plateCursor = (this.plateCursor + 1) % MAX_PLATES;
    p.mat.map = tex;
    p.mat.color.set(opts.color ?? 0xffffff);
    p.mat.needsUpdate = true;
    p.mesh.visible = true;
    p.life = 1;
    p.max = flight;
    p.from = opts.from ?? 0.5;
    p.to = opts.to ?? 0.78;
    p.spin = opts.spin ?? 2.4;
    p.billboard = true;
    p.rotZ = (Math.random() - 0.5) * 1.2;
    p.mesh.position.copy(from);
    p.mesh.scale.setScalar(p.from);
    p.mat.opacity = 1;
    // Travel state. A bolt holds its brightness across the flight and goes out
    // on arrival, so the fade a plate normally does is suppressed for it.
    p.travel = {
      fx: from.x, fy: from.y, fz: from.z,
      tx: to.x, ty: to.y, tz: to.z,
      arc: opts.arc ?? Math.min(0.5, dist * 0.10),
      trail: opts.trail ?? 1,
      color: opts.color ?? 0xffb066,
      acc: 0,
    };
    return flight;
  }

  shockwave(pos, opts = {}) {
    const r = this.ringPool[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % MAX_RINGS;
    r.mesh.position.copy(pos);
    r.mesh.position.y += 0.03;
    r.mesh.visible = true;
    r.mat.color.set(opts.color ?? 0xff7a2e);
    r.life = 1;
    r.max = opts.duration ?? 0.5;
    r.from = opts.from ?? 0.25;
    r.to = opts.to ?? 2.4;
    r.mesh.scale.setScalar(r.from);
    r.mat.opacity = 1;
  }

  /** Everything a kill does, in one call. */
  butcher(pos, dir, faction, weight = 1) {
    this.bloodSpray(pos, dir, 1.2 * weight, faction.blood);
    this.goreChunks(pos, dir, weight);
    this.emberBurst(pos, faction.ember, 0.6 * weight);
    this.shockwave(pos, { color: faction.blood, from: 0.2, to: 1.9 * weight, duration: 0.42 });
  }

  clear() {
    this.pLife.fill(0);
    this.chunks.life.fill(0);
    for (let i = 0; i < MAX_CHUNKS; i++) this._parkChunk(i);
    this.chunks.mesh.instanceMatrix.needsUpdate = true;
    for (const p of this.platePool) { p.life = 0; p.mesh.visible = false; p.mat.opacity = 0; p.travel = null; }
    for (const r of this.ringPool) { r.life = 0; r.mesh.visible = false; r.mat.opacity = 0; }
    this._flushParticles();
  }

  _flushParticles() {
    this.pGeo.attributes.position.needsUpdate = true;
    this.pGeo.attributes.aLife.needsUpdate = true;
    this.pGeo.attributes.aSize.needsUpdate = true;
    this.pGeo.attributes.aColor.needsUpdate = true;
    this.pGeo.attributes.aKind.needsUpdate = true;
  }

  update(dt, camera) {
    const d = Math.min(dt, 0.05);

    // particles
    let live = 0, hi = 0;
    for (let i = 0; i < this.pN; i++) {
      const L = this.pLife[i];
      if (L <= 0) continue;
      live++;
      hi = i + 1;
      const i3 = i * 3;
      const kind = this.pKind[i];
      if (this.pStick[i] === 2) {
        // already pooled on the stones: just fade in place
        this.pLife[i] = Math.max(0, L - d / this.pMax[i]);
        continue;
      }
      const drag = Math.exp(-this.pDrag[i] * d);
      this.pVel[i3] *= drag;
      this.pVel[i3 + 2] *= drag;
      this.pVel[i3 + 1] = kind === 2
        ? this.pVel[i3 + 1] * 0.985 + 0.35 * d      // souls resist the ground
        : this.pVel[i3 + 1] + GRAVITY * d * (kind === 1 ? 0.22 : 1);

      this.pPos[i3] += this.pVel[i3] * d;
      this.pPos[i3 + 1] += this.pVel[i3 + 1] * d;
      this.pPos[i3 + 2] += this.pVel[i3 + 2] * d;

      if (kind === 0 && this.pPos[i3 + 1] <= 0.135) {
        // blood hits the stones: it stops, and the causeway keeps it
        this.pPos[i3 + 1] = 0.135;
        this.pVel[i3] = this.pVel[i3 + 1] = this.pVel[i3 + 2] = 0;
        if (this.pStick[i] === 1) {
          this.pStick[i] = 2;
          this.pMax[i] = 0.9;
          // Only some droplets leave a mark; every one of them would flood the board.
          if (this.onStain && (i & 3) === 0) {
            _v.set(this.pPos[i3], 0, this.pPos[i3 + 2]);
            this.onStain(_v, 0.11, this.pCol[i3] > 0.5 ? 0xd41a2a : 0xa8172a);
          }
        }
        this.pLife[i] = Math.max(0, L - d * 1.4);
        continue;
      }
      this.pLife[i] = Math.max(0, L - d / this.pMax[i]);
    }
    if (live > 0 || this._hadParticles) this._flushParticles();
    this._hadParticles = live > 0;

    // An empty pool is not a cheap pool: the draw range was the whole buffer,
    // so both point passes rasterised 1400 dead vertices every frame of the
    // game, blood or no blood. Draw as far as the last live one and no further,
    // and when the last drop dries, stop drawing at all.
    this.pGeo.setDrawRange(0, hi);
    this.points.visible = this.pointsAdd.visible = live > 0;
    // Nothing is alive, so the ring buffer may as well start from the front —
    // it keeps the next burst's draw range tight instead of inheriting the
    // cursor's wandering.
    if (live === 0) this.pCursor = 0;

    // chunks
    const c = this.chunks;
    let chunkLive = false, chunkHi = 0;
    for (let i = 0; i < MAX_CHUNKS; i++) {
      if (c.life[i] <= 0) continue;
      chunkLive = true;
      chunkHi = i + 1;
      const i3 = i * 3;
      c.vel[i3 + 1] += GRAVITY * d;
      c.pos[i3] += c.vel[i3] * d;
      c.pos[i3 + 1] += c.vel[i3 + 1] * d;
      c.pos[i3 + 2] += c.vel[i3 + 2] * d;
      c.rot[i3] += c.spin[i3] * d;
      c.rot[i3 + 1] += c.spin[i3 + 1] * d;
      c.rot[i3 + 2] += c.spin[i3 + 2] * d;

      const floor = 0.16;
      if (c.pos[i3 + 1] < floor) {
        c.pos[i3 + 1] = floor;
        if (Math.abs(c.vel[i3 + 1]) > 0.6) {
          c.vel[i3 + 1] *= -0.28;
          c.vel[i3] *= 0.5; c.vel[i3 + 2] *= 0.5;
          c.spin[i3] *= 0.4; c.spin[i3 + 1] *= 0.4; c.spin[i3 + 2] *= 0.4;
          if (this.onStain) {
            _v.set(c.pos[i3], 0, c.pos[i3 + 2]);
            this.onStain(_v, 0.22, 0x8d1420);
          }
        } else {
          c.vel[i3 + 1] = 0; c.vel[i3] *= 0.82; c.vel[i3 + 2] *= 0.82;
          c.spin[i3] *= 0.7; c.spin[i3 + 1] *= 0.7; c.spin[i3 + 2] *= 0.7;
        }
      }
      c.life[i] = Math.max(0, c.life[i] - d / c.max[i]);
      const fade = c.life[i] < 0.25 ? c.life[i] / 0.25 : 1;
      const sc = c.scale[i] * fade;
      _e.set(c.rot[i3], c.rot[i3 + 1], c.rot[i3 + 2]);
      _q.setFromEuler(_e);
      _v.set(c.pos[i3], c.pos[i3 + 1], c.pos[i3 + 2]);
      _s.set(sc, sc, sc);
      _m.compose(_v, _q, _s);
      c.mesh.setMatrixAt(i, _m);
      if (c.life[i] <= 0) this._parkChunk(i);
    }
    if (chunkLive || this._hadChunks) c.mesh.instanceMatrix.needsUpdate = true;
    this._hadChunks = chunkLive;
    // Same again: ninety-six parked chunks were being drawn — and on high, cast
    // into the shadow map — for every frame of a game that had never spilled
    // anything. Parked instances are scaled to nothing, so they cost no pixels,
    // but they still cost their vertices and a draw call twice over.
    c.mesh.count = chunkHi;
    c.mesh.visible = chunkLive;
    if (!chunkLive) c.cursor = 0;

    // plates
    for (const p of this.platePool) {
      if (p.life <= 0) continue;
      p.life = Math.max(0, p.life - d / p.max);
      const k = 1 - p.life;

      if (p.travel) {
        const T = p.travel;
        // Constant speed, with a slight lift over the middle so the bolt reads
        // as thrown rather than slid along the floor.
        p.mesh.position.set(
          T.fx + (T.tx - T.fx) * k,
          T.fy + (T.ty - T.fy) * k + Math.sin(k * Math.PI) * T.arc,
          T.fz + (T.tz - T.fz) * k,
        );
        // Embers shed along the path, at a fixed rate per second of flight so a
        // long cast does not become a solid line of them.
        T.acc += d;
        while (T.acc > 0.018 && T.trail) {
          T.acc -= 0.018;
          this._spawnParticle(
            p.mesh.position.x + (Math.random() - 0.5) * 0.08,
            p.mesh.position.y + (Math.random() - 0.5) * 0.08,
            p.mesh.position.z + (Math.random() - 0.5) * 0.08,
            (Math.random() - 0.5) * 0.5, Math.random() * 0.5, (Math.random() - 0.5) * 0.5,
            0.05 + Math.random() * 0.05, 0.30 + Math.random() * 0.25, T.color, 2, 1.6, 0,
          );
        }
        const sc2 = p.from + (p.to - p.from) * k;
        p.mesh.scale.set(sc2, sc2, sc2);
        // Full brightness the whole way, out at the end: a bolt that faded as it
        // flew would arrive as nothing.
        p.mat.opacity = p.life > 0.12 ? 1 : p.life / 0.12;
        if (p.billboard && camera) {
          p.mesh.quaternion.copy(camera.quaternion);
          p.mesh.rotateZ(p.rotZ + p.spin * k);
        }
        if (p.life <= 0) { p.mesh.visible = false; p.mat.map = null; p.travel = null; }
        continue;
      }

      const sc = p.from + (p.to - p.from) * (1 - Math.pow(1 - k, 3));
      p.mesh.scale.set(sc, sc, sc);
      p.mat.opacity = Math.pow(p.life, 0.65);
      if (p.billboard && camera) {
        p.mesh.quaternion.copy(camera.quaternion);
        p.mesh.rotateZ(p.rotZ + p.spin * k);
      } else {
        p.mesh.rotation.z = p.rotZ + p.spin * k;
      }
      if (p.life <= 0) { p.mesh.visible = false; p.mat.map = null; }
    }

    // rings
    for (const r of this.ringPool) {
      if (r.life <= 0) continue;
      r.life = Math.max(0, r.life - d / r.max);
      const k = 1 - r.life;
      const sc = r.from + (r.to - r.from) * (1 - Math.pow(1 - k, 2.4));
      r.mesh.scale.set(sc, 1, sc);
      r.mat.opacity = Math.pow(r.life, 1.4) * 0.9;
      if (r.life <= 0) r.mesh.visible = false;
    }
  }

  dispose() {
    this.clear();
    this.pGeo.dispose();
    this.pMat.dispose(); this.pMatAdd.dispose();
    this.chunks.geo.dispose(); this.chunks.mat.dispose();
    this.plateGeo.dispose(); this.ringGeo.dispose();
    for (const p of this.platePool) p.mat.dispose();
    for (const r of this.ringPool) r.mat.dispose();
    this.scene.remove(this.group);
  }
}
