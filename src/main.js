import { Causeway } from './gfx/causeway.js';
import * as THREE from '../vendor/three.module.js';
import * as Chess from './chess/engine.js';
import { SFX } from './audio/sfx.js';
import { MusicDirector } from './audio/music.js';
import { PostFX } from './gfx/postfx.js';
import { Arena, tileToWorld, TILE } from './gfx/board.js';
import { PieceFactory, TIMING, MELEE_RANGE } from './gfx/pieces.js';
import { VFX } from './gfx/vfx.js';
import { CameraRig } from './gfx/camera.js';
import { HUD } from './ui/hud.js';
import * as Viewport from './ui/viewport.js';
import { Versus, savedSession, forgetSession } from './net/versus.js';
import {
  FACTIONS, ROSTER, SPRITE_META, TEXTURE, VFX_SHEET, KILL_RITE,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, pieceDef,
} from './data/manifest.js';

// ── settings ──────────────────────────────────────────────────────
/**
 * A phone runs the same post chain as a desktop but on a fraction of the fill
 * rate, and reports a device pixel ratio of 3 while it does it. Opening at
 * `high` there means a stuttering first impression before the governor can
 * claw it back, so start a tier down on anything driven by a finger. The
 * player can raise it in Rites, and the governor still adapts either way.
 */
const touchDevice = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;

const settings = {
  gore: 2,
  quality: touchDevice ? 'medium' : 'high',
  hints: true,
  shake: true,
  volume: 0.7,
  music: 0.45,
  muted: false,
};

const MOVETIME = { 1: 220, 2: 480, 3: 900, 4: 1700, 5: 2800 };

/**
 * Ceiling on the drawing buffer per quality tier.
 *
 * These caps solve two different problems and cannot share numbers. On a
 * desktop the display is wide and reports a pixel ratio of 1-2, so the cap
 * exists to stop a 5-megapixel buffer the post chain must touch several times.
 * On a phone the display is small but reports 3, so the same figure means
 * something else entirely: 1.35 there is 45% of native linear resolution — a
 * fifth of the pixels — which upsamples to visible mush.
 *
 * So on touch the tiers trade EFFECTS, not RESOLUTION. Sharpness is what a
 * player actually sees; a second bloom pass, a 2048 shadow map and 260 extra
 * embers are what they do not.
 *
 * The default tier renders at the device ratio EXACTLY, because anything short
 * of it is resampled up to the physical pixels on the way to the glass, and
 * that resample is itself the blur: 2.0 on a 3x screen is not "a bit softer",
 * it is a 2.0 image stretched by half again. Only pr === devicePixelRatio is
 * one-to-one. So on touch 'medium' is native pixels with the cheap effect set
 * behind them, 'high' adds the expensive effects on top at the same
 * resolution, and 'low' is the one tier that trades pixels back for frames.
 */
const MAX_PIXEL_RATIO = touchDevice
  ? { low: 1.8, medium: 3.0, high: 3.0 }
  : { low: 1,   medium: 1.35, high: 1.7 };

/**
 * Behind a veil — the title, the guide, the Rites, any full-screen overlay —
 * the board is blurred to mush under a scrim that is three-quarters opaque at
 * its clearest. Nobody can read a pixel of it, but every frame we draw still
 * invalidates the overlay's backdrop-filter and makes the compositor re-blur
 * the whole screen. That paint, not any script, is what a click on a welcome
 * button was waiting behind.
 *
 * So keep simulating at the normal rate — nothing should jump when the veil
 * lifts — and draw only often enough that the ambience stays alive.
 */
const VEILED_HZ = 12;
// A veiled draw and a button's own paint land in the same frame, and the draw
// is what turns that frame into a full-screen re-blur. So the one moment not to
// draw is the moment somebody presses something: stand aside for a beat, since
// there is nothing behind the veil worth making a press wait for.
const VEIL_QUIET = 0.25;          // seconds
let veiled = false;
let veilCarry = 0;
let veilQuiet = 0;

function setVeiled(on) {
  veiled = on;
  veilCarry = 1 / VEILED_HZ;      // draw the very next frame, whichever way it went
  veilQuiet = 0;
}

function hushVeil() {
  if (veiled) veilQuiet = VEIL_QUIET;
}

function veilAllowsDraw(raw) {
  if (!veiled) return true;
  if (veilQuiet > 0) { veilQuiet -= raw; return false; }
  veilCarry += raw;
  const interval = hud?.isOpen('title') ? 1 / 24 : 1 / VEILED_HZ;
  if (veilCarry < interval) return false;
  veilCarry = 0;
  return true;
}

/**
 * Adaptive quality (`optimize-threejs-games`): watch real frame time and shed
 * resolution before anything that matters, then earn it back when there is room.
 * Decorative fill goes first; gameplay readability is never touched.
 */
const perf = {
  frames: 0,
  accum: 0,
  scale: 1,          // multiplier on the tier's pixel ratio
  cooldown: 0,
  good: 0,           // consecutive windows with room to spare
  enabled: true,
};

/**
 * The bloom blur steps a fixed number of texels, so its reach across the screen
 * grows as the buffer shrinks. That turned every quality adjustment into a
 * lighting change — the glow spread wider, the highlights thinned, and the
 * board read darker — when all it should have changed was sharpness. Scale the
 * radius with the buffer and the light falls in the same place at any
 * resolution.
 */
const BLOOM_RADIUS = 0.9;

function syncBloomToResolution(pr, fullPr) {
  post.params.bloomRadius = BLOOM_RADIUS * (fullPr > 0 ? pr / fullPr : 1);
}

function governPerformance(dtSeconds) {
  if (!perf.enabled || document.hidden) return;
  // A single very long frame is a stall — a tab switch, a shader compile, the
  // GC — not sustained load. Judging on those would drop quality for no reason.
  //
  // The cut-off has to sit well above any frame rate we would want to rescue.
  // At 0.05s it was 20fps, so a phone grinding along at 15fps discarded every
  // sample it took and the governor stayed silent on exactly the hardware it
  // exists for. 0.25s is four frames a second: genuinely a hitch, not load.
  if (dtSeconds > 0.25) { perf.frames = 0; perf.accum = 0; return; }
  // Veiled frames mostly skip the draw, so they say nothing about what the
  // board costs. Sampling them would look like sudden headroom and hand back
  // resolution the hardware has not earned.
  if (veiled) { perf.frames = 0; perf.accum = 0; return; }
  perf.accum += dtSeconds * 1000;
  perf.frames++;
  if (perf.cooldown > 0) perf.cooldown -= dtSeconds;
  if (perf.frames < 60) return;

  const avg = perf.accum / perf.frames;
  perf.frames = 0;
  perf.accum = 0;
  if (perf.cooldown > 0) return;

  const cap = MAX_PIXEL_RATIO[settings.quality] ?? 1.7;
  let next = perf.scale;
  // A phone rendering at its native ratio will sit above 19ms almost by
  // definition, and shedding resolution to chase 52fps would quietly undo the
  // sharpness the tier was chosen for. This is turn-based chess: a steady 40 is
  // worth more than a soft 60, so touch devices are judged far more leniently
  // and keep a higher floor.
  const shedAbove = touchDevice ? 26 : 19;      // ms — below ~38fps, or ~52 on desktop
  const restoreBelow = touchDevice ? 17 : 12;
  const floor = touchDevice ? 0.85 : 0.7;
  if (avg > shedAbove && perf.scale > floor) {
    next = Math.max(floor, perf.scale - 0.15);
    perf.good = 0;
  } else if (avg < restoreBelow && perf.scale < 1) {
    // One quiet window is not proof of headroom: the board idles between moves
    // and works hard during them, so restoring on the idle half and shedding on
    // the busy half is exactly how the picture starts to pump. Ask for two.
    if (++perf.good >= 2) next = Math.min(1, perf.scale + 0.15);
  } else {
    perf.good = 0;
  }

  if (next !== perf.scale) {
    perf.scale = next;
    perf.good = 0;
    const full = Math.max(0.6, Math.min(window.devicePixelRatio, cap));
    const pr = Math.max(0.6, Math.min(window.devicePixelRatio, cap) * perf.scale);
    renderer.setPixelRatio(pr);
    syncBloomToResolution(pr, full);
    post.setSize(window.innerWidth, window.innerHeight, pr);
    arena.setPixelRatio(pr);
    vfx.setPixelRatio(pr);
    perf.cooldown = 1.2;      // let it settle before judging again
  }
}

// ── runtime state ─────────────────────────────────────────────────
const state = {
  game: null,
  rigs: new Map(),       // square index -> PieceRig
  playerSide: 0,
  level: 3,
  busy: false,
  started: false,
  over: false,
  selected: -1,
  legalFromSelected: [],
  allLegal: [],
  sanList: [],
  undoStack: [],
  kills: 0,
  losses: 0,
  souls: [0, 0],
  nextId: 1,
  lastMove: null,
  hintMove: null,
  autopilot: false,
  cursor: -1,
  usingKeyboard: false,
  /** The king currently braced against a check, so the brace can be dropped. */
  guarding: null,
  /** Versus session, or null when playing the choir. */
  vs: null,
  /** The versus game on this board (0: none yet), and the plies it has seen of it. */
  round: 0,
  played: [],
  /** A versus board is being set up. */
  opening: false,
};

let causeway, renderer, scene, camera, rig, arena, factory, vfx, post, hud, music;
let textures = {}, plates = {};
let worker = null, workerReq = 0, workerPending = null;
let timeScale = 1, hitstopTimer = 0, lastRaw = 1 / 60;

/** Wall clock for the render loop. THREE.Clock is deprecated in r185. */
const clock = {
  elapsedTime: 0,
  _last: 0,
  start() { this._last = performance.now() / 1000; },
  getDelta() {
    const now = performance.now() / 1000;
    const d = now - this._last;
    this._last = now;
    return d;
  },
};
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const lastPointer = { x: 0, y: 0 };
const _w = new THREE.Vector3();
const _w2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pan = new THREE.Vector3();

/**
 * Where a world point sits across the stereo field, from where the player is
 * actually looking.
 *
 * Every voice slot has had a StereoPanner and `play()` has accepted `{pan}`
 * since the bank was written, and not one of the forty-odd call sites ever
 * passed one — an eight-by-eight board under an orbiting camera came out of the
 * middle of the head. Taken from the projected position rather than from world
 * X, so it stays correct when the board is turned around.
 *
 * Capped well inside hard-panned: a footfall on the a-file should sit to the
 * left, not arrive in one ear.
 */
const PAN_LIMIT = 0.62;
/**
 * Widen before clamping. The board only occupies the middle of a wide window and
 * the far rank is foreshortened into a narrow band, so raw projected X put a
 * kill on the a-file at 0.18 — technically to the left, inaudibly so. This puts
 * the back corners near 0.45 and the near corners on the stop.
 */
const PAN_SPREAD = 1.7;
function panOf(worldPos) {
  _pan.copy(worldPos).project(camera);
  return Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, _pan.x * PAN_SPREAD * PAN_LIMIT));
}

// ── boot ──────────────────────────────────────────────────────────
init().catch((err) => {
  console.error(err);
  const what = document.getElementById('bootWhat');
  if (what) {
    what.textContent = `the causeway would not wake — ${err.message}`;
    what.style.color = '#c11d2b';
  }
});

