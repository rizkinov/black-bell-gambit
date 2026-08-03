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
          players: [{ name, token }],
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
          ['HSET', 'bbg:lobby', id, JSON.stringify({
            name: `${name}'s causeway`, hasPass: room.hasPass, ts: now(),
          })],
        ]);
        return res.json({ roomId: id, token, state: publicState(room, 0) });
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
        room.players.push({ name, token });
        setPhase(room, 'playing');
        await saveRoom(room);
        await redis([['HDEL', 'bbg:lobby', room.id]]);
        return res.json({ roomId: room.id, token, state: publicState(room, 1) });
      }

      case 'state': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        let oppAlive = true;
        if (room.players.length > 1) {
          const hb = await redis([['EXISTS', hbKey(room.id, 1 - you)]]);
          oppAlive = hb[0].result === 1;
        }
        return res.json({ state: publicState(room, you), oppAlive });
      }

      case 'heartbeat': {
        const room = await getRoom(b.roomId);
        if (!room) return res.status(404).json({ error: 'no-room' });
        const you = playerIdx(room, b.token);
        if (you < 0) return res.status(403).json({ error: 'bad-token' });
        await redis([['SETEX', hbKey(room.id, you), String(HB_TTL), '1']]);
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

        const len = (await redis([['LLEN', mvKey(room.id)]]))[0].result || 0;
        if (len !== ply) {
          // Someone is behind or replaying. Hand back the truth.
          const all = (await redis([['LRANGE', mvKey(room.id), '0', '-1']]))[0].result || [];
          return res.status(409).json({ error: 'out-of-sync', moves: all, expectedPly: all.length });
        }
        if (len >= MOVE_CAP) return res.status(409).json({ error: 'too-long' });
        await redis([
          ['RPUSH', mvKey(room.id), uci],
          ['EXPIRE', mvKey(room.id), String(MOVE_TTL)],
        ]);
        return res.json({ ok: true, ply: len + 1 });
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
