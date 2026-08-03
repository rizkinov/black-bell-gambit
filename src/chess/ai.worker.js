/**
 * THE BLACK BELL — opponent search worker.
 *
 * Module worker. All rules/move generation come from ./engine.js; nothing here
 * duplicates them. The search owns its own Zobrist keys (seeded, deterministic)
 * so it never depends on engine-private state.
 *
 * Messages in : { type:'search', id, fen, level, movetimeMs } | { type:'stop' }
 * Messages out: { type:'info', id, depth, nodes, evalCp, pvUci }
 *               { type:'bestmove', id, uci, evalCp, depth, nodes, mateIn, pvUci }
 *
 * `evalCp` and `mateIn` are always from White's point of view.
 */

import {
  WHITE, BLACK, PAWN, ROOK, QUEEN,
  fromFEN, legalMoves, makeMove, unmakeMove, inCheck, squareName,
} from './engine.js';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const MAX_PLY = 64;
const MATE = 30000;
const MATE_THRESH = 29000;
const INF = 31000;

const F_NONE = 0, F_EXACT = 1, F_LOWER = 2, F_UPPER = 3;

/* type char -> 0..5 */
const TI = new Uint8Array(128);
TI[0x70] = 0; TI[0x6e] = 1; TI[0x62] = 2; TI[0x72] = 3; TI[0x71] = 4; TI[0x6b] = 5;

const PROMO_ORD = new Uint8Array(128);
PROMO_ORD[0x71] = 1; PROMO_ORD[0x72] = 2; PROMO_ORD[0x62] = 3; PROMO_ORD[0x6e] = 4;
const PROMO_CHARS = ['', 'q', 'r', 'b', 'n'];

const MG_VAL = [82, 337, 365, 477, 1025, 0];
const EG_VAL = [94, 281, 297, 512, 936, 0];
const PHASE_INC = [0, 1, 1, 2, 4, 0];
/* ordering-only values */
const ORD_VAL = [100, 320, 330, 500, 900, 20000];

const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
  ? () => performance.now()
  : () => Date.now();

/* ------------------------------------------------------------------ */
/* Piece-square tables (row 0 = rank 8, a-file first)                  */
/* ------------------------------------------------------------------ */

const MG_RAW = [
  // pawn
  [0, 0, 0, 0, 0, 0, 0, 0,
   98, 134, 61, 95, 68, 126, 34, -11,
   -6, 7, 26, 31, 65, 56, 25, -20,
   -14, 13, 6, 21, 23, 12, 17, -23,
   -27, -2, -5, 12, 17, 6, 10, -25,
   -26, -4, -4, -10, 3, 3, 33, -12,
   -35, -1, -20, -23, -15, 24, 38, -22,
   0, 0, 0, 0, 0, 0, 0, 0],
  // knight
  [-167, -89, -34, -49, 61, -97, -15, -107,
   -73, -41, 72, 36, 23, 62, 7, -17,
   -47, 60, 37, 65, 84, 129, 73, 44,
   -9, 17, 19, 53, 37, 69, 18, 22,
   -13, 4, 16, 13, 28, 19, 21, -8,
   -23, -9, 12, 10, 19, 17, 25, -16,
   -29, -53, -12, -3, -1, 18, -14, -19,
   -105, -21, -58, -33, -17, -28, -19, -23],
  // bishop
  [-29, 4, -82, -37, -25, -42, 7, -8,
   -26, 16, -18, -13, 30, 59, 18, -47,
   -16, 37, 43, 40, 35, 50, 37, -2,
   -4, 5, 19, 50, 37, 37, 7, -2,
   -6, 13, 13, 26, 34, 12, 10, 4,
   0, 15, 15, 15, 14, 27, 18, 10,
   4, 15, 16, 0, 7, 21, 33, 1,
   -33, -3, -14, -21, -13, -12, -39, -21],
  // rook
  [32, 42, 32, 51, 63, 9, 31, 43,
   27, 32, 58, 62, 80, 67, 26, 44,
   -5, 19, 26, 36, 17, 45, 61, 16,
   -24, -11, 7, 26, 24, 35, -8, -20,
   -36, -26, -12, -1, 9, -7, 6, -23,
   -45, -25, -16, -17, 3, 0, -5, -33,
   -44, -16, -20, -9, -1, 11, -6, -71,
   -19, -13, 1, 17, 16, 7, -37, -26],
  // queen
  [-28, 0, 29, 12, 59, 44, 43, 45,
   -24, -39, -5, 1, -16, 57, 28, 54,
   -13, -17, 7, 8, 29, 56, 47, 57,
   -27, -27, -16, -16, -1, 17, -2, 1,
   -9, -26, -9, -10, -2, -4, 3, -3,
   -14, 2, -11, -2, -5, 2, 14, 5,
   -35, -8, 11, 2, 8, 15, -3, 1,
   -1, -18, -9, 10, -15, -25, -31, -50],
  // king
  [-65, 23, 16, -15, -56, -34, 2, 13,
   29, -1, -20, -7, -8, -4, -38, -29,
   -9, 24, 2, -16, -20, 6, 22, -22,
   -17, -20, -12, -27, -30, -25, -14, -36,
   -49, -1, -27, -39, -46, -44, -33, -51,
   -14, -14, -22, -46, -44, -30, -15, -27,
   1, 7, -8, -64, -43, -16, 9, 8,
   -15, 36, 12, -54, 8, -28, 24, 14],
];

