// THE BLACK BELL — procedural sound bank.
//
// Zero sample files. Every cue is synthesized from a handful of cached noise
// buffers, oscillators, biquads, waveshapers and one generated stone-crypt
// impulse response. Bus layout:
//
//   voice.gain -> voice.pan -+-> dryBus ------------------+-> master -> HP -> comp -> out
//                            \-> voice.send -> convolver -+
//                                              -> wetTone -> wetBus -/
//
// Voice slots (gain/pan/send triples) are pooled and never re-created; only the
// short-lived per-cue nodes are allocated, and those are disconnected wholesale
// when the voice's scheduled tail expires.

const MAX_VOICES = 24;
const LOOKAHEAD = 0.012;        // schedule slightly ahead of currentTime
const TAIL_MARGIN = 0.15;       // seconds of slack before freeing a voice
const IR_SECONDS = 3.6;

let ctx = null;
let initPromise = null;
let readyFlag = false;

let master = null;
let masterHP = null;
let comp = null;
let dryBus = null;
let wetBus = null;
let wetTone = null;
let convolver = null;

let masterVolume = 0.9;
let muted = false;

const noiseCache = new Map();
const curveCache = new Map();
const warned = new Set();

const freeSlots = [];
const activeVoices = [];
let voiceSeq = 0;
let generation = 0;   // bumped by dispose() so an in-flight init() can bail

// ---------------------------------------------------------------------------
// small math helpers
// ---------------------------------------------------------------------------

function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
function opt(x, def, lo, hi) {
  return typeof x === 'number' && isFinite(x) ? clamp(x, lo, hi) : def;
}
function rnd(a, b) { return a + Math.random() * (b - a); }
function rndi(a, b) { return a + Math.floor(Math.random() * (b - a + 1)); }
function coin() { return Math.random() < 0.5; }

function nyquist() { return (ctx ? ctx.sampleRate : 48000) * 0.48; }
function fq(x) { return clamp(x, 10, nyquist()); }
function oq(x) { return clamp(x, 0.02, nyquist()); }

function warnOnce(key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  if (typeof console !== 'undefined' && console.warn) console.warn(msg);
}

// ---------------------------------------------------------------------------
// cached noise buffers — generated once per context, never per play
// ---------------------------------------------------------------------------

const NOISE_SECONDS = { white: 2.5, pink: 4, brown: 4, gristle: 2.2, crackle: 3 };

function fillWhite(d) {
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
}

function fillPink(d) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    d[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.16, -1, 1);
    b6 = w * 0.115926;
  }
}

function fillBrown(d) {
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    last = (last + 0.022 * w) / 1.022;
    d[i] = clamp(last * 4.2, -1, 1);
  }
}

// White noise chopped by a fast stepped random envelope with dropouts: the raw
// texture behind every wet gore layer.
function fillGristle(d, sr) {
  let hold = 0, amp = 0;
  for (let i = 0; i < d.length; i++) {
    if (hold-- <= 0) {
      hold = Math.floor((0.0012 + Math.random() * 0.011) * sr);
      amp = Math.random() < 0.22 ? 0 : Math.pow(Math.random(), 1.4);
    }
    d[i] = (Math.random() * 2 - 1) * amp;
  }
}

// Sparse exponentially-decaying micro-bursts: embers, chain links, bone chips.
function fillCrackle(d, sr) {
  d.fill(0);
  let i = 0;
  while (i < d.length) {
    i += Math.floor((0.0015 + Math.random() * 0.028) * sr);
    if (i >= d.length) break;
    const amp = Math.pow(Math.random(), 2.2) * (coin() ? 1 : -1);
    const len = Math.floor((0.0006 + Math.random() * 0.0045) * sr);
    const k = 1 / Math.max(1, len * 0.34);
    for (let j = 0; j < len && i + j < d.length; j++) {
      d[i + j] = clamp(d[i + j] + amp * Math.exp(-j * k) * (Math.random() * 2 - 1), -1, 1);
    }
    i += len;
  }
}

function noiseBuffer(kind) {
  let buf = noiseCache.get(kind);
  if (buf) return buf;
  const sr = ctx.sampleRate;
  const len = Math.max(1024, Math.floor((NOISE_SECONDS[kind] || 2) * sr));
  buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    if (kind === 'pink') fillPink(d);
    else if (kind === 'brown') fillBrown(d);
    else if (kind === 'gristle') fillGristle(d, sr);
    else if (kind === 'crackle') fillCrackle(d, sr);
    else fillWhite(d);
  }
  noiseCache.set(kind, buf);
  return buf;
}

// ---------------------------------------------------------------------------
// waveshaper curves — cached by kind+amount
// ---------------------------------------------------------------------------

function shaperCurve(kind, amt) {
  const key = kind + ':' + amt;
  let c = curveCache.get(key);
  if (c) return c;
  const n = 2048;
  c = new Float32Array(n);
  const norm = Math.tanh(amt) || 1;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    let y;
    switch (kind) {
      case 'sat':
        y = Math.tanh(amt * x) / norm;
        break;
      case 'asym': // even harmonics: meat rather than fizz
        y = x >= 0 ? Math.tanh(amt * x) / norm : Math.tanh(amt * 0.42 * x) / norm;
        break;
      case 'grit': {
        const k = amt * 22;
        y = ((3 + k) * x * 0.32) / (1 + k * Math.abs(x) * 0.32);
        break;
      }
      case 'fold': // wavefolding: inharmonic metal for arcane cues
        y = Math.sin(x * amt * Math.PI) * (1 - Math.abs(x) * 0.25);
        break;
      default:
        y = clamp(x * amt, -1, 1);
        break;
    }
    c[i] = clamp(y, -1, 1);
  }
  curveCache.set(key, c);
  return c;
}

// ---------------------------------------------------------------------------
// impulse response — one long, dark stone-crypt tail
// ---------------------------------------------------------------------------

const IR_TAPS = [0.011, 0.019, 0.031, 0.043, 0.058, 0.074, 0.097, 0.121];

function makeImpulse(seconds, decayPow, damp) {
  const sr = ctx.sampleRate;
  const len = Math.floor(seconds * sr);
  const buf = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(0.019 * sr);
  let peak = 1e-6;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      if (i < pre) { d[i] = 0; continue; }
      const n = (i - pre) / (len - pre);
      const s = (Math.random() * 2 - 1) * Math.pow(1 - n, decayPow) * Math.exp(-n * 2.6);
      lp += (s - lp) * damp;
      d[i] = lp;
    }
    for (let k = 0; k < IR_TAPS.length; k++) {
      const tp = IR_TAPS[k];
      const idx = pre + Math.floor((tp + Math.random() * 0.005) * sr);
      if (idx < len) d[idx] += (Math.random() * 2 - 1) * 0.6 * (1 - k / (IR_TAPS.length + 2));
    }
    for (let i = 0; i < len; i++) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  const g = 0.9 / peak;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] *= g;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// envelope helpers
// ---------------------------------------------------------------------------

// Percussive: snap to peak, exponential fall. Returns the absolute end time.
function envHit(param, t0, peak, atk, dur, tail) {
  const p = Math.max(1e-4, peak);
  const a = Math.max(0.0006, atk);
  const d = Math.max(0.004, dur);
  const tl = tail === undefined ? 0.008 : tail;
  param.setValueAtTime(1e-4, t0);
  param.exponentialRampToValueAtTime(p, t0 + a);
  param.exponentialRampToValueAtTime(p * 0.0008, t0 + a + d);
  param.linearRampToValueAtTime(0, t0 + a + d + tl);
  return t0 + a + d + tl;
}

// Attack / decay / sustain-hold / release. Returns the absolute end time.
function envADSR(param, t0, peak, a, d, sus, hold, rel) {
  const p = Math.max(1e-4, peak);
  const s = Math.max(1e-4, p * clamp(sus, 0.001, 1));
  const ta = Math.max(0.001, a);
  const td = Math.max(0.004, d);
  const th = Math.max(0, hold);
  const tr = Math.max(0.01, rel);
  param.setValueAtTime(1e-4, t0);
  param.linearRampToValueAtTime(p, t0 + ta);
  param.exponentialRampToValueAtTime(s, t0 + ta + td);
  param.setValueAtTime(s, t0 + ta + td + th);
  param.exponentialRampToValueAtTime(1e-4, t0 + ta + td + th + tr);
  param.linearRampToValueAtTime(0, t0 + ta + td + th + tr + 0.01);
  return t0 + ta + td + th + tr + 0.01;
}

// Stepped random amplitude — the granular chew under every gore layer.
function granulate(param, t0, dur, steps, lo, hi, peak, shape) {
  const n = Math.max(2, steps | 0);
  const dt = dur / n;
  const sh = shape === undefined ? 1.6 : shape;
  param.setValueAtTime(1e-4, t0);
  for (let i = 0; i < n; i++) {
    const k = i / n;
    const fall = Math.pow(1 - k, sh);
    const v = peak * fall * (lo + Math.random() * (hi - lo));
    param.setValueAtTime(Math.max(1e-4, v), t0 + i * dt);
  }
  param.setValueAtTime(1e-4, t0 + dur);
  param.linearRampToValueAtTime(0, t0 + dur + 0.01);
  return t0 + dur + 0.01;
}

function sweep(param, t0, v0, t1, v1) {
  param.setValueAtTime(Math.max(1e-4, v0), t0);
  param.exponentialRampToValueAtTime(Math.max(1e-4, v1), Math.max(t1, t0 + 0.002));
}

function sweepFreq(param, t0, f0, t1, f1) { sweep(param, t0, fq(f0), t1, fq(f1)); }

// ---------------------------------------------------------------------------
// node factories — everything registers with the voice for teardown
// ---------------------------------------------------------------------------

function nGain(v, value) {
  const g = ctx.createGain();
  g.gain.value = value;
  v.nodes.push(g);
  return g;
}

