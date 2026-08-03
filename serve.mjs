#!/usr/bin/env node
/**
 * Static server for the causeway. Zero dependencies.
 * Correct MIME types matter here: ES module workers and .webp textures both
 * fail silently under a naive server.
 *
 *   node serve.mjs [port]
 */
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname);
const PORT = Number(process.argv[2] || process.env.PORT || 8173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * Dev-only in-memory stand-in for /api/versus.
 *
 * The production function needs Upstash. This lets versus be exercised locally
 * with two tabs and no credentials. It lives HERE, in the dev server, rather
 * than as a fallback inside api/versus.js on purpose: serverless invocations do
 * not share memory, so an in-process store would be quietly broken in
 * production, which is worse than not existing.
 */
const rooms = new Map();          // id -> room
const sigs = new Map();           // `${id}:${seat}` -> string[]
const moves = new Map();          // id -> uci[]
const beats = new Map();          // `${id}:${seat}` -> ms
const seenAt = new Map();         // `${id}:${seat}` -> s   (outlives an absence)
const movedAt = new Map();        // id -> s
const CLAIM_AFTER = 120;
const STALL_AFTER = 600;
const devStale = (room, you, b) => ((b.epoch | 0) || 1) < ((room.players[you] || {}).epoch || 1);
const nowS = () => Math.floor(Date.now() / 1000);
const rid = () => {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 4 }, () => c[(Math.random() * c.length) | 0]).join('');
};
const pub = (room, you) => ({
  id: room.id, phase: room.phase, you, yourSide: you === 0 ? 0 : 1,
  players: room.players.map(p => (p ? { name: p.name } : null)),
  startFen: room.startFen, result: room.result, endReason: room.endReason,
  winnerSeat: room.winnerSeat, rematch: room.rematch, round: room.round,
  version: room.version,
});

