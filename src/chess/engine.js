/**
 * THE BLACK BELL — pure chess rules engine.
 * Zero imports. Zero DOM. Runs unchanged in Node and the browser.
 *
 * Board convention (frozen): 0 = a1, 7 = h1, 56 = a8, 63 = h8.
 * file = i & 7 (0=a..7=h), rank = i >> 3 (0 = rank 1 .. 7 = rank 8).
 */

export const WHITE = 0, BLACK = 1;
export const PAWN = 'p', KNIGHT = 'n', BISHOP = 'b', ROOK = 'r', QUEEN = 'q', KING = 'k';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILE_CHARS = 'abcdefgh';
const RANK_CHARS = '12345678';

const CR_WK = 1, CR_WQ = 2, CR_BK = 4, CR_BQ = 8;

const PROMO_TYPES = [QUEEN, ROOK, BISHOP, KNIGHT];
const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/* charCode -> 0..5 piece ordinal, for fast zobrist indexing. */
const TYPE_ORD = new Uint8Array(128);
TYPE_ORD[0x70] = 0; // p
TYPE_ORD[0x6e] = 1; // n
TYPE_ORD[0x62] = 2; // b
TYPE_ORD[0x72] = 3; // r
TYPE_ORD[0x71] = 4; // q
TYPE_ORD[0x6b] = 5; // k

function zbase(color, type) {
  return ((color * 6 + TYPE_ORD[type.charCodeAt(0)]) << 6);
}

/* ------------------------------------------------------------------ */
/* Geometry tables                                                     */
/* ------------------------------------------------------------------ */

// 0=N 1=NE 2=E 3=SE 4=S 5=SW 6=W 7=NW  → even index = orthogonal, odd = diagonal.
const DIR_DF = [0, 1, 1, 1, 0, -1, -1, -1];
const DIR_DR = [1, 1, 0, -1, -1, -1, 0, 1];
const ROOK_DIRS = [0, 2, 4, 6];
const BISHOP_DIRS = [1, 3, 5, 7];
const QUEEN_DIRS = [0, 1, 2, 3, 4, 5, 6, 7];

const RAYS = [];
for (let d = 0; d < 8; d++) {
  const per = new Array(64);
  for (let sq = 0; sq < 64; sq++) {
    const list = [];
    let f = (sq & 7) + DIR_DF[d], r = (sq >> 3) + DIR_DR[d];
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      list.push(r * 8 + f);
      f += DIR_DF[d];
      r += DIR_DR[d];
    }
    per[sq] = Uint8Array.from(list);
  }
  RAYS.push(per);
}

const KNIGHT_DF = [1, 2, 2, 1, -1, -2, -2, -1];
const KNIGHT_DR = [2, 1, -1, -2, -2, -1, 1, 2];
const KING_DF = [0, 1, 1, 1, 0, -1, -1, -1];
const KING_DR = [1, 1, 0, -1, -1, -1, 0, 1];

function leaperTable(dfs, drs) {
  const t = new Array(64);
  for (let sq = 0; sq < 64; sq++) {
    const list = [];
    const f0 = sq & 7, r0 = sq >> 3;
    for (let i = 0; i < dfs.length; i++) {
      const f = f0 + dfs[i], r = r0 + drs[i];
      if (f >= 0 && f < 8 && r >= 0 && r < 8) list.push(r * 8 + f);
    }
    t[sq] = Uint8Array.from(list);
  }
  return t;
}

const KNIGHT_MOVES = leaperTable(KNIGHT_DF, KNIGHT_DR);
const KING_MOVES = leaperTable(KING_DF, KING_DR);

/* PAWN_ATTACK_FROM[color][target] = squares a pawn of `color` attacks `target` from. */
const PAWN_ATTACK_FROM = [new Array(64), new Array(64)];
{
  const tmp = [[], []];
  for (let c = 0; c < 2; c++) for (let s = 0; s < 64; s++) tmp[c][s] = [];
  for (let sq = 0; sq < 64; sq++) {
    const f = sq & 7, r = sq >> 3;
    if (r < 7) {
      if (f > 0) tmp[WHITE][sq + 7].push(sq);
      if (f < 7) tmp[WHITE][sq + 9].push(sq);
    }
    if (r > 0) {
      if (f > 0) tmp[BLACK][sq - 9].push(sq);
      if (f < 7) tmp[BLACK][sq - 7].push(sq);
    }
  }
  for (let c = 0; c < 2; c++) for (let s = 0; s < 64; s++) PAWN_ATTACK_FROM[c][s] = Uint8Array.from(tmp[c][s]);
}