function nBq(v, type, freq, q, gainDb) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = fq(freq);
  if (q !== undefined) f.Q.value = clamp(q, 0.0001, 40);
  if (gainDb !== undefined) f.gain.value = clamp(gainDb, -40, 40);
  v.nodes.push(f);
  return f;
}

function nShape(v, kind, amt, oversample) {
  const w = ctx.createWaveShaper();
  w.curve = shaperCurve(kind, amt);
  w.oversample = oversample || '2x';
  v.nodes.push(w);
  return w;
}

function nDelay(v, maxSec) {
  const d = ctx.createDelay(maxSec);
  v.nodes.push(d);
  return d;
}

function nOsc(v, type, freq) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = oq(freq);
  return o;
}

function nNoise(v, kind, rate) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuffer(kind);
  s.loop = true;
  s.playbackRate.value = clamp(rate || 1, 0.05, 8);
  return s;
}

function startSrc(v, node, t0, t1, offset) {
  const s = Math.max(t0, ctx.currentTime);
  const e = Math.max(s + 0.006, t1);
  if (offset === undefined) node.start(s);
  else node.start(s, offset);
  node.stop(e);
  node._t0 = s;                 // an early teardown must never stop before start
  v.srcs.push(node);
  if (e > v.end) v.end = e;
  return e;
}

function startNoise(v, node, t0, t1) {
  return startSrc(v, node, t0, t1, Math.random() * node.buffer.duration * 0.85);
}

// ---------------------------------------------------------------------------
// composite building blocks
// ---------------------------------------------------------------------------

function noiseBurst(v, out, kind, t, dur, f0, f1, q, peak, type, atk) {
  const n = nNoise(v, kind, rnd(0.85, 1.2));
  const f = nBq(v, type || 'bandpass', f0, q);
  sweepFreq(f.frequency, t, f0, t + dur, f1);
  const g = nGain(v, 0);
  const e = envHit(g.gain, t, peak, atk === undefined ? 0.002 : atk, dur);
  n.connect(f); f.connect(g); g.connect(out);
  startNoise(v, n, t, e);
  return e;
}

// Filtered noise with a downward resonant sweep, granular chew, saturation and
// an optional ring-modulated wet layer. The core of every gore cue.
function wetBurst(v, out, kind, t, dur, f0, f1, q, peak, drive, steps, ringHz) {
  const n = nNoise(v, kind, rnd(0.8, 1.35));
  const bp = nBq(v, 'bandpass', f0, q);
  sweepFreq(bp.frequency, t, f0, t + dur, f1);
  const sh = nShape(v, 'asym', drive);
  const g = nGain(v, 0);
  const e = granulate(g.gain, t, dur, steps, 0.25, 1, peak);
  n.connect(bp); bp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, e);
  if (ringHz) {
    const carrier = nNoise(v, 'pink', rnd(0.7, 1.1));
    const ringLp = nBq(v, 'lowpass', f0 * 0.6, 1.1);
    const ring = nGain(v, 0);              // audio-rate multiply: mod drives .gain
    const mod = nOsc(v, 'sine', ringHz * rnd(0.85, 1.2));
    const modAmt = nGain(v, 0.9);
    const wet = nGain(v, 0);
    const we = envHit(wet.gain, t, peak * 0.55, 0.006, dur * 1.4);
    mod.connect(modAmt); modAmt.connect(ring.gain);
    carrier.connect(ringLp); ringLp.connect(ring); ring.connect(wet); wet.connect(out);
    startNoise(v, carrier, t, we);
    startSrc(v, mod, t, we);
    if (we > e) return we;
  }
  return e;
}

function thud(v, out, t, f0, f1, dur, peak, clickHz) {
  const o = nOsc(v, 'sine', f0);
  sweep(o.frequency, t, oq(f0), t + dur * 0.7, oq(f1));
  const g = nGain(v, 0);
  const e = envHit(g.gain, t, peak, 0.004, dur);
  const sh = nShape(v, 'sat', 1.5);
  o.connect(g); g.connect(sh); sh.connect(out);
  startSrc(v, o, t, e);
  if (clickHz) {
    const e2 = noiseBurst(v, out, 'white', t, 0.032, clickHz, clickHz * 0.5, 1.6, peak * 0.45, 'bandpass', 0.001);
    if (e2 > e) return e2;
  }
  return e;
}

function clickSeq(v, out, t, count, gapLo, gapHi, fLo, fHi, peak, durLo, durHi, decay) {
  let time = t, end = t;
  for (let i = 0; i < count; i++) {
    const lvl = peak * Math.pow(decay, i) * rnd(0.55, 1.15);
    const d = rnd(durLo, durHi);
    const f = rnd(fLo, fHi);
    const n = nNoise(v, coin() ? 'white' : 'crackle', rnd(0.8, 1.5));
    const bp = nBq(v, 'bandpass', f, rnd(3, 9));
    sweepFreq(bp.frequency, time, f, time + d, f * rnd(0.45, 0.85));
    const g = nGain(v, 0);
    const e = envHit(g.gain, time, lvl, 0.0008, d);
    n.connect(bp); bp.connect(g); g.connect(out);
    startNoise(v, n, time, e);
    if (e > end) end = e;
    time += rnd(gapLo, gapHi);
  }
  return end;
}

// Cracked, dull bell: inharmonic partial stack, independent decay per partial,
// detuned twins on the low partials for beating, plus a strike transient.
const BELL_RATIOS = [0.5, 1, 1.183, 1.506, 2.0, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796];
const BELL_WEIGHTS = [0.9, 1.0, 0.6, 0.46, 0.52, 0.3, 0.25, 0.2, 0.13, 0.085, 0.055];

function bellStrike(v, out, t, base, dur, count, bright, level) {
  const sum = nGain(v, 1);
  const lp = nBq(v, 'lowpass', base * 9 * bright, 0.85);
  sweepFreq(lp.frequency, t, base * 9 * bright, t + dur * 0.8, Math.max(130, base * 2.1));
  const notch = nBq(v, 'peaking', base * 3.4, 3.5, -9);
  const sat = nShape(v, 'sat', 1.8);
  const trim = nGain(v, level);
  sum.connect(lp); lp.connect(notch); notch.connect(sat); sat.connect(trim); trim.connect(out);

  const n = Math.min(count, BELL_RATIOS.length);
  let end = t;
  for (let i = 0; i < n; i++) {
    const ratio = BELL_RATIOS[i] * (1 + (Math.random() - 0.5) * 0.009);
    const f = base * ratio;
    const pd = dur * (0.24 + 0.76 / Math.pow(ratio, 0.85)) * rnd(0.82, 1.2);
    const o = nOsc(v, 'sine', f);
    const g = nGain(v, 0);
    const e = envHit(g.gain, t, BELL_WEIGHTS[i] * 0.46, 0.003, pd);
    o.connect(g); g.connect(sum);
    startSrc(v, o, t, e);
    if (e > end) end = e;
    if (i < 3) {
      const beat = rnd(0.4, 1.9) * (coin() ? 1 : -1);
      const o2 = nOsc(v, 'sine', f + beat);
      const g2 = nGain(v, 0);
      const e2 = envHit(g2.gain, t, BELL_WEIGHTS[i] * 0.3, 0.004, pd * rnd(0.85, 1.1));
      o2.connect(g2); g2.connect(sum);
      startSrc(v, o2, t, e2);
      if (e2 > end) end = e2;
    }
  }
  // strike: dull wooden knock plus a hard clack
  const s1 = noiseBurst(v, trim, 'white', t, 0.055, base * 6.2 * bright, base * 2.4, 1.2, 0.5, 'bandpass', 0.001);
  const s2 = noiseBurst(v, trim, 'white', t, 0.014, base * 13 * bright, base * 7, 0.9, 0.34, 'bandpass', 0.0007);
  return Math.max(end, s1, s2);
}

// Rising / hanging detuned cluster with a slow filter opening and tremolo.
const CLUSTER_RATIOS = [1, 1.5, 2, 2.5, 3, 4, 5, 6];

/**
 * A detuned cluster under a moving lowpass.
 *
 * `fromHz` lets a caller run the filter DOWNWARD. That matters: an opening
 * filter over a sustained cluster is the single most sci-fi gesture in this
 * whole bank, and anything attached to a death must not do it.
 */
function shimmer(v, out, t, root, dur, voices, riseSemis, level, openHz, fromHz) {
  const mix = nGain(v, 0);
  const start = fromHz || 260;
  const lp = nBq(v, 'lowpass', start, 1.3);
  sweepFreq(lp.frequency, t, start, t + dur * 0.72, openHz || 3200);
  const hp = nBq(v, 'highpass', 90, 0.7);
  mix.connect(lp); lp.connect(hp); hp.connect(out);
  const end = envADSR(mix.gain, t, level, dur * 0.34, dur * 0.18, 0.72, dur * 0.16, dur * 0.34);

  const lfo = nOsc(v, 'sine', rnd(0.45, 1.35));
  const lfoAmt = nGain(v, 0.16);
  lfo.connect(lfoAmt);
  startSrc(v, lfo, t, end);

  const rise = riseSemis ? Math.pow(2, riseSemis / 12) : 0;
  for (let i = 0; i < voices; i++) {
    const ratio = CLUSTER_RATIOS[i % CLUSTER_RATIOS.length];
    const f = root * ratio * (1 + (Math.random() - 0.5) * 0.013);
    const o = nOsc(v, i % 2 ? 'triangle' : 'sine', f);
    if (rise) sweep(o.frequency, t, oq(f), t + dur * 0.85, oq(f * rise));
    const g = nGain(v, 0);
    const e = envADSR(g.gain, t + i * 0.035, 0.82 / voices, dur * rnd(0.3, 0.5), dur * 0.2,
      0.7, dur * 0.14, dur * rnd(0.3, 0.45));
    lfoAmt.connect(g.gain);
    o.connect(g); g.connect(mix);
    startSrc(v, o, t, e);
  }
  return end;
}

