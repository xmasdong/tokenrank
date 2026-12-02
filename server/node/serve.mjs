// Runs the Cloudflare Worker unchanged on a plain Node server: D1 becomes a local SQLite file, Workers static
// assets are served from public/ (files first, _headers applied), the cron trigger becomes a timer.
// Configuration comes from the environment: the same names as wrangler.toml [vars] and the Worker secrets.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFileSync, statSync, createReadStream, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, normalize, extname, dirname } from 'node:path';
import worker from '../src/worker.js';
import { openD1 } from './d1.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8787);
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data/tokenrank.db');
const CRON_MS = 5 * 60_000; // wrangler.toml: crons = ["*/5 * * * *"]
const VARS = ['READ_ONLY', 'WX_APPID', 'WX_APPSECRET', 'WX_REMINDERS_ENABLED', 'WX_REMINDER_TEMPLATES', 'WX_CODE_ENV_VERSION',
  'PUBLIC_BASE_URL', 'INSIGHTS_AUDIENCE_ACCESS', 'ALLOW_DEV_LOGIN'];

// caches.default: the Worker caches exchange rates through it. In-process, honouring max-age.
if (typeof globalThis.caches === 'undefined') {
  const store = new Map();
  globalThis.caches = { default: {
    async match(request) {
      const hit = store.get(new Request(request).url);
      if (!hit || hit.expires < Date.now()) return undefined;
      return new Response(hit.body, { status: hit.status, headers: hit.headers });
    },
    async put(request, response) {
      const age = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') || '')?.[1] || 0);
      if (age > 0) store.set(new Request(request).url, { body: await response.arrayBuffer(), status: response.status,
        headers: [...response.headers], expires: Date.now() + age * 1000 });
    },
  } };
}

// public/_headers in the Workers format: a path pattern (":name" segments, "*" splat), then indented headers.
function parseHeaders(text) {
  const rules = []; let current = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { current = { pattern: line.trim(), headers: [] }; rules.push(current); continue; }
    const i = line.indexOf(':'); if (current && i > 0) current.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  return rules.map(r => ({ ...r, re: new RegExp('^' + r.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/:[A-Za-z]\w*/g, '[^/]+') + '$') }));
}
let headerRules = [];
try { headerRules = parseHeaders(readFileSync(join(PUBLIC, '_headers'), 'utf8')); } catch {}
const TYPES = { '.sh': 'text/plain; charset=utf-8', '.ps1': 'text/plain; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.gz': 'application/gzip', '.exe': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json' };

function staticFile(pathname) {
  if (pathname === '/_headers') return null;
  const file = normalize(join(PUBLIC, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC + '/')) return null;
  try { const st = statSync(file); return st.isFile() ? { file, size: st.size } : null; } catch { return null; }
}

const db = openD1(DB_PATH);
const env = { DB: db };
for (const name of VARS) if (process.env[name] !== undefined) env[name] = process.env[name];
const pending = new Set();
const ctx = { waitUntil(p) { const task = Promise.resolve(p).catch(err => console.error('waitUntil:', err?.message)); pending.add(task); task.finally(() => pending.delete(task)); },
  passThroughOnException() {} };

const server = createServer(async (req, res) => {
  try {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] || 'http';
    const url = new URL(req.url, `${proto}://${req.headers.host || 'localhost'}`);
    const asset = (req.method === 'GET' || req.method === 'HEAD') && staticFile(url.pathname);
    if (asset) {
      const headers = { 'content-type': TYPES[extname(asset.file)] || 'application/octet-stream', 'content-length': asset.size };
      for (const rule of headerRules) if (rule.re.test(url.pathname)) for (const [k, v] of rule.headers) headers[k.toLowerCase()] = v;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      return createReadStream(asset.file).pipe(res);
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const request = new Request(url, { method: req.method, headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: hasBody ? 'half' : undefined });
    const response = await worker.fetch(request, env, ctx);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body || req.method === 'HEAD') return res.end();
    Readable.fromWeb(response.body).pipe(res);
  } catch (err) {
    console.error('request failed:', err?.message);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'internal error' }));
  }
});

// Cron trigger: every 5 minutes on the wall clock, like "*/5 * * * *".
function scheduleCron() {
  const wait = CRON_MS - (Date.now() % CRON_MS);
  setTimeout(() => {
    const scheduledTime = Date.now();
    Promise.resolve(worker.scheduled?.({ cron: '*/5 * * * *', scheduledTime }, env, ctx)).catch(err => console.error('cron:', err?.message));
    scheduleCron();
  }, wait).unref?.();
}
if (process.env.CRON !== '0') scheduleCron();

// Daily consistent copy beside the database (VACUUM INTO does not block readers), keeping the newest 14.
const BACKUPS = join(dirname(DB_PATH), 'backups'), KEEP = 14;
function backup() {
  try {
    mkdirSync(BACKUPS, { recursive: true });
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), file = join(BACKUPS, `tokenrank-${day}.db`);
    rmSync(file, { force: true });
    db.raw.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    for (const old of readdirSync(BACKUPS).filter(f => /^tokenrank-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP)) rmSync(join(BACKUPS, old));
    console.log('backup written', file);
  } catch (err) { console.error('backup failed:', err?.message); }
}
if (DB_PATH !== ':memory:' && process.env.BACKUP !== '0') { setTimeout(backup, 60_000).unref?.(); setInterval(backup, 24 * 3600_000).unref?.(); }

server.listen(PORT, () => console.log(`tokenrank listening on :${PORT}, db ${DB_PATH}`));
const shutdown = () => { server.close(); Promise.allSettled([...pending]).then(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 10_000).unref(); };
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
