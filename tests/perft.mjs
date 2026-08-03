/**
 * THE BLACK BELL — engine correctness bar.
 * Run with: node tests/perft.mjs
 * No dependencies. Prints one PASS/FAIL line per case, exits 1 on any failure.
 */

import * as ENGINE from '../src/chess/engine.js';
import {
  WHITE, BLACK, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, START_FEN,
  createGame, fromFEN, toFEN, clone, legalMoves, makeMove, unmakeMove,
  moveFromUci, moveFromSan, isSquareAttacked, inCheck, kingSquare,
  gameStatus, perft, squareName, parseSquare, pieceValue,
} from '../src/chess/engine.js';

let failures = 0;
let count = 0;

function pass(msg) { count++; console.log('PASS  ' + msg); }
function fail(msg, detail) {
  count++; failures++;
  console.log('FAIL  ' + msg + (detail === undefined ? '' : '  <-- ' + detail));
}
function ok(cond, msg, detail) { if (cond) pass(msg); else fail(msg, detail); }
function eq(actual, expected, msg) {
  if (actual === expected) pass(msg);
  else fail(msg, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}
function section(title) { console.log('\n--- ' + title + ' ---'); }

const POSITIONS = [
  { name: 'startpos', fen: START_FEN, expect: [20, 400, 8902, 197281, 4865609] },
  { name: 'kiwipete', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', expect: [48, 2039, 97862, 4085603] },
  { name: 'position3', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', expect: [14, 191, 2812, 43238, 674624] },
  { name: 'position4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', expect: [6, 264, 9467, 422333] },
  { name: 'position5', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', expect: [44, 1486, 62379, 2103487] },
];

/* ------------------------------------------------------------------ */
section('contract surface');

{
  const expected = [
    'BISHOP', 'BLACK', 'KING', 'KNIGHT', 'PAWN', 'QUEEN', 'ROOK', 'START_FEN', 'WHITE',
    'clone', 'createGame', 'fromFEN', 'gameStatus', 'inCheck', 'isSquareAttacked',
    'kingSquare', 'legalMoves', 'makeMove', 'moveFromSan', 'moveFromUci', 'parseSquare',
    'perft', 'pieceValue', 'squareName', 'toFEN', 'unmakeMove',
  ].sort();
  const actual = Object.keys(ENGINE).sort();
  eq(actual.join(','), expected.join(','), 'engine exports exactly the contract surface');
  eq(WHITE, 0, 'WHITE = 0');
  eq(BLACK, 1, 'BLACK = 1');
  eq(PAWN + KNIGHT + BISHOP + ROOK + QUEEN + KING, 'pnbrqk', 'piece type letters');
  eq(START_FEN, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'START_FEN');
}

/* ------------------------------------------------------------------ */
section('board convention');

eq(parseSquare('a1'), 0, 'parseSquare a1 = 0');
eq(parseSquare('h1'), 7, 'parseSquare h1 = 7');
eq(parseSquare('a8'), 56, 'parseSquare a8 = 56');
eq(parseSquare('h8'), 63, 'parseSquare h8 = 63');
eq(squareName(12), 'e2', 'squareName 12 = e2');
eq(squareName(0), 'a1', 'squareName 0 = a1');
eq(squareName(63), 'h8', 'squareName 63 = h8');
{
  let good = true;
  for (let i = 0; i < 64; i++) if (parseSquare(squareName(i)) !== i) good = false;
  ok(good, 'squareName/parseSquare round-trip for all 64 squares');
  const g = createGame();
  ok(g.board[0] && g.board[0].type === ROOK && g.board[0].color === WHITE, 'a1 holds the white rook at startpos');
  ok(g.board[4] && g.board[4].type === KING && g.board[4].color === WHITE, 'e1 holds the white king at startpos');
  ok(g.board[60] && g.board[60].type === KING && g.board[60].color === BLACK, 'e8 holds the black king at startpos');
  ok(g.board[63] && g.board[63].type === ROOK && g.board[63].color === BLACK, 'h8 holds the black rook at startpos');
  ok(g.board.length === 64, 'board is a 64-entry array');
  ok(g.board[24] === null, 'a4 is empty at startpos');
  eq(kingSquare(g, WHITE), 4, 'kingSquare(white) = 4');
  eq(kingSquare(g, BLACK), 60, 'kingSquare(black) = 60');
}
eq(pieceValue(PAWN), 1, 'pieceValue p = 1');
eq(pieceValue(KNIGHT), 3, 'pieceValue n = 3');
eq(pieceValue(BISHOP), 3, 'pieceValue b = 3');
eq(pieceValue(ROOK), 5, 'pieceValue r = 5');
eq(pieceValue(QUEEN), 9, 'pieceValue q = 9');
eq(pieceValue(KING), 0, 'pieceValue k = 0');

/* ------------------------------------------------------------------ */
section('FEN');

for (const p of POSITIONS) {
  const g = fromFEN(p.fen);
  eq(toFEN(g), p.fen, 'FEN round-trip: ' + p.name);
}
{
  let threw = false;
  try { fromFEN('not a fen'); } catch (e) { threw = true; }
  ok(threw, 'fromFEN throws on garbage');
  threw = false;
  try { fromFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1'); } catch (e) { threw = true; }
  ok(threw, 'fromFEN throws on 7 ranks');
  threw = false;
  try { fromFEN('8/8/8/8/8/8/8/8 w - - 0 1'); } catch (e) { threw = true; }
  ok(threw, 'fromFEN throws when a king is missing');
  threw = false;
  try { fromFEN('4k3/8/8/8/8/8/8/4K3 w - e4 0 1'); } catch (e) { threw = true; }
  ok(threw, 'fromFEN throws on an en passant square that cannot exist');
  eq(fromFEN('4k3/8/8/8/8/8/8/4K3 w - e3 0 1').epSquare, -1,
    'a stale en passant square for the wrong side is dropped');
  eq(fromFEN('4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1').castling.Q, false,
    'castling rights unsupported by the placement are dropped');
  eq(fromFEN('4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1').castling.K, true,
    'supported castling rights survive parsing');
  eq(fromFEN('4k3/8/8/8/8/8/8/4K3 w').halfmove, 0, 'a short FEN defaults the halfmove clock');
  eq(fromFEN('4k3/8/8/8/8/8/8/4K3 w').fullmove, 1, 'a short FEN defaults the fullmove number');
}
{
  const g = fromFEN(POSITIONS[1].fen);
  const c = clone(g);
  eq(toFEN(c), POSITIONS[1].fen, 'clone preserves FEN');
  const m = legalMoves(c)[0];
  makeMove(c, m);
  eq(toFEN(g), POSITIONS[1].fen, 'mutating a clone does not touch the original');
}

/* ------------------------------------------------------------------ */
section('perft');

for (const p of POSITIONS) {
  const g = fromFEN(p.fen);
  for (let d = 1; d <= p.expect.length; d++) {
    const t0 = Date.now();
    const n = perft(g, d);
    const secs = ((Date.now() - t0) / 1000).toFixed(2);
    if (n === p.expect[d - 1]) pass(`perft ${p.name} d${d} = ${n}  (${secs}s)`);
    else fail(`perft ${p.name} d${d}`, `expected ${p.expect[d - 1]}, got ${n}`);
  }
  eq(toFEN(g), p.fen, 'perft left ' + p.name + ' untouched');
}

/* ------------------------------------------------------------------ */
section('perft — additional published references');

const EXTRA_PERFT = [
  ['4k3/8/8/8/8/8/8/4K2R w K - 0 1', [15, 66, 1197, 7059, 133987]],
  ['4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', [16, 71, 1287, 7626, 145232]],
  ['4k2r/8/8/8/8/8/8/4K3 b k - 0 1', [15, 66, 1197, 7059, 133987]],
  ['r3k3/8/8/8/8/8/8/4K3 b q - 0 1', [16, 71, 1287, 7626, 145232]],
  ['4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', [26, 112, 3189, 17945, 532933]],
  ['r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1', [26, 112, 3189, 17945, 532933]],
  ['r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890, 3894594]],
  ['8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1', [15, 126, 1928, 13931, 206379]],
  ['4k2r/6K1/8/8/8/8/8/8 w k - 0 1', [3, 32, 134, 2073, 10485]],
  ['r3k3/1K6/8/8/8/8/8/8 w q - 0 1', [4, 49, 243, 3991, 20780]],
  ['8/8/8/8/8/K7/P7/k7 w - - 0 1', [3, 7, 43, 199, 1347]],
  ['K1k5/8/P7/8/8/8/8/8 w - - 0 1', [2, 6, 13, 63, 382]],
  ['8/8/2k5/5q2/5n2/8/5K2/8 b - - 0 1', [37, 183, 6559, 23527]],
  ['n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1', [24, 496, 9483, 182838]],
];

for (const [fen, expect] of EXTRA_PERFT) {
  const g = fromFEN(fen);
  const got = [];
  let good = true;
  for (let d = 1; d <= expect.length; d++) {
    const n = perft(g, d);
    got.push(n);
    if (n !== expect[d - 1]) good = false;
  }
  ok(good, 'perft ' + fen, 'expected [' + expect.join(', ') + '], got [' + got.join(', ') + ']');
}

/* ------------------------------------------------------------------ */
section('mirror symmetry (vertical flip + colour swap)');

// Flipping the board top-to-bottom and swapping colours is an exact symmetry of
// the rules: pawn direction, castling home squares and ep ranks all map cleanly.
// It is an independent check that nothing in the engine is colour-asymmetric.
function flipFen(fen) {
  const p = fen.trim().split(/\s+/);
  const swapCase = (s) => s.replace(/[a-zA-Z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  const rows = p[0].split('/').reverse().map(swapCase).join('/');
  const side = p[1] === 'w' ? 'b' : 'w';
  let rights = '-';
  if (p[2] && p[2] !== '-') {
    const s = swapCase(p[2]);
    rights = ['K', 'Q', 'k', 'q'].filter((c) => s.indexOf(c) >= 0).join('') || '-';
  }
  const ep = (p[3] && p[3] !== '-') ? p[3][0] + String(9 - Number(p[3][1])) : '-';
  return rows + ' ' + side + ' ' + rights + ' ' + ep + ' ' + (p[4] === undefined ? '0' : p[4]) +
    ' ' + (p[5] === undefined ? '1' : p[5]);
}

const MIRROR_FENS = POSITIONS.map((p) => p.fen).concat([
  'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10',
  '8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1',
  '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1',
  'n1n5/PPPk4/8/8/8/8/4Kppp/5N1N w - - 0 1',
  '8/8/8/8/8/8/6k1/4K2R w K - 0 1',
]);

for (const fen of MIRROR_FENS) {
  const flipped = flipFen(fen);
  if (flipFen(flipped) !== fen) { fail('flipFen is involutive for ' + fen, flipped); continue; }
  const a = fromFEN(fen), b = fromFEN(flipped);
  let good = true, detail = '';
  for (let d = 1; d <= 3; d++) {
    const na = perft(a, d), nb = perft(b, d);
    if (na !== nb) { good = false; detail = `d${d}: ${na} vs ${nb}`; break; }
  }
  // SAN sets must agree once the ranks are mirrored back.
  const sa = legalMoves(a).map((m) => m.san.replace(/([a-h])([1-8])/g, (s, f, r) => f + (9 - Number(r)))).sort().join(',');
  const sb = legalMoves(b).map((m) => m.san).sort().join(',');
  if (sa !== sb) { good = false; detail = detail || ('SAN sets differ:\n  ' + sa + '\n  ' + sb); }
  ok(good, 'flip symmetry through depth 3: ' + fen, detail);
}

/* ------------------------------------------------------------------ */
section('make/unmake is a perfect inverse');

function walkIdentity(fen, depth) {
  const g = fromFEN(fen);
  let bad = null;
  function rec(d) {
    if (d === 0 || bad !== null) return;
    const before = toFEN(g);
    const moves = legalMoves(g);
    for (const m of moves) {
      const u = makeMove(g, m);
      rec(d - 1);
      unmakeMove(g, u);
      const after = toFEN(g);
      if (after !== before) { bad = `${before} --${m.uci}--> restored as ${after}`; return; }
    }
  }
  rec(depth);
  return bad;
}

for (const p of POSITIONS) {
  const bad = walkIdentity(p.fen, 3);
  ok(bad === null, `make/unmake FEN identity to depth 3: ${p.name}`, bad);
}

/* ------------------------------------------------------------------ */
section('incremental position key stays consistent');

function walkHash(fen, depth) {
  const g = fromFEN(fen);
  let bad = null;
  function rec(d) {
    if (d === 0 || bad !== null) return;
    const moves = legalMoves(g);
    for (const m of moves) {
      const u = makeMove(g, m);
      const fresh = fromFEN(toFEN(g));
      if (fresh._h0 !== g._h0 || fresh._h1 !== g._h1) {
        bad = `after ${m.uci}: ${toFEN(g)}`;
      } else {
        rec(d - 1);
      }
      unmakeMove(g, u);
      if (bad !== null) return;
    }
  }
  rec(depth);
  return bad;
}

for (const p of POSITIONS) {
  const bad = walkHash(p.fen, 3);
  ok(bad === null, 'incremental hash matches a fresh parse to depth 3: ' + p.name, bad);
}

/* ------------------------------------------------------------------ */
section('SAN round-trip and disambiguation');

function sanRoundTrip(g, label) {
  const moves = legalMoves(g);
  const seen = new Map();
  let dupes = 0, sanBad = 0, uciBad = 0;
  for (const m of moves) {
    if (seen.has(m.san)) dupes++;
    seen.set(m.san, m);
    const bySan = moveFromSan(g, m.san);
    if (!bySan || bySan.from !== m.from || bySan.to !== m.to || bySan.promotion !== m.promotion) sanBad++;
    const byUci = moveFromUci(g, m.uci);
    if (!byUci || byUci.from !== m.from || byUci.to !== m.to || byUci.promotion !== m.promotion) uciBad++;
  }
  return { dupes, sanBad, uciBad, n: moves.length, label };
}

for (const p of POSITIONS) {
  const g = fromFEN(p.fen);
  const r = sanRoundTrip(g, p.name);
  ok(r.dupes === 0, `SAN is unambiguous for all ${r.n} moves: ${p.name}`, r.dupes + ' duplicates');
  ok(r.sanBad === 0, `moveFromSan round-trips every legal move: ${p.name}`, r.sanBad + ' failures');
  ok(r.uciBad === 0, `moveFromUci round-trips every legal move: ${p.name}`, r.uciBad + ' failures');
}

for (const p of POSITIONS) {
  const g = fromFEN(p.fen);
  let dupes = 0, sanBad = 0, uciBad = 0, nodes = 0;
  for (const m of legalMoves(g)) {
    const u = makeMove(g, m);
    const r = sanRoundTrip(g, p.name);
    dupes += r.dupes; sanBad += r.sanBad; uciBad += r.uciBad; nodes++;
    unmakeMove(g, u);
  }
  ok(dupes === 0 && sanBad === 0 && uciBad === 0,
    `SAN/UCI round-trip across all ${nodes} replies: ${p.name}`,
    `${dupes} dupes, ${sanBad} san, ${uciBad} uci`);
}

{
  // Nd3 / Nf3 / Nd7 all reach e5: file, rank and file+rank disambiguation at once.
  const g = fromFEN('k7/3N4/8/8/8/3N1N2/8/4K3 w - - 0 1');
  const toE5 = legalMoves(g).filter((m) => m.to === parseSquare('e5')).map((m) => m.san).sort();
  eq(toE5.join(','), 'N7e5,Nd3e5,Nfe5', 'disambiguation picks file, rank, then both');
}
{
  const g = fromFEN('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const sans = legalMoves(g).filter((m) => m.castle !== null).map((m) => m.san).sort();
  eq(sans.join(','), 'O-O,O-O-O', 'castling SAN is O-O / O-O-O');
}
{
  // Fool's mate delivered: '#'. And a plain check gets '+'.
  const g = fromFEN('rnbqkbnr/ppppp2p/8/5pp1/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3');
  const m = moveFromSan(g, 'Qh5#');
  ok(m !== null && m.san === 'Qh5#', "SAN carries '#' on mate", m ? m.san : 'null');
  const g2 = fromFEN('4k3/8/8/8/8/8/8/4KB2 w - - 0 1');
  const m2 = moveFromSan(g2, 'Bb5+');
  ok(m2 !== null && m2.san === 'Bb5+', "SAN carries '+' on check", m2 ? m2.san : 'null');
  ok(legalMoves(g2).filter((m) => m.san.endsWith('#')).length === 0, 'a check that is not mate never gets #');
}
{
  const g = fromFEN('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
  const m = moveFromSan(g, 'exd5');
  ok(m !== null && m.piece === PAWN && m.captured === PAWN && m.uci === 'e4d5', 'pawn capture SAN exd5');
}
{
  const g = fromFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  ok(moveFromSan(g, '1. e4') !== null, 'moveFromSan tolerates a move number prefix');
  ok(moveFromSan(g, 'e4!?') !== null, 'moveFromSan tolerates annotation glyphs');
  ok(moveFromSan(g, 'Qd5') === null, 'moveFromSan returns null for an illegal SAN');
  ok(moveFromUci(g, 'e2e5') === null, 'moveFromUci returns null for an illegal UCI');
  const e4 = moveFromUci(g, 'e2e4');
  ok(e4 !== null && e4.double === true && e4.san === 'e4' && e4.uci === 'e2e4', 'e2e4 is flagged as a double push');
}

/* ------------------------------------------------------------------ */
section('castling rules');

{
  const g = fromFEN('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const castles = legalMoves(g).filter((m) => m.castle !== null);
  eq(castles.length, 2, 'both castles available when nothing interferes');

  const oo = castles.find((m) => m.castle === 'K');
  const u = makeMove(g, oo);
  ok(g.board[6] && g.board[6].type === KING && g.board[5] && g.board[5].type === ROOK &&
     g.board[4] === null && g.board[7] === null, 'O-O relocates king to g1 and rook to f1');
  eq(g.castling.K, false, 'castling right K cleared after O-O');
  eq(g.castling.Q, false, 'castling right Q cleared after O-O');
  eq(kingSquare(g, WHITE), 6, 'king square tracked through castling');
  unmakeMove(g, u);
  eq(toFEN(g), '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'unmake restores a castling move exactly');

  const ooo = castles.find((m) => m.castle === 'Q');
  const u2 = makeMove(g, ooo);
  ok(g.board[2] && g.board[2].type === KING && g.board[3] && g.board[3].type === ROOK &&
     g.board[0] === null && g.board[4] === null, 'O-O-O relocates king to c1 and rook to d1');
  unmakeMove(g, u2);
  eq(toFEN(g), '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'unmake restores O-O-O exactly');
}
{
  const g = fromFEN('4r2k/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  eq(legalMoves(g).filter((m) => m.castle !== null).length, 0, 'cannot castle out of check');
}
{
  const g = fromFEN('4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const c = legalMoves(g).filter((m) => m.castle !== null).map((m) => m.castle);
  eq(c.join(','), 'Q', 'cannot castle through an attacked square (f1)');
}
{
  const g = fromFEN('4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const c = legalMoves(g).filter((m) => m.castle !== null).map((m) => m.castle);
  eq(c.join(','), 'Q', 'cannot castle into check (g1)');
}
{
  const g = fromFEN('2r1k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const c = legalMoves(g).filter((m) => m.castle !== null).map((m) => m.castle);
  eq(c.join(','), 'K', 'cannot castle queenside through an attacked c1');
}
{
  const g = fromFEN('1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const c = legalMoves(g).filter((m) => m.castle !== null).map((m) => m.castle).sort();
  eq(c.join(','), 'K,Q', 'b1 may be attacked and queenside castling stays legal');
}
{
  const g = fromFEN('4k3/8/8/8/8/8/8/Rn2K1nR w KQ - 0 1');
  eq(legalMoves(g).filter((m) => m.castle !== null).length, 0, 'cannot castle through occupied squares');
}
{
  // Rook captured on its home square kills that right.
  const g = fromFEN('4k3/8/8/8/8/8/6b1/R3K2R b KQ - 0 1');
  const m = moveFromUci(g, 'g2h1');
  ok(m !== null, 'Bxh1 is available');
  makeMove(g, m);
  eq(g.castling.K, false, 'capturing the h1 rook clears the K right');
  eq(g.castling.Q, true, 'capturing the h1 rook leaves the Q right');
}
{
  const g = fromFEN('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const m = moveFromUci(g, 'a1a2');
  makeMove(g, m);
  eq(g.castling.Q, false, 'moving the a1 rook clears the Q right');
  eq(g.castling.K, true, 'moving the a1 rook leaves the K right');
}
{
  const g = fromFEN('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
  const m = moveFromUci(g, 'e1e2');
  const u = makeMove(g, m);
  eq(g.castling.K, false, 'moving the king clears K');
  eq(g.castling.Q, false, 'moving the king clears Q');
  unmakeMove(g, u);
  eq(g.castling.K && g.castling.Q, true, 'unmake restores castling rights');
}

/* ------------------------------------------------------------------ */
section('en passant');

{
  const g = fromFEN('8/8/8/3pP3/8/8/K6k/8 w - d6 0 1');
  const m = legalMoves(g, { square: parseSquare('e5') }).find((x) => x.to === parseSquare('d6'));
  ok(m !== undefined, 'en passant capture is generated');
  if (m) {
    eq(m.enPassant, true, 'move is flagged as en passant');
    eq(m.captured, PAWN, 'en passant records the captured pawn type');
    eq(m.capturedSquare, parseSquare('d5'), 'en passant capturedSquare differs from `to`');
    eq(m.san, 'exd6', 'en passant SAN is exd6');
    const u = makeMove(g, m);
    ok(g.board[parseSquare('d5')] === null && g.board[parseSquare('d6')] !== null, 'en passant removes the passed pawn');
    unmakeMove(g, u);
    eq(toFEN(g), '8/8/8/3pP3/8/8/K6k/8 w - d6 0 1', 'unmake restores the en passant victim');
  }
}
{
  // Discovered check along the 5th rank makes exd6 illegal.
  const g = fromFEN('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
  const fromE5 = legalMoves(g, { square: parseSquare('e5') });
  ok(!fromE5.some((m) => m.to === parseSquare('d6')), 'en passant that exposes the king is rejected');
  ok(fromE5.some((m) => m.to === parseSquare('e6')), 'the quiet push e5-e6 is still legal');
}
{
  const g = fromFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  makeMove(g, moveFromUci(g, 'e2e4'));
  eq(g.epSquare, parseSquare('e3'), 'double push sets the en passant square');
  makeMove(g, moveFromUci(g, 'a7a5'));
  eq(g.epSquare, parseSquare('a6'), 'the en passant square updates every ply');
  makeMove(g, moveFromUci(g, 'e4e5'));
  eq(g.epSquare, -1, 'a single push clears the en passant square');
}

/* ------------------------------------------------------------------ */
section('promotion');

{
  const g = fromFEN('8/P7/8/8/8/8/8/K6k w - - 0 1');
  const promos = legalMoves(g, { square: parseSquare('a7') });
  eq(promos.length, 4, 'a pawn on the 7th has exactly four promotions');
  const kinds = promos.map((m) => m.promotion).sort().join(',');
  eq(kinds, 'b,n,q,r', 'under-promotion to N, B and R is offered');
  const sans = promos.map((m) => m.san.replace(/[+#]/g, '')).sort().join(',');
  eq(sans, 'a8=B,a8=N,a8=Q,a8=R', 'promotion SAN carries the =piece suffix');
  const ucis = promos.map((m) => m.uci).sort().join(',');
  eq(ucis, 'a7a8b,a7a8n,a7a8q,a7a8r', 'promotion UCI carries the piece letter');

  const knight = promos.find((m) => m.promotion === KNIGHT);
  const u = makeMove(g, knight);
  const p = g.board[parseSquare('a8')];
  ok(p !== null && p.type === KNIGHT && p.color === WHITE, 'under-promotion places a knight');
  unmakeMove(g, u);
  const back = g.board[parseSquare('a7')];
  ok(back !== null && back.type === PAWN, 'unmake restores the pawn after a promotion');
  eq(toFEN(g), '8/P7/8/8/8/8/8/K6k w - - 0 1', 'unmake restores the FEN after a promotion');
}
{
  const g = fromFEN('1n6/P7/8/8/8/8/8/K6k w - - 0 1');
  const caps = legalMoves(g, { square: parseSquare('a7') }).filter((m) => m.captured !== null);
  eq(caps.length, 4, 'capture-promotions are generated');
  eq(caps.map((m) => m.san.replace(/[+#]/g, '')).sort().join(','), 'axb8=B,axb8=N,axb8=Q,axb8=R', 'capture-promotion SAN');
}

/* ------------------------------------------------------------------ */
section('checks, pins, mate and stalemate');

{
  const g = fromFEN('4k3/8/8/8/8/8/4R3/4K3 b - - 0 1');
  ok(inCheck(g, BLACK), 'inCheck detects a rook check');
  ok(isSquareAttacked(g, parseSquare('e8'), WHITE), 'isSquareAttacked agrees');
  ok(!inCheck(g, WHITE), 'the checking side is not itself in check');
}
{
  // Knight on e2 pinned against e1 by the rook on e8.
  const g = fromFEN('4rk2/8/8/8/8/8/4N3/4K3 w - - 0 1');
  ok(!inCheck(g, WHITE), 'the pinning rook is blocked, so white is not in check');
  eq(legalMoves(g, { square: parseSquare('e2') }).length, 0, 'a pinned knight has no legal moves');
}
{
  const g = fromFEN('4rk2/8/8/8/8/8/4R3/4K3 w - - 0 1');
  const moves = legalMoves(g, { square: parseSquare('e2') });
  ok(moves.length === 6 && moves.every((m) => (m.to & 7) === 4), 'a pinned rook may only move along the pin ray',
    moves.map((m) => m.uci).join(' '));
}
{
  // Only the king may move out of a double check.
  const g = fromFEN('4k3/8/8/8/8/3n4/8/4K2r w - - 0 1');
  const moves = legalMoves(g);
  ok(moves.length > 0 && moves.every((m) => m.piece === KING), 'double check forces a king move',
    moves.map((m) => m.san).join(' '));
}
{
  const g = fromFEN('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
  const st = gameStatus(g);
  eq(st.over, true, "fool's mate is over");
  eq(st.result, 'black', "fool's mate is won by black");
  eq(st.reason, 'checkmate', "fool's mate reason is checkmate");
  eq(legalMoves(g).length, 0, 'a checkmated side has no legal moves');
}
{
  const g = fromFEN('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  const st = gameStatus(g);
  eq(st.over, true, 'stalemate is over');
  eq(st.result, 'draw', 'stalemate is a draw');
  eq(st.reason, 'stalemate', 'stalemate reason');
  ok(!inCheck(g, BLACK), 'a stalemated king is not in check');
}
{
  const g = fromFEN(START_FEN);
  const st = gameStatus(g);
  eq(st.over, false, 'the starting position is not over');
  eq(st.result, null, 'the starting position has no result');
  eq(st.reason, null, 'the starting position has no reason');
}

/* ------------------------------------------------------------------ */
section('threefold repetition');

{
  const g = createGame();
  const line = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'];
  const statuses = [];
  for (const uci of line) {
    const m = moveFromUci(g, uci);
    if (m === null) { fail('threefold line move ' + uci + ' was illegal'); break; }
    makeMove(g, m);
    statuses.push(gameStatus(g));
  }
  ok(statuses.slice(0, 7).every((s) => !s.over), 'no draw before the third occurrence');
  const last = statuses[statuses.length - 1];
  eq(last.over, true, 'threefold repetition ends the game');
  eq(last.result, 'draw', 'threefold repetition is a draw');
  eq(last.reason, 'threefold', 'threefold repetition reason');
  eq(toFEN(g).split(' ').slice(0, 4).join(' '),
    START_FEN.split(' ').slice(0, 4).join(' '),
    'the repeated position really is the starting position');
}
{
  // A pawn move between repetitions resets the window and clears the claim.
  const g = createGame();
  for (const uci of ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1']) makeMove(g, moveFromUci(g, uci));
  makeMove(g, moveFromUci(g, 'd7d5'));
  eq(gameStatus(g).over, false, 'an irreversible move breaks the repetition window');
}
{
  // Regression: undo records are pooled per game, so a clone must own copies of
  // the history or the source rewinding and replaying rots the clone's keys.
  const g = createGame();
  for (const uci of ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6']) makeMove(g, moveFromUci(g, uci));
  const c = clone(g);
  const before = c.history.map((h) => h.hash0 + ':' + h.hash1).join('|');
  eq(c.history.length, 6, 'a clone carries the repetition history');

  while (g.history.length) unmakeMove(g, g.history[g.history.length - 1]);
  for (const uci of ['e2e4', 'e7e5', 'd2d4', 'e5d4', 'g1f3', 'b8c6']) makeMove(g, moveFromUci(g, uci));

  eq(c.history.map((h) => h.hash0 + ':' + h.hash1).join('|'), before,
    'the source replaying does not rewrite the clone history');
  makeMove(c, moveFromUci(c, 'f3g1'));
  eq(gameStatus(c).over, false, 'the clone claims nothing one ply early');
  makeMove(c, moveFromUci(c, 'f6g8'));
  eq(gameStatus(c).reason, 'threefold', 'the clone still detects threefold');
  eq(toFEN(g), 'r1bqkbnr/pppp1ppp/2n5/8/3pP3/5N2/PPP2PPP/RNBQKB1R w KQkq - 2 4',
    'the source game is unaffected by the clone');
}

/* ------------------------------------------------------------------ */
section('fifty-move rule');

{
  const g = fromFEN('8/8/3k4/8/8/3K4/8/7R w - - 99 80');
  eq(gameStatus(g).over, false, 'not yet a draw at 99 halfmoves');
  makeMove(g, moveFromUci(g, 'h1h2'));
  eq(g.halfmove, 100, 'a quiet move takes the halfmove clock to 100');
  const st = gameStatus(g);
  eq(st.over, true, 'the fifty-move rule ends the game');
  eq(st.result, 'draw', 'the fifty-move rule is a draw');
  eq(st.reason, 'fifty-move', 'fifty-move reason');
}
{
  const g = fromFEN('8/2p5/3k4/8/8/3K4/8/7R w - - 99 80');
  makeMove(g, moveFromUci(g, 'h1h2'));
  const u = makeMove(g, moveFromUci(g, 'c7c5'));
  eq(g.halfmove, 0, 'a pawn move resets the halfmove clock');
  eq(gameStatus(g).over, false, 'a pawn move cancels the fifty-move claim');
  unmakeMove(g, u);
  eq(g.halfmove, 100, 'unmake restores the halfmove clock');
}

/* ------------------------------------------------------------------ */
section('insufficient material');

const MATERIAL_CASES = [
  ['8/8/8/4k3/8/8/4K3/8 w - - 0 1', true, 'K vs K'],
  ['8/8/8/4k3/8/8/4KB2/8 w - - 0 1', true, 'K+B vs K'],
  ['8/8/8/4k3/8/8/4KN2/8 w - - 0 1', true, 'K+N vs K'],
  ['8/8/8/4k3/8/8/4Kb2/8 w - - 0 1', true, 'K vs K+B'],
  ['5b2/8/8/4k3/8/8/2K5/2B5 w - - 0 1', true, 'K+B vs K+B on the same colour'],
  ['6b1/8/8/4k3/8/8/2K5/2B5 w - - 0 1', false, 'K+B vs K+B on opposite colours'],
  ['8/8/8/4k3/8/8/3NKN2/8 w - - 0 1', false, 'K+N+N vs K'],
  ['8/8/8/4k3/8/8/4KR2/8 w - - 0 1', false, 'K+R vs K'],
  ['8/8/8/4k3/8/8/4KP2/8 w - - 0 1', false, 'K+P vs K'],
];
for (const [fen, expected, label] of MATERIAL_CASES) {
  const st = gameStatus(fromFEN(fen));
  const got = st.over && st.reason === 'insufficient-material';
  ok(got === expected, `insufficient material ${expected ? 'draws' : 'does not draw'}: ${label}`,
    'status = ' + JSON.stringify(st));
}

/* ------------------------------------------------------------------ */
section('legalMoves options');

{
  const g = createGame();
  eq(legalMoves(g).length, 20, 'startpos has 20 legal moves');
  eq(legalMoves(g, { square: parseSquare('e2') }).length, 2, 'e2 has two moves');
  eq(legalMoves(g, { square: parseSquare('b1') }).length, 2, 'b1 has two moves');
  eq(legalMoves(g, { square: parseSquare('e4') }).length, 0, 'an empty square has no moves');
  eq(legalMoves(g, { square: parseSquare('e7') }).length, 0, 'an enemy square has no moves');
  eq(legalMoves(g, { square: 999 }).length, 0, 'an out-of-range square has no moves');
  const all = legalMoves(g);
  ok(all.every((m) => m.color === WHITE && m.san.length > 0 && m.uci.length >= 4), 'every move carries color, san and uci');
}

/* ------------------------------------------------------------------ */
console.log('\n' + (failures === 0 ? 'ALL GREEN' : 'RED') + `  —  ${count - failures}/${count} checks passed`);
if (failures > 0) process.exit(1);
process.exit(0);