/* Castling-right mask: rights &= MASK[from] & MASK[to] after every move. */
const CASTLE_MASK = new Uint8Array(64).fill(15);
CASTLE_MASK[0] &= ~CR_WQ;
CASTLE_MASK[7] &= ~CR_WK;
CASTLE_MASK[4] &= ~(CR_WK | CR_WQ);
CASTLE_MASK[56] &= ~CR_BQ;
CASTLE_MASK[63] &= ~CR_BK;
CASTLE_MASK[60] &= ~(CR_BK | CR_BQ);

/* ------------------------------------------------------------------ */
/* Zobrist (two 32-bit halves)                                         */
/* ------------------------------------------------------------------ */

let _rngState = 0x1a2b3c4d | 0;
function rnd32() {
  let x = _rngState;
  x ^= x << 13; x |= 0;
  x ^= x >>> 17;
  x ^= x << 5; x |= 0;
  _rngState = x;
  return x;
}

const Z_PIECE0 = new Int32Array(12 * 64), Z_PIECE1 = new Int32Array(12 * 64);
const Z_CASTLE0 = new Int32Array(16), Z_CASTLE1 = new Int32Array(16);
const Z_EP0 = new Int32Array(8), Z_EP1 = new Int32Array(8);
for (let i = 0; i < Z_PIECE0.length; i++) { Z_PIECE0[i] = rnd32(); Z_PIECE1[i] = rnd32(); }
for (let i = 0; i < 16; i++) { Z_CASTLE0[i] = rnd32(); Z_CASTLE1[i] = rnd32(); }
for (let i = 0; i < 8; i++) { Z_EP0[i] = rnd32(); Z_EP1[i] = rnd32(); }
const Z_TURN0 = rnd32(), Z_TURN1 = rnd32();

/* ------------------------------------------------------------------ */
/* Game construction                                                   */
/* ------------------------------------------------------------------ */

function emptyGame() {
  return {
    board: new Array(64).fill(null),
    turn: WHITE,
    castling: { K: false, Q: false, k: false, q: false },
    epSquare: -1,
    halfmove: 0,
    fullmove: 1,
    history: [],
    kings: [-1, -1],
    _cr: 0,
    _epHash: -1,
    _h0: 0,
    _h1: 0,
    _undoPool: [],
    _genPool: [],
  };
}

function syncCastling(g) {
  const cr = g._cr, c = g.castling;
  c.K = (cr & CR_WK) !== 0;
  c.Q = (cr & CR_WQ) !== 0;
  c.k = (cr & CR_BK) !== 0;
  c.q = (cr & CR_BQ) !== 0;
}

/* The ep square only participates in the position key when a capture onto it
   is actually available — otherwise two "identical" positions would hash apart. */
function epHashFile(board, epSq, capturer) {
  if (epSq < 0) return -1;
  const from = PAWN_ATTACK_FROM[capturer][epSq];
  for (let i = 0; i < from.length; i++) {
    const p = board[from[i]];
    if (p !== null && p.type === PAWN && p.color === capturer) return epSq & 7;
  }
  return -1;
}

function computeHash(g) {
  let h0 = 0, h1 = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = g.board[sq];
    if (p === null) continue;
    const i = zbase(p.color, p.type) + sq;
    h0 ^= Z_PIECE0[i]; h1 ^= Z_PIECE1[i];
  }
  h0 ^= Z_CASTLE0[g._cr]; h1 ^= Z_CASTLE1[g._cr];
  if (g._epHash >= 0) { h0 ^= Z_EP0[g._epHash]; h1 ^= Z_EP1[g._epHash]; }
  if (g.turn === BLACK) { h0 ^= Z_TURN0; h1 ^= Z_TURN1; }
  g._h0 = h0; g._h1 = h1;
}

function fenError(msg) {
  throw new Error('Invalid FEN: ' + msg);
}

