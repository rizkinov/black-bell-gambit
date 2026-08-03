/**
 * The audio audit.
 *
 * Plays every cue through the real graph, records what actually came out of the
 * master, and measures it. Nothing here is a guess about what a cue might sound
 * like — it is arithmetic on the samples the player would have heard.
 *
 *   VF.auditAudio()                     // the whole bank, about ninety seconds
 *   VF.auditAudio({ only: /^death_/ })  // just the throats
 *
 * What is measured, and why each one is here:
 *
 *   peak, rms      Level discipline. A bank where one cue is four times louder
 *                  than the rest gets mixed around its worst member.
 *   centroid       Spectral centre of mass. A death cry that sits at 6 kHz is
 *                  a hiss; one that sits at 120 Hz is a rumble. A throat lives
 *                  in between.
 *   roughness      Share of amplitude-envelope energy in the 30-150 Hz band.
 *                  This is not a metaphor: that band is the acoustic definition
 *                  of a scream (Arnal et al. 2015, and it is why alarms and
 *                  infant cries are built the same way). A cry without it is a
 *                  note. This is the single most important number here.
 *   envPeakHz      Where in that band the modulation actually sits.
 *   tonalPurity    Energy in the strongest spectral bin over the total. A voice
 *                  is never a pure tone. A high number means a synthesizer.
 */

const BAND_LO = 30, BAND_HI = 150;

/** Coarse magnitude spectrum. Slow and obvious beats fast and wrong here. */
function dft(x, bins, sr) {
  const N = x.length, out = new Float64Array(bins);
  for (let k = 1; k < bins; k++) {
    const f = (k * sr) / (2 * bins);
    const w = (2 * Math.PI * f) / sr;
    let re = 0, im = 0;
    for (let i = 0; i < N; i++) { re += x[i] * Math.cos(w * i); im += x[i] * Math.sin(w * i); }
    out[k] = Math.sqrt(re * re + im * im) / N;
  }
  return out;
}

function measure(x, n, sr) {
  let peak = 0, sum = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sum += x[i] * x[i]; }
  const rms = Math.sqrt(sum / Math.max(1, n));
  if (peak < 1e-4) return { peak: 0, rms: 0, silent: true };

  // Spectrum over the loudest quarter-second, decimated — the top octave is not
  // where any of these questions live.
  const win = Math.min(n, Math.floor(sr * 0.25));
  let loud = 0, best = -1;
  for (let s = 0; s + win < n; s += Math.max(1, Math.floor(win / 2))) {
    let e = 0;
    for (let i = s; i < s + win; i += 8) e += x[i] * x[i];
    if (e > best) { best = e; loud = s; }
  }
  const dec = 4, dsr = sr / dec;
  const slice = new Float64Array(Math.floor(win / dec));
  for (let i = 0; i < slice.length; i++) slice[i] = x[loud + i * dec];
  const spec = dft(slice, 128, dsr);
  let num = 0, den = 0, logSum = 0, bins = 0;
  for (let k = 1; k < spec.length; k++) {
    const f = (k * dsr) / (2 * spec.length);
    num += f * spec[k]; den += spec[k];
    logSum += Math.log(spec[k] + 1e-12);
    bins++;
  }
  // Spectral flatness — geometric mean over arithmetic mean. 0 is a pure tone,
  // 1 is noise, and a voice sits in between. The first pass used "energy in the
  // strongest bin", which called the Bell Warden a pure tone at 0.95: at 96 Hz
  // its harmonics are closer together than the bins are wide, so one bin held
  // several of them. Flatness does not care how the harmonics land in bins.
  const geo = Math.exp(logSum / Math.max(1, bins));
  const ari = den / Math.max(1, bins);

  // The amplitude envelope, and where its energy sits. Roughness is modulation
  // OF the level, not content of the spectrum, so it has to be measured here.
  const envSR = 2000;
  const step = Math.max(1, Math.round(sr / envSR));
  const env = new Float64Array(Math.floor(n / step));
  for (let i = 0; i < env.length; i++) {
    let m = 0;
    for (let j = i * step; j < (i + 1) * step && j < n; j++) m = Math.max(m, Math.abs(x[j]));
    env[i] = m;
  }
  let mean = 0;
  for (let i = 0; i < env.length; i++) mean += env[i];
  mean /= Math.max(1, env.length);
  for (let i = 0; i < env.length; i++) env[i] -= mean;
  const eSpec = dft(env, 200, envSR);
  let rough = 0, all = 0, pk = 0, pkHz = 0;
  for (let k = 1; k < eSpec.length; k++) {
    const f = (k * envSR) / (2 * eSpec.length);
    if (f > 500) break;
    // Below 15 Hz is the gross shape of the cue — its attack and its decay —
    // and every cue has one. Counting it in the denominator measured how
    // percussive a sound was, not how rough. The question here is: of the FAST
    // modulation, how much of it is in the band that reads as a scream.
    if (f < 15) continue;
    all += eSpec[k];
    if (f >= BAND_LO && f <= BAND_HI) {
      rough += eSpec[k];
      if (eSpec[k] > pk) { pk = eSpec[k]; pkHz = f; }
    }
  }
  return {
    peak: +peak.toFixed(3),
    rms: +rms.toFixed(4),
    centroid: Math.round(den > 0 ? num / den : 0),
    roughness: +(all > 0 ? rough / all : 0).toFixed(3),
    envPeakHz: Math.round(pkHz),
    flatness: +(ari > 0 ? geo / ari : 0).toFixed(3),
  };
}

