/**
 * The handful of Redis commands /api/versus uses, in memory.
 *
 * For the dev server and the tests only. Serverless invocations share no
 * memory, so inside api/versus.js a store like this would be quietly broken in
 * production, which is worse than not existing.
 */
export function memoryStore(now = () => Date.now()) {
  const data = new Map(), ends = new Map();
  const live = (k) => {
    if (ends.has(k) && ends.get(k) <= now()) { data.delete(k); ends.delete(k); }
    return data.get(k);
  };
  const make = (k, v) => { if (live(k) === undefined) data.set(k, v); return data.get(k); };
  const expire = (k, s) => {
    if (live(k) === undefined) return 0;
    ends.set(k, now() + s * 1000);
    return 1;
  };
  const run = {
    GET: (k) => live(k) ?? null,
    SET(k, v, ...opts) {
      if (opts.includes('NX') && live(k) !== undefined) return null;
      data.set(k, String(v));
      ends.delete(k);
      if (opts.includes('EX')) expire(k, Number(opts[opts.indexOf('EX') + 1]));
      return 'OK';
    },
    SETEX: (k, s, v) => run.SET(k, v, 'EX', s),
    DEL: (k) => { const had = live(k) !== undefined; data.delete(k); ends.delete(k); return Number(had); },
    EXISTS: (k) => Number(live(k) !== undefined),
    EXPIRE: (k, s) => expire(k, Number(s)),
    HSET: (k, f, v) => { make(k, new Map()).set(f, String(v)); return 1; },
    HGETALL: (k) => [...(live(k) || [])].flat(),
    HDEL: (k, ...fields) => { for (const f of fields) live(k)?.delete(f); return fields.length; },
    RPUSH: (k, ...v) => make(k, []).push(...v.map(String)),
    LRANGE: (k, from, to) => (live(k) || []).slice(Number(from), Number(to) === -1 ? undefined : Number(to) + 1),
    LLEN: (k) => (live(k) || []).length,
    LINDEX: (k, i) => (live(k) || [])[i] ?? null,
    /** MOVE_SCRIPT, by hand: append this ply unless it is there already. */
    EVAL(script, keys, list, stamp, ply, uci, ttl, at) {
      const moves = live(list) || [], len = moves.length;
      if (len !== Number(ply)) return [Number(len === Number(ply) + 1 && moves[ply] === uci), len];
      run.RPUSH(list, uci);
      expire(list, Number(ttl));
      run.SET(stamp, at, 'EX', ttl);
      return [1, len + 1];
    },
  };
  return {
    data,
    ends,
    /** One Upstash pipeline. */
    pipeline: (commands) => commands.map(([name, ...args]) => (
      run[name] ? { result: run[name](...args) } : { error: `ERR unknown command ${name}` })),
  };
}