async function init() {
  hud = new HUD({
    start: onStart,
    restart: onRestart,
    toTitle: onToTitle,
    undo: onUndo,
    hint: onHint,
    resign: onResign,
    flip: () => rig?.flip(),
    topDown: () => {
      const on = rig?.toggleTopDown();
      hud.whisper(on ? 'the causeway seen from above' : 'back down among them', 1.6);
      return on;
    },
    fullscreen: onFullscreen,
    veil: setVeiled,
    resumeGame: onResumeGame,
    unhost: dropVersus,
    forgetGame: () => { forgetSession(); hud.vsStatus('Closed. The causeway keeps no record of it.'); },
    claim: onClaim,
    welcomeDone: () => scheduleOpeningNudge(),
    cursorMove: moveCursor,
    cursorConfirm: confirmCursor,
    cursorCancel: cancelCursor,
    hasSelection: () => state.selected >= 0,
    toggleMute: toggleMute,
    setting: onSetting,
    sound: (n) => SFX.ready && SFX.play(n),
    host: onHost,
    joinRoom: onJoinRoom,
    refreshRooms: onRefreshRooms,
  });

  hud.progress(0.02, 'raising the renderer');
  buildRenderer();

  hud.progress(0.06, 'quarrying the flagstones');
  await loadTextures();

  hud.progress(0.72, 'setting the causeway');
  arena = new Arena(scene, textures, { quality: settings.quality });
  arena.setPixelRatio(renderer.getPixelRatio());

  factory = new PieceFactory(scene, { quality: settings.quality });

  vfx = new VFX(scene, plates, {
    quality: settings.quality,
    gore: settings.gore,
    onStain: (worldPos, amount, color) => {
      arena.stainWorld(worldPos.x, worldPos.z, amount, color, Math.random());
    },
  });
  vfx.setPixelRatio(renderer.getPixelRatio());

  hud.progress(0.86, 'lighting the sconces');
  post = new PostFX(renderer, scene, camera, { quality: settings.quality });
  causeway = new Causeway({ renderer, scene, arena, factory, post, settings });
  post.params.bloomRadius = BLOOM_RADIUS;
  post.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());

  music = new MusicDirector();
  music.setVolume(settings.music);

  hud.progress(0.94, 'seating the dead');
  state.game = Chess.createGame();
  rebuildRigs();

  bindInput();
  bindFullscreen();
  bindViewport();
  // Capture, so this lands before whatever the press is actually for.
  for (const ev of ['pointerdown', 'keydown']) {
    window.addEventListener(ev, hushVeil, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', onVisibility);
  // Nothing is sent when the page goes away. This used to concede the game,
  // which meant a refresh — or on a phone, merely switching apps, since
  // pagehide fires for a recoverable bfcache freeze too — handed the win to the
  // opponent with no way back. Silence is now simply absence: the heartbeat
  // lapses on its own, and the seat is waiting whenever its player returns.

  // Whoever opens a causeway while this list is up belongs on it.
  setInterval(() => {
    if (hud.isOpen('title') && hud.mode === 'versus' && !state.vs && !document.hidden) onRefreshRooms();
  }, 5000);

  // A seat left standing from a previous visit. Offered, never taken
  // automatically — coming back should be a decision.
  hud.showResume(savedSession());

  installReviewApi();

  // Three compiles a material's program the first time something wearing it is
  // drawn, so frame one pays for every program in the scene at once. The dead
  // are already seated by now, which makes that frame the heaviest the game
  // will ever draw — and it lands exactly as the title screen becomes
  // clickable. Do it here instead, while the loading bar is still honest about
  // waiting, and let the driver link them in parallel where it can.
  hud.progress(0.97, 'lighting the shaders');
  try {
    await renderer.compileAsync(scene, camera);
  } catch {
    // Not worth failing a boot over: the first frame will compile them anyway.
  }

  hud.progress(1, 'the bell is cracked but it will do');
  await new Promise((r) => setTimeout(r, 260));
  hud.bootDone();

  clock.start();
  renderer.setAnimationLoop(frame);
}

/**
 * Deterministic review surface (`test-playable-web-games`). Lets a reviewer jump
 * straight to a boss phase, a promotion, or a bloodbath without playing there.
 */
function installReviewApi() {
  const VF = {
    usePost: true,
    THREE, Chess, SFX,
    get renderer() { return renderer; },
    get scene() { return scene; },
    get camera() { return camera; },
    get arena() { return arena; },
    get factory() { return factory; },
    get vfx() { return vfx; },
    get post() { return post; },
    get cam() { return rig; },
    get hud() { return hud; },
    get music() { return music; },
    state, settings,

    /** Jump to any position. Rebuilds the board instantly. */
    setFen(fen) {
      state.game = Chess.fromFEN(fen);
      state.sanList.length = 0;
      state.undoStack.length = 0;
      state.kills = 0; state.losses = 0; state.souls = [0, 0];
      hud.resetLedgers();
      state.lastMove = null;
      state.over = false;
      state.busy = false;
      state.started = true;
      deselect();
      rebuildRigs();
      hud.setMoveList(state.sanList);
      hud.setTurn(state.game.turn, false);
      refreshLegal();
      updateMusic();
      return Chess.toFEN(state.game);
    },

    /** Play a move by UCI or SAN and await the full presentation. */
    async play(notation, { suspendAI = false } = {}) {
      const m = Chess.moveFromUci(state.game, notation) || Chess.moveFromSan(state.game, notation);
      if (!m) throw new Error(`illegal or unparsable move: ${notation}`);
      if (suspendAI) state.autopilot = true;
      try { await takeTurn(m); } finally { if (suspendAI) state.autopilot = false; }
      return Chess.toFEN(state.game);
    },

    /**
     * Random legal play for N plies — a cheap way to generate carnage.
     * Suspends the opponent so the review driver and the search worker cannot
     * both try to move the same side.
     */
    async autoplay(plies = 10, { captureBias = 6 } = {}) {
      state.autopilot = true;
      try {
        for (let i = 0; i < plies; i++) {
          if (state.over) break;
          const moves = Chess.legalMoves(state.game);
          if (!moves.length) break;
          let best = moves[0], bs = -Infinity;
          for (const m of moves) {
            const s = Math.random() + (m.captured ? captureBias : 0) + (m.promotion ? 4 : 0);
            if (s > bs) { bs = s; best = m; }
          }
          await takeTurn(best);
        }
      } finally {
        state.autopilot = false;
      }
      return Chess.toFEN(state.game);
    },

    /**
     * Stop the render loop so a screenshot cannot advance time. Activating a
     * background tab resumes rAF, which silently ran animations to completion
     * and made every frozen-pose review wrong until this existed.
     */
    freeze() { renderer.setAnimationLoop(null); return true; },
    unfreeze() { clock.start(); renderer.setAnimationLoop(frame); return true; },

    /** Freeze at an exact normalised point in the piece's current animation. */
    poseAt(fraction = 0.5, frames = 240) {
      renderer.setAnimationLoop(null);
      const target = Math.round(frames * fraction);
      for (let i = 0; i < target; i++) stepFrame(1 / 60);
      return target;
    },

    setPlayerSide(side) { state.playerSide = side; rig.faceSide(side); },
    setLevel(n) { state.level = n; },
    frameStep(seconds = 1 / 60) { stepFrame(seconds); },
    /**
     * Drive N frames by hand when rAF is throttled (background tab / headless QA).
     * Runs synchronously — background timers are clamped to ~1s and would stall.
     */
    pump(frames = 60, seconds = 1 / 60) {
      for (let i = 0; i < frames; i++) stepFrame(seconds);
      return frames;
    },

    /** Load and run the quality audit. Lazy so it never ships in the hot path. */
    async audit(opts) {
      const { runAudit } = await import('./dev/audit.js');
      const r = await runAudit(VF, opts);
      window.__audit = r;
      return r;
    },

    /** The same, for the ears. Plays every cue and measures what came out. */
    async auditAudio(opts) {
      const { runAudioAudit } = await import('./dev/audioAudit.js');
      const r = await runAudioAudit(SFX, opts);
      window.__audioAudit = r;
      return r;
    },

    stats() {
      const info = renderer.info;
      return {
        fps: Math.round(1 / Math.max(0.001, lastRaw)),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        programs: info.programs?.length ?? 0,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        rigs: factory.rigs.size,
        corpses: factory.corpses.length,
        bloodStains: arena.blood.count,
        turn: state.game ? (state.game.turn === 0 ? 'oathbound' : 'tollveil') : null,
        fen: state.game ? Chess.toFEN(state.game) : null,
        over: state.over,
      };
    },
  };
  window.VF = VF;
}

function buildRenderer() {
  const canvas = document.getElementById('stage');
  renderer = new THREE.WebGLRenderer({
    canvas,
    // No MSAA on the default framebuffer: the scene is drawn into the post
    // chain's own targets, and all this context ever receives is the final
    // full-screen composite. Multisampling that costs a second set of buffers
    // and the resolve bandwidth to go with it, and antialiases nothing.
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  // A 2x buffer on a wide display is over 5 megapixels, and the post chain
  // touches every one of them several times. 1.7 is indistinguishable here.
  // Honour the chosen tier rather than always opening at the ceiling.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO[settings.quality] ?? 1.7));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.20;
  // The tier decides, in the same terms applyQuality uses. No opening tier is
  // LOW today, so this reads as `true` either way — but shadows and the shaders
  // built around them must never be settled in two places that can disagree.
  renderer.shadowMap.enabled = settings.quality !== 'low';
  renderer.shadowMap.type = THREE.PCFShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111319);
  scene.fog = new THREE.FogExp2(0x15171e, 0.0215);

  camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 200);
  camera.position.set(0, 9, 12);

  rig = new CameraRig(camera, canvas, { shake: settings.shake });
  rig.faceSide(0, { instant: true });
  rig.fitToAspect(window.innerWidth / window.innerHeight, { instant: true });

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    hud.banner('THE LIGHT FAILED', 'reload the causeway', 6);
  });
}

async function loadTextures() {
  const loader = new THREE.TextureLoader();
  const jobs = [];
  const push = (key, url, into, opts = {}) => {
    jobs.push({ key, url, into, opts });
  };

  for (const [key, url] of Object.entries(TEXTURE)) push(key, url, 'world');
  for (const [key, url] of Object.entries(VFX_SHEET)) push(key, url, 'vfx');

  let done = 0;
  const total = jobs.length;
  const pieceTex = {};

  await Promise.all(jobs.map(({ key, url, into }) => new Promise((resolve) => {
    loader.load(url, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      if (into === 'piece' || into === 'shadow') {
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        const id = key.replace('__shadow', '');
        pieceTex[id] = pieceTex[id] || {};
        pieceTex[id][into === 'piece' ? 'map' : 'shadow'] = tex;
      } else if (into === 'vfx') {
        plates[key] = tex;
      } else {
        textures[key] = tex;
      }
      done++;
      hud.progress(0.06 + (done / total) * 0.64, `hauling ${key.replace(/_/g, ' ')}`);
      resolve();
    }, undefined, () => {
      done++;
      console.warn(`[bbg] missing asset: ${url}`);
      resolve();
    });
  })));

  Object.assign(textures, pieceTex);
}

// ── board <-> rigs ────────────────────────────────────────────────
function squareAt(worldPos) {
  const f = Math.round(worldPos.x / TILE + 3.5);
  const r = Math.round(3.5 - worldPos.z / TILE);
  if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
  return (r << 3) | f;
}

