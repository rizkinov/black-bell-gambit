/**
 * Temperament — how each body carries itself.
 *
 * The three state libraries in anim.js describe what a HUMANOID, a QUADRUPED and
 * a SPECTRE do. They do not describe what the Bell Warden does, and until this
 * existed nothing did: the whole of what separated one creature from another was
 * `weight`, `height` and a seed, and `gaitAmp = lerp(1.1, 0.72, weight)` put
 * eight of the twelve bodies inside a three per cent band. The Ashstrider, the
 * Sorcerer, the Cinder Seer, the Gravebound Stalker and the Lantern Wretch were
 * numerically the same performer wearing different geometry.
 *
 * The audio side already solved this problem with a per-creature VOICES table.
 * This is the same idea for motion, and deliberately small: seven knobs the
 * state functions already wanted, not a rig-authoring language. Every value is a
 * MULTIPLIER on the shipped behaviour, so DEFAULT reproduces exactly what the
 * game did before this file existed.
 *
 *   breath      how fast it breathes
 *   depth       how much the breath moves it
 *   stance      how far apart it stands, as a fraction of its own width
 *   stride      how long a step it takes, against the one its rig measures.
 *               Heavy bodies take LONGER steps, not shorter ones: cadence is
 *               speed over stride, so shortening a Bulwark's step to make it
 *               look ponderous does the exact opposite and makes it mince. The
 *               audit caught precisely that when this table was first written.
 *   settle      how quickly it stops moving once it has stopped being moved
 *   look        how much, and how fast, its head follows what it is watching
 *   lead        which hand the weapon is in
 *   armFlare    how far the arms hang from the body, in radians. Optional —
 *               the default falls out of weight, since the heavy bodies are the
 *               wide ones and cannot afford it.
 *
 * The numbers are read off the roster's own roles, not invented: a Bulwark and a
 * Boss stand wide and breathe slowly, a Skirmisher and a Controller are quick
 * and shallow, casters are still, and the wraith barely registers as breathing
 * at all.
 */

export const DEFAULT = {
  breath: 1, depth: 1, stance: 1, stride: 1, settle: 1, look: 1, lead: 'R',
  armFlare: undefined, armForward: undefined,
};

export const TEMPERAMENT = {
  // ── oathbound ───────────────────────────────────────────────────
  /** Skirmisher. Stooped, quick, never quite still. */
  gravebound_stalker: { breath: 1.30, depth: 0.85, stance: 0.92, stride: 0.92, settle: 1.35, look: 1.25 },
  /** Flanker. A dog waiting to be let go. */
  briar_hound: { breath: 1.45, depth: 1.15, settle: 1.30, look: 1.30 },
  /** Rite-Walker. Tall and thin, and in no hurry whatsoever. */
  ashstrider: { breath: 0.80, depth: 1.10, stance: 0.88, stride: 1.18, settle: 0.80, look: 0.75 },
  /** Bulwark. Planted. Moves the way a wall would if a wall could. */
  mire_bulwark: { breath: 0.66, depth: 1.35, stance: 1.30, stride: 1.14, settle: 0.62, look: 0.60 },
  /** Arcanist. Holds still on purpose; the stillness is the threat. */
  sorcerer: { breath: 0.74, depth: 0.70, stance: 0.95, stride: 1.02, settle: 0.85, look: 0.90 },
  /** Oathkeeper. Heavy, measured, and entirely certain of itself. */
  oathward_knight: { breath: 0.78, depth: 1.15, stance: 1.18, stride: 1.10, settle: 0.70, look: 0.80 },

  // ── tollveil ────────────────────────────────────────────────────
  /**
   * Controller. Nervous, shallow-breathed — and it carries its lantern in its
   * LEFT hand. Every strike in the game swung the right, so this one pawn had
   * been swinging an empty fist at everything it killed: eleven references to
   * handL in its builder and not one to handR.
   */
  lantern_wretch: { breath: 1.40, depth: 0.75, stance: 0.90, stride: 0.90, settle: 1.40, look: 1.30, lead: 'L' },
  /** Flanker. Leaner and sharper than the Briar. */
  rimefen_hound: { breath: 1.55, depth: 1.05, settle: 1.40, look: 1.35 },
  /** Caster. Still, and watching. */
  cinder_seer: { breath: 0.82, depth: 0.78, stance: 0.95, stride: 1.00, settle: 0.88, look: 0.95 },
  /** Brute. Labours at it — the breath is work. */
  iron_penitent: { breath: 0.70, depth: 1.40, stance: 1.26, stride: 1.12, settle: 0.66, look: 0.65 },
  /** Support. Does not breathe so much as drift; there is nothing in it to move. */
  tollveil_wraith: { breath: 0.55, depth: 0.35, stance: 1, stride: 1, settle: 1.15, look: 1.10 },
  /** Boss. The slowest, deepest, widest thing on the causeway. */
  bell_warden: { breath: 0.60, depth: 1.30, stance: 1.34, stride: 1.16, settle: 0.58, look: 0.55 },
};

/** The temperament for a sprite, with every unstated knob at its default. */
export function temperamentOf(sprite) {
  const t = TEMPERAMENT[sprite];
  return t ? { ...DEFAULT, ...t } : DEFAULT;
}