// Two-formant throat: detuned saws + noise, pitch envelope, heavy grit.
function voxLayer(v, out, t, f0, f1, f2, dur, fm1, fm2, drive, noiseMix, vibHz, vibCents, level) {
  const mix = nGain(v, 1);
  const sh = nShape(v, 'grit', drive, '4x');
  const body = nGain(v, 0);
  const end = envADSR(body.gain, t, level, dur * 0.12, dur * 0.22, 0.72, dur * 0.32, dur * 0.36);
  mix.connect(sh); sh.connect(body);

  const fA = nBq(v, 'bandpass', fm1, 7);
  const fB = nBq(v, 'bandpass', fm2, 9.5);
  const gA = nGain(v, 0.85);
  const gB = nGain(v, 0.5);
  const thru = nGain(v, 0.3);
  body.connect(fA); fA.connect(gA); gA.connect(out);
  body.connect(fB); fB.connect(gB); gB.connect(out);
  body.connect(thru); thru.connect(out);
  sweepFreq(fA.frequency, t, fm1, t + dur, fm1 * rnd(0.6, 0.85));
  sweepFreq(fB.frequency, t, fm2, t + dur, fm2 * rnd(0.55, 0.9));

  const lfo = nOsc(v, 'sine', vibHz);
  const lfoAmt = nGain(v, vibCents);
  lfo.connect(lfoAmt);
  startSrc(v, lfo, t, end);

  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, i ? 'sawtooth' : 'sawtooth', f0);
    o.detune.value = i ? rnd(6, 22) : rnd(-22, -6);
    lfoAmt.connect(o.detune);
    // A throat does not glissando cleanly. Walk the pitch in short jittered
    // steps instead of two smooth ramps — smooth ramps over a wide interval are
    // exactly the Looney Tunes slide-whistle gesture.
    o.frequency.setValueAtTime(oq(f0), t);
    const legs = 7;
    for (let k = 1; k <= legs; k++) {
      const u = k / legs;
      const target = u < 0.3 ? f0 + (f1 - f0) * (u / 0.3) : f1 + (f2 - f1) * ((u - 0.3) / 0.7);
      const jit = target * rnd(0.88, 1.14);
      o.frequency.exponentialRampToValueAtTime(oq(jit), t + dur * u * 0.95);
    }
    const g = nGain(v, i ? 0.34 : 0.5);
    o.connect(g); g.connect(mix);
    startSrc(v, o, t, end);
  }
  if (noiseMix > 0) {
    const n = nNoise(v, 'pink', rnd(0.9, 1.2));
    const bp = nBq(v, 'bandpass', fm2 * 1.15, 2.2);
    const g = nGain(v, noiseMix);
    n.connect(bp); bp.connect(g); g.connect(mix);
    startNoise(v, n, t, end);
  }
  return end;
}

// Stone-on-stone: drifting resonant scrape over a dull body.
function scrape(v, out, t, dur, fBase, q, peak, drive, drift) {
  const n = nNoise(v, coin() ? 'brown' : 'pink', rnd(0.55, 1.05));
  const bp = nBq(v, 'bandpass', fBase, q);
  const hp = nBq(v, 'highpass', 220, 0.7);
  const sh = nShape(v, 'asym', drive);
  const g = nGain(v, 0);
  bp.frequency.setValueAtTime(fq(fBase), t);
  const hops = 5;
  for (let i = 1; i <= hops; i++) {
    bp.frequency.linearRampToValueAtTime(fq(fBase * rnd(1 - drift, 1 + drift)), t + (dur * i) / hops);
  }
  const e = granulate(g.gain, t, dur, Math.max(6, Math.round(dur * 90)), 0.45, 1, peak, 0.9);
  n.connect(hp); hp.connect(bp); bp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, e);
  return e;
}

// ---------------------------------------------------------------------------
// cue implementations
// ---------------------------------------------------------------------------

function cueUiHover(v, t, r) {
  const out = v.out;
  const a = noiseBurst(v, out, 'white', t, 0.032 / r, 2700 * r, 1500 * r, 2.4, 0.5, 'bandpass', 0.001);
  const o = nOsc(v, 'sine', 1350 * r * rnd(0.96, 1.05));
  const g = nGain(v, 0);
  const b = envHit(g.gain, t, 0.2, 0.002, 0.05 / r);
  o.connect(g); g.connect(out);
  startSrc(v, o, t, b);
  return Math.max(a, b);
}

function cueUiClick(v, t, r) {
  const out = v.out;
  const sh = nShape(v, 'sat', 2.2);
  sh.connect(out);
  const a = noiseBurst(v, sh, 'white', t, 0.045 / r, 980 * r * rnd(0.94, 1.08), 420 * r, 3.4, 0.75, 'bandpass', 0.0008);
  const o = nOsc(v, 'triangle', 246 * r * rnd(0.97, 1.04));
  sweep(o.frequency, t, oq(246 * r), t + 0.06 / r, oq(160 * r));
  const g = nGain(v, 0);
  const b = envHit(g.gain, t, 0.4, 0.002, 0.075 / r);
  o.connect(g); g.connect(sh);
  startSrc(v, o, t, b);
  return Math.max(a, b);
}

function cueUiBack(v, t, r) {
  const out = v.out;
  const o = nOsc(v, 'triangle', 430 * r);
  sweep(o.frequency, t, oq(430 * r * rnd(0.97, 1.03)), t + 0.12 / r, oq(232 * r));
  const g = nGain(v, 0);
  const a = envHit(g.gain, t, 0.42, 0.004, 0.13 / r);
  const lp = nBq(v, 'lowpass', 2200 * r, 0.8);
  o.connect(g); g.connect(lp); lp.connect(out);
  startSrc(v, o, t, a);
  const b = noiseBurst(v, out, 'white', t, 0.026 / r, 1400 * r, 700 * r, 2.4, 0.3, 'bandpass', 0.001);
  return Math.max(a, b);
}

function cueUiDeny(v, t, r) {
  const out = v.out;
  const dur = 0.22 / r;
  const sh = nShape(v, 'crush', 2.6);
  const lp = nBq(v, 'lowpass', 620 * r, 2.4);
  const g = nGain(v, 0);
  sh.connect(lp); lp.connect(g); g.connect(out);
  const end = granulate(g.gain, t, dur, 12, 0.4, 1, 0.44, 0.7);
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sawtooth', (i ? 97.4 : 91.1) * r * rnd(0.99, 1.01));
    const og = nGain(v, 0.5);
    o.connect(og); og.connect(sh);
    startSrc(v, o, t, end);
  }
  const c = noiseBurst(v, out, 'white', t, 0.03 / r, 700 * r, 300 * r, 3, 0.3, 'bandpass', 0.001);
  return Math.max(end, c);
}

function cuePieceLift(v, t, r) {
  const out = v.out;
  const dur = 0.1 / r;
  const n = nNoise(v, 'brown', rnd(0.8, 1.1));
  const bp = nBq(v, 'bandpass', 760 * r, 3.2);
  // downward, and shallow: stone leaving stone, not a blip
  sweepFreq(bp.frequency, t, 900 * r, t + dur, 520 * r);
  const sh = nShape(v, 'asym', 1.5);
  const g = nGain(v, 0);
  const a = granulate(g.gain, t, dur, 12, 0.35, 1, 0.55, 0.8);
  n.connect(bp); bp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, a);
  const b = noiseBurst(v, out, 'white', t + 0.01 / r, 0.05 / r, 2600 * r, 1500 * r, 1.4, 0.08, 'highpass', 0.004);
  const c = thud(v, out, t, 120 * r, 78 * r, 0.06 / r, 0.22, 0);
  return Math.max(a, b, c);
}

function cuePiecePlace(v, t, r) {
  const out = v.out;
  const a = thud(v, out, t, 92 * r * rnd(0.94, 1.07), 50 * r, 0.15 / r, 0.9, 0);
  const b = noiseBurst(v, out, 'white', t, 0.05 / r, 1500 * r, 520 * r, 1.1, 0.55, 'lowpass', 0.0008);
  const c = scrape(v, out, t + 0.05 / r, 0.07 / r, 1250 * r, 4, 0.2, 1.4, 0.25);
  return Math.max(a, b, c);
}

function cueMoveSlide(v, t, r) {
  const out = v.out;
  const dur = rnd(0.28, 0.4) / r;
  const a = scrape(v, out, t, dur, 800 * r * rnd(0.9, 1.15), 4.5, 0.5, 1.6, 0.35);
  const n = nNoise(v, 'brown', 0.6);
  const lp = nBq(v, 'lowpass', 210 * r, 1.1);
  const g = nGain(v, 0);
  const b = envADSR(g.gain, t, 0.3, dur * 0.3, dur * 0.2, 0.8, dur * 0.3, 0.09 / r);
  n.connect(lp); lp.connect(g); g.connect(out);
  startNoise(v, n, t, b);
  const c = thud(v, out, t + dur, 86 * r, 48 * r, 0.11 / r, 0.5, 1200 * r);
  return Math.max(a, b, c);
}

function cueMoveGallop(v, t, r) {
  const out = v.out;
  const levels = [0.85, 0.62, 1, 0.7];
  let time = t, end = t;
  for (let i = 0; i < 4; i++) {
    const e = thud(v, out, time, rnd(96, 118) * r, rnd(46, 58) * r, rnd(0.09, 0.14) / r,
      levels[i] * rnd(0.85, 1.1), rnd(1200, 2100) * r);
    if (e > end) end = e;
    time += rnd(0.075, 0.14) / r;
  }
  const d = noiseBurst(v, out, 'pink', t, 0.4 / r, 2600 * r, 900 * r, 1.2, 0.09, 'highpass', 0.05);
  return Math.max(end, d);
}

