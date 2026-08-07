/**
 * Authored content for THE BLACK BELL GAMBIT.
 *
 * Everything here is immutable authored data keyed by stable IDs. Runtime state
 * never lives in this file, and gameplay code never hardcodes an asset path.
 * Provenance per `build-hybrid-game-assets`: every runtime asset is tagged
 * generated-2d (source asset ledger) or procedural (built in code).
 */

import spriteMeta from './spriteMeta.js';
import vfxMeta from './vfxMeta.js';

export const A = 'assets/';

export const SPRITE_META = spriteMeta;
/** Keyed VFX plates (navy plate removed at the asset boundary, additive-ready). */
export const VFX_META = vfxMeta;

/** Piece types, mirrored from the engine's single-letter codes. */
export const PAWN = 'p', KNIGHT = 'n', BISHOP = 'b', ROOK = 'r', QUEEN = 'q', KING = 'k';
export const PIECE_ORDER = [PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING];

/**
 * The two hosts. `side` matches the engine's colour ints (0 = white/Oathbound).
 * Colours are the causeway palette: ember-lit bone versus verdigris rot.
 */
export const FACTIONS = [
  {
    id: 'oathbound',
    side: 0,
    name: 'THE OATHBOUND',
    epithet: 'sworn to a bell that no longer rings',
    tint: 0xc9d6dd,          // cold bone
    ember: 0x63e3ff,         // corpse-light
    blood: 0xb01522,         // arterial
    rimLight: 0x86e2ff,
    plinth: 0x1d2426,
    banner: '#5fb8d6',
  },
  {
    id: 'tollveil',
    side: 1,
    name: 'THE TOLLVEIL',
    epithet: 'the choir that answered instead',
    tint: 0xdcc3a0,          // tallow and rust
    ember: 0xff7a2a,         // lantern amber
    blood: 0x8d1f38,         // congealed
    rimLight: 0xffb066,
    plinth: 0x2a2320,
    banner: '#d08a3a',
  },
];

/**
 * Piece roster. `sprite` keys into spriteMeta.json.
 * `height` is the piece's visual height in board units (1 unit = 1 tile).
 * `weight` biases idle motion: heavy things sway slowly and land hard.
 */
export const ROSTER = {
  oathbound: {
    [PAWN]:   { sprite: 'gravebound_stalker', title: 'Gravebound Stalker', role: 'Skirmisher',  height: 1.34, weight: 0.34, arch: 'humanoid',  idle: 'idleStoop' },
    [KNIGHT]: { sprite: 'briar_hound',        title: 'Briar Hound',        role: 'Flanker',     height: 1.05, weight: 0.30, arch: 'quadruped' },
    [BISHOP]: { sprite: 'ashstrider',         title: 'Ashstrider',         role: 'Rite-Walker', height: 1.66, weight: 0.32, arch: 'humanoid' },
    [ROOK]:   { sprite: 'mire_bulwark',       title: 'Mire Bulwark',       role: 'Bulwark',     height: 1.52, weight: 1.00, arch: 'humanoid' },
    [QUEEN]:  { sprite: 'sorcerer',           title: 'Evensong Sorcerer',  role: 'Arcanist',   height: 1.80, weight: 0.38, arch: 'humanoid' },
    [KING]:   { sprite: 'oathward_knight',    title: 'Oathward Knight',    role: 'Oathkeeper',  height: 1.90, weight: 0.82, arch: 'humanoid' },
  },
  tollveil: {
    [PAWN]:   { sprite: 'lantern_wretch',     title: 'Lantern Wretch',     role: 'Controller',  height: 1.30, weight: 0.30, arch: 'humanoid',  idle: 'idleStoop' },
    [KNIGHT]: { sprite: 'rimefen_hound',      title: 'Rimefen Hound',      role: 'Flanker',     height: 1.02, weight: 0.30, arch: 'quadruped' },
    [BISHOP]: { sprite: 'cinder_seer',        title: 'Cinder Seer',        role: 'Caster',      height: 1.58, weight: 0.36, arch: 'humanoid' },
    [ROOK]:   { sprite: 'iron_penitent',      title: 'Iron Penitent',      role: 'Brute',       height: 1.55, weight: 0.96, arch: 'humanoid' },
    [QUEEN]:  { sprite: 'tollveil_wraith',    title: 'Tollveil Wraith',    role: 'Support',     height: 1.74, weight: 0.14, arch: 'spectre' },
    [KING]:   { sprite: 'bell_warden',        title: 'Bell Warden',        role: 'Boss',        height: 1.88, weight: 1.00, arch: 'humanoid' },
  },
};