const EG_RAW = [
  // pawn
  [0, 0, 0, 0, 0, 0, 0, 0,
   178, 173, 158, 134, 147, 132, 165, 187,
   94, 100, 85, 67, 56, 53, 82, 84,
   32, 24, 13, 5, -2, 4, 17, 17,
   13, 9, -3, -7, -7, -8, 3, -1,
   4, 7, -6, 1, 0, -5, -1, -8,
   13, 8, 8, 10, 13, 0, 2, -7,
   0, 0, 0, 0, 0, 0, 0, 0],
  // knight
  [-58, -38, -13, -28, -31, -27, -63, -99,
   -25, -8, -25, -2, -9, -25, -24, -52,
   -24, -20, 10, 9, -1, -9, -19, -41,
   -17, 3, 22, 22, 22, 11, 8, -18,
   -18, -6, 16, 25, 16, 17, 4, -18,
   -23, -3, -1, 15, 10, -3, -20, -22,
   -42, -20, -10, -5, -2, -20, -23, -44,
   -29, -51, -23, -15, -22, -18, -50, -64],
  // bishop
  [-14, -21, -11, -8, -7, -9, -17, -24,
   -8, -4, 7, -12, -3, -13, -4, -14,
   2, -8, 0, -1, -2, 6, 0, 4,
   -3, 9, 12, 9, 14, 10, 3, 2,
   -6, 3, 13, 19, 7, 10, -3, -9,
   -12, -3, 8, 10, 13, 3, -7, -15,
   -14, -18, -7, -1, 4, -9, -15, -27,
   -23, -9, -23, -5, -9, -16, -5, -17],
  // rook
  [13, 10, 18, 15, 12, 12, 8, 5,
   11, 13, 13, 11, -3, 3, 8, 3,
   7, 7, 7, 5, 4, -3, -5, -3,
   4, 3, 13, 1, 2, 1, -1, 2,
   3, 5, 8, 4, -5, -6, -8, -11,
   -4, 0, -5, -1, -7, -12, -8, -16,
   -6, -6, 0, 2, -9, -9, -11, -3,
   -9, 2, 3, -1, -5, -13, 4, -20],
  // queen
  [-9, 22, 22, 27, 27, 19, 10, 20,
   -17, 20, 32, 41, 58, 25, 30, 0,
   -20, 6, 9, 49, 47, 35, 19, 9,
   3, 22, 24, 45, 57, 40, 57, 36,
   -18, 28, 19, 47, 31, 34, 39, 23,
   -16, -27, 15, 6, 9, 17, 10, 5,
   -22, -23, -30, -16, -16, -23, -36, -32,
   -33, -28, -22, -43, -5, -32, -20, -41],
  // king
  [-74, -35, -18, -18, -11, 15, 4, -17,
   -12, 17, 14, 17, 17, 38, 23, 11,
   10, 17, 23, 15, 20, 45, 44, 13,
   -8, 22, 24, 27, 26, 33, 26, 3,
   -18, -4, 21, 24, 27, 23, 9, -11,
   -19, -3, 11, 21, 23, 16, 7, -9,
   -27, -11, 4, 13, 14, 4, -5, -17,
   -53, -34, -21, -11, -28, -14, -24, -43],
];

/* material folded in; index = type*64 + (white ? sq^56 : sq) */
const MGT = new Int32Array(6 * 64);
const EGT = new Int32Array(6 * 64);
for (let t = 0; t < 6; t++) {
  for (let i = 0; i < 64; i++) {
    MGT[t * 64 + i] = MG_VAL[t] + MG_RAW[t][i];
    EGT[t * 64 + i] = EG_VAL[t] + EG_RAW[t][i];
  }
}

const PASSED_MG = [0, 4, 9, 18, 34, 62, 100, 0];
const PASSED_EG = [0, 12, 20, 34, 60, 98, 152, 0];
const DOUBLED_MG = 11, DOUBLED_EG = 22;
const ISO_MG = 14, ISO_EG = 16;
const PAIR_MG = 24, PAIR_EG = 44;
const ROOK_OPEN_MG = 26, ROOK_OPEN_EG = 12;
const ROOK_SEMI_MG = 12, ROOK_SEMI_EG = 6;
const ROOK_7TH_MG = 12, ROOK_7TH_EG = 22;
const TEMPO = 9;

const POPCNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCNT[i] = (i & 1) + POPCNT[i >> 1];

/* ------------------------------------------------------------------ */
/* Zobrist — seeded xorshift32, never Math.random                      */
/* ------------------------------------------------------------------ */

function makeRng(seed) {
  let s = seed | 0;
  if (s === 0) s = 0x9e3779b9 | 0;
  return function next() {
    s ^= s << 13; s |= 0;
    s ^= s >>> 17;
    s ^= s << 5; s |= 0;
    return s;
  };
}

const Z_P0 = new Int32Array(12 * 64), Z_P1 = new Int32Array(12 * 64);
const Z_CR0 = new Int32Array(16), Z_CR1 = new Int32Array(16);
const Z_EP0 = new Int32Array(8), Z_EP1 = new Int32Array(8);
let Z_SIDE0 = 0, Z_SIDE1 = 0;
{
  const rnd = makeRng(0x5f3a7c19);
  for (let i = 0; i < Z_P0.length; i++) { Z_P0[i] = rnd(); Z_P1[i] = rnd(); }
  for (let i = 0; i < 16; i++) { Z_CR0[i] = rnd(); Z_CR1[i] = rnd(); }
  for (let i = 0; i < 8; i++) { Z_EP0[i] = rnd(); Z_EP1[i] = rnd(); }
  Z_SIDE0 = rnd(); Z_SIDE1 = rnd();
}

/* ------------------------------------------------------------------ */
/* Transposition table                                                 */
/* ------------------------------------------------------------------ */

const TT_BITS = 19;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
const ttKey = new Int32Array(TT_SIZE);
const ttMove = new Int32Array(TT_SIZE);
const ttScore = new Int32Array(TT_SIZE);
const ttDepth = new Int8Array(TT_SIZE);
const ttFlag = new Uint8Array(TT_SIZE);
const ttAge = new Uint8Array(TT_SIZE);
let ttGen = 0;

