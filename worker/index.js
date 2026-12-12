// Seyyah — JSON API on Cloudflare Workers, data in D1 (binding DB).
// Everything outside /api/* is served from static assets (see wrangler.jsonc).
const CATS = ['doku', 'gastro', 'guven', 'fiyat', 'ulasim'];
const HANDLE = /^[a-z0-9_]{3,20}$/;
const PBKDF2_ITER = 100_000; // the Workers runtime's maximum

/* ───────── helpers ───────── */
const json = (status, data) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const fail = (status, error) => json(status, { error });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: PBKDF2_ITER }, key, 256);
  return hex(bits);
}
function sameHex(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function readBody(req) {
  const text = await req.text();
  if (text.length > 200_000) throw new Error('too big');
  return text ? JSON.parse(text) : {};
}

function cleanRating(body) {
  const cid = String(body?.cid || '').slice(0, 40);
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
const rowArgs = (userId, r, now) => [userId, r.cid, r.city, r.country, r.date, ...CATS.map((k) => r.scores[k]), now];
const fromRow = (row) => ({
  cid: row.cid, city: row.city, country: row.country, date: row.visited,
  scores: Object.fromEntries(CATS.map((k) => [k, row[k]])),
  updatedAt: Number(row.updated_at),
});
const INSERT = 'INTO ratings (user_id, cid, city, country, visited, doku, gastro, guven, fiyat, ulasim, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

/* ───────── data ───────── */
const byHandle = (db, h) => db.prepare('SELECT * FROM users WHERE handle = ?').bind(String(h || '').trim().toLowerCase()).first();
async function publicUser(db, u) {
  const { results } = await db.prepare('SELECT * FROM ratings WHERE user_id = ? ORDER BY updated_at').bind(u.id).all();
  return { handle: u.handle, createdAt: Number(u.created_at), ratings: results.map(fromRow) };
}
const bearer = (req) => (/^Bearer (\w+)$/.exec(req.headers.get('Authorization') || '') || [])[1];
async function authUser(db, req) {
  const token = bearer(req);
  if (!token) return null;
  return db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').bind(token).first();
}
async function newSession(db, u) {
  const token = randomHex(24);
  await db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').bind(token, u.id, Date.now()).run();
  return token;
}

/* ───────── API ───────── */
async function api(req, db, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const method = req.method;

  if (method === 'GET' && parts[0] === 'ping') return json(200, { app: 'seyyah' });

  if (method === 'POST' && parts[0] === 'signup') {
    const { handle, password } = await readBody(req);
    const h = String(handle || '').trim().toLowerCase();
    if (!HANDLE.test(h)) return fail(400, 'Kullanıcı adı 3–20 karakter olmalı: harf, rakam ya da _');
    if (String(password || '').length < 6) return fail(400, 'Şifre en az 6 karakter olmalı');
    const salt = randomHex(16);
    const u = { id: crypto.randomUUID(), handle: h, salt, hash: await hashPw(String(password), salt), created_at: Date.now() };
    try {
      await db.prepare('INSERT INTO users (id, handle, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)').bind(u.id, u.handle, u.salt, u.hash, u.created_at).run();
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) return fail(409, 'Bu kullanıcı adı alınmış');
      throw e;
    }
    const token = await newSession(db, u);
    return json(201, { token, user: await publicUser(db, u) });
  }

  if (method === 'POST' && parts[0] === 'login') {
    const { handle, password } = await readBody(req);
    const u = await byHandle(db, handle);
    if (!u || !sameHex(u.hash, await hashPw(String(password || ''), u.salt))) return fail(401, 'Kullanıcı adı ya da şifre yanlış');
    const token = await newSession(db, u);
    return json(200, { token, user: await publicUser(db, u) });
  }

  if (method === 'POST' && parts[0] === 'logout') {
    const token = bearer(req);
    if (token) await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json(200, { ok: true });
  }

  if (method === 'GET' && parts[0] === 'me') {
    const u = await authUser(db, req);
    return u ? json(200, { user: await publicUser(db, u) }) : fail(401, 'Oturum yok');
  }

  if (method === 'GET' && parts[0] === 'people' && !parts[1]) {
    const [users, rows] = await db.batch([
      db.prepare('SELECT id, handle, created_at FROM users ORDER BY created_at'),
      db.prepare('SELECT * FROM ratings ORDER BY updated_at'),
    ]);
    const byUser = new Map(users.results.map((u) => [u.id, []]));
    for (const r of rows.results) byUser.get(r.user_id)?.push(fromRow(r));
    return json(200, { people: users.results.map((u) => ({ handle: u.handle, createdAt: Number(u.created_at), ratings: byUser.get(u.id) })) });
  }
  if (method === 'GET' && parts[0] === 'people' && parts[1]) {
    const u = await byHandle(db, decodeURIComponent(parts[1]));
    return u ? json(200, { person: await publicUser(db, u) }) : fail(404, 'Böyle biri yok');
  }

  if (parts[0] === 'ratings') {
    const u = await authUser(db, req);
    if (!u) return fail(401, 'Önce giriş yap');
    if (method === 'PUT' && !parts[1]) {               // bulk import: [{cid, scores, ...}], keeps existing ones
      const list = await readBody(req);
      if (!Array.isArray(list)) return fail(400, 'Liste bekleniyordu');
      const now = Date.now();
      const stmts = list.slice(0, 2000).map(cleanRating).filter(Boolean)
        .map((r) => db.prepare('INSERT OR IGNORE ' + INSERT).bind(...rowArgs(u.id, r, now)));
      if (stmts.length) await db.batch(stmts);
      return json(200, { user: await publicUser(db, u) });
    }
    if (method === 'PUT' && parts[1]) {
      const r = cleanRating({ ...(await readBody(req)), cid: decodeURIComponent(parts[1]) });
      if (!r) return fail(400, 'Beş kategorinin hepsi 1–10 arası olmalı');
      const now = Date.now();
      await db.prepare('INSERT ' + INSERT + ' ON CONFLICT (user_id, cid) DO UPDATE SET city = excluded.city, country = excluded.country, visited = excluded.visited, doku = excluded.doku, gastro = excluded.gastro, guven = excluded.guven, fiyat = excluded.fiyat, ulasim = excluded.ulasim, updated_at = excluded.updated_at')
        .bind(...rowArgs(u.id, r, now)).run();
      return json(200, { rating: { ...r, updatedAt: now } });
    }
    if (method === 'DELETE' && parts[1]) {
      await db.prepare('DELETE FROM ratings WHERE user_id = ? AND cid = ?').bind(u.id, decodeURIComponent(parts[1])).run();
      return json(200, { ok: true });
    }
  }
  return fail(404, 'Bulunamadı');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await api(req, env.DB, url);
    } catch (e) {
      console.error(e);
      return fail(e instanceof SyntaxError || e.message === 'too big' ? 400 : 500, e instanceof SyntaxError ? 'İstek okunamadı' : 'Sunucu hatası');
    }
  },
};