export function fromFEN(fen) {
  if (typeof fen !== 'string' || fen.trim() === '') fenError('not a string');
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) fenError('needs at least placement and side to move');

  const rows = parts[0].split('/');
  if (rows.length !== 8) fenError('placement must have 8 ranks');

  const g = emptyGame();
  for (let r = 0; r < 8; r++) {
    const row = rows[r];
    const rank = 7 - r;
    let file = 0;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch >= '1' && ch <= '8') {
        file += ch.charCodeAt(0) - 48;
        continue;
      }
      const lower = ch.toLowerCase();
      if ('pnbrqk'.indexOf(lower) < 0) fenError('bad piece "' + ch + '"');
      if (file > 7) fenError('rank ' + (rank + 1) + ' overflows');
      const color = ch === lower ? BLACK : WHITE;
      g.board[rank * 8 + file] = { type: lower, color };
      if (lower === KING) {
        if (g.kings[color] >= 0) fenError('two kings for one side');
        g.kings[color] = rank * 8 + file;
      }
      file++;
    }
    if (file !== 8) fenError('rank ' + (rank + 1) + ' has ' + file + ' files');
  }
  if (g.kings[WHITE] < 0 || g.kings[BLACK] < 0) fenError('missing king');

  const side = parts[1].toLowerCase();
  if (side !== 'w' && side !== 'b') fenError('side to move must be w or b');
  g.turn = side === 'w' ? WHITE : BLACK;

  const rights = parts.length > 2 ? parts[2] : '-';
  let cr = 0;
  if (rights !== '-') {
    for (let i = 0; i < rights.length; i++) {
      const ch = rights[i];
      if (ch === 'K') cr |= CR_WK;
      else if (ch === 'Q') cr |= CR_WQ;
      else if (ch === 'k') cr |= CR_BK;
      else if (ch === 'q') cr |= CR_BQ;
      else fenError('bad castling field "' + rights + '"');
    }
  }
  // Drop rights that the placement cannot support.
  if (!isPiece(g.board[4], KING, WHITE)) cr &= ~(CR_WK | CR_WQ);
  if (!isPiece(g.board[7], ROOK, WHITE)) cr &= ~CR_WK;
  if (!isPiece(g.board[0], ROOK, WHITE)) cr &= ~CR_WQ;
  if (!isPiece(g.board[60], KING, BLACK)) cr &= ~(CR_BK | CR_BQ);
  if (!isPiece(g.board[63], ROOK, BLACK)) cr &= ~CR_BK;
  if (!isPiece(g.board[56], ROOK, BLACK)) cr &= ~CR_BQ;
  g._cr = cr;
  syncCastling(g);

  const epField = parts.length > 3 ? parts[3] : '-';
  if (epField === '-') g.epSquare = -1;
  else {
    const sq = parseSquare(epField);
    if (sq < 0) fenError('bad en passant square "' + epField + '"');
    const r = sq >> 3;
    if (r !== 2 && r !== 5) fenError('en passant square on rank ' + (r + 1));
    // An ep square on the wrong side of the board for the mover is stale; drop it.
    g.epSquare = r === (g.turn === WHITE ? 5 : 2) ? sq : -1;
  }
  g._epHash = epHashFile(g.board, g.epSquare, g.turn);

  const hm = parts.length > 4 ? parseInt(parts[4], 10) : 0;
  const fm = parts.length > 5 ? parseInt(parts[5], 10) : 1;
  g.halfmove = Number.isFinite(hm) && hm >= 0 ? hm : 0;
  g.fullmove = Number.isFinite(fm) && fm >= 1 ? fm : 1;

  computeHash(g);
  return g;
}

function isPiece(p, type, color) {
  return p !== null && p !== undefined && p.type === type && p.color === color;
}

export function createGame(fen = START_FEN) {
  return fromFEN(fen);
}

export function toFEN(game) {
  const b = game.board;
  let out = '';
  for (let rank = 7; rank >= 0; rank--) {
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const p = b[rank * 8 + file];
      if (p === null) { empty++; continue; }
      if (empty > 0) { out += empty; empty = 0; }
      out += p.color === WHITE ? p.type.toUpperCase() : p.type;
    }
    if (empty > 0) out += empty;
    if (rank > 0) out += '/';
  }
  let rights = '';
  if (game.castling.K) rights += 'K';
  if (game.castling.Q) rights += 'Q';
  if (game.castling.k) rights += 'k';
  if (game.castling.q) rights += 'q';
  if (rights === '') rights = '-';
  const ep = game.epSquare >= 0 ? squareName(game.epSquare) : '-';
  return out + ' ' + (game.turn === WHITE ? 'w' : 'b') + ' ' + rights + ' ' + ep +
    ' ' + game.halfmove + ' ' + game.fullmove;
}