/* ------------------------------------------------------------------ */
/* Search state (single search at a time; everything pooled)           */
/* ------------------------------------------------------------------ */

let g = null;
let nodes = 0;
let abortFlag = false;
let stopRequested = false;
let hardDeadline = 0;
let softDeadline = 0;
let nodeMask = 2047;
let hash0 = 0, hash1 = 0;
let repBase = 0;
let extLimit = 0;
let useQuiescence = true;

const hashStack0 = new Int32Array(MAX_PLY + 8);
const hashStack1 = new Int32Array(MAX_PLY + 8);
const savedH0 = new Int32Array(MAX_PLY + 8);
const savedH1 = new Int32Array(MAX_PLY + 8);
const nullEp = new Int32Array(MAX_PLY + 8);
const nullEpHash = new Int32Array(MAX_PLY + 8);

const killers = new Int32Array(MAX_PLY * 2);
const history = new Int32Array(2 * 64 * 64);
const quietBuf = new Int32Array(MAX_PLY * 96);
const quietN = new Int32Array(MAX_PLY);

const pvTable = new Int32Array(MAX_PLY * MAX_PLY);
const pvLen = new Int32Array(MAX_PLY + 1);
const rootPv = new Int32Array(MAX_PLY + 1);
let rootPvLen = 0;
const bestPv = new Int32Array(MAX_PLY + 1);
let bestPvLen = 0;

const scoreBufs = [];
function scoreBuf(ply) {
  let a = scoreBufs[ply];
  if (a === undefined) a = scoreBufs[ply] = new Int32Array(256);
  return a;
}

const LMR = new Int8Array(64 * 64);
for (let d = 1; d < 64; d++) {
  for (let m = 1; m < 64; m++) {
    LMR[d * 64 + m] = Math.max(0, Math.round(0.75 + Math.log(d) * Math.log(m) / 2.25));
  }
}

/* eval scratch */
const pawnMask = new Uint8Array(16);
const npMat = new Int32Array(2);
const pawnCount = new Int32Array(2);
const rookList = new Int16Array(24);

/* root scratch */
const rootScores = new Int32Array(256);
const rootNoise = new Int32Array(256);
const rootPrev = new Int32Array(256);

/* ------------------------------------------------------------------ */
/* Hashing helpers                                                     */
/* ------------------------------------------------------------------ */

function pidx(color, typeChar, sq) {
  return ((color * 6 + TI[typeChar.charCodeAt(0)]) << 6) + sq;
}

function crIndex() {
  const c = g.castling;
  return (c.K ? 1 : 0) | (c.Q ? 2 : 0) | (c.k ? 4 : 0) | (c.q ? 8 : 0);
}

/* An ep square only enters the key when a capture onto it actually exists. */
function epKeyOf() {
  const ep = g.epSquare;
  if (ep < 0) return -1;
  const f = ep & 7;
  const us = g.turn;
  const back = us === WHITE ? ep - 8 : ep + 8;
  const b = g.board;
  if (f > 0) { const p = b[back - 1]; if (p !== null && p.type === PAWN && p.color === us) return f; }
  if (f < 7) { const p = b[back + 1]; if (p !== null && p.type === PAWN && p.color === us) return f; }
  return -1;
}

function computeHash() {
  let h0 = 0, h1 = 0;
  const b = g.board;
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq];
    if (p === null) continue;
    const i = pidx(p.color, p.type, sq);
    h0 ^= Z_P0[i]; h1 ^= Z_P1[i];
  }
  const cr = crIndex();
  h0 ^= Z_CR0[cr]; h1 ^= Z_CR1[cr];
  const ek = epKeyOf();
  if (ek >= 0) { h0 ^= Z_EP0[ek]; h1 ^= Z_EP1[ek]; }
  if (g.turn === BLACK) { h0 ^= Z_SIDE0; h1 ^= Z_SIDE1; }
  hash0 = h0; hash1 = h1;
}

function doMove(m, ply) {
  savedH0[ply] = hash0; savedH1[ply] = hash1;
  let h0 = hash0, h1 = hash1;

  const ek = epKeyOf();
  if (ek >= 0) { h0 ^= Z_EP0[ek]; h1 ^= Z_EP1[ek]; }
  const cr0 = crIndex();
  h0 ^= Z_CR0[cr0]; h1 ^= Z_CR1[cr0];

  const us = m.color;
  let i = pidx(us, m.piece, m.from);
  h0 ^= Z_P0[i]; h1 ^= Z_P1[i];
  i = pidx(us, m.promotion === null ? m.piece : m.promotion, m.to);
  h0 ^= Z_P0[i]; h1 ^= Z_P1[i];
  if (m.captured !== null) {
    i = pidx(us ^ 1, m.captured, m.capturedSquare);
    h0 ^= Z_P0[i]; h1 ^= Z_P1[i];
  }
  if (m.castle !== null) {
    let rf, rt;
    if (m.castle === 'K') { rf = us === WHITE ? 7 : 63; rt = us === WHITE ? 5 : 61; }
    else { rf = us === WHITE ? 0 : 56; rt = us === WHITE ? 3 : 59; }
    const a = pidx(us, ROOK, rf), c = pidx(us, ROOK, rt);
    h0 ^= Z_P0[a] ^ Z_P0[c]; h1 ^= Z_P1[a] ^ Z_P1[c];
  }
  h0 ^= Z_SIDE0; h1 ^= Z_SIDE1;

  const u = makeMove(g, m);

  const ek2 = epKeyOf();
  if (ek2 >= 0) { h0 ^= Z_EP0[ek2]; h1 ^= Z_EP1[ek2]; }
  const cr1 = crIndex();
  h0 ^= Z_CR0[cr1]; h1 ^= Z_CR1[cr1];

  hash0 = h0; hash1 = h1;
  return u;
}

