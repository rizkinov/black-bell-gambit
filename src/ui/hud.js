import {
  FACTIONS, ROSTER, LEDGER_ICON, CODEX_PLATE, DEATH_CRY, PIECE_ORDER,
  pieceDef, QUEEN, ROOK, BISHOP, KNIGHT,
} from '../data/manifest.js';
import { renderGuide, renderPanel, PANELS, hasSeenWelcome, markWelcomeSeen } from './guide.js';

const $ = (id) => document.getElementById(id);

// Mirrors CLAIM_AFTER in api/versus.js. Only ever used to phrase a countdown;
// the server is what actually grants or refuses a claim.
const CLAIM_AFTER = 120;

const PIECE_NAME = { p: 'FOOTMAN', n: 'HOUND', b: 'SEER', r: 'BULWARK', q: 'ARCHON', k: 'CROWN' };
// The fiction renames every piece, which is atmospheric right up until a
// player has to work out that a Hound is a knight. Say both, everywhere a
// creature is named outside the board itself.
const CHESS_NAME = { p: 'PAWN', n: 'KNIGHT', b: 'BISHOP', r: 'ROOK', q: 'QUEEN', k: 'KING' };

/** Everything that lives in the DOM. The 3D layer never touches the document. */
export class HUD {
  constructor(handlers = {}) {
    this.h = handlers;
    this.el = {
      boot: $('boot'), bootFill: $('bootFill'), bootWhat: $('bootWhat'),
      title: $('title'), promo: $('promo'), over: $('over'), codex: $('codex'), settings: $('settings'),
      guide: $('guide'), guideBody: $('guideBody'),
      welcome: $('welcome'), welcomeBody: $('welcomeBody'),
      turnPlate: $('turnPlate'), turnWho: $('turnWho'), turnEpi: $('turnEpi'),
      banner: $('banner'), bannerBig: $('bannerBig'), bannerSub: $('bannerSub'),
      whisper: $('whisper'),
      gravesT: $('gravesTollveil'), gravesO: $('gravesOathbound'),
      deadT: $('deadTollveil'), deadO: $('deadOathbound'),
      soulsO: $('soulsO'), soulsT: $('soulsT'),
      movesBody: $('movesBody'), evalReadout: $('evalReadout'),
      splat: $('gore-splat'),
      hoverCard: $('hoverCard'), hoverRank: $('hoverRank'),
      hoverWho: $('hoverWho'), hoverRole: $('hoverRole'),
      versusPanel: $('versusPanel'), soloPanel: $('soloPanel'),
      vsName: $('vsName'), roomCodeIn: $('roomCodeIn'), vsStatus: $('vsStatus'),
      vsCode: $('vsCode'), vsCodeText: $('vsCodeText'), vsRooms: $('vsRooms'),
      oppChip: $('oppChip'), oppName: $('oppName'), oppRoom: $('oppRoom'),
      linkNote: $('linkNote'), linkNoteText: $('linkNoteText'),
      vsResume: $('vsResume'), vsResumeCode: $('vsResumeCode'), vsResumeLine: $('vsResumeLine'),
      promoGrid: $('promoGrid'), codexGrid: $('codexGrid'),
      overVerdict: $('overVerdict'), overReason: $('overReason'), overEpitaph: $('overEpitaph'),
      overNote: $('overNote'), btnAgain: $('btnAgain'),
      tallyKills: $('tallyKills'), tallyLosses: $('tallyLosses'), tallyMoves: $('tallyMoves'),
    };
    this.side = 0;
    this.level = 3;
    this.mode = 'solo';
    this._bannerTimer = 0;
    this._whisperTimer = 0;
    this._cursor = '';
    this._veiled = false;
    this._bind();
    this._buildCodex();
    this._syncVeil();          // the title screen is a veil, and it is already up
  }

