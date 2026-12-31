/**
 * Versus transport.
 *
 * The server keeps the match: who is here, which game it is, and the list of
 * moves. This holds a copy, and the board plays from the copy whenever it is
 * free to. Nothing is announced once and then gone, so nothing can be missed —
 * not by a board still busy with the last blow, not by a page that was hidden,
 * reloaded or without a network.
 *
 *  - What we say is repeated until the server has answered. It counts nothing
 *    twice.
 *  - What they say arrives by asking the server, and at once over a direct line
 *    when one forms. The line is only ever faster. Where no line forms at all
 *    (carrier-grade NAT with no TURN) the game plays on with a beat of delay.
 *  - Where the two lists differ, the server's is right.
 *
 * Emits 'change' (the state or the moves), 'peer' (who is here, and how the
 * line is) and 'gone' ({ code }: the room closed, or the seat was taken up in
 * another window).
 */
import { Net, RTCLink, ticker } from './peer-link.js';

/**
 * The one thing that survives the tab: a credential, never a position.
 *
 * Board, phase, whose move, the result — none of it is kept here. A returning
 * client asks the server for all of that, so a resume can fail cleanly but can
 * never restore a game that is subtly wrong. `oppName` and `savedAt` are only
 * there to phrase the card on the title screen before the server answers.
 */
const SESSION_KEY = 'bbg:vs';

export function savedSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || s.v !== 1 || !/^[A-Z2-9]{4}$/.test(s.roomId || '') || !s.token) return null;
    return s;
  } catch { return null; }
}

export function forgetSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* private mode */ }
}

const TIMING = {
  tick: 300,
  heartbeat: 10000,
  waiting: 1500,       // nobody has answered the code yet
  theirs: 900,         // it is their move, and there is no direct line
  ours: 2600,
  direct: 5000,        // the line tells us; this is only to be sure
  over: 2000,
  silent: 5000,        // no answer for this long: the trouble is on our side
  retry: 300,
};
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const isGone = (err) => err.code === 'no-room' || err.code === 'bad-token';
/** The server has understood, and says no. Anything else is worth another try. */
const isRefusal = (err) => !!err.code && !['server', 'busy', 'versus-unconfigured'].includes(err.code);

export class Versus extends EventTarget {
  constructor({ net = new Net(), Link = RTCLink, timing } = {}) {
    super();
    this.net = net;
    this.Link = Link;
    this.timing = { ...TIMING, ...timing };
    this.roomId = null;
    this.token = null;
    this.epoch = 1;              // bumped every time this seat is taken up
    this.state = null;           // the room, as the server last told it
    this.moves = [];             // this game's plies, theirs and ours
    this.closed = false;
    this.returned = false;       // a seat taken back, with a game under way

    this.connected = false;      // there is a direct line
    this.oppAlive = true;
    this.awayFor = 0;            // seconds the opponent has been gone
    this.claimable = false;      // may we end it in our favour yet?
    this.offline = false;        // the server does not answer us

    this._kept = 0;              // plies the server is known to have
    this._looked = this._beat = -Infinity;
    this._heard = now();
  }

  /** Seats swap with every game, so this always comes from the state. */
  get seat() { return this.state ? this.state.you : -1; }
  get round() { return this.state ? this.state.round : 0; }
  get opponent() { return (this.state && this.state.players[1 - this.seat]) || null; }
  get ourTurn() {
    return !!this.state && this.state.phase === 'playing' && this.moves.length % 2 === this.seat;
  }

  /** Rooms that are open to anybody. Throws where versus is not configured. */
  static async lobby(net = new Net()) { return (await net.call('lobby')).rooms || []; }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _post(action, data) {
    return this.net.call(action, { roomId: this.roomId, token: this.token, epoch: this.epoch, ...data });
  }

  // ── room lifecycle ──────────────────────────────────────────────
  async create(playerName, pass) {
    this._enter(await this.net.call('create', { playerName, pass: pass || undefined }));
  }

  async join(roomId, playerName, pass) {
    // Our own token, so that asking again after a lost answer finds the same seat.
    const token = [...crypto.getRandomValues(new Uint8Array(12))]
      .map((n) => n.toString(16).padStart(2, '0')).join('');
    const ask = { roomId: (roomId || '').toUpperCase(), playerName, pass: pass || undefined, token };
    for (let tries = 0; ; tries++) {
      try { return this._enter(await this.net.call('join', ask)); } catch (err) {
        if (isRefusal(err) || tries >= 3) throw err;
        await pause(this.timing.retry * 2 ** tries);
      }
    }
  }

