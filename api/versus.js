// Versus rooms for The Black Bell Gambit — Upstash Redis (REST, no npm deps).
//
// Matchmaking, presence, WebRTC signalling relay and match records. Follows the
// same shape as the other arcade games so one Redis database can serve them all;
// keys are prefixed `bbg:` to avoid colliding with `cvs:` / `cue:` and friends.
//
// TRANSPORT NOTE. Pool runs gameplay purely peer-to-peer because shots are
// continuous. Chess is turn-based and sparse, so this keeps an authoritative
// move LIST in Redis as well: the DataChannel delivers moves instantly, and the
// list is the fallback when P2P never connects (CGNAT without TURN) and the
// reconciliation source after a reload or a dropped channel. A handful of moves
// a minute is nothing to Redis, and it makes the mode work everywhere.
//
// A client repeats what it says until it gets an answer, so nothing here may count
// twice: a ply is appended once, everything else names its round, and all changes
// to a room go through change(), one at a time.
//
// Results are client-reported — casual integrity only, same stance as the rest
// of the arcade. The move list makes cheating self-evident to the opponent
// rather than preventing it.

import { createHash, randomBytes } from 'node:crypto';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const NAME_RE = /^[\w .\-]{1,12}$/;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const ROOM_TTL = 7200;          // seconds; refreshed by every write and heartbeat
const LOBBY_STALE = 1800;       // prune waiting rooms after 30 min
const HB_TTL = 45;              // heartbeat TTL (client refreshes every 10 s)
const SIG_TTL = 300;            // signalling outbox TTL
const SIG_MAX = 8192;           // max signalling payload bytes
const SIG_BATCH = 24;           // max payloads per call
const MOVE_TTL = 7200;
const MOVE_CAP = 600;           // plies; far beyond any real game
// Nothing here ever takes a game away from a player on a timer — a locked phone
// is not a forfeit. These only gate what the OTHER player is allowed to claim.
const CLAIM_AFTER = 120;        // s of confirmed absence before a claim is granted
const STALL_AFTER = 600;        // s with no ply at all before the waiting side may claim

async function redis(commands) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error('redis-unconfigured');
  const r = await fetch(`${REDIS_URL}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  return r.json();
}

const now = () => Math.floor(Date.now() / 1000);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
// Presence and signalling belong to a person: 0 opened the room, 1 joined. The
// seats say who plays white, and a rematch swaps them.
const who = (room, seat) => (room.round % 2 ? seat : 1 - seat);
const roomKey = (id) => `bbg:room:${id}`;
const lockKey = (id) => `bbg:lock:${id}`;
const sigKey = (id, person) => `bbg:sig:${id}:${person}`;
const hbKey = (id, person) => `bbg:hb:${id}:${person}`;
const mvKey = (id) => `bbg:mv:${id}`;
// Last confirmed sighting of a person, and of any move at all. Unlike the
// heartbeat these outlive an absence, so we can say how long someone has been
// gone rather than merely that they are not here this second.
const seenKey = (id, person) => `bbg:seen:${id}:${person}`;
const mvtsKey = (id) => `bbg:mvts:${id}`;

/**
 * Append one ply, atomically, and idempotently for a retry of the same ply.
 *
 * This used to be LLEN then RPUSH in two separate round trips, which is a
 * check-then-act race: a client that retries a move whose first attempt
 * actually landed appends it twice, and a duplicated ply corrupts the list
 * permanently — there is no way back, because the list IS the game. Reconnect
 * makes exactly that retry routine, so the read and the write have to be one
 * operation.
 *
 * Returns [ok, length]. ok is 1 when the list now ends with this ply.
 */
const MOVE_SCRIPT = `
local len = redis.call('LLEN', KEYS[1])
local want = tonumber(ARGV[1])
if len == want then
  redis.call('RPUSH', KEYS[1], ARGV[2])
  redis.call('EXPIRE', KEYS[1], ARGV[3])
  redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[3])
  return {1, len + 1}
end
if len == want + 1 and redis.call('LINDEX', KEYS[1], want) == ARGV[2] then
  return {1, len}
