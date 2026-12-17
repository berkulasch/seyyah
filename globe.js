import * as topojson from 'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm';

/* Dot globe: land in strong dots, sea in faint ones (from the "globe-study" React component, on a
   plain 2D canvas). Dots are laid out again at a finer pitch as you zoom, so they keep their
   size on screen from the whole world down to a single city. */

const DENSITY = 1.4;
const DRIFT = 2.1;
const SPEED = 2;

const ATLAS = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';
const DEG = Math.PI / 180;
const STEP0 = 3.05 / DENSITY;             // degrees between rows at zoom 1
const IDLE = 0.16 * DRIFT * SPEED;        // rad/s
const HOME = { lon: 30, lat: 24, z: 1 };
const MIN_Z = 0.85, MAX_Z = 60;
const SPIN_Z = 1.6;                       // closer than this the globe stays still
const CITY_Z = 2.5;                       // every city can be picked from here
const DRAW_MS = 1200, DRAW_WAIT = 120;    // a chosen border draws itself, landing with the camera (1300)
const WAVE_MS = 1900;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mod = (a, n) => ((a % n) + n) % n;
const wrapLon = (l) => mod(l + 180, 360) - 180;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const vec = (lon, lat) => { const c = Math.cos(lat * DEG); return [c * Math.sin(lon * DEG), Math.sin(lat * DEG), c * Math.cos(lon * DEG)]; };

/* ── country geometry ── */
// longitudes made continuous across ±180°
function unwrap(ring) {
  const out = []; let prev = null, off = 0;
  for (const [lon, lat] of ring) {
    let L = lon + off;
    if (prev !== null) { if (L - prev > 180) { off -= 360; L -= 360; } else if (L - prev < -180) { off += 360; L += 360; } }
    out.push([L, lat]); prev = L;
  }
  return out;
}
function bboxOf(rings) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, x1, y0, y1];
}
// a ring as unit vectors, with a bounding cap so off-screen rings are skipped
function outline(ring) {
  const p = new Float32Array(ring.length * 3);
  let cx = 0, cy = 0, cz = 0;
  ring.forEach(([lon, lat], i) => { const v = vec(lon, lat); p.set(v, i * 3); cx += v[0]; cy += v[1]; cz += v[2]; });
  const l = Math.hypot(cx, cy, cz) || 1; cx /= l; cy /= l; cz /= l;
  let min = 1;
  for (let i = 0; i < p.length; i += 3) min = Math.min(min, p[i] * cx + p[i + 1] * cy + p[i + 2] * cz);
  // distance walked along the ring at each point, so a border can be drawn bit by bit
  const s = new Float32Array(ring.length);
  for (let i = 1, q = 3; i < s.length; i++, q += 3) s[i] = s[i - 1] + Math.hypot(p[q] - p[q - 3], p[q + 1] - p[q - 2], p[q + 2] - p[q - 1]);
  return { p, s, len: s[s.length - 1], c: [cx, cy, cz], rad: Math.acos(clamp(min, -1, 1)) };
}
function makeCountry(f, idx) {
  const g = f.geometry;
  const polys = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const rings = polys.flat().map(unwrap);
  const main = polys.map((p) => unwrap(p[0])).sort((a, b) => b.length - a.length)[0] || [[0, 0]];
  const [x0, x1, y0, y1] = bboxOf([main]);
  return { idx, en: f.properties?.name || '', rings, lines: rings.map(outline), bbox: bboxOf(rings), main: [x0, y0, x1, y1], name: '', cities: [] };
}
function contains(c, lon, lat) {
  const [x0, x1, y0, y1] = c.bbox;
  if (lat < y0 || lat > y1) return false;
  for (const shift of [0, 360, -360]) {
    const x = lon + shift;
    if (x < x0 || x > x1) continue;
    let inside = false;
    for (const r of c.rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > lat) !== (yj > lat) && x < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return true;
  }
  return false;
}