  /**
   * Take a seat back after anything at all — a reload, a crash, a phone that
   * locked, a network that died. The server answers with the whole position;
   * nothing is animated, the board simply already is what it is.
   */
  async resume(roomId, token) {
    const d = await this.net.call('resume', { roomId: (roomId || '').toUpperCase(), token });
    this.returned = d.state.phase !== 'waiting';
    this._enter({ ...d, token });
  }

  _enter(d) {
    Object.assign(this, { roomId: d.roomId, token: d.token, epoch: d.epoch || 1 });
    this.link = new this.Link(this.net, this.roomId, this.token, { offers: !d.state.host });
    this.link.onOpen = () => {
      this.connected = true;
      // Whatever either of us said while there was no line.
      this._say({ k: 'list', moves: this.moves });
      this._emit('peer');
    };
    this.link.onClose = () => { this.connected = false; this._emit('peer'); this.look(); };
    this.link.onMessage = (m) => this._onMessage(m);
    this.link.warm();
    this._stop = ticker(() => this._tick(), this.timing.tick);
    this._hear(d);
    this._remember();
  }

  _remember() {
    if (this.closed || !this.state || this.state.phase === 'over') return;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        v: 1, roomId: this.roomId, token: this.token,
        oppName: this.opponent ? this.opponent.name : null, savedAt: Date.now(),
      }));
    } catch { /* private mode: resume simply will not be offered */ }
  }

  // ── hearing ─────────────────────────────────────────────────────
  _tick() {
    if (this.closed) return;
    const t = now(), T = this.timing, { phase } = this.state;
    if (t - this._beat >= T.heartbeat) {
      this._beat = t;
      this._remember();
      this._post('heartbeat').then(() => { this._heard = now(); }, (err) => this._ends(err));
    }
    const pace = phase === 'waiting' ? T.waiting : this.connected ? T.direct
      : phase === 'over' ? T.over : this.ourTurn ? T.ours : T.theirs;
    if (!this._looking && t - this._looked >= pace) this.look();
    const offline = !this.connected && t - this._heard > T.silent;
    if (offline !== this.offline) { this.offline = offline; this._emit('peer'); }
  }

  /** Ask the server how things stand. Asked again meanwhile, it asks again after. */
  look() {
    this._again = true;
    this._looking ||= (async () => {
      while (this._again && !this.closed) {
        this._again = false;
        this._looked = now();
        try { this._hear(await this._post('state', { round: this.round, from: this._kept })); }
        catch (err) { this._ends(err); }
      }
      this._looking = null;
    })();
    return this._looking;
  }

  /** Take in an answer. An older one may arrive late, and changes nothing. */
  _hear(d) {
    if (this.closed) return;
    this._heard = now();
    if (d.yourEpoch > this.epoch) { this._end('superseded'); return; }
    const was = this.state, st = d.state;
    let changed = false;
    if (!was || st.version > was.version) {
      changed = true;
      this.state = st;
      if (!was || st.round !== was.round) { this.moves = []; this._kept = 0; }
      if (st.phase === 'over') forgetSession();
      else if (was) this._remember();
      if (st.oppLeft) { this.link.close(); this.connected = false; }
      else if (st.players.length > 1 && !this._linked) { this._linked = true; this.link.connect(); }
    }
    if (d.moves && st.round === this.round) {
      changed = this._merge([...this.moves.slice(0, d.from || 0), ...d.moves]) || changed;
    }
    if ('oppAlive' in d) {
      const before = `${this.oppAlive} ${this.awayFor} ${this.claimable}`;
      this.oppAlive = d.oppAlive !== false;
      this.awayFor = d.awayFor || 0;
      this.claimable = !!d.claimable;
      if (before !== `${this.oppAlive} ${this.awayFor} ${this.claimable}`) this._emit('peer');
    }
    if (changed) this._emit('change');
  }

  /** The server's list. What it does not have yet is still on its way there. */
  _merge(list) {
    const common = Math.min(list.length, this.moves.length);
    const agree = list.slice(0, common).every((uci, i) => uci === this.moves[i]);
    this._kept = agree ? Math.max(this._kept, list.length) : list.length;
    if (agree && list.length <= this.moves.length) return false;
    this.moves = list;
    return true;
  }

  _onMessage(m) {
    if (this.closed || !m) return;
    if (m.round !== this.round || m.k === 'look') { this.look(); return; }
    const list = m.k === 'list' ? m.moves : m.k === 'move' ? [...this.moves.slice(0, m.n), m.uci] : null;
    if (!Array.isArray(list) || !list.every((uci) => UCI.test(uci))) return;
    const agree = this.moves.slice(0, list.length).every((uci, i) => uci === list[i]);
    if (!agree || (m.k === 'move' && m.n > this.moves.length)) { this.look(); return; }
    if (list.length <= this.moves.length) return;
    this.moves = list;
    this._emit('change');
    this._deliver();             // a move of ours that only they still had
  }

  /** The board cannot play what is on our list. Keep only what the server has. */
  doubt() {
    if (this._kept >= this.moves.length) return false;
    this.moves = this.moves.slice(0, this._kept);
    this.look();
    return true;
  }

  // ── saying ──────────────────────────────────────────────────────
  _say(m) { if (this.connected) this.link.send({ round: this.round, ...m }); }

  /** Our move. It stands at once, and is repeated until the server has it too. */
  play(uci) {
    const n = this.moves.length;
    this.moves = [...this.moves, uci];
    this._say({ k: 'move', n, uci });
    this._deliver();
  }

  async _deliver() {
    if (this._delivering) return;
    this._delivering = true;
    for (let fails = 0; !this.closed && this.state.phase === 'playing';) {
      const { round } = this, ply = this.moves.findIndex((_, i) => i >= this._kept && i % 2 === this.seat);
      if (ply < 0) break;
      try {
        await this._post('move', { round, ply, uci: this.moves[ply] });
        this._heard = now();
        if (round === this.round) this._kept = Math.max(this._kept, ply + 1);
        fails = 0;
      } catch (err) {
        if (this._ends(err)) break;
        // Refused: their move before it is not there yet, or the game has ended.
        if (isRefusal(err)) { fails = 0; await this.look(); }
        await pause(Math.min(3000, this.timing.retry * 2 ** fails++));
      }
    }
    this._delivering = false;
  }

  /** Something the server must hear, however long that takes. */
  async _insist(action, data) {
    const { round } = this;
    for (let fails = 0; !this.closed; fails++) {
      try {
        const d = await this._post(action, { round, ...data });
        this._hear(d);
        this._say({ k: 'look' });
        return true;
      } catch (err) {
        if (this._ends(err) || err.code === 'still-here') return false;
        await pause(Math.min(3000, this.timing.retry * 2 ** fails));
      }
    }
    return false;
  }

  /** How it ended, by our board. The first report counts, and ours may be the only one. */
  report(winnerSeat, reason) { return this._insist('result', { winnerSeat, reason }); }

  /** Another game. It begins when both have asked. */
  rematch() {
    this.asked = this.round;
    return this._insist('rematch');
  }

  /**
   * End a game the other side walked away from. The server refuses unless they
   * really have been gone, so this can be offered a little eagerly without ever
   * taking a game from someone who is still there.
   */
  async claim() {
    const won = await this._insist('claim');
    if (!won) this.look();
    return won;
  }

  async leave() {
    if (this.closed) return;
    this.closed = true;
    this._stop?.();
    forgetSession();
    for (let tries = 0; tries < 5; tries++) {
      try { await this._post('leave'); break; } catch (err) {
        if (isRefusal(err)) break;
        await pause(this.timing.retry * 2 ** tries);
      }
    }
    this.link.close({ round: this.round, k: 'look' });
  }

  /** Is this answer the end of the match for this page? */
  _ends(err) {
    if (isGone(err)) this._end('room-gone');
    else if (err.code === 'stale-session') this._end('superseded');
    return this.closed;
  }

  _end(code) {
    if (this.closed) return;
    this.closed = true;
    this._stop?.();
    this.link.close();
    this.connected = false;
    if (code === 'room-gone') forgetSession();
    this._emit('gone', { code });
  }
}
