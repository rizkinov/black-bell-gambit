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
let limiter = null;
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

function nGlottis(v, wave, freq) {
  const o = ctx.createOscillator();
  o.setPeriodicWave(wave);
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

/**
 * The low body of an impact — the layer that carries mass.
 *
 * Every fundamental passed in here was a fixed number, and `thud` is under the
 * most-repeated cues in the game: a footfall, a piece being set down, a bone
 * breaking, and the hitstop on every single capture. Over a thirty-capture game
 * that is the identical sine, dozens of times. A few per cent of jitter on the
 * fundamental and on the decay is not a random layer — it is the difference
 * between one recording and a thing happening twice.
 */
function thud(v, out, t, f0, f1, dur, peak, clickHz) {
  const j = rnd(0.94, 1.07);
  f0 *= j; f1 *= j;
  dur *= rnd(0.93, 1.09);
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

// ---------------------------------------------------------------------------
// the throat
//
// What stood here was two detuned sawtooths through a pair of narrow bandpasses,
// with the pitch walked down a fifth and a lowpass closing behind it. Every one
// of those is a brass instrument. A sawtooth is a buzzing reed; two narrow
// bandpasses are a bell flare; a falling pitch under a closing filter is a
// slide. It could not have sounded like anything but a trombone, and at the
// gurgle's 96 Hz with the lowpass down at 880, it sounded like the other thing.
//
// A voice is a different machine, and the differences are specific:
//
//  · The source is not a sawtooth. It is a puff of air through a valve that
//    slams shut — the glottal pulse. Its spectrum falls about twice as steeply
//    as a saw's, and that alone is most of the difference between a throat and
//    a horn.
//  · The tube above it COLOURS, it does not gate. Formants are a cascade of
//    resonances riding on the source spectrum, not parallel bandpasses that
//    throw away everything in between.
//  · A cry is not a clean note. Screams are defined by ROUGHNESS: amplitude
//    modulation in the 30-150 Hz band, centred around 65 Hz, which is the band
//    the brain reads as alarm rather than as music (Arnal et al. 2015). Under it
//    sit the nonlinear phenomena of a throat pushed past what it can hold —
//    jitter, so the pitch never sits still; subharmonics, the folds flipping
//    into half-period vibration, which is what a growl physically IS; and
//    turbulence where the airflow breaks up.
//
// Every one of those is a parameter below, and the audit measures them.
// ---------------------------------------------------------------------------

const glottalCache = new Map();

/**
 * A Rosenberg glottal pulse as a PeriodicWave — strictly, its derivative, since
 * radiation from the lips differentiates the airflow and that is what leaves
 * the mouth. `open` is the open quotient: how much of each cycle the folds
 * spend apart. Low is pressed and shouted, high is breathy.
 */
function glottalWave(open) {
  const key = open.toFixed(2);
  let w = glottalCache.get(key);
  if (w) return w;
  const N = 512, H = 40;
  const o = clamp(open, 0.25, 0.9);
  const t1 = o * 0.62, t2 = o;           // opens slowly, shuts fast
  const g = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const u = i / N;
    if (u < t1) g[i] = 0.5 * (1 - Math.cos(Math.PI * (u / t1)));
    else if (u < t2) g[i] = Math.cos((Math.PI / 2) * ((u - t1) / (t2 - t1)));
    else g[i] = 0;
  }
  const d = new Float32Array(N);
  for (let i = 0; i < N; i++) d[i] = g[(i + 1) % N] - g[i];
  const re = new Float32Array(H + 1), im = new Float32Array(H + 1);
  for (let h = 1; h <= H; h++) {
    let sr = 0, si = 0;
    for (let i = 0; i < N; i++) {
      const a = (-2 * Math.PI * h * i) / N;
      sr += d[i] * Math.cos(a);
      si += d[i] * Math.sin(a);
    }
    re[h] = (2 * sr) / N;
    im[h] = (2 * si) / N;
  }
  w = ctx.createPeriodicWave(re, im);
  glottalCache.set(key, w);
  return w;
}

/**
 * The tube above the folds. A cascade of peaking resonances — the source
 * spectrum passes through and is shaped, rather than being sieved into two
 * narrow bands. `tract` is vocal tract length in reverse: a big body is a long
 * tube, and a long tube has low formants. That single number is most of what
 * makes one creature sound bigger than another.
 */
function tractOf(v, out, P, t, dur, r) {
  // A vocal tract does not amplify. It redistributes: peaks at the formants,
  // troughs between them, near unity overall. So the tube is normalised by the
  // boost it actually applies, and `makeup` hands that back after — the
  // cancellation is the point. Attenuate before the saturating curve, restore
  // after the tube, and what is left of the round trip is shape and not level.
  //
  // The boost it actually applies is max(formant dB), plus about a fifth of a
  // decibel. Peaking filters only add where their responses overlap, and
  // formants are far enough apart that they never do — measured across these
  // voices the cascade peak is max + 0.10 to max + 0.22 dB. An earlier version
  // of this took out 0.78 of the SUM, on the theory that a cascade sums its
  // gains, and was wrong by twenty decibels. It made no audible difference,
  // because it was handed straight back by the same makeup; the fault was that
  // the code said something untrue and the next edit would have believed it.
  let maxDb = 0;
  for (let i = 0; i < P.formants.length; i++) maxDb = Math.max(maxDb, P.formants[i][2]);
  const trim = Math.pow(10, -maxDb / 20) * (P.makeup || 1);

  const inp = nGain(v, 1);
  let node = inp;
  const scale = P.tract * r;
  for (let i = 0; i < P.formants.length; i++) {
    const f = P.formants[i][0] * scale;
    const bw = P.formants[i][1] * scale;
    const pk = nBq(v, 'peaking', f, clamp(f / bw, 0.5, 14), P.formants[i][2]);
    // A mouth closes as the breath runs out and the resonances come down with
    // it — by a tenth. Half is a wah pedal.
    sweepFreq(pk.frequency, t, f, t + dur, f * 0.88);
    node.connect(pk); node = pk;
  }
  const lip = nBq(v, 'lowpass', P.tilt * scale, 0.7);
  const level = nGain(v, trim);
  node.connect(lip); lip.connect(level); level.connect(out);
  return inp;
}

/** Piecewise pitch contour: [[u, multiple of f0], ...]. */
function contourAt(c, u) {
  for (let i = 1; i < c.length; i++) {
    if (u <= c[i][0]) {
      const a = c[i - 1], b = c[i];
      const k = (u - a[0]) / Math.max(1e-4, b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * k;
    }
  }
  return c[c.length - 1][1];
}

/**
 * How far the signal is turned down before it reaches the saturating curve.
 *
 * Gain staging, and it is the whole of the "sounds like the interface crashed"
 * fix. Everything the pad takes off is put back after the tract, so the voice
 * ends up at the same loudness — but the waveshaper now sees a quarter of full
 * scale instead of all of it, so it bends the waveform instead of squaring it,
 * and the formant resonances ride on a signal with headroom instead of
 * launching a clipped one another forty decibels into the compressor.
 */
const PAD = 0.26;

/** Small-signal gain of the 'asym'/'sat' curve, which is tanh(amt·x)/tanh(amt). */
function driveGain(amt) {
  return amt / Math.tanh(amt);
}

/** One vocalisation, from a voice profile. */
function throat(v, out, t, P, r, level) {
  const dur = P.dur / r;
  // Put back exactly what the staging took out: the pad, the curve's own
  // small-signal gain, and the tube's peak. What is left is the shape of the
  // thing, not its loudness.
  let maxDb = 0;
  for (let i = 0; i < P.formants.length; i++) maxDb = Math.max(maxDb, P.formants[i][2]);
  const staged = PAD * driveGain(P.drive) * Math.pow(10, -maxDb / 20);
  const mouth = tractOf(v, out, { ...P, makeup: 1 / staged }, t, dur, r);

  // Roughness. Two modulators at rates that do not divide into each other, so
  // the amplitude never repeats — a single rate is a tremolo pedal, and two
  // beating against each other is a throat coming apart.
  //
  // Both are sines on purpose. A sawtooth modulator sounds harsher but scatters
  // its harmonics above 150 Hz, out of the band that carries the alarm; the
  // audit caught that as roughness that measured lower the harsher it got.
  // The two swings sum to half the depth either side of the midpoint, so the
  // gain reaches zero and stops. It used to reach -0.03 at the deepest
  // settings: a gain crossing zero inverts the waveform, and the discontinuity
  // that puts through a waveshaper is a click, once per modulation cycle.
  const depth = P.rough.depth;
  const rough = nGain(v, 1 - depth * 0.5);
  const rOsc = nOsc(v, 'sine', P.rough.hz);
  const rAmt = nGain(v, depth * 0.32);
  sweepFreq(rOsc.frequency, t, P.rough.hz, t + dur, P.rough.hz * (P.rough.drift || 0.72));
  rOsc.connect(rAmt); rAmt.connect(rough.gain);
  const r2 = nOsc(v, 'sine', P.rough.hz * 0.61);
  const r2Amt = nGain(v, depth * 0.18);
  sweepFreq(r2.frequency, t, P.rough.hz * 0.61, t + dur, P.rough.hz * 0.61 * (P.rough.drift || 0.72) * 1.2);
  r2.connect(r2Amt); r2Amt.connect(rough.gain);

  // The nonlinearity belongs at the glottis, ahead of the tube — that is where
  // a pressed voice actually distorts. But it is also where the level is
  // highest, and 'asym' at these amounts is a hard curve: driven at unity it
  // returns something close to a square wave, and the tract then boosted THAT.
  // A quarter of the level into the curve is a pressed voice; unity into it is
  // a broken one.
  const pad = nGain(v, PAD);
  const drive = nShape(v, P.shape || 'asym', P.drive, '4x');
  rough.connect(pad); pad.connect(drive); drive.connect(mouth);

  const body = nGain(v, 0);
  body.connect(rough);
  const E = P.env;
  const end = envADSR(body.gain, t, level, dur * E[0], dur * E[1], E[2], dur * E[3], dur * E[4]);
  startSrc(v, rOsc, t, end);
  startSrc(v, r2, t, end);

  // The folds. One jitter walk, shared by every register, so a subharmonic
  // reads as the same throat flipping down rather than as a second animal.
  const wave = glottalWave(P.open);
  const f0 = P.f0 * r * rnd(0.94, 1.07);
  const steps = Math.max(8, Math.round(dur / 0.013));
  const walk = new Float32Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    walk[i] = contourAt(P.contour, i / steps) * (1 + rnd(-P.jitter, P.jitter));
  }
  const regs = [[1, 1]];
  if (P.sub) regs.push([P.sub.ratio, P.sub.level]);
  for (let k = 0; k < regs.length; k++) {
    const mult = regs[k][0];
    const o = nGlottis(v, wave, f0 * mult * walk[0]);
    const g = nGain(v, regs[k][1]);
    o.connect(g); g.connect(body);
    for (let i = 0; i <= steps; i++) {
      o.frequency.setValueAtTime(oq(f0 * mult * walk[i]), t + dur * (i / steps));
    }
    startSrc(v, o, t, end);
  }

  // Turbulence: air that never made it into a tone. Through the same tube, so
  // it belongs to the same body — and through the same roughness, because it is
  // the same airflow being chopped. Routing it around the modulation was both
  // wrong and measurable: it diluted the envelope and pulled every voice below
  // the scream band in the audit.
  let nEnd = end;
  if (P.noise && P.noise.level > 0) {
    const n = nNoise(v, P.noise.kind || 'pink', rnd(0.9, 1.15));
    const hp = nBq(v, 'highpass', P.noise.hp * r, 0.7);
    const ng = nGain(v, 0);
    nEnd = envADSR(ng.gain, t, P.noise.level * level, dur * 0.08, dur * 0.3, 0.75, dur * 0.28, dur * 0.5);
    n.connect(hp); hp.connect(ng); ng.connect(rough);
    startNoise(v, n, t, nEnd);
  }
  return Math.max(end, nEnd);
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

/**
 * The swing, before the blow.
 *
 * Every capture cue in this bank began at the contact frame, so a kill was an
 * impact with nothing arriving at it — 0.43s of authored windup went by in
 * silence and then the body simply burst. This is the missing half: air moving
 * around something heavy, rising into the hit and stopping dead on it.
 *
 * `dur` is how long there is before contact, so the crescendo peaks exactly on
 * the frame the sequencer resolves the blow. The gesture is carried by
 * AMPLITUDE and by the filter opening, never by rising pitch — a rising pitch
 * on a grim cue reads as a cartoon, and tests/sfx.mjs polices it.
 */
function cueCaptureSwing(v, t, r, dur = 0.4, weight = 0.5) {
  const out = v.out;
  const end = t + dur;
  // Air: a band of noise widening and loudening into the contact frame.
  const n = nNoise(v, 'white', rnd(0.9, 1.1));
  // Falling, not rising. The docstring above is the rule and the first version
  // of this broke it: the band swept 300 -> 1500 Hz, a 4.5x upward gesture on
  // the cue immediately before every kill, which is the sci-fi whoosh this bank
  // exists not to make. Something heavy passing gets darker as it arrives.
  const f = nBq(v, 'bandpass', 1500 - weight * 500, 0.9);
  sweepFreq(f.frequency, t, 1500 - weight * 500, end, 320 + weight * 120);
  const g = nGain(v, 0);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.10 + weight * 0.16, end - 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, end + 0.05);
  n.connect(f); f.connect(g); g.connect(out);
  startSrc(v, n, t, end + 0.06);

  // The mass behind it: a low body that only becomes audible near the end.
  const o = nOsc(v, 'sine', (58 + weight * 26) * r);
  const og = nGain(v, 0);
  og.gain.setValueAtTime(0.0001, t + dur * 0.45);
  og.gain.exponentialRampToValueAtTime(0.05 + weight * 0.10, end - 0.01);
  og.gain.exponentialRampToValueAtTime(0.0001, end + 0.04);
  o.connect(og); og.connect(out);
  startSrc(v, o, t + dur * 0.45, end + 0.05);
  return end + 0.06;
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

// ---------------------------------------------------------------------------
// who is screaming
//
// Thirteen throats. What separates them is mostly physical: `tract` is the
// length of the tube (a big body is a long tube and a long tube has low
// formants), `f0` is the mass of the folds, and the roughness rate is how fast
// they are being torn apart. The rest is character.
//
//   dur      seconds at rate 1
//   f0       fold frequency, Hz. A scream sits far above a speaking voice.
//   contour  [normalised time, multiple of f0] — screams break, they do not glide
//   jitter   cycle-to-cycle pitch scatter, ±fraction. 0.02 is a strained voice.
//   open     glottal open quotient: low is pressed and shouted, high is breathy
//   rough    {hz, depth, wave, drift} — the 30-150 Hz alarm band
//   sub      {ratio, level} — period doubling. This is what a growl is.
//   formants [centre Hz, bandwidth Hz, dB] before `tract` scaling
//   tract    formant scaler. 1 is a person; 0.62 is something much larger
//   tilt     lowpass above the formants: how dark the body is
//   drive    glottal nonlinearity
//   noise    {level, hp, kind} — turbulence, through the same tube
//   env      [attack, decay, sustain, hold, release] as fractions of dur
// ---------------------------------------------------------------------------

const HUMAN_F = [[770, 90, 12], [1350, 110, 11], [2680, 190, 8], [3500, 280, 6]];
// A canid, not a person with a filter on.
//
// A human vocal tract is two tubes hinged at the tongue, and that is where the
// 1 : 2.5 : 5 : 7 formant pattern of a vowel comes from. A dog cannot make that
// shape — its tract is close to a uniform tube, and a uniform tube resonates on
// the odd series, 1 : 3 : 5 : 7. The old hound formants were a human vowel with
// a multiplier in front of them, which is a person in a dog costume. These are
// a tube. The bandwidths are wide because a dog's throat is a leakier resonator
// than ours and its peaks are correspondingly blunt.
const HOUND_F = [[380, 170, 12], [1140, 250, 9], [1900, 420, 6], [2660, 620, 3]];
const GREAT_F = [[420, 110, 13], [1050, 160, 10], [2150, 300, 6], [3000, 420, 4]];

const VOICES = {
  // A person, and it sounds like one: the reference the others are bent away
  // from. Screams live around 400 Hz, not at speaking pitch.
  oathward_knight: {
    dur: 1.15, f0: 395, contour: [[0, 0.55], [0.05, 1.06], [0.42, 1.0], [0.68, 0.82], [1, 0.52]],
    jitter: 0.022, open: 0.42, drive: 2.4,
    rough: { hz: 58, depth: 0.9, drift: 0.66 },
    sub: { ratio: 0.5, level: 0.22 },
    formants: HUMAN_F, tract: 1.0, tilt: 4200,
    noise: { level: 0.16, hp: 1600 },
    env: [0.03, 0.2, 0.7, 0.34, 0.43],
  },
  // Dead a long time. Dry, cracked, half the cry is air over a throat that no
  // longer closes properly.
  gravebound_stalker: {
    dur: 0.9, f0: 268, contour: [[0, 0.7], [0.08, 1.02], [0.5, 0.9], [1, 0.58]],
    jitter: 0.045, open: 0.62, drive: 2.0,
    rough: { hz: 52, depth: 0.8, wave: 'sawtooth', drift: 0.55 },
    sub: { ratio: 0.5, level: 0.34 },
    formants: [[640, 130, 11], [1180, 160, 9], [2400, 300, 6], [3300, 400, 4]],
    tract: 1.16, tilt: 3200,
    noise: { level: 0.3, hp: 1200, kind: 'pink' },
    env: [0.04, 0.24, 0.6, 0.3, 0.42],
  },
  // The other pawn: smaller, thinner, drowning in its own lantern oil.
  lantern_wretch: {
    dur: 0.85, f0: 452, contour: [[0, 0.8], [0.06, 1.1], [0.35, 0.96], [0.6, 1.02], [1, 0.6]],
    jitter: 0.05, open: 0.5, drive: 2.6,
    rough: { hz: 88, depth: 0.76, wave: 'sine', drift: 0.6 },
    sub: { ratio: 0.5, level: 0.18 },
    formants: [[820, 110, 12], [1620, 150, 10], [2950, 280, 7], [3900, 380, 5]],
    tract: 1.12, tilt: 4600,
    noise: { level: 0.34, hp: 2200, kind: 'gristle' },
    env: [0.02, 0.18, 0.62, 0.28, 0.46],
  },
  // A big dog caught mid-lunge: a bark that breaks into a growl and drops out
  // under its own weight.
  //
  // This was a yelp at 620 Hz with tract 1.18 — and 1.18 SHORTENS the tube, so
  // its formants sat at 660, 1680 and 3420 Hz. That is not a dog. That is very
  // nearly the textbook first three formants of a small woman, over a pitch in
  // the middle of a woman's scream, which is exactly what it sounded like. The
  // fix is not to make it growlier; it is to give it the body of an animal:
  // an octave and a half off the pitch, a tube a fifth longer than a person's,
  // canid formants rather than human ones, and the subharmonic promoted from
  // decoration to the loudest thing in the sound, because a growl IS the folds
  // vibrating at half period.
  briar_hound: {
    dur: 0.85, f0: 208, contour: [[0, 0.72], [0.03, 1.12], [0.16, 0.94], [0.45, 0.64], [1, 0.5]],
    jitter: 0.05, open: 0.32, drive: 2.6,
    rough: { hz: 58, depth: 0.85, drift: 0.62 },
    sub: { ratio: 0.5, level: 0.85 },
    formants: HOUND_F, tract: 0.88, tilt: 3400,
    noise: { level: 0.4, hp: 900, kind: 'gristle' },
    env: [0.01, 0.14, 0.6, 0.3, 0.42],
  },
  // The same animal, colder. Still a big dog, but a leaner head and a drier
  // throat: a little higher, a little tighter, and it cracks rather than tears.
  rimefen_hound: {
    dur: 0.78, f0: 246, contour: [[0, 0.74], [0.03, 1.14], [0.15, 0.96], [0.44, 0.66], [1, 0.52]],
    jitter: 0.038, open: 0.3, drive: 2.9,
    rough: { hz: 70, depth: 0.8, drift: 0.6 },
    sub: { ratio: 0.5, level: 0.72 },
    formants: [[420, 160, 12], [1260, 240, 9], [2100, 400, 7], [2940, 580, 4]],
    tract: 0.96, tilt: 4200,
    noise: { level: 0.44, hp: 1500, kind: 'crackle' },
    env: [0.01, 0.13, 0.56, 0.26, 0.46],
  },
  // Tall and hollow. A long thin tube: low formants over a light voice, and
  // more breath than throat.
  ashstrider: {
    dur: 1.05, f0: 330, contour: [[0, 0.75], [0.07, 1.04], [0.45, 0.94], [1, 0.55]],
    jitter: 0.03, open: 0.68, drive: 1.7,
    rough: { hz: 52, depth: 0.84, wave: 'sine', drift: 0.7 },
    sub: { ratio: 0.5, level: 0.2 },
    formants: [[520, 100, 12], [1120, 140, 10], [2250, 260, 7], [3150, 360, 5]],
    tract: 0.82, tilt: 3400,
    noise: { level: 0.42, hp: 1400, kind: 'pink' },
    env: [0.05, 0.26, 0.64, 0.3, 0.44],
  },
  // Burning from the inside. The rasp is the point: heavy turbulence, hard
  // drive, a throat full of embers.
  cinder_seer: {
    dur: 1.0, f0: 352, contour: [[0, 0.7], [0.06, 1.08], [0.38, 0.92], [0.7, 0.98], [1, 0.5]],
    jitter: 0.055, open: 0.46, drive: 3.4,
    rough: { hz: 74, depth: 0.84, wave: 'sawtooth', drift: 0.58 },
    sub: { ratio: 0.5, level: 0.3 },
    formants: [[700, 120, 11], [1450, 160, 10], [2700, 300, 8], [3800, 420, 5]],
    tract: 0.98, tilt: 4400,
    noise: { level: 0.5, hp: 1800, kind: 'crackle' },
    env: [0.04, 0.22, 0.66, 0.3, 0.42],
  },
  // The working collapses inward: a voice with something inharmonic living in
  // it. Pressed, bright, and wrong.
  sorcerer: {
    dur: 1.1, f0: 424, contour: [[0, 0.6], [0.05, 1.12], [0.3, 0.98], [0.62, 1.04], [1, 0.48]],
    jitter: 0.026, open: 0.44, drive: 2.8,
    rough: { hz: 84, depth: 0.86, drift: 0.66 },
    sub: { ratio: 0.5, level: 0.24 },
    formants: [[760, 100, 12], [1520, 130, 11], [2950, 240, 9], [4200, 340, 6]],
    tract: 0.87, tilt: 5000,
    noise: { level: 0.2, hp: 2600 },
    env: [0.03, 0.2, 0.68, 0.32, 0.42],
  },
  // A wall coming down. Big body, long tube, low folds — and slow roughness,
  // because something that size comes apart slowly.
  mire_bulwark: {
    dur: 1.35, f0: 132, contour: [[0, 0.72], [0.08, 1.05], [0.5, 0.95], [1, 0.55]],
    jitter: 0.03, open: 0.5, drive: 2.6,
    rough: { hz: 38, depth: 0.82, wave: 'sawtooth', drift: 0.6 },
    sub: { ratio: 0.5, level: 0.5 },
    formants: GREAT_F, tract: 0.66, tilt: 2400,
    noise: { level: 0.26, hp: 700, kind: 'brown' },
    env: [0.05, 0.24, 0.68, 0.32, 0.42],
    body: true,
  },
  // The iron splits open. Same mass, but it is thanking you as it falls:
  // steadier, more voice, less collapse.
  iron_penitent: {
    dur: 1.3, f0: 148, contour: [[0, 0.8], [0.09, 1.02], [0.55, 0.96], [1, 0.6]],
    jitter: 0.022, open: 0.54, drive: 2.2,
    rough: { hz: 48, depth: 0.86, wave: 'sine', drift: 0.66 },
    sub: { ratio: 0.5, level: 0.44 },
    formants: [[450, 100, 13], [1150, 150, 10], [2300, 280, 7], [3200, 400, 4]],
    tract: 0.7, tilt: 2600,
    noise: { level: 0.22, hp: 800, kind: 'brown' },
    env: [0.06, 0.26, 0.7, 0.3, 0.4],
    body: true,
  },
  // A scream with no throat. There are no folds here to model, so there is no
  // glottal source: an inharmonic pair of resonances over noise, sliding out of
  // tune with itself. Deliberately not a voice.
  tollveil_wraith: {
    dur: 1.5, f0: 0, veil: true,
    formants: [[1180, 140, 10], [2790, 220, 8], [4310, 380, 5], [6100, 600, 3]],
    tract: 1.0, tilt: 7000,
    rough: { hz: 62, depth: 0.8, wave: 'sine', drift: 0.5 },
    noise: { level: 1, hp: 900, kind: 'white' },
    env: [0.12, 0.3, 0.6, 0.3, 0.5],
  },
  // The largest throat on the causeway, with a bell in it. Very low folds,
  // heavy period doubling, and the slowest roughness of anything here.
  bell_warden: {
    dur: 1.7, f0: 96, contour: [[0, 0.68], [0.07, 1.06], [0.42, 0.98], [0.72, 0.86], [1, 0.5]],
    jitter: 0.026, open: 0.46, drive: 3.0,
    rough: { hz: 33, depth: 0.86, wave: 'sawtooth', drift: 0.58 },
    sub: { ratio: 0.5, level: 0.58 },
    formants: [[380, 100, 14], [980, 150, 11], [1960, 280, 7], [2800, 400, 4]],
    tract: 0.6, tilt: 2200,
    noise: { level: 0.3, hp: 600, kind: 'brown' },
    env: [0.05, 0.22, 0.72, 0.34, 0.4],
    body: true, bell: 74,
  },
  // The one in the gutter. A hollower Warden: same body, no conviction.
  hollow_lantern_warden: {
    dur: 1.45, f0: 104, contour: [[0, 0.7], [0.08, 1.0], [0.5, 0.88], [1, 0.46]],
    jitter: 0.04, open: 0.6, drive: 2.4,
    rough: { hz: 36, depth: 0.8, wave: 'sawtooth', drift: 0.6 },
    sub: { ratio: 0.5, level: 0.46 },
    formants: [[400, 120, 12], [1020, 170, 9], [2050, 320, 6], [2900, 440, 3]],
    tract: 0.64, tilt: 2000,
    noise: { level: 0.42, hp: 620, kind: 'brown' },
    env: [0.06, 0.26, 0.62, 0.3, 0.44],
    body: true,
  },
};

/**
 * A wraith has no folds, so it gets no glottis: two inharmonic resonances over
 * filtered noise, detuning against each other as the veil tears. It is the one
 * voice here that is not modelling a throat, because the thing making it does
 * not have one.
 */
function veilCry(v, out, t, P, r, level) {
  const dur = P.dur / r;
  // The wraith has no glottis and so no drive stage, but it goes through the
  // same tract — which means it takes the cascade trim. Without the matching
  // makeup it came out twenty decibels under everything else, and the audit
  // called it inaudible.
  let maxDb = 0;
  for (let i = 0; i < P.formants.length; i++) maxDb = Math.max(maxDb, P.formants[i][2]);
  const mouth = tractOf(v, out, { ...P, makeup: Math.pow(10, maxDb / 20) }, t, dur, r);
  const rough = nGain(v, 1 - P.rough.depth * 0.5);
  const rOsc = nOsc(v, 'sine', P.rough.hz);
  const rAmt = nGain(v, P.rough.depth * 0.5);
  rOsc.connect(rAmt); rAmt.connect(rough.gain);
  rough.connect(mouth);

  const g = nGain(v, 0);
  const E = P.env;
  const end = envADSR(g.gain, t, level, dur * E[0], dur * E[1], E[2], dur * E[3], dur * E[4]);
  g.connect(rough);
  startSrc(v, rOsc, t, end);

  const n = nNoise(v, 'white', rnd(0.8, 1.1));
  const bp = nBq(v, 'bandpass', 2400 * r, 0.8);
  sweepFreq(bp.frequency, t, 2400 * r, t + dur, 900 * r);
  n.connect(bp); bp.connect(g);
  startNoise(v, n, t, end);

  // two thin partials, pulling apart
  for (let i = 0; i < 2; i++) {
    const o = nOsc(v, 'sine', (i ? 1183 : 787) * r);
    sweepFreq(o.frequency, t, (i ? 1183 : 787) * r, t + dur, (i ? 1183 * 0.72 : 787 * 1.14) * r);
    const og = nGain(v, i ? 0.1 : 0.14);
    o.connect(og); og.connect(g);
    startSrc(v, o, t, end);
  }
  return end;
}

/** Everything a body does on its way down, under the voice. */
function deathBody(v, out, t, P, r) {
  if (!P.body) return t;
  const a = clickSeq(v, out, t + 0.14 / r, rndi(5, 8), 0.03 / r, 0.12 / r, 380 * r, 1400 * r, 0.34,
    0.008 / r, 0.028 / r, 0.94);
  const b = thud(v, out, t + rnd(0.3, 0.5) / r, 74 * r, 36 * r, 0.26 / r, 0.6, 0);
  let c = t;
  if (P.bell) c = bellStrike(v, out, t + 0.1 / r, P.bell * r, 2.2 / r, 6, 0.4, 0.3);
  return Math.max(a, b, c);
}

/** The cue every death goes through. */
function cry(v, t, r, key, level) {
  const P = VOICES[key] || VOICES.gravebound_stalker;
  const voice = P.veil
    ? veilCry(v, v.out, t, P, r, level === undefined ? 0.62 : level)
    : throat(v, v.out, t, P, r, level === undefined ? 0.62 : level);
  return Math.max(voice, deathBody(v, v.out, t, P, r));
}

// The three names the game used before it knew who was dying. Every creature
// has its own throat now; these remain as the fallbacks, so a sprite with no
// voice of its own still dies out loud.
function cueDeathShriek(v, t, r) {
  return cry(v, t, r, 'lantern_wretch');
}

function cueDeathGurgle(v, t, r) {
  return cry(v, t, r, 'gravebound_stalker');
}

function cueDeathCollapse(v, t, r) {
  const out = v.out;
  const voice = cry(v, t, r, 'mire_bulwark');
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
  return Math.max(voice, a, b, c, d);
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
  // Jittered here as well as in thud(): this one is hand-rolled, and at a flat
  // 70Hz with no call site passing a rate it was the same sub on every capture,
  // every leap landing and every knight's touchdown.
  const f0 = 70 * r * rnd(0.93, 1.08);
  const o = nOsc(v, 'sine', f0);
  sweep(o.frequency, t, oq(f0), t + rnd(0.19, 0.25) / r, oq(f0 * 0.44));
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
  // The last throat on the board, and it is yours. Long, low, and giving up:
  // the same machine as a death cry with the roughness taken down, so it grieves
  // rather than tears.
  const a = throat(v, out, t, {
    dur: 2.4, f0: 218, contour: [[0, 0.86], [0.12, 1.0], [0.55, 0.92], [1, 0.62]],
    jitter: 0.018, open: 0.6, drive: 1.8,
    rough: { hz: 54, depth: 0.68, wave: 'sine', drift: 0.7 },
    sub: { ratio: 0.5, level: 0.3 },
    formants: [[600, 110, 12], [1180, 150, 10], [2400, 300, 6], [3300, 420, 3]],
    tract: 0.9, tilt: 3000,
    noise: { level: 0.24, hp: 1100, kind: 'pink' },
    env: [0.14, 0.28, 0.72, 0.28, 0.42],
  }, r, 0.5);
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

  piece_lift: { p: 4, g: 0.42, s: 0.16, f: cuePieceLift },
  piece_place: { p: 4, g: 0.46, s: 0.18, f: cuePiecePlace },
  move_slide: { p: 4, g: 0.38, s: 0.20, f: cueMoveSlide },
  move_gallop: { p: 5, g: 0.46, s: 0.20, f: cueMoveGallop },

  capture_slash: { p: 7, g: 0.62, s: 0.22, f: cueCaptureSlash },
  capture_swing: { p: 5, g: 0.55, s: 0.16, f: (v, t, r, o) => cueCaptureSwing(v, t, r, (o && o.dur) || 0.4, (o && o.weight) || 0.5) },
  capture_crush: { p: 7, g: 0.68, s: 0.24, f: cueCaptureCrush },
  capture_bite: { p: 7, g: 0.62, s: 0.22, f: cueCaptureBite },
  capture_arcane: { p: 7, g: 0.56, s: 0.34, f: cueCaptureArcane },

  bone_crunch: { p: 7, g: 0.62, s: 0.18, f: cueBoneCrunch },
  blood_splat: { p: 6, g: 0.55, s: 0.20, f: cueBloodSplat },
  flesh_tear: { p: 7, g: 0.58, s: 0.20, f: cueFleshTear },
  gore_burst: { p: 8, g: 0.55, s: 0.30, f: cueGoreBurst },

  death_shriek: { p: 9, g: 0.60, s: 0.34, f: cueDeathShriek },
  death_gurgle: { p: 9, g: 0.52, s: 0.28, f: cueDeathGurgle },
  death_collapse: { p: 8, g: 0.42, s: 0.26, f: cueDeathCollapse },
  soul_rise: { p: 8, g: 0.46, s: 0.46, f: cueSoulRise },

  check_toll: { p: 9, g: 0.58, s: 0.42, f: cueCheckToll },
  checkmate_bell: { p: 10, g: 0.72, s: 0.50, f: cueCheckmateBell },
  stalemate_drone: { p: 8, g: 0.42, s: 0.52, f: cueStalemateDrone },
  promote_ritual: { p: 9, g: 0.56, s: 0.46, f: cuePromoteRitual },

  castle_stone: { p: 6, g: 0.58, s: 0.28, f: cueCastleStone },
  enpassant_whisper: { p: 5, g: 0.95, s: 0.42, f: cueEnpassantWhisper },
  illegal_move: { p: 5, g: 0.40, s: 0.12, f: cueIllegalMove },
  hitstop_thud: { p: 8, g: 0.70, s: 0.10, f: cueHitstopThud },

  // 0.24 measured at peak 0.022 against the 0.028 room-tone floor — audible as
  // nothing at all. Room tone still has to be heard to be room tone.
  ember_crackle: { p: 2, g: 0.34, s: 0.18, f: cueEmberCrackle },
  wind_gust: { p: 2, g: 0.28, s: 0.34, f: cueWindGust },
  heartbeat: { p: 3, g: 0.50, s: 0.08, f: cueHeartbeat },
  chain_rattle: { p: 3, g: 0.85, s: 0.26, f: cueChainRattle },

  victory_toll: { p: 10, g: 0.70, s: 0.50, f: cueVictoryToll },
  defeat_wail: { p: 10, g: 0.64, s: 0.46, f: cueDefeatWail },
  board_ignite: { p: 8, g: 0.66, s: 0.36, f: cueBoardIgnite },
  bone_settle: { p: 3, g: 0.34, s: 0.22, f: cueBoneSettle },
};

// One cue per throat: `death_<sprite>`. Registered from the voice table rather
// than written out, so a creature cannot be given a body and a name and then
// die with somebody else's voice.
for (const key of Object.keys(VOICES)) {
  CUES['death_' + key] = {
    p: 9,
    g: VOICES[key].veil ? 0.55 : VOICES[key].body ? 0.68 : 0.85,
    s: VOICES[key].veil ? 0.5 : 0.34,
    f: (v, t, r) => cry(v, t, r, key),
  };
}

// ---------------------------------------------------------------------------
// graph + voice pool
// ---------------------------------------------------------------------------

function buildGraph() {
  // A brick wall, last in the chain. Its only job is to catch the peaks so the
  // compressor in front of it does not have to, which is what lets that one be
  // gentle.
  limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1.5;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.06;
  limiter.connect(ctx.destination);

  // Glue, not control. At -14 / 6:1 / 180ms this measured 8.0 dB of gain
  // reduction on an ordinary capture and took 900ms to let go — and the death
  // cry starts 130ms into that, so the most expensive asset in the game was the
  // one thing the mix was pumping. The module's own docstring calls healthy
  // "near 0, dips a few dB on a story beat"; now it can be.
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -11;
  comp.knee.value = 6;
  comp.ratio.value = 3;
  comp.attack.value = 0.006;
  comp.release.value = 0.10;
  comp.connect(limiter);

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
    // Pre-pan. A room's tail is diffuse: taken after the panner, a hard-left
    // footstep would drag the whole causeway's reverb to the left with it.
    gain.connect(send);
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
      // `o` reaches the cue as well, so a cue that needs to be shaped by the
      // moment it is played in — a swing whose crescendo has to peak on the
      // contact frame — can read the caller's own numbers.
      end = cue.f(v, t, rate, o);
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
      if (limiter) limiter.disconnect();
      if (typeof ctx.close === 'function') {
        try { ctx.close(); } catch (e) { /* already closed */ }
      }
    }
    freeSlots.length = 0;
    activeVoices.length = 0;
    noiseCache.clear();
    curveCache.clear();
    glottalCache.clear();          // PeriodicWaves belong to the context that made them
    warned.clear();
    convolver = wetTone = wetBus = dryBus = master = masterHP = comp = limiter = null;
    ctx = null;
    initPromise = null;
    readyFlag = false;
    voiceSeq = 0;
  },

  get context() { return ctx; },

  /** Everything the game makes, before the master fader. For the audio audit. */
  get master() { return master; },

  /**
   * How hard the master compressor is working, in dB of gain reduction. The
   * direct measurement of "is this being crushed": a bank that is staged
   * properly sits near 0 and dips a few dB on a story beat.
   */
  get compression() { return comp ? comp.reduction : 0; },

  /** How hard the brick wall is working. Anything here is a peak that got away. */
  get limiting() { return limiter ? limiter.reduction : 0; },

  /** Voice profiles, for the audit and the audition bench. */
  get voices() { return VOICES; },

  /** Every cue this bank answers to. */
  get cueNames() { return CUES; },
};
