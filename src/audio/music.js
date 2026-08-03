import { MUSIC } from '../data/manifest.js';
import { SFX } from './sfx.js';

/**
 * Adaptive score. Four movements from the Black Bell ledger, cross-faded by
 * game state — never restarted (`build-game-audio-feedback`).
 *
 * The fades run through Web Audio, not through HTMLMediaElement.volume.
 * On iOS that property is read-only: the setter is accepted and ignored, so
 * every cross-fade this director asked for was silently discarded. A movement
 * played at full level until its gain reached zero and the element was paused,
 * which is what "the check music stops dead" was — the fade was never audible
 * on a phone, only the pause at the end of it. Routing each element through a
 * GainNode puts the level somewhere the platform will actually honour.
 */
export class MusicDirector {
  constructor() {
    this.tracks = {};
    this.state = null;
    this.volume = 0.45;
    this.muted = false;
    this.unlocked = false;
    this.routed = false;
    this._fade = [];

    for (const [key, def] of Object.entries(MUSIC)) {
      const el = new Audio();
      el.src = def.src;
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0;
      this.tracks[key] = { el, def, target: 0, gain: 0, playing: false, node: null };
    }
  }

  /**
   * Hand every element to Web Audio. Needs a live context, so it happens on the
   * first unlock rather than in the constructor, and it happens once —
   * createMediaElementSource throws on a second call for the same element.
   */
  _route() {
    if (this.routed) return;
    const ctx = SFX.context;
    if (!ctx || typeof ctx.createMediaElementSource !== 'function') return;
    try {
      for (const t of Object.values(this.tracks)) {
        const src = ctx.createMediaElementSource(t.el);
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(g);
        g.connect(ctx.destination);
        t.node = g;
        t.el.volume = 1;             // the GainNode is the fader now
      }
      this.routed = true;
    } catch {
      // Routing failed, so the element's own volume is all there is. That is
      // the desktop path, where it works.
      this.routed = false;
    }
  }

  /** Set a track's level wherever this platform will actually accept it. */
  _level(t, v) {
    const x = Math.max(0, Math.min(1, v));
    if (t.node) {
      const ctx = SFX.context;
      const now = ctx ? ctx.currentTime : 0;
      // A short ramp rather than a step: at 60 fps a stepped fade is a stairway
      // of zipper noise on a sustained string chord.
      t.node.gain.setTargetAtTime(x, now, 0.02);
    } else if (Math.abs(t.el.volume - x) > 0.002) {
      t.el.volume = x;
    }
  }

  /**
   * Must be called from a user gesture. Safe to call repeatedly.
   *
   * play() does not always settle — a browser that has deferred autoplay can
   * leave the promise pending indefinitely. Nothing may block starting a game
   * on the score, so every prime races a timeout.
   */
  async unlock({ timeoutMs = 1200 } = {}) {
    if (this.unlocked) return;
    this.unlocked = true;
    this._route();
    const prime = async (t) => {
      try {
        this._level(t, 0);
        await t.el.play();
        t.el.pause();
        t.el.currentTime = 0;
      } catch { /* autoplay still blocked; the next gesture will retry */ }
    };
    const deadline = new Promise((r) => setTimeout(r, timeoutMs));
    await Promise.race([
      Promise.all(Object.values(this.tracks).map(prime)),
      deadline,
    ]);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
  }

  setMuted(m) {
    this.muted = m;
    if (m) for (const t of Object.values(this.tracks)) this._level(t, 0);
  }

  /** Cross-fade to a movement. No-op if already there. */
  play(state, { fade = 2.6 } = {}) {
    if (this.state === state) return;
    this.state = state;
    for (const [key, t] of Object.entries(this.tracks)) {
      const want = key === state ? 1 : 0;
      if (want && !t.playing) {
        t.playing = true;
        t.el.play().catch(() => { t.playing = false; });
      }
      t.target = want;
      t.fadeRate = 1 / Math.max(0.1, fade);
    }
  }

  stop({ fade = 2.0 } = {}) {
    this.state = null;
    for (const t of Object.values(this.tracks)) {
      t.target = 0;
      t.fadeRate = 1 / Math.max(0.1, fade);
    }
  }

  /** Briefly duck the score so a bell or a death can land. */
  duck(amount = 0.4, seconds = 1.4) {
    this._duck = amount;
    this._duckUntil = (this._clock || 0) + seconds;
  }

  update(dt) {
    this._clock = (this._clock || 0) + dt;
    if (this._duck !== undefined && this._clock > this._duckUntil) this._duck = undefined;
    const duck = this._duck !== undefined ? this._duck : 1;

    for (const t of Object.values(this.tracks)) {
      const rate = (t.fadeRate || 0.4) * dt;
      if (t.gain < t.target) t.gain = Math.min(t.target, t.gain + rate);
      else if (t.gain > t.target) t.gain = Math.max(t.target, t.gain - rate);

      const v = this.muted ? 0 : t.gain * this.volume * t.def.gain * duck;
      this._level(t, v);

      // Pause only once the fade has actually run its course AND the ramp has
      // had time to land. Pausing on the same frame the gain reaches zero cuts
      // the tail off the fade it just performed.
      if (t.gain <= 0.001 && t.playing && t.target === 0) {
        t.silent = (t.silent || 0) + dt;
        if (t.silent > 0.25) { t.el.pause(); t.playing = false; t.silent = 0; }
      } else {
        t.silent = 0;
      }
    }
  }

  get nowPlaying() {
    return this.state ? MUSIC[this.state].title : null;
  }

  dispose() {
    for (const t of Object.values(this.tracks)) {
      t.el.pause();
      t.el.src = '';
    }
  }
}
