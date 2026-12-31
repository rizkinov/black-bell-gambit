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
import { memoryStore } from './tools/memory_store.mjs';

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
 * /api/versus, exactly as it is deployed, on a store in memory. Versus can be
 * tried with two tabs and no credentials, and what is tried is the real thing.
 */
const store = memoryStore();
process.env.KV_REST_API_URL = `http://127.0.0.1:${PORT}/dev-store`;
process.env.KV_REST_API_TOKEN = 'dev';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const { default: versus } = await import('./api/versus.js');

const readJson = async (req) => {
  let body = '';
  for await (const c of req) body += c;
  return JSON.parse(body || '{}');
};
const sendJson = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};
/** The two things of Vercel's response that the function uses. */
const vercelResponse = (res) => {
  let status = 200;
  const out = {
    setHeader: (k, v) => { res.setHeader(k, v); return out; },
    status: (s) => { status = s; return out; },
    json: (data) => sendJson(res, status, data),
  };
  return out;
};

const server = createServer(async (req, res) => {
  if (req.method === 'POST') {
    try {
      const body = await readJson(req);
      if (req.url === '/dev-store/pipeline') sendJson(res, 200, store.pipeline(body));
      else if (req.url === '/api/versus') await versus({ method: 'POST', body }, vercelResponse(res));
      else sendJson(res, 404, { error: 'no-such-thing' });
    } catch { sendJson(res, 400, { error: 'bad-json' }); }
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
