import * as THREE from '../../vendor/three.module.js';

const _v = new THREE.Vector3();
const _target = new THREE.Vector3();

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Board half-width in world units (BOARD_HALF in board.js), and the top of a
// standing piece, which is what actually clips on the back rank.
const FIT_HALF = 4.0;
const FIT_TOP = 0.95;
// The framing the game was authored against: a normal desktop window.
const REF_ASPECT = 1.6;
// Past this the lens reads as a fisheye, so distance takes over instead.
const MAX_FIT_FOV = 62;
// Leave 6% of the frame as breathing room around the outermost corner.
const FIT_MARGIN = 0.94;
// Must MATCH main.js TAP_SLOP_PX. The two tests have to partition the same
// threshold — a tap is accepted at or under it, an orbit engages strictly past
// it — or a gesture in the gap between them would rotate the board and play a
// move at the same time.
const TOUCH_ORBIT_SLOP = 12;

const _fitV = new THREE.Vector3();

/**
 * How far to tip the camera down for a given viewport shape.
 *
 * The authored 0.68 rad is a low, cinematic angle that reads well on a wide
 * screen. On a portrait phone it wastes the screen: the board is foreshortened
 * into a band 0.46 of the frame tall, with empty causeway above and below it.
 * Tipping to ~1.1 rad fills 0.69 instead — half again as much board — because a
 * squarer projection suits a tall frame. It is a readability trade, not a
 * distance one; the fit distance barely moves.
 */
function pitchForAspect(aspect) {
  const t = clamp((1.2 - aspect) / (1.2 - 0.6), 0, 1);
  return 0.68 + (1.10 - 0.68) * t;
}
const lerp = (a, b, t) => a + (b - a) * t;
const shortAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/**
 * Orbit rig with cinematic overrides. The player always keeps control; camera
 * moves the game requests are additive offsets that decay back to the player's
 * framing rather than seizing it.
 */
export class CameraRig {
  constructor(camera, dom, opts = {}) {
    this.camera = camera;
    this.dom = dom;
    this.enabled = true;
    this.shakeEnabled = opts.shake !== false;

    this.center = new THREE.Vector3(0, 0.35, 0);
    this.yaw = 0;
    this.pitch = 0.68;
    this.dist = 11.2;

    this.wantYaw = 0;
    this.wantPitch = 0.68;
    this.wantDist = 11.2;

    this.minPitch = 0.16;
    this.maxPitch = 1.53;
    this.minDist = 6.5;
    this.maxDist = 20;

    // The authored fov; fitToAspect only ever widens from here, never below it.
    this.baseFov = camera.fov;
    this.fitFov = camera.fov;
    this.fitDist = this.dist;
    this._aspect = camera.aspect || 1.6;
    this._userAimed = false;
    // Scratch camera for the fit solve, so the live one is never disturbed.
    this._fitCam = camera.clone();

    // additive cinematic layer
    this._pushIn = 0;
    this._pushTarget = 0;
    this._focus = new THREE.Vector3();
    this._focusWeight = 0;
    this._focusTarget = 0;

    this._shake = 0;
    this._shakeSeed = Math.random() * 100;
    this._shakeVec = new THREE.Vector3();
    this._shakeDir = new THREE.Vector3();
    this._shakeBias = 0;

    this._drag = null;
    this._pinch = 0;
    this._bind();
  }