function devVersus(b) {
  const room = b.roomId ? rooms.get(String(b.roomId).toUpperCase()) : null;
  const you = room ? room.players.findIndex(p => p && p.token === b.token) : -1;
  switch (b.action) {
    case 'ice':
      return { iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] };
    case 'create': {
      const id = rid();
      const token = Math.random().toString(16).slice(2);
      const r = {
        id, players: [{ name: b.playerName, token, epoch: 1 }], phase: 'waiting',
        startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        result: null, endReason: null, winnerSeat: null,
        rematch: [false, false], round: 1, version: 0, createdAt: nowS(),
      };
      rooms.set(id, r); moves.set(id, []);
      seenAt.set(`${id}:0`, nowS()); movedAt.set(id, nowS());
      return { roomId: id, token, epoch: 1, state: pub(r, 0) };
    }
    case 'lobby':
      return { rooms: [...rooms.values()].filter(r => r.phase === 'waiting')
        .map(r => ({ id: r.id, name: `${r.players[0].name}'s causeway`, hasPass: false })) };
    case 'join': {
      if (!room) return { __status: 404, error: 'no-room' };
      if (room.phase !== 'waiting' || room.players.length >= 2) return { __status: 409, error: 'room-full' };
      const token = Math.random().toString(16).slice(2);
      room.players.push({ name: b.playerName, token, epoch: 1 });
      room.phase = 'playing'; room.version++;
      seenAt.set(`${room.id}:1`, nowS()); movedAt.set(room.id, nowS());
      return { roomId: room.id, token, epoch: 1, state: pub(room, 1) };
    }
    case 'resume': {
      if (!room) return { __status: 404, error: 'no-room' };
      if (you < 0) return { __status: 403, error: 'bad-token' };
      room.players[you].epoch = ((room.players[you].epoch || 1) + 1);
      seenAt.set(`${room.id}:${you}`, nowS());
      const t = beats.get(`${room.id}:${1 - you}`) || 0;
      return {
        roomId: room.id, epoch: room.players[you].epoch, state: pub(room, you),
        moves: (moves.get(room.id) || []).slice(),
        oppAlive: room.players.length < 2 || Date.now() - t < 25000,
      };
    }
    case 'state': {
      if (!room) return { __status: 404, error: 'no-room' };
      if (you < 0) return { __status: 403, error: 'bad-token' };
      const other = 1 - you;
      const t = beats.get(`${room.id}:${other}`) || 0;
      const alive = room.players.length < 2 || Date.now() - t < 25000;
      const seen = seenAt.get(`${room.id}:${other}`) || room.createdAt;
      const mv = movedAt.get(room.id) || room.createdAt;
      const plies = (moves.get(room.id) || []).length;
      return {
        state: pub(room, you), oppAlive: alive,
        awayFor: alive ? 0 : Math.max(0, nowS() - seen),
        stalledFor: Math.max(0, nowS() - mv),
        claimable: room.phase === 'playing'
          && ((!alive && nowS() - seen >= CLAIM_AFTER)
            || (nowS() - mv >= STALL_AFTER && plies % 2 === other)),
        plies, yourEpoch: (room.players[you] || {}).epoch || 1,
      };
    }
    case 'claim': {
      if (!room) return { __status: 404, error: 'no-room' };
      if (you < 0) return { __status: 403, error: 'bad-token' };
      if (devStale(room, you, b)) return { __status: 409, error: 'stale-session' };
      if (room.phase !== 'playing') return { state: pub(room, you) };
      const other = 1 - you;
      const t = beats.get(`${room.id}:${other}`) || 0;
      const alive = Date.now() - t < 25000;
      const seen = seenAt.get(`${room.id}:${other}`) || room.createdAt;
      const mv = movedAt.get(room.id) || room.createdAt;
      const plies = (moves.get(room.id) || []).length;
      const gone = !alive && nowS() - seen >= CLAIM_AFTER;
      const stalled = nowS() - mv >= STALL_AFTER && plies % 2 === other;
      if (!gone && !stalled) return { __status: 409, error: 'still-here', awayFor: Math.max(0, nowS() - seen) };
      room.winnerSeat = you; room.result = 'win';
      room.endReason = gone ? 'claimed' : 'stalled';
      room.phase = 'over'; room.version++;
      return { state: pub(room, you) };
    }
    case 'heartbeat':
      if (room && you >= 0) {
        if (devStale(room, you, b)) return { __status: 409, error: 'stale-session' };
        beats.set(`${room.id}:${you}`, Date.now());
        seenAt.set(`${room.id}:${you}`, nowS());
      }
      return { ok: true };
    case 'signal': {
      if (!room || you < 0) return { __status: 404, error: 'no-room' };
      const k = `${room.id}:${you}`;
      if (b.reset) sigs.set(k, []);
      if (!sigs.has(k)) sigs.set(k, []);
      sigs.get(k).push(JSON.stringify(b.payload || {}));
      return { ok: true };
    }
    case 'signals': {
      if (!room || you < 0) return { __status: 404, error: 'no-room' };
      const list = sigs.get(`${room.id}:${1 - you}`) || [];
      const cursor = Number.isInteger(b.cursor) && b.cursor >= 0 ? b.cursor : 0;
      const slice = list.slice(cursor);
      return { msgs: slice.map(m => JSON.parse(m)), cursor: cursor + slice.length, len: list.length };
    }
    case 'move': {
      if (!room || you < 0) return { __status: 403, error: 'bad-token' };
      if (room.phase !== 'playing') return { __status: 409, error: 'not-playing' };
      const list = moves.get(room.id) || [];
      if (b.ply % 2 !== you) return { __status: 409, error: 'not-your-turn' };
      if (devStale(room, you, b)) return { __status: 409, error: 'stale-session' };
      const uci = String(b.uci).toLowerCase();
      // Same idempotence as the real thing: a retried identical ply is not a
      // second append.
      if (list.length === b.ply + 1 && list[b.ply] === uci) return { ok: true, ply: list.length };
      if (list.length !== b.ply) return { __status: 409, error: 'out-of-sync', moves: list, expectedPly: list.length };
      list.push(uci);
      moves.set(room.id, list);
      movedAt.set(room.id, nowS());
      seenAt.set(`${room.id}:${you}`, nowS());
      return { ok: true, ply: list.length };
    }
    case 'moves': {
      if (!room || you < 0) return { __status: 403, error: 'bad-token' };
      const from = Number.isInteger(b.from) && b.from >= 0 ? b.from : 0;
      return { moves: (moves.get(room.id) || []).slice(from), from };
    }
    case 'result': {
      if (!room || you < 0) return { __status: 403, error: 'bad-token' };
      if (room.phase === 'playing') {
        room.winnerSeat = (b.winnerSeat === 0 || b.winnerSeat === 1) ? b.winnerSeat : null;
        room.result = room.winnerSeat === null ? 'draw' : 'win';
        room.endReason = b.reason || null;
        room.phase = 'over'; room.version++;
      }
      return { state: pub(room, you) };
    }
    case 'rematch': {
      if (!room || you < 0) return { __status: 403, error: 'bad-token' };
      room.rematch[you] = true;
      if (room.rematch[0] && room.rematch[1]) {
        room.rematch = [false, false]; room.round++; room.phase = 'playing';
        room.result = room.endReason = room.winnerSeat = null;
        room.players.reverse(); moves.set(room.id, []);
      }
      room.version++;
      return { state: pub(room, room.players.findIndex(p => p && p.token === b.token)) };
    }
    case 'leave': {
      if (room && you >= 0 && devStale(room, you, b)) return { ok: true };
      if (room && you >= 0) {
        if (room.phase === 'waiting') rooms.delete(room.id);
        else if (room.phase === 'playing') {
          room.winnerSeat = 1 - you; room.result = 'win';
          room.endReason = 'abandoned'; room.phase = 'over'; room.version++;
        }
      }
      return { ok: true };
    }
    default:
      return { __status: 400, error: 'bad-action' };
  }
}

const server = createServer((req, res) => {
  if (req.url === '/api/versus' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      let out;
      try { out = devVersus(JSON.parse(body || '{}')); } catch (e) { out = { __status: 400, error: 'bad-json' }; }
      const status = out.__status || 200;
      delete out.__status;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end('bad path');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = join(ROOT, normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  let st;
  try {
    st = statSync(filePath);
    if (st.isDirectory()) throw new Error('dir');
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('404');
    return;
  }

  res.writeHead(200, {
    'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': 'no-cache',
    // Not required today, but keeps the door open for SharedArrayBuffer search.
    'cross-origin-resource-policy': 'same-origin',
  });
  createReadStream(filePath).pipe(res);
});

server.listen(PORT, () => {
  process.stdout.write(`BLACK BELL serving ${ROOT}\n  http://localhost:${PORT}/\n`);
});
