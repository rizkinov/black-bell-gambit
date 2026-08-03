/**
 * Every creature must import, build, and conform. Catches the failure that a
 * broken import produces: a game that will not boot at all.
 *
 *   node tests/creatures.mjs
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '..', 'src', 'gfx', 'characters');
const ids = readdirSync(dir)
  .filter((f) => f.endsWith('.js') && f !== 'index.js' && f !== '_parts.js')
  .map((f) => f.replace(/\.js$/, ''))
  .sort();

let fail = 0;
for (const id of ids) {
  try {
    const mod = await import(`../src/gfx/characters/${id}.js`);
    if (typeof mod.build !== 'function') throw new Error('no build() export');
    const rig = mod.build({ height: 1.5 });
    if (!rig?.geometry?.attributes?.position?.count) throw new Error('built nothing');
    console.log(`PASS  ${id.padEnd(24)} ${String(rig.triangles).padStart(5)} tris`);
  } catch (err) {
    fail++;
    console.log(`FAIL  ${id.padEnd(24)} ${err.message}`);
  }
}

// The index must also expose every one of them.
const { CREATURES } = await import('../src/gfx/characters/index.js');
for (const id of ids) {
  const key = id.startsWith('_') ? '__placeholder' : id;
  if (!CREATURES[key]) { fail++; console.log(`FAIL  index is missing "${key}" — run tools/gen_creature_index.mjs`); }
}

console.log(`\n${fail === 0 ? 'ALL GREEN' : 'FAILURES'}  —  ${ids.length - fail}/${ids.length} creatures`);
process.exit(fail === 0 ? 0 : 1);