end
return {0, len}
`;

/** Mark a person as here just now. Only ever called for the one who acted. */
function touch(id, person) {
  return [
    ['SETEX', hbKey(id, person), String(HB_TTL), '1'],
    ['SET', seenKey(id, person), String(now()), 'EX', String(ROOM_TTL)],
    ['EXPIRE', roomKey(id), String(ROOM_TTL)],
    ['EXPIRE', mvKey(id), String(MOVE_TTL)],
  ];
}

/**
 * A seat may be taken up again — that is the whole point of resume — but only
 * one client may act as it. Every attach mints a higher epoch; anything older
 * is a tab someone left open behind them, and it must not be able to move,
 * concede, or keep the seat looking present on behalf of a player who is not
 * there. Clients from before this existed send nothing and read as epoch 1,
 * which is what a room minted before this existed also reports.
 */
const seatEpoch = (room, seat) => (room.players[seat] && room.players[seat].epoch) || 1;

function stale(room, you, b) {
  const sent = Number.isInteger(b.epoch) && b.epoch > 0 ? b.epoch : 1;
  return sent < seatEpoch(room, you);
}

function genRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous glyphs
  let id = '';
  for (let i = 0; i < 4; i++) id += chars[(Math.random() * chars.length) | 0];
  return id;
}

async function getRoom(id) {
  if (!/^[A-Z2-9]{4}$/.test(id || '')) return null;
  const out = await redis([['GET', roomKey(id)]]);
  return out[0].result ? JSON.parse(out[0].result) : null;
}

async function saveRoom(room) {
  room.version++;
  await redis([['SET', roomKey(room.id), JSON.stringify(room), 'EX', String(ROOM_TTL)]]);
}

const playerIdx = (room, token) => room.players.findIndex((p) => p && p.token === token);

/** An answer that is not a state. */
class Refused extends Error {
  constructor(status, error) { super(error); this.status = status; }
}
const refuse = (status, error) => { throw new Refused(status, error); };

/** The room somebody asks about, and their seat in it. */
async function seated(b) {
  const room = await getRoom(b.roomId);
  if (!room) refuse(404, 'no-room');
  const you = playerIdx(room, b.token);
  if (you < 0) refuse(403, 'bad-token');
  return { room, you };
}

/**
 * Read a room, change it and write it back, while nobody else can. `f` gets the
 * room and the seat of the one who asks. Answers with the room as saved, or as
 * it is when `f` returns false.
 */
async function change(id, token, f) {
  if (!/^[A-Z2-9]{4}$/.test(id || '')) refuse(404, 'no-room');
  for (let i = 0; (await redis([['SET', lockKey(id), '1', 'NX', 'EX', '4']]))[0].result !== 'OK'; i++) {
    if (i > 60) refuse(503, 'busy');
    await new Promise((r) => setTimeout(r, 25 + Math.random() * 50));
  }
  try {
    const room = await getRoom(id);
    if (!room) refuse(404, 'no-room');
    const you = token === undefined ? -1 : playerIdx(room, token);
    if (token !== undefined && you < 0) refuse(403, 'bad-token');
    if (await f(room, you) !== false) await saveRoom(room);
    return { room, you: token === undefined ? you : playerIdx(room, token) };
  } finally {
    await redis([['DEL', lockKey(id)]]);
  }
}

/** Is this said about the game that is on? A repeat may arrive a round late. */
const thisRound = (room, b) => b.round === undefined || b.round === room.round;

/**
 * Who is here, and may the one who waits end it? The client only shows this; a
 * claim is judged again when it is made.
 */
async function presence(room, you, from = 0) {
  const other = who(room, 1 - you), t = now();
  const out = await redis([
    ['EXISTS', hbKey(room.id, other)],
    ['GET', seenKey(room.id, other)],
    ['GET', mvtsKey(room.id)],
    ['LRANGE', mvKey(room.id), '0', '-1'],
  ]);
  const alone = room.players.length < 2;
  const oppAlive = alone || out[0].result === 1;
  const awayFor = oppAlive ? 0 : Math.max(0, t - (Number(out[1].result) || room.createdAt || t));
  const stalledFor = Math.max(0, t - (Number(out[2].result) || room.phaseTs || t));
  const all = out[3].result || [];
  const gone = !oppAlive && awayFor >= CLAIM_AFTER;
  // Nobody has moved for a long time and it is not our ply to make. This
  // catches a client wedged and heartbeating, which presence alone never
  // would, so no game can hang about forever.
  const stalled = !alone && stalledFor >= STALL_AFTER && all.length % 2 === 1 - you;
  return {
    oppAlive, awayFor, gone, stalled,
    claimable: room.phase === 'playing' && (gone || stalled),
    moves: all.slice(from), from,
  };
}

function setPhase(room, phase) {
  room.phase = phase;
  room.phaseTs = now();
}

/** What a client is allowed to see. Tokens never leave the server. */
function publicState(room, you) {
  return {
    id: room.id,
    phase: room.phase,
    you,
    // Seat 0 always holds the Oathbound (white). Chess needs a fixed mapping so
    // both clients agree on orientation and whose turn it is.
    yourSide: you === 0 ? 0 : 1,
    players: room.players.map((p) => (p ? { name: p.name } : null)),
    startFen: room.startFen,
    result: room.result,
    endReason: room.endReason,
    winnerSeat: room.winnerSeat,
    // Votes for another game: ours, theirs, and whether they are still there to ask.
    rematch: [!!room.rematch[you], !!room.rematch[1 - you]],
    oppLeft: !!(room.left && room.left[who(room, 1 - you)]),
    host: who(room, you) === 0,
    round: room.round,
    version: room.version,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method' });
  }
  const b = req.body || {};

  try {
    switch (b.action) {

      // ICE config. STUN alone cannot cross carrier-grade NAT (most cellular);
      // set TURN_URLS (comma-separated, include a :443 and a ?transport=tcp
      // entry to also rescue UDP-hostile WiFi) + TURN_USERNAME + TURN_CREDENTIAL.
      // Without them this is STUN-only and the Redis move relay carries the game.
      case 'ice': {
        const servers = [
          { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
        ];
        if (process.env.TURN_URLS && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
          servers.push({
            urls: process.env.TURN_URLS.split(',').map((u) => u.trim()).filter(Boolean),
            username: process.env.TURN_USERNAME,
            credential: process.env.TURN_CREDENTIAL,
          });
        }
        return res.json({ iceServers: servers });
      }

      case 'create': {
        const name = typeof b.playerName === 'string' ? b.playerName.trim() : '';
        if (!NAME_RE.test(name)) return res.status(400).json({ error: 'bad-name' });
        let id = genRoomId();
        while (await getRoom(id)) id = genRoomId();
        const token = randomBytes(12).toString('hex');
        const room = {
          id,
          createdAt: now(),
          hasPass: !!b.pass,
          passHash: b.pass ? sha(b.pass) : null,
          players: [{ name, token, epoch: 1 }],
          phase: 'waiting',
          phaseTs: now(),
          startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          result: null,
          endReason: null,
          winnerSeat: null,
          rematch: [false, false],
          round: 1,
          version: 0,
        };
        await saveRoom(room);
        await redis([
          ['DEL', mvKey(id)],
          ['DEL', mvtsKey(id)],
          ...touch(id, 0),
          ['HSET', 'bbg:lobby', id, JSON.stringify({
            name: `${name}'s causeway`, hasPass: room.hasPass, ts: now(),
          })],
        ]);
        return res.json({ roomId: id, token, epoch: 1, state: publicState(room, 0) });
      }

      case 'lobby': {
        const out = await redis([['HGETALL', 'bbg:lobby']]);
        const flat = out[0].result || [];
        const rooms = [];
        const stale = [];
        for (let i = 0; i < flat.length; i += 2) {
          try {
            const e = JSON.parse(flat[i + 1]);
            if (now() - e.ts > LOBBY_STALE) stale.push(flat[i]);
            else rooms.push({ id: flat[i], name: e.name, hasPass: e.hasPass });
          } catch { stale.push(flat[i]); }
        }
        if (stale.length) await redis([['HDEL', 'bbg:lobby', ...stale]]);
        // Nobody answers in a room whose owner has gone. A friend still gets in by code.
        const here = rooms.length ? await redis(rooms.map((r) => ['EXISTS', hbKey(r.id, 0)])) : [];
        return res.json({ rooms: rooms.filter((r, i) => here[i].result === 1).slice(0, 20) });
      }

      case 'join': {
        const name = typeof b.playerName === 'string' ? b.playerName.trim() : '';
        if (!NAME_RE.test(name)) return res.status(400).json({ error: 'bad-name' });
        // The guest may bring the token. Whoever asks again, because the answer
        // got lost, then finds the seat taken by nobody but themself.
        const token = /^[0-9a-f]{24}$/.test(b.token || '') ? b.token : randomBytes(12).toString('hex');
        const { room } = await change(String(b.roomId || '').toUpperCase(), undefined, (r) => {
          if (playerIdx(r, token) === 1) return false;
          if (r.phase !== 'waiting' || r.players.length >= 2) refuse(409, 'room-full');
          if (r.hasPass && sha(b.pass || '') !== r.passHash) refuse(403, 'bad-pass');
          r.players.push({ name, token, epoch: 1 });
          setPhase(r, 'playing');
        });
        await redis([
          ['HDEL', 'bbg:lobby', room.id],
          ...touch(room.id, 1),
          ['SET', mvtsKey(room.id), String(now()), 'EX', String(ROOM_TTL)],
        ]);
        return res.json({ roomId: room.id, token, epoch: 1, state: publicState(room, 1) });
      }

      /**
       * Take a seat back. The token is the whole credential: a client that
       * kept it can re-attach at any point inside the room's life, whatever
       * happened to the tab that earned it.
       *
       * Answers with the position as well as the state, because a returning
       * client has nothing — it rebuilds the board by replaying this list, and
       * asking for it separately would leave a window where it knows it is in
       * a game but not what the game looks like.
       */
      case 'resume': {
        const { room, you } = await change(String(b.roomId || '').toUpperCase(), String(b.token), (r, seat) => {
          r.players[seat].epoch = seatEpoch(r, seat) + 1;
        });
        // Coming back is proof of life, and it re-arms the room's own clock.
        await redis(touch(room.id, who(room, you)));
        return res.json({
          roomId: room.id, epoch: seatEpoch(room, you),
          state: publicState(room, you), ...await presence(room, you),
        });
      }

      /** Everything a client needs to follow a game: who is here, the state, and the moves from `from` on. */
      case 'state': {
        const { room, you } = await seated(b);
        const from = b.round === room.round && Number.isInteger(b.from) && b.from > 0 ? b.from : 0;
        return res.json({
          state: publicState(room, you), yourEpoch: seatEpoch(room, you),
          ...await presence(room, you, from),
        });
      }

      /**
       * The only way a game ends because somebody did not come back — and it
       * takes a deliberate press from the player who stayed. Nothing expires
       * into a loss on its own.
       */
      case 'claim': {
        const { room, you } = await change(b.roomId, b.token, async (r, seat) => {
          if (stale(r, seat, b)) refuse(409, 'stale-session');
          if (r.phase !== 'playing') return false;
          const { gone, stalled } = await presence(r, seat);
          if (r.players.length < 2 || (!gone && !stalled)) refuse(409, 'still-here');
          r.winnerSeat = seat;
          r.result = 'win';
          r.endReason = gone ? 'claimed' : 'stalled';
          setPhase(r, 'over');
        });
        return res.json({ state: publicState(room, you) });
      }

      case 'heartbeat': {
        const { room, you } = await seated(b);
        // A tab left open elsewhere must not keep this seat looking present,
        // or the player who stayed could never claim against it.
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        await redis(touch(room.id, who(room, you)));
        return res.json({ ok: true });
      }

      // ── WebRTC signalling: each seat has an outbox the other polls ──
      case 'signal': {
        const { room, you } = await seated(b);
        const list = (Array.isArray(b.payloads) ? b.payloads : [b.payload || {}]).map((p) => JSON.stringify(p));
        if (!list.length || list.length > SIG_BATCH || list.some((raw) => raw.length > SIG_MAX)) {
          return res.status(400).json({ error: 'bad-input' });
        }
        const key = sigKey(room.id, who(room, you));
        await redis([['RPUSH', key, ...list], ['EXPIRE', key, String(SIG_TTL)]]);
        return res.json({ ok: true });
      }

      case 'signals': {
        const { room, you } = await seated(b);
        const cursor = Number.isInteger(b.cursor) && b.cursor >= 0 ? b.cursor : 0;
        const key = sigKey(room.id, who(room, 1 - you));
        const out = await redis([['LRANGE', key, String(cursor), '-1'], ['LLEN', key], ['LINDEX', key, '0']]);
        const raw = out[0].result || [];
        const msgs = [];
        for (const m of raw) { try { msgs.push(JSON.parse(m)); } catch { /* skip */ } }
        // A list that nobody wrote to expires, and the next one starts at zero.
        // `len` and `head` tell the client, whose cursor belongs to the old one.
        const head = out[2].result ? sha(out[2].result).slice(0, 10) : '';
        return res.json({ msgs, cursor: cursor + raw.length, len: out[1].result || 0, head });
      }

      // ── the authoritative move list ──
      // Every move goes here regardless of transport. RPUSH is atomic, so the
      // list order IS the game; a client that reconnects just replays it.
      case 'move': {
        const { room, you } = await seated(b);
        if (room.phase !== 'playing' || !thisRound(room, b)) return res.status(409).json({ error: 'not-playing' });
        const uci = String(b.uci || '').toLowerCase();
        if (!UCI_RE.test(uci)) return res.status(400).json({ error: 'bad-move' });
        const ply = Number.isInteger(b.ply) && b.ply >= 0 ? b.ply : -1;
        if (ply < 0) return res.status(400).json({ error: 'bad-ply' });
        // Seat 0 owns even plies, seat 1 odd. A move out of turn is refused.
        if (ply % 2 !== you) return res.status(409).json({ error: 'not-your-turn' });
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        if (ply >= MOVE_CAP) return res.status(409).json({ error: 'too-long' });

        const ev = await redis([['EVAL', MOVE_SCRIPT, '2', mvKey(room.id), mvtsKey(room.id),
          String(ply), uci, String(MOVE_TTL), String(now())]]);
        const [ok, len] = ev[0].result || [0, 0];
        // Behind, or replaying something that is no longer next: the client asks for the list.
        if (!ok) return res.status(409).json({ error: 'out-of-sync' });
        // Playing is what keeps a game alive: a move re-arms the room's clock too.
        await redis(touch(room.id, who(room, you)));
        return res.json({ ok: true, ply: len });
      }

      /** For pages opened before `state` carried the moves. */
      case 'moves': {
        const { room } = await seated(b);
        const from = Number.isInteger(b.from) && b.from > 0 ? b.from : 0;
        const out = await redis([['LRANGE', mvKey(room.id), String(from), '-1']]);
        return res.json({ moves: out[0].result || [], from });
      }

      // First write wins, so a result survives either side vanishing.
      case 'result': {
        const { room, you } = await change(b.roomId, b.token, (r, seat) => {
          if (stale(r, seat, b)) refuse(409, 'stale-session');
          if (r.phase !== 'playing' || !thisRound(r, b)) return false;
          const w = b.winnerSeat;
          r.winnerSeat = (w === 0 || w === 1) ? w : null;
          r.result = r.winnerSeat === null ? 'draw' : 'win';
          r.endReason = typeof b.reason === 'string' ? b.reason.slice(0, 32) : null;
          setPhase(r, 'over');
        });
        return res.json({ state: publicState(room, you) });
      }

      case 'rematch': {
        const { room, you } = await change(b.roomId, b.token, async (r, seat) => {
          if (stale(r, seat, b)) refuse(409, 'stale-session');
          if (r.phase !== 'over' || !thisRound(r, b) || r.players.length < 2) return false;
          r.rematch[seat] = true;
          if (!r.rematch[0] || !r.rematch[1]) return true;
          r.rematch = [false, false];
          r.round++;
          r.result = null;
          r.endReason = null;
          r.winnerSeat = null;
          setPhase(r, 'playing');
          // New round, new list — and the seats swap colours so neither side
          // is stuck playing white forever.
          r.players.reverse();
          await redis([
            ['DEL', mvKey(r.id)],
            ['SET', mvtsKey(r.id), String(now()), 'EX', String(ROOM_TTL)],
          ]);
          return true;
        });
        return res.json({ state: publicState(room, you) });
      }

      case 'leave': {
        let empty = false;
        await change(b.roomId, b.token, (r, seat) => {
          // The tab this came from may not be the one holding the seat any more.
          if (stale(r, seat, b)) return false;
          if (r.phase === 'waiting') { empty = true; return false; }
          // The other side is told, and nobody waits for a rematch that cannot come.
          r.left = r.left || [false, false];
          r.left[who(r, seat)] = true;
          if (r.phase === 'playing') {
            r.winnerSeat = 1 - seat;
            r.result = 'win';
            r.endReason = 'abandoned';
            setPhase(r, 'over');
          }
          return true;
        }).catch((err) => { if (!(err instanceof Refused)) throw err; });
        if (empty) {
          await redis([['DEL', roomKey(b.roomId)], ['DEL', mvKey(b.roomId)], ['HDEL', 'bbg:lobby', b.roomId]]);
        }
        return res.json({ ok: true });
      }

      default:
        return res.status(400).json({ error: 'bad-action' });
    }
  } catch (err) {
    if (err instanceof Refused) return res.status(err.status).json({ error: err.message });
    const msg = String(err && err.message || err);
    if (msg === 'redis-unconfigured') {
      return res.status(503).json({ error: 'versus-unconfigured' });
    }
    return res.status(500).json({ error: 'server', detail: msg.slice(0, 120) });
  }
}
