/**
 * Where the causeway puts things.
 *
 *   node tests/board.mjs
 *
 * The stain canvas is drawn in 2D and read as a texture, and the two do not
 * agree about which way up they are: CanvasTexture flips the image on upload,
 * so the texture's v = 0 is the canvas's last row. Getting that backwards is
 * invisible in the code and unmistakable on screen — every drop lands on the
 * far side of the board, rank mirrored, file correct — and it shipped that way.
 *
 * No canvas, no renderer, no screen: the mapping is arithmetic, so it is pinned
 * here, against the same tileToWorld the rest of the game moves bodies with.
 */
import { bloodCanvasPoint, tileToWorld, TILE } from '../src/gfx/board.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${extra}`); }
};

const SIZE = 1024;
const SQ = SIZE / 8;
const NAMES = 'abcdefgh';
const sq = (name) => NAMES.indexOf(name[0]) + (Number(name[1]) - 1) * 8;

/** The canvas cell a square's centre should paint into, counting from the top-left. */
const cell = (name) => {
  const w = tileToWorld(sq(name));
  const p = bloodCanvasPoint(w.x, w.z, SIZE);
  return p && { col: Math.floor(p.cx / SQ), row: Math.floor(p.cy / SQ) };
};

console.log('\n── a stain lands on the square it was spilled on ──');
// The canvas is sampled by a plane whose v runs from the far rank to the near
// one, and flipY turns that into: rank 1 at the BOTTOM of the canvas, rank 8 at
// the top. Files run a..h left to right either way.
for (const [name, col, row] of [
  ['a1', 0, 7], ['h1', 7, 7],
  ['a8', 0, 0], ['h8', 7, 0],
  ['e4', 4, 4], ['d5', 3, 3],
]) {
  const c = cell(name);
  ok(`${name} -> canvas cell (${col},${row})`, c && c.col === col && c.row === row, JSON.stringify(c));
}

console.log('\n── the two axes are not swapped, and neither is mirrored ──');
// The specific failure this exists for: a1 painting where a8 should be.
ok('a1 and a8 are not the same cell', cell('a1').row !== cell('a8').row);
ok('rank 1 is below rank 8 on the canvas', cell('a1').row > cell('a8').row,
  `${cell('a1').row} vs ${cell('a8').row}`);
ok('the a-file is left of the h-file', cell('a4').col < cell('h4').col);
ok('a rank step moves one cell', Math.abs(cell('d4').row - cell('d5').row) === 1);
ok('a file step moves one cell', Math.abs(cell('d4').col - cell('e4').col) === 1);

console.log('\n── off the board is off the canvas ──');
ok('well past the a-file is refused', bloodCanvasPoint(-TILE * 5, 0, SIZE) === null);
ok('well past the eighth rank is refused', bloodCanvasPoint(0, -TILE * 5, SIZE) === null);
ok('a drop just over the rim still marks the stones',
  bloodCanvasPoint(TILE * 4.2, TILE * 4.2, SIZE) !== null);

console.log(`\n${fail === 0 ? 'ALL GREEN' : 'FAILURES'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