function rebuildRigs() {
  state.guarding = null;
  factory.clear();
  state.rigs.clear();
  for (let i = 0; i < 64; i++) {
    const p = state.game.board[i];
    if (!p) continue;
    const r = factory.create(p.color, p.type, i, state.nextId++);
    state.rigs.set(i, r);
  }
}

function kingRig(side) {
  for (const r of state.rigs.values()) if (r.type === KING && r.side === side) return r;
  return null;
}

function worldOfSquare(sq, out = _w) {
  tileToWorld(sq, out);
  return out;
}

// ── settings ──────────────────────────────────────────────────────
function onSetting(key, value) {
  settings[key] = value;
  switch (key) {
    case 'gore':
      vfx.setGore(value);
      if (value === 0) arena.clearBlood();
      break;
    case 'quality':
      applyQuality(value);
      break;
    case 'shake':
      rig.setShakeEnabled(value);
      break;
    case 'volume':
      SFX.setMasterVolume(value);
      break;
    case 'music':
      music.setVolume(value);
      break;
  }
}

/**
 * How hard the screen itself should react to a killing.
 *
 * The Rites have always offered a GORE control, but it only ever governed the
 * decals, the bodies and the sound. The full-screen arterial wash fired at full
 * strength whatever it was set to — and that is the one part of the effect you
 * cannot look away from, because it grades the whole picture: the image mixes
 * toward a dark red and the vignette closes in, so a capture reads as the
 * lighting changing rather than as a hit landing.
 */
function goreOnScreen() {
  return settings.gore >= 2 ? 1 : settings.gore === 1 ? 0.5 : 0;
}

function applyQuality(q) {
  perf.scale = 1;
  perf.good = 0;
  perf.cooldown = 1.5;
  const pr = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO[q] ?? 1.7);
  renderer.setPixelRatio(pr);
  post.params.bloomRadius = BLOOM_RADIUS;      // full scale: the authored look
  const shadows = q !== 'low';
  const shadowsChanged = renderer.shadowMap.enabled !== shadows;
  renderer.shadowMap.enabled = shadows;
  post.setQuality(q);
  if (causeway) causeway.mist.visible = q !== 'low';
  post.setSize(window.innerWidth, window.innerHeight, pr);
  arena.setPixelRatio(pr);
  vfx.setPixelRatio(pr);
  const S = q === 'high' ? 2048 : q === 'medium' ? 1024 : 512;
  arena.keyLight.shadow.mapSize.set(S, S);
  if (arena.keyLight.shadow.map) {
    arena.keyLight.shadow.map.dispose();
    arena.keyLight.shadow.map = null;
  }
  if (shadowsChanged) relightScene();
}

/**
 * Rebuild every shader after shadows have been switched on or off.
 *
 * three bakes shadow support into the program it compiles for each material, so
 * flipping `shadowMap.enabled` leaves all of them compiled for a world that no
 * longer exists. Worse, in the direction that matters the map they still sample
 * has just been disposed, and an unbound depth sampler reads as nought — which
 * is to say, as fully in shadow. That is what choosing LOW did: a black
 * causeway with nothing on it but the rank badges, which are unlit and never
 * sampled a shadow in the first place.
 *
 * The compile is held off the visible frame. Thirty-seven programs, and the
 * creature shaders are not small; on a cold driver cache that is long enough to
 * freeze the tab outright, which is how it was found. compileAsync links them
 * against the parallel-compile extension where there is one, and the board
 * holds its last frame — behind the open settings sheet — until they are ready.
 */