/** The thirteenth sprite watches the causeway from the gutter. */
export const HERALD_SPRITE = 'hollow_lantern_warden';

/** Per-piece kill signature: which VFX board and which sound answer a capture. */
/**
 * How each rank kills.
 *
 * `spell` had been carried here since the roster was written and read by
 * nothing: the bishop and the queen have named workings — a frost nova and a
 * fireball — and both of them used to walk up to whatever they were killing and
 * swing at it like a footman. `cast` is what makes the difference real. A body
 * that casts does not close the distance at all; it stands where it is, works,
 * and the working crosses the ground on its own.
 *
 * The king keeps `evensong-arts` and stays melee on purpose: sanctum-swordfire
 * is a burning sword, and it kills the thing in front of it.
 */
export const KILL_RITE = {
  [PAWN]:   { vfx: 'impact-vfx-pool',   sfx: 'capture_crush',  spell: null,             shake: 0.35, blood: 1.0 },
  [KNIGHT]: { vfx: 'backstab',          sfx: 'capture_bite',   spell: null,             shake: 0.5,  blood: 1.35 },
  [BISHOP]: { vfx: 'frost-nova',        sfx: 'capture_arcane', spell: 'frost-nova',     shake: 0.45, blood: 0.7,
              cast: { bolt: 'frost-nova', color: 0x8fd8ff, speed: 13 } },
  [ROOK]:   { vfx: 'cinder-explosion',  sfx: 'capture_crush',  spell: null,             shake: 0.8,  blood: 1.2 },
  [QUEEN]:  { vfx: 'fireball',          sfx: 'capture_arcane', spell: 'fireball',       shake: 0.7,  blood: 1.1,
              cast: { bolt: 'fireball', color: 0xffa24a, speed: 10 } },
  [KING]:   { vfx: 'sanctum-swordfire', sfx: 'capture_slash',  spell: 'evensong-arts',    shake: 0.9,  blood: 1.5 },
};

/** Ledger icon per piece type — the Black Bell gear ledger doubles as a body count. */
export const LEDGER_ICON = {
  [PAWN]:   `${A}item-icons/pilgrim-helm.png`,
  [KNIGHT]: `${A}item-icons/gravehook.png`,
  [BISHOP]: `${A}item-icons/evensong-staff.png`,
  [ROOK]:   `${A}item-icons/graveglass-aegis.png`,
  [QUEEN]:  `${A}item-icons/sunken-astrolabe.png`,
  [KING]:   `${A}item-icons/oathblade.png`,
};

export const UI_ICON = {
  attack:    `${A}asset-catalog/ui-icons/action-attack.png`,
  guard:     `${A}asset-catalog/ui-icons/action-guard.png`,
  lock:      `${A}asset-catalog/ui-icons/action-lock.png`,
  dodge:     `${A}asset-catalog/ui-icons/action-dodge.png`,
  interact:  `${A}asset-catalog/ui-icons/action-interact.png`,
  inventory: `${A}asset-catalog/ui-icons/action-inventory.png`,
  controls:  `${A}asset-catalog/ui-icons/action-controls.png`,
  resolve:   `${A}asset-catalog/ui-icons/action-resolve.png`,
  quiver:    `${A}asset-catalog/ui-icons/action-quiver.png`,
  souls:     `${A}asset-catalog/ui-icons/soul-currency.png`,
  level:     `${A}asset-catalog/ui-icons/progression-level.png`,
  power:     `${A}asset-catalog/ui-icons/stat-power.png`,
  vitality:  `${A}asset-catalog/ui-icons/stat-vitality.png`,
  burden:    `${A}asset-catalog/ui-icons/stat-burden.png`,
  statGuard: `${A}asset-catalog/ui-icons/stat-guard.png`,
  statResolve: `${A}asset-catalog/ui-icons/stat-resolve.png`,
};

