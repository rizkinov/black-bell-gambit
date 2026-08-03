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
// Results are client-reported — casual integrity only, same stance as the rest
// of the arcade. The move list makes cheating self-evident to the opponent
// rather than preventing it.

import { createHash, randomBytes } from 'node:crypto';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const NAME_RE = /^[\w .\-]{1,12}$/;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const ROOM_TTL = 7200;          // seconds; refreshed on every room write
const LOBBY_STALE = 1800;       // prune waiting rooms after 30 min
const HB_TTL = 25;              // heartbeat TTL (client refreshes every 10 s)
const SIG_TTL = 300;            // signalling outbox TTL
const SIG_MAX = 8192;           // max signalling payload bytes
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
const roomKey = (id) => `bbg:room:${id}`;
const sigKey = (id, seat) => `bbg:sig:${id}:${seat}`;
const hbKey = (id, seat) => `bbg:hb:${id}:${seat}`;
const mvKey = (id) => `bbg:mv:${id}`;
// Last confirmed sighting of a seat, and of any move at all. Unlike the
// heartbeat these outlive an absence, so we can say how long someone has been
// gone rather than merely that they are not here this second.
const seenKey = (id, seat) => `bbg:seen:${id}:${seat}`;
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

/** Mark a seat as seen just now. Only ever called for the seat that acted. */
function touchSeat(id, seat) {
  return [['SET', seenKey(id, seat), String(now()), 'EX', String(ROOM_TTL)]];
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
    rematch: room.rematch,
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
        const id = genRoomId();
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
          ...touchSeat(id, 0),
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
        return res.json({ rooms: rooms.slice(0, 20) });
      }

      case 'join': {
        const name = typeof b.playerName === 'string' ? b.playerName.trim() : '';
        if (!NAME_RE.test(name)) return res.status(400).json({ error: 'bad-name' });
        const room = await getRoom((b.roomId || '').toUpperCase());
        if (!room) return res.status(404).json({ error: 'no-room' });
        if (room.phase !== 'waiting' || room.players.length >= 2) {
          return res.status(409).json({ error: 'room-full' });
        }
        if (room.hasPass && sha(b.pass || '') !== room.passHash) {
          return res.status(403).json({ error: 'bad-pass' });
        }
        const token = randomBytes(12).toString('hex');
        room.players.push({ name, token, epoch: 1 });
        setPhase(room, 'playing');
        await saveRoom(room);
        await redis([
          ['HDEL', 'bbg:lobby', room.id],
          ...touchSeat(room.id, 1),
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
        const room = await getRoom((b.roomId || '').toUpperCase());
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });

        const epoch = seatEpoch(room, you) + 1;
        room.players[you].epoch = epoch;
        await saveRoom(room);

        const out = await redis([
          ['LRANGE', mvKey(room.id), '0', '-1'],
          ['EXISTS', hbKey(room.id, 1 - you)],
          // Coming back is proof of life, and it re-arms the room's own clock.
          ...touchSeat(room.id, you),
          ['EXPIRE', roomKey(room.id), String(ROOM_TTL)],
        ]);
        return res.json({
          roomId: room.id, epoch,
          state: publicState(room, you),
          moves: out[0].result || [],
          oppAlive: room.players.length > 1 ? out[1].result === 1 : true,
        });
      }

      case 'state': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        const other = 1 - you;
        const out = await redis([
          ['EXISTS', hbKey(room.id, other)],
          ['GET', seenKey(room.id, other)],
          ['GET', mvtsKey(room.id)],
          ['LLEN', mvKey(room.id)],
        ]);
        const oppAlive = room.players.length > 1 ? out[0].result === 1 : true;
        const t = now();
        const seen = Number(out[1].result) || room.createdAt || t;
        const mvts = Number(out[2].result) || room.phaseTs || t;
        const plies = out[3].result || 0;
        return res.json({
          state: publicState(room, you),
          oppAlive,
          // How long the other seat has actually been gone, and whether the
          // board has moved at all. The client shows a countdown from these;
          // the server is still the judge when the claim is made.
          awayFor: oppAlive ? 0 : Math.max(0, t - seen),
          stalledFor: Math.max(0, t - mvts),
          claimable: room.phase === 'playing' && (
            (!oppAlive && t - seen >= CLAIM_AFTER)
            || (t - mvts >= STALL_AFTER && plies % 2 === other)
          ),
          plies,
          yourEpoch: seatEpoch(room, you),
        });
      }

      /**
       * The only way a game ends because somebody did not come back — and it
       * takes a deliberate press from the player who stayed. Nothing expires
       * into a loss on its own.
       */
      case 'claim': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        if (room.phase !== 'playing') return res.json({ state: publicState(room, you) });
        if (room.players.length < 2) return res.status(409).json({ error: 'still-here', awayFor: 0 });

        const other = 1 - you;
        const out = await redis([
          ['EXISTS', hbKey(room.id, other)],
          ['GET', seenKey(room.id, other)],
          ['GET', mvtsKey(room.id)],
          ['LLEN', mvKey(room.id)],
        ]);
        const t = now();
        const seen = Number(out[1].result) || room.createdAt || t;
        const mvts = Number(out[2].result) || room.phaseTs || t;
        const plies = out[3].result || 0;
        const gone = out[0].result === 0 && t - seen >= CLAIM_AFTER;
        // Nobody has moved for a long time and it is not our ply to make. This
        // catches a client wedged and heartbeating, which presence alone never
        // would, so no game can hang about forever.
        const stalled = t - mvts >= STALL_AFTER && plies % 2 === other;
        if (!gone && !stalled) {
          return res.status(409).json({ error: 'still-here', awayFor: Math.max(0, t - seen) });
        }

        room.winnerSeat = you;
        room.result = 'win';
        room.endReason = gone ? 'claimed' : 'stalled';
        setPhase(room, 'over');
        await saveRoom(room);
        return res.json({ state: publicState(room, you) });
      }

      case 'heartbeat': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        // A tab left open elsewhere must not keep this seat looking present,
        // or the player who stayed could never claim against it.
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        await redis([
          ['SETEX', hbKey(room.id, you), String(HB_TTL), '1'],
          ...touchSeat(room.id, you),
        ]);
        return res.json({ ok: true });
      }

      // ── WebRTC signalling: each seat has an outbox the other polls ──
      case 'signal': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        const raw = JSON.stringify(b.payload || {});
        if (raw.length > SIG_MAX) return res.status(400).json({ error: 'bad-input' });
        const cmds = [];
        if (b.reset) cmds.push(['DEL', sigKey(room.id, you)]);
        cmds.push(['RPUSH', sigKey(room.id, you), raw]);
        cmds.push(['EXPIRE', sigKey(room.id, you), String(SIG_TTL)]);
        await redis(cmds);
        return res.json({ ok: true });
      }

      case 'signals': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        const cursor = Number.isInteger(b.cursor) && b.cursor >= 0 ? b.cursor : 0;
        const out = await redis([
          ['LRANGE', sigKey(room.id, 1 - you), String(cursor), '-1'],
          ['LLEN', sigKey(room.id, 1 - you)],
        ]);
        const raw = out[0].result || [];
        const msgs = [];
        for (const m of raw) { try { msgs.push(JSON.parse(m)); } catch { /* skip */ } }
        // `len` lets a client notice an expired list and rewind its cursor.
        return res.json({ msgs, cursor: cursor + raw.length, len: out[1].result || 0 });
      }

      // ── the authoritative move list ──
      // Every move goes here regardless of transport. RPUSH is atomic, so the
      // list order IS the game; a client that reconnects just replays it.
      case 'move': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        if (room.phase !== 'playing') return res.status(409).json({ error: 'not-playing' });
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
        if (!ok) {
          // Behind, or replaying something that is no longer next. Hand back the truth.
          const all = (await redis([['LRANGE', mvKey(room.id), '0', '-1']]))[0].result || [];
          return res.status(409).json({ error: 'out-of-sync', moves: all, expectedPly: all.length });
        }
        // Playing is what keeps a game alive. The room's own TTL was only ever
        // set on a room write, and `move` is not one — so a game running past
        // two hours from the join lost its room while its moves survived, and
        // every action started answering 404 mid-play.
        await redis([
          ...touchSeat(room.id, you),
          ['EXPIRE', roomKey(room.id), String(ROOM_TTL)],
        ]);
        return res.json({ ok: true, ply: len });
      }

      case 'moves': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        const from = Number.isInteger(b.from) && b.from >= 0 ? b.from : 0;
        const out = await redis([['LRANGE', mvKey(room.id), String(from), '-1']]);
        return res.json({ moves: out[0].result || [], from });
      }

      // First write wins, so a result survives either side vanishing.
      case 'result': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        if (room.phase !== 'playing') return res.json({ state: publicState(room, you) });
        const w = b.winnerSeat;
        room.winnerSeat = (w === 0 || w === 1) ? w : null;
        room.result = room.winnerSeat === null ? 'draw' : 'win';
        room.endReason = typeof b.reason === 'string' ? b.reason.slice(0, 32) : null;
        setPhase(room, 'over');
        await saveRoom(room);
        return res.json({ state: publicState(room, you) });
      }

      case 'rematch': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        if (stale(room, you, b)) return res.status(409).json({ error: 'stale-session' });
        room.rematch[you] = true;
        if (room.rematch[0] && room.rematch[1]) {
          room.rematch = [false, false];
          room.round++;
          room.result = null;
          room.endReason = null;
          room.winnerSeat = null;
          setPhase(room, 'playing');
          // New round, new list — and the seats swap colours so neither side
          // is stuck playing white forever.
          room.players.reverse();
          await redis([['DEL', mvKey(room.id)]]);
        }
        await saveRoom(room);
        const idx = playerIdx(room, b.token);
        return res.json({ state: publicState(room, idx) });
      }

      case 'leave': {
        const room = await getRoom(b.roomId);
        if (!room) return res.json({ ok: true });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.json({ ok: true });
        // The tab this came from is not the one holding the seat any more.
        if (stale(room, you, b)) return res.json({ ok: true });
        if (room.phase === 'waiting') {
          await redis([
            ['DEL', roomKey(room.id)],
            ['DEL', mvKey(room.id)],
            ['HDEL', 'bbg:lobby', room.id],
          ]);
          return res.json({ ok: true });
        }
        if (room.phase === 'playing') {
          room.winnerSeat = 1 - you;
          room.result = 'win';
          room.endReason = 'abandoned';
          setPhase(room, 'over');
          await saveRoom(room);
        }
        return res.json({ ok: true });
      }

      default:
        return res.status(400).json({ error: 'bad-action' });
    }
  } catch (err) {
    const msg = String(err && err.message || err);
    if (msg === 'redis-unconfigured') {
      return res.status(503).json({ error: 'versus-unconfigured' });
    }
    return res.status(500).json({ error: 'server', detail: msg.slice(0, 120) });
  }
}
