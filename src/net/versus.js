/**
 * Versus transport.
 *
 * Two paths carry the same moves:
 *   1. a WebRTC DataChannel — instant, used whenever it connects;
 *   2. the Redis move list behind /api/versus — the authority.
 *
 * Every move is written to the list before it is announced, and the list is
 * polled continuously. So the DataChannel is a latency optimisation, not a
 * dependency: on a network where P2P never forms (carrier-grade NAT with no
 * TURN) the game still plays, just with a beat of delay. A reload replays the
 * list and the position is restored exactly.
 *
 * Emits: 'state', 'move', 'peer', 'chat', 'error'.
 */

const API = '/api/versus';

/**
 * The one thing that survives the tab: a credential, never a position.
 *
 * Board, phase, whose move, the result — none of it is kept here. A returning
 * client asks the server for all of that, so a resume can fail cleanly but can
 * never restore a game that is subtly wrong. `seat`, `round` and `oppName` are
 * only there to phrase the card on the title screen before the server answers.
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

const POLL_FAST = 900;      // ms — while it is the opponent's turn
const POLL_SLOW = 2600;     // ms — while it is ours
const HEARTBEAT = 10000;
const SIGNAL_POLL = 700;

export class Versus extends EventTarget {
  constructor() {
    super();
    this.roomId = null;
    this.token = null;
    this.epoch = 1;              // bumped every time this seat is taken up
    this.seat = -1;
    this.awayFor = 0;            // seconds the opponent has been gone
    this.claimable = false;      // may we end it in our favour yet?
    this.state = null;
    this.connected = false;      // DataChannel open
    this.oppAlive = true;
    this.movesSeen = 0;          // plies already applied locally

    this._pc = null;
    this._dc = null;
    this._sigCursor = 0;
    this._timers = [];
    this._polite = false;
    this._closed = false;
    this._lastErr = null;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  async _post(action, body = {}) {
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action, roomId: this.roomId, token: this.token, epoch: this.epoch, ...body,
      }),
    });
    let data = null;
    try { data = await r.json(); } catch { /* non-JSON error page */ }
    if (!r.ok) {
      const err = new Error((data && data.error) || `http-${r.status}`);
      err.status = r.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /**
   * Is versus available at all on this deployment?
   *
   * Ask the lobby, not `ice`. ICE is the one action that needs no database —
   * it answers with a pair of public STUN servers whether or not anything is
   * configured — so probing it reported versus as ready on a deployment with
   * no Redis behind it, and the failure surfaced later as an unexplained
   * error on the first attempt to open a room. The lobby answers 503 until
   * there is somewhere to keep the rooms.
   */
  static async available() {
    try {
      const r = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'lobby' }),
      });
      return r.ok;
    } catch { return false; }
  }

  // ── room lifecycle ──────────────────────────────────────────────
  async create(playerName, pass) {
    const d = await this._post('create', { playerName, pass: pass || undefined });
    this._enter(d, 0);
    return d.state;
  }

  async join(roomId, playerName, pass) {
    this.roomId = (roomId || '').toUpperCase();
    const d = await this._post('join', { roomId: this.roomId, playerName, pass: pass || undefined });
    this._enter(d, 1);
    return d.state;
  }

  async lobby() {
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'lobby' }),
    });
    if (!r.ok) return [];
    return (await r.json()).rooms || [];
  }

  /**
   * Adopt a server state. `seat` must come from the server every time, never be
   * cached from join: a rematch swaps the seats so neither side plays the same
   * colour forever, and a stale seat makes this client reject the opponent's
   * moves on the DataChannel and report the wrong winner.
   */
  _adopt(st) {
    this.state = st;
    if (Number.isInteger(st.you)) {
      this.seat = st.you;
      this._polite = st.you === 1;
    }
  }

  _enter(d, seat) {
    this.roomId = d.roomId;
    this.token = d.token;
    this.epoch = d.epoch || 1;
    this.seat = seat;
    this._adopt(d.state);
    // The impolite peer makes the offer; the polite one always answers. That is
    // what stops both sides offering at once (glare). Fixed for the life of the
    // peer connection — only _adopt's initial call may set it.
    this._polite = seat === 1;
    this._closed = false;
    this._remember();
    this.emit('state', d.state);
    this._startLoops();
    this._openPeer().catch(() => { /* the move list carries the game regardless */ });
  }

  _remember() {
    if (!this.roomId || !this.token) return;
    const opp = this.state && this.state.players
      ? (this.state.players[1 - this.seat] || {}).name : null;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        v: 1, roomId: this.roomId, token: this.token, epoch: this.epoch,
        seat: this.seat, round: (this.state && this.state.round) || 1,
        oppName: opp || null, savedAt: Date.now(),
      }));
    } catch { /* private mode: resume simply will not be offered */ }
  }

  /**
   * Take a seat back after anything at all — a reload, a crash, a phone that
   * locked, a network that died. Returns the position for the game to rebuild
   * from; nothing is animated, the board simply already is what it is.
   */
  async resume(roomId, token) {
    this.roomId = (roomId || '').toUpperCase();
    this.token = token;
    this.epoch = 1;
    const d = await this._post('resume', { roomId: this.roomId, token });
    this.epoch = d.epoch || 1;
    this.seat = Number.isInteger(d.state.you) ? d.state.you : 0;
    this._adopt(d.state);
    this._polite = this.seat === 1;
    this._closed = false;
    this.oppAlive = d.oppAlive !== false;
    const moves = d.moves || [];
    this.movesSeen = moves.length;
    this._remember();
    this.emit('restore', { state: d.state, moves });
    this._startLoops();
    this._openPeer().catch(() => { /* the move list carries the game regardless */ });
    return { state: d.state, moves };
  }

  /**
   * End a game the other side walked away from. The server refuses unless they
   * really have been gone, so this can be offered a little eagerly without ever
   * taking a game from someone who is still there.
   */
  async claim() {
    try {
      const d = await this._post('claim');
      const wasPolite = this._polite;
      this._adopt(d.state);
      this._polite = wasPolite;
      this.emit('state', d.state);
      return true;
    } catch (err) {
      if (err.status === 409 && err.data && err.data.error === 'still-here') {
        this.claimable = false;
        this.awayFor = err.data.awayFor || 0;
        this.emit('peer', {
          alive: this.oppAlive, connected: this.connected,
          awayFor: this.awayFor, claimable: false,
        });
      }
      return false;
    }
  }

  _startLoops() {
    this._stopLoops();
    const beat = async () => {
      if (this._closed) return;
      try { await this._post('heartbeat'); } catch { /* transient */ }
    };
    beat();
    this._timers.push(setInterval(beat, HEARTBEAT));
    this._timers.push(setInterval(() => this._pollState(), 3000));
    this._timers.push(setInterval(() => this._pollSignals(), SIGNAL_POLL));
    this._scheduleMovePoll();
  }

  _stopLoops() {
    for (const t of this._timers) clearInterval(t);
    for (const t of this._timers) clearTimeout(t);
    this._timers.length = 0;
  }

  /** Poll faster while waiting on the opponent than while it is our move. */
  _scheduleMovePoll() {
    if (this._closed) return;
    const ourTurn = this.movesSeen % 2 === this.seat;
    const delay = this.connected ? POLL_SLOW * 2 : (ourTurn ? POLL_SLOW : POLL_FAST);
    const t = setTimeout(async () => {
      await this._pollMoves();
      this._scheduleMovePoll();
    }, delay);
    this._timers.push(t);
  }

  async _pollState() {
    if (this._closed) return;
    try {
      const d = await this._post('state');
      const prevPhase = this.state && this.state.phase;
      const prevRound = this.state && this.state.round;
      const wasPolite = this._polite;
      this._adopt(d.state);
      this._polite = wasPolite;      // the peer connection outlives the seats
      // Someone took this seat up somewhere else. Everything we send from here
      // would be refused anyway, so stop rather than fight a newer tab.
      if (Number.isInteger(d.yourEpoch) && d.yourEpoch > this.epoch) {
        this._closed = true;
        this._stopLoops();
        this._teardownPeer();
        this.emit('error', { code: 'superseded' });
        return;
      }
      const away = d.awayFor || 0;
      const canClaim = !!d.claimable;
      if (d.oppAlive !== this.oppAlive || away !== this.awayFor || canClaim !== this.claimable) {
        this.oppAlive = d.oppAlive;
        this.awayFor = away;
        this.claimable = canClaim;
        this.emit('peer', {
          alive: d.oppAlive, connected: this.connected,
          awayFor: away, claimable: canClaim,
        });
      }
      if (d.state.phase !== prevPhase || d.state.round !== prevRound) {
        this.emit('state', d.state);
        // A new round resets the list; forget what we had applied.
        if (d.state.round !== prevRound) { this.movesSeen = 0; this._remember(); }
      }
      // A finished game is not something to come back to.
      if (d.state.phase === 'over') forgetSession();
    } catch (err) {
      if (err.status === 404) { forgetSession(); this.emit('error', { code: 'room-gone' }); }
    }
  }

  async _pollMoves() {
    if (this._closed || !this.roomId) return;
    try {
      const d = await this._post('moves', { from: this.movesSeen });
      for (const uci of d.moves || []) {
        this.movesSeen++;
        this.emit('move', { uci, ply: this.movesSeen - 1, viaChannel: false });
      }
    } catch { /* transient */ }
  }

  // ── sending ─────────────────────────────────────────────────────
  /**
   * Announce a move. Writes to the authority FIRST so the game cannot diverge,
   * then nudges the peer over the channel for immediacy.
   */
  async sendMove(uci, ply) {
    try {
      await this._post('move', { uci, ply });
    } catch (err) {
      if (err.status === 409 && err.data && err.data.error === 'out-of-sync') {
        this.emit('error', { code: 'out-of-sync', moves: err.data.moves || [] });
        return false;
      }
      this.emit('error', { code: 'send-failed', detail: err.message });
      return false;
    }
    this.movesSeen = Math.max(this.movesSeen, ply + 1);
    this._send({ t: 'move', uci, ply });
    return true;
  }

  async reportResult(winnerSeat, reason) {
    try {
      const d = await this._post('result', { winnerSeat, reason });
      forgetSession();
      const wasPolite = this._polite;
      this._adopt(d.state);
      this._polite = wasPolite;
      this.emit('state', d.state);
    } catch { /* the opponent's report will stand in */ }
  }

  async requestRematch() {
    try {
      const d = await this._post('rematch');
      const wasPolite = this._polite;
      this._adopt(d.state);
      this._polite = wasPolite;
      if (d.state.phase === 'playing') this.movesSeen = 0;
      this.emit('state', d.state);
    } catch { /* transient */ }
  }

  async leave() {
    this._closed = true;
    this._stopLoops();
    this._teardownPeer();
    forgetSession();
    try { await this._post('leave'); } catch { /* best effort */ }
    this.roomId = this.token = null;
    this.seat = -1;
    this.state = null;
  }

  _send(obj) {
    if (this._dc && this._dc.readyState === 'open') {
      try { this._dc.send(JSON.stringify(obj)); } catch { /* channel died */ }
    }
  }

  say(text) {
    const t = String(text || '').slice(0, 120);
    if (t) this._send({ t: 'chat', text: t });
  }

  // ── WebRTC ──────────────────────────────────────────────────────
  async _openPeer() {
    const ice = await this._post('ice').catch(() => ({ iceServers: [] }));
    const pc = new RTCPeerConnection({
      iceServers: ice.iceServers || [],
      iceCandidatePoolSize: 2,
    });
    this._pc = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) this._post('signal', { payload: { c: e.candidate } }).catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.connected = false;
        this.emit('peer', { alive: this.oppAlive, connected: false });
      }
    };
    pc.ondatachannel = (e) => this._bindChannel(e.channel);

    if (!this._polite) {
      this._bindChannel(pc.createDataChannel('bbg', { ordered: true }));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this._post('signal', { reset: true, payload: { sdp: pc.localDescription } });
    }
  }

  _bindChannel(dc) {
    this._dc = dc;
    dc.onopen = () => {
      this.connected = true;
      this.emit('peer', { alive: this.oppAlive, connected: true });
    };
    dc.onclose = () => {
      this.connected = false;
      this.emit('peer', { alive: this.oppAlive, connected: false });
    };
    dc.onmessage = (e) => {
      let m = null;
      try { m = JSON.parse(e.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'move' && typeof m.uci === 'string' && Number.isInteger(m.ply)) {
        // Only accept the next ply, and only from the seat that owns it.
        if (m.ply !== this.movesSeen || m.ply % 2 === this.seat) return;
        this.movesSeen = m.ply + 1;
        this.emit('move', { uci: m.uci, ply: m.ply, viaChannel: true });
      } else if (m.t === 'chat' && typeof m.text === 'string') {
        this.emit('chat', { text: m.text.slice(0, 120) });
      }
    };
  }

  async _pollSignals() {
    if (this._closed || !this._pc) return;
    let d;
    try { d = await this._post('signals', { cursor: this._sigCursor }); } catch { return; }
    if (typeof d.len === 'number' && d.len < this._sigCursor) this._sigCursor = 0;  // list expired
    this._sigCursor = d.cursor ?? this._sigCursor;
    for (const msg of d.msgs || []) {
      try {
        if (msg.sdp) {
          const desc = new RTCSessionDescription(msg.sdp);
          if (desc.type === 'offer') {
            await this._pc.setRemoteDescription(desc);
            const answer = await this._pc.createAnswer();
            await this._pc.setLocalDescription(answer);
            await this._post('signal', { payload: { sdp: this._pc.localDescription } });
          } else if (desc.type === 'answer' && this._pc.signalingState === 'have-local-offer') {
            await this._pc.setRemoteDescription(desc);
          }
        } else if (msg.c) {
          await this._pc.addIceCandidate(msg.c).catch(() => {});
        }
      } catch { /* a stale or duplicate signal; the relay carries on */ }
    }
  }

  _teardownPeer() {
    try { this._dc && this._dc.close(); } catch { /* already gone */ }
    try { this._pc && this._pc.close(); } catch { /* already gone */ }
    this._dc = this._pc = null;
    this.connected = false;
  }
}