function cueCaptureSlash(v, t, r) {
  const out = v.out;
  const a = noiseBurst(v, out, 'white', t, 0.09 / r, 520 * r, 4400 * r, 2.6, 0.6, 'bandpass', 0.006);
  const b = noiseBurst(v, out, 'white', t + 0.09 / r, 0.12 / r, 4400 * r, 900 * r, 2.4, 0.5, 'bandpass', 0.004);
  const ringHp = nBq(v, 'highpass', 900 * r, 0.7);
  ringHp.connect(out);
  let c = t;
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sine', (i ? 1720 : 1150) * r * rnd(0.96, 1.05));
    const g = nGain(v, 0);
    const e = envHit(g.gain, t + 0.02 / r, i ? 0.06 : 0.09, 0.001, 0.26 / r);
    o.connect(g); g.connect(ringHp);
    startSrc(v, o, t, e);
    if (e > c) c = e;
  }
  const d = wetBurst(v, out, 'gristle', t + 0.06 / r, 0.2 / r, 2200 * r, 380 * r, 4, 0.55, 2.6, 18, 62 * r);
  const e2 = thud(v, out, t + 0.05 / r, 92 * r, 44 * r, 0.16 / r, 0.5, 0);
  return Math.max(a, b, c, d, e2);
}

function cueCaptureCrush(v, t, r) {
  const out = v.out;
  const a = clickSeq(v, out, t, 5, 0.008 / r, 0.028 / r, 900 * r, 2700 * r, 0.6, 0.007 / r, 0.02 / r, 0.9);
  const b = thud(v, out, t + 0.01 / r, 88 * r, 38 * r, 0.28 / r, 1, 0);
  const c = wetBurst(v, out, 'gristle', t + 0.02 / r, 0.3 / r, 1500 * r, 250 * r, 5, 0.6, 3, 24, 48 * r);
  const o = nOsc(v, 'sine', 54 * r);
  sweep(o.frequency, t, oq(54 * r), t + 0.3 / r, oq(28 * r));
  const g = nGain(v, 0);
  const d = envHit(g.gain, t, 0.55, 0.006, 0.34 / r);
  const sh = nShape(v, 'sat', 1.3);
  o.connect(g); g.connect(sh); sh.connect(out);
  startSrc(v, o, t, d);
  return Math.max(a, b, c, d);
}

function cueCaptureBite(v, t, r) {
  const out = v.out;
  const snapSh = nShape(v, 'fold', 1.35);
  snapSh.connect(out);
  const a = noiseBurst(v, snapSh, 'white', t, 0.022 / r, 2300 * r, 1100 * r, 8, 0.75, 'bandpass', 0.0006);
  const growl = nGain(v, 0);
  const gsh = nShape(v, 'grit', 3);
  const glp = nBq(v, 'lowpass', 520 * r, 2.6);
  growl.connect(gsh); gsh.connect(glp); glp.connect(out);
  const b = envADSR(growl.gain, t, 0.36, 0.02 / r, 0.08 / r, 0.6, 0.1 / r, 0.12 / r);
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sawtooth', (i ? 78 : 71) * r * rnd(0.98, 1.02));
    sweep(o.frequency, t, oq((i ? 78 : 71) * r), t + 0.28 / r, oq((i ? 58 : 53) * r));
    const g = nGain(v, 0.5);
    o.connect(g); g.connect(growl);
    startSrc(v, o, t, b);
  }
  const c = wetBurst(v, out, 'gristle', t + 0.03 / r, 0.26 / r, 1000 * r, 300 * r, 4.5, 0.5, 2.6, 22, 54 * r);
  const d = clickSeq(v, out, t + 0.04 / r, 2, 0.02 / r, 0.05 / r, 800 * r, 2000 * r, 0.4, 0.008 / r, 0.018 / r, 0.8);
  return Math.max(a, b, c, d);
}

function cueCaptureArcane(v, t, r) {
  const out = v.out;
  // A rite kill is a struck bell and a body opening. No rising sweep, no ring
  // mod, no feedback delay — those three together are what made this read as a
  // laser instead of as something dying on a causeway.
  const a = bellStrike(v, out, t, 138 * r * rnd(0.97, 1.04), 1.6 / r, 7, 0.5, 0.5);

  // the working collapsing inward: a sub that falls, never one that climbs
  const sub = nOsc(v, 'sine', 124 * r);
  sweep(sub.frequency, t, oq(124 * r), t + 0.44 / r, oq(27 * r));
  const sg = nGain(v, 0);
  const b = envHit(sg.gain, t, 0.55, 0.004, 0.46 / r);
  sub.connect(sg); sg.connect(out);
  startSrc(v, sub, t, b);

  // the part that actually kills
  const c = wetBurst(v, out, 'gristle', t + 0.02 / r, 0.26 / r, 1900 * r, 300 * r, 4, 0.62, 2.8, 20, 54 * r);

  // ash exhaling out of the wound — dark, and falling
  const air = nNoise(v, 'brown', rnd(0.9, 1.15));
  const bp = nBq(v, 'bandpass', 900 * r, 0.8);
  sweepFreq(bp.frequency, t, 1500 * r, t + 0.62 / r, 240 * r);
  const ag = nGain(v, 0);
  const d = envADSR(ag.gain, t, 0.30, 0.02 / r, 0.14 / r, 0.45, 0.10 / r, 0.44 / r);
  air.connect(bp); bp.connect(ag); ag.connect(out);
  startNoise(v, air, t, d);

  const e = thud(v, out, t + 0.03 / r, 84 * r, 38 * r, 0.20 / r, 0.55, 0);
  return Math.max(a, b, c, d, e);
}


function cueBoneCrunch(v, t, r) {
  const out = v.out;
  const count = rndi(5, 8);
  const a = clickSeq(v, out, t, count, 0.006 / r, 0.045 / r, 700 * r, 2800 * r, 0.62, 0.007 / r, 0.026 / r, 0.9);
  const b = thud(v, out, t + 0.01 / r, 98 * r, 56 * r, 0.13 / r, 0.5, 0);
  const snapSh = nShape(v, 'fold', 1.5);
  snapSh.connect(out);
  const c = noiseBurst(v, snapSh, 'white', t + rnd(0.02, 0.06) / r, 0.03 / r, 2600 * r, 1200 * r, 6, 0.5, 'bandpass', 0.0006);
  const d = wetBurst(v, out, 'gristle', t, 0.14 / r, 1800 * r, 500 * r, 5, 0.3, 2, 14, 0);
  return Math.max(a, b, c, d);
}

function cueBloodSplat(v, t, r) {
  const out = v.out;
  const n = nNoise(v, 'white', rnd(0.8, 1.3));
  const lp = nBq(v, 'lowpass', 4200 * r, 2.4);
  sweepFreq(lp.frequency, t, 4200 * r, t + 0.17 / r, 320 * r);
  const sh = nShape(v, 'asym', 2.2);
  const g = nGain(v, 0);
  const a = granulate(g.gain, t, 0.17 / r, 18, 0.3, 1, 0.85);
  n.connect(lp); lp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, a);

  const carrier = nNoise(v, 'pink', rnd(0.7, 1.1));
  const ring = nGain(v, 0);
  const mod = nOsc(v, 'sine', 52 * r * rnd(0.8, 1.3));
  const modAmt = nGain(v, 0.95);
  const bp = nBq(v, 'bandpass', 920 * r, 3.2);
  const wg = nGain(v, 0);
  mod.connect(modAmt); modAmt.connect(ring.gain);
  carrier.connect(bp); bp.connect(ring); ring.connect(wg); wg.connect(out);
  const b = envHit(wg.gain, t, 0.5, 0.008, 0.24 / r);
  startNoise(v, carrier, t, b);
  startSrc(v, mod, t, b);

  let c = t;
  const drops = rndi(2, 4);
  for (let i = 0; i < drops; i++) {
    const dt = rnd(0.07, 0.4) / r;
    const e = noiseBurst(v, out, 'white', t + dt, 0.014 / r, rnd(1400, 3200) * r, 800 * r, 5, rnd(0.1, 0.24), 'bandpass', 0.0008);
    if (e > c) c = e;
  }
  return Math.max(a, b, c);
}

function cueFleshTear(v, t, r) {
  const out = v.out;
  const dur = 0.5 / r;
  const n = nNoise(v, 'gristle', 0.7);
  n.playbackRate.setValueAtTime(0.7, t);
  n.playbackRate.exponentialRampToValueAtTime(1.7, t + dur);
  const bp = nBq(v, 'bandpass', 380 * r, 4.2);
  bp.frequency.setValueAtTime(fq(380 * r), t);
  bp.frequency.exponentialRampToValueAtTime(fq(2700 * r), t + dur * 0.6);
  bp.frequency.exponentialRampToValueAtTime(fq(680 * r), t + dur);
  const sh = nShape(v, 'asym', 3.2);
  const g = nGain(v, 0);
  const a = granulate(g.gain, t, dur, 28, 0.3, 1, 0.6, 0.7);
  n.connect(bp); bp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, a);

  const rip = nGain(v, 0);
  const rlp = nBq(v, 'lowpass', 760 * r, 2);
  const ringMod = nOsc(v, 'sine', 19 * r);
  const ringAmt = nGain(v, 0.7);
  const ringGate = nGain(v, 0.4);
  ringMod.connect(ringAmt); ringAmt.connect(ringGate.gain);
  rip.connect(rlp); rlp.connect(ringGate); ringGate.connect(out);
  const b = envADSR(rip.gain, t, 0.34, dur * 0.25, dur * 0.2, 0.7, dur * 0.3, dur * 0.3);
  startSrc(v, ringMod, t, b);
  const saw = nOsc(v, 'sawtooth', 62 * r);
  sweep(saw.frequency, t, oq(62 * r), t + dur, oq(128 * r));
  saw.connect(rip);
  startSrc(v, saw, t, b);

  const c = wetBurst(v, out, 'gristle', t + dur * 0.78, 0.15 / r, 1400 * r, 260 * r, 5, 0.45, 2.4, 12, 44 * r);
  return Math.max(a, b, c);
}