export function clone(game) {
  const g = emptyGame();
  const src = game.board, dst = g.board;
  for (let i = 0; i < 64; i++) {
    const p = src[i];
    dst[i] = p === null ? null : { type: p.type, color: p.color };
  }
  g.turn = game.turn;
  g._cr = game._cr;
  syncCastling(g);
  g.epSquare = game.epSquare;
  g._epHash = game._epHash;
  g.halfmove = game.halfmove;
  g.fullmove = game.fullmove;
  g.kings[0] = game.kings[0];
  g.kings[1] = game.kings[1];
  g._h0 = game._h0;
  g._h1 = game._h1;
  // Undo records are pooled per game and get rewritten as the source keeps
  // playing, so the clone must own copies or its repetition keys rot.
  const hist = game.history;
  for (let i = 0; i < hist.length; i++) {
    const s = hist[i];
    const mp = s.movedPiece, cp = s.captured;
    const d = {
      move: s.move,
      movedPiece: mp === null ? null : { type: mp.type, color: mp.color },
      captured: cp === null ? null : { type: cp.type, color: cp.color },
      capturedSquare: s.capturedSquare,
      rookFrom: s.rookFrom, rookTo: s.rookTo,
      turn: s.turn, cr: s.cr, epSquare: s.epSquare, epHash: s.epHash,
      halfmove: s.halfmove, fullmove: s.fullmove,
      hash0: s.hash0, hash1: s.hash1, kingW: s.kingW, kingB: s.kingB,
    };
    g._undoPool[i] = d;
    g.history.push(d);
  }
  return g;
}

/* ------------------------------------------------------------------ */
/* Attacks                                                             */
/* ------------------------------------------------------------------ */

export function isSquareAttacked(game, square, byColor) {
  if (square < 0 || square > 63) return false;
  const b = game.board;

  const pawns = PAWN_ATTACK_FROM[byColor][square];
  for (let i = 0; i < pawns.length; i++) {
    const p = b[pawns[i]];
    if (p !== null && p.color === byColor && p.type === PAWN) return true;
  }

  const knights = KNIGHT_MOVES[square];
  for (let i = 0; i < knights.length; i++) {
    const p = b[knights[i]];
    if (p !== null && p.color === byColor && p.type === KNIGHT) return true;
  }

  const kings = KING_MOVES[square];
  for (let i = 0; i < kings.length; i++) {
    const p = b[kings[i]];
    if (p !== null && p.color === byColor && p.type === KING) return true;
  }

  for (let d = 0; d < 8; d++) {
    const ray = RAYS[d][square];
    for (let i = 0; i < ray.length; i++) {
      const p = b[ray[i]];
      if (p === null) continue;
      if (p.color === byColor) {
        const t = p.type;
        if (t === QUEEN || ((d & 1) === 1 ? t === BISHOP : t === ROOK)) return true;
      }
      break;
    }
  }
  return false;
}

export function kingSquare(game, color) {
  return game.kings[color];
}

export function inCheck(game, color = game.turn) {
  return isSquareAttacked(game, game.kings[color], color ^ 1);
}

/* ------------------------------------------------------------------ */
/* Move generation                                                     */
/* ------------------------------------------------------------------ */

function newMove() {
  return {
    from: 0, to: 0, piece: PAWN, color: WHITE,
    captured: null, capturedSquare: null, promotion: null,
    castle: null, enPassant: false, double: false,
    san: '', uci: '',
  };
}

function push(out, n, from, to, piece, color, captured, capturedSquare, promotion, castle, enPassant, double) {
  let m = out[n];
  if (m === undefined) m = out[n] = newMove();
  m.from = from;
  m.to = to;
  m.piece = piece;
  m.color = color;
  m.captured = captured;
  m.capturedSquare = capturedSquare < 0 ? null : capturedSquare;
  m.promotion = promotion;
  m.castle = castle;
  m.enPassant = enPassant;
  m.double = double;
  m.san = '';
  m.uci = '';
  return n + 1;
}

function genPawn(game, out, n, sq, us) {
  const b = game.board;
  const r = sq >> 3, f = sq & 7;
  if (r === 0 || r === 7) return n;

  const fwd = us === WHITE ? 8 : -8;
  const startRank = us === WHITE ? 1 : 6;
  const promoRank = us === WHITE ? 7 : 0;

  const one = sq + fwd;
  if (b[one] === null) {
    if ((one >> 3) === promoRank) {
      for (let i = 0; i < 4; i++) n = push(out, n, sq, one, PAWN, us, null, -1, PROMO_TYPES[i], null, false, false);
    } else {
      n = push(out, n, sq, one, PAWN, us, null, -1, null, null, false, false);
      if (r === startRank) {
        const two = sq + fwd + fwd;
        if (b[two] === null) n = push(out, n, sq, two, PAWN, us, null, -1, null, null, false, true);
      }
    }
  }

  for (let d = -1; d <= 1; d += 2) {
    const nf = f + d;
    if (nf < 0 || nf > 7) continue;
    const to = sq + fwd + d;
    const tp = b[to];
    if (tp !== null) {
      if (tp.color === us) continue;
      if ((to >> 3) === promoRank) {
        for (let i = 0; i < 4; i++) n = push(out, n, sq, to, PAWN, us, tp.type, to, PROMO_TYPES[i], null, false, false);
      } else {
        n = push(out, n, sq, to, PAWN, us, tp.type, to, null, null, false, false);
      }
    } else if (to === game.epSquare) {
      n = push(out, n, sq, to, PAWN, us, PAWN, to - fwd, null, null, true, false);
    }
  }
  return n;
}

