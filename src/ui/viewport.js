/**
 * Fullscreen, across browsers that disagree about almost everything.
 *
 * Three families in play:
 *   - Standard: requestFullscreen / exitFullscreen / fullscreenElement.
 *   - WebKit-prefixed (Safari, older Chrome): the same, webkit-cased.
 *   - iPhone Safari: NO element fullscreen at all. The API is video-only there,
 *     so document.fullscreenEnabled and its webkit twin are both falsy and the
 *     button must not be offered. iPadOS Safari does support it, so this is a
 *     capability question, not a "is it iOS" question — never sniff the UA.
 *
 * Everything here is best-effort and never throws: a browser that refuses
 * fullscreen should cost the player nothing but the button.
 */

const DOC = typeof document !== 'undefined' ? document : null;

/** Is element fullscreen offered by this browser at all? */
export function supported() {
  if (!DOC) return false;
  return !!(DOC.fullscreenEnabled || DOC.webkitFullscreenEnabled);
}

/** The element currently occupying the screen, if any. */
export function current() {
  if (!DOC) return null;
  return DOC.fullscreenElement || DOC.webkitFullscreenElement || null;
}

export function isActive() {
  return !!current();
}

/**
 * Already-fullscreen by another route — an iOS home-screen app, or the user's
 * own F11. Nothing to toggle, but the layout should still use the whole screen.
 */
export function isStandalone() {
  if (typeof window === 'undefined') return false;
  return !!(window.navigator.standalone ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));
}

/**
 * Go fullscreen. MUST be called from a user gesture — the returned promise
 * rejects otherwise, which is why every path here swallows the error rather
 * than letting a rejection surface as an unhandled promise.
 */
export async function enter(el = DOC && DOC.documentElement) {
  if (!el) return false;
  const fn = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!fn) return false;
  try {
    await fn.call(el, { navigationUI: 'hide' });
    return true;
  } catch {
    // Safari's prefixed form is synchronous and returns undefined, and some
    // engines reject on the options argument. Retry bare before giving up.
    try { await fn.call(el); return true; } catch { return false; }
  }
}

export async function exit() {
  if (!DOC || !isActive()) return false;
  const fn = DOC.exitFullscreen || DOC.webkitExitFullscreen;
  if (!fn) return false;
  try { await fn.call(DOC); return true; } catch { return false; }
}

export async function toggle(el) {
  return isActive() ? exit() : enter(el);
}

/** Subscribe to fullscreen changes. Returns an unsubscribe function. */
export function onChange(cb) {
  if (!DOC) return () => {};
  DOC.addEventListener('fullscreenchange', cb);
  DOC.addEventListener('webkitfullscreenchange', cb);
  return () => {
    DOC.removeEventListener('fullscreenchange', cb);
    DOC.removeEventListener('webkitfullscreenchange', cb);
  };
}

/**
 * Ask for landscape. Only Android-family browsers honour this, and only while
 * fullscreen; everywhere else it rejects or is missing. A refusal is fine —
 * the game fits portrait on its own.
 */
export async function lockLandscape() {
  try {
    const o = screen && screen.orientation;
    if (!o || typeof o.lock !== 'function') return false;
    await o.lock('landscape');
    return true;
  } catch { return false; }
}

export function unlockOrientation() {
  try { screen.orientation.unlock(); } catch { /* not supported, no matter */ }
}

/**
 * Fullscreen cannot be restored on load: there is no user gesture, so the
 * request is guaranteed to be rejected. All we can usefully remember is
 * whether the player likes it, to decide what the button should suggest.
 */
const PREF_KEY = 'bbg.fullscreen';

export function preferred() {
  try { return localStorage.getItem(PREF_KEY) === '1'; } catch { return false; }
}

export function rememberPreference(on) {
  try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}