let relighting = 0;
async function relightScene() {
  scene.traverse((o) => {
    for (const m of [].concat(o.material || [])) if (m) m.needsUpdate = true;
    if (o.customDepthMaterial) o.customDepthMaterial.needsUpdate = true;
    if (o.customDistanceMaterial) o.customDistanceMaterial.needsUpdate = true;
  });
  relighting++;
  try {
    // Nothing here is worth a frozen game. A compile that never comes back gets
    // drawn over anyway — the worst that costs is the hitch this was avoiding.
    await Promise.race([
      renderer.compileAsync(scene, camera),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  } catch {
    // A driver without parallel compile still compiles, just on the next draw.
  } finally {
    relighting--;
  }
}

function toggleMute() {
  settings.muted = !settings.muted;
  SFX.setMuted(settings.muted);
  music.setMuted(settings.muted);
  hud.whisper(settings.muted ? 'the causeway goes quiet' : 'the bells return', 1.4);
}

// ── game flow ─────────────────────────────────────────────────────
/** Nothing about audio may prevent a game from starting. */
function withTimeout(promise, ms, label) {
  return Promise.race([
    Promise.resolve(promise).catch((err) => {
      console.warn(`[bbg] ${label} failed: ${err?.message ?? err}`);
    }),
    new Promise((r) => setTimeout(() => r('timeout'), ms)),
  ]);
}

async function onStart(side, level) {
  if (state.vs) dropVersus();      // a causeway was still waiting for somebody
  state.playerSide = side;
  state.level = level;
  await withTimeout(SFX.init(), 1500, 'audio init');
  SFX.setMasterVolume(settings.volume);
  await withTimeout(music.unlock(), 1500, 'score unlock');
  // The welcome runs over the board rather than in front of the title, so the
  // player can already see what is being described. The game is set up either
  // way — dismissing it drops them straight into a live position.
  hud.maybeWelcome();
  startGame();
}

function startGame() {
  state.game = Chess.createGame();
  state.sanList.length = 0;
  state.played.length = 0;
  state.undoStack.length = 0;
  state.kills = 0; state.losses = 0;
  state.souls = [0, 0];
  state.selected = -1;
  state.over = false;
  state.busy = false;
  state.lastMove = null;
  state.started = true;
  state.cursor = -1;
  state.usingKeyboard = false;
  arena.setHoverSquare(-1);

  arena.clearBlood();
  arena.clearTileStates(false);
  vfx.clear();
  rebuildRigs();
  hud.resetLedgers();
  hud.clearBanner();
  hud.setTurn(state.game.turn, false);
  rig.faceSide(state.playerSide);

  ensureWorker();
  updateMusic();
  SFX.play('board_ignite');
  SFX.play('check_toll', { volume: 0.5, delay: 0.15 });
  hud.whisper('the bell is struck. it does not ring.', 3);

  beginCoaching();
  scheduleOpeningNudge();

  refreshLegal();
  // Never in versus: the other side is a person, and level 0 is normalised to
  // 5 by the worker, so this had seat 1's own client searching White's opening
  // at full strength and then being told its move did not reach anyone.
  if (!state.vs && state.game.turn !== state.playerSide) queueAI();
}

// ── versus ────────────────────────────────────────────────────────

async function onRefreshRooms() {
  try {
    const rooms = await Versus.lobby();
    hud.setRoomList(state.vs ? [] : rooms);
  } catch (err) {
    if (err.code === 'versus-unconfigured') hud.vsStatus(versusError(err));
  }
}

function versusError(err) {
  return {
    'versus-unconfigured': 'Versus is not configured on this deployment yet.',
    'no-room': 'No causeway with that code.',
    'room-full': 'That causeway already has two.',
    'bad-pass': 'Wrong password.',
    'bad-name': 'Letters and digits only for the name, please.',
  }[err.code] || 'The causeway cannot be reached. Look at your connection, then try again.';
}

/** Step out of whatever match or waiting room this page is in. */
function dropVersus() {
  state.vs?.leave();
  state.vs = null;
  state.round = 0;
  hud.setOpponent(null);
  hud.showRoomCode(null);
  hud.vsStatus('');
  drawTabTitle();
}

/** One way in at a time: a second press while the first is asking does nothing. */
let entering = false;
async function enterVersus(words, way) {
  if (entering) return;
  entering = true;
  dropVersus();
  hud.vsStatus(words);
  const net = new Versus();
  try {
    await way(net);
    bindVersus(net);
  } catch (err) {
    hud.vsStatus(versusError(err));
    throw err;
  } finally { entering = false; }
}

function onHost(playerName) {
  enterVersus('Opening a causeway…', (net) => net.create(playerName))
    .then(() => SFX.play('check_toll', { volume: 0.6 }), () => { /* said already */ });
}

function onJoinRoom(code, playerName) {
  if (!/^[A-Z2-9]{4}$/.test(code || '')) { hud.vsStatus('That is not a four-character code.'); return; }
  enterVersus(`Answering ${code}…`, (net) => net.join(code, playerName)).catch(() => { /* said already */ });
}

/**
 * Take a seat back after being away. The credential in storage is only a
 * claim to a seat — whether the game is still there, and what it looks like,
 * is entirely the server's answer.
 */
function onResumeGame() {
  const saved = savedSession();
  hud.showResume(null);
  if (!saved) return;
  enterVersus('Taking the seat back…', (net) => net.resume(saved.roomId, saved.token)).catch((err) => {
    // Only a room that is gone is forgotten. Without a network, the seat still stands.
    if (err.code === 'no-room' || err.code === 'bad-token') {
      forgetSession();
      hud.vsStatus('That causeway has closed.');
    } else hud.showResume(saved);
  });
}

async function onClaim() {
  const net = state.vs;
  if (!net) return;
  const won = await net.claim();
  if (state.vs !== net) return;
  hud.whisper(won ? 'the causeway is yours. nobody contested it.' : 'they are here after all.', 3);
}

function versusEpitaph(reason, won) {
  if (reason === 'claimed') {
    return won
      ? 'They did not come back. The bell counts a silence as an answer, which is the whole trouble with it.'
      : 'The causeway closed while you were gone. It does not wait, and it never has.';
  }
  if (reason === 'stalled') {
    return won
      ? 'They stood there long enough that the causeway called it. Nothing was decided. It rarely is.'
      : 'You stood too long. The stone gets impatient before the dead do.';
  }
  if (reason === 'abandoned') {
    return won
      ? 'They walked off the causeway. The silence is yours by default, which is the least satisfying way to hold it.'
      : 'You set the bell down and walked into the ash. The causeway does not mind. It has all the time there is.';
  }
  return 'Two living hands settled it. That is rarer here than you would think.';
}

function bindVersus(net) {
  state.vs = net;
  const mine = (f) => (e) => { if (state.vs === net) f(e.detail); };
  net.addEventListener('change', mine(() => { void followVersus(); }));
  net.addEventListener('peer', mine(drawVersus));
  net.addEventListener('gone', mine(onVersusGone));
  void followVersus();
}

/**
 * Bring this board to where the match is.
 *
 * `state.vs` holds the match as the server knows it; this plays whatever the
 * board has not seen of it. It runs whenever either of the two may have moved
 * on. A board that is still busy — with the last blow, or because its window
 * is hidden and nothing walks — simply gets to it afterwards.
 */
async function followVersus() {
  const net = state.vs;
  if (!net || !net.state) return;
  drawVersus();
  if (state.busy || state.opening) return;
  const st = net.state;

  if (st.phase === 'waiting') return;
  if (st.round !== state.round) {
    state.opening = true;
    try { await openVersusBoard(net); } finally { state.opening = false; }
    void followVersus();
    return;
  }

  // This board was played from another list. The server's is right.
  if (!state.played.every((uci, i) => net.moves[i] === uci)) {
    startGame();
    replayVersus(net.moves);
    hud.whisper('the boards disagreed. this is how it stands.', 4);
  }

  const next = net.moves.slice(state.played.length);
  if (next.length && !state.over) {
    if (next.length > 1) replayVersus(next.slice(0, -1));
    const move = Chess.moveFromUci(state.game, next[next.length - 1]);
    if (move) await takeTurn(move, { remote: true });
    else if (!net.doubt()) hud.whisper('the other side sent something impossible', 3);
    return;
  }

  if (st.phase === 'over' && !state.over) {
    const won = st.winnerSeat === null ? null : st.winnerSeat === st.you;
    finish({
      verdict: won === null ? 'THE DUEL ENDS' : won ? 'THE BELL IS YOURS' : 'THE OATH IS BROKEN',
      reason: (st.endReason || 'ended').toUpperCase().replace(/-/g, ' '),
      won,
      epitaph: versusEpitaph(st.endReason, won),
    });
  }
  if (state.over) drawRematch();
}

/** What the screen says about the other side, and about the line to them. */
function drawVersus() {
  const net = state.vs;
  if (!net || !net.state) return;
  const st = net.state, opp = net.opponent;
  hud.setOpponent({
    name: opp ? opp.name : null, room: net.roomId, playing: st.phase === 'playing',
    alive: net.connected || net.oppAlive, connected: net.connected,
    awayFor: net.awayFor, claimable: net.claimable, offline: net.offline,
  });
  if (st.phase === 'waiting') {
    hud.showRoomCode(st.id);
    hud.vsStatus(net.offline ? 'Your line is down. The code still stands.'
      : `Waiting for someone to answer. Your side: <b>${FACTIONS[st.yourSide].name}</b>`);
  }
  if (state.over) drawRematch();
  drawTabTitle();
}

/** The foot of the end sheet: will there be another game? */
function drawRematch() {
  const net = state.vs;
  if (!net || net.state.phase !== 'over') return;
  const name = net.opponent ? net.opponent.name : 'They', [mine, theirs] = net.state.rematch;
  if (net.state.oppLeft) hud.setRematch(`${name} has left the causeway.`, false);
  else if (mine || net.asked === net.round) hud.setRematch(`Asked. Waiting for ${name} to answer…`, false);
  else if (theirs) hud.setRematch(`${name} asks for another.`, true);
  else hud.setRematch(net.oppAlive ? '' : `${name} has gone quiet.`, true);
}

/** Somebody who waits looks at another tab. This one says when it is their move. */
const TAB_TITLE = document.title;
let tabCalled = false;
function drawTabTitle() {
  const call = document.hidden && !!state.vs && state.vs.ourTurn;
  document.title = call ? '● YOUR MOVE' : TAB_TITLE;
  if (call && !tabCalled) SFX.play('check_toll', { volume: 0.5 });
  tabCalled = call;
}

function onVersusGone({ code }) {
  const taken = code === 'superseded';
  state.vs = null;
  hud.setOpponent(null);
  hud.showRoomCode(null);
  drawTabTitle();
  if (!state.round) {
    hud.vsStatus(taken ? 'This causeway is watched from another window now.' : 'The causeway has closed.');
    return;
  }
  if (!state.over) {
    finish({
      verdict: taken ? 'TAKEN UP ELSEWHERE' : 'THE CAUSEWAY CLOSED',
      reason: taken ? 'ANOTHER WINDOW' : 'NOTHING IS KEPT', won: null,
      epitaph: taken
        ? 'This oath is being kept in another window. Two of you would only get in each other’s way.'
        : 'Nobody rang for so long that the causeway folded up. It bears no grudge. It bears nothing at all.',
    });
  }
  hud.setRematch('', false);
}

/**
 * Rebuild a game that is already under way from the authoritative move list.
 *
 * Nothing is animated and nothing is presented: a player coming back expects
 * the board to already be what it is, not to watch it played out. The list is
 * the server's, so this cannot restore a position the opponent does not hold
 * too — and if the record is broken it stops at the last ply that parsed
 * rather than guessing. Goes on from whatever the board has seen already.
 */
function replayVersus(moves) {
  let applied = 0;
  for (const uci of moves) {
    const m = Chess.moveFromUci(state.game, uci);
    if (!m) break;
    if (m.captured) {
      const loser = 1 - m.color;
      if (loser === state.playerSide) state.losses++; else state.kills++;
      state.souls[1 - loser] += Chess.pieceValue(m.captured) || 1;
      hud.addGrave(loser, m.captured, state.souls[1 - loser]);
    }
    state.undoStack.push(Chess.makeMove(state.game, m));
    state.sanList.push(m.san);
    state.played.push(uci);
    state.lastMove = { from: m.from, to: m.to };
    applied++;
  }
  rebuildRigs();
  hud.setMoveList(state.sanList);
  hud.setTurn(state.game.turn, false);
  if (state.lastMove) {
    arena.clearTileStates(false);
    arena.setTileState(state.lastMove.from, 0, 0, 0, 0.5);
    arena.setTileState(state.lastMove.to, 0, 0, 0, 0.9);
  }
  refreshLegal();
  updateMusic();
  return applied;
}

/** Set the board for the game that is on. */
async function openVersusBoard(net) {
  await withTimeout(SFX.init(), 1500, 'audio init');
  SFX.setMasterVolume(settings.volume);
  await withTimeout(music.unlock(), 1500, 'score unlock');
  if (state.vs !== net) return;
  const st = net.state, again = state.round > 0;
  state.round = st.round;
  state.playerSide = st.yourSide;
  state.level = 0;
  hud.showRoomCode(null);
  hud.vsStatus('');
  hud.close('title');
  hud.close('over');
  startGame();

  if (net.returned) {
    net.returned = false;
    const n = replayVersus(net.moves);
    hud.banner('YOU ARE RETURNED',
      `${n} ${n === 1 ? 'toll' : 'tolls'} replayed · ${state.game.turn === state.playerSide ? 'your move' : 'their move'}`, 2.6);
    setTimeout(() => {
      if (state.vs === net && !state.over) hud.whisper(net.oppAlive ? 'they waited.' : 'they are not here either.', 3);
    }, 1600);
    return;
  }
  const opp = net.opponent;
  hud.whisper(again ? `you hold ${FACTIONS[st.yourSide].name} now`
    : opp ? `${opp.name} stands opposite` : 'the other side is here', 3);
}

function onRestart() {
  // In versus a restart is a rematch both sides must agree to. The sheet stays
  // up until they have.
  if (state.vs) { state.vs.rematch(); drawRematch(); return true; }
  startGame();
  return false;
}

function onToTitle() {
  state.started = false;
  state.over = true;
  music.stop();
  arena.clearTileStates(false);
  dropVersus();
  hud.showResume(savedSession());
}

let resignAsked = -Infinity;
function onResign() {
  if (!state.started || state.over) return;
  if (state.vs) {
    // Somebody else's evening ends with this one, so a slip does not count.
    if (performance.now() - resignAsked > 4000) { resignAsked = performance.now(); return 'ask'; }
    finish({
      verdict: 'THE OATH IS ABANDONED', reason: 'RESIGNED', won: false,
      epitaph: 'You set the bell down while someone was still holding the other end.',
    });
    SFX.play('defeat_wail');
    return;
  }
  finish({
    verdict: 'THE OATH IS ABANDONED',
    reason: 'RESIGNED',
    won: false,
    epitaph: 'You set the bell down and walked into the ash. The causeway does not mind. It has all the time there is.',
  });
  SFX.play('defeat_wail');
}

function refreshLegal() {
  state.allLegal = Chess.legalMoves(state.game);
}

function updateMusic() {
  if (!state.started) return;
  const g = state.game;
  const inCheck = Chess.inCheck(g, g.turn);
  let pieces = 0, queens = 0;
  for (const p of g.board) {
    if (!p) continue;
    pieces++;
    if (p.type === QUEEN) queens++;
  }
  let want;
  if (inCheck) want = 'peril';
  else if (pieces <= 12 || queens === 0) want = 'endgame';
  else if (g.fullmove <= 8) want = 'opening';
  else want = 'midgame';
  // A check arrives all at once and leaves slowly. Coming out of peril on the
  // same 2.6s fade it went in on makes a one-move check sound like a mistake in
  // the score; letting it recede takes the edge off without losing the moment.
  music.play(want, { fade: want === 'peril' ? 1.3 : music.state === 'peril' ? 4.0 : 2.6 });
}

// ── first-game coaching ───────────────────────────────────────────
/**
 * A handful of one-line prompts during the very first game, each fired once and
 * never again. They ride the existing whisper, so nothing is blocked and
 * nothing has to be dismissed — a player who already knows chess will simply
 * read four short lines over the course of a game and never see them again.
 */
const COACH_KEY = 'bbg:coached';
const coach = { on: false, done: new Set() };

function beginCoaching() {
  try { coach.on = localStorage.getItem(COACH_KEY) !== '1'; }
  catch { coach.on = false; }
  coach.done.clear();
}

function coachOnce(id, text, seconds = 3.4) {
  if (!coach.on || coach.done.has(id)) return;
  coach.done.add(id);
  hud.whisper(text, seconds);
  // Four lines is the whole of it; after that the player is on their own.
  if (coach.done.size >= 4) endCoaching();
}

/**
 * The opening nudge waits for the welcome sheet, if there is one. Scheduling it
 * from startGame alone fired it behind the modal, where nobody saw it.
 */
function scheduleOpeningNudge() {
  if (!coach.on) return;
  clearTimeout(coach.openTimer);
  coach.openTimer = setTimeout(() => {
    if (hud.isOpen('welcome')) return;              // rescheduled on dismissal
    if (!state.started || state.over) return;
    if (state.selected >= 0 || state.sanList.length) return;
    if (state.game.turn !== state.playerSide) return;
    coachOnce('open', touchDevice ? 'tap one of your dead to begin' : 'choose one of your dead to begin');
  }, 3400);
}

function endCoaching() {
  coach.on = false;
  try { localStorage.setItem(COACH_KEY, '1'); } catch { /* private mode */ }
}

// ── fullscreen ────────────────────────────────────────────────────

/**
 * Toggle fullscreen. Only ever reached from a click or a keypress, which is the
 * gesture the browser demands; a refusal is reported to the player rather than
 * failing silently, because from their side the button simply did nothing.
 */
async function onFullscreen() {
  const going = !Viewport.isActive();
  const ok = await Viewport.toggle(document.documentElement);
  if (!ok) {
    hud.whisper(going ? 'this browser will not yield the screen' : 'the screen will not be given back', 2.2);
    return;
  }
  Viewport.rememberPreference(going);
  // Portrait plays fine, so a refusal here costs nothing and is not reported.
  if (going && matchMedia('(pointer:coarse)').matches) Viewport.lockLandscape();
  else if (!going) Viewport.unlockOrientation();
}

function bindFullscreen() {
  hud.setFullscreenAvailable(Viewport.supported());
  hud.setFullscreen(Viewport.isActive());
  // Escape and F11 leave fullscreen without going through our button, so the
  // button's state has to follow the document rather than our own last action.
  Viewport.onChange(() => {
    hud.setFullscreen(Viewport.isActive());
    // Safari reports the new window size a beat after the event.
    requestAnimationFrame(onResize);
    setTimeout(onResize, 120);
  });
}

// ── input ─────────────────────────────────────────────────────────

// A finger that travels further than this was aiming the camera rather than
// choosing a square. Must match TOUCH_ORBIT_SLOP in camera.js: a tap is
// accepted at or under it, an orbit engages strictly past it.
const TAP_SLOP_PX = 12;
// Only to reject a finger left resting on the glass. A deliberate, stationary
// tap can be slow, and swallowing it would feel like a dropped input.
const TAP_HOLD_MS = 1500;

function aimPointer(x, y) {
  pointer.x = (x / window.innerWidth) * 2 - 1;
  pointer.y = -(y / window.innerHeight) * 2 + 1;
  lastPointer.x = x;
  lastPointer.y = y;
}

function bindInput() {
  const canvas = renderer.domElement;
  canvas.addEventListener('pointermove', (e) => {
    aimPointer(e.clientX, e.clientY);
    state.usingKeyboard = false;
  });

  // A mouse has already aimed via pointermove, so it can act on press — that is
  // what makes clicking feel immediate. A finger has not moved anything yet, so
  // it must aim from the event itself, and it must wait for release to find out
  // whether this was a tap or the start of an orbit drag.
  let tap = null;
  let fingers = 0;

  const down = new Set();             // live touch ids, so a lift can never be missed

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      down.add(e.pointerId);
      tap = down.size === 1
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() }
        : null;                       // a second finger means camera, never select
      return;
    }
    if (e.button !== 0) return;
    if (hud.anyOverlayOpen) return;
    aimPointer(e.clientX, e.clientY);
    onClick();
  });

  const endTouch = (e, cancelled) => {
    if (e.pointerType !== 'touch') return;
    down.delete(e.pointerId);
    if (!tap || e.pointerId !== tap.id) { tap = null; return; }
    const t = tap;
    tap = null;
    if (cancelled || hud.anyOverlayOpen) return;
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > TAP_SLOP_PX) return;
    if (performance.now() - t.t > TAP_HOLD_MS) return;
    state.usingKeyboard = false;
    // Aim at where the finger LANDED, not where it left. Within the slop those
    // differ by up to 12px, which near a square's edge is a different square.
    aimPointer(t.x, t.y);
    onClick();
  };
  // On window, not the canvas: a finger that lands on the board and lifts over
  // the HUD never delivers pointerup to the canvas, and the id would stay in
  // the live set forever — every later tap would look like a second finger and
  // be discarded for the rest of the session.
  window.addEventListener('pointerup', (e) => endTouch(e, false));
  window.addEventListener('pointercancel', (e) => endTouch(e, true));
}