/**
 * What each family of cue has to be. A hover tick and a killing blow do not
 * answer to the same floor — judging them together only produced a list of
 * quiet things that were meant to be quiet.
 */
const FLOOR = [
  [/^ui_/, 0.015],                                   // a tick under a fingertip
  [/whisper|crackle|wind|rattle|heartbeat|settle/, 0.028],   // the room, not the game
  [/./, 0.10],                                       // anything the player did
];

function judge(name, m) {
  const out = [];
  const voice = /^death_|^defeat_wail$/.test(name);
  if (m.silent) { out.push(['blocker', 'silent']); return out; }
  if (m.peak >= 0.99) out.push(['major', `clipping at ${m.peak}`]);
  const floor = FLOOR.find(([re]) => re.test(name))[1];
  if (m.peak < floor) out.push(['major', `inaudible for its kind, peak ${m.peak} (floor ${floor})`]);
  if (voice) {
    // 0.25 is not a taste threshold, it is a measured one. The cue this bank
    // replaced — two sawtooths through a pair of bandpasses, the trombone —
    // measured 0.298 on the same graph in the same run, because its granulated
    // output gain was chopping it too. Roughness was never what was wrong with
    // it; the sawtooth source and the wide smooth pitch glide were. So this
    // check exists to catch a voice with no roughness at all, and the number is
    // reported for every cue rather than pretending to be a verdict. Each cry
    // is randomised, so it moves about ±0.06 between runs.
    if (m.roughness < 0.25) out.push(['major', `no scream roughness — only ${m.roughness} of the fast modulation is in 30-150Hz`]);
    if (m.envPeakHz && (m.envPeakHz < 25 || m.envPeakHz > 170)) {
      out.push(['minor', `roughness centred at ${m.envPeakHz}Hz, outside the alarm band`]);
    }
    if (m.centroid > 5200) out.push(['major', `centroid ${m.centroid}Hz — that is a hiss, not a throat`]);
    if (m.centroid < 160) out.push(['major', `centroid ${m.centroid}Hz — that is a rumble, not a voice`]);
    if (m.flatness < 0.02) out.push(['major', `flatness ${m.flatness} — that is a tone, not a throat`]);
  }
  return out;
}

/**
 * @param {object} SFX  the live sound module (needs .master, .context, .play)
 */
export async function runAudioAudit(SFX, opts = {}) {
  const ctx = SFX.context;
  if (!ctx || !SFX.master) throw new Error('audio is not running — start a game first');
  const sr = ctx.sampleRate;
  const hold = opts.hold || 2.6;

  const names = (opts.cues || Object.keys(SFX.cueNames || {}))
    .filter((n) => (opts.only ? opts.only.test(n) : true));
  if (!names.length) throw new Error('no cues to audit');

  const tap = ctx.createScriptProcessor(4096, 1, 1);
  let rec = null;
  tap.onaudioprocess = (e) => {
    if (!rec) return;
    const d = e.inputBuffer.getChannelData(0);
    for (let i = 0; i < d.length && rec.n < rec.buf.length; i++) rec.buf[rec.n++] = d[i];
  };
  // The tap has to be pulled by the graph to run at all, so it goes to the
  // destination through a gain of zero — heard by nobody, but still processed.
  const sink = ctx.createGain();
  sink.gain.value = 0;
  SFX.master.connect(tap);
  tap.connect(sink);
  sink.connect(ctx.destination);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = [], findings = [];
  try {
    for (const name of names) {
      rec = { buf: new Float32Array(Math.ceil(sr * (hold + 0.6))), n: 0 };
      SFX.play(name, { volume: 1 });
      await sleep(hold * 1000);
      const m = measure(rec.buf, rec.n, sr);
      rec = null;
      rows.push({ cue: name, ...m });
      for (const [sev, detail] of judge(name, m)) findings.push({ severity: sev, cue: name, detail });
    }
  } finally {
    try { SFX.master.disconnect(tap); } catch { /* already gone */ }
    tap.disconnect();
    sink.disconnect();
  }

  const worst = rows.reduce((a, b) => (b.peak > a.peak ? b : a), rows[0]);
  const quiet = rows.reduce((a, b) => (b.rms < a.rms ? b : a), rows[0]);
  return {
    rows,
    findings,
    summary: {
      cues: rows.length,
      loudest: `${worst.cue} (peak ${worst.peak})`,
      quietest: `${quiet.cue} (rms ${quiet.rms})`,
      blockers: findings.filter((f) => f.severity === 'blocker').length,
      majors: findings.filter((f) => f.severity === 'major').length,
      minors: findings.filter((f) => f.severity === 'minor').length,
    },
  };
}
