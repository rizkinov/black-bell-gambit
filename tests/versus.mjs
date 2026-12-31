/**
 * Two people, one causeway, and a bad network between them.
 *
 *   node tests/versus.mjs
 *
 * The first half talks to /api/versus itself, on a store in memory. The second
 * half lets two clients play through it while requests fail, answers get lost,
 * the direct line comes and goes and pages reload. What has to hold is always
 * the same: both have the same moves, in the same order, each of them once.
 */
import { memoryStore } from '../tools/memory_store.mjs';
import * as Chess from '../src/chess/engine.js';

process.env.KV_REST_API_URL = 'http://store.test';
process.env.KV_REST_API_TOKEN = 'x';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${extra}`); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 8000) => {
  for (const end = Date.now() + ms; !f(); await wait(3)) if (Date.now() > end) throw new Error(`waited in vain: ${what}`);
};

let store, clock = 0, storeLag = 0;
const realNow = Date.now;
Date.now = () => realNow() + clock * 1000;      // presence is counted in minutes
globalThis.fetch = async (url, o) => {
  if (storeLag) await wait(Math.random() * storeLag);
  const out = store.pipeline(JSON.parse(o.body));
  if (storeLag) await wait(Math.random() * storeLag);
  return { ok: true, json: async () => out };
};
const { default: handler } = await import('../api/versus.js');
const { Versus, savedSession } = await import('../src/net/versus.js');

const post = async (body) => {
  let code = 200, data;
  const res = {
    setHeader() {}, status(c) { code = c; return res; }, json(d) { data = JSON.parse(JSON.stringify(d)); return res; },
  };
  await handler({ method: 'POST', body: JSON.parse(JSON.stringify(body)) }, res);
  return { code, ...data };
};
const fresh = () => { store = memoryStore(); clock = 0; storeLag = 0; };
const call = (p, action, more) => post({ action, roomId: p.roomId, token: p.token, epoch: p.epoch, ...more });
async function pair() {
  fresh();
  const a = await post({ action: 'create', playerName: 'ANNA' });
  const b = await post({ action: 'join', roomId: a.roomId, playerName: 'BEN' });
  return [a, b].map(({ roomId, token, epoch }) => ({ roomId, token, epoch }));
}
const list = (p) => store.data.get(`bbg:mv:${p.roomId}`) || [];

console.log('\n── the room ──');
{
  const [a, b] = await pair();
  const s = (await call(a, 'state')).state, t = (await call(b, 'state')).state;
  ok('whoever opens it holds the Oathbound', s.yourSide === 0 && t.yourSide === 1);
  ok('a third is turned away', (await post({ action: 'join', roomId: a.roomId, playerName: 'CARL' })).error === 'room-full');

  const c = await post({ action: 'create', playerName: 'CARL' });
  const ask = { action: 'join', roomId: c.roomId, playerName: 'DORA', token: 'ab'.repeat(12) };
  const first = await post(ask), again = await post(ask);
  ok('joining twice is joining once', first.code === 200 && again.code === 200
    && again.token === first.token && again.state.players.length === 2, JSON.stringify(again));
  ok('a taken seat is not opened by a made-up token',
    (await post({ ...ask, token: 'cd'.repeat(12) })).error === 'room-full');
}

console.log('\n── a ply counts once ──');
{
  const [a, b] = await pair();
  const m = (p, ply, uci, round = 1) => call(p, 'move', { ply, uci, round });
  ok('a move is taken', (await m(a, 0, 'e2e4')).ok);
  ok('and taken again without counting twice', (await m(a, 0, 'e2e4')).ok && list(a).length === 1);
  ok('not out of turn', (await m(a, 1, 'd2d4')).error === 'not-your-turn');
  ok('not ahead of theirs', (await m(a, 2, 'd2d4')).error === 'out-of-sync');
  storeLag = 4;
  await Promise.all([m(b, 1, 'e7e5'), m(b, 1, 'e7e5'), m(b, 1, 'e7e5')]);
  ok('three at once are one', list(a).join() === 'e2e4,e7e5', list(a).join());
  const d = await call(a, 'state', { round: 1, from: 1 });
  ok('the state brings what is new', d.from === 1 && d.moves.join() === 'e7e5');
  ok('and everything to whoever asks about another game', (await call(a, 'state', { round: 7, from: 1 })).moves.length === 2);
}

console.log('\n── the end, and another game ──');
{
  const [a, b] = await pair();
  await call(a, 'move', { ply: 0, uci: 'e2e4', round: 1 });
  await Promise.all([call(a, 'result', { round: 1, winnerSeat: 1, reason: 'resigned' }),
    call(b, 'result', { round: 1, winnerSeat: 0, reason: 'checkmate' })]);
  const end = (await call(a, 'state')).state;
  ok('one report stands', end.phase === 'over' && ['resigned', 'checkmate'].includes(end.endReason));
  await call(a, 'rematch', { round: 1 });
  ok('the other side sees who has asked', (await call(b, 'state')).state.rematch.join() === 'false,true');
  storeLag = 5;
  await Promise.all([call(a, 'rematch', { round: 1 }), call(b, 'rematch', { round: 1 })]);
  storeLag = 0;
  const s = (await call(a, 'state')).state;
  ok('both have asked: the second game', s.phase === 'playing' && s.round === 2, JSON.stringify(s));
  ok('on a clean list, with the sides changed', list(a).length === 0 && s.yourSide === 1);
  await call(b, 'result', { round: 1, winnerSeat: 0, reason: 'resigned' });
  ok('a late report about the first game ends nothing', (await call(a, 'state')).state.phase === 'playing');
  await call(a, 'rematch', { round: 1 });
  ok('a late vote is no vote', (await call(b, 'state')).state.rematch.join() === 'false,false');
}
for (let i = 0; i < 20; i++) {
  const [a, b] = await pair();
  await call(a, 'result', { round: 1, winnerSeat: 0, reason: 'x' });
  storeLag = 6;
  await Promise.all([call(a, 'rematch', { round: 1 }), call(b, 'rematch', { round: 1 })]);
  const { round } = (await call(a, 'state')).state;
  if (round !== 2) { ok('two votes in the same moment both count', false, `round ${round}`); break; }
  if (i === 19) ok('two votes in the same moment both count', true);
}

console.log('\n── being away ──');
{
  const [a, b] = await pair();
  for (const p of [a, b]) await call(p, 'heartbeat');
  ok('a claim against somebody who is here is refused', (await call(a, 'claim', { round: 1 })).error === 'still-here');
  clock += 60; await call(a, 'heartbeat');
  let d = await call(a, 'state');
  ok('a minute of silence is noticed, and is not a loss', !d.oppAlive && d.awayFor >= 60 && !d.claimable);
  clock += 70; await call(a, 'heartbeat');
  d = await call(a, 'state');
  ok('after two minutes it can be claimed', d.claimable);
  ok('and is', (await call(a, 'claim', { round: 1 })).state.endReason === 'claimed');
  ok('claiming twice is claiming once', (await call(a, 'claim', { round: 1 })).state.winnerSeat === 0);
}
{
  const [a, b] = await pair();
  for (let i = 0; i < 400; i++) { clock += 30; await call(a, 'heartbeat'); }
  ok('a room lives as long as somebody is in it', (await call(a, 'state')).code === 200);
  await call(b, 'heartbeat');
  ok('and the other finds the way back', (await call(b, 'resume')).state?.phase === 'playing');
}
{
  // Seats swap with every game; who is here must not swap with them.
  const [a, b] = await pair();
  await call(a, 'result', { round: 1, winnerSeat: 0, reason: 'x' });
  await call(a, 'rematch', { round: 1 }); await call(b, 'rematch', { round: 1 });
  clock += 60; await call(a, 'heartbeat');
  ok('in the second game the one who left is still the one who is missing',
    !(await call(a, 'state')).oppAlive && (await call(b, 'state')).oppAlive);
}
{
  const [a, b] = await pair();
  storeLag = 5;
  const both = await Promise.all([call(a, 'resume'), call(a, 'resume')]);
  storeLag = 0;
  ok('two windows never hold the seat together', both[0].epoch !== both[1].epoch, JSON.stringify(both.map((d) => d.epoch)));
  ok('the older one is told', (await call(a, 'heartbeat')).error === 'stale-session');
  ok('and cannot move', (await call(a, 'move', { ply: 0, uci: 'e2e4', round: 1 })).error === 'stale-session');
  void b;
}
{
  fresh();
  const a = await post({ action: 'create', playerName: 'ANNA' });
  ok('an open room is listed', (await post({ action: 'lobby' })).rooms.length === 1);
  clock += 60;
  ok('and not without its owner', (await post({ action: 'lobby' })).rooms.length === 0);
  ok('a friend with the code still gets in', (await post({ action: 'join', roomId: a.roomId, playerName: 'BEN' })).code === 200);
}
{
  const [a, b] = await pair();
  await call(a, 'result', { round: 1, winnerSeat: 0, reason: 'x' });
  await call(a, 'leave');
  const s = (await call(b, 'state')).state;
  ok('whoever leaves after the end is not waited for', s.oppLeft && s.phase === 'over');
  const [c, d] = await pair();
  await call(c, 'leave');
  ok('whoever leaves a game gives it away', (await call(d, 'state')).state.endReason === 'abandoned');
}

// ── two clients ───────────────────────────────────────────────────
const TIMING = {
  tick: 4, heartbeat: 50, waiting: 12, theirs: 8, ours: 20, direct: 40, over: 15, silent: 90, retry: 3,
};
/** What lies between the players: a server that may not answer, and a line that may not form. */
class World {
  constructor() {
    fresh();
    this.fails = 0; this.loses = 0; this.lag = 2; this.lines = []; this.line = false; this.calls = 0;
  }
  net() {
    return {
      call: async (action, data = {}) => {
        this.calls++;
        await wait(Math.random() * this.lag);
        if (Math.random() < this.fails) throw new Error('no route');
        const d = await post({ action, ...data });
        await wait(Math.random() * this.lag);
        if (Math.random() < this.loses) throw new Error('the answer got lost');
        if (d.code !== 200) throw Object.assign(new Error(d.error), { code: d.error });
        return d;
      },
    };
  }
  client() {
    const world = this;
    class Link {
      constructor(net, room, token, { offers }) { Object.assign(this, { offers, open: false, on: false }); }
      warm() {}
      connect() { this.on = true; world.lines.push(this); world.settle(); }
      close(last) {
        if (last) this.send(last);
        this.on = this.open = false;
        world.lines = world.lines.filter((l) => l !== this);
        world.settle();
      }
      send(m) {
        const { other } = this, copy = JSON.parse(JSON.stringify(m));
        if (this.open) setTimeout(() => { if (other.open && other.other === this) other.onMessage(copy); }, 1);
      }
    }
    return new Versus({ net: this.net(), Link, timing: TIMING });
  }
  /** The line is up while the world lets it be and both ends are there. */
  settle() {
    const ends = [true, false].map((offers) => this.lines.filter((l) => l.offers === offers).pop());
    const up = this.line && ends[0] && ends[1];
    for (const l of this.lines) {
      const now = !!up && ends.includes(l);
      if (now) l.other = ends[Number(l === ends[0])];
      if (now !== l.open) { l.open = now; if (now) l.onOpen(); else l.onClose(); }
    }
  }
  cut(on) { this.line = !on; this.settle(); }
}
async function meet(world) {
  const a = world.client(), b = world.client();
  await a.create('ANNA');
  await b.join(a.roomId, 'BEN');
  await until(() => a.state.phase === 'playing', 'the start');
  return [a, b];
}
/** Any legal move for whoever is to play; the list alone decides whose turn it is. */
function turn(p) {
  if (!p.ourTurn) return false;
  const g = Chess.createGame();
  for (const uci of p.moves) {
    const m = Chess.moveFromUci(g, uci);
    if (!m) throw new Error(`impossible: ${uci} after ${p.moves.length} plies`);
    Chess.makeMove(g, m);
  }
  const all = Chess.legalMoves(g);
  if (!all.length) return false;
  p.play(all[Math.floor(Math.random() * all.length)].uci);
  return true;
}
const same = (a, b) => a.moves.join() === b.moves.join();
async function playOn([a, b], plies, during = () => {}) {
  const to = Math.min(a.moves.length, b.moves.length) + plies;
  for (const end = Date.now() + 20000; Math.min(a.moves.length, b.moves.length) < to;) {
    if (Date.now() > end) throw new Error(`stands still at ${a.moves.length} and ${b.moves.length} of ${to}`);
    for (const p of [a, b]) turn(p);
    await during();
    await wait(2);
  }
  await until(() => same(a, b) && list(a).join() === a.moves.join(), 'the same list everywhere');
}
const scene = async (name, f) => {
  const world = new World();
  let players = [];
  try { ok(name, (await f(world, (p) => { players = p; })) !== false); }
  catch (err) { ok(name, false, err.message); }
  for (const p of players) { p.closed = true; p._stop?.(); }
};

console.log('\n── two clients ──');
await scene('no direct line at all', async (w, keep) => { const p = await meet(w); keep(p); await playOn(p, 40); });
await scene('with a line, most of it goes along the line', async (w, keep) => {
  w.line = true;
  const p = await meet(w); keep(p);
  await until(() => p.every((x) => x.connected), 'the line');
  await playOn(p, 40);
});
await scene('a third of the requests fail, a quarter of the answers get lost', async (w, keep) => {
  w.fails = 0.33; w.loses = 0.25;
  const p = await (async () => { const f = w.fails, l = w.loses; w.fails = w.loses = 0; const q = await meet(w); w.fails = f; w.loses = l; return q; })();
  keep(p); await playOn(p, 40);
});
await scene('and the line comes and goes', async (w, keep) => {
  const p = await meet(w); keep(p);
  w.fails = 0.33; w.loses = 0.25;
  await playOn(p, 60, () => { if (Math.random() < 0.1) w.cut(Math.random() < 0.5); });
});
await scene('the server is down, the line carries the game', async (w, keep) => {
  w.line = true;
  const p = await meet(w); keep(p);
  await until(() => p.every((x) => x.connected), 'the line');
  w.fails = 1;
  for (let i = 0; i < 400 && p[0].moves.length < 12; i++) { p.forEach(turn); await wait(3); }
  const before = list(p[0]).length;
  if (p[0].moves.length < 12 || before > 2 || p.some((x) => x.offline)) throw new Error(`${p[0].moves.length} plies, ${before} kept`);
  w.fails = 0;
  await playOn(p, 6);
});
await scene('a page reloads while its move is on the way', async (w, keep) => {
  let [a, b] = await meet(w); keep([a, b]);
  for (let i = 0; i < 12; i++) {
    await playOn([a, b], 2);
    w.fails = Math.random() < 0.5 ? 1 : 0;
    turn(a); turn(b);
    await wait(Math.random() * 6);
    a.closed = true; a._stop(); a.link.close();       // the page is gone, whatever it was doing
    w.fails = 0;
    const back = w.client();
    await back.resume(a.roomId, a.token);
    a = back; keep([a, b]);
  }
  await playOn([a, b], 6);
});
await scene('a move only the other side still has comes back with the line', async (w, keep) => {
  w.line = true;
  let [a, b] = await meet(w); keep([a, b]);
  await until(() => a.connected && b.connected, 'the line');
  w.fails = 1;
  a.play('e2e4');
  await until(() => b.moves.length === 1, 'the move at the other side');
  a.closed = true; a._stop(); a.link.close();
  w.fails = 0;
  const back = w.client(); await back.resume(a.roomId, a.token); a = back; keep([a, b]);
  await until(() => a.moves.join() === 'e2e4' && list(a).join() === 'e2e4', 'the move is back, and kept');
});
await scene('where two lists differ, the server decides', async (w, keep) => {
  const [a, b] = await meet(w); keep([a, b]);
  b.moves = ['d2d4', 'd7d5'];                          // heard something that never was
  a.play('e2e4');
  await until(() => same(a, b) && b.moves.join() === 'e2e4', 'one list');
});
await scene('an older answer changes nothing', async (w, keep) => {
  const [a, b] = await meet(w); keep([a, b]);
  const old = await a._post('state', { round: 1, from: 0 });
  await playOn([a, b], 4);
  a.report(0, 'checkmate');
  await until(() => a.state.phase === 'over' && b.state.phase === 'over', 'the end');
  const n = a.moves.length;
  a._hear(old);
  return a.state.phase === 'over' && a.moves.length === n;
});
await scene('without a server and a line, the trouble is ours, and passes', async (w, keep) => {
  const [a, b] = await meet(w); keep([a, b]);
  let told = 0;
  a.addEventListener('peer', () => { if (a.offline) told++; });
  w.fails = 1;
  a.play('e2e4');
  await until(() => a.offline, 'the notice');
  w.fails = 0;
  await until(() => !a.offline && same(a, b), 'the way back');
  return told === 1;
});
await scene('mate, both ask at once, three games in a row', async (w, keep) => {
  const p = await meet(w); keep(p);
  w.fails = 0.3; w.loses = 0.2; w.line = true; w.settle();
  for (let game = 1; game <= 3; game++) {
    const sides = p.map((x) => x.seat);
    await playOn(p, 6);
    p.forEach((x) => x.report(0, 'checkmate'));
    await until(() => p.every((x) => x.state.phase === 'over'), 'the end');
    p.forEach((x) => x.rematch());
    await until(() => p.every((x) => x.round === game + 1 && x.state.phase === 'playing' && !x.moves.length), 'the next game');
    if (p.some((x, i) => x.seat === sides[i])) throw new Error('the sides did not change');
  }
  await playOn(p, 6);
});
await scene('one asks, the other hears it, and then leaves', async (w, keep) => {
  const [a, b] = await meet(w); keep([a, b]);
  a.report(1, 'resigned');
  await until(() => b.state.phase === 'over', 'the end');
  a.rematch();
  await until(() => b.state.rematch[1], 'the offer');
  await b.leave();
  await until(() => a.state.oppLeft, 'the news');
});
await scene('a second window takes the seat, the first one stops', async (w, keep) => {
  const [a, b] = await meet(w);
  const gone = new Promise((r) => a.addEventListener('gone', (e) => r(e.detail.code)));
  const second = w.client();
  await second.resume(a.roomId, a.token);
  keep([a, b, second]);
  if (await gone !== 'superseded') return false;
  await playOn([second, b], 4);
});
await scene('a joining whose answer got lost still has its seat', async (w, keep) => {
  const a = w.client(), b = w.client();
  await a.create('ANNA');
  w.loses = 1;
  const joined = b.join(a.roomId, 'BEN');
  await until(() => JSON.parse(store.data.get(`bbg:room:${a.roomId}`)).players.length === 2, 'the seat');
  await wait(3);
  w.loses = 0;
  await joined;
  keep([a, b]);
  await playOn([a, b], 4);
});
ok('nothing is kept where there is no storage', savedSession() === null);

console.log(`\n${fail === 0 ? 'ALL GREEN' : 'FAILURES'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