/**
 * Pick a square from the pointer.
 *
 * Bodies are tall, so from a low camera a piece standing in front of a square
 * will swallow the ray meant for the square behind it. When a piece is selected
 * we therefore prefer whichever candidate is actually a legal destination.
 */
function pickSquare() {
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(factory.hitboxes, false);
  let pieceSq = -1;
  if (hits.length) {
    const r = hits[0].object.userData.rig;
    if (r && r.alive) pieceSq = r.square;
  }
  const tileHit = raycaster.intersectObject(arena.tiles, false);
  const tileSq = tileHit.length ? tileHit[0].instanceId : -1;

  if (pieceSq >= 0 && tileSq >= 0 && pieceSq !== tileSq && state.selected >= 0) {
    const pieceLegal = state.legalFromSelected.some((m) => m.to === pieceSq);
    const tileLegal = state.legalFromSelected.some((m) => m.to === tileSq);
    if (tileLegal && !pieceLegal) return tileSq;
  }
  if (pieceSq >= 0) return pieceSq;
  return tileSq;
}

function onClick() {
  if (!state.started || state.over || state.busy) return;
  if (state.game.turn !== state.playerSide) return;
  const sq = pickSquare();
  if (sq < 0) { deselect(); return; }
  state.usingKeyboard = false;
  state.cursor = sq;
  actOnSquare(sq);
}

function actOnSquare(sq) {
  if (sq < 0) { deselect(); return; }

  if (state.selected >= 0) {
    const move = state.legalFromSelected.find((m) => m.to === sq);
    if (move) {
      const chosen = move.promotion ? null : move;
      deselect();
      if (chosen) { void takeTurn(chosen); }
      else { void promoteThenMove(sq); }
      return;
    }
  }

  const piece = state.game.board[sq];
  if (piece && piece.color === state.playerSide) {
    select(sq);
  } else if (state.selected >= 0) {
    SFX.play('illegal_move');
    const r = state.rigs.get(state.selected);
    if (r) r.flinch(0.4);
    deselect();
  }
}

async function promoteThenMove(toSquare) {
  const opts = state.allLegal.filter((m) => m.to === toSquare && m.promotion && state.rigs.get(m.from));
  const type = await hud.askPromotion(state.playerSide);
  const move = opts.find((m) => m.promotion === type) || opts[0];
  if (move) void takeTurn(move);
}

function select(sq) {
  state.selected = sq;
  state.legalFromSelected = state.allLegal.filter((m) => m.from === sq);
  arena.clearTileStates(true);
  arena.setTileState(sq, 1, 0, 0, lastMoveWeight(sq));
  if (settings.hints) {
    for (const m of state.legalFromSelected) {
      const isCapture = !!m.captured;
      arena.setTileState(m.to, 0, isCapture ? 0 : 1, isCapture ? 1 : 0, lastMoveWeight(m.to));
    }
  }
  for (const r of state.rigs.values()) r.setSelected(false);
  const r = state.rigs.get(sq);
  if (r) { r.setSelected(true); SFX.play('piece_lift', { rate: 0.92 + Math.random() * 0.16 }); }

  if (state.legalFromSelected.length) coachOnce('selected', 'the lit stones are where it may go');
  else coachOnce('barren', 'that one has nowhere to go');
}

function deselect() {
  state.selected = -1;
  state.legalFromSelected = [];
  arena.clearTileStates(true);
  for (const r of state.rigs.values()) r.setSelected(false);
}

function lastMoveWeight(sq) {
  const lm = state.lastMove;
  if (!lm) return 0;
  return sq === lm.from ? 0.5 : sq === lm.to ? 0.9 : 0;
}

// ── turns ─────────────────────────────────────────────────────────
async function takeTurn(move, { remote = false } = {}) {
  if (state.busy || state.over) return;
  state.busy = true;
  hud.clearBanner();
  state.hintMove = null;

  // Said first, so the other side hears it while the body is still walking.
  if (state.vs && !remote) state.vs.play(move.uci);

  const { game } = state;
  try {
    await playMove(move);
  } finally {
    if (state.game === game) state.busy = false;
  }
  if (state.game !== game) return;       // another game began meanwhile
  if (state.vs) void followVersus();     // whatever came in while this was busy
  if (state.over) return;
  refreshLegal();
  updateMusic();
  hud.setTurn(state.game.turn, !state.vs && state.game.turn !== state.playerSide);
  if (!state.vs && state.game.turn !== state.playerSide) queueAI();
}

/**
 * Applies the move to the authoritative simulation immediately, then plays the
 * presentation. Nothing downstream may derive a gameplay outcome from a visual.
 */
async function playMove(move) {
  const mover = state.rigs.get(move.from);
  const victimSquare = move.captured ? (move.capturedSquare ?? move.to) : -1;
  const victim = victimSquare >= 0 ? state.rigs.get(victimSquare) : null;

  let rookFrom = -1, rookTo = -1, rookRig = null;
  if (move.castle) {
    const rank = move.color === 0 ? 0 : 56;
    if (move.castle === 'K') { rookFrom = rank + 7; rookTo = rank + 5; }
    else { rookFrom = rank + 0; rookTo = rank + 3; }
    rookRig = state.rigs.get(rookFrom);
  }

  const undo = Chess.makeMove(state.game, move);
  state.undoStack.push(undo);
  state.sanList.push(move.san);
  state.played.push(move.uci);
  state.lastMove = { from: move.from, to: move.to };

  state.rigs.delete(move.from);
  if (victim) state.rigs.delete(victimSquare);
  state.rigs.set(move.to, mover);
  if (rookRig) { state.rigs.delete(rookFrom); state.rigs.set(rookTo, rookRig); }

  arena.clearTileStates(false);
  arena.setTileState(move.from, 0, 0, 0, 0.5);
  arena.setTileState(move.to, 0, 0, 0, 0.9);
  hud.setMoveList(state.sanList);

  if (!mover) return;   // defensive: desync would be a bug, not a crash

  if (victim) await presentKill(mover, victim, move);
  else await presentTravel(mover, move);

  if (rookRig) await presentCastle(rookRig, rookTo);
  if (move.promotion) await presentPromotion(mover, move);

  await presentAftermath(move);
}

function gaitVolume(rig) { return 0.5 + rig.def.weight * 0.5; }

/**
 * What a body's mass does to the SOUND of it moving, rather than to the volume.
 *
 * Weight used to reach the audio as a gain and nothing else, so the Tollveil
 * Wraith at 0.14 and the Mire Bulwark at 1.00 struck the stone with the same
 * fundamental, one of them just louder. Every cue in the bank derives its
 * frequencies from the play rate and its durations from its reciprocal, so a
 * heavier body gets a lower, longer footfall out of the machinery that is
 * already there — about a third of an octave across the roster.
 *
 * The jitter is on top, so two footfalls from the same creature still differ.
 */
/**
 * Where a working leaves the body — the hand that is going to throw it.
 *
 * Reads the same `lead` the strike poses use, so a creature that carries its
 * business in its left hand casts from its left hand.
 */
function castOrigin(rig, out) {
  const lead = rig.animator.ctx.lead;
  const bone = rig.rig.bones.get('hand' + lead)
    || rig.rig.bones.get('hand' + (lead === 'R' ? 'L' : 'R'))
    || rig.rig.bones.get('chest');
  if (bone) {
    rig.mesh.updateMatrixWorld(true);
    bone.getWorldPosition(out);
  } else {
    out.copy(rig.root.position).setY(rig.height * 0.72);
  }
  return out;
}

function gaitRate(rig) {
  return (1.14 - rig.def.weight * 0.30) * (0.94 + Math.random() * 0.12);
}

async function presentTravel(mover, move) {
  const style = mover.type;
  const leaps = style === KNIGHT;

  await mover.moveTo(move.to, {
    // a leap has two beats that matter: leaving the stone, and hitting it
    onLaunch: () => {
      SFX.play('move_gallop', { volume: 0.95, rate: 0.94 + Math.random() * 0.14, pan: panOf(mover.root.position) });
      vfx.dust(mover.root.position, 1.0);
      rig.shake(0.10);
    },
    onLand: () => {
      worldOfSquare(move.to, _w);
      SFX.play('piece_place', { volume: 1, rate: gaitRate(mover) * 0.86, pan: panOf(_w) });
      SFX.play('hitstop_thud', { volume: 0.5, delay: 0.01, pan: panOf(_w) });
      vfx.dust(_w, 1.7);
      vfx.shockwave(_w, { color: mover.faction.ember, from: 0.18, to: 1.1, duration: 0.34 });
      rig.shake(0.26);
    },
    // One per foot that actually meets stone, at the foot that met it — not at
    // the body, whose two feet are most of a tile apart on a heavy creature.
    // These now arrive several times a move rather than twice, so each one is
    // quieter; the shake that used to ride along was a fifth of a pixel and is
    // gone.
    onStep: (leg) => {
      leg.foot.getWorldPosition(_w);
      SFX.play(style === ROOK ? 'castle_stone' : 'move_slide', {
        volume: gaitVolume(mover) * 0.62,
        rate: gaitRate(mover),
        pan: panOf(_w),
      });
      if (mover.def.weight > 0.8) vfx.dust(_w, 0.42);
    },
  });

  if (!leaps) {
    SFX.play('piece_place', {
      volume: gaitVolume(mover), rate: gaitRate(mover),
      pan: panOf(worldOfSquare(move.to, _w)),
    });
    vfx.dust(worldOfSquare(move.to), 0.5 + mover.def.weight);
    if (mover.def.weight > 0.8) rig.shake(0.12);
  }
  if (move.enPassant) SFX.play('enpassant_whisper');
}

