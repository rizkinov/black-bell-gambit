/**
 * Sound design guardrails.
 *
 *   node tests/sfx.mjs
 *
 * The bank is synthesised, so nothing here can listen to it. What it CAN do is
 * catch the one gesture that kept turning kills into laser fire: a frequency
 * that climbs. A rising pitch sweep, a rising filter, or a rising cluster under
 * an opening lowpass all read as sci-fi, and every one of those shipped at some
 * point in this file. Cues that fire on a death or an impact must not contain
 * any of them — directly or through a shared helper.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(import.meta.dirname, '..', 'src', 'audio', 'sfx.js'), 'utf8');

/** Cues heard on a kill, a death, or a hit. These carry the theme. */
const GRIM_CUES = [
  'cueSoulRise', 'cueDeathShriek', 'cueDeathGurgle', 'cueDeathCollapse', 'cueBoneSettle',
  'cueCaptureSlash', 'cueCaptureCrush', 'cueCaptureBite', 'cueCaptureArcane',
  'cueCaptureSwing',
  'cueBoneCrunch', 'cueBloodSplat', 'cueFleshTear', 'cueGoreBurst', 'cueHitstopThud',
  'cuePieceLift', 'cuePiecePlace', 'cueCheckToll', 'cueCheckmateBell',
];

/** A rise below this factor is a texture, not a gesture. */
const RISE_FACTOR = 1.35;
/** Sub-bass movement is a thump, not a laser, whatever direction it goes. */
const SUB_BASS_HZ = 200;

function bodies(pattern) {
  const out = new Map();
  const re = new RegExp(`^function (${pattern})\\(([^)]*)\\) \\{([\\s\\S]*?)^\\}`, 'gm');
  let m;
  while ((m = re.exec(src))) out.set(m[1], { args: m[2], body: m[3] });
  return out;
}

const cues = bodies('cue\\w+');
const helpers = bodies('shimmer|granulate|wetBurst|noiseBurst|bellStrike|thud');

const num = (expr) => {
  const m = /(\d+(?:\.\d+)?)/.exec(expr);
  return m ? parseFloat(m[1]) : null;
};

/** Literal, in-body frequency ramps that go up by more than RISE_FACTOR. */
function directRises(body) {
  const found = [];
  const re = /sweep(?:Freq)?\(\s*([\w.]+)\s*,\s*[^,]+?,\s*([^,]+?),\s*[^,]+?,\s*([^)]+?)\)/g;
  let m;
  while ((m = re.exec(body))) {
    const a = num(m[2]);
    const b = num(m[3]);
    if (a === null || b === null) continue;
    if (b <= a * RISE_FACTOR) continue;
    if (b < SUB_BASS_HZ) continue;               // a rising thump is fine
    found.push(`${m[1]} ${a}Hz -> ${b}Hz`);
  }
  return found;
}

/** Split an argument list on top-level commas only — nested calls have their own. */
function splitArgs(text) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  out.push(text.slice(start).trim());
  return out;
}

/** shimmer(..., openHz, fromHz): the filter runs from `fromHz` up to `openHz`. */
function shimmerRises(body) {
  const found = [];
  const re = /shimmer\(([^;]*?)\)\s*;/g;
  let m;
  while ((m = re.exec(body))) {
    const args = splitArgs(m[1]);
    const openHz = args[8] !== undefined ? num(args[8]) : 3200;
    const fromHz = args[9] !== undefined ? num(args[9]) : 260;
    const riseSemis = args[6] !== undefined ? num(args[6]) : 0;
    if (riseSemis && riseSemis > 4) found.push(`cluster rises ${riseSemis} semitones`);
    if (openHz && fromHz && openHz > fromHz * RISE_FACTOR) {
      found.push(`shimmer filter opens ${fromHz}Hz -> ${openHz}Hz`);
    }
  }
  return found;
}

/**
 * voxLayer(v, out, t, f0, f1, f2, ...) glides an oscillator f0 -> f1 -> f2.
 * A wide, smooth interval there is a slide whistle — the exact "cartoon
 * character throws a ball" sound. This is the check that was missing, and it is
 * why the same defect survived two rounds of fixes.
 */