export async function createGlobe({ wrap, cities, onPick, getRated, tierOf, describe, reduced }) {
  const host = wrap.querySelector('.globe-canvas');
  const layer = wrap.querySelector('.pins');

  /* ── data ── */
  const world = await fetch(ATLAS).then((r) => r.json());
  const countries = topojson.feature(world, world.objects.countries).features.map(makeCountry);
  const byEn = new Map(countries.map((k) => [k.en, k]));
  const antarctica = byEn.get('Antarctica');
  const findCountry = (lon, lat) => (lat < -84 ? antarctica : countries.find((k) => contains(k, lon, lat))) || null;
  const countryOf = cities.map((c) => byEn.get(c.adm0) || findCountry(c.lon, c.lat));
  countryOf.forEach((k, i) => { if (k) { k.cities.push(cities[i]); if (!k.name && cities[i].adm0) k.name = cities[i].country; } });
  for (const k of countries) k.name ||= k.cities[0]?.country || k.en;
  const indexOf = new Map(cities.map((c, i) => [c.id, i]));
  const cityVec = cities.map((c) => vec(c.lon, c.lat));
  const metro = cities.map((c) => !!c.top);          // the three largest of each country: own colour and size
  const scatter = cities.map((c, i) => (i * 0.618034) % 1);   // evenly spread, so no two neighbours move together

  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Dünya küresi. Ok tuşlarıyla döndür, artı ve eksiyle yakınlaştır.');
  host.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  /* ── palette from theme tokens, resolved to concrete colours ── */
  const probe = document.createElement('i'); probe.hidden = true; wrap.appendChild(probe);
  const token = (n) => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; };
  let pal;
  function readPalette() {
    pal = {
      ink: token('--primary'), visited: token('--globe-visited'), paper: token('--globe-bg'), metro: token('--metro'), edge: token('--edge'), spark: token('--edge-light'),
      low: token('--pin-low'), mid: token('--pin-mid'), good: token('--pin-good'), top: token('--pin-top'),
    };
    dirty = true;
  }

  /* ── camera (orthographic) ── */
  let W = 0, H = 0, dpr = 1, dirty = true;
  const cam = { lon: HOME.lon, lat: HOME.lat, z: HOME.z };
  const view = { R: 1, cl: 1, sl: 0, cp: 1, sp: 0, ang: Math.PI / 2 };
  function aim() {
    view.R = Math.min(W, H) * 0.42 * cam.z;
    view.cl = Math.cos(cam.lon * DEG); view.sl = Math.sin(cam.lon * DEG);
    view.cp = Math.cos(cam.lat * DEG); view.sp = Math.sin(cam.lat * DEG);
    const half = Math.hypot(W, H) / 2;
    view.ang = half >= view.R ? Math.PI / 2 : Math.asin(half / view.R);
  }
  function project(v) {
    const x = v[0] * view.cl - v[2] * view.sl, t = v[0] * view.sl + v[2] * view.cl;
    return { x: W / 2 + x * view.R, y: H / 2 - (v[1] * view.cp - t * view.sp) * view.R, z: v[1] * view.sp + t * view.cp };
  }
  function unproject(px, py) {
    const x = (px - W / 2) / view.R, y = (H / 2 - py) / view.R, q = 1 - x * x - y * y;
    if (q <= 0.002) return null;
    const z = Math.sqrt(q), Y = y * view.cp + z * view.sp, t = z * view.cp - y * view.sp;
    return { lat: Math.asin(clamp(Y, -1, 1)) / DEG, lon: wrapLon(cam.lon + Math.atan2(x, t) / DEG) };
  }

  /* ── dot grid ── */
  // which country each point of a row falls in: one scanline across every polygon
  const rowCache = new Map();
  function scanRow(level, r, lat, n) {
    const key = level * 1e6 + r;
    let row = rowCache.get(key);
    if (row) return row;
    row = new Int16Array(n).fill(lat < -84 && antarctica ? antarctica.idx : -1);
    for (const k of countries) {
      if (lat < k.bbox[2] || lat > k.bbox[3]) continue;
      const xs = [];
      for (const ring of k.rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[i], b = ring[j];
          if ((a[1] > lat) !== (b[1] > lat)) xs.push(((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0]);
        }
      }
      xs.sort((a, b) => a - b);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const i1 = Math.floor(((xs[s + 1] + 180) / 360) * n);
        for (let i = Math.ceil(((xs[s] + 180) / 360) * n); i <= i1; i++) row[mod(i, n)] = k.idx;
      }
    }
    if (rowCache.size > 1500) rowCache.clear();
    rowCache.set(key, row);
    return row;
  }
  function buildGrid(level) {
    const step = STEP0 / 2 ** level;
    const full = view.ang * 1.35 >= Math.PI / 2;
    const ang = full ? 90 : (view.ang * 1.35) / DEG;
    const lat0 = full ? -86 : Math.max(-86, cam.lat - ang), lat1 = full ? 86 : Math.min(86, cam.lat + ang);
    const polar = full || Math.abs(cam.lat) + ang >= 89;
    const dLon = polar ? 180 : Math.asin(clamp(Math.sin(ang * DEG) / view.cp, -1, 1)) / DEG;
    const pos = [], land = [];
    for (let r = Math.ceil((lat0 + 86) / step); -86 + r * step <= lat1; r++) {
      const lat = -86 + r * step;
      const n = Math.max(1, Math.round(98 * DENSITY * 2 ** level * Math.cos(lat * DEG)));
      const row = scanRow(level, r, lat, n);
      const a = polar ? 0 : Math.ceil(((cam.lon - dLon + 180) / 360) * n);
      const b = polar ? n - 1 : Math.floor(((cam.lon + dLon + 180) / 360) * n);
      for (let k = a; k <= b; k++) {
        const i = mod(k, n), c = row[i];
        if (c < 0 && (i + r) & 1) continue;
        const v = vec(-180 + (360 * i) / n, lat);
        pos.push(v[0], v[1], v[2]); land.push(c);
      }
    }
    return { level, step, full, lon: cam.lon, lat: cam.lat, ang, pos, land };
  }
  let grid = null, oldGrid = null, fade = 1;
  function updateGrid() {
    // hysteresis so a zoom resting between two pitches doesn't flicker
    const want = Math.max(0, Math.log2(cam.z));
    const level = grid && Math.abs(want - grid.level) < 0.6 ? grid.level : Math.round(want);
    if (!grid || grid.level !== level) {
      if (grid) { oldGrid = grid; fade = reduced ? 1 : 0; }
      grid = buildGrid(level);
    } else if (!grid.full) {
      const moved = Math.max(Math.abs(cam.lat - grid.lat), Math.abs(wrapLon(cam.lon - grid.lon)) * view.cp);
      if (moved + view.ang / DEG > grid.ang) grid = buildGrid(level);
    }
    if (fade >= 1) oldGrid = null;
  }

  /* ── state ── */
  let focused = null, hoveredCountry = null, hoverCity = -1, ratedMap = new Map();
  let visited = new Uint8Array(countries.length), tiers = [];
  const ptr = { on: false, x: -1e9, y: -1e9 };
  function refresh() {
    ratedMap = getRated();
    tiers = cities.map((c) => { const rec = ratedMap.get(c.id); return rec ? tierOf(rec) : ''; });
    visited = Uint8Array.from(countries, (k) => (k.cities.some((c) => ratedMap.has(c.id)) ? 1 : 0));
    dirty = true;
  }

  /* ── motion state ── */
  let clock = 0, drawT0 = -1e9, wave = null, lap = 0;
  let dimmed = null, dim = 0;              // the chosen country and how far the rest has stepped back
  let only = null, lastOnly = null, sift = 0, born = null;   // legend filter, and when the cities first lit up
  const hoverGlow = new Map();             // country → 0..1, so hover borders fade in and out
  const drawn = () => (reduced ? 1 : clamp((clock - drawT0 - DRAW_WAIT) / DRAW_MS, 0, 1));
  function startWave(at, strength = 1) { if (!reduced) { wave = { at, strength, t0: performance.now() }; dirty = true; } }
  function animate(dt) {
    const toward = (v, goal, ms) => (reduced ? goal : v < goal ? Math.min(goal, v + (dt * 1000) / ms) : Math.max(goal, v - (dt * 1000) / ms));
    if (focused) dimmed = focused;
    const d = toward(dim, focused ? 1 : 0, focused ? 500 : 300);
    if (d !== dim) { dim = d; dirty = true; }
    const f = toward(sift, only ? 1 : 0, 220);
    if (f !== sift) { sift = f; dirty = true; }
    if (!reduced) dirty = true;            // big cities keep glimmering
    born ??= clock;
    if (hoveredCountry && !hoverGlow.has(hoveredCountry)) hoverGlow.set(hoveredCountry, 0);
    for (const [k, v] of hoverGlow) {
      const g = toward(v, k === hoveredCountry ? 1 : 0, k === hoveredCountry ? 110 : 260);
      if (g !== v) dirty = true;
      if (g || k === hoveredCountry) hoverGlow.set(k, g); else hoverGlow.delete(k);
    }
    if (wave) { dirty = true; if (clock - wave.t0 > WAVE_MS) wave = null; }
    if (focused && !reduced) {
      if (drawn() >= 1) lap += (dt * 95) / view.R;   // the light on the border keeps walking
    }
  }

  /* ── drawing ── */
  const LEVELS = 8;
  const bucket = () => Array.from({ length: LEVELS * 2 }, () => []);
  const sea = bucket(), soil = bucket();   // second half of each: visited countries
  const boosted = bucket();                // the hovered country
  const crest = bucket();                  // dots the wave is passing through
  function drawGrid(g, alpha) {
    for (const b of [sea, soil, boosted, crest]) for (const a of b) a.length = 0;
    const { R, cl, sl, cp, sp } = view;
    const u = Math.min(W, H), pitch = g.step * DEG * R;
    const lit = ptr.on && !dragging, lr = u * 0.2;
    const { pos, land } = g;
    let wx, wy, front, band, power = 0;
    if (wave) {
      const t = clamp((clock - wave.t0) / WAVE_MS, 0, 1), o = project(wave.at);
      wx = o.x; wy = o.y; band = u * 0.15;
      front = Math.sin((t * Math.PI) / 2) * Math.hypot(W, H) * 0.62; power = wave.strength * (1 - t) ** 0.7;
    }
    for (let i = 0, q = 0; i < land.length; i++, q += 3) {
      const X = pos[q], Y = pos[q + 1], Z = pos[q + 2];
      const t = X * sl + Z * cl, z = Y * sp + t * cp;
      if (z <= 0.02) continue;
      const x = X * cl - Z * sl;
      const px = W / 2 + x * R, py = H / 2 - (Y * cp - t * sp) * R;
      if (px < -20 || py < -20 || px > W + 20 || py > H + 20) continue;
      let glow = 0;
      if (lit) { const d = Math.hypot(px - ptr.x, py - ptr.y); if (d < lr) glow = 1 - d / lr; }
      const c = land[i];
      let depth = Math.min(0.999, z + glow * 0.55);
      if (dim && c !== dimmed.idx) depth *= 1 - 0.7 * dim;
      if (power) {
        const off = Math.abs(Math.hypot(px - wx, py - wy) - front);
        const lift = off < band ? (1 - off / band) ** 1.4 * power * (0.5 + 0.5 * z) * (c < 0 ? 0.55 : 1) : 0;
        if (lift > 0.06) crest[Math.min(LEVELS - 1, (lift * LEVELS) | 0) + (c >= 0 && visited[c] ? LEVELS : 0)].push(px, py);
      }
      const lv = (depth * LEVELS) | 0;
      if (c < 0) { sea[lv].push(px, py); continue; }
      const hot = hoveredCountry?.idx === c;
      const at = (hot ? LEVELS - 1 : lv) + (visited[c] ? LEVELS : 0);
      (hot ? boosted : soil)[at].push(px, py);
    }

    // the land is a backdrop: as you close in on the cities it shrinks and fades, so they are what you read
    const near = cityAlpha(), to = (far, close) => far + (close - far) * near;
    const dot = pitch * 0.16;
    const dots = (list, strength, grow) => list.forEach((a, k) => {
      if (!a.length) return;
      const z = ((k % LEVELS) + 0.5) / LEVELS, r = Math.max(0.4, (dot * grow * (0.55 + 0.75 * z)) / 2);
      ctx.fillStyle = k >= LEVELS ? pal.visited : pal.ink;
      ctx.globalAlpha = alpha * strength * (0.25 + 0.75 * z);
      ctx.beginPath();
      for (let i = 0; i < a.length; i += 2) { ctx.moveTo(a[i] + r, a[i + 1]); ctx.arc(a[i], a[i + 1], r, 0, 7); }
      ctx.fill();
    });
    dots(sea, to(0.3, 0.12), to(0.9, 0.6));
    dots(soil, to(0.42, 0.26), to(1.2, 0.8));
    dots(boosted, to(1, 0.42), to(1.75, 0.8));
    if (power) dots(crest, 1, to(2.3, 1.5));
    ctx.globalAlpha = 1;
  }

  // the stretch of one ring between two walked distances
  function trace({ p, s, len }, from = 0, till = len) {
    const { R, cl, sl, cp, sp } = view;
    let pen = false;
    const at = (x, y, z) => {
      const t = x * sl + z * cl;
      if (y * sp + t * cp <= 0.01) { pen = false; return; }
      const px = W / 2 + (x * cl - z * sl) * R, py = H / 2 - (y * cp - t * sp) * R;
      if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true;
    };
    const between = (i, d) => {
      const f = (d - s[i - 1]) / (s[i] - s[i - 1] || 1), q = i * 3, m = (n) => p[q - 3 + n] + (p[q + n] - p[q - 3 + n]) * f;
      at(m(0), m(1), m(2));
    };
    let lo = 1, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] > from) hi = mid; else lo = mid + 1; }
    if (lo >= s.length) return;
    between(lo, from);
    while (lo < s.length - 1 && s[lo] < till) { at(p[lo * 3], p[lo * 3 + 1], p[lo * 3 + 2]); lo++; }
    between(lo, Math.min(till, len));
  }
  function ink(width, alpha, color = pal.ink) {
    ctx.lineWidth = width; ctx.lineJoin = ctx.lineCap = 'round'; ctx.strokeStyle = color; ctx.globalAlpha = alpha;
    ctx.stroke(); ctx.globalAlpha = 1;
  }
  // `part` < 1: every ring is drawn from its start in both directions until the ends meet
  function pathCountry(k, part = 1) {
    ctx.beginPath();
    for (const l of k.lines) {
      const facing = l.c[1] * view.sp + (l.c[0] * view.sl + l.c[2] * view.cl) * view.cp;
      if (Math.acos(clamp(facing, -1, 1)) > view.ang + l.rad) continue;
      if (part >= 1) trace(l);
      else { const half = (l.len * part) / 2; trace(l, 0, half); trace(l, l.len - half, l.len); }
    }
  }
  function strokeCountry(k, width, alpha, color) { pathCountry(k); ink(width, alpha, color); }
  const longest = (k) => k.lines.reduce((a, b) => (b.len > a.len ? b : a));
  // a light with a tapering tail; `dir` is the way it walks
  function comet(l, head, dir, tail, alpha) {
    const parts = 7, piece = Math.min(tail / view.R, l.len * 0.3) / parts;
    for (let i = parts - 1; i >= 0; i--) {
      const a = head - dir * piece * (i + 1), b = head - dir * piece * i;
      const from = mod(Math.min(a, b), l.len), till = from + piece, k = (1 - i / parts) ** 2;
      for (const w of [7, 2.6]) {
        ctx.beginPath(); trace(l, from, till);
        if (till > l.len) trace(l, 0, till - l.len);
        ink(w, alpha * k * (w > 5 ? 0.3 : 1), w > 5 ? pal.edge : pal.spark);
      }
    }
  }
  function drawChosen(k) {
    const raw = drawn(), part = easeInOut(raw);
    if (!raw) return;
    // the glow swells as the two ends meet, then settles
    const after = reduced ? 1e9 : clock - drawT0 - DRAW_WAIT - DRAW_MS;
    const swell = after < 0 ? raw ** 4 : Math.exp(-after / 420);
    pathCountry(k, part);
    ink(12, 0.09 + 0.14 * swell, pal.edge); ink(5.5, 0.18 + 0.2 * swell, pal.edge); ink(1.6, 1, pal.edge);
    if (reduced || !k.lines.length) return;
    const l = longest(k);
    if (raw < 1) {
      const run = Math.min(70, l.len * part * view.R * 0.5);
      comet(l, (l.len * part) / 2, 1, run, 1); comet(l, l.len - (l.len * part) / 2, -1, run, 1);
    } else comet(l, mod(l.len / 2 + lap, l.len), 1, 110, clamp(after / 600, 0, 0.9));
  }

  const cityAlpha = () => clamp((Math.log2(cam.z) - Math.log2(CITY_Z) + 0.5) * 2, 0, 1);
  function disc(x, y, r, fill, alpha = 1) { ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); }
  function drawCities() {
    // specks from afar; every zoom step adds the same small amount, up to a fixed ceiling
    const t = clamp(Math.log2(cam.z) / Math.log2(MAX_Z), 0, 1), size = (far, close) => far + (close - far) * t;
    const speck = size(0.55, 2.3), big = size(1.2, 6.5), pin = size(2.4, 8.5);
    const rated = [], metros = [];
    const lit = (i) => {
      const keep = only === null && !sift ? 1 : tiers[i] === lastOnly ? 1 : 1 - 0.88 * sift;
      const up = reduced ? 1 : clamp((clock - born - scatter[i] * 1100) / 450, 0, 1);   // they light up one by one on arrival
      return { keep, up: 1 - (1 - up) ** 3 };
    };
    cities.forEach((c, i) => {
      if (tiers[i]) { rated.push(i); return; }
      if (metro[i]) { metros.push(i); return; }
      const p = project(cityVec[i]);
      if (p.z < 0.05 || p.x < -10 || p.y < -10 || p.x > W + 10 || p.y > H + 10) return;
      const own = dim > 0 && countryOf[i] === dimmed;
      const r = speck + (i === hoverCity ? 2 : 0);
      // small towns stay a quiet texture; the chosen country's come forward a little
      const a = i === hoverCity ? 1 : (own ? 0.55 + 0.2 * dim : 0.55 - 0.35 * dim) * (0.35 + 0.65 * p.z);
      const { keep, up } = lit(i);
      disc(p.x, p.y, (r + size(0.4, 1.2)) * up, pal.paper, a * keep);
      disc(p.x, p.y, r * up, pal.ink, a * keep);
    });
    for (const i of metros) {
      const p = project(cityVec[i]);
      if (p.z < 0.05 || p.x < -30 || p.y < -30 || p.x > W + 30 || p.y > H + 30) continue;
      const own = dim > 0 && countryOf[i] === dimmed, { keep, up } = lit(i);
      const r = (big * (1 + (own && cities[i].top ? 0.2 * dim : 0)) + (i === hoverCity ? 1.5 : 0)) * up;
      const a = (i === hoverCity ? 1 : (own ? 1 : 1 - 0.7 * dim) * (0.35 + 0.65 * p.z)) * keep;
      const glint = reduced ? 0 : Math.max(0, Math.sin(clock * 0.0011 + scatter[i] * 2 * Math.PI)) ** 3;
      disc(p.x, p.y, r * (1.7 + 0.9 * glint), pal.metro, a * (0.12 + 0.2 * glint) * (0.35 + 0.65 * cityAlpha()));   // calmer from afar
      disc(p.x, p.y, r + size(0.4, 1.4), pal.paper, a);
      disc(p.x, p.y, r, pal.metro, a);
    }
    // rated cities are the component's pins: a ring with a dot
    for (const i of rated) {
      const p = project(cityVec[i]);
      if (p.z < 0.02) continue;
      const r = (pin + (i === hoverCity ? 1.5 : 0)) * (0.6 + 0.4 * p.z), col = pal[tiers[i]] || pal.ink, { keep } = lit(i);
      disc(p.x, p.y, r + size(0.8, 2), pal.paper, keep);
      disc(p.x, p.y, r * 0.48, col, keep);
      ctx.globalAlpha = keep;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7);
      ctx.lineWidth = size(0.9, 2); ctx.strokeStyle = col; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (oldGrid) drawGrid(oldGrid, 1 - fade);
    drawGrid(grid, oldGrid ? fade : 1);
    const near = cityAlpha();
    if (near) for (const k of countries) strokeCountry(k, 0.8, near * 0.28);
    for (const [k, g] of hoverGlow) if (k !== focused) strokeCountry(k, 1.2, 0.5 * g);
    if (focused) drawChosen(focused);
    else if (dim) strokeCountry(dimmed, 1.6, dim, pal.edge);
    drawCities();
  }

  /* ── DOM chrome ── */
  const el = (cls, tag = 'div') => { const e = document.createElement(tag); e.className = cls; return e; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const tip = el('country-tip'); tip.hidden = true; wrap.appendChild(tip);
  const card = el('city-card'); card.hidden = true; layer.appendChild(card);
  const halo = el('city-halo'); halo.hidden = true; layer.appendChild(halo);
  const crumb = el('globe-crumb', 'nav'); crumb.setAttribute('aria-label', 'Konum');
  crumb.innerHTML = `<button type="button" class="crumb-world">Dünya</button><span class="crumb-sep" aria-hidden="true">/</span><span class="crumb-here"></span>`;
  wrap.appendChild(crumb);
  crumb.querySelector('.crumb-world').addEventListener('click', () => goWorld());

  function setFocused(k) {
    if (focused === k) { if (k) drawT0 = performance.now() - DRAW_WAIT - DRAW_MS; return; }   // already drawn: just glow again
    focused = k; dirty = true;
    if (k) { drawT0 = performance.now(); lap = 0; if (dimmed !== k) dim = 0; dimmed = k; }
    setHoverCountry(null);   // its tooltip still says "click to zoom"
    wrap.classList.toggle('has-focus', !!k);
    crumb.querySelector('.crumb-here').textContent = k ? k.name : '';
    if (k) { crumb.classList.remove('pop'); void crumb.offsetWidth; crumb.classList.add('pop'); }
  }
  function setHoverCountry(k, x, y) {
    if (k !== hoveredCountry) {
      hoveredCountry = k; dirty = true;
      if (k) {
        const n = k.cities.length, r = k.cities.filter((c) => ratedMap.has(c.id)).length;
        tip.innerHTML = `<b>${esc(k.name)}</b><i>${n ? `${n} şehir${r ? ` · ${r} puanlandı` : ''}` : 'Listede şehir yok'}</i>${k === focused ? '' : '<em>Yakınlaştırmak için tıkla</em>'}`;
      }
      tip.hidden = !k;
    }
    if (k) {
      // stay inside the frame: flip to the cursor's left / above near the right / bottom edge
      const w = tip.offsetWidth, h = tip.offsetHeight;
      const left = x + 14 + w > W - 8 ? x - w - 14 : x + 14;
      const top = y + 18 + h > H - 8 ? y - h - 14 : y + 18;
      let tx = Math.max(8, left), ty = Math.max(8, top);
      const cb = crumb.offsetLeft + crumb.offsetWidth, cbot = crumb.offsetTop + crumb.offsetHeight;
      if (tx < cb + 8 && ty < cbot + 8) ty = cbot + 8; // don't slide under the breadcrumb
      tip.style.transform = `translate(${tx}px, ${ty}px)`;
    }
  }
  function setHoverCity(i) {
    if (i === hoverCity) return;
    hoverCity = i; dirty = true;
    if (i >= 0) {
      const c = cities[i], rec = ratedMap.get(c.id);
      card.innerHTML = `<b>${esc(c.name)}</b><i>${esc(c.country)}</i>${describe(rec) ? `<em>${esc(describe(rec))}</em>` : ''}`;
      card.dataset.top = c.top && focused === countryOf[i] ? c.top : '';
      card.hidden = false; halo.hidden = false;
      card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
      place();
    } else { card.hidden = true; halo.hidden = true; }
  }
  const clearHover = () => { setHoverCity(-1); setHoverCountry(null); canvas.style.cursor = ''; };

  /* ── picking ── */
  function cityAt(x, y, slop = 0) {
    const all = cam.z >= CITY_Z * 0.9;
    let best = -1, bd = 11 + slop;
    for (let i = 0; i < cities.length; i++) {
      if (!all && !tiers[i]) continue;
      const p = project(cityVec[i]);
      if (p.z < 0.05) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  const countryAt = (x, y) => { const g = unproject(x, y); return g && findCountry(g.lon, g.lat); };
  function hoverAt(x, y) {
    const i = cityAt(x, y), k = i >= 0 ? null : countryAt(x, y);
    setHoverCity(i);
    setHoverCountry(k, x, y);
    canvas.style.cursor = i >= 0 || k ? 'pointer' : '';
  }
  function clickAt(x, y, touch) {
    const i = cityAt(x, y, touch ? 8 : 0);
    if (i >= 0) { chooseCity(i); return; }
    const k = countryAt(x, y);
    if (k && k === focused) zoomBy(1.8, x, y);   // already framed: keep going closer
    else if (k) focusCountry(k, unproject(x, y));
    else { const g = unproject(x, y); if (g) startWave(vec(g.lon, g.lat), 0.6); }   // a ripple on the water
  }

  /* ── positioned overlays (card, halo, pulses) ── */
  const pulses = [];
  function placeAt(node, i) {
    const p = project(cityVec[i]);
    node.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    node.style.visibility = p.z > 0.1 ? 'visible' : 'hidden';
  }
  // hover card: centred above the dot, but clamped inside the frame and flipped below near the top
  function placeCard(i) {
    const p = project(cityVec[i]);
    const w = card.offsetWidth, h = card.offsetHeight;
    const left = clamp(p.x - w / 2, 8, Math.max(8, W - w - 8));
    let top = p.y - h - 16;
    const below = top < 8;
    if (below) top = p.y + 16;
    card.classList.toggle('below', below);
    card.style.setProperty('--ax', `${clamp(p.x - left, 12, w - 12)}px`);
    card.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
    card.style.visibility = p.z > 0.1 ? 'visible' : 'hidden';
  }
  function place() {
    if (hoverCity >= 0) { placeCard(hoverCity); placeAt(halo, hoverCity); }
    for (const { i, p } of pulses) placeAt(p, i);
  }
  function pulse(i, kind = 'pulse') {
    const p = el(`city-pulse ${kind}`); layer.appendChild(p);
    const item = { i, p }; pulses.push(item); placeAt(p, i);
    setTimeout(() => { p.remove(); pulses.splice(pulses.indexOf(item), 1); }, 1400);
  }

  /* ── camera moves ── */
  let tween = null, zoomTo = null, velLon = 0, velLat = 0;
  function ease(to, ms, done) {
    zoomTo = null; velLon = velLat = 0;
    const from = { ...cam };
    const end = { lon: from.lon + wrapLon((to.lon ?? from.lon) - from.lon), lat: clamp(to.lat ?? from.lat, -85, 85), z: clamp(to.z ?? from.z, MIN_Z, MAX_Z) };
    tween = { from, end, t0: performance.now(), ms: reduced ? 1 : ms, done };
  }
  function frame(k) {
    const [x0, y0, x1, y1] = k.main, lat = (y0 + y1) / 2, R0 = Math.min(W, H) * 0.42;
    const w = Math.max((x1 - x0) * Math.cos(lat * DEG), 0.4) * DEG, h = Math.max(y1 - y0, 0.4) * DEG;
    return { lon: (x0 + x1) / 2, lat, z: clamp(Math.min((W * 0.72) / w, (H * 0.72) / h) / R0, CITY_Z, 30) };
  }
  function focusCountry(k, from) {
    setFocused(k);
    const { lon, lat, z } = frame(k);
    startWave(from ? vec(from.lon, from.lat) : vec(lon, lat));
    ease({ lon, lat, z: Math.max(cam.z, z) }, 1300);
  }
  // a city gets the country's whole entrance, and ends up in the middle of the frame (the popup opens beside it)
  let opening = 0;
  function chooseCity(i) {
    const c = cities[i], k = countryOf[i];
    clearHover();
    if (k) setFocused(k);
    pulse(i); startWave(cityVec[i]);
    ease({ lon: c.lon, lat: c.lat, z: Math.max(cam.z, k ? frame(k).z : CITY_Z) }, 900);
    clearTimeout(opening);
    opening = setTimeout(() => onPick(c), reduced ? 0 : 520);
  }
  function flyTo(c, done) {
    const i = indexOf.get(c.id);
    if (i != null && countryOf[i]) setFocused(countryOf[i]);
    ease({ lon: c.lon, lat: c.lat, z: Math.max(cam.z, 12) }, 1400, () => { if (i != null) { pulse(i); startWave(cityVec[i]); } done?.(); });
  }
  function goWorld() { setFocused(null); ease({ z: HOME.z }, 1000); }
  function reset() { setFocused(null); ease(HOME, 1100); }
  function zoomBy(f, x = null, y = null) {
    tween = null;
    zoomTo = { z: clamp((zoomTo?.z ?? cam.z) * f, MIN_Z, MAX_Z), x, y };
  }
  const zoom = (f) => zoomBy(f < 1 ? 1.8 : 1 / 1.8);
  // legend: keep one score tier bright, let the rest step back
  function highlight(kind) { only = kind; if (kind) lastOnly = kind; dirty = true; }
  function stamp(id) { const i = indexOf.get(id); if (i != null) pulse(i, 'stamp'); }

  /* ── input ── */
  const touches = new Map();
  let dragging = false, press = null, lastTouch = -1e9, pinch = 0;
  const local = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  function turn(dx, dy) {
    const dLon = -dx / view.R / Math.max(0.25, view.cp), dLat = dy / view.R;
    cam.lon = wrapLon(cam.lon + dLon / DEG);
    cam.lat = clamp(cam.lat + dLat / DEG, -85, 85);
    dirty = true; aim();
    return [dLon, dLat];
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const p = local(e);
    touches.set(e.pointerId, p); canvas.setPointerCapture(e.pointerId);
    tween = null; zoomTo = null; velLon = velLat = 0; clearTimeout(opening);
    press = touches.size === 1 ? { ...p, moved: false, t: performance.now() } : null;
    pinch = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = local(e), was = touches.get(e.pointerId);
    const mouse = e.pointerType !== 'touch';
    if (mouse) { ptr.on = true; ptr.x = p.x; ptr.y = p.y; dirty = true; }
    if (!was) { if (mouse) hoverAt(p.x, p.y); return; }
    touches.set(e.pointerId, p);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) { zoomBy(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2); }
      pinch = d; press = null;
      return;
    }
    if (press && !press.moved) {
      if (Math.hypot(p.x - press.x, p.y - press.y) < 4) return;
      press.moved = true;
    }
    if (!dragging) { dragging = true; wrap.classList.add('dragging'); clearHover(); }
    const [dLon, dLat] = turn(p.x - was.x, p.y - was.y);
    const now = performance.now(), dt = Math.max((now - (press?.t ?? now - 16)) / 1000, 1 / 240);
    if (press) press.t = now;
    const k = Math.min(1, dt / 0.07);
    velLon += (clamp(dLon / dt, -9, 9) - velLon) * k;
    velLat += (clamp(dLat / dt, -9, 9) - velLat) * k;
  });
  const release = (e) => {
    const p = touches.get(e.pointerId);
    if (!p) return;
    touches.delete(e.pointerId); pinch = 0; lastTouch = performance.now();
    if (touches.size) return;
    if (press && !press.moved && e.type === 'pointerup') clickAt(p.x, p.y, e.pointerType === 'touch');
    else if (press && lastTouch - press.t > 90) velLon = velLat = 0;   // held still before letting go
    press = null; dragging = false; wrap.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { if (!dragging) { ptr.on = false; dirty = true; clearHover(); } });
  // on the frame, not the canvas: tooltips and buttons over the globe must not swallow the wheel
  wrap.addEventListener('wheel', (e) => {
    e.preventDefault(); lastTouch = performance.now();
    const p = local(e), px = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    // ctrlKey = trackpad pinch in Chrome and Firefox
    zoomBy(Math.exp(-clamp(px, -240, 240) * (e.ctrlKey ? 0.015 : 0.0035)), p.x, p.y);
  }, { passive: false });
  // Safari reports a trackpad pinch through its own gesture events (on iOS the pointers above handle it)
  let grip = 1;
  wrap.addEventListener('gesturestart', (e) => { e.preventDefault(); grip = e.scale || 1; });
  wrap.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    if (touches.size) return;
    const p = local(e); lastTouch = performance.now();
    zoomBy(e.scale / grip, p.x, p.y); grip = e.scale;
  });
  wrap.addEventListener('gestureend', (e) => e.preventDefault());
  // over land the clicks themselves already move in
  canvas.addEventListener('dblclick', (e) => { const p = local(e); if (!countryAt(p.x, p.y) && cityAt(p.x, p.y) < 0) zoomBy(2, p.x, p.y); });
  canvas.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const step = { ArrowLeft: [70, 0], ArrowRight: [-70, 0], ArrowUp: [0, 70], ArrowDown: [0, -70] }[e.key];
    if (step) { tween = null; turn(...step); } else if (e.key === '+' || e.key === '=') zoom(0.8); else if (e.key === '-') zoom(1.25); else return;
    e.preventDefault(); lastTouch = performance.now();
  });

  /* ── frame loop ── */
  let last = performance.now(), onScreen = true, raf = 0;
  function step(now) {
    const dt = clamp((now - last) / 1000, 0, 0.05); last = now; clock = now;
    if (tween) {
      const { from, end, t0, ms, done } = tween, t = clamp((now - t0) / ms, 0, 1), k = easeInOut(t);
      cam.lon = wrapLon(from.lon + (end.lon - from.lon) * k);
      cam.lat = from.lat + (end.lat - from.lat) * k;
      cam.z = from.z * (end.z / from.z) ** k;
      dirty = true;
      if (t >= 1) { tween = null; lastTouch = now; aim(); done?.(); }
    } else if (zoomTo) {
      const { z, x, y } = zoomTo;
      const hold = x === null ? null : unproject(x, y);
      cam.z *= (z / cam.z) ** (reduced ? 1 : Math.min(1, dt / 0.09));
      if (Math.abs(z / cam.z - 1) < 0.002) { cam.z = z; zoomTo = null; }
      aim();
      // keep the point under the cursor where it is
      const after = hold && unproject(x, y);
      if (after) { cam.lon = wrapLon(cam.lon + wrapLon(hold.lon - after.lon)); cam.lat = clamp(cam.lat + hold.lat - after.lat, -85, 85); }
      if (focused && cam.z < CITY_Z * 0.7) setFocused(null);
      dirty = true;
    } else if (!dragging && !touches.size) {
      const spin = !reduced && !focused && !ptr.on && cam.z < SPIN_Z && now - lastTouch > 1500 && !document.querySelector('dialog[open]');
      // the pointer brakes the idle spin quickly, so what you aim at stays under it; a flick still coasts
      const brake = ptr.on && Math.abs(velLon) <= IDLE * 1.05 ? 0.12 : 0.45;
      velLon += ((spin ? IDLE : 0) - velLon) * Math.min(1, dt / brake);
      velLat *= Math.exp(-dt * SPEED * 6.6);
      if (reduced) velLon = velLat = 0;
      if (Math.abs(velLon) * view.R > 0.5 || Math.abs(velLat) * view.R > 0.5) {
        cam.lon = wrapLon(cam.lon + (velLon * dt) / DEG);
        cam.lat = clamp(cam.lat + (velLat * dt) / DEG, -85, 85);
        dirty = true;
        if (ptr.on) { aim(); hoverAt(ptr.x, ptr.y); }
      }
      if (spin) cam.lat += (HOME.lat - cam.lat) * Math.min(1, (dt * SPEED) / 4);
    }
    if (oldGrid) { fade = Math.min(1, fade + dt / 0.28); dirty = true; }
    animate(dt);
    if (!dirty || !W || !H) return;
    dirty = false;
    aim(); updateGrid(); draw(); place();
    wrap.dataset.zoom = cam.z >= CITY_Z ? '2' : '1';
  }
  function loop(now) { raf = requestAnimationFrame(loop); step(now); }
  function run() {
    cancelAnimationFrame(raf);
    if (onScreen) { last = performance.now(); raf = requestAnimationFrame(loop); }
  }

  function resize() {
    W = wrap.clientWidth; H = wrap.clientHeight; dpr = Math.min(devicePixelRatio || 1, 2);
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    if (grid && !grid.full) grid = null;
    dirty = true; aim(); step(performance.now());
  }

  readPalette();
  refresh();
  if (!reduced) { cam.lon = HOME.lon - 60; cam.z = MIN_Z; }
  resize();
  new MutationObserver(readPalette).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(resize).observe(wrap);
  new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; run(); }).observe(wrap);
  if (!reduced) ease(HOME, 1800);

  return { refresh, flyTo, zoom, reset, stamp, highlight };
}