async function presentKill(attacker, victim, move) {
  const rite = KILL_RITE[move.piece];
  const faction = victim.faction;

  arena.setTileState(victim.square, 0, 0, 1, 0);
  SFX.play('piece_lift', { volume: 0.8, rate: 0.85 });
  SFX.play('chain_rattle', { volume: 0.5, delay: 0.06 });

  // Recognition. The defender turns to meet whatever is walking at it, and
  // keeps its head on it — the whole approach used to happen behind its back.
  victim.facePoint(attacker.root.position);
  victim.watch(attacker.root.position);

  let deathDone = Promise.resolve();
  let impact = Promise.resolve();
  // Resolves the moment the body is down far enough to step over, which is well
  // before it has finished settling. Waiting for the whole collapse left the
  // killer standing to attention for 656ms of measured dead air.
  let bodyDown;
  const collapsed = new Promise((r) => { bodyDown = r; });

  // A caster works from where it stands. Everything else has to walk over and
  // put a weapon on the body.
  const cast = rite.cast || null;

  // The blow itself, lifted out of the strike callback so a working can
  // resolve it when the bolt ARRIVES rather than when the hand opens.
  const resolveBlow = () => {
        // ── authoritative contact: exactly once, here ──────────────
        worldOfSquare(victim.square, _w).setY(victim.def.height * 0.52);
        _dir.copy(_w).sub(attacker.root.position).setY(0).normalize();

        causeway.strike(_w, attacker.side);
        hitstop(TIMING.hitstop * (0.7 + rite.shake));
        rig.shake(rite.shake * 1.35, _dir);
        rig.focusOn(_w, { weight: 0.55, push: 1.9, hold: 1.1 });
        // 0.34 rather than 0.55: at the old strength a heavy piece washed well
        // over half the screen arterial red for a third of a second, which on a
        // phone reads as the lights going out rather than as a blow.
        arena.pulseGore(1.1 * rite.blood * goreOnScreen());
        post.pulseBlood(Math.min(1, 0.34 * rite.blood) * goreOnScreen());

        vfx.plate(rite.vfx, _w, { duration: 0.5, from: 0.5, to: 2.6 * (0.7 + rite.shake) });
        vfx.butcher(_w, _dir, faction, rite.blood);
        arena.stainTile(victim.square, 0.8 + rite.blood * 0.7, faction.blood, Math.random());

        const pan = panOf(_w);
        SFX.play(rite.sfx, { volume: 1, pan });
        SFX.play('hitstop_thud', { volume: 0.9, pan: pan * 0.5 });
        // Two wet layers, spread out. Stacking four inside 110ms built a bright
        // plateau that read as one long hiss instead of a body coming apart.
        if (settings.gore > 0) {
          SFX.play('bone_crunch', { volume: 0.85, delay: 0.04, rate: 0.85 + Math.random() * 0.3, pan });
          SFX.play(settings.gore === 2 ? 'gore_burst' : 'blood_splat',
            { volume: 0.62, delay: 0.16, rate: 0.9 + Math.random() * 0.2, pan });
        }

        // screen-space smear where it happened
        _w2.copy(_w).project(camera);
        hud.splat(_w2.x, _w2.y, rite.blood);
        hud.deathCry(victim.def.sprite);

        // Deeper than the 0.34 the windup already opened. Setting 0.45 here RAISED
        // the score by 2.4 dB on the exact frame of the blow — the hole opened for
        // the impact closed on the impact, and stayed closed over the death cry.
        music.duck(0.24, 1.9);

        // Every creature has its own throat. The rate stays near 1: a voice is
        // built around its own formants, and shifting it far is a chipmunk.
        SFX.play('death_' + victim.def.sprite, {
          volume: 0.9, delay: 0.13, rate: 0.94 + Math.random() * 0.12, pan: pan * 0.7,
        });

        // Which way the body goes, taken from the blow that put it there rather
        // than from a coin. `_dir` runs attacker -> victim, projected onto the
        // victim's own right-hand side.
        //
        // On its own that is degenerate now: the victim turns to FACE its killer
        // during the approach, so the blow arrives down its centre line and the
        // lateral component is zero by construction — every body fell the same
        // way. So a head-on blow instead picks its side from the victim's id,
        // which is varied across the board, repeatable for a given piece, and
        // still not a coin toss.
        const f = victim._facing;
        const lateral = _dir.x * Math.cos(f) - _dir.z * Math.sin(f);
        // Hashed, not id parity: ids are handed out in board order, so parity made
        // every neighbouring piece fall the opposite way to the one beside it,
        // which is its own visible pattern.
        const h = Math.sin(victim.id * 127.1) * 43758.5453;
        const fall = Math.abs(lateral) > 0.2 ? lateral
          : (h - Math.floor(h) < 0.5 ? -0.55 : 0.55);

        // A short beat of being hit before the body gives up. TIMING.hurt, the
        // three authored `hurt` poses and PieceRig.flinch all existed and none of
        // them had ever run on a kill: the body went from struck to collapsing on
        // the same frame. Kept brief — this is a flinch, not a stagger.
        deathDone = victim.flinch(1, 0.16).then(() => victim.die({
          dir: fall,
          keepBody: settings.gore > 0,
          onCollapsed: () => {
            bodyDown();
            SFX.play('bone_settle', { volume: 0.7, rate: 0.9 + Math.random() * 0.2, pan });
            vfx.goreChunks(victim.root.position, _dir, 0.6 * rite.blood);
            arena.stainTile(victim.square, 0.5, faction.blood, Math.random());
            rig.shake(0.18);
          },
          onGone: () => {
            worldOfSquare(victim.square, _w).setY(0.3);
            SFX.play('soul_rise', { volume: 0.7, pan: panOf(_w) });
            vfx.soulRise(_w, faction.rimLight, 1);
          },
        }));

        // ledger
        const loser = victim.side;
        if (loser === state.playerSide) state.losses++; else state.kills++;
        const tollLine = loser === state.playerSide
          ? 'one of yours is taken. the ledger keeps the count.'
          : 'taken. what it was worth is added to your tally.';
        setTimeout(() => coachOnce('toll', tollLine), 1700);
        state.souls[1 - loser] += Chess.pieceValue(victim.type) || 1;
        hud.addGrave(loser, victim.type, state.souls[1 - loser]);
  };

  const strikeDone = attacker.strike(victim.square, {
    close: !cast,
    // A caster leans into the working; it does not lunge at something six
    // squares away.
    lunge: cast ? 0.14 : undefined,
    // How close is close enough, for THESE two bodies. A single constant is a
    // statement about the average creature, and the roster is not average: two
    // hounds nose to nose need most of a tile and a wretch needs a third of one,
    // so a flat 0.82 left the deepest matchups meeting already inside each other.
    // Front to front. Both bodies are facing each other by now — the defender
    // turned to meet the attacker during the approach — so what has to clear is
    // the attacker's forward reach plus the victim's, not half of the sum of two
    // bounding boxes that are mostly tail on a hound and understate a Penitent.
    // +0.24, not +0.16. `front` is the BIND extent, and a body swinging a maul
    // reaches past it — the Iron Penitent, the deepest attacker on the roster,
    // was driving 6.1 litres of itself into what it hit. Eight more centimetres
    // of standoff costs the contact gap almost nothing and keeps a blow a blow.
    range: Math.max(MELEE_RANGE, attacker.rig.front + victim.rig.front + 0.24),
    // The approach is a walk, so it gets the same per-footfall treatment.
    onStep: (leg) => {
      leg.foot.getWorldPosition(_w);
      SFX.play('move_slide', {
        volume: gaitVolume(attacker) * 0.55, rate: gaitRate(attacker), pan: panOf(_w),
      });
      if (attacker.def.weight > 0.8) vfx.dust(_w, 0.4);
    },
    // A leaping body emits no footfalls, so without these a hound bounded at its
    // victim in complete silence — the one beat this pass had made worse. Same
    // shapes presentTravel uses for the identical motion, a little quieter,
    // because this one ends in a kill rather than in a piece being set down.
    onLaunch: () => {
      SFX.play('move_gallop', { volume: 0.8, rate: 0.94 + Math.random() * 0.14, pan: panOf(attacker.root.position) });
      vfx.dust(attacker.root.position, 0.9);
      rig.shake(0.09);
    },
    onLand: () => {
      SFX.play('piece_place', { volume: 0.8, rate: gaitRate(attacker) * 0.86, pan: panOf(attacker.root.position) });
      vfx.dust(attacker.root.position, 1.3);
      rig.shake(0.2);
    },
    // Closed to melee: NOW the blow is coming. The telegraph used to fire at the
    // top of the whole sequence, which on a long capture meant it had come and
    // gone before the attacker had finished crossing the board.
    onClose: () => {
      vfx.plate('enemy-attack-telegraph', worldOfSquare(victim.square, _w).setY(0.16), {
        flat: true, duration: TIMING.windup + TIMING.strike * TIMING.contactAt,
        from: 0.9, to: 1.5, color: 0x8d1c22,
      });
      // A swing is air moving; a working is something gathering. Both are the
      // anticipation, and both are timed so the peak lands with the blow.
      //
      // Deliberately a little SHORT of it. The cue is scheduled on the audio
      // clock the instant this runs, while contact arrives on a frame boundary
      // some time later — up to a frame of quantisation, plus the bank's own
      // 12ms scheduling lookahead. Those errors are all one-signed, so a
      // crescendo asked for the exact interval always peaks after the hit. A
      // swing that peaks fractionally early reads as the weapon arriving; one
      // that peaks late reads as a second, wrong sound.
      SFX.play(cast ? 'promote_ritual' : 'capture_swing', {
        volume: cast ? 0.5 : 0.85,
        pan: panOf(_w),
        dur: Math.max(0.12, TIMING.windup + TIMING.strike * TIMING.contactAt - 0.045),
        weight: attacker.def.weight,
        rate: cast ? 1.35 : 1,
      });
      if (cast) {
        // The working gathers at the hand that will throw it.
        castOrigin(attacker, _w2);
        vfx.emberBurst(_w2, cast.color, 0.7);
        rig.focusOn(_w2, { weight: 0.3, push: 0.7, hold: TIMING.windup + 0.3 });
      }
      // Open the hole before the blow rather than after it, so the impact drops
      // into space instead of onto a wall of score.
      music.duck(0.34, TIMING.windup + 1.5);
      // Hold the killer's facing through the collapse. It used to be released
      // the instant `recover` ended and turn away while the body was still
      // falling, because an idle body rewrites its facing from a value assigned
      // once at spawn.
      attacker.facePoint(worldOfSquare(victim.square, _w2));
    },
    onContact: () => {
      if (!cast) { resolveBlow(); return; }
      // Released. The working leaves the hand here and crosses the ground on
      // its own; nothing dies until it lands.
      castOrigin(attacker, _w2);
      worldOfSquare(victim.square, _w).setY(victim.def.height * 0.55);
      const flight = vfx.bolt(cast.bolt, _w2, _w, {
        color: cast.color, speed: cast.speed, trail: 1,
      });
      SFX.play('capture_arcane', { volume: 0.5, rate: 1.22, pan: panOf(_w2) });
      vfx.emberBurst(_w2, cast.color, 1.1);
      rig.shake(0.12);
      impact = sleep(flight).then(resolveBlow);
    },
  });

  await strikeDone;
  await impact;      // a cast blow lands after the hand has already opened
  // Step over the body while the last of it is still settling, rather than
  // after. The two motions belong to the same moment and reading them in
  // sequence is what made every capture feel padded at the end.
  await Promise.race([collapsed, deathDone]);
  const claim = attacker.moveTo(move.to, {
    onStep: (leg) => {
      leg.foot.getWorldPosition(_w);
      SFX.play('move_slide', { volume: 0.42, rate: gaitRate(attacker), pan: panOf(_w) });
    },
  });
  await deathDone;
  factory.retire(victim, { keepBody: settings.gore > 0 });
  arena.setTileState(victim.square, 0, 0, 0, 0);
  await claim;
  SFX.play('piece_place', { volume: gaitVolume(attacker), rate: gaitRate(attacker), pan: panOf(worldOfSquare(move.to, _w)) });
  vfx.dust(worldOfSquare(move.to), 0.7);
  attacker.holdFacing();   // stop it snapping back to the way it faced at spawn

  // The square is claimed, so the body on it burns off.
  //
  // Two bodies cannot share a square, and laying the corpse aside is not enough
  // on its own — measured, an offset that halves one matchup makes another
  // worse, because a corpse nudged 0.34 sideways just slides into a different
  // part of whoever is standing there. So the victor stands over its kill for
  // the length of the claim, and then the causeway takes it. Corpses on squares
  // nobody wants stay as long as MAX_CORPSES allows.
  victim.fadeAway();
}

