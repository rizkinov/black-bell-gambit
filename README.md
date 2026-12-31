# The Black Bell Gambit

A grim 3D chess game. Two undead hosts settle an oath on an ash-choked causeway,
one flagstone at a time. Every capture is a fight, and the causeway keeps the
blood.

Built with art and music from the [Vesperfall asset ledger](https://vesperfall.mengto.chatgpt.site/asset-catalog)
and the game-development skills from [MengTo/Skills](https://github.com/MengTo/Skills).

```
node serve.mjs        # then open http://localhost:8173/
```

No build step, no npm install, no CDN. Three.js is vendored.

---

## What it is

- **Full chess.** Legal move generation verified against reference perft to
  depth 5 on six positions, plus castling rights, en passant, under-promotion,
  SAN disambiguation, threefold, fifty-move and insufficient material.
- **A real opponent.** Negamax + alpha-beta with PVS, quiescence, transposition
  table, killers/history, null-move, LMR and a tapered evaluation — in a Web
  Worker, so the board never stutters while it thinks. Five difficulty levels.
- **Twelve procedural creatures.** No imported meshes: every piece is original
  Three.js geometry, rigidly skinned to a named bone hierarchy, merged to a
  single draw call, coloured from palettes sampled out of the reference art.
- **Articulated combat.** Idle, walk, windup, strike, recover, hurt, death,
  dissolve, spawn and guard — layered, crossfaded, with two-bone foot IK so the
  planted foot does not slide, spring-damped cloth and tails, and head tracking.
- **Gore.** Arterial spray that lands and stays, gore chunks with physics, blood
  that runs down a body as it dies, corpses that stay on the stones, and a
  drying pass so the board still reads as a board after twenty kills.
- **Versus.** Two people on one causeway, by a four-letter code. The server
  keeps the list of moves and a direct line only makes it faster, so a game
  survives bad networks, hidden tabs and reloads. Nothing is lost on a timer:
  a seat waits for its player, and only after two minutes of silence may the
  other side claim the game.
- **Sound.** Thirty-six cues, all synthesised at runtime — cracked bells, bone,
  gristle, stone — plus the four movements as an adaptive score.

## Layout

```
index.html          the game
rigview.html        creature viewer: poses, contact sheet, metrics
serve.mjs           zero-dependency dev server: static files, and versus on a store in memory
api/                versus.js — rooms, moves and signalling (Vercel + Upstash Redis)
vendor/             three.js r185
assets/             licensed source art, plus derived sprites and keyed VFX
src/
  chess/            engine.js (pure rules), ai.worker.js (search)
  gfx/              rig.js, anim.js, pieces.js, board.js, vfx.js, postfx.js, camera.js
  gfx/characters/   one file per creature + the shared part library
  audio/            sfx.js (synthesised), music.js (adaptive score)
  net/              versus.js (the match), peer-link.js (the direct line)
  ui/               hud.js
  data/             manifest.js (authored content) + generated palettes/metadata
  dev/              audit.js — the quality harness
tools/              asset preprocessing, palette extraction, creature validation
tests/              headless suites
docs/               CONTRACTS.md, CREATURES.md
```

## Verifying it

```
node tests/all.mjs                      # engine perft, rig conformance, creatures, versus
node tools/check_creature.mjs <id> 1.5  # one creature against the contract
```

Versus needs no credentials here: `node serve.mjs`, two tabs, and one of them
gives the other the code. Deployed, it wants `KV_REST_API_URL` and
`KV_REST_API_TOKEN` (or the `UPSTASH_REDIS_REST_*` pair), and for players on
mobile networks a relay in `TURN_URLS`, `TURN_USERNAME` and `TURN_CREDENTIAL`.

In the browser console, `VF` is a review surface for deterministic states:

```js
await VF.audit({ deep: true })   // the full quality audit
VF.setFen('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1')
await VF.play('d1d5')            // drives the whole fight sequence
await VF.autoplay(40, { captureBias: 7 })
VF.stats()
```

`VF.audit()` checks animation (finite, bounded, continuous, not underground,
foot skate, cadence), gameplay (engine↔scene sync, every special move, undo,
reset), performance (frame time, draw calls, resource growth), audio coverage
and VFX pool integrity. It reports blockers, majors and minors.

## Regenerating derived assets

```
python3 tools/preprocess_assets.py     # trim sprites, key the VFX plates
python3 tools/extract_palettes.py      # sample creature palettes from the art
node tools/gen_creature_index.mjs      # after adding a creature
```

## Provenance

The 2D art, textures and music come from the Vesperfall asset ledger by MengTo
(https://vesperfall.mengto.chatgpt.site) and are used
directly as UI media, board textures, VFX plates, codex plates and score. All
creature geometry, animation, shaders, audio synthesis and gameplay code are
original. The reference art informs silhouette and palette; nothing is traced or
reconstructed from it.

## Moonlit Causeway

The board, faction colours and portrait camera live in `src/gfx/causeway.js`.
The faction rings share one instanced draw. The same game event that lands
a capture sends a pulse through the nearby rings and the crack in the bell.
The lower graphics setting omits ground mist. Reduced motion keeps the title
camera still and disables the pulse. The lobby and in-game layout share
`causeway.css`.