function genLeaper(game, out, n, sq, us, targets, type) {
  const b = game.board;
  for (let i = 0; i < targets.length; i++) {
    const to = targets[i];
    const tp = b[to];
    if (tp === null) n = push(out, n, sq, to, type, us, null, -1, null, null, false, false);
    else if (tp.color !== us) n = push(out, n, sq, to, type, us, tp.type, to, null, null, false, false);
  }
  return n;
}

function genSlider(game, out, n, sq, us, type) {
  const b = game.board;
  const dirs = type === ROOK ? ROOK_DIRS : type === BISHOP ? BISHOP_DIRS : QUEEN_DIRS;
  for (let di = 0; di < dirs.length; di++) {
    const ray = RAYS[dirs[di]][sq];
    for (let i = 0; i < ray.length; i++) {
      const to = ray[i];
      const tp = b[to];
      if (tp === null) { n = push(out, n, sq, to, type, us, null, -1, null, null, false, false); continue; }
      if (tp.color !== us) n = push(out, n, sq, to, type, us, tp.type, to, null, null, false, false);
      break;
    }
  }
  return n;
}

function genCastles(game, out, n, us) {
  const b = game.board;
  const cr = game._cr, them = us ^ 1;
  if (us === WHITE) {
    if (!isPiece(b[4], KING, WHITE)) return n;
    if ((cr & CR_WK) && b[5] === null && b[6] === null && isPiece(b[7], ROOK, WHITE) &&
        !isSquareAttacked(game, 4, them) && !isSquareAttacked(game, 5, them) && !isSquareAttacked(game, 6, them)) {
      n = push(out, n, 4, 6, KING, WHITE, null, -1, null, 'K', false, false);
    }
    if ((cr & CR_WQ) && b[3] === null && b[2] === null && b[1] === null && isPiece(b[0], ROOK, WHITE) &&
        !isSquareAttacked(game, 4, them) && !isSquareAttacked(game, 3, them) && !isSquareAttacked(game, 2, them)) {
      n = push(out, n, 4, 2, KING, WHITE, null, -1, null, 'Q', false, false);
    }
  } else {
    if (!isPiece(b[60], KING, BLACK)) return n;
    if ((cr & CR_BK) && b[61] === null && b[62] === null && isPiece(b[63], ROOK, BLACK) &&
        !isSquareAttacked(game, 60, them) && !isSquareAttacked(game, 61, them) && !isSquareAttacked(game, 62, them)) {
      n = push(out, n, 60, 62, KING, BLACK, null, -1, null, 'K', false, false);
    }
    if ((cr & CR_BQ) && b[59] === null && b[58] === null && b[57] === null && isPiece(b[56], ROOK, BLACK) &&
        !isSquareAttacked(game, 60, them) && !isSquareAttacked(game, 59, them) && !isSquareAttacked(game, 58, them)) {
      n = push(out, n, 60, 58, KING, BLACK, null, -1, null, 'Q', false, false);
    }
  }
  return n;
}

function genPseudo(game, out) {
  const b = game.board, us = game.turn;
  let n = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq];
    if (p === null || p.color !== us) continue;
    const t = p.type;
    if (t === PAWN) n = genPawn(game, out, n, sq, us);
    else if (t === KNIGHT) n = genLeaper(game, out, n, sq, us, KNIGHT_MOVES[sq], KNIGHT);
    else if (t === KING) n = genLeaper(game, out, n, sq, us, KING_MOVES[sq], KING);
    else n = genSlider(game, out, n, sq, us, t);
  }
  return genCastles(game, out, n, us);
}

/* Pools are keyed by history depth: at any one depth exactly one generation
   is live, so recursion never clobbers a parent's move list. */