async function presentCastle(rookRig, rookTo) {
  SFX.play('castle_stone', { volume: 0.95 });
  rig.shake(0.16);
  // The king has already moved, and it is standing on a square this rook has to
  // cross — kingside the king lands on g1 and the rook goes h1 to f1 straight
  // over it. Measured, the rook walked 56 litres of itself through the king at
  // the midpoint. So it goes round, stepping toward the back edge rather than
  // into the rank of pawns still standing in front of it.
  const away = rookRig.root.position.z >= 0 ? 1 : -1;
  await rookRig.moveTo(rookTo, {
    bow: 1.15, bowX: 0, bowZ: away,
    onStep: (leg) => { leg.foot.getWorldPosition(_w); vfx.dust(_w, 0.55); },
  });
  vfx.dust(worldOfSquare(rookTo), 1.2);
  SFX.play('piece_place', { volume: 0.9, rate: 0.8, pan: panOf(worldOfSquare(rookTo, _w)) });
  hud.whisper('the walls close around the crown', 2);
}

async function presentPromotion(pawnRig, move) {
  worldOfSquare(move.to, _w).setY(0.4);
  SFX.play('promote_ritual', { volume: 1 });
  music.duck(0.5, 2.2);
  vfx.plate('world-pickup-aura', _w, { duration: 1.1, from: 0.4, to: 3.0, color: 0xffb066 });
  vfx.shockwave(worldOfSquare(move.to), { color: 0xffc07a, to: 2.8, duration: 0.9 });
  vfx.emberBurst(_w, pawnRig.faction.ember, 2);
  rig.focusOn(_w, { weight: 0.6, push: 2.2, hold: 1.6 });
  hud.banner('SWORN ANEW', 'the footman is remade', 2.2);

  await pawnRig.dissolveOut();
  const side = pawnRig.side;
  factory.remove(pawnRig);

  const nu = factory.create(side, move.promotion, move.to, state.nextId++);
  state.rigs.set(move.to, nu);
  SFX.play('soul_rise', { volume: 0.8 });
  await nu.spawn();
  vfx.emberBurst(worldOfSquare(move.to, _w).setY(0.5), FACTIONS[side].ember, 1.4);
}

async function presentAftermath(move) {
  const g = state.game;
  const status = Chess.gameStatus(g);
  const defender = g.turn;

  if (status.over) {
    await presentEnding(status, move);
    return;
  }

  if (Chess.inCheck(g, defender)) {
    const k = kingRig(defender);
    coachOnce(
      'check',
      defender === state.playerSide
        ? 'your crown is struck — answer it, or the bell is theirs'
        : 'their crown is struck',
      4.0,
    );
    SFX.play('check_toll', { volume: 1, pan: panOf(worldOfSquare(Chess.kingSquare(g, defender), _w)) });
    music.duck(0.5, 1.8);
    arena.setTileState(Chess.kingSquare(g, defender), 0, 0, 1, 0);
    if (k) {
      k.hitFlash = 1;
      worldOfSquare(k.square, _w).setY(k.def.height * 0.6);
      vfx.plate('targeting-marks', _w, { duration: 0.7, from: 0.8, to: 2.2, color: 0xd41f2c });
      rig.shake(0.3);
      // Check is the most gameplay-critical event in chess and used to get 1.6
      // pixels of shake and no framing at all. Lean on the answered crown.
      rig.focusOn(_w, { weight: 0.42, push: 1.1, hold: 1.3 });
      post.pulseBlood(0.3);
      // Struck, then braced. `guard` is authored for all three archetypes and
      // required by the audit, and had never been played once — a checked king
      // flinched as though it had been hit and then went back to standing about.
      // The brace is what says the crown is still answering for itself.
      await k.flinch(0.8, 0.22);
      k.guard(true);
      state.guarding = k;
    }
    hud.banner('CHECK', defender === state.playerSide ? 'your crown is answered for' : 'their crown is answered for', 1.5);
  } else if (state.guarding) {
    // Check answered: drop the brace. The king may have moved, been rebuilt by a
    // restart, or (in a lost position) already be dead, so this has to be safe.
    if (state.guarding.alive && !state.guarding.dead) state.guarding.guard(false);
    state.guarding = null;
  }
}

async function presentEnding(status, move) {
  state.over = true;
  const g = state.game;

  if (status.reason === 'checkmate') {
    const loserSide = g.turn;
    const k = kingRig(loserSide);
    music.duck(0.25, 5);
    SFX.play('checkmate_bell', { volume: 1 });
    hud.banner('CHECKMATE', '', 2.6);
    rig.shake(0.9);
    post.pulseBlood(0.8 * goreOnScreen());
    arena.pulseGore(2.2 * goreOnScreen());

    if (k) {
      worldOfSquare(k.square, _w).setY(k.def.height * 0.55);
      rig.focusOn(_w, { weight: 0.75, push: 3.2, hold: 4 });
      hitstop(0.4);
      await sleep(0.45);

      _dir.set(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
      vfx.plate('sanctum-swordfire', _w, { duration: 0.9, from: 0.6, to: 3.6 });
      vfx.butcher(_w, _dir, k.faction, 2);
      arena.stainTile(k.square, 2, k.faction.blood, Math.random());
      SFX.play('capture_slash', { volume: 1 });
      SFX.play('bone_crunch', { volume: 1, delay: 0.04 });
      SFX.play(loserSide === state.playerSide ? 'death_shriek' : 'death_gurgle', { volume: 1, delay: 0.08 });
      hud.deathCry(k.def.sprite);
      hud.splat(0, -0.1, 2);

      await k.die({
        dir: (Math.random() - 0.5) * 2,
        keepBody: settings.gore > 0,
        onCollapsed: () => { rig.shake(0.5); SFX.play('death_collapse', { volume: 1 }); },
        onGone: () => { vfx.soulRise(_w, k.faction.rimLight, 2.4); SFX.play('soul_rise'); },
      });
      factory.retire(k, { keepBody: settings.gore > 0 });
      state.rigs.delete(k.square);

      // The crown goes in the ledger like everything else on this causeway.
      if (loserSide === state.playerSide) state.losses++; else state.kills++;
      state.souls[1 - loserSide] += Chess.pieceValue(KING) || 10;
      hud.addGrave(loserSide, KING, state.souls[1 - loserSide]);
    }

    const playerWon = loserSide !== state.playerSide;
    SFX.play(playerWon ? 'victory_toll' : 'defeat_wail', { volume: 1, delay: 0.2 });
    music.play('endgame', { fade: 3 });
    await sleep(1.1);
    finish({
      verdict: playerWon ? 'THE BELL IS YOURS' : 'THE OATH IS BROKEN',
      reason: 'CHECKMATE',
      won: playerWon,
      epitaph: playerWon
        ? 'You put their crown into the flagstones. The silence changes hands. It will not stay changed.'
        : 'Your crown is in the flagstones. Something else holds the silence now, and holds it exactly as badly.',
    });
    return;
  }

  const reasons = {
    stalemate: ['NOTHING MOVES', 'Neither host can do anything worse to the other. This is not peace. It is only the end of options.'],
    'fifty-move': ['THE LEDGER CLOSES', 'Fifty tolls without blood or advance. The causeway rules it finished and files it away.'],
    threefold: ['THE SAME THREE TIMES', 'The board arrived at itself three times. Even the dead notice a loop eventually.'],
    'insufficient-material': ['NOTHING LEFT TO KILL WITH', 'What remains cannot finish what it started. It will stand here regardless.'],
  };
  const [verdict, epitaph] = reasons[status.reason] || ['THE DUEL ENDS', 'It ends the way these things end.'];
  SFX.play('stalemate_drone', { volume: 0.9 });
  music.play('endgame', { fade: 3 });
  hud.banner(verdict, '', 3);
  await sleep(1.2);
  finish({ verdict, reason: (status.reason || 'draw').toUpperCase().replace('-', ' '), won: null, epitaph });
}

function finish({ verdict, reason, won, epitaph }) {
  state.over = true;
  deselect();
  // Both clients report; the server keeps whichever lands first, so the record
  // survives either side closing the tab.
  if (state.vs && state.vs.state.phase === 'playing') {
    const { seat } = state.vs;
    state.vs.report(won === null ? null : won ? seat : 1 - seat, (reason || 'ended').toLowerCase().slice(0, 32));
  }
  hud.close('promo');
  hud.gameOver({
    verdict, reason, epitaph, won,
    kills: state.kills, losses: state.losses,
    moves: Math.ceil(state.sanList.length / 2),
  });
  drawRematch();
}

// ── the opposing choir ────────────────────────────────────────────
function ensureWorker() {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./chess/ai.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const msg = e.data;
      if (!msg || msg.id !== workerReq) return;
      if (msg.type === 'info') {
        hud.setEval(msg.evalCp, null, state.playerSide);
      } else if (msg.type === 'bestmove') {
        const p = workerPending;
        workerPending = null;
        if (p) p(msg);
      }
    };
    worker.onerror = (err) => {
      console.warn('[bbg] search worker failed, falling back', err.message);
      worker = null;
      const p = workerPending;
      workerPending = null;
      if (p) p(null);
    };
  } catch (err) {
    console.warn('[bbg] no worker available, falling back', err);
    worker = null;
  }
  return worker;
}