function undoMove(u, ply) {
  unmakeMove(g, u);
  hash0 = savedH0[ply]; hash1 = savedH1[ply];
}

/* Null move: the engine has no null primitive, so flip the two fields that
   affect generation and restore them exactly. `_epHash` is mirrored only to
   keep the engine's own key consistent for anything that reads it later. */
function makeNull(ply) {
  savedH0[ply] = hash0; savedH1[ply] = hash1;
  const ek = epKeyOf();
  if (ek >= 0) { hash0 ^= Z_EP0[ek]; hash1 ^= Z_EP1[ek]; }
  hash0 ^= Z_SIDE0; hash1 ^= Z_SIDE1;
  nullEp[ply] = g.epSquare;
  nullEpHash[ply] = g._epHash === undefined ? -1 : g._epHash;
  g.epSquare = -1;
  if (g._epHash !== undefined) g._epHash = -1;
  g.turn ^= 1;
}

function undoNull(ply) {
  g.turn ^= 1;
  g.epSquare = nullEp[ply];
  if (g._epHash !== undefined) g._epHash = nullEpHash[ply];
  hash0 = savedH0[ply]; hash1 = savedH1[ply];
}

/* ------------------------------------------------------------------ */
/* Evaluation                                                          */
/* ------------------------------------------------------------------ */

function shieldPenalty(kingSq, c) {
  const kf = kingSq & 7, kr = kingSq >> 3;
  const rel = c === WHITE ? kr : 7 - kr;
  let pen = rel > 3 ? 34 : 0;
  const f0 = kf > 0 ? kf - 1 : 0;
  const f1 = kf < 7 ? kf + 1 : 7;
  for (let f = f0; f <= f1; f++) {
    const own = pawnMask[c * 8 + f];
    let found = 0;
    for (let d = 1; d <= 3; d++) {
      const r = c === WHITE ? kr + d : kr - d;
      if (r < 0 || r > 7) break;
      if (own & (1 << r)) { found = d; break; }
    }
    if (found === 0) {
      pen += 15;
      if (pawnMask[(c ^ 1) * 8 + f] === 0) pen += 12;
    } else if (found === 3) {
      pen += 6;
    }
  }
  const heavy = npMat[c ^ 1];
  return ((pen * (heavy > 1600 ? 1600 : heavy)) / 1600) | 0;
}

/** Tapered evaluation, centipawns, always from White's point of view. */
function evaluateWhite() {
  const b = g.board;
  pawnMask.fill(0);
  npMat[0] = 0; npMat[1] = 0;
  pawnCount[0] = 0; pawnCount[1] = 0;

  let mg = 0, eg = 0, phase = 0;
  let wBishops = 0, bBishops = 0;
  let wKing = 4, bKing = 60;
  let rookN = 0;

  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq];
    if (p === null) continue;
    const c = p.color;
    const t = TI[p.type.charCodeAt(0)];
    const idx = t * 64 + (c === WHITE ? (sq ^ 56) : sq);
    if (c === WHITE) { mg += MGT[idx]; eg += EGT[idx]; }
    else { mg -= MGT[idx]; eg -= EGT[idx]; }
    phase += PHASE_INC[t];

    if (t === 0) {
      pawnMask[c * 8 + (sq & 7)] |= 1 << (sq >> 3);
      pawnCount[c]++;
    } else if (t === 5) {
      if (c === WHITE) wKing = sq; else bKing = sq;
    } else {
      npMat[c] += MG_VAL[t];
      if (t === 2) { if (c === WHITE) wBishops++; else bBishops++; }
      else if (t === 3 && rookN < rookList.length) { rookList[rookN++] = sq | (c << 6); }
    }
  }

  if (wBishops >= 2) { mg += PAIR_MG; eg += PAIR_EG; }
  if (bBishops >= 2) { mg -= PAIR_MG; eg -= PAIR_EG; }

  for (let i = 0; i < rookN; i++) {
    const v = rookList[i];
    const sq = v & 63, c = (v >> 6) & 1, f = sq & 7;
    let dmg = 0, deg = 0;
    if (pawnMask[c * 8 + f] === 0) {
      if (pawnMask[(c ^ 1) * 8 + f] === 0) { dmg += ROOK_OPEN_MG; deg += ROOK_OPEN_EG; }
      else { dmg += ROOK_SEMI_MG; deg += ROOK_SEMI_EG; }
    }
    const rel = c === WHITE ? (sq >> 3) : 7 - (sq >> 3);
    if (rel === 6) { dmg += ROOK_7TH_MG; deg += ROOK_7TH_EG; }
    if (c === WHITE) { mg += dmg; eg += deg; } else { mg -= dmg; eg -= deg; }
  }

  for (let c = 0; c < 2; c++) {
    const sign = c === WHITE ? 1 : -1;
    const oc = c ^ 1;
    for (let f = 0; f < 8; f++) {
      const m = pawnMask[c * 8 + f];
      if (m === 0) continue;
      const cnt = POPCNT[m];
      if (cnt > 1) {
        mg -= sign * DOUBLED_MG * (cnt - 1);
        eg -= sign * DOUBLED_EG * (cnt - 1);
      }
      const left = f > 0 ? pawnMask[c * 8 + f - 1] : 0;
      const right = f < 7 ? pawnMask[c * 8 + f + 1] : 0;
      if ((left | right) === 0) {
        mg -= sign * ISO_MG * cnt;
        eg -= sign * ISO_EG * cnt;
      }
      const oppL = f > 0 ? pawnMask[oc * 8 + f - 1] : 0;
      const oppC = pawnMask[oc * 8 + f];
      const oppR = f < 7 ? pawnMask[oc * 8 + f + 1] : 0;
      const oppAll = oppL | oppC | oppR;
      for (let r = 0; r < 8; r++) {
        if ((m & (1 << r)) === 0) continue;
        const front = c === WHITE ? ((0xff << (r + 1)) & 0xff) : ((1 << r) - 1);
        if ((oppAll & front) === 0 && (m & front) === 0) {
          const rel = c === WHITE ? r : 7 - r;
          mg += sign * PASSED_MG[rel];
          eg += sign * PASSED_EG[rel];
        }
      }
    }
  }

  mg -= shieldPenalty(wKing, WHITE);
  mg += shieldPenalty(bKing, BLACK);

  if (phase > 24) phase = 24;
  let score = ((mg * phase + eg * (24 - phase)) / 24) | 0;

  // A lone minor cannot mate: refuse to believe in such an advantage.
  if (score > 0 && pawnCount[WHITE] === 0 && npMat[WHITE] <= 365 && npMat[WHITE] - npMat[BLACK] < 400) score = (score / 8) | 0;
  else if (score < 0 && pawnCount[BLACK] === 0 && npMat[BLACK] <= 365 && npMat[BLACK] - npMat[WHITE] < 400) score = (score / 8) | 0;

  return score + (g.turn === WHITE ? TEMPO : -TEMPO);
}

