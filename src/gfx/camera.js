import * as THREE from '../../vendor/three.module.js';

const _v = new THREE.Vector3();
const _target = new THREE.Vector3();

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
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

    // additive cinematic layer
    this._pushIn = 0;
    this._pushTarget = 0;
    this._focus = new THREE.Vector3();
    this._focusWeight = 0;
    this._focusTarget = 0;

    this._shake = 0;
    this._shakeSeed = Math.random() * 100;
    this._shakeVec = new THREE.Vector3();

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
      for (const t of e.changedTouches) this._touches.set(t.identifier, { x: t.clientX, y: t.clientY });
    };
    this._onTouchMove = (e) => {
      if (this._touches.size < 2) {
        for (const t of e.changedTouches) {
          const p = this._touches.get(t.identifier);
          if (p) { p.x = t.clientX; p.y = t.clientY; }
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
      this.wantDist = 10.4;
    } else {
      this.wantPitch = this._savedPitch ?? 0.68;
      this.wantDist = this._savedDist ?? 11.2;
    }
    return going;
  }

  get isTopDown() { return !!this.topDown; }

  /** Lean the frame toward a world point for a moment. */
  focusOn(worldPos, { weight = 0.5, push = 1.4, hold = 0.9 } = {}) {
    this._focus.copy(worldPos);
    this._focusTarget = weight;
    this._pushTarget = push;
    this._holdUntil = (this._clock || 0) + hold;
  }

  shake(amount) {
    if (!this.shakeEnabled) return;
    this._shake = Math.min(1.6, this._shake + amount);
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

    const dist = Math.max(3.5, this.dist - this._pushIn);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    _v.set(
      Math.sin(this.yaw) * cp * dist,
      sp * dist,
      Math.cos(this.yaw) * cp * dist,
    );
    this.camera.position.copy(_target).add(_v);

    this._shake = Math.max(0, this._shake - dt * 3.1);
    if (this._shake > 0.001) {
      const s = this._shake * this._shake;
      const t = this._clock * 47 + this._shakeSeed;
      this._shakeVec.set(
        (Math.sin(t * 1.7) + Math.sin(t * 3.9)) * 0.5,
        (Math.sin(t * 2.3) + Math.sin(t * 5.1)) * 0.5,
        (Math.sin(t * 1.1) + Math.sin(t * 4.3)) * 0.5,
      ).multiplyScalar(s * 0.24);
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