export const CURSOR = {
  neutral: `${A}cursors/neutral.png`,
  attack:  `${A}cursors/attack.png`,
  interact: `${A}cursors/interact.png`,
  loot:    `${A}cursors/loot.png`,
  lock:    `${A}cursors/lock.png`,
  pointer: `${A}cursors/pointer.png`,
  blocked: `${A}cursors/blocked.png`,
};

export const KEYCAP = {
  wasd:  `${A}asset-catalog/controller/input-wasd.png`,
  mouseL: `${A}asset-catalog/controller/input-mouse-left.png`,
  mouseR: `${A}asset-catalog/controller/input-mouse-right.png`,
  space: `${A}asset-catalog/controller/input-space.png`,
  shift: `${A}asset-catalog/controller/input-shift.png`,
  esc:   `${A}asset-catalog/controller/input-escape.png`,
  enter: `${A}asset-catalog/controller/input-enter.png`,
  arrowL: `${A}asset-catalog/controller/input-arrow-left.png`,
  arrowR: `${A}asset-catalog/controller/input-arrow-right.png`,
  keyR:  `${A}asset-catalog/controller/input-key-r.png`,
  keyG:  `${A}asset-catalog/controller/input-key-g.png`,
  keyI:  `${A}asset-catalog/controller/input-key-i.png`,
  keyM:  `${A}asset-catalog/controller/input-key-m.png`,
  keyF:  `${A}asset-catalog/controller/input-key-f.png`,
  keyQ:  `${A}asset-catalog/controller/input-key-q.png`,
  keyE:  `${A}asset-catalog/controller/input-key-e.png`,
  digit1: `${A}asset-catalog/controller/input-digit-1.png`,
  digit5: `${A}asset-catalog/controller/input-digit-5.png`,
};

export const TEXTURE = {
  flagstone: `${A}textures/ashen-causeway-flagstone.webp`,
  ruinWall:  `${A}textures/ashen-causeway-ruin-wall.webp`,
  basalt:    `${A}asset-catalog/sculpts/props/ash-cathedral-column/pbr/basalt/basalt_albedo.png`,
  tombBasalt: `${A}asset-catalog/sculpts/props/ash-crypt-tomb/pbr/tomb-basalt/tomb-basalt_albedo.png`,
  iron:      `${A}asset-catalog/sculpts/props/ember-wall-sconce/pbr/blackened-iron/blackened-iron_albedo.png`,
  backdrop:  `${A}generated/ashen-causeway-character-backdrop.webp`,
  chamber:   `${A}generated/ash-oath-chamber-backdrop.webp`,
  threshold: `${A}asset-catalog/media/archive/current/design-references/higgsfield/threshold-master.webp`,
  causeway:  `${A}asset-catalog/media/archive/current/docs/causeway-flat-review/concept/planar-causeway-concept.webp`,
  columnProp: `${A}img2threejs-props/ash-cathedral-column.png`,
  tombProp:   `${A}img2threejs-props/ash-crypt-tomb.png`,
  sconceProp: `${A}img2threejs-props/ember-wall-sconce.png`,
};

/** name -> keyed plate path, derived from the ledger's VFX boards. */
export const VFX_SHEET = Object.fromEntries(
  Object.entries(vfxMeta).map(([k, v]) => [k, v.src]),
);

