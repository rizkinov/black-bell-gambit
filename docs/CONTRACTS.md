# THE BLACK BELL GAMBIT — module contracts

A grim 3D chess game. Two undead hosts settle an oath on a flagstone causeway.
Browser only, vanilla ES modules, no build step, no npm install, no CDN.
Three.js is vendored at `vendor/three.module.js` (r185) and imported as
`../../vendor/three.module.js` from files under `src/<dir>/`.

**These interfaces are frozen.** Other modules are written against them in
parallel. Do not rename an export, change an argument order, or change a
return shape. If something is genuinely missing, add a new export; never
repurpose an existing one.

---

## Global rules

- Target: Chrome/Safari desktop + touch. ES2022. No TypeScript, no JSX.
- Every file is an ES module with named exports. No globals, no `window.*`
  side effects except where a contract says so.
- No `console.log` in steady-state code paths. Warn once, guarded by a flag.
- No per-frame allocation in anything that runs inside the render loop.
  Pool objects; reuse vectors, colors, arrays.
- Everything that creates GPU or audio resources exposes `dispose()`.
- Code comments: sparse, only where intent is non-obvious.

---

## 1. `src/chess/engine.js` — pure rules engine

Zero imports. Zero DOM. Must run unchanged in Node and the browser.

### Board convention (frozen)

Square index `0..63`. **`0 = a1`, `7 = h1`, `56 = a8`, `63 = h8`.**
`file = i & 7` (0=a … 7=h), `rank = i >> 3` (0 = rank 1 … 7 = rank 8).
White starts on ranks 1–2, Black on ranks 7–8.

### Constants

```js
export const WHITE = 0, BLACK = 1;
export const PAWN='p', KNIGHT='n', BISHOP='b', ROOK='r', QUEEN='q', KING='k';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
```

### Types

```js
// Piece on a square, or null.
Piece = { type: 'p'|'n'|'b'|'r'|'q'|'k', color: 0|1 }

Move = {
  from: number,            // 0..63
  to: number,              // 0..63
  piece: 'p'|'n'|'b'|'r'|'q'|'k',
  color: 0|1,
  captured: null | 'p'|'n'|'b'|'r'|'q',   // type only; set for en passant too
  capturedSquare: null | number,          // differs from `to` on en passant
  promotion: null | 'q'|'r'|'b'|'n',
  castle: null | 'K' | 'Q',               // king side / queen side
  enPassant: boolean,                     // this move IS an en-passant capture
  double: boolean,                        // pawn double push
  san: string,                            // 'Nxe5+', 'O-O', 'e8=Q#'
  uci: string,                            // 'e2e4', 'e7e8q'
}

Game = {
  board: Array(64) of (Piece|null),   // read-only to consumers
  turn: 0|1,
  castling: { K:boolean, Q:boolean, k:boolean, q:boolean },
  epSquare: number | -1,   // square a pawn may capture ONTO
  halfmove: number,        // plies since capture/pawn move
  fullmove: number,
  history: Array,          // engine-internal
}
```

### Exports

```js
export function createGame(fen = START_FEN): Game
export function fromFEN(fen): Game            // alias-safe, throws on bad FEN
export function toFEN(game): string
export function clone(game): Game

export function legalMoves(game, opts?): Move[]
//   opts = { square?: number }  -> only moves originating from that square
//   Fully legal (leaves own king safe). SAN is disambiguated correctly and
//   carries '+' / '#'.

export function makeMove(game, move): Undo    // mutates `game`, returns token
export function unmakeMove(game, undo): void  // exact inverse
export function moveFromUci(game, uci): Move|null
export function moveFromSan(game, san): Move|null

export function isSquareAttacked(game, square, byColor): boolean
export function inCheck(game, color = game.turn): boolean
export function kingSquare(game, color): number

export function gameStatus(game): {
  over: boolean,
  result: 'white'|'black'|'draw'|null,   // winner, or draw
  reason: null|'checkmate'|'stalemate'|'fifty-move'|'threefold'|'insufficient-material',
}

export function perft(game, depth): number
export function squareName(i): string        // 12 -> 'e2'
export function parseSquare(name): number    // 'e2' -> 12
export function pieceValue(type): number     // p1 n3 b3 r5 q9 k0 (centipawn/100)
```

### Correctness bar

`tests/perft.mjs` must run with plain `node tests/perft.mjs` (no deps) and
assert these exactly. Print a PASS/FAIL line per case, exit non-zero on any
failure:

| position | d1 | d2 | d3 | d4 | d5 |
|---|---|---|---|---|---|
| startpos | 20 | 400 | 8902 | 197281 | 4865609 |
| Kiwipete `r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1` | 48 | 2039 | 97862 | 4085603 | — |
| `8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1` | 14 | 191 | 2812 | 43238 | 674624 |
| `r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1` | 6 | 264 | 9467 | 422333 | — |
| `rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8` | 44 | 1486 | 62379 | 2103487 | — |