  // ── wiring ──────────────────────────────────────────────────────
  _bind() {
    const hover = () => this.h.sound?.('ui_hover');
    const click = () => this.h.sound?.('ui_click');

    for (const b of document.querySelectorAll('button')) {
      b.addEventListener('pointerenter', hover);
      b.addEventListener('click', click);
    }

    for (const b of document.querySelectorAll('#sideChoices .choice')) {
      b.addEventListener('click', () => {
        document.querySelectorAll('#sideChoices .choice').forEach((x) => x.classList.remove('sel'));
        b.classList.add('sel');
        this.side = Number(b.dataset.side);
      });
    }
    for (const b of document.querySelectorAll('#diffChoices .diff')) {
      b.addEventListener('click', () => {
        document.querySelectorAll('#diffChoices .diff').forEach((x) => x.classList.remove('sel'));
        b.classList.add('sel');
        this.level = Number(b.dataset.level);
      });
    }

    for (const b of document.querySelectorAll('#modeChoices .choice')) {
      b.addEventListener('click', () => this.setMode(b.dataset.mode));
    }

    $('btnHost').addEventListener('click', () => this.h.host?.(this._name()));
    $('btnUnhost').addEventListener('click', () => this.h.unhost?.());
    $('btnCopyCode').addEventListener('click', async () => {
      const b = $('btnCopyCode');
      // Without a clipboard the code can still be read out.
      b.textContent = await navigator.clipboard?.writeText(this.el.vsCodeText.textContent).then(() => 'COPIED', () => 0) || 'READ IT TO THEM';
      setTimeout(() => { b.textContent = 'COPY IT'; }, 1800);
    });
    $('btnJoin').addEventListener('click', () => this.h.joinRoom?.(this._code(), this._name()));
    this.el.roomCodeIn.addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 4);
    });
    this.el.roomCodeIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.h.joinRoom?.(this._code(), this._name());
    });

    $('btnStart').addEventListener('click', () => {
      this.close('title');
      this.h.start?.(this.side, this.level);
    });
    $('btnCodexTitle').addEventListener('click', () => this.open('codex'));
    $('btnCodexClose').addEventListener('click', () => this.close('codex'));
    $('btnCodex').addEventListener('click', () => this.open('codex'));
    $('btnResume')?.addEventListener('click', () => this.h.resumeGame?.());
    $('btnForget')?.addEventListener('click', () => { this.showResume(null); this.h.forgetGame?.(); });
    $('btnClaim')?.addEventListener('click', () => this.h.claim?.());
    $('btnGuide')?.addEventListener('click', () => this.openGuide());
    $('btnGuideTitle')?.addEventListener('click', () => this.openGuide());
    $('btnGuideRites')?.addEventListener('click', () => { this.close('settings'); this.openGuide(); });
    $('btnGuideClose')?.addEventListener('click', () => this.close('guide'));
    $('btnWelcomeNext')?.addEventListener('click', () => this.advanceWelcome());
    $('btnWelcomeSkip')?.addEventListener('click', () => this.endWelcome());
    $('btnTop').addEventListener('click', () => this.setTopDown(this.h.topDown?.()));
    $('btnFull')?.addEventListener('click', () => this.h.fullscreen?.());
    $('btnSettings').addEventListener('click', () => this.open('settings'));
    $('btnSettingsClose').addEventListener('click', () => this.close('settings'));
    $('btnUndo').addEventListener('click', () => this.h.undo?.());
    $('btnHint').addEventListener('click', () => this.h.hint?.());
    // A rematch needs the other side's word, so the sheet stays up for that one.
    $('btnAgain').addEventListener('click', () => { if (!this.h.restart?.()) this.close('over'); });
    $('btnToTitle').addEventListener('click', () => { this.close('over'); this.open('title'); this.h.toTitle?.(); });
    const resign = $('btnResign'), resignText = resign.textContent;
    resign.addEventListener('click', () => {
      const ask = this.h.resign?.() === 'ask';
      resign.textContent = ask ? 'TOUCH AGAIN TO RESIGN' : resignText;
      clearTimeout(this._resignTimer);
      if (ask) this._resignTimer = setTimeout(() => { resign.textContent = resignText; }, 4000);
      else this.close('settings');
    });

    this._seg('setGore', (v) => this.h.setting?.('gore', Number(v)));
    this._seg('setQuality', (v) => this.h.setting?.('quality', v));
    this._seg('setHints', (v) => this.h.setting?.('hints', v === '1'));
    this._seg('setShake', (v) => this.h.setting?.('shake', v === '1'));
    $('setVol').addEventListener('input', (e) => this.h.setting?.('volume', e.target.value / 100));
    $('setMusic').addEventListener('input', (e) => this.h.setting?.('music', e.target.value / 100));

    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
      if (k === 'escape') {
        // Escape is also how the browser leaves fullscreen. Throwing the Rites
        // panel open on the way out would be a non-sequitur, so let that press
        // belong to the exit and nothing else.
        if (document.fullscreenElement || document.webkitFullscreenElement) return;
        if (this.isOpen('welcome')) this.endWelcome();
        else if (this.isOpen('guide')) this.close('guide');
        else if (this.isOpen('codex')) this.close('codex');
        else if (this.isOpen('settings')) this.close('settings');
        else if (this.isOpen('title') || this.isOpen('over') || this.isOpen('promo')) { /* modal owns it */ }
        else if (this.h.hasSelection?.()) this.h.cursorCancel?.();
        else this.open('settings');
        return;
      }
      // Fullscreen is wanted most on the title screen, before play begins, so it
      // is handled ahead of the overlay guards below — but never while the
      // player is typing a name or a room code into one of them.
      if (k === 'f' && !typing) { this.h.fullscreen?.(); return; }
      // '?' is where a stuck player reaches first, and it works everywhere.
      if ((k === '?' || k === '/') && !typing) {
        this.isOpen('guide') ? this.close('guide') : this.openGuide();
        return;
      }
      if (typing) return;
      // The difficulty row is drawn with 1-5 keycaps, so those keys had better
      // do something. Title screen only, before the guards below.
      if (this.isOpen('title') && k >= '1' && k <= '5') {
        const b = document.querySelector(`#diffChoices .diff[data-level="${k}"]`);
        if (b) { b.click(); return; }
      }
      if (this.isOpen('title') || this.isOpen('over')) return;
      if (k === 'g') { this.isOpen('codex') ? this.close('codex') : this.open('codex'); }
      if (this.anyOverlayOpen) return;

      // Keyboard play: arrows walk the board, Enter/Space commits, Esc backs out.
      const arrows = {
        arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, 1], arrowdown: [0, -1],
        a: [-1, 0], d: [1, 0], w: [0, 1], s: [0, -1],
      };
      if (arrows[k]) {
        e.preventDefault();
        this.h.cursorMove?.(arrows[k][0], arrows[k][1]);
        return;
      }
      if (k === 'enter' || k === ' ') { e.preventDefault(); this.h.cursorConfirm?.(); return; }
      if (k === 'backspace') { e.preventDefault(); this.h.cursorCancel?.(); return; }

      if (k === 'z') this.h.undo?.();
      if (k === 'h') this.h.hint?.();
      if (k === 'r') this.h.flip?.();
      if (k === 't') this.setTopDown(this.h.topDown?.());
      if (k === 'm') this.h.toggleMute?.();
    });
  }

  _seg(id, cb) {
    const root = $(id);
    if (!root) return;
    for (const b of root.querySelectorAll('button')) {
      b.addEventListener('click', () => {
        for (const x of root.querySelectorAll('button')) x.classList.remove('on');
        b.classList.add('on');
        cb(b.dataset.v);
      });
    }
  }

  setSegment(id, value) {
    const root = $(id);
    if (!root) return;
    for (const b of root.querySelectorAll('button')) {
      b.classList.toggle('on', b.dataset.v === String(value));
    }
  }

  // ── versus ──────────────────────────────────────────────────────
  _name() {
    const raw = (this.el.vsName.value || '').trim();
    const name = raw || `Warden ${Math.floor(Math.random() * 900 + 100)}`;
    this.el.vsName.value = name;
    try { localStorage.setItem('bbg:name', name); } catch { /* private mode */ }
    return name;
  }

  _code() { return (this.el.roomCodeIn.value || '').trim().toUpperCase(); }

  setMode(mode) {
    this.mode = mode;
    for (const b of document.querySelectorAll('#modeChoices .choice')) b.classList.toggle('sel', b.dataset.mode === mode);
    this.el.title.classList.toggle('versus', mode === 'versus');
    this.el.versusPanel.classList.toggle('on', mode === 'versus');
    this.el.soloPanel.classList.toggle('off', mode === 'versus');
    if (mode === 'versus') {
      try { this.el.vsName.value = this.el.vsName.value || localStorage.getItem('bbg:name') || ''; } catch { /* ignore */ }
      this.h.refreshRooms?.();
    }
  }

  vsStatus(html) { this.el.vsStatus.innerHTML = html || ''; }

  showRoomCode(code) {
    this.el.title.classList.toggle('hosting', !!code);
    this.el.vsCode.classList.toggle('on', !!code);
    this.el.vsCodeText.textContent = code || '----';
  }

  setRoomList(rooms) {
    const box = this.el.vsRooms;
    box.innerHTML = '';
    if (!rooms || !rooms.length) return;
    for (const r of rooms.slice(0, 6)) {
      const el = document.createElement('button');
      el.className = 'r';
      el.innerHTML = `<span>${r.name.replace(/[<>]/g, '')}</span><span class="id">${r.id}</span>`;
      el.addEventListener('click', () => {
        this.el.roomCodeIn.value = r.id;
        this.h.joinRoom?.(r.id, this._name());
      });
      box.appendChild(el);
    }
  }

  /** The in-game presence chip: who, where, and how solid the link is. */
  setOpponent(info) {
    const chip = this.el.oppChip;
    const note = this.el.linkNote;
    if (!info) {
      chip.classList.remove('on', 'live', 'p2p');
      note?.classList.remove('on', 'can');
      return;
    }
    chip.classList.add('on');
    chip.classList.toggle('live', !!info.alive && !info.offline);
    chip.classList.toggle('p2p', !!info.connected);
    this.el.oppName.textContent = info.name || 'WAITING…';
    this.el.oppRoom.textContent = info.room
      ? `${info.room}${info.offline ? ' · OFFLINE' : info.connected ? ' · DIRECT' : info.alive ? ' · RELAY' : ' · GONE'}`
      : '';
    this._setLinkNote(info);
  }

  /**
   * What is happening while the other side is away, and the one button that
   * ends it. The countdown here is only a hint — the server decides whether a
   * claim is allowed, so nobody loses a game in the second they came back.
   */
  _setLinkNote(info) {
    const note = this.el.linkNote;
    if (!note) return;
    if (info.offline) {
      this.el.linkNoteText.textContent = 'your line is down. your seat is kept, and it goes on by itself.';
      note.classList.add('on');
      note.classList.remove('can');
      return;
    }
    if (!info.playing || (info.alive && !info.claimable)) { note.classList.remove('on', 'can'); return; }
    if (info.claimable) {
      this.el.linkNoteText.textContent = info.alive ? 'they have stood there a long time.' : 'they have not come back.';
      note.classList.add('on', 'can');
      return;
    }
    const left = Math.max(0, CLAIM_AFTER - (info.awayFor || 0));
    const mm = Math.floor(left / 60), ss = String(Math.floor(left % 60)).padStart(2, '0');
    this.el.linkNoteText.textContent =
      `they have gone quiet. ${mm}:${ss} until the causeway is yours to claim.`;
    note.classList.add('on');
    note.classList.remove('can');
  }

  /**
   * The card on the title screen offering a game back. Shown only when a
   * credential from a previous visit is still in storage; whether the game is
   * really still there is the server's answer, not ours.
   */
  showResume(session) {
    const box = this.el.vsResume;
    if (!box) return;
    if (!session) { box.classList.remove('on'); return; }
    if (this.mode !== 'versus') this.setMode('versus');       // where the card is
    this.el.vsResumeCode.textContent = session.roomId;
    const mins = Math.round((Date.now() - (session.savedAt || Date.now())) / 60000);
    const when = !session.savedAt || Date.now() < session.savedAt ? ''
      : mins < 1 ? ' · left a moment ago'
      : mins === 1 ? ' · left a minute ago'
      : mins < 60 ? ` · left about ${mins} minutes ago`
      : ' · left a while ago';
    this.el.vsResumeLine.textContent =
      `${session.oppName ? `against ${session.oppName}` : 'a game in progress'}${when}`;
    box.classList.add('on');
  }


  // ── the guide ───────────────────────────────────────────────────
  /** Rebuilt on every open so a device that gained a keyboard is read afresh. */
  openGuide() {
    renderGuide(this.el.guideBody);
    this.open('guide');
  }

  /**
   * The welcome runs once, on the very first game. It is three panels and both
   * buttons lead out of it — nobody who already knows chess should have to sit
   * through an explanation of chess.
   */
  maybeWelcome() {
    if (hasSeenWelcome()) return false;
    this._welcomeAt = 0;
    renderPanel(this.el.welcomeBody, 0);
    this._syncWelcomeButtons();
    this.open('welcome');
    return true;
  }

  advanceWelcome() {
    this._welcomeAt = (this._welcomeAt ?? 0) + 1;
    if (this._welcomeAt >= PANELS.length) { this.endWelcome(); return; }
    renderPanel(this.el.welcomeBody, this._welcomeAt);
    this._syncWelcomeButtons();
  }

  _syncWelcomeButtons() {
    const last = this._welcomeAt === PANELS.length - 1;
    const next = $('btnWelcomeNext');
    const skip = $('btnWelcomeSkip');
    if (next) next.textContent = last ? 'TO THE CAUSEWAY' : 'GO ON';
    // On the last panel the big button is the only exit; a second button meaning
    // the same thing is just a dead end.
    if (skip) skip.style.display = last ? 'none' : '';
  }

  endWelcome() {
    markWelcomeSeen();
    this.close('welcome');
    this.h.welcomeDone?.();
  }

  // ── overlays ────────────────────────────────────────────────────
  open(id) { this.el[id]?.classList.add('open'); this._syncVeil(); }
  close(id) { this.el[id]?.classList.remove('open'); this._syncVeil(); }
  isOpen(id) { return !!this.el[id]?.classList.contains('open'); }
  get anyOverlayOpen() {
    return ['title', 'promo', 'over', 'codex', 'settings', 'guide', 'welcome'].some((k) => this.isOpen(k));
  }

  /**
   * An overlay is a veil over the whole screen, and everything under it is
   * expensive to keep painting: the HUD's four panels each blur their own
   * backdrop, and the board repaints sixty times a second. Both sit inside the
   * overlay's own backdrop-filter, so either one moving forces the compositor
   * to re-blur the entire screen — which is why a click on a welcome button
   * waited a quarter of a second for a paint with no script in it at all.
   *
   * Behind a veil none of that is visible. Say so once, on the way in and the
   * way out, and let the HUD and the render loop each stand down.
   */
  _syncVeil() {
    const on = this.anyOverlayOpen;
    if (on === this._veiled) return;
    this._veiled = on;
    document.body.classList.toggle('veiled', on);
    this.h.veil?.(on);
  }

  // ── boot ────────────────────────────────────────────────────────
  progress(frac, what) {
    this.el.bootFill.style.width = `${Math.round(frac * 100)}%`;
    if (what) this.el.bootWhat.textContent = what;
  }

  bootDone() {
    this.el.boot.classList.add('gone');
    setTimeout(() => { this.el.boot.style.display = 'none'; }, 800);
  }

  // ── turn plate ──────────────────────────────────────────────────
  setTurn(side, thinking) {
    const f = FACTIONS[side];
    this.el.turnWho.textContent = f.name;
    this.el.turnEpi.textContent = f.epithet;
    this.el.turnPlate.querySelector('.sidebar-mark').style.background = f.banner;
    this.el.turnPlate.classList.toggle('busy', !!thinking);
  }

  setEval(cp, mateIn, playerSide) {
    if (mateIn != null) {
      this.el.evalReadout.textContent = `MATE IN ${Math.abs(mateIn)}`;
      this.el.evalReadout.style.color = (mateIn > 0) === (playerSide === 0) ? '#7fd6a8' : '#c11d2b';
      return;
    }
    if (cp == null) { this.el.evalReadout.textContent = '—'; return; }
    const fromPlayer = playerSide === 0 ? cp : -cp;
    const pawns = (fromPlayer / 100).toFixed(1);
    this.el.evalReadout.textContent = `${fromPlayer >= 0 ? '+' : ''}${pawns}`;
    this.el.evalReadout.style.color = fromPlayer >= 0 ? '#c9a24a' : '#a35a60';
  }

  // ── banners & whispers ──────────────────────────────────────────
  banner(big, sub = '', hold = 1.8) {
    this.el.bannerBig.textContent = big;
    this.el.bannerSub.textContent = sub;
    this.el.banner.classList.add('show');
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => this.el.banner.classList.remove('show'), hold * 1000);
  }

  clearBanner() {
    clearTimeout(this._bannerTimer);
    this.el.banner.classList.remove('show');
  }

  whisper(text, hold = 2.6) {
    this.el.whisper.textContent = text;
    this.el.whisper.classList.add('show');
    clearTimeout(this._whisperTimer);
    this._whisperTimer = setTimeout(() => this.el.whisper.classList.remove('show'), hold * 1000);
  }

  deathCry(spriteId) {
    const lines = DEATH_CRY[spriteId];
    if (lines) this.whisper(lines[Math.floor(Math.random() * lines.length)]);
  }

  /**
   * A wet smear across the glass, positioned where it happened on screen.
   *
   * The element is taken out of the page between smears rather than left at
   * opacity 0. It is full-screen and blended, so while it exists the compositor
   * has to work over every pixel of the window — which on a phone it was doing
   * for the whole game, to show nothing.
   */
  splat(ndcX = 0, ndcY = 0, amount = 1) {
    const el = this.el.splat;
    el.style.setProperty('--sx', `${(ndcX * 0.5 + 0.5) * 100}%`);
    el.style.setProperty('--sy', `${(-ndcY * 0.5 + 0.5) * 100}%`);
    clearTimeout(this._splatT);
    el.classList.add('on');
    void el.offsetHeight;                 // the class change has to land first
    el.style.transition = 'opacity .05s';
    el.style.opacity = String(Math.min(0.85, 0.4 * amount));
    requestAnimationFrame(() => {
      el.style.transition = 'opacity .9s ease-out';
      el.style.opacity = '0';
    });
    this._splatT = setTimeout(() => el.classList.remove('on'), 1050);
  }

  // ── ledgers ─────────────────────────────────────────────────────
  resetLedgers() {
    this.el.gravesT.innerHTML = '';
    this.el.gravesO.innerHTML = '';
    this.el.deadT.textContent = '0';
    this.el.deadO.textContent = '0';
    this.el.soulsO.textContent = '0';
    this.el.soulsT.textContent = '0';
    this.el.movesBody.innerHTML = '';
    this.el.evalReadout.textContent = '—';
  }

  /** `side` is the side that LOST the piece. */
  addGrave(side, type, souls) {
    const holder = side === 1 ? this.el.gravesT : this.el.gravesO;
    const img = document.createElement('img');
    img.src = LEDGER_ICON[type];
    img.alt = PIECE_NAME[type];
    img.title = `${pieceDef(side, type).title} — ${PIECE_NAME[type]}`;
    img.className = 'fresh';
    holder.appendChild(img);
    const counter = side === 1 ? this.el.deadT : this.el.deadO;
    counter.textContent = String(holder.children.length);
    const soulEl = side === 1 ? this.el.soulsO : this.el.soulsT;
    soulEl.textContent = String(souls);
  }

  setMoveList(sanList) {
    const b = this.el.movesBody;
    b.innerHTML = '';
    for (let i = 0; i < sanList.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'ply';
      const n = document.createElement('span'); n.className = 'n'; n.textContent = `${i / 2 + 1}.`;
      const w = document.createElement('span');
      w.className = `w${sanList[i]?.includes('x') ? ' kill' : ''}`;
      w.textContent = sanList[i] || '';
      const bl = document.createElement('span');
      bl.className = `b${sanList[i + 1]?.includes('x') ? ' kill' : ''}`;
      bl.textContent = sanList[i + 1] || '';
      row.append(n, w, bl);
      b.appendChild(row);
    }
    b.scrollTop = b.scrollHeight;
  }

  // ── promotion ───────────────────────────────────────────────────
  askPromotion(side) {
    const grid = this.el.promoGrid;
    grid.innerHTML = '';
    return new Promise((resolve) => {
      for (const t of [QUEEN, ROOK, BISHOP, KNIGHT]) {
        const def = pieceDef(side, t);
        const btn = document.createElement('button');
        btn.className = 'promo-opt';
        const img = document.createElement('img');
        img.src = `assets/derived/pieces/${def.sprite}.png`;
        img.alt = def.title;
        const nm = document.createElement('div');
        nm.className = 'nm';
        nm.textContent = def.title.toUpperCase();
        const as = document.createElement('div');
        as.className = 'as';
        as.textContent = CHESS_NAME[t];
        btn.append(img, nm, as);
        btn.addEventListener('pointerenter', () => this.h.sound?.('ui_hover'));
        btn.addEventListener('click', () => {
          this.h.sound?.('ui_click');
          this.close('promo');
          resolve(t);
        });
        grid.appendChild(btn);
      }
      this.open('promo');
    });
  }

  // ── game over ───────────────────────────────────────────────────
  gameOver({ verdict, reason, epitaph, kills, losses, moves, won }) {
    this.el.overVerdict.textContent = verdict;
    this.el.overVerdict.style.color = won === true ? '#d9b26a' : won === false ? '#c11d2b' : '#8e8578';
    this.el.overReason.textContent = reason;
    this.el.overEpitaph.textContent = epitaph;
    this.el.tallyKills.textContent = String(kills);
    this.el.tallyLosses.textContent = String(losses);
    this.el.tallyMoves.textContent = String(moves);
    this.setRematch('', true);
    this.open('over');
  }

  /** The foot of the end sheet: what the other side says to another game, and whether we may ask. */
  setRematch(note, canAsk) {
    this.el.overNote.textContent = note;
    this.el.btnAgain.style.display = canAsk ? '' : 'none';
  }

  // ── codex ───────────────────────────────────────────────────────
  _buildCodex() {
    const grid = this.el.codexGrid;
    grid.innerHTML = '';
    for (const faction of FACTIONS) {
      for (const t of PIECE_ORDER) {
        const def = ROSTER[faction.id][t];
        const card = document.createElement('div');
        card.className = 'codex-card';
        card.dataset.side = String(faction.side);
        const img = document.createElement('img');
        img.src = CODEX_PLATE[def.sprite] || `assets/derived/pieces/${def.sprite}.png`;
        img.alt = def.title;
        img.loading = 'lazy';
        const pc = document.createElement('div');
        pc.className = 'pc';
        pc.textContent = PIECE_NAME[t];
        const cap = document.createElement('div');
        cap.className = 'cap';
        const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = def.title;
        const rl = document.createElement('div'); rl.className = 'rl'; rl.textContent = `${faction.name} · ${def.role}`;
        const mv = document.createElement('div'); mv.className = 'rl mv';
        mv.textContent = t === 'k' ? 'MOVES AS THE KING' : `MOVES AS THE ${CHESS_NAME[t]}`;
        cap.append(nm, rl, mv);
        card.append(img, pc, cap);
        grid.appendChild(card);
      }
    }
  }

  /** Name whatever the cursor is over, so no creature is a mystery. */
  setHover(info, x, y) {
    const el = this.el.hoverCard;
    if (!info) { el.classList.remove('show'); this._hoverKey = null; return; }
    const key = `${info.side}${info.type}${info.title}`;
    if (key !== this._hoverKey) {
      this._hoverKey = key;
      this.el.hoverRank.textContent = `${PIECE_NAME[info.type]} · ${info.rank}`;
      this.el.hoverWho.textContent = info.title;
      this.el.hoverRole.textContent = `${info.faction} · ${info.role}`;
      el.classList.remove('oathbound', 'tollveil');
      el.classList.add(info.side === 0 ? 'oathbound' : 'tollveil');
    }
    el.style.left = `${x}px`;
    el.style.top = `${y - 14}px`;
    el.classList.add('show');
  }

  setTopDown(on) {
    $('btnTop')?.classList.toggle('on', !!on);
  }

  setFullscreen(on) {
    const b = $('btnFull');
    if (!b) return;
    b.classList.toggle('on', !!on);
    b.title = on ? 'Leave fullscreen (F)' : 'Fullscreen (F)';
  }

  /** Hide the control entirely where the browser has no element fullscreen. */
  setFullscreenAvailable(ok) {
    const b = $('btnFull');
    if (b) b.style.display = ok ? '' : 'none';
  }

  // ── cursor ──────────────────────────────────────────────────────
  setCursor(kind) {
    if (this._cursor === kind) return;
    this._cursor = kind;
    document.body.classList.remove('c-attack', 'c-interact', 'c-lock', 'c-blocked');
    if (kind) document.body.classList.add(`c-${kind}`);
  }
}