const MAX_GLIDE = 1.6;      // ratio between the extremes of the pitch walk

function voxGlides(body) {
  const found = [];
  const re = /voxLayer\(([\s\S]*?)\)\s*;/g;
  let m;
  while ((m = re.exec(body))) {
    const args = splitArgs(m[1]);
    const f = [num(args[3]), num(args[4]), num(args[5])];
    if (f.some((x) => x === null)) continue;
    const lo = Math.min(...f), hi = Math.max(...f);
    // A walk entirely below the whistle band is a growl, not a glissando.
    if (hi < SUB_BASS_HZ) continue;
    if (lo > 0 && hi / lo > MAX_GLIDE) {
      found.push(`vocal pitch walks ${f.join(' -> ')}Hz (${(hi / lo).toFixed(2)}x span)`);
    }
  }
  return found;
}

/** Bare oscillator ramps, which sweep() never sees. */
function rampGlides(body) {
  const found = [];
  // Only oscillators. A bandpass sweeping across noise is a whoosh; a tone
  // sliding across the same interval is a slide whistle.
  const oscNames = new Set();
  const decl = /(?:const|let)\s+(\w+)\s*=\s*nOsc\(/g;
  let d;
  while ((d = decl.exec(body))) oscNames.add(d[1]);

  const re = /(\w+)\.frequency\.(?:exponential|linear)RampToValueAtTime\(\s*(?:oq\()?([^,)]+)/g;
  const perOsc = new Map();
  let m;
  while ((m = re.exec(body))) {
    if (!oscNames.has(m[1])) continue;
    const v = num(m[2]);
    if (v === null) continue;
    if (!perOsc.has(m[1])) perOsc.set(m[1], []);
    perOsc.get(m[1]).push(v);
  }
  for (const [osc, vals] of perOsc) {
    if (vals.length < 2) continue;
    const lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo >= SUB_BASS_HZ && hi / lo > MAX_GLIDE) {
      found.push(`${osc} ramps across ${lo}-${hi}Hz (${(hi / lo).toFixed(2)}x)`);
    }
  }
  return found;
}

let fail = 0;
for (const name of GRIM_CUES) {
  const fn = cues.get(name);
  if (!fn) { console.log(`FAIL  ${name.padEnd(22)} not found in sfx.js`); fail++; continue; }
  const problems = [...directRises(fn.body), ...shimmerRises(fn.body),
    ...voxGlides(fn.body), ...rampGlides(fn.body)];
  if (problems.length) {
    fail++;
    console.log(`FAIL  ${name.padEnd(22)} rising frequency reads as sci-fi`);
    for (const p of problems) console.log(`        ${p}`);
  } else {
    console.log(`PASS  ${name.padEnd(22)} no rising gesture`);
  }
}

// voxLayer is shared, so check its own body for a smooth wide ramp.
{
  const vox = /^function voxLayer\([\s\S]*?^\}/m.exec(src);
  if (vox) {
    const body = vox[0];
    // The pitch must be walked in several jittered steps, not ramped smoothly.
    const looped = /for\s*\([^)]*legs[^)]*\)[\s\S]{0,400}?RampToValueAtTime/.test(body);
    const jittered = /rnd\([^)]*\)[\s\S]{0,120}?RampToValueAtTime/.test(body)
      || /jit[\s\S]{0,120}?RampToValueAtTime/.test(body);
    if (!looped || !jittered) {
      console.log('FAIL  voxLayer               pitch ramps smoothly — that is a slide whistle');
      fail++;
    } else {
      console.log(`PASS  ${'voxLayer'.padEnd(22)} pitch walks in jittered steps`);
    }
  }
}