function evalStm() {
  const s = evaluateWhite();
  return g.turn === WHITE ? s : -s;
}

/* ------------------------------------------------------------------ */
/* Move helpers                                                        */
/* ------------------------------------------------------------------ */

function encode(m) {
  return m.from | (m.to << 6) |
    (m.promotion === null ? 0 : PROMO_ORD[m.promotion.charCodeAt(0)] << 12);
}

function codeToUci(code) {
  if (code === 0) return null;
  const from = code & 63, to = (code >> 6) & 63, pr = (code >> 12) & 7;
  return squareName(from) + squareName(to) + PROMO_CHARS[pr];
}

function isRepetition(ply) {
  let stop = ply - g.halfmove;
  if (stop < repBase) stop = repBase;
  for (let i = ply - 2; i >= stop; i -= 2) {
    if (hashStack0[i] === hash0 && hashStack1[i] === hash1) return true;
  }
  return false;
}

function bumpNodes() {
  if ((++nodes & nodeMask) === 0) {
    if (stopRequested || now() >= hardDeadline) abortFlag = true;
  }
}

function scoreMoves(moves, n, buf, ttCode, ply) {
  const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
  const c = g.turn;
  for (let i = 0; i < n; i++) {
    const m = moves[i];
    const code = encode(m);
    let s;
    if (code === ttCode) {
      s = 3000000;
    } else if (m.captured !== null) {
      const victim = ORD_VAL[TI[m.captured.charCodeAt(0)]];
      const attacker = ORD_VAL[TI[m.piece.charCodeAt(0)]];
      s = 1000000 + victim * 16 - attacker;
      if (m.promotion !== null) s += 400000;
    } else if (m.promotion !== null) {
      s = m.promotion === QUEEN ? 1500000 : 200000;
    } else if (code === k1) {
      s = 900000;
    } else if (code === k2) {
      s = 890000;
    } else {
      s = history[c * 4096 + m.from * 64 + m.to];
      if (s > 800000) s = 800000;
    }
    buf[i] = s;
  }
}

function pickMove(moves, buf, n, start) {
  let best = start;
  for (let i = start + 1; i < n; i++) if (buf[i] > buf[best]) best = i;
  if (best !== start) {
    const tm = moves[start]; moves[start] = moves[best]; moves[best] = tm;
    const ts = buf[start]; buf[start] = buf[best]; buf[best] = ts;
  }
}

function recordCutoff(m, code, depth, ply) {
  if (m.captured !== null || m.promotion !== null) return;
  const k = ply * 2;
  if (killers[k] !== code) { killers[k + 1] = killers[k]; killers[k] = code; }
  const c = g.turn;
  const bonus = depth * depth;
  const hi = c * 4096 + m.from * 64 + m.to;
  history[hi] += bonus;
  if (history[hi] > 400000) {
    for (let i = 0; i < history.length; i++) history[i] >>= 1;
  }
  const base = ply * 96;
  const qn = quietN[ply];
  for (let i = 0; i < qn; i++) {
    const q = quietBuf[base + i];
    if (q === code) continue;
    const j = c * 4096 + (q & 63) * 64 + ((q >> 6) & 63);
    history[j] -= bonus;
    if (history[j] < -400000) history[j] = -400000;
  }
}

function ttStore(code, depth, score, flag, ply) {
  const i = hash0 & TT_MASK;
  const old = ttFlag[i];
  if (old !== F_NONE && ttKey[i] !== hash1 && ttAge[i] === ttGen && ttDepth[i] > depth) return;
  let s = score;
  if (s > MATE_THRESH) s += ply;
  else if (s < -MATE_THRESH) s -= ply;
  ttKey[i] = hash1;
  ttMove[i] = code;
  ttScore[i] = s;
  ttDepth[i] = depth < -1 ? -1 : (depth > 127 ? 127 : depth);
  ttFlag[i] = flag;
  ttAge[i] = ttGen;
}

/* ------------------------------------------------------------------ */
/* Quiescence                                                          */
/* ------------------------------------------------------------------ */