export const SPELL_ICON = {
  'fireball':       `${A}spell-icons/fireball.png`,
  'frost-nova':     `${A}spell-icons/frost-nova.png`,
  'magic-missiles': `${A}spell-icons/magic-missiles.png`,
  'evensong-arts':  `${A}spell-icons/evensong-arts.png`,
};

/**
 * Adaptive score. The director cross-fades by game state, never restarts.
 * Source: source asset ledger, four movements.
 */
export const MUSIC = {
  opening:  { src: `${A}audio/movement-1-ashen-causeway.mp3`,   title: 'Movement I · Ashen Causeway',      gain: 0.34 },
  midgame:  { src: `${A}audio/movement-2-cinder-vault.mp3`,     title: 'Movement II · Cinder Vault',       gain: 0.34 },
  endgame:  { src: `${A}audio/movement-3-black-bell-sanctum.mp3`, title: 'Movement III · Black Bell Sanctum', gain: 0.36 },
  peril:    { src: `${A}audio/boss-bell-warden.mp3`,            title: 'The Bell Warden',                  gain: 0.4 },
};

/** Bestiary entries shown in the codex; concept art doubles as the plate. */
const CONCEPT = `${A}asset-catalog/media/archive/current/design-references/generated-concepts/monsters/`;
export const CODEX_PLATE = {
  gravebound_stalker: `${CONCEPT}gravebound-stalker.webp`,
  briar_hound:        `${CONCEPT}briar-hound.webp`,
  mire_bulwark:       `${CONCEPT}mire-bulwark.webp`,
  lantern_wretch:     `${CONCEPT}lantern-wretch.webp`,
  rimefen_hound:      `${CONCEPT}rimefen-hound.webp`,
  cinder_seer:        `${CONCEPT}cinder-seer.webp`,
  iron_penitent:      `${CONCEPT}iron-penitent.webp`,
  tollveil_wraith:    `${CONCEPT}tollveil-wraith.webp`,
  bell_warden:        `${CONCEPT}bell-warden.webp`,
  hollow_lantern_warden: `${CONCEPT}hollow-lantern-warden.webp`,
  ashstrider:  `${A}asset-catalog/media/archive/current/design-references/generated-concepts/characters/ashstrider.webp`,
  sorcerer:    `${A}asset-catalog/media/archive/current/design-references/generated-concepts/characters/sorcerer.webp`,
  oathward_knight: `${A}asset-catalog/media/archive/current/design-references/generated-concepts/characters/oathward.webp`,
};

/** Flavour read out when a piece dies. Keyed by sprite id. */
export const DEATH_CRY = {
  gravebound_stalker: ['it remembers being buried', 'the grave takes it back', 'unmade on the flagstones'],
  briar_hound:        ['the thorns go quiet', 'it dies mid-lunge', 'a wet snap, then nothing'],
  ashstrider:         ['ash for ash', 'the rite is broken', 'it walks no further'],
  mire_bulwark:       ['the wall comes down', 'something inside it bursts', 'it kneels and does not rise'],
  sorcerer:           ['the evensong goes out', 'the working collapses inward', 'unspoken, unmade'],
  oathward_knight:    ['THE OATH IS BROKEN', 'the shield falls first', 'no one is left to swear'],
  lantern_wretch:     ['the lantern shatters', 'the light drowns', 'it gutters out'],
  rimefen_hound:      ['frost on the tongue', 'the pack loses one', 'it cracks like ice'],
  cinder_seer:        ['the seeing stops', 'embers in the sockets, then dark', 'it burns down to nothing'],
  iron_penitent:      ['penance paid', 'the iron splits open', 'it thanks you as it falls'],
  tollveil_wraith:    ['the veil tears', 'a scream with no throat', 'it unravels'],
  bell_warden:        ['THE BELL IS SILENCED', 'the last toll is struck', 'the warden falls'],
};

export function rosterFor(side) {
  return ROSTER[FACTIONS[side].id];
}

export function pieceDef(side, type) {
  return rosterFor(side)[type];
}