function cueGoreBurst(v, t, r) {
  const out = v.out;
  const sub = nOsc(v, 'sine', 58 * r);
  sweep(sub.frequency, t, oq(58 * r), t + 0.36 / r, oq(26 * r));
  const sg = nGain(v, 0);
  const shSub = nShape(v, 'sat', 1.6);
  const a = envHit(sg.gain, t, 0.9, 0.005, 0.4 / r);
  sub.connect(sg); sg.connect(shSub); shSub.connect(out);
  startSrc(v, sub, t, a);

  const n = nNoise(v, 'white', rnd(0.85, 1.25));
  const bp = nBq(v, 'bandpass', 2600 * r, 7);
  sweepFreq(bp.frequency, t, 2600 * r, t + 0.44 / r, 175 * r);
  const sh = nShape(v, 'grit', 1.9, '2x');
  const g = nGain(v, 0);
  const b = granulate(g.gain, t, 0.44 / r, 24, 0.28, 1, 0.85);
  // the shaper makes harmonics up to Nyquist; wet meat has none of them
  const cap = nBq(v, 'lowpass', 3000 * r, 0.8);
  n.connect(bp); bp.connect(sh); sh.connect(g); g.connect(cap); cap.connect(out);
  startNoise(v, n, t, b);

  const c = wetBurst(v, out, 'gristle', t + 0.02 / r, 0.5 / r, 1300 * r, 220 * r, 4, 0.55, 3, 30, 38 * r);
  const tail = nNoise(v, 'pink', rnd(0.6, 0.9));
  const tlp = nBq(v, 'lowpass', 900 * r, 1.4);
  sweepFreq(tlp.frequency, t, 900 * r, t + 0.9 / r, 280 * r);
  const tg = nGain(v, 0);
  const d = envHit(tg.gain, t, 0.3, 0.03 / r, 0.9 / r);
  tail.connect(tlp); tlp.connect(tg); tg.connect(out);
  startNoise(v, tail, t, d);

  const e = clickSeq(v, out, t, 3, 0.012 / r, 0.05 / r, 700 * r, 1700 * r, 0.28, 0.008 / r, 0.022 / r, 0.85);
  return Math.max(a, b, c, d, e);
}

function cueDeathShriek(v, t, r) {
  const out = v.out;
  const dur = 0.95 / r;
  const rough = nGain(v, 0);
  // A throat has a top end. Without this cap the granulated vox bus sits at
  // 8-11kHz for most of a second, which is heard as a hiss, not a scream.
  const throat = nBq(v, 'lowpass', 3400 * r, 0.9);
  sweepFreq(throat.frequency, t, 3400 * r, t + dur, 1200 * r);
  rough.connect(throat); throat.connect(out);
  granulate(rough.gain, t, dur, 22, 0.62, 1, 1, 0.5);
  const a = voxLayer(v, rough, t, 470 * r * rnd(0.92, 1.1), 545 * r, 395 * r, dur,
    780 * r, 1900 * r, 2.6, 0.62, rnd(5.6, 7.4), rnd(16, 34), 0.55);
  const b = noiseBurst(v, out, 'white', t, 0.09 / r, 2500 * r, 1100 * r, 2.2, 0.15, 'bandpass', 0.004);
  const c = wetBurst(v, out, 'gristle', t + dur * 0.72, 0.22 / r, 1600 * r, 420 * r, 4, 0.3, 2.4, 16, 0);
  return Math.max(a, b, c, dur + t);
}

function cueDeathGurgle(v, t, r) {
  const out = v.out;
  const dur = 1.15 / r;
  const modGate = nGain(v, 0);
  const lp = nBq(v, 'lowpass', 880 * r, 1.6);
  modGate.connect(lp); lp.connect(out);
  granulate(modGate.gain, t, dur, 18, 0.12, 1, 1, 0.5);
  const a = voxLayer(v, modGate, t, 96 * r * rnd(0.9, 1.12), 118 * r, 62 * r, dur,
    530 * r, 1180 * r, 2.2, 0.42, rnd(3.2, 5.2), rnd(20, 46), 0.6);

  // bubbles: stepped-frequency sine ring-modulating brown noise
  const bub = nOsc(v, 'sine', 90 * r);
  const bubAmt = nGain(v, 0.95);
  const ring = nGain(v, 0);
  const carrier = nNoise(v, 'brown', rnd(0.6, 1));
  const bbp = nBq(v, 'bandpass', 420 * r, 2.4);
  const bg = nGain(v, 0);
  bub.connect(bubAmt); bubAmt.connect(ring.gain);
  carrier.connect(bbp); bbp.connect(ring); ring.connect(bg); bg.connect(out);
  const steps = 18;
  for (let i = 0; i < steps; i++) {
    bub.frequency.setValueAtTime(oq(rnd(42, 230) * r), t + (dur * i) / steps);
  }
  const b = granulate(bg.gain, t, dur, 16, 0.2, 1, 0.42, 0.6);
  startSrc(v, bub, t, b);
  startNoise(v, carrier, t, b);
  return Math.max(a, b, t + dur);
}

function cueDeathCollapse(v, t, r) {
  const out = v.out;
  const a = clickSeq(v, out, t, rndi(9, 11), 0.03 / r, 0.11 / r, 380 * r, 1500 * r, 0.5, 0.008 / r, 0.03 / r, 0.94);
  const b = thud(v, out, t + 0.02 / r, 78 * r, 38 * r, 0.24 / r, 0.8, 0);
  const dust = nNoise(v, 'pink', rnd(0.8, 1.1));
  // Bandpass, not highpass: stone dust is a hiss with a top, not an open shelf.
  const hp = nBq(v, 'bandpass', 1500 * r, 1.1);
  sweepFreq(hp.frequency, t, 1500 * r, t + 0.5 / r, 620 * r);
  const dg = nGain(v, 0);
  const c = envADSR(dg.gain, t, 0.10, 0.04 / r, 0.16 / r, 0.4, 0.14 / r, 0.34 / r);
  dust.connect(hp); hp.connect(dg); dg.connect(out);
  startNoise(v, dust, t, c);
  const rum = nNoise(v, 'brown', 0.55);
  const rlp = nBq(v, 'lowpass', 190 * r, 1.2);
  const rg = nGain(v, 0);
  const d = envHit(rg.gain, t, 0.34, 0.02 / r, 0.62 / r);
  rum.connect(rlp); rlp.connect(rg); rg.connect(out);
  startNoise(v, rum, t, d);
  return Math.max(a, b, c, d);
}

function cueSoulRise(v, t, r) {
  const out = v.out;
  const dur = 1.7 / r;
  // Something leaving a body: fixed pitch, dimming, receding. NOTHING here may
  // climb in frequency — a rising cluster under an opening filter is the exact
  // recipe for a sci-fi ascension, which is what this used to be.
  const a = shimmer(v, out, t, 131 * r * rnd(0.99, 1.01), dur, 5, 0, 0.34, 420 * r, 1050 * r);

  // the breath itself, going dull as it goes away
  const n = nNoise(v, 'pink', rnd(0.9, 1.1));
  const lp = nBq(v, 'lowpass', 2400 * r, 0.7);
  sweepFreq(lp.frequency, t, 2400 * r, t + dur * 0.85, 380 * r);
  const g = nGain(v, 0);
  const b = envADSR(g.gain, t, 0.22, 0.05 / r, dur * 0.30, 0.42, dur * 0.16, dur * 0.5);
  n.connect(lp); lp.connect(g); g.connect(out);
  startNoise(v, n, t, b);

  // one low partial, struck once and left to ring out under it
  const c = bellStrike(v, out, t + 0.04 / r, 98 * r * rnd(0.98, 1.02), 1.5 / r, 5, 0.25, 0.26);
  return Math.max(a, b, c);
}

function cueCheckToll(v, t, r) {
  return bellStrike(v, v.out, t, 196 * r * rnd(0.985, 1.015), 2.6 / r, 9, 1, 0.9);
}

function cueCheckmateBell(v, t, r) {
  const out = v.out;
  const base = 130.8 * r * rnd(0.99, 1.01);
  const a = bellStrike(v, out, t, base, 4.2 / r, 11, 0.86, 1);
  const sub = nOsc(v, 'sine', base * 0.5);
  sweep(sub.frequency, t, oq(base * 0.5), t + 1.2 / r, oq(base * 0.36));
  const sg = nGain(v, 0);
  const b = envHit(sg.gain, t, 0.45, 0.02 / r, 1.6 / r);
  sub.connect(sg); sg.connect(out);
  startSrc(v, sub, t, b);
  const c = shimmer(v, out, t + 0.3 / r, base * 0.5, 2.8 / r, 4, 0, 0.18, 300 * r, 1500 * r);
  return Math.max(a, b, c);
}

function cueStalemateDrone(v, t, r) {
  const out = v.out;
  const dur = 3.4 / r;
  const mix = nGain(v, 0);
  const lp = nBq(v, 'lowpass', 240 * r, 1.8);
  lp.frequency.setValueAtTime(fq(240 * r), t);
  lp.frequency.exponentialRampToValueAtTime(fq(900 * r), t + dur * 0.5);
  lp.frequency.exponentialRampToValueAtTime(fq(300 * r), t + dur);
  const hp = nBq(v, 'highpass', 60 * r, 0.7);
  mix.connect(lp); lp.connect(hp); hp.connect(out);
  const end = envADSR(mix.gain, t, 0.55, dur * 0.3, dur * 0.15, 0.85, dur * 0.2, dur * 0.35);

  const lfo = nOsc(v, 'sine', rnd(0.28, 0.5));
  const lfoAmt = nGain(v, 0.22);
  lfo.connect(lfoAmt);
  startSrc(v, lfo, t, end);

  const freqs = [55, 58.3, 82.4, 110, 116.5, 164.8];
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i] * r * (1 + (Math.random() - 0.5) * 0.008);
    const o = nOsc(v, i % 2 ? 'triangle' : 'sine', f);
    o.detune.setValueAtTime(0, t);
    o.detune.linearRampToValueAtTime(rnd(-38, -14), t + dur);
    const g = nGain(v, 0);
    lfoAmt.connect(g.gain);
    envADSR(g.gain, t, 0.9 / freqs.length, dur * rnd(0.25, 0.45), dur * 0.2, 0.85, dur * 0.2, dur * 0.3);
    o.connect(g); g.connect(mix);
    startSrc(v, o, t, end);
  }
  const n = nNoise(v, 'brown', 0.5);
  const nlp = nBq(v, 'lowpass', 170 * r, 1.1);
  const ng = nGain(v, 0);
  const b = envADSR(ng.gain, t, 0.16, dur * 0.35, dur * 0.2, 0.8, dur * 0.2, dur * 0.3);
  n.connect(nlp); nlp.connect(ng); ng.connect(out);
  startNoise(v, n, t, b);
  return Math.max(end, b);
}