  _bind() {
    const d = this.dom;
    this._onDown = (e) => {
      if (!this.enabled) return;
      const orbit = e.button === 2 || e.button === 1 || e.shiftKey;
      if (!orbit) return;
      this._drag = { x: e.clientX, y: e.clientY };
      this._userAimed = true;
      d.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    };
    this._onMove = (e) => {
      if (!this._drag) return;
      const dx = e.clientX - this._drag.x;
      const dy = e.clientY - this._drag.y;
      this._drag.x = e.clientX; this._drag.y = e.clientY;
      this.wantYaw -= dx * 0.0055;
      this.wantPitch = clamp(this.wantPitch - dy * 0.0045, this.minPitch, this.maxPitch);
      this.topDown = false;
    };
    this._onUp = (e) => {
      this._drag = null;
      d.releasePointerCapture?.(e.pointerId);
    };
    this._onWheel = (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.wantDist = clamp(this.wantDist + e.deltaY * 0.012, this.minDist, this.maxDist);
    };
    this._onCtx = (e) => e.preventDefault();

    d.addEventListener('pointerdown', this._onDown);
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    d.addEventListener('wheel', this._onWheel, { passive: false });
    d.addEventListener('contextmenu', this._onCtx);

    // touch: two fingers orbit and pinch
    this._touches = new Map();
    this._onTouchStart = (e) => {
      for (const t of e.changedTouches) {
        this._touches.set(t.identifier, {
          x: t.clientX, y: t.clientY,
          ox: t.clientX, oy: t.clientY,   // where the finger landed, for the slop test
          dragging: false,
        });
      }
    };
    this._onTouchMove = (e) => {
      if (!this.enabled) return;
      // One finger orbits, but only once it has clearly travelled — under that
      // it is still a candidate tap on a square, and rotating the board out from
      // under the player as they select would be intolerable.
      if (this._touches.size < 2) {
        for (const t of e.changedTouches) {
          const p = this._touches.get(t.identifier);
          if (!p) continue;
          if (!p.dragging) {
            if (Math.hypot(t.clientX - p.ox, t.clientY - p.oy) <= TOUCH_ORBIT_SLOP) {
              p.x = t.clientX; p.y = t.clientY;
              continue;
            }
            p.dragging = true;       // take over from here, ignoring the slop travelled
            this._userAimed = true;
            p.x = t.clientX; p.y = t.clientY;
            continue;
          }
          e.preventDefault();
          this.wantYaw -= (t.clientX - p.x) * 0.0055;
          this.wantPitch = clamp(this.wantPitch - (t.clientY - p.y) * 0.0045, this.minPitch, this.maxPitch);
          this.topDown = false;
          p.x = t.clientX; p.y = t.clientY;
        }
        return;
      }
      e.preventDefault();
      const pts = [];
      for (const t of e.touches) pts.push(t);
      if (pts.length >= 2) {
        const prev = [this._touches.get(pts[0].identifier), this._touches.get(pts[1].identifier)];
        if (prev[0] && prev[1]) {
          const pd = Math.hypot(prev[0].x - prev[1].x, prev[0].y - prev[1].y);
          const cd = Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY);
          this.wantDist = clamp(this.wantDist - (cd - pd) * 0.02, this.minDist, this.maxDist);
          const pcx = (prev[0].x + prev[1].x) / 2, pcy = (prev[0].y + prev[1].y) / 2;
          const ccx = (pts[0].clientX + pts[1].clientX) / 2, ccy = (pts[0].clientY + pts[1].clientY) / 2;
          this._userAimed = true;
          this.wantYaw -= (ccx - pcx) * 0.006;
          this.wantPitch = clamp(this.wantPitch - (ccy - pcy) * 0.005, this.minPitch, this.maxPitch);
        }
        for (const t of pts) this._touches.set(t.identifier, { x: t.clientX, y: t.clientY });
      }
    };
    this._onTouchEnd = (e) => {
      for (const t of e.changedTouches) this._touches.delete(t.identifier);
    };
    d.addEventListener('touchstart', this._onTouchStart, { passive: true });
    d.addEventListener('touchmove', this._onTouchMove, { passive: false });
    d.addEventListener('touchend', this._onTouchEnd, { passive: true });
    d.addEventListener('touchcancel', this._onTouchEnd, { passive: true });
  }

  /** Sit behind a faction's back rank. */
  faceSide(side, { instant = false } = {}) {
    const target = side === 0 ? 0 : Math.PI;
    // Take the short way round from wherever the player left it.
    const cur = this.wantYaw;
    this.wantYaw = cur + shortAngle(target - cur);
    if (instant) this.yaw = this.wantYaw;
  }

  flip() {
    this.wantYaw += Math.PI;
  }

  /**
   * Snap between the standing view and straight down. Top-down is the classic
   * chess read: no piece can hide a square behind it.
   */
  toggleTopDown() {
    const going = !this.topDown;
    this.topDown = going;
    if (going) {
      this._savedPitch = this.wantPitch;
      this._savedDist = this.wantDist;
      this.wantPitch = 1.50;
      // Straight down presents the board square-on, so it needs its own solve —
      // the standing-view fit distance does not carry over.
      this.wantDist = Math.max(10.4, this._solveFit(this._aspect, this.fitFov, 1.50, this.wantYaw));
    } else {
      this.wantPitch = this._savedPitch ?? 0.68;
      this.wantDist = Math.max(this._savedDist ?? 11.2, this.fitDist);
    }
    return going;
  }

  get isTopDown() { return !!this.topDown; }

  /**
   * Smallest orbit distance at which all four board corners stay inside the
   * frame, for a given lens and attitude.
   *
   * Solved numerically rather than in closed form: the board is viewed at a
   * pitch, so its near corners sit far closer to the camera than the centre
   * does and project much wider. A formula based on the centre distance
   * under-shoots by around 20% and still clips the front rank.
   *
   * Screen extent falls off very nearly as 1/distance, so scaling the estimate
   * by (overshoot / target) converges in a handful of passes.
   */
  _solveFit(aspect, fov, pitch, yaw) {
    const c = this._fitCam;
    c.fov = fov; c.aspect = aspect;
    c.near = this.camera.near; c.far = this.camera.far;
    c.updateProjectionMatrix();

    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    let d = clamp(this.wantDist, this.minDist, this.maxDist);

    for (let i = 0; i < 10; i++) {
      c.position.set(sy * cp * d, sp * d, cy * cp * d).add(this.center);
      c.lookAt(this.center);
      c.updateMatrixWorld(true);

      let worst = 0;
      for (let s = 0; s < 4; s++) {
        const x = (s & 1 ? 1 : -1) * FIT_HALF;
        const z = (s & 2 ? 1 : -1) * FIT_HALF;
        for (const y of [0, FIT_TOP]) {
          _fitV.set(x, y, z).project(c);
          worst = Math.max(worst, Math.abs(_fitV.x), Math.abs(_fitV.y));
        }
      }
      if (!Number.isFinite(worst) || worst < 1e-4) break;
      const next = clamp(d * (worst / FIT_MARGIN), this.minDist, this.maxDist);
      const settled = Math.abs(next - d) < 0.01;
      d = next;
      if (settled) break;
    }
    return d;
  }

  /**
   * Keep the whole board on screen whatever the viewport shape.
   *
   * PerspectiveCamera.fov is VERTICAL, so the horizontal field narrows with the
   * aspect ratio. On a portrait phone (393x852, aspect 0.46) the authored 46 deg
   * at distance 11.2 shows about +-2.2 world units of a board that is +-4 wide,
   * so the a- and h-files fall off the sides.
   *
   * Correcting by fov alone would need roughly 111 deg (a fisheye); by distance
   * alone, so far back the pieces become specks. So do both: widen the lens up
   * to a hard 62 deg ceiling, then make up the shortfall with distance.
   */
  fitToAspect(aspect, { instant = false } = {}) {
    this._aspect = aspect;
    const wide = clamp(this.baseFov * Math.sqrt(REF_ASPECT / aspect), this.baseFov, MAX_FIT_FOV);
    this.fitFov = wide;
    if (Math.abs(this.camera.fov - wide) > 0.01) {
      this.camera.fov = wide;
      this.camera.updateProjectionMatrix();
    }

    // A portrait frame wants a squarer view of the board, but the moment the
    // player has aimed the camera themselves that is their business, not ours.
    if (!this._userAimed && !this.topDown) {
      this.wantPitch = clamp(pitchForAspect(aspect), this.minPitch, this.maxPitch);
      if (instant) this.pitch = this.wantPitch;
    }
    this.fitDist = this._solveFit(aspect, wide, this.wantPitch, this.wantYaw);

    // Only ever pull back to fit. Deliberate zooming in stays the player's call.
    if (this.wantDist < this.fitDist) {
      this.wantDist = this.fitDist;
      if (instant) this.dist = this.fitDist;
    }
    return this.fitDist;
  }

  /** Lean the frame toward a world point for a moment. */
  focusOn(worldPos, { weight = 0.5, push = 1.4, hold = 0.9 } = {}) {
    this._focus.copy(worldPos);
    this._focusTarget = weight;
    this._pushTarget = push;
    this._holdUntil = (this._clock || 0) + hold;
  }

  /**
   * @param {number} amount   trauma to add
   * @param {THREE.Vector3} [dir]  world direction the blow travelled, if any
   */
  shake(amount, dir) {
    if (!this.shakeEnabled) return;
    this._shake = Math.min(1.6, this._shake + amount);
    if (dir) {
      this._shakeDir.set(dir.x, 0, dir.z);
      if (this._shakeDir.lengthSq() > 1e-6) this._shakeDir.normalize();
      this._shakeBias = Math.max(this._shakeBias, Math.min(1, amount * 1.4));
    }
  }

  setShakeEnabled(on) {
    this.shakeEnabled = on;
    if (!on) this._shake = 0;
  }

  update(dt) {
    this._clock = (this._clock || 0) + dt;
    if (this._holdUntil && this._clock > this._holdUntil) {
      this._focusTarget = 0;
      this._pushTarget = 0;
      this._holdUntil = 0;
    }

    const k = 1 - Math.pow(0.0015, dt);
    this.yaw += shortAngle(this.wantYaw - this.yaw) * k;
    this.pitch = lerp(this.pitch, this.wantPitch, k);
    this.dist = lerp(this.dist, this.wantDist, k);

    const fk = 1 - Math.pow(0.02, dt);
    this._focusWeight = lerp(this._focusWeight, this._focusTarget, fk);
    this._pushIn = lerp(this._pushIn, this._pushTarget, fk);

    _target.copy(this.center);
    if (this._focusWeight > 0.001) _target.lerp(this._focus, this._focusWeight * 0.6);

    // The fit solve leaves only 6% of headroom (FIT_MARGIN), so an unbounded
    // push walks the board's own corners off the frame — worst measured, a
    // corner checkmate threw 20 of 64 square centres off for four seconds. So
    // bound the PUSH — never the player. Flooring the distance outright is what
    // the first version of this did, and it silently disabled pinch and wheel
    // zoom below 10.53 units: the game telling the player they may not look
    // closer, to solve a problem the game itself creates.
    const pushFloor = Math.min(this.dist, this.fitDist * 0.94);
    const dist = Math.max(3.5, pushFloor, this.dist - this._pushIn);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    _v.set(
      Math.sin(this.yaw) * cp * dist,
      sp * dist,
      Math.cos(this.yaw) * cp * dist,
    );
    this.camera.position.copy(_target).add(_v);

    this._shake = Math.max(0, this._shake - dt * 3.1);
    this._shakeBias = Math.max(0, this._shakeBias - dt * 3.6);
    if (this._shake > 0.001) {
      // Trauma-squared silenced the small end: of thirteen call sites, eight
      // landed under a pixel at shipped framing — a footfall's 0.06 was a tenth
      // of one. This curve keeps the heavy hits where they were and lifts the
      // light ones into visibility.
      const tr = this._shake;
      const s = tr * (0.35 + 0.65 * tr);
      // A shake cannot show a frequency the display cannot sample, and the
      // fastest partial here is 5.1x the base rate. At a fixed base of 34 that
      // put the top component at 27.6Hz — fine on a 120Hz phone, past Nyquist on
      // the ~40fps the quality governor settles at on a slow one, where it folds
      // down into a slow wobble that looks nothing like the same blow. So cap
      // the base against the frame time actually being delivered: comfortably
      // inside Nyquist, and free to run faster when the hardware can show it.
      const rate = Math.min(34, 0.517 / Math.max(1 / 240, dt));
      const t = this._clock * rate + this._shakeSeed;
      this._shakeVec.set(
        (Math.sin(t * 1.7) + Math.sin(t * 3.9)) * 0.5,
        (Math.sin(t * 2.3) + Math.sin(t * 5.1)) * 0.5,
        (Math.sin(t * 1.1) + Math.sin(t * 4.3)) * 0.5,
      );
      // A blow has a direction. Lean the displacement along it rather than
      // rattling the lens equally in every axis.
      if (this._shakeBias > 0.001) {
        this._shakeVec.lerp(this._shakeDir, this._shakeBias * 0.55);
      }
      // Shake is a SCREEN effect, so it has to be scaled by whatever the fit
      // solve did to the framing: the same world offset is 45% as strong on a
      // portrait phone, which is pulled back to 17.7 units.
      const framing = (this.dist / 11.2)
        * (Math.tan(this.camera.fov * Math.PI / 360) / Math.tan(this.baseFov * Math.PI / 360));
      this._shakeVec.multiplyScalar(s * 0.24 * framing);
      this.camera.position.add(this._shakeVec);
      _target.add(this._shakeVec.multiplyScalar(0.35));
    }

    this.camera.lookAt(_target);
    if (this._shake > 0.001) this.camera.rotateZ(Math.sin(this._clock * 61) * this._shake * 0.014);
  }

  dispose() {
    const d = this.dom;
    d.removeEventListener('pointerdown', this._onDown);
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    d.removeEventListener('wheel', this._onWheel);
    d.removeEventListener('contextmenu', this._onCtx);
    d.removeEventListener('touchstart', this._onTouchStart);
    d.removeEventListener('touchmove', this._onTouchMove);
    d.removeEventListener('touchend', this._onTouchEnd);
    d.removeEventListener('touchcancel', this._onTouchEnd);
  }
}
