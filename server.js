// Seyyah — web server + JSON API. Data lives in MySQL (docker-compose.yml).
// Start everything with `npm start` (tools/start.js), not `node server.js` directly.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

const PORT = +process.env.PORT || 5317;
const ROOT = __dirname;
const LEGACY_FILE = path.join(ROOT, 'data', 'db.json');
const CATS = ['doku', 'gastro', 'guven', 'fiyat', 'ulasim'];

/* ───────── storage (MySQL) ───────── */
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: +process.env.DB_PORT || 3306,
  user: process.env.DB_USER || 'seyyah',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'seyyah',
  charset: 'utf8mb4',
  connectionLimit: 10,
});
const q = async (sql, params) => (await pool.query(sql, params))[0];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id         CHAR(36)    NOT NULL PRIMARY KEY,
     handle     VARCHAR(20) NOT NULL UNIQUE,
     salt       CHAR(32)    NOT NULL,
     hash       CHAR(64)    NOT NULL,
     created_at BIGINT      NOT NULL
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token      CHAR(48) NOT NULL PRIMARY KEY,
     user_id    CHAR(36) NOT NULL,
     created_at BIGINT   NOT NULL,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS ratings (
     user_id    CHAR(36)    NOT NULL,
     cid        VARCHAR(40) NOT NULL,
     city       VARCHAR(80) NOT NULL DEFAULT '',
     country    VARCHAR(80) NOT NULL DEFAULT '',
     visited    CHAR(7)     NOT NULL DEFAULT '',
     doku       TINYINT     NOT NULL,
     gastro     TINYINT     NOT NULL,
     guven      TINYINT     NOT NULL,
     fiyat      TINYINT     NOT NULL,
     ulasim     TINYINT     NOT NULL,
     updated_at BIGINT      NOT NULL,
     PRIMARY KEY (user_id, cid),
     KEY by_city (cid),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

async function connect() {
  // the container can report healthy a moment before it accepts this user
  for (let i = 0; ; i++) {
    try { await q('SELECT 1'); break; } catch (e) {
      if (i >= 30) throw new Error(`MySQL'e bağlanılamadı (${e.code || e.message}). Önce \`npm start\` ile başlat.`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  for (const sql of SCHEMA) await q(sql);
  await importLegacy();
}

// one-time move of the old data/db.json into MySQL
async function importLegacy() {
  if (!fs.existsSync(LEGACY_FILE)) return;
  if ((await q('SELECT COUNT(*) AS n FROM users'))[0].n > 0) return;
  let old;
  try { old = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')); } catch (e) { return; }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const u of old.users || []) {
      await conn.query('INSERT INTO users (id, handle, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)', [u.id, u.handle, u.salt, u.hash, u.createdAt || Date.now()]);
      for (const r of u.ratings || []) {
        const c = cleanRating(r); if (!c) continue;
        await conn.query('INSERT IGNORE INTO ratings SET ?', [toRow(u.id, c, r.updatedAt || Date.now())]);
      }
    }
    for (const [token, userId] of Object.entries(old.sessions || {})) {
      await conn.query('INSERT IGNORE INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', [token, userId, Date.now()]);
    }
    await conn.commit();
    fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.imported');
    console.log(`· Eski veri MySQL'e taşındı: ${(old.users || []).length} kullanıcı (data/db.json → db.json.imported)`);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally { conn.release(); }
}

/* ───────── helpers ───────── */
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const HANDLE = /^[a-z0-9_]{3,20}$/;
const toRow = (userId, r, updatedAt) => ({
  user_id: userId, cid: r.cid, city: r.city, country: r.country, visited: r.date,
  doku: r.scores.doku, gastro: r.scores.gastro, guven: r.scores.guven, fiyat: r.scores.fiyat, ulasim: r.scores.ulasim,
  updated_at: updatedAt,
});
const fromRow = (row) => ({
  cid: row.cid, city: row.city, country: row.country, date: row.visited,
  scores: { doku: row.doku, gastro: row.gastro, guven: row.guven, fiyat: row.fiyat, ulasim: row.ulasim },
  updatedAt: Number(row.updated_at),
});
const byHandle = async (h) => (await q('SELECT * FROM users WHERE handle = ?', [String(h || '').trim().toLowerCase()]))[0] || null;
async function publicUser(u) {
  const rows = await q('SELECT * FROM ratings WHERE user_id = ? ORDER BY updated_at', [u.id]);
  return { handle: u.handle, createdAt: Number(u.created_at), ratings: rows.map(fromRow) };
}

function cleanRating(body) {
  const cid = String(body.cid || '').slice(0, 40);
  if (!cid) return null;
  const scores = {};
  for (const k of CATS) {
    const v = Number(body.scores?.[k]);
    if (!Number.isInteger(v) || v < 1 || v > 10) return null;
    scores[k] = v;
  }
  const date = /^\d{4}-\d{2}$/.test(body.date || '') ? body.date : '';
  return { cid, city: String(body.city || '').slice(0, 80), country: String(body.country || '').slice(0, 80), date, scores };
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
const fail = (res, status, error) => send(res, status, { error });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 200_000) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const bearer = (req) => (/^Bearer (\w+)$/.exec(req.headers.authorization || '') || [])[1];
async function authUser(req) {
  const token = bearer(req);
  if (!token) return null;
  return (await q('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?', [token]))[0] || null;
}
async function newSession(u) {
  const token = crypto.randomBytes(24).toString('hex');
  await q('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', [token, u.id, Date.now()]);
  return token;
}

/* ───────── API ───────── */
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const method = req.method;

  if (method === 'POST' && parts[0] === 'signup') {
    const { handle, password } = await readBody(req);
    const h = String(handle || '').trim().toLowerCase();
    if (!HANDLE.test(h)) return fail(res, 400, 'Kullanıcı adı 3–20 karakter olmalı: harf, rakam ya da _');
    if (String(password || '').length < 6) return fail(res, 400, 'Şifre en az 6 karakter olmalı');
    const salt = crypto.randomBytes(16).toString('hex');
    const u = { id: crypto.randomUUID(), handle: h, salt, hash: hashPw(String(password), salt), created_at: Date.now() };
    try {
      await q('INSERT INTO users SET ?', [u]);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Bu kullanıcı adı alınmış');
      throw e;
    }
    const token = await newSession(u);
    return send(res, 201, { token, user: await publicUser(u) });
  }

  if (method === 'POST' && parts[0] === 'login') {
    const { handle, password } = await readBody(req);
    const u = await byHandle(handle);
    if (!u || !crypto.timingSafeEqual(Buffer.from(u.hash, 'hex'), Buffer.from(hashPw(String(password || ''), u.salt), 'hex')))
      return fail(res, 401, 'Kullanıcı adı ya da şifre yanlış');
    const token = await newSession(u);
    return send(res, 200, { token, user: await publicUser(u) });
  }

  if (method === 'POST' && parts[0] === 'logout') {
    const token = bearer(req);
    if (token) await q('DELETE FROM sessions WHERE token = ?', [token]);
    return send(res, 200, { ok: true });
  }

  if (method === 'GET' && parts[0] === 'me') {
    const u = await authUser(req);
    return u ? send(res, 200, { user: await publicUser(u) }) : fail(res, 401, 'Oturum yok');
  }

  if (method === 'GET' && parts[0] === 'people' && !parts[1]) {
    const users = await q('SELECT id, handle, created_at FROM users ORDER BY created_at');
    const rows = await q('SELECT * FROM ratings ORDER BY updated_at');
    const byUser = new Map(users.map((u) => [u.id, []]));
    for (const r of rows) byUser.get(r.user_id)?.push(fromRow(r));
    return send(res, 200, { people: users.map((u) => ({ handle: u.handle, createdAt: Number(u.created_at), ratings: byUser.get(u.id) })) });
  }
  if (method === 'GET' && parts[0] === 'people' && parts[1]) {
    const u = await byHandle(decodeURIComponent(parts[1]));
    return u ? send(res, 200, { person: await publicUser(u) }) : fail(res, 404, 'Böyle biri yok');
  }

  if (parts[0] === 'ratings') {
    const u = await authUser(req);
    if (!u) return fail(res, 401, 'Önce giriş yap');
    if (method === 'PUT' && !parts[1]) {               // bulk import: [{cid, scores, ...}], keeps existing ones
      const list = await readBody(req);
      if (!Array.isArray(list)) return fail(res, 400, 'Liste bekleniyordu');
      const now = Date.now();
      for (const raw of list.slice(0, 2000)) {
        const r = cleanRating(raw); if (!r) continue;
        await q('INSERT IGNORE INTO ratings SET ?', [toRow(u.id, r, now)]);
      }
      return send(res, 200, { user: await publicUser(u) });
    }
    if (method === 'PUT' && parts[1]) {
      const r = cleanRating({ ...(await readBody(req)), cid: decodeURIComponent(parts[1]) });
      if (!r) return fail(res, 400, 'Beş kategorinin hepsi 1–10 arası olmalı');
      const row = toRow(u.id, r, Date.now());
      await q('INSERT INTO ratings SET ? ON DUPLICATE KEY UPDATE city = VALUES(city), country = VALUES(country), visited = VALUES(visited), doku = VALUES(doku), gastro = VALUES(gastro), guven = VALUES(guven), fiyat = VALUES(fiyat), ulasim = VALUES(ulasim), updated_at = VALUES(updated_at)', [row]);
      return send(res, 200, { rating: fromRow(row) });
    }
    if (method === 'DELETE' && parts[1]) {
      await q('DELETE FROM ratings WHERE user_id = ? AND cid = ?', [u.id, decodeURIComponent(parts[1])]);
      return send(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'Bulunamadı');
}

/* ───────── static ───────── */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC = new Set(['index.html', 'app.js', 'globe.js', 'cities.js', 'cities.json', 'styles.css', 'theme.css']);

function serveStatic(req, res, url) {
  let name = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  if (!PUBLIC.has(name)) name = 'index.html';            // everything else falls back to the app
  fs.readFile(path.join(ROOT, name), (err, buf) => {
    if (err) { res.writeHead(500); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/ping') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"app":"seyyah"}'); }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 400, 'İstek okunamadı');
  }
});

/* ───────── start: one command, opens the browser, never runs twice ───────── */
const ADDR = `http://localhost:${PORT}`;
function openBrowser() {
  if (process.env.NO_OPEN) return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', ADDR] : [ADDR];
  try { require('child_process').spawn(cmd, args, { stdio: 'ignore', detached: true }).unref(); } catch (e) { /* no browser */ }
}

server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  // port taken: if it's Seyyah already, just open it instead of starting a second copy on the same data
  http.get(`${ADDR}/api/ping`, (r) => {
    let body = '';
    r.on('data', (c) => (body += c));
    r.on('end', () => {
      if (body.includes('seyyah')) { console.log(`Seyyah zaten çalışıyor → ${ADDR}`); openBrowser(); process.exit(0); }
      console.error(`${PORT} portu başka bir program tarafından kullanılıyor. Başka port için: PORT=8080 npm start`);
      process.exit(1);
    });
  }).on('error', () => { console.error(`${PORT} portu kullanımda. Başka port için: PORT=8080 npm start`); process.exit(1); });
});

connect().then(() => server.listen(PORT, () => {
  console.log(`Seyyah → ${ADDR}   (durdurmak için Ctrl-C)`);
  openBrowser();
})).catch((e) => { console.error(`✗ ${e.message}`); process.exit(1); });