function quiescence(alpha, beta, ply, qdepth) {
  pvLen[ply] = 0;
  if (abortFlag) return 0;
  bumpNodes();
  if (abortFlag) return 0;
  if (ply >= MAX_PLY - 2) return evalStm();

  const checked = inCheck(g);
  let best = -INF;

  if (!checked) {
    best = evalStm();
    if (!useQuiescence) return best;
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
    // whole-position delta cut: even a free queen would not reach alpha
    if (best + 1000 < alpha) return alpha;
  } else if (!useQuiescence) {
    return evalStm();
  } else if (qdepth > 6) {
    return evalStm();
  }

  const moves = legalMoves(g);
  const n = moves.length;
  if (n === 0) return checked ? -MATE + ply : 0;

  const endgame = npMat[g.turn] + npMat[g.turn ^ 1] < 1300;
  const buf = scoreBuf(ply);
  let cand = 0;
  for (let i = 0; i < n; i++) {
    const m = moves[i];
    if (!checked && m.captured === null && m.promotion === null) continue;
    if (!checked && !endgame && m.captured !== null && m.promotion === null) {
      const gain = ORD_VAL[TI[m.captured.charCodeAt(0)]];
      if (best + gain + 200 < alpha) continue;   // delta pruning
    }
    if (cand !== i) { const t = moves[cand]; moves[cand] = m; moves[i] = t; }
    cand++;
  }
  if (cand === 0) return best;   // nothing worth resolving: stand pat is the value

  scoreMoves(moves, cand, buf, 0, ply);

  for (let i = 0; i < cand; i++) {
    pickMove(moves, buf, cand, i);
    const m = moves[i];
    const u = doMove(m, ply);
    const s = -quiescence(-beta, -alpha, ply + 1, qdepth + 1);
    undoMove(u, ply);
    if (abortFlag) return 0;
    if (s > best) {
      best = s;
      if (s > alpha) {
        alpha = s;
        const code = encode(m);
        pvTable[ply * MAX_PLY] = code;
        const cl = pvLen[ply + 1];
        for (let k = 0; k < cl; k++) pvTable[ply * MAX_PLY + 1 + k] = pvTable[(ply + 1) * MAX_PLY + k];
        pvLen[ply] = cl + 1;
        if (s >= beta) return s;
      }
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Negamax                                                             */
/* ------------------------------------------------------------------ */

function negamax(depth, alpha, beta, ply, canNull) {
  pvLen[ply] = 0;
  if (abortFlag) return 0;
  bumpNodes();
  if (abortFlag) return 0;

  const pvNode = beta - alpha > 1;

  if (ply > 0) {
    if (g.halfmove >= 100 || isRepetition(ply)) return 0;
    if (alpha < -MATE + ply) alpha = -MATE + ply;
    if (beta > MATE - ply - 1) beta = MATE - ply - 1;
    if (alpha >= beta) return alpha;
  }
  if (ply >= MAX_PLY - 2) return evalStm();

  hashStack0[ply] = hash0;
  hashStack1[ply] = hash1;

  const checked = inCheck(g);
  if (checked && ply <= extLimit) depth++;
  if (depth <= 0) return quiescence(alpha, beta, ply, 0);

  const ti = hash0 & TT_MASK;
  let ttCode = 0;
  if (ttFlag[ti] !== F_NONE && ttKey[ti] === hash1) {
    ttCode = ttMove[ti];
    if (ttDepth[ti] >= depth && ply > 0 && !pvNode) {
      let s = ttScore[ti];
      if (s > MATE_THRESH) s -= ply;
      else if (s < -MATE_THRESH) s += ply;
      const f = ttFlag[ti];
      if (f === F_EXACT) return s;
      if (f === F_LOWER && s >= beta) return s;
      if (f === F_UPPER && s <= alpha) return s;
    }
  }

  let staticEval = 0;
  if (!checked) {
    staticEval = evalStm();

    // reverse futility
    if (!pvNode && depth <= 6 && beta < MATE_THRESH && staticEval - 85 * depth >= beta) {
      return staticEval - 85 * depth;
    }

    // null move; npMat is fresh from the eval above
    if (canNull && !pvNode && depth >= 3 && staticEval >= beta &&
        npMat[g.turn] > 0 && beta > -MATE_THRESH) {
      let r = 2 + (depth > 6 ? 1 : 0);
      const margin = ((staticEval - beta) / 200) | 0;
      r += margin > 2 ? 2 : margin;
      const savedBase = repBase;
      makeNull(ply);
      repBase = ply + 1;
      const s = -negamax(depth - 1 - r, -beta, -beta + 1, ply + 1, false);
      repBase = savedBase;
      undoNull(ply);
      if (abortFlag) return 0;
      if (s >= beta) return s > MATE_THRESH ? beta : s;
    }
  }

  const moves = legalMoves(g);
  const n = moves.length;
  if (n === 0) return checked ? -MATE + ply : 0;

  const buf = scoreBuf(ply);
  scoreMoves(moves, n, buf, ttCode, ply);

  const futilityOk = !pvNode && !checked && depth <= 3 && alpha > -MATE_THRESH;
  const futilityMargin = staticEval + 110 * depth + 60;

  quietN[ply] = 0;
  const qbase = ply * 96;

  let best = -INF;
  let bestCode = 0;
  let flag = F_UPPER;

  for (let i = 0; i < n; i++) {
    pickMove(moves, buf, n, i);
    const m = moves[i];
    const code = encode(m);
    const quiet = m.captured === null && m.promotion === null;

    // late quiet moves at a hopeless node: the rest are ordered worse still
    if (quiet && futilityOk && futilityMargin <= alpha && i > 3 + depth * depth) break;

    const u = doMove(m, ply);
    const gives = inCheck(g);

    if (quiet && i > 0 && futilityOk && !gives && futilityMargin <= alpha) {
      undoMove(u, ply);
      continue;
    }

    if (quiet && quietN[ply] < 96) quietBuf[qbase + quietN[ply]++] = code;

    let red = 0;
    if (depth >= 3 && i >= 3 && quiet && !checked && !gives && buf[i] < 800000) {
      red = LMR[(depth > 63 ? 63 : depth) * 64 + (i > 63 ? 63 : i)];
      if (pvNode && red > 0) red--;
      if (red > depth - 2) red = depth - 2;
      if (red < 0) red = 0;
    }

    let s;
    if (i === 0) {
      s = -negamax(depth - 1, -beta, -alpha, ply + 1, true);
    } else {
      s = -negamax(depth - 1 - red, -alpha - 1, -alpha, ply + 1, true);
      if (!abortFlag && red > 0 && s > alpha) {
        s = -negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true);
      }
      if (!abortFlag && s > alpha && s < beta) {
        s = -negamax(depth - 1, -beta, -alpha, ply + 1, true);
      }
    }

    undoMove(u, ply);
    if (abortFlag) return 0;

    if (s > best) {
      best = s;
      bestCode = code;
      if (s > alpha) {
        alpha = s;
        flag = F_EXACT;
        pvTable[ply * MAX_PLY] = code;
        const cl = pvLen[ply + 1];
        for (let k = 0; k < cl; k++) pvTable[ply * MAX_PLY + 1 + k] = pvTable[(ply + 1) * MAX_PLY + k];
        pvLen[ply] = cl + 1;
        if (s >= beta) {
          recordCutoff(m, code, depth, ply);
          ttStore(code, depth, s, F_LOWER, ply);
          return s;
        }
      }
    }
  }

  ttStore(bestCode, depth, best, flag, ply);
  return best;
}

/* ------------------------------------------------------------------ */
/* Root                                                                */
/* ------------------------------------------------------------------ */

function commitRootPv(code) {
  rootPv[0] = code;
  const cl = pvLen[1];
  for (let k = 0; k < cl; k++) rootPv[k + 1] = pvTable[MAX_PLY + k];
  rootPvLen = cl + 1;
}

/**
 * One iteration over the root move list.
 * Returns the score of the move actually selected (side-to-move POV).
 * `noise` > 0 switches to exact-score mode so an inferior move can be picked.
 */
function rootSearch(depth, alpha, beta, moves, noise) {
  const n = moves.length;
  hashStack0[0] = hash0;
  hashStack1[0] = hash1;
  quietN[0] = 0;
  pvLen[0] = 0;

  const window = noise * 2 + 1;
  let bestTrue = -INF;
  let bestNoisy = -INF;
  let selected = -INF;
  let selectedIdx = -1;

  for (let i = 0; i < n; i++) {
    const m = moves[i];
    const code = encode(m);
    const u = doMove(m, 0);
    let s;
    if (noise > 0) {
      const lo = bestTrue === -INF ? alpha : (bestTrue - window > alpha ? bestTrue - window : alpha);
      s = -negamax(depth - 1, -beta, -lo, 1, true);
    } else if (i === 0) {
      s = -negamax(depth - 1, -beta, -alpha, 1, true);
    } else {
      s = -negamax(depth - 1, -alpha - 1, -alpha, 1, true);
      if (!abortFlag && s > alpha && s < beta) {
        s = -negamax(depth - 1, -beta, -alpha, 1, true);
      }
    }
    undoMove(u, 0);
    if (abortFlag) return selected;

    rootScores[i] = s;
    if (s > bestTrue) bestTrue = s;

    const noisy = noise > 0 ? s + rootNoise[i] : s;
    if (noisy > bestNoisy || selectedIdx < 0) {
      bestNoisy = noisy;
      selectedIdx = i;
      selected = s;
      commitRootPv(code);
      if (noise === 0 && s > alpha) alpha = s;
    }
  }

  return selected;
}

function sortRoot(moves, n) {
  for (let i = 1; i < n; i++) {
    const m = moves[i];
    const s = rootPrev[i];
    let j = i - 1;
    while (j >= 0 && rootPrev[j] < s) {
      moves[j + 1] = moves[j];
      rootPrev[j + 1] = rootPrev[j];
      j--;
    }
    moves[j + 1] = m;
    rootPrev[j + 1] = s;
  }
}

/* ------------------------------------------------------------------ */
/* Difficulty                                                          */
/* ------------------------------------------------------------------ */

const LEVELS = [
  null,
  { maxDepth: 1, time: 0.12, noise: 200, qs: false },
  { maxDepth: 2, time: 0.25, noise: 110, qs: true },
  { maxDepth: 4, time: 0.45, noise: 55, qs: true },
  { maxDepth: 7, time: 0.75, noise: 18, qs: true },
  { maxDepth: MAX_PLY - 8, time: 1.0, noise: 0, qs: true },
];

function mateInFrom(scoreStm, turn) {
  const a = scoreStm < 0 ? -scoreStm : scoreStm;
  if (a < MATE_THRESH) return null;
  const plies = MATE - a;
  const n = Math.ceil(plies / 2);
  const whiteMates = (scoreStm > 0) === (turn === WHITE);
  return whiteMates ? n : -n;
}

/* ------------------------------------------------------------------ */
/* Public search entry point                                           */
/* ------------------------------------------------------------------ */

/**
 * @param {string} fen
 * @param {{level?:number, movetimeMs?:number, onInfo?:Function, seed?:number}} opts
 * @returns {{uci:string|null, evalCp:number, depth:number, nodes:number,
 *            mateIn:number|null, pvUci:string[]}}
 */
export function searchPosition(fen, opts) {
  const o = opts || {};
  let level = o.level | 0;
  if (!(level >= 1 && level <= 5)) level = 5;
  const cfg = LEVELS[level];
  let movetimeMs = +o.movetimeMs;
  if (!(movetimeMs > 0)) movetimeMs = 1000;
  else if (movetimeMs > 60000) movetimeMs = 60000;   // a non-finite budget must not hang the worker
  const onInfo = typeof o.onInfo === 'function' ? o.onInfo : null;

  const start = now();
  g = fromFEN(fen);
  computeHash();

  nodes = 0;
  abortFlag = false;
  repBase = 0;
  useQuiescence = cfg.qs;
  // A node costs up to ~10us here (legalMoves builds SAN and detects mate), so a
  // fixed 2048-node clock interval blows a short budget by several multiples
  // before it ever reads the clock. Scale the interval to the budget.
  nodeMask = movetimeMs >= 800 ? 2047 : movetimeMs >= 200 ? 511 : movetimeMs >= 50 ? 127 : 15;
  // Weak levels stay fast as well as weak: their own factor caps the hard stop.
  hardDeadline = start + movetimeMs * (cfg.time >= 1 ? 1.15 : cfg.time + 0.35);
  softDeadline = start + movetimeMs * cfg.time * 0.55;

  ttGen = (ttGen + 1) & 255;
  killers.fill(0);
  for (let i = 0; i < history.length; i++) history[i] >>= 1;

  const rootTurn = g.turn;
  const moves = legalMoves(g);
  const n = moves.length;

  if (n === 0) {
    const mated = inCheck(g);
    const stm = mated ? -MATE : 0;
    return {
      uci: null,
      evalCp: rootTurn === WHITE ? stm : -stm,
      depth: 0,
      nodes: 0,
      mateIn: mated ? 0 : null,
      pvUci: [],
    };
  }

  const seedBase = (o.seed | 0) ^ hash0 ^ (level * 0x27d4eb2d);
  const rng = makeRng(seedBase);
  for (let i = 0; i < n; i++) {
    rootNoise[i] = cfg.noise > 0 ? ((rng() >>> 1) % (cfg.noise * 2 + 1)) - cfg.noise : 0;
    rootPrev[i] = 0;
    rootScores[i] = 0;
  }

  // MVV-LVA-ish seed ordering for the first iteration
  const seedBuf = scoreBuf(0);
  scoreMoves(moves, n, seedBuf, 0, 0);
  for (let i = 0; i < n; i++) rootPrev[i] = seedBuf[i];
  sortRoot(moves, n);

  let bestScore = evalStm();
  let bestDepth = 0;
  bestPv[0] = encode(moves[0]);
  bestPvLen = 1;

  const maxDepth = cfg.maxDepth;
  let prev = bestScore;

  for (let depth = 1; depth <= maxDepth; depth++) {
    extLimit = depth * 2 + 4;
    if (extLimit > MAX_PLY - 8) extLimit = MAX_PLY - 8;

    let score;
    if (cfg.noise > 0) {
      score = rootSearch(depth, -INF, INF, moves, cfg.noise);
    } else if (depth <= 3) {
      score = rootSearch(depth, -INF, INF, moves, 0);
    } else {
      let delta = 28;
      let a = prev - delta, b = prev + delta;
      for (;;) {
        score = rootSearch(depth, a, b, moves, 0);
        if (abortFlag) break;
        if (score <= a) {
          b = (a + b) >> 1;
          a -= delta;
          delta += delta >> 1;
        } else if (score >= b) {
          b += delta;
          delta += delta >> 1;
        } else break;
        if (delta > 900 || a < -MATE_THRESH || b > MATE_THRESH) { a = -INF; b = INF; }
      }
    }

    if (abortFlag) break;

    bestScore = score;
    bestDepth = depth;
    prev = score;
    bestPvLen = rootPvLen;
    for (let i = 0; i < rootPvLen; i++) bestPv[i] = rootPv[i];

    // keep the played move first, then order the rest by this iteration's scores
    for (let i = 0; i < n; i++) rootPrev[i] = rootScores[i];
    const playedIdx = indexOfCode(moves, n, bestPv[0]);
    if (playedIdx >= 0) rootPrev[playedIdx] = INF;
    sortRoot(moves, n);

    if (onInfo) {
      onInfo({
        depth,
        nodes,
        evalCp: rootTurn === WHITE ? score : -score,
        pvUci: pvStrings(bestPv, bestPvLen),
      });
    }

    if (score > MATE_THRESH || score < -MATE_THRESH) break;
    if (n === 1) break;
    if (now() >= softDeadline) break;
  }

  return {
    uci: codeToUci(bestPv[0]),
    evalCp: rootTurn === WHITE ? bestScore : -bestScore,
    depth: bestDepth,
    nodes,
    mateIn: mateInFrom(bestScore, rootTurn),
    pvUci: pvStrings(bestPv, bestPvLen),
  };
}

function indexOfCode(moves, n, code) {
  for (let i = 0; i < n; i++) if (encode(moves[i]) === code) return i;
  return -1;
}

function pvStrings(arr, len) {
  const out = [];
  for (let i = 0; i < len; i++) {
    const s = codeToUci(arr[i]);
    if (s === null) break;
    out.push(s);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Worker plumbing                                                     */
/* ------------------------------------------------------------------ */

let warned = false;

function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object') return;

  if (msg.type === 'stop') {
    // A synchronous search cannot be interrupted by a message; this cancels
    // the next one and any search that is somehow still pending.
    stopRequested = true;
    return;
  }
  if (msg.type !== 'search') return;

  stopRequested = false;
  const id = msg.id;
  let res;
  try {
    res = searchPosition(msg.fen, {
      level: msg.level,
      movetimeMs: msg.movetimeMs,
      seed: typeof id === 'number' ? id : 0,
      onInfo(info) {
        self.postMessage({
          type: 'info',
          id,
          depth: info.depth,
          nodes: info.nodes,
          evalCp: info.evalCp,
          pvUci: info.pvUci,
        });
      },
    });
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn('[ai.worker] search failed:', err && err.message ? err.message : err);
    }
    res = { uci: null, evalCp: 0, depth: 0, nodes: 0, mateIn: null, pvUci: [] };
  }

  self.postMessage({
    type: 'bestmove',
    id,
    uci: res.uci,
    evalCp: res.evalCp,
    depth: res.depth,
    nodes: res.nodes,
    mateIn: res.mateIn,
    pvUci: res.pvUci,
  });
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (ev) => handleMessage(ev.data);
}