Also unit-assert: threefold repetition detection, fifty-move rule,
insufficient material (K vs K, K+B vs K, K+N vs K, K+B vs K+B same colour),
SAN round-trip for every legal move in the five positions above, and
`makeMove`/`unmakeMove` restoring an identical FEN.

---

## 2. `src/chess/ai.worker.js` — opponent search

A dedicated Web Worker. `import { ... } from './engine.js'` (same folder).

Messages **in**:
```js
{ type:'search', id:number, fen:string, level:1|2|3|4|5, movetimeMs:number }
{ type:'stop' }
```
Messages **out**:
```js
{ type:'info',   id, depth, nodes, evalCp, pvUci:[...] }   // may fire repeatedly
{ type:'bestmove', id, uci:string|null, evalCp:number, depth:number, nodes:number,
  mateIn:number|null, pvUci:[...] }
```

Requirements: negamax + alpha-beta, iterative deepening bounded by
`movetimeMs`, quiescence on captures, MVV-LVA ordering, killer + history
heuristics, transposition table (Zobrist), piece-square tables with a
midgame/endgame taper. `evalCp` is centipawns **from White's point of view**.
Level maps to strength: 1 ≈ random-ish blunderer (adds noise, depth 1),
5 ≈ full strength within `movetimeMs`. Never return an illegal move; if the
position is terminal return `uci:null`. Must not block longer than
`movetimeMs * 1.5`.

---

## 3. `src/audio/sfx.js` — procedural sound bank

**No audio files.** Everything is synthesized with the Web Audio API so the
bank ships with zero bytes and zero network. Aim for wet, bone-dry, grim
sound design: dulled bells, cloth and bone, gristle, stone, distant choir.

```js
export const SFX = {
  init(): Promise<void>,     // idempotent; call from a user gesture
  get ready(): boolean,
  resume(): Promise<void>,   // for tab-return / autoplay unlock
  play(name: string, opts?: {
    volume?: number,   // 0..1, default 1  (multiplies the cue's own level)
    rate?: number,     // pitch/time scalar, default 1
    pan?: number,      // -1..1, default 0
    delay?: number,    // seconds, default 0
  }): void,
  setMasterVolume(v: number): void,   // 0..1
  setMuted(m: boolean): void,
  stopAll(): void,
  dispose(): void,
  get context(): AudioContext | null,
}
```

Cue names (all required — a missing name must warn once, never throw):

`ui_hover` `ui_click` `ui_back` `ui_deny`
`piece_lift` `piece_place` `move_slide` `move_gallop`
`capture_slash` `capture_crush` `capture_bite` `capture_arcane`
`bone_crunch` `blood_splat` `flesh_tear` `gore_burst`
`death_shriek` `death_gurgle` `death_collapse` `soul_rise`
`check_toll` `checkmate_bell` `stalemate_drone` `promote_ritual`
`castle_stone` `enpassant_whisper` `illegal_move` `hitstop_thud`
`ember_crackle` `wind_gust` `heartbeat` `chain_rattle`
`victory_toll` `defeat_wail` `board_ignite` `bone_settle`

Hard limits: cap simultaneous voices at 24 (drop lowest-priority new voices),
disconnect and free every node when it finishes, never leak an oscillator,
and survive `play()` being called before `init()` (queue-drop silently).

---

## 4. `src/gfx/postfx.js` — post-processing chain

`import * as THREE from '../../vendor/three.module.js';`
Hand-written passes only — do **not** import from `three/examples`.

```js
export class PostFX {
  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene,
              camera: THREE.Camera, opts?: { quality?: 'low'|'medium'|'high' })

  params: {
    bloomStrength: number,    // 0..2      default 0.85
    bloomThreshold: number,   // 0..2      default 0.62
    bloomRadius: number,      // 0..2      default 0.9
    vignette: number,         // 0..1.5    default 0.85
    grain: number,            // 0..1      default 0.32
    aberration: number,       // 0..3 px   default 0.9
    bloodTint: number,        // 0..1      transient red wash, default 0
    desaturate: number,       // 0..1      default 0.35
    contrast: number,         // 0.5..2    default 1.12
    lift: number,             // -0.2..0.2 crushed-black lift, default -0.02
    fogPulse: number,         // 0..1      default 0
  }

  setSize(w: number, h: number, pixelRatio: number): void
  setQuality(q: 'low'|'medium'|'high'): void
  pulseBlood(amount = 1, decayPerSec = 2.2): void   // additive, clamps at 1
  render(dt: number): void       // renders scene->targets->screen
  dispose(): void
}
```

Passes, in order: scene → HDR-ish RGBA16F target → bright-pass threshold →
separable gaussian at half res (2 iterations at `high`, 1 at `medium`, none at
`low`) → composite (bloom add, chromatic aberration on the RGB fetch, blood
tint, desaturate, contrast, lift, vignette, animated film grain) → screen.
`render()` must not allocate. Handle context loss without throwing.
`low` quality must skip the bloom targets entirely and stay under 2 passes.

---

## Style

Terse, readable, production JS. Prefer clarity over cleverness. No dead code,
no TODOs, no placeholder stubs — every function must be fully implemented.
