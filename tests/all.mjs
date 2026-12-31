/**
 * The whole headless suite, in one command.
 *
 *   node tests/all.mjs
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const dir = import.meta.dirname;
const suites = ['creatures.mjs', 'rig.mjs', 'board.mjs', 'sfx.mjs', 'perft.mjs', 'versus.mjs'];
let failed = 0;

for (const s of suites) {
  const r = spawnSync(process.execPath, [join(dir, s)], { encoding: 'utf8' });
  const tail = (r.stdout || '').trim().split('\n').pop() || '(no output)';
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.padEnd(16)} ${tail}`);
  if (!ok) {
    const lines = (r.stdout || '').split('\n').filter((l) => l.startsWith('FAIL'));
    for (const l of lines.slice(0, 12)) console.log(`        ${l}`);
    if (r.stderr) console.log(`        ${r.stderr.trim().split('\n').slice(0, 4).join('\n        ')}`);
  }
}

console.log(`\n${failed === 0 ? 'ALL SUITES GREEN' : `${failed} SUITE(S) FAILING`}`);
process.exit(failed === 0 ? 0 : 1);