function cuePromoteRitual(v, t, r) {
  const out = v.out;
  const dur = 2.6 / r;
  const a = shimmer(v, out, t, 146.8 * r, dur, 7, 3, 0.42, 1700 * r);
  const b = bellStrike(v, out, t + 0.4 / r, 293.7 * r * rnd(0.99, 1.01), 2 / r, 7, 1.1, 0.55);
  const drone = nGain(v, 0);
  const dlp = nBq(v, 'lowpass', 320 * r, 1.6);
  drone.connect(dlp); dlp.connect(out);
  const c = envADSR(drone.gain, t, 0.3, dur * 0.35, dur * 0.2, 0.8, dur * 0.2, dur * 0.35);
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sawtooth', 73.4 * r * (i ? 1.005 : 0.995));
    const g = nGain(v, 0.45);
    o.connect(g); g.connect(drone);
    startSrc(v, o, t, c);
  }
  const choir = nGain(v, 0);
  const chp = nBq(v, 'bandpass', 900 * r, 1.1);
  choir.connect(chp); chp.connect(out);
  const d = envADSR(choir.gain, t + 0.5 / r, 0.24, dur * 0.4, dur * 0.15, 0.8, dur * 0.15, dur * 0.3);
  for (let i = 0; i < 3; i++) {
    const o = nOsc(v, 'triangle', 587.3 * r * (1 + (i - 1) * 0.006));
    const g = nGain(v, 0.33);
    o.connect(g); g.connect(choir);
    startSrc(v, o, t + 0.5 / r, d);
  }
  return Math.max(a, b, c, d);
}

function cueCastleStone(v, t, r) {
  const out = v.out;
  const dur = 0.5 / r;
  const n = nNoise(v, 'brown', 0.5);
  const lp = nBq(v, 'lowpass', 540 * r, 3.2);
  lp.frequency.setValueAtTime(fq(540 * r), t);
  for (let i = 1; i <= 4; i++) lp.frequency.linearRampToValueAtTime(fq(540 * r * rnd(0.7, 1.4)), t + (dur * i) / 4);
  const sh = nShape(v, 'asym', 1.7);
  const g = nGain(v, 0);
  const a = granulate(g.gain, t, dur, 40, 0.4, 1, 0.62, 0.5);
  n.connect(lp); lp.connect(sh); sh.connect(g); g.connect(out);
  startNoise(v, n, t, a);
  const b = thud(v, out, t, 82 * r, 42 * r, 0.2 / r, 0.7, 1100 * r);
  const c = thud(v, out, t + 0.34 / r, 74 * r, 36 * r, 0.26 / r, 0.9, 900 * r);
  const d = scrape(v, out, t + 0.1 / r, 0.3 / r, 1750 * r, 3.4, 0.26, 1.4, 0.4);
  return Math.max(a, b, c, d);
}

function cueEnpassantWhisper(v, t, r) {
  const out = v.out;
  const dur = 0.48 / r;
  const n = nNoise(v, 'pink', rnd(0.9, 1.2));
  const hp = nBq(v, 'highpass', 320 * r, 0.8);
  const f1 = nBq(v, 'bandpass', 660 * r, 9);
  const f2 = nBq(v, 'bandpass', 1780 * r, 12);
  const g1 = nGain(v, 0.8);
  const g2 = nGain(v, 0.55);
  const amp = nGain(v, 0);
  n.connect(hp); hp.connect(amp);
  amp.connect(f1); f1.connect(g1); g1.connect(out);
  amp.connect(f2); f2.connect(g2); g2.connect(out);
  f1.frequency.setValueAtTime(fq(660 * r), t);
  f1.frequency.linearRampToValueAtTime(fq(rnd(430, 820) * r), t + dur * 0.45);
  f1.frequency.linearRampToValueAtTime(fq(rnd(380, 700) * r), t + dur);
  f2.frequency.setValueAtTime(fq(1780 * r), t);
  f2.frequency.linearRampToValueAtTime(fq(rnd(1400, 2400) * r), t + dur * 0.5);
  f2.frequency.linearRampToValueAtTime(fq(rnd(1200, 1900) * r), t + dur);
  const a = granulate(amp.gain, t, dur, 10, 0.35, 1, 0.75, 0.5);
  startNoise(v, n, t, a);
  return a;
}

function cueIllegalMove(v, t, r) {
  const out = v.out;
  const a = noiseBurst(v, out, 'white', t, 0.04 / r, 1150 * r, 480 * r, 6, 0.7, 'bandpass', 0.0008);
  const buzz = nGain(v, 0);
  const crush = nShape(v, 'crush', 3);
  const lp = nBq(v, 'lowpass', 430 * r, 2.2);
  buzz.connect(crush); crush.connect(lp); lp.connect(out);
  const b = granulate(buzz.gain, t, 0.17 / r, 9, 0.35, 1, 0.4, 0.9);
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sawtooth', (i ? 93.5 : 87.2) * r);
    const g = nGain(v, 0.5);
    o.connect(g); g.connect(buzz);
    startSrc(v, o, t, b);
  }
  const c = thud(v, out, t, 62 * r, 44 * r, 0.1 / r, 0.4, 0);
  return Math.max(a, b, c);
}

function cueHitstopThud(v, t, r) {
  const out = v.out;
  const sh = nShape(v, 'sat', 1.5);
  sh.connect(out);
  const o = nOsc(v, 'sine', 70 * r);
  sweep(o.frequency, t, oq(70 * r), t + 0.22 / r, oq(31 * r));
  const g = nGain(v, 0);
  const a = envHit(g.gain, t, 1, 0.003, 0.24 / r);
  o.connect(g); g.connect(sh);
  startSrc(v, o, t, a);
  const n = nNoise(v, 'white', rnd(0.8, 1.2));
  const lp = nBq(v, 'lowpass', 900 * r, 1.4);
  sweepFreq(lp.frequency, t, 900 * r, t + 0.1 / r, 190 * r);
  const ng = nGain(v, 0);
  const gr = nShape(v, 'grit', 3);
  const b = envHit(ng.gain, t, 0.62, 0.001, 0.1 / r);
  n.connect(lp); lp.connect(gr); gr.connect(ng); ng.connect(out);
  startNoise(v, n, t, b);
  const tail = nNoise(v, 'brown', 0.6);
  const tlp = nBq(v, 'lowpass', 280 * r, 1.1);
  const tg = nGain(v, 0);
  const c = envHit(tg.gain, t, 0.16, 0.01 / r, 0.32 / r);
  tail.connect(tlp); tlp.connect(tg); tg.connect(out);
  startNoise(v, tail, t, c);
  return Math.max(a, b, c);
}

function cueEmberCrackle(v, t, r) {
  const out = v.out;
  const dur = 0.9 / r;
  const n = nNoise(v, 'crackle', rnd(0.8, 1.35));
  const bp = nBq(v, 'bandpass', 1900 * r, 1.6);
  const hp = nBq(v, 'highpass', 620 * r, 0.8);
  const g = nGain(v, 0);
  n.connect(hp); hp.connect(bp); bp.connect(g); g.connect(out);
  const a = granulate(g.gain, t, dur, 14, 0.25, 1, 0.9, 0.7);
  startNoise(v, n, t, a);
  const hiss = nNoise(v, 'pink', rnd(0.9, 1.2));
  const hhp = nBq(v, 'highpass', 3000 * r, 0.7);
  const hg = nGain(v, 0);
  const b = envADSR(hg.gain, t, 0.1, dur * 0.2, dur * 0.2, 0.7, dur * 0.3, dur * 0.3);
  hiss.connect(hhp); hhp.connect(hg); hg.connect(out);
  startNoise(v, hiss, t, b);
  return Math.max(a, b);
}

function cueWindGust(v, t, r) {
  const out = v.out;
  const dur = rnd(1.9, 2.6) / r;
  const n = nNoise(v, 'brown', rnd(0.45, 0.8));
  const n2 = nNoise(v, 'pink', rnd(0.7, 1.1));
  const bp = nBq(v, 'bandpass', 380 * r, 1.6);
  const hp = nBq(v, 'highpass', 120 * r, 0.7);
  const g = nGain(v, 0);
  bp.frequency.setValueAtTime(fq(280 * r), t);
  for (let i = 1; i <= 5; i++) bp.frequency.linearRampToValueAtTime(fq(rnd(240, 1500) * r), t + (dur * i) / 5);
  bp.Q.setValueAtTime(1.2, t);
  bp.Q.linearRampToValueAtTime(rnd(2, 4), t + dur * 0.6);
  n.connect(hp); n2.connect(hp); hp.connect(bp); bp.connect(g); g.connect(out);
  const end = envADSR(g.gain, t, 0.7, dur * 0.4, dur * 0.15, 0.75, dur * 0.15, dur * 0.4);
  startNoise(v, n, t, end);
  startNoise(v, n2, t, end);
  if (v.bus.pan) {
    const base = v.pan;
    v.bus.pan.pan.setValueAtTime(clamp(base - 0.4, -1, 1), t);
    v.bus.pan.pan.linearRampToValueAtTime(clamp(base + 0.4, -1, 1), t + dur);
  }
  return end;
}