function poolFor(game) {
  const p = game._genPool;
  const i = game.history.length;
  let a = p[i];
  if (a === undefined) a = p[i] = [];
  return a;
}

function takeUndo(game) {
  const p = game._undoPool;
  const i = game.history.length;
  let u = p[i];
  if (u === undefined) {
    u = p[i] = {
      move: null, movedPiece: null, captured: null, capturedSquare: -1,
      rookFrom: -1, rookTo: -1, turn: WHITE, cr: 0, epSquare: -1, epHash: -1,
      halfmove: 0, fullmove: 1, hash0: 0, hash1: 0, kingW: 4, kingB: 60,
    };
  }
  return u;
}

/* ------------------------------------------------------------------ */
/* Make / unmake                                                       */
/* ------------------------------------------------------------------ */

export function makeMove(game, move) {
  const b = game.board;
  const from = move.from, to = move.to;
  const mp = b[from];
  const us = mp.color, them = us ^ 1;
  const type = mp.type;

  const u = takeUndo(game);
  u.move = move;
  u.movedPiece = mp;
  u.turn = game.turn;
  u.cr = game._cr;
  u.epSquare = game.epSquare;
  u.epHash = game._epHash;
  u.halfmove = game.halfmove;
  u.fullmove = game.fullmove;
  u.hash0 = game._h0;
  u.hash1 = game._h1;
  u.kingW = game.kings[0];
  u.kingB = game.kings[1];
  u.rookFrom = -1;
  u.rookTo = -1;
  u.captured = null;
  u.capturedSquare = -1;

  let h0 = game._h0, h1 = game._h1;

  // Derived flags — robust even if a caller hands us a hand-built move.
  const isEp = type === PAWN && b[to] === null && (from & 7) !== (to & 7);
  const isDouble = type === PAWN && (to - from === 16 || from - to === 16);
  let castle = move.castle;
  if ((castle === null || castle === undefined) && type === KING && (from === 4 || from === 60)) {
    if (to - from === 2) castle = 'K';
    else if (from - to === 2) castle = 'Q';
    else castle = null;
  } else if (castle === undefined) castle = null;

  let cap = null, capSq = -1;
  if (isEp) { capSq = to + (us === WHITE ? -8 : 8); cap = b[capSq]; }
  else if (b[to] !== null) { capSq = to; cap = b[to]; }

  if (cap !== null) {
    const ci = zbase(cap.color, cap.type) + capSq;
    h0 ^= Z_PIECE0[ci]; h1 ^= Z_PIECE1[ci];
    b[capSq] = null;
    u.captured = cap;
    u.capturedSquare = capSq;
  }

  const fi = zbase(us, type) + from;
  h0 ^= Z_PIECE0[fi]; h1 ^= Z_PIECE1[fi];
  b[from] = null;

  let landed = mp;
  if (move.promotion) landed = { type: move.promotion, color: us };
  b[to] = landed;
  const ti = zbase(us, landed.type) + to;
  h0 ^= Z_PIECE0[ti]; h1 ^= Z_PIECE1[ti];

  if (castle !== null) {
    let rf, rt;
    if (castle === 'K') { rf = us === WHITE ? 7 : 63; rt = us === WHITE ? 5 : 61; }
    else { rf = us === WHITE ? 0 : 56; rt = us === WHITE ? 3 : 59; }
    b[rt] = b[rf];
    b[rf] = null;
    const ra = zbase(us, ROOK) + rf, rb = zbase(us, ROOK) + rt;
    h0 ^= Z_PIECE0[ra] ^ Z_PIECE0[rb];
    h1 ^= Z_PIECE1[ra] ^ Z_PIECE1[rb];
    u.rookFrom = rf;
    u.rookTo = rt;
  }

  if (type === KING) game.kings[us] = to;

  const ncr = game._cr & CASTLE_MASK[from] & CASTLE_MASK[to];
  if (ncr !== game._cr) {
    h0 ^= Z_CASTLE0[game._cr] ^ Z_CASTLE0[ncr];
    h1 ^= Z_CASTLE1[game._cr] ^ Z_CASTLE1[ncr];
    game._cr = ncr;
    syncCastling(game);
  }

  if (game._epHash >= 0) { h0 ^= Z_EP0[game._epHash]; h1 ^= Z_EP1[game._epHash]; }
  if (isDouble) {
    const ep = from + (us === WHITE ? 8 : -8);
    game.epSquare = ep;
    const eh = epHashFile(b, ep, them);
    game._epHash = eh;
    if (eh >= 0) { h0 ^= Z_EP0[eh]; h1 ^= Z_EP1[eh]; }
  } else {
    game.epSquare = -1;
    game._epHash = -1;
  }

  game.halfmove = (type === PAWN || cap !== null) ? 0 : game.halfmove + 1;
  if (us === BLACK) game.fullmove++;
  game.turn = them;
  h0 ^= Z_TURN0; h1 ^= Z_TURN1;

  game._h0 = h0;
  game._h1 = h1;
  game.history.push(u);
  return u;
}