function askEngine(level, movetimeMs) {
  const w = ensureWorker();
  if (!w) return Promise.resolve(null);
  const id = ++workerReq;
  return new Promise((resolve) => {
    workerPending = resolve;
    w.postMessage({ type: 'search', id, fen: Chess.toFEN(state.game), level, movetimeMs });
    setTimeout(() => {
      if (workerPending === resolve) { workerPending = null; resolve(null); }
    }, movetimeMs * 3 + 4000);
  });
}

/** If the worker dies we still have to play a move. Prefer the best capture. */
function fallbackMove() {
  const moves = Chess.legalMoves(state.game);
  if (!moves.length) return null;
  let best = moves[0], bestScore = -Infinity;
  for (const m of moves) {
    let s = Math.random();
    if (m.captured) s += 4 + Chess.pieceValue(m.captured) * 2;
    if (m.promotion === QUEEN) s += 8;
    best = s > bestScore ? (bestScore = s, m) : best;
  }
  return best;
}

async function queueAI() {
  if (state.over || !state.started || state.autopilot) return;
  hud.setTurn(state.game.turn, true);
  await sleep(0.35 + Math.random() * 0.3);
  if (state.over || !state.started) return;

  const res = await askEngine(state.level, MOVETIME[state.level] || 900);
  if (state.over || !state.started) return;

  let move = null;
  if (res && res.uci) {
    move = Chess.moveFromUci(state.game, res.uci);
    hud.setEval(res.evalCp, res.mateIn, state.playerSide);
  }
  if (!move) move = fallbackMove();
  hud.setTurn(state.game.turn, false);
  if (!move) { refreshLegal(); return; }
  await takeTurn(move);
}

// ── undo / hint ───────────────────────────────────────────────────
function onUndo() {
  if (state.vs) { SFX.play('ui_deny'); hud.whisper('the causeway does not take moves back in versus', 2.4); return; }
  if (!state.started || state.busy || state.over) return;
  if (state.undoStack.length < 2) { SFX.play('ui_deny'); return; }
  for (let i = 0; i < 2; i++) {
    const u = state.undoStack.pop();
    Chess.unmakeMove(state.game, u);
    state.sanList.pop();
    state.played.pop();
  }
  state.lastMove = null;
  deselect();
  rebuildRigs();
  hud.setMoveList(state.sanList);
  hud.setTurn(state.game.turn, false);
  refreshLegal();
  updateMusic();
  SFX.play('enpassant_whisper', { volume: 0.7 });
  hud.whisper('the causeway takes it back. it always does.', 2.2);
}

async function onHint() {
  if (state.vs) { SFX.play('ui_deny'); hud.whisper('read your own omens', 2.2); return; }
  if (!state.started || state.busy || state.over) return;
  if (state.game.turn !== state.playerSide) return;
  hud.whisper('reading the omens…', 1.2);
  SFX.play('ui_click');
  const res = await askEngine(5, 700);
  const move = res && res.uci ? Chess.moveFromUci(state.game, res.uci) : fallbackMove();
  if (!move) return;
  state.hintMove = move;
  arena.setTileState(move.from, 1, 0, 0, lastMoveWeight(move.from));
  arena.setTileState(move.to, 0, 1, 0, lastMoveWeight(move.to));
  worldOfSquare(move.to, _w).setY(0.2);
  vfx.plate('targeting-marks', _w, { flat: true, duration: 1.4, from: 0.7, to: 1.6, color: 0xffc07a });
  SFX.play('soul_rise', { volume: 0.5 });
  hud.whisper(`the omens say ${move.san}`, 2.6);
}

// ── frame ─────────────────────────────────────────────────────────
function hitstop(seconds) {
  hitstopTimer = Math.max(hitstopTimer, seconds);
}

function sleep(seconds) {
  return new Promise((r) => setTimeout(r, seconds * 1000));
}

const RANK_NAME = { p: 'PAWN', n: 'KNIGHT', b: 'BISHOP', r: 'ROOK', q: 'QUEEN', k: 'KING' };

/**
 * Keyboard play. The cursor is a real board square, so arrows step files and
 * ranks from the PLAYER'S point of view no matter where the camera is.
 */
function moveCursor(dFile, dRank) {
  if (!state.started || state.over) return;
  if (state.cursor < 0) {
    // start somewhere useful: the selected piece, the last move, or the home rank
    state.cursor = state.selected >= 0 ? state.selected
      : state.lastMove ? state.lastMove.to
      : (state.playerSide === 0 ? 4 : 60);
  } else {
    // Flip the axes when playing Black so "up" always means "forward".
    const sign = state.playerSide === 0 ? 1 : -1;
    let f = (state.cursor & 7) + dFile * sign;
    let r = (state.cursor >> 3) + dRank * sign;
    f = Math.max(0, Math.min(7, f));
    r = Math.max(0, Math.min(7, r));
    state.cursor = (r << 3) | f;
  }
  state.usingKeyboard = true;
  arena.setHoverSquare(state.cursor);
  SFX.play('ui_hover', { volume: 0.35, rate: 1.15 });
}

/** Enter / Space: select what the cursor is on, or play the move to it. */
function confirmCursor() {
  if (!state.started || state.over || state.busy) return;
  if (state.game.turn !== state.playerSide) return;
  if (state.cursor < 0) { moveCursor(0, 0); return; }
  actOnSquare(state.cursor);
}

function cancelCursor() {
  if (state.selected >= 0) { deselect(); SFX.play('ui_back', { volume: 0.5 }); }
}

function updateHover() {
  // There is no hover on a touch screen: the "pointer" is wherever the last tap
  // landed, so this would paint a phantom highlight on a square the player is
  // not touching — and pay for a full raycast every frame to do it.
  if (touchDevice && !state.usingKeyboard) {
    hud.setCursor('');
    hud.setHover(null);
    arena.setHoverSquare(state.selected >= 0 ? state.selected : -1);
    return;
  }
  // The keyboard cursor is the player's place on the board: it stays put while
  // the opponent thinks, and only the pointer can take it away.
  const keyCursor = state.usingKeyboard && state.cursor >= 0;
  const off = () => {
    hud.setCursor(''); hud.setHover(null);
    arena.setHoverSquare(keyCursor ? state.cursor : -1);
  };
  if (!state.started || state.over) { off(); return; }
  if (hud.anyOverlayOpen) { off(); return; }
  if (state.busy) { off(); return; }
  const sq = pickSquare();
  if (sq < 0) { off(); return; }

  if (!state.usingKeyboard) {
    state.cursor = sq;
    arena.setHoverSquare(sq);
  }

  // Name whatever is under the cursor, both sides, even when it is not our turn.
  const hovered = state.rigs.get(sq);
  if (hovered && !hovered.isCorpse) {
    hud.setHover({
      type: hovered.type, rank: RANK_NAME[hovered.type], side: hovered.side,
      title: hovered.def.title, role: hovered.def.role, faction: hovered.faction.name,
    }, lastPointer.x, lastPointer.y);
  } else {
    hud.setHover(null);
  }

  if (state.game.turn !== state.playerSide) { hud.setCursor(''); return; }
  if (state.selected >= 0) {
    const m = state.legalFromSelected.find((x) => x.to === sq);
    if (m) { hud.setCursor(m.captured ? 'attack' : 'lock'); return; }
  }
  const p = state.game.board[sq];
  if (p && p.color === state.playerSide) hud.setCursor('interact');
  else if (state.selected >= 0) hud.setCursor('blocked');
  else hud.setCursor('');
}

// setAnimationLoop passes (time, xrFrame) — never treat its arguments as a delta.
function frame() {
  const raw = Math.min(clock.getDelta(), 0.1);
  // `frameStep` and `pump` deliberately bypass this: the review API and the
  // tests drive frames by hand and must get a picture out of every one.
  // A draw taken while the shaders are being rebuilt is the one that would
  // compile them on the spot, in front of the player, which is the freeze
  // `relightScene` exists to avoid.
  stepFrame(raw, relighting === 0 && veilAllowsDraw(raw));
}

function stepFrame(raw, draw = true) {
  lastRaw = raw;
  governPerformance(raw);

  if (hitstopTimer > 0) {
    hitstopTimer -= raw;
    timeScale = 0.06;
  } else {
    timeScale += (1 - timeScale) * (1 - Math.exp(-12 * raw));
  }
  const dt = raw * timeScale;
  // The scene clock advances HERE, by the scaled delta, for two reasons. It used
  // to advance inside getDelta(), which only frame() calls — so every frame
  // driven by VF.pump or VF.frameStep rendered a perfectly static board, and any
  // review of idle motion was a review of nothing. And advancing by `dt` rather
  // than wall time means hitstop actually stops the world: bystanders used to go
  // on breathing at full speed through a freeze that exists to sell an impact.
  clock.elapsedTime += dt;
  const t = clock.elapsedTime;

  rig.update(raw);
  arena.update(dt, t);
  causeway.update(t, camera, hud.isOpen('title'));
  factory.update(dt, t, camera);
  vfx.update(dt, camera);
  music.update(raw);
  updateHover();

  if (!draw) return;

  if (window.VF && window.VF.usePost === false) {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  } else {
    post.render(raw);
  }
}

/**
 * Wire up every event that can change the drawing surface.
 *
 * Mobile browsers fire `resize` continuously while the URL bar slides away, and
 * each one rebuilds the whole post-processing chain's render targets. Coalesce
 * them into one pass on the next frame.
 *
 * Rotation is the exception: iOS Safari fires `resize` for an orientation
 * change *before* the new metrics are readable, so a coalesced pass would size
 * the canvas to the old shape and leave it there until something else moved.
 * Re-measure a couple of beats later to catch the settled value.
 */
let _resizePending = 0;
function scheduleResize() {
  if (_resizePending) return;
  _resizePending = requestAnimationFrame(() => { _resizePending = 0; onResize(); });
}

function bindViewport() {
  window.addEventListener('resize', scheduleResize);
  window.addEventListener('orientationchange', () => {
    scheduleResize();
    setTimeout(onResize, 120);
    setTimeout(onResize, 420);
  });
  // The visual viewport moves for the URL bar and the on-screen keyboard
  // without a window resize; the canvas has to follow it.
  window.visualViewport?.addEventListener('resize', scheduleResize);
}

let _lastW = 0, _lastH = 0, _lastPR = 0;
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  const pr = renderer.getPixelRatio();
  // The on-screen keyboard moves the visual viewport without changing the
  // window, and iOS reports the same metrics several times during a rotation.
  // Rebuilding the post chain's render targets for those costs a stutter and
  // buys nothing.
  if (w === _lastW && h === _lastH && pr === _lastPR) return;
  _lastW = w; _lastH = h; _lastPR = pr;

  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  post.setSize(w, h, pr);
  // Rank badges are sized in window pixels, not board units.
  factory?.setViewport(w, h);
  // Widens the lens and pulls back when the viewport turns portrait, so the
  // outer files never fall off the sides. No-op on a landscape window.
  rig?.fitToAspect(w / h);
}

function onVisibility() {
  drawTabTitle();
  if (document.hidden) {
    music.setMuted(true);
  } else {
    music.setMuted(settings.muted);
    SFX.resume?.();
    clock.getDelta();
    perf.frames = 0;
    perf.accum = 0;
    perf.cooldown = 1.0;
  }
}