function cueHeartbeat(v, t, r) {
  const out = v.out;
  const sh = nShape(v, 'sat', 1.4);
  sh.connect(out);
  const a = beat(v, sh, out, t, 54 * r, 30 * r, 0.17 / r, 1);
  const b = beat(v, sh, out, t + 0.245 / r, 47 * r, 27 * r, 0.21 / r, 0.72);
  return Math.max(a, b);
}

function beat(v, subOut, bodyOut, t, f0, f1, dur, peak) {
  const o = nOsc(v, 'sine', f0);
  sweep(o.frequency, t, oq(f0), t + dur * 0.8, oq(f1));
  const g = nGain(v, 0);
  const a = envHit(g.gain, t, peak, 0.006, dur);
  o.connect(g); g.connect(subOut);
  startSrc(v, o, t, a);
  const n = nNoise(v, 'brown', 0.6);
  const lp = nBq(v, 'lowpass', 165, 1.2);
  const ng = nGain(v, 0);
  const b = envHit(ng.gain, t, peak * 0.4, 0.004, dur * 0.55);
  n.connect(lp); lp.connect(ng); ng.connect(bodyOut);
  startNoise(v, n, t, b);
  return Math.max(a, b);
}

function cueChainRattle(v, t, r) {
  const out = v.out;
  const dur = 0.55 / r;
  const n = nNoise(v, 'crackle', rnd(1.3, 2));
  const bp = nBq(v, 'bandpass', 3100 * r, 2);
  const p1 = nBq(v, 'peaking', 1870 * r, 12, 9);
  const p2 = nBq(v, 'peaking', 2960 * r, 12, 7);
  const p3 = nBq(v, 'peaking', 4310 * r, 12, 5);
  const g = nGain(v, 0);
  const dl = nDelay(v, 0.25);
  dl.delayTime.value = 0.062 / r;
  const fb = nGain(v, 0.28);
  n.connect(bp); bp.connect(p1); p1.connect(p2); p2.connect(p3); p3.connect(g);
  g.connect(out); g.connect(dl); dl.connect(fb); fb.connect(dl); dl.connect(out);
  const a = granulate(g.gain, t, dur, 16, 0.2, 1, 0.8, 1.1);
  startNoise(v, n, t, a);
  return a + 0.3 / r;
}

function cueVictoryToll(v, t, r) {
  const out = v.out;
  const base = 174.6 * r * rnd(0.99, 1.01);
  const a = bellStrike(v, out, t, base, 3.4 / r, 9, 1.05, 1);
  const b = bellStrike(v, out, t + 1.25 / r, base * rnd(0.995, 1.005), 3 / r, 8, 1, 0.78);
  const c = shimmer(v, out, t + 0.2 / r, base * 0.5, 4 / r, 5, 0, 0.2, 2200 * r);
  const hum = nOsc(v, 'sine', base * 0.25);
  const hg = nGain(v, 0);
  const d = envADSR(hg.gain, t, 0.3, 0.4 / r, 0.5 / r, 0.7, 1.6 / r, 1.4 / r);
  hum.connect(hg); hg.connect(out);
  startSrc(v, hum, t, d);
  return Math.max(a, b, c, d);
}

function cueDefeatWail(v, t, r) {
  const out = v.out;
  const dur = 2.4 / r;
  const a = voxLayer(v, out, t, 240 * r * rnd(0.94, 1.06), 205 * r, 150 * r, dur,
    480 * r, 1160 * r, 2.2, 0.3, rnd(4.2, 5.8), rnd(28, 52), 0.5);
  const choir = nGain(v, 0);
  const clp = nBq(v, 'lowpass', 1500 * r, 1.1);
  choir.connect(clp); clp.connect(out);
  const b = envADSR(choir.gain, t + 0.2 / r, 0.34, dur * 0.35, dur * 0.2, 0.8, dur * 0.2, dur * 0.4);
  const cf = [130.8, 155.6, 196, 233.1];
  for (let i = 0; i < cf.length; i++) {
    const f = cf[i] * r * (1 + (Math.random() - 0.5) * 0.012);
    const o = nOsc(v, 'triangle', f);
    sweep(o.frequency, t, oq(f), t + dur, oq(f * 0.891));
    const g = nGain(v, 0.25);
    o.connect(g); g.connect(choir);
    startSrc(v, o, t + 0.2 / r, b);
  }
  const n = nNoise(v, 'brown', 0.5);
  const nlp = nBq(v, 'lowpass', 190 * r, 1.2);
  const ng = nGain(v, 0);
  const c = envADSR(ng.gain, t, 0.2, dur * 0.3, dur * 0.2, 0.8, dur * 0.2, dur * 0.4);
  n.connect(nlp); nlp.connect(ng); ng.connect(out);
  startNoise(v, n, t, c);
  return Math.max(a, b, c);
}

function cueBoardIgnite(v, t, r) {
  const out = v.out;
  const n = nNoise(v, 'white', rnd(0.9, 1.2));
  const lp = nBq(v, 'lowpass', 200 * r, 1.8);
  lp.frequency.setValueAtTime(fq(200 * r), t);
  lp.frequency.exponentialRampToValueAtTime(fq(4800 * r), t + 0.55 / r);
  lp.frequency.exponentialRampToValueAtTime(fq(520 * r), t + 1.05 / r);
  const gr = nShape(v, 'grit', 2.2);
  const g = nGain(v, 0);
  const a = envADSR(g.gain, t, 0.65, 0.5 / r, 0.15 / r, 0.7, 0.1 / r, 0.5 / r);
  n.connect(lp); lp.connect(gr); gr.connect(g); g.connect(out);
  startNoise(v, n, t, a);

  const boom = nOsc(v, 'sine', 62 * r);
  sweep(boom.frequency, t, oq(62 * r), t + 0.6 / r, oq(27 * r));
  const bg = nGain(v, 0);
  const bsh = nShape(v, 'sat', 1.6);
  const b = envHit(bg.gain, t + 0.35 / r, 0.95, 0.01 / r, 0.7 / r);
  boom.connect(bg); bg.connect(bsh); bsh.connect(out);
  startSrc(v, boom, t, b);

  const cr = nNoise(v, 'crackle', rnd(0.9, 1.4));
  const cbp = nBq(v, 'bandpass', 2100 * r, 1.4);
  const cg = nGain(v, 0);
  cr.connect(cbp); cbp.connect(cg); cg.connect(out);
  const c = granulate(cg.gain, t + 0.3 / r, 1.3 / r, 18, 0.2, 1, 0.5, 1.1);
  startNoise(v, cr, t + 0.3 / r, c);

  const d = shimmer(v, out, t + 0.15 / r, 65.4 * r, 1.7 / r, 4, 0, 0.22, 1200 * r);
  return Math.max(a, b, c, d);
}

function cueBoneSettle(v, t, r) {
  const out = v.out;
  const a = clickSeq(v, out, t, rndi(4, 7), 0.04 / r, 0.13 / r, 600 * r, 1900 * r, 0.34, 0.007 / r, 0.022 / r, 0.9);
  const b = thud(v, out, t + rnd(0.05, 0.2) / r, 84 * r, 46 * r, 0.13 / r, 0.28, 0);
  return Math.max(a, b);
}

// ---------------------------------------------------------------------------
// cue table: priority, base level, reverb send
// ---------------------------------------------------------------------------

const CUES = {
  ui_hover: { p: 1, g: 0.16, s: 0.05, f: cueUiHover },
  ui_click: { p: 2, g: 0.30, s: 0.08, f: cueUiClick },
  ui_back: { p: 2, g: 0.26, s: 0.10, f: cueUiBack },
  ui_deny: { p: 3, g: 0.34, s: 0.10, f: cueUiDeny },

  piece_lift: { p: 4, g: 0.34, s: 0.16, f: cuePieceLift },
  piece_place: { p: 4, g: 0.46, s: 0.18, f: cuePiecePlace },
  move_slide: { p: 4, g: 0.38, s: 0.20, f: cueMoveSlide },
  move_gallop: { p: 5, g: 0.46, s: 0.20, f: cueMoveGallop },

  capture_slash: { p: 7, g: 0.62, s: 0.22, f: cueCaptureSlash },
  capture_crush: { p: 7, g: 0.68, s: 0.24, f: cueCaptureCrush },
  capture_bite: { p: 7, g: 0.62, s: 0.22, f: cueCaptureBite },
  capture_arcane: { p: 7, g: 0.56, s: 0.34, f: cueCaptureArcane },

  bone_crunch: { p: 7, g: 0.62, s: 0.18, f: cueBoneCrunch },
  blood_splat: { p: 6, g: 0.55, s: 0.20, f: cueBloodSplat },
  flesh_tear: { p: 7, g: 0.58, s: 0.20, f: cueFleshTear },
  gore_burst: { p: 8, g: 0.72, s: 0.30, f: cueGoreBurst },

  death_shriek: { p: 9, g: 0.60, s: 0.34, f: cueDeathShriek },
  death_gurgle: { p: 9, g: 0.52, s: 0.28, f: cueDeathGurgle },
  death_collapse: { p: 8, g: 0.58, s: 0.26, f: cueDeathCollapse },
  soul_rise: { p: 8, g: 0.46, s: 0.46, f: cueSoulRise },

  check_toll: { p: 9, g: 0.58, s: 0.42, f: cueCheckToll },
  checkmate_bell: { p: 10, g: 0.72, s: 0.50, f: cueCheckmateBell },
  stalemate_drone: { p: 8, g: 0.42, s: 0.52, f: cueStalemateDrone },
  promote_ritual: { p: 9, g: 0.56, s: 0.46, f: cuePromoteRitual },

  castle_stone: { p: 6, g: 0.58, s: 0.28, f: cueCastleStone },
  enpassant_whisper: { p: 5, g: 0.30, s: 0.42, f: cueEnpassantWhisper },
  illegal_move: { p: 5, g: 0.40, s: 0.12, f: cueIllegalMove },
  hitstop_thud: { p: 8, g: 0.70, s: 0.10, f: cueHitstopThud },

  ember_crackle: { p: 2, g: 0.24, s: 0.18, f: cueEmberCrackle },
  wind_gust: { p: 2, g: 0.28, s: 0.34, f: cueWindGust },
  heartbeat: { p: 3, g: 0.50, s: 0.08, f: cueHeartbeat },
  chain_rattle: { p: 3, g: 0.34, s: 0.26, f: cueChainRattle },

  victory_toll: { p: 10, g: 0.70, s: 0.50, f: cueVictoryToll },
  defeat_wail: { p: 10, g: 0.64, s: 0.46, f: cueDefeatWail },
  board_ignite: { p: 8, g: 0.66, s: 0.36, f: cueBoardIgnite },
  bone_settle: { p: 3, g: 0.34, s: 0.22, f: cueBoneSettle },
};

