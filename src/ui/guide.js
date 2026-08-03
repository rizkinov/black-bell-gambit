/**
 * The guide: what every control does, and a first-run welcome.
 *
 * Two things a new player cannot currently discover:
 *   1. The six tool icons are abstract and explained only by a `title`
 *      attribute, which does nothing at all on a touch screen.
 *   2. The control legend along the bottom is hidden below 1080px and on any
 *      coarse pointer, so every phone and tablet player had no guidance.
 *
 * So the content here is modality-aware: a finger is told about taps and
 * pinches, a mouse about clicks and keys, and neither is shown the other's.
 */

const ICON_DIR = 'assets/asset-catalog/ui-icons/';

/** The six buttons in the tools row, in the order they appear on screen. */
export const TOOLS = [
  { id: 'btnTop',      icon: 'action-lock.png',      name: 'THE HIGH VIEW', key: 'T',
    line: 'Look straight down. No body can hide the stone behind it.' },
  { id: 'btnCodex',    icon: 'action-inventory.png', name: 'THE BESTIARY',  key: 'G',
    line: 'Who the dead are, and the step each one is owed.' },
  { id: 'btnUndo',     icon: 'action-dodge.png',     name: 'RECANT',        key: 'Z',
    line: 'Take back your last move, and the answer it drew.' },
  { id: 'btnHint',     icon: 'action-resolve.png',   name: 'THE OMENS',     key: 'H',
    line: 'Ask the causeway what it would do in your place.' },
  { id: 'btnFull',     icon: null,                   name: 'FULL SCREEN',   key: 'F',
    line: 'Take the whole screen. The browser gets out of the way.' },
  { id: 'btnSettings', icon: 'action-controls.png',  name: 'RITES',         key: 'Esc',
    line: 'Gore, sound, render, and the door out of an oath.' },
];

/** How you actually play, per input device. */
const PLAY = {
  touch: [
    ['Tap one of your dead', 'The stones it may take are lit.'],
    ['Tap a lit stone', 'It walks, or it kills what stands there.'],
    ['Tap a dark stone', 'Put it down again without moving it.'],
    ['Drag one finger', 'Walk the causeway around the board.'],
    ['Pinch', 'Closer to the work, or further from it.'],
  ],
  pointer: [
    ['Click one of your dead', 'The stones it may take are lit.'],
    ['Click a lit stone', 'It walks, or it kills what stands there.'],
    ['Arrows or WASD', 'Move the cursor without a mouse.'],
    ['Enter · Backspace', 'Commit the cursor, or put the piece down.'],
    ['Right-drag or Shift-drag', 'Walk the causeway around the board.'],
    ['Wheel', 'Closer to the work, or further from it.'],
    ['R', 'Turn the board and stand behind the other host.'],
    ['M', 'Silence.'],
  ],
};

/** What the chrome around the board is telling you. */
const READING = [
  ['The plate, upper left', 'Whose move it is. It says DELIBERATING while the dead think.'],
  ['The two counts', 'How many have fallen on each side, and the worth of them — a tally of what you have taken, not a purse you may spend.'],
  ['THE LEDGER OF TOLLS', 'Every move so far. Kills are written in blood.'],
  ['The number beside it', 'What the causeway makes of your position, counted in pawns and read from your side. MATE IN N when the end is forced.'],
];

/** The first-run welcome. Three panels, and any of them may be walked out of. */
export const PANELS = [
  {
    headline: 'IT IS CHESS',
    body: 'Ordinary chess, played by two hosts who cannot stop. Every rule you '
        + 'know still holds — castling, en passant, the promotion of a pawn that '
        + 'walks the whole causeway. Nothing here is invented.',
  },
  {
    headline: 'CHOOSE, THEN STRIKE',
    body: null,   // filled per modality at render time
  },
  {
    headline: 'IF YOU LOSE THE THREAD',
    body: 'The omens will tell you what to play. Recant undoes a move you regret. '
        + 'The high view looks straight down, which is the honest way to read a '
        + 'board. All of it sits in the row of marks, and this page is always in '
        + 'the Rites.',
  },
];

const PANEL_2 = {
  touch: 'Tap one of your dead and the stones it may take will light. Tap one of '
       + 'those and it goes — walking, or killing what stands there. Drag a finger '
       + 'to walk around the board; pinch to come closer.',
  pointer: 'Click one of your dead and the stones it may take will light. Click one '
         + 'of those and it goes — walking, or killing what stands there. Right-drag '
         + 'to walk around the board; the wheel brings you closer. Arrow keys move a '
         + 'cursor if you would rather not use the mouse at all.',
};

/** Coarse pointer, decided per call so a hybrid device is read at the moment. */
export function isTouch() {
  return typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
}

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

function rows(pairs) {
  return pairs.map(([k, v]) =>
    `<div class="g-row"><div class="g-k">${esc(k)}</div><div class="g-v">${esc(v)}</div></div>`).join('');
}

/** Render the reference into its overlay body. */
export function renderGuide(body, { touch = isTouch() } = {}) {
  const marks = TOOLS.map((t) => `
    <div class="g-mark">
      <div class="g-icon">${t.icon
        ? `<img src="${ICON_DIR}${t.icon}" alt="">`
        : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>`}</div>
      <div class="g-mtext">
        <div class="g-mname">${esc(t.name)}${touch ? '' : `<span class="g-key">${esc(t.key)}</span>`}</div>
        <div class="g-mline">${esc(t.line)}</div>
      </div>
    </div>`).join('');

  // The marks lead: they are the thing with no other explanation on a touch
  // device, and the question a lost player is actually asking.
  body.innerHTML = `
    <div class="eyebrow">The marks along the edge</div>
    <div class="g-marks">${marks}</div>

    <div class="eyebrow" style="margin-top:20px">${touch ? 'By hand' : 'By mouse and key'}</div>
    <div class="g-sec">${rows(touch ? PLAY.touch : PLAY.pointer)}</div>

    <div class="eyebrow" style="margin-top:20px">Reading the causeway</div>
    <div class="g-sec">${rows(READING)}</div>`;
}

/** Render one welcome panel. */
export function renderPanel(el, i, { touch = isTouch() } = {}) {
  const p = PANELS[i];
  const bodyText = p.body ?? (touch ? PANEL_2.touch : PANEL_2.pointer);
  el.innerHTML = `
    <div class="eyebrow">The first tolling · ${i + 1} of ${PANELS.length}</div>
    <div class="g-head">${esc(p.headline)}</div>
    <div class="g-body">${esc(bodyText)}</div>`;
}

// ── remembering ───────────────────────────────────────────────────
const SEEN_KEY = 'bbg:guided';

export function hasSeenWelcome() {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}

export function markWelcomeSeen() {
  try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* private mode */ }
}