export function unmakeMove(game, undo) {
  const b = game.board;
  const m = undo.move;
  const hist = game.history;
  if (hist.length > 0 && hist[hist.length - 1] === undo) hist.pop();
  else {
    const idx = hist.lastIndexOf(undo);
    if (idx >= 0) hist.length = idx;
  }

  b[m.to] = null;
  b[m.from] = undo.movedPiece;
  if (undo.rookFrom >= 0) {
    b[undo.rookFrom] = b[undo.rookTo];
    b[undo.rookTo] = null;
  }
  if (undo.captured !== null) b[undo.capturedSquare] = undo.captured;

  game.turn = undo.turn;
  game.epSquare = undo.epSquare;
  game._epHash = undo.epHash;
  game.halfmove = undo.halfmove;
  game.fullmove = undo.fullmove;
  if (game._cr !== undo.cr) { game._cr = undo.cr; syncCastling(game); }
  game._h0 = undo.hash0;
  game._h1 = undo.hash1;
  game.kings[0] = undo.kingW;
  game.kings[1] = undo.kingB;
}

/* ------------------------------------------------------------------ */
/* Legality                                                            */
/* ------------------------------------------------------------------ */

function hasLegalMove(game) {
  const out = poolFor(game);
  const n = genPseudo(game, out);
  const us = game.turn, them = us ^ 1;
  for (let i = 0; i < n; i++) {
    const u = makeMove(game, out[i]);
    const ok = !isSquareAttacked(game, game.kings[us], them);
    unmakeMove(game, u);
    if (ok) return true;
  }
  return false;
}

function buildSan(m, all) {
  if (m.castle === 'K') return 'O-O';
  if (m.castle === 'Q') return 'O-O-O';
  if (m.piece === PAWN) {
    let s = m.captured !== null
      ? FILE_CHARS[m.from & 7] + 'x' + squareName(m.to)
      : squareName(m.to);
    if (m.promotion) s += '=' + m.promotion.toUpperCase();
    return s;
  }
  let ambiguous = false, sameFile = false, sameRank = false;
  for (let i = 0; i < all.length; i++) {
    const o = all[i];
    if (o === m || o.piece !== m.piece || o.to !== m.to || o.from === m.from) continue;
    ambiguous = true;
    if ((o.from & 7) === (m.from & 7)) sameFile = true;
    if ((o.from >> 3) === (m.from >> 3)) sameRank = true;
  }
  let dis = '';
  if (ambiguous) {
    if (!sameFile) dis = FILE_CHARS[m.from & 7];
    else if (!sameRank) dis = RANK_CHARS[m.from >> 3];
    else dis = squareName(m.from);
  }
  return m.piece.toUpperCase() + dis + (m.captured !== null ? 'x' : '') + squareName(m.to);
}

export function legalMoves(game, opts) {
  const gen = [];
  const n = genPseudo(game, gen);
  const us = game.turn, them = us ^ 1;

  const legal = [], checks = [], mates = [];
  for (let i = 0; i < n; i++) {
    const m = gen[i];
    const u = makeMove(game, m);
    if (!isSquareAttacked(game, game.kings[us], them)) {
      const gives = isSquareAttacked(game, game.kings[them], us);
      legal.push(m);
      checks.push(gives);
      mates.push(gives ? !hasLegalMove(game) : false);
    }
    unmakeMove(game, u);
  }

  for (let i = 0; i < legal.length; i++) {
    const m = legal[i];
    m.uci = squareName(m.from) + squareName(m.to) + (m.promotion || '');
    m.san = buildSan(m, legal) + (mates[i] ? '#' : checks[i] ? '+' : '');
  }

  if (opts && typeof opts.square === 'number') {
    const sq = opts.square;
    const filtered = [];
    for (let i = 0; i < legal.length; i++) if (legal[i].from === sq) filtered.push(legal[i]);
    return filtered;
  }
  return legal;
}