/**
 * The voice table.
 *
 * A death cry is not a matter of taste in one respect: screams carry amplitude
 * modulation in the 30-150 Hz band, and that band is what reads as alarm rather
 * than as music. A roughness rate outside it is a tremolo or a buzz, whichever
 * side it falls. The rest of these are the values that, wrong, produce the
 * specific failure this bank started from — a brass instrument.
 */
{
  const table = /const VOICES = \{([\s\S]*?)\n\};/.exec(src);
  if (!table) {
    console.log('FAIL  VOICES                 voice table not found');
    fail++;
  } else {
    const entries = [...table[1].matchAll(/^  (\w+): \{([\s\S]*?)^  \},/gm)];
    if (entries.length < 12) {
      console.log(`FAIL  VOICES                 only ${entries.length} voices, expected one per creature`);
      fail++;
    }
    let bad = 0;
    for (const [, name, bodyText] of entries) {
      const grab = (re) => { const m = re.exec(bodyText); return m ? parseFloat(m[1]) : null; };
      const hz = grab(/rough:\s*\{\s*hz:\s*([\d.]+)/);
      const depth = grab(/depth:\s*([\d.]+)/);
      const f0 = grab(/f0:\s*([\d.]+)/);
      const problems = [];
      if (hz === null || hz < 30 || hz > 150) problems.push(`roughness ${hz}Hz is outside the 30-150Hz alarm band`);
      if (depth === null || depth < 0.35) problems.push(`roughness depth ${depth} is a tremolo, not a tear`);
      // f0 0 is the wraith, which has no folds at all and says so.
      if (f0 === null) problems.push('no f0');
      else if (f0 > 0 && (f0 < 60 || f0 > 900)) problems.push(`f0 ${f0}Hz is outside anything with a throat`);
      // A contour that spans a wide interval smoothly is the slide again.
      const c = /contour:\s*\[([\s\S]*?)\]\s*,\s*$/m.exec(bodyText);
      if (c) {
        const mults = [...c[1].matchAll(/,\s*([\d.]+)\]/g)].map((m) => parseFloat(m[1]));
        if (mults.length) {
          const span = Math.max(...mults) / Math.min(...mults);
          if (span > 2.4) problems.push(`pitch contour spans ${span.toFixed(2)}x — that is a glissando`);
        }
      }
      if (problems.length) {
        bad++;
        console.log(`FAIL  ${name.padEnd(22)} ${problems[0]}`);
        for (const p of problems.slice(1)) console.log(`        ${p}`);
      }
    }
    if (bad) fail += bad;
    else console.log(`PASS  ${'voice table'.padEnd(22)} ${entries.length} throats, all inside the alarm band`);
  }
}

// The source waveform is the other half of why the old cue was a trombone: a
// sawtooth IS a buzzing reed. A voice runs on a glottal pulse.
{
  const t = /function throat\([\s\S]*?^\}/m.exec(src);
  if (!t) {
    console.log('FAIL  throat                 not found');
    fail++;
  } else if (!/nGlottis\(/.test(t[0]) || /nOsc\(v,\s*'sawtooth'/.test(t[0])) {
    console.log('FAIL  throat                 voiced source is not a glottal pulse');
    fail++;
  } else {
    console.log(`PASS  ${'throat'.padEnd(22)} voiced source is a glottal pulse`);
  }
}

// A feedback delay on a kill is the other half of the laser recipe.
for (const name of GRIM_CUES) {
  const fn = cues.get(name);
  if (fn && /nDelay\(/.test(fn.body) && /fb|feedback/i.test(fn.body)) {
    console.log(`FAIL  ${name.padEnd(22)} feedback delay on an impact cue`);
    fail++;
  }
}

// Every cue named in the contract must still exist.
const REGISTRY = /(\w+):\s*\{\s*p:\s*\d+[^}]*f:\s*(cue\w+)/g;
let m, registered = 0;
while ((m = REGISTRY.exec(src))) registered++;
if (registered < 36) {
  console.log(`FAIL  only ${registered} cues registered, expected at least 36`);
  fail++;
} else {
  console.log(`PASS  ${'cue registry'.padEnd(22)} ${registered} cues wired`);
}

console.log(`\n${fail === 0 ? 'ALL GREEN' : `${fail} PROBLEM(S)`}`);
process.exit(fail === 0 ? 0 : 1);
