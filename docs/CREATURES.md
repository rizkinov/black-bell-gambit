# creature builders — contract

Each of the twelve chess pieces is an **original procedural Three.js creature**:
a skinned, articulated body built from primitives, one draw call, real bone
chains. The 2D reference art is *art direction only* — you are matching its
silhouette, palette and attitude, not tracing it.

Read these before writing anything:

- `src/gfx/rig.js` — `RigBuilder`, the three skeletons, the shared material.
- `src/gfx/characters/_parts.js` — the shared dressing library.
- `src/gfx/characters/oathward_knight.js` — **the reference implementation**.
  Match its density, structure and comment style.
- `src/data/palettes.js` — colours sampled from the reference art, keyed by id.
- `assets/derived/pieces/<id>.png` — **look at this image** before you build.

## The file you write

`src/gfx/characters/<id>.js`, exporting exactly one function:

```js
import { RigBuilder, HUMANOID } from '../rig.js';       // or QUADRUPED / SPECTRE
import P from '../../data/palettes.js';
import { torso, helm, arms, legs /* … */ } from './_parts.js';

export function build({ height = 1.5 } = {}) {
  const p = P.<id>;
  const b = new RigBuilder(HUMANOID, { color: /* base */ });
  // …geometry…
  b.socket('weapon',  'handR',  { pos: [0, 0.3, 0] });
  b.socket('contact', 'chest',  { pos: [0, 0, 0.22] });
  b.socket('vfx',     'chest',  { pos: [0, 0.02, 0] });
  b.socket('eye',     'head',   { pos: [0, 0.02, 0.06] });
  b.socket('ground',  'root',   { pos: [0, 0, 0] });
  return b.build({ height });
}
```

## Authoring units

Build as if the creature were **exactly 1.0 tall**. `build({height})` scales
once at the end and plants ground contact at `y = 0`. Never hardcode world
sizes. `+Y` up, `+Z` forward (the direction the creature faces).

## Hard requirements

1. **Skeleton**: use `HUMANOID`, `QUADRUPED`, or `SPECTRE` from `rig.js`. Do not
   invent a skeleton — the animation system poses these bone names by name.
2. **Sockets**: exactly these five, all required: `weapon`, `contact`, `vfx`,
   `eye`, `ground`. A creature with no weapon still places `weapon` where its
   strike originates (a jaw, a fist, a lantern).
3. **Triangles**: between 300 and 3000. Under 300 means you under-built it.
4. **Colour**: at least 6 distinct colours from the creature's own palette
   entry. Use `p.bands.*`, `p.mid`, `p.dark`, `p.light`, `p.accent`, and
   `p.palette[]`. Hardcode a hex only when the reference clearly shows a colour
   the sampler missed; say so in a comment.
5. **Emissive**: at least one glowing element (`emissive:` + `emissiveIntensity:`)
   — eyes, a lantern, a rune, coals. This is what makes them read in the dark.
6. **Silhouette**: readable from above at board distance. Asymmetry, spikes,
   hunches and held objects are what separate a rook from a bishop at a glance.
7. No per-build randomness that changes between runs. Use `wobble(seed)` from
   `_parts.js` if you want variation — it is deterministic.

## Verify before reporting

```
node tools/check_creature.mjs <id>
```

It builds the creature, prints the metrics, and fails loudly on any breach of
the contract above. Iterate until it prints `OK`.

## Roster

| id | skeleton | piece | who it is |
|---|---|---|---|
| `oathward_knight` | HUMANOID | king (Oathbound) | **done — the reference** |
| `sorcerer` | HUMANOID | queen (Oathbound) | red-robed evensong arcanist, staff, hood |
| `ashstrider` | HUMANOID | bishop (Oathbound) | hooded ash-walker, bow/blade, cold accent |
| `mire_bulwark` | HUMANOID | rook (Oathbound) | squat armoured wall of a thing, tower shield |
| `briar_hound` | QUADRUPED | knight (Oathbound) | thorn-covered beast, low and fast |
| `gravebound_stalker` | HUMANOID | pawn (Oathbound) | lean grave-risen skirmisher, hooked blade |
| `bell_warden` | HUMANOID | king (Tollveil) | the boss: bronze plate, a bell, a great sword |
| `tollveil_wraith` | SPECTRE | queen (Tollveil) | no legs, torn veil, reaching arms |
| `cinder_seer` | HUMANOID | bishop (Tollveil) | burnt caster, coals for eyes, ember staff |
| `iron_penitent` | HUMANOID | rook (Tollveil) | chained brute, iron mask, heavy maul |
| `rimefen_hound` | QUADRUPED | knight (Tollveil) | frost-rimed hound, icy spines |
| `lantern_wretch` | HUMANOID | pawn (Tollveil) | stooped wretch dragging a lantern |
| `hollow_lantern_warden` | HUMANOID | herald (spare) | tall hollow warden, lantern on a pole |

## Style

Terse, production JS. Sparse comments — one line naming the intent of a block,
not a description of the code. No TODOs, no stubs, no elision.