export function moveFromUci(game, uci) {
  if (typeof uci !== 'string' || uci.length < 4) return null;
  const from = parseSquare(uci.slice(0, 2));
  const to = parseSquare(uci.slice(2, 4));
  if (from < 0 || to < 0) return null;
  const promo = uci.length > 4 ? uci[4].toLowerCase() : null;
  const moves = legalMoves(game);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.from === from && m.to === to && (m.promotion || null) === (promo || null)) return m;
  }
  if (promo === null) {
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.from === from && m.to === to && m.promotion === QUEEN) return m;
    }
  }
  return null;
}

function normalizeSan(s) {
  return String(s).trim()
    .replace(/^\d+\.+\s*/, '')
    .replace(/\s*e\.?p\.?$/i, '')
    .replace(/[!?]+$/, '')
    .replace(/0/g, 'O')
    .replace(/–|—/g, '-')
    .trim();
}

export function moveFromSan(game, san) {
  if (typeof san !== 'string') return null;
  const want = normalizeSan(san);
  const moves = legalMoves(game);
  for (let i = 0; i < moves.length; i++) if (moves[i].san === want) return moves[i];
  const bare = want.replace(/[+#]/g, '');
  for (let i = 0; i < moves.length; i++) if (moves[i].san.replace(/[+#]/g, '') === bare) return moves[i];
  return null;
}

/* ------------------------------------------------------------------ */
/* Draws and status                                                    */
/* ------------------------------------------------------------------ */

function insufficientMaterial(game) {
  const b = game.board;
  let wb = 0, wn = 0, bb = 0, bn = 0;
  let wbSq = -1, bbSq = -1;
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq];
    if (p === null) continue;
    const t = p.type;
    if (t === KING) continue;
    if (t === PAWN || t === ROOK || t === QUEEN) return false;
    if (t === BISHOP) {
      if (p.color === WHITE) { wb++; wbSq = sq; } else { bb++; bbSq = sq; }
    } else {
      if (p.color === WHITE) wn++; else bn++;
    }
  }
  const total = wb + wn + bb + bn;
  if (total === 0) return true;          // K vs K
  if (total === 1) return true;          // K+B vs K, K+N vs K
  if (total === 2 && wb === 1 && bb === 1) {
    return ((((wbSq & 7) + (wbSq >> 3)) & 1) === (((bbSq & 7) + (bbSq >> 3)) & 1));
  }
  return false;
}

function repetitionCount(game) {
  const h0 = game._h0, h1 = game._h1;
  const hist = game.history;
  let stop = hist.length - game.halfmove;
  if (stop < 0) stop = 0;
  let count = 1;
  for (let i = hist.length - 1; i >= stop; i--) {
    const u = hist[i];
    if (u.hash0 === h0 && u.hash1 === h1) count++;
  }
  return count;
}

export function gameStatus(game) {
  if (!hasLegalMove(game)) {
    if (inCheck(game, game.turn)) {
      return { over: true, result: game.turn === WHITE ? 'black' : 'white', reason: 'checkmate' };
    }
    return { over: true, result: 'draw', reason: 'stalemate' };
  }
  if (insufficientMaterial(game)) return { over: true, result: 'draw', reason: 'insufficient-material' };
  if (game.halfmove >= 100) return { over: true, result: 'draw', reason: 'fifty-move' };
  if (repetitionCount(game) >= 3) return { over: true, result: 'draw', reason: 'threefold' };
  return { over: false, result: null, reason: null };
}

/* ------------------------------------------------------------------ */
/* Perft and helpers                                                   */
/* ------------------------------------------------------------------ */

export function perft(game, depth) {
  if (depth <= 0) return 1;
  const out = poolFor(game);
  const n = genPseudo(game, out);
  const us = game.turn, them = us ^ 1;
  let nodes = 0;
  for (let i = 0; i < n; i++) {
    const u = makeMove(game, out[i]);
    if (!isSquareAttacked(game, game.kings[us], them)) {
      nodes += depth === 1 ? 1 : perft(game, depth - 1);
    }
    unmakeMove(game, u);
  }
  return nodes;
}

export function squareName(i) {
  if (i < 0 || i > 63) return '';
  return FILE_CHARS[i & 7] + RANK_CHARS[i >> 3];
}

export function parseSquare(name) {
  if (typeof name !== 'string' || name.length < 2) return -1;
  const f = FILE_CHARS.indexOf(name[0].toLowerCase());
  const r = RANK_CHARS.indexOf(name[1]);
  if (f < 0 || r < 0) return -1;
  return r * 8 + f;
}

export function pieceValue(type) {
  const v = PIECE_VALUES[type];
  return v === undefined ? 0 : v;
}