// ---------------------------------------------------------------------------
// graph + voice pool
// ---------------------------------------------------------------------------

function buildGraph() {
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 8;
  comp.ratio.value = 6;
  comp.attack.value = 0.004;
  comp.release.value = 0.18;
  comp.connect(ctx.destination);

  masterHP = ctx.createBiquadFilter();
  masterHP.type = 'highpass';
  masterHP.frequency.value = 26;
  masterHP.Q.value = 0.7;
  masterHP.connect(comp);

  master = ctx.createGain();
  master.gain.value = muted ? 0 : masterVolume;
  master.connect(masterHP);

  dryBus = ctx.createGain();
  dryBus.gain.value = 1;
  dryBus.connect(master);

  wetBus = ctx.createGain();
  wetBus.gain.value = 0.85;
  wetBus.connect(master);

  wetTone = ctx.createBiquadFilter();
  wetTone.type = 'lowpass';
  wetTone.frequency.value = 3200;
  wetTone.Q.value = 0.7;
  wetTone.connect(wetBus);

  convolver = ctx.createConvolver();
  convolver.normalize = true;
  convolver.buffer = makeImpulse(IR_SECONDS, 2.1, 0.32);
  convolver.connect(wetTone);
}

function makeSlot() {
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const send = ctx.createGain();
  send.gain.value = 0;
  let pan = null;
  if (typeof ctx.createStereoPanner === 'function') {
    pan = ctx.createStereoPanner();
    pan.pan.value = 0;
    gain.connect(pan);
    pan.connect(dryBus);
    pan.connect(send);
  } else {
    gain.connect(dryBus);
    gain.connect(send);
  }
  send.connect(convolver);
  return {
    bus: { gain, pan, send },
    out: gain,
    nodes: [],
    srcs: [],
    end: 0,
    prio: 0,
    pan: 0,
    seq: 0,
    active: false,
    timer: 0,
  };
}

function resetSlot(v) {
  const t = ctx.currentTime;
  const b = v.bus;
  b.gain.gain.cancelScheduledValues(t);
  b.gain.gain.value = 0;
  b.send.gain.cancelScheduledValues(t);
  b.send.gain.value = 0;
  if (b.pan) {
    b.pan.pan.cancelScheduledValues(t);
    b.pan.pan.value = 0;
  }
  v.end = 0;
  v.prio = 0;
  v.pan = 0;
}

// Silences and frees a voice. Sources are re-stopped at `now` so a voice cut
// short (eviction, stopAll) releases its oscillators immediately rather than
// running silently until its original scheduled tail.
function releaseVoice(v) {
  if (!v.active) return;
  v.active = false;
  if (v.timer) { clearTimeout(v.timer); v.timer = 0; }
  const t = ctx.currentTime;
  for (let i = 0; i < v.srcs.length; i++) {
    const s = v.srcs[i];
    s.onended = null;
    s.stop(Math.max(s._t0, t));
    s.disconnect();
  }
  for (let i = 0; i < v.nodes.length; i++) v.nodes[i].disconnect();
  v.srcs.length = 0;
  v.nodes.length = 0;
  resetSlot(v);
  const idx = activeVoices.indexOf(v);
  if (idx >= 0) activeVoices.splice(idx, 1);
  freeSlots.push(v);
}

function voiceTimeout(v) {
  v.timer = 0;
  releaseVoice(v);
}

// Lowest-priority active voice, oldest first on ties.
function weakestVoice() {
  let weak = null;
  for (let i = 0; i < activeVoices.length; i++) {
    const v = activeVoices[i];
    if (!weak || v.prio < weak.prio || (v.prio === weak.prio && v.seq < weak.seq)) weak = v;
  }
  return weak;
}

// ---------------------------------------------------------------------------
// public surface
// ---------------------------------------------------------------------------

function makeContext() {
  const AC = typeof globalThis.AudioContext !== 'undefined'
    ? globalThis.AudioContext
    : (typeof globalThis.webkitAudioContext !== 'undefined' ? globalThis.webkitAudioContext : null);
  if (!AC) return null;
  return new AC({ latencyHint: 'interactive' });
}

function applyMasterGain() {
  if (!master) return;
  const t = ctx.currentTime;
  master.gain.cancelScheduledValues(t);
  master.gain.setValueAtTime(master.gain.value, t);
  master.gain.linearRampToValueAtTime(muted ? 0 : masterVolume, t + 0.02);
}

function stopAllVoices() {
  if (!ctx) return;
  for (let i = activeVoices.length - 1; i >= 0; i--) releaseVoice(activeVoices[i]);
}

export const SFX = {
  init() {
    if (initPromise) return initPromise;
    const gen = generation;
    initPromise = (async () => {
      try {
        const c = makeContext();
        if (!c) {
          warnOnce('noctx', '[sfx] Web Audio unavailable; sound disabled');
          return;
        }
        if (gen !== generation) {                       // disposed while constructing
          if (typeof c.close === 'function') c.close();
          return;
        }
        ctx = c;
        buildGraph();
        noiseBuffer('white');
        noiseBuffer('pink');
        noiseBuffer('brown');
        noiseBuffer('gristle');
        noiseBuffer('crackle');
        for (let i = 0; i < MAX_VOICES; i++) freeSlots.push(makeSlot());
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          try { await ctx.resume(); } catch (e) { /* unlock happens on next gesture */ }
        }
        if (gen !== generation) return;                 // disposed mid-unlock
        readyFlag = true;
      } catch (err) {
        readyFlag = false;
        warnOnce('initfail', '[sfx] init failed: ' + (err && err.message ? err.message : err));
      }
    })();
    return initPromise;
  },

  get ready() { return readyFlag; },

  resume() {
    if (!ctx || typeof ctx.resume !== 'function' || ctx.state === 'running') return Promise.resolve();
    return Promise.resolve(ctx.resume()).catch(() => {});
  },

  play(name, opts) {
    if (!readyFlag || !ctx || muted) return;          // pre-init calls drop silently
    const cue = CUES[name];
    if (!cue) {
      warnOnce('cue:' + name, '[sfx] unknown cue "' + name + '"');
      return;
    }
    if (!freeSlots.length) {
      const weak = weakestVoice();
      if (!weak || weak.prio >= cue.p) return;        // never evict a louder story beat
      releaseVoice(weak);
      if (!freeSlots.length) return;
    }
    const v = freeSlots.pop();
    v.active = true;
    v.seq = ++voiceSeq;
    v.prio = cue.p;
    v.end = 0;

    const o = opts || null;
    const vol = o ? opt(o.volume, 1, 0, 2) : 1;
    const rate = o ? opt(o.rate, 1, 0.25, 4) : 1;
    const pan = o ? opt(o.pan, 0, -1, 1) : 0;
    const delay = o ? opt(o.delay, 0, 0, 30) : 0;

    v.pan = pan;
    v.bus.gain.gain.value = cue.g * vol;
    v.bus.send.gain.value = cue.s;
    if (v.bus.pan) v.bus.pan.pan.value = pan;

    const t = ctx.currentTime + LOOKAHEAD + delay;
    activeVoices.push(v);
    let end;
    try {
      end = cue.f(v, t, rate);
    } catch (err) {
      warnOnce('play:' + name, '[sfx] cue "' + name + '" failed: ' + (err && err.message ? err.message : err));
      releaseVoice(v);
      return;
    }
    if (!(end > v.end)) end = v.end;
    if (!(end > t)) end = t + 0.05;
    v.end = end;
    v.timer = setTimeout(voiceTimeout, Math.max(20, (end - ctx.currentTime + TAIL_MARGIN) * 1000), v);
  },

  setMasterVolume(vol) {
    masterVolume = opt(vol, masterVolume, 0, 1);   // ignore a non-finite value
    applyMasterGain();
  },

  setMuted(m) {
    muted = !!m;
    if (muted) stopAllVoices();
    applyMasterGain();
  },

  stopAll() {
    stopAllVoices();
  },

  dispose() {
    generation++;
    if (ctx) {
      stopAllVoices();
      for (let i = 0; i < freeSlots.length; i++) {
        const b = freeSlots[i].bus;
        b.gain.disconnect();
        if (b.pan) b.pan.disconnect();
        b.send.disconnect();
      }
      if (convolver) convolver.disconnect();
      if (wetTone) wetTone.disconnect();
      if (wetBus) wetBus.disconnect();
      if (dryBus) dryBus.disconnect();
      if (master) master.disconnect();
      if (masterHP) masterHP.disconnect();
      if (comp) comp.disconnect();
      if (typeof ctx.close === 'function') {
        try { ctx.close(); } catch (e) { /* already closed */ }
      }
    }
    freeSlots.length = 0;
    activeVoices.length = 0;
    noiseCache.clear();
    curveCache.clear();
    warned.clear();
    convolver = wetTone = wetBus = dryBus = master = masterHP = comp = null;
    ctx = null;
    initPromise = null;
    readyFlag = false;
    voiceSeq = 0;
  },

  get context() { return ctx; },
};
