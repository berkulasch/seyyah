import * as topojson from 'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm';

/* Vector globe (MapLibre GL, globe projection): every border and dot is re-drawn
   as geometry each frame, so it stays sharp at any zoom. */

const ATLAS_50 = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';
const ATLAS_10 = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-10m.json';
let HOME_Z = 1.45;     // whole world (set from the frame width below)
const CITY_Z = 2.8;    // every city appears from here
const DETAIL_Z = 3.6;  // swap in 1:10m borders
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/* ── colour helpers (MapLibre needs concrete colours, no color-mix) ── */
function rgbOf(s) {
  s = (s || '').trim();
  if (s.startsWith('#')) {
    if (s.length === 4) s = '#' + [...s.slice(1)].map((c) => c + c).join('');
    return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  }
  const m = s.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
}
const mix = (a, b, t) => { const A = rgbOf(a), B = rgbOf(b); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',')})`; };

/* ── geometry helpers (country framing + point-in-country fallback) ── */
function unwrap(ring) {
  const out = []; let prev = null, off = 0;
  for (const [lon, lat] of ring) {
    let L = lon + off;
    if (prev !== null) { if (L - prev > 180) { off -= 360; L -= 360; } else if (L - prev < -180) { off += 360; L += 360; } }
    out.push([L, lat]); prev = L;
  }
  return out;
}
// make a feature's longitudes continuous across ±180°, otherwise a 179° → -179° edge is drawn the long way round the planet
function unwrapFeature(f) {
  const g = f.geometry;
  if (g?.type === 'Polygon') g.coordinates = g.coordinates.map(unwrap);
  else if (g?.type === 'MultiPolygon') g.coordinates = g.coordinates.map((p) => p.map(unwrap));
  return f;
}
function bboxOf(rings) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, x1, y0, y1];
}
function makeCountry(f, idx) {
  const g = f.geometry;
  const polys = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const rings = polys.flat().map(unwrap);
  const main = polys.map((p) => unwrap(p[0])).sort((a, b) => b.length - a.length)[0] || [[0, 0]];
  let [x0, x1, y0, y1] = bboxOf([main]);
  if (x0 > 180) { x0 -= 360; x1 -= 360; } else if (x1 < -180) { x0 += 360; x1 += 360; }
  return { idx, en: f.properties?.name || '', rings, bbox: bboxOf(rings), main: [x0, y0, x1, y1], name: '', cities: [] };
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
// angular distance between two lon/lat points, in degrees
function arc(a, b) {
  const p1 = a[1] * DEG, p2 = b[1] * DEG, dl = (b[0] - a[0]) * DEG;
  return Math.acos(clamp(Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl), -1, 1)) / DEG;
}
const waitForMapLibre = () => window.maplibregl ? Promise.resolve(window.maplibregl)
  : new Promise((res, rej) => {
      const t0 = performance.now();
      const tick = () => window.maplibregl ? res(window.maplibregl) : performance.now() - t0 > 15000 ? rej(new Error('MapLibre yüklenemedi')) : setTimeout(tick, 50);
      tick();
    });
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export async function createGlobe({ wrap, cities, onPick, getRated, tierOf, describe, reduced }) {
  const ML = await waitForMapLibre();
  const host = wrap.querySelector('.globe-canvas');
  // whole globe fills ~88% of the frame (globe diameter ≈ 172px at zoom 0)
  HOME_Z = clamp(Math.log2((Math.min(wrap.clientWidth, wrap.clientHeight) * 0.88) / 172), 0.3, 2);
  const layer = wrap.querySelector('.pins');

  /* ── data ── */
  const world50 = await fetch(ATLAS_50).then((r) => r.json());
  const feats = topojson.feature(world50, world50.objects.countries).features;
  const countries = feats.map(makeCountry);
  feats.forEach((f, i) => { f.id = i; f.properties = { name: f.properties?.name || '' }; unwrapFeature(f); });
  const byEn = new Map(countries.map((k) => [k.en, k]));
  const countryOf = cities.map((c) => byEn.get(c.adm0) || countries.find((k) => contains(k, c.lon, c.lat)) || null);
  countryOf.forEach((k, i) => { if (k) { k.cities.push(cities[i]); if (!k.name && cities[i].adm0) k.name = cities[i].country; } });
  for (const k of countries) k.name ||= k.cities[0]?.country || k.en;
  const indexOf = new Map(cities.map((c, i) => [c.id, i]));
  const cityData = {
    type: 'FeatureCollection',
    features: cities.map((c, i) => ({ type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: { top: c.top || 0, ph: Math.random() * Math.PI * 2 } })),
  };

  /* ── palette from theme tokens ── */
  let pal;
  const readPalette = () => {
    const dark = document.documentElement.classList.contains('dark');
    // dark mode: sea a step lighter than the page so the globe's edge reads against space
    const ocean = dark ? mix(css('--background'), css('--card'), 0.55) : css('--card');
    pal = {
      dark, ocean,
      land: css('--accent'),
      landHover: mix(css('--accent'), css('--primary'), 0.25),
      visited: mix(css('--accent'), css('--primary'), dark ? 0.55 : 0.6),
      grid: css('--border'),
      fg: css('--foreground'), card: css('--card'), primary: css('--primary'),
      low: css('--muted-foreground'), mid: css('--chart-4'), good: css('--chart-2'),
    };
  };
  readPalette();

  /* ── map ── */
  const map = new ML.Map({
    container: host,
    style: { version: 8, projection: { type: 'globe' }, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': 'rgba(0,0,0,0)' } }] },
    center: [28, 36], zoom: reduced ? HOME_Z : 0.7,
    minZoom: Math.min(0.7, HOME_Z), maxZoom: 9.5,
    attributionControl: false,
    renderWorldCopies: false,
    maxPitch: 0,
    fadeDuration: 0,
  });
  map.dragRotate.disable();
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation?.();
  await new Promise((r) => map.once('load', r));
  try { map.setProjection({ type: 'globe' }); } catch (e) {}

  map.addSource('countries', { type: 'geojson', data: { type: 'FeatureCollection', features: feats }, tolerance: 0.2 });
  map.addSource('cities', { type: 'geojson', data: cityData });

  const S = (k) => ['boolean', ['feature-state', k], false];
  const hover = S('hover'), rated = S('rated'), focus = S('focus'), dim = S('dim');
  const top1 = ['all', focus, ['==', ['get', 'top'], 1]];
  const top3 = ['all', focus, ['>', ['get', 'top'], 0]];
  // dot radius in px; grows gently with zoom
  const R = (s) => ['case', hover, 6.2 * s, top1, 9 * s, top3, 7.4 * s, rated, 5.2 * s, focus, 3.4 * s, 2.8 * s];
  const vis = (near) => ['interpolate', ['linear'], ['zoom'], CITY_Z - 0.6, ['case', rated, 1, hover, 1, 0], CITY_Z, near];
  const glowOpacity = () => {
    const b = (v) => v;
    return ['interpolate', ['linear'], ['zoom'],
      CITY_Z - 0.6, ['case', hover, 0.9, rated, b(0.6), 0],
      CITY_Z, ['case', hover, 0.9, rated, b(0.6), top3, b(0.5), focus, b(0.22), dim, 0, b(0.12)]];
  };

  // antialias off: on a globe it outlines every internal tile seam; borders are drawn as their own lines
  map.addLayer({ id: 'land', type: 'fill', source: 'countries', paint: { 'fill-antialias': false } });
  map.addLayer({ id: 'borders', type: 'line', source: 'countries', layout: { 'line-join': 'round' },
    paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.5, 3, 1, 6, 1.6, 9, 2.2] } });
  map.addLayer({ id: 'focus-line', type: 'line', source: 'countries', layout: { 'line-join': 'round' },
    paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 1.4, 5, 2.6, 9, 3.4], 'line-opacity': ['case', S('focus'), 1, S('hover'), 0.55, 0] } });
  map.addLayer({ id: 'city-glow', type: 'circle', source: 'cities',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['*', 3, R(0.9)], 5, ['*', 3, R(1.1)], 9, ['*', 3, R(1.4)]], 'circle-blur': 1, 'circle-opacity': glowOpacity(), 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'city-dot', type: 'circle', source: 'cities',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, R(0.9), 5, R(1.1), 9, R(1.4)],
      'circle-stroke-width': ['case', top3, 2.4, rated, 1.6, 1.1],
      'circle-opacity': vis(['case', rated, 1, hover, 1, dim, 0.3, 0.92]),
      'circle-stroke-opacity': vis(['case', rated, 1, hover, 1, dim, 0.3, 0.95]),
      'circle-pitch-alignment': 'map',
    } });

  function paintAll() {
    // in globe mode the background layer paints the sphere itself (poles included), not the space around it
    map.setPaintProperty('bg', 'background-color', pal.ocean);
    map.setPaintProperty('land', 'fill-color', ['case', S('hover'), pal.landHover, S('visited'), pal.visited, pal.land]);
    map.setPaintProperty('borders', 'line-color', pal.ocean);
    map.setPaintProperty('focus-line', 'line-color', pal.primary);
    map.setPaintProperty('city-glow', 'circle-color', pal.primary);
    map.setPaintProperty('city-dot', 'circle-color', ['case', hover, pal.primary,
      rated, ['match', ['coalesce', ['feature-state', 'tier'], ''], 'low', pal.low, 'mid', pal.mid, 'good', pal.good, pal.primary],
      pal.fg]);
    map.setPaintProperty('city-dot', 'circle-stroke-color', pal.card);
    // MapLibre's own atmosphere is blue and rings the poles; the frame's CSS glow does that job
    // (no setSky: MapLibre's atmosphere is blue, rings the poles and errors in this setup)
  }
  paintAll();

  /* ── state ── */
  let focused = null, hoveredCountry = null, hoverCity = -1, ratedMap = new Map();
  const fs = (source, id, state) => map.setFeatureState({ source, id }, state);

  function refresh() {
    ratedMap = getRated();
    cities.forEach((c, i) => {
      const rec = ratedMap.get(c.id);
      fs('cities', i, { rated: !!rec, tier: rec ? tierOf(rec) : '' });
    });
    for (const k of countries) fs('countries', k.idx, { visited: k.cities.some((c) => ratedMap.has(c.id)) });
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
    if (focused === k) return;
    if (focused) fs('countries', focused.idx, { focus: false });
    focused = k;
    if (k) fs('countries', k.idx, { focus: true });
    cities.forEach((c, i) => fs('cities', i, { focus: !!k && countryOf[i] === k, dim: !!k && countryOf[i] !== k }));
    wrap.classList.toggle('has-focus', !!k);
    crumb.querySelector('.crumb-here').textContent = k ? k.name : '';
    if (k) { crumb.classList.remove('pop'); void crumb.offsetWidth; crumb.classList.add('pop'); }
  }
  function setHoverCountry(k, x, y) {
    if (k !== hoveredCountry) {
      if (hoveredCountry) fs('countries', hoveredCountry.idx, { hover: false });
      hoveredCountry = k;
      if (k) {
        fs('countries', k.idx, { hover: true });
        const n = k.cities.length, r = k.cities.filter((c) => ratedMap.has(c.id)).length;
        tip.innerHTML = `<b>${esc(k.name)}</b><i>${n ? `${n} şehir${r ? ` · ${r} puanlandı` : ''}` : 'Listede şehir yok'}</i>${k === focused ? '' : '<em>Yakınlaştırmak için tıkla</em>'}`;
      }
      tip.hidden = !k;
    }
    if (k) {
      // stay inside the frame: flip to the cursor's left / above near the right / bottom edge
      const W = wrap.clientWidth, H = wrap.clientHeight, w = tip.offsetWidth, h = tip.offsetHeight;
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
    if (hoverCity >= 0) fs('cities', hoverCity, { hover: false });
    hoverCity = i;
    if (i >= 0) {
      fs('cities', i, { hover: true });
      const c = cities[i], rec = ratedMap.get(c.id);
      card.innerHTML = `<b>${esc(c.name)}</b><i>${esc(c.country)}</i>${describe(rec) ? `<em>${esc(describe(rec))}</em>` : ''}`;
      card.dataset.top = c.top && focused === countryOf[i] ? c.top : '';
      card.hidden = false; halo.hidden = false;
      card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
      place();
    } else { card.hidden = true; halo.hidden = true; }
    map.getCanvas().style.cursor = i >= 0 || hoveredCountry ? 'pointer' : '';
  }

  /* ── picking ── */
  const pickable = (i) => ratedMap.has(cities[i].id) || map.getZoom() >= CITY_Z - 0.2;
  function cityAt(pt, slop = 0) {
    const r = 9 + slop;
    const hits = map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ['city-dot'] });
    let best = -1, bd = Infinity;
    for (const f of hits) {
      const i = f.id; if (!pickable(i)) continue;
      const p = map.project([cities[i].lon, cities[i].lat]);
      const d = Math.hypot(p.x - pt.x, p.y - pt.y);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  const countryAt = (pt) => { const f = map.queryRenderedFeatures(pt, { layers: ['land'] })[0]; return f ? countries[f.id] || null : null; };

  let dragging = false, lastTouch = performance.now();
  map.on('mousemove', (e) => {
    if (dragging) return;
    const i = cityAt(e.point);
    setHoverCity(i);
    map.getCanvas().style.cursor = i >= 0 ? 'pointer' : '';
    setHoverCountry(i >= 0 ? null : countryAt(e.point), e.point.x, e.point.y);
    if (i < 0 && hoveredCountry) map.getCanvas().style.cursor = 'pointer';
  });
  map.getCanvas().addEventListener('mouseleave', () => { setHoverCity(-1); setHoverCountry(null); });
  map.on('click', (e) => {
    const touch = e.originalEvent?.pointerType === 'touch' || e.originalEvent?.sourceCapabilities?.firesTouchEvents;
    const i = cityAt(e.point, touch ? 8 : 0);
    if (i >= 0) { pulse(i); setTimeout(() => onPick(cities[i]), reduced ? 0 : 160); return; }
    const k = countryAt(e.point);
    if (k) focusCountry(k);
  });
  map.on('dragstart', () => { dragging = true; wrap.classList.add('dragging'); setHoverCity(-1); setHoverCountry(null); });
  map.on('dragend', () => { dragging = false; wrap.classList.remove('dragging'); });
  for (const ev of ['mousedown', 'touchstart', 'wheel']) map.getCanvas().addEventListener(ev, () => { lastTouch = performance.now(); }, { passive: true });

  /* ── positioned overlays (card, halo, pulses) ── */
  const pulses = [];
  const onFront = (c) => arc([map.getCenter().lng, map.getCenter().lat], [c.lon, c.lat]) < 80;
  function placeAt(node, c) {
    const p = map.project([c.lon, c.lat]);
    node.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    node.style.visibility = onFront(c) ? 'visible' : 'hidden';
  }
  // hover card: centred above the dot, but clamped inside the frame and flipped below near the top
  function placeCard(c) {
    const p = map.project([c.lon, c.lat]);
    const W = wrap.clientWidth, w = card.offsetWidth, h = card.offsetHeight;
    const left = clamp(p.x - w / 2, 8, Math.max(8, W - w - 8));
    let top = p.y - h - 16;
    const below = top < 8;
    if (below) top = p.y + 16;
    card.classList.toggle('below', below);
    card.style.setProperty('--ax', `${clamp(p.x - left, 12, w - 12)}px`);
    card.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
    card.style.visibility = onFront(c) ? 'visible' : 'hidden';
  }
  function place() {
    if (hoverCity >= 0) { placeCard(cities[hoverCity]); placeAt(halo, cities[hoverCity]); }
    for (const { i, p } of pulses) placeAt(p, cities[i]);
  }
  map.on('move', place);
  function pulse(i, kind = 'pulse') {
    const p = el(`city-pulse ${kind}`); layer.appendChild(p);
    const item = { i, p }; pulses.push(item); placeAt(p, cities[i]);
    setTimeout(() => { p.remove(); pulses.splice(pulses.indexOf(item), 1); }, 1400);
  }

  /* ── camera: moves in, never jumps out on its own ── */
  const dur = (ms) => (reduced ? 0 : ms);
  function focusCountry(k) {
    setFocused(k);
    const [x0, y0, x1, y1] = k.main;
    let cam = null;
    try { cam = map.cameraForBounds([[x0, y0], [x1, y1]], { padding: Math.min(wrap.clientWidth, wrap.clientHeight) * 0.14 }); } catch (e) {}
    const span = Math.max((x1 - x0) * Math.cos(((y0 + y1) / 2) * DEG), y1 - y0, 0.5);
    const z = clamp(cam?.zoom ?? Math.log2(300 / span), CITY_Z, 7.5);
    const center = cam?.center ?? [(x0 + x1) / 2, (y0 + y1) / 2];
    map.easeTo({ center, zoom: Math.max(map.getZoom(), z), duration: dur(1300), easing: easeInOut });
  }
  function flyTo(c, done) {
    const i = indexOf.get(c.id);
    if (i != null && countryOf[i]) setFocused(countryOf[i]);
    map.easeTo({ center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 5.4), duration: dur(1400), easing: easeInOut });
    map.once('moveend', () => { if (i != null) pulse(i); done?.(); });
  }
  function goWorld() { setFocused(null); map.easeTo({ zoom: HOME_Z, duration: dur(1000) }); }
  function reset() { setFocused(null); map.easeTo({ center: [30, 30], zoom: HOME_Z, duration: dur(1100) }); }
  function zoom(f) { if (f < 1) map.zoomIn({ duration: dur(400) }); else map.zoomOut({ duration: dur(400) }); }
  function stamp(id) { const i = indexOf.get(id); if (i != null) pulse(i, 'stamp'); }

  map.on('zoomend', () => {
    const z = map.getZoom();
    if (focused && z < CITY_Z - 0.5) setFocused(null);
    wrap.dataset.zoom = z >= CITY_Z ? '2' : '1';
    if (z >= DETAIL_Z) loadDetail();
  });

  /* ── 1:10m borders once you look closely ── */
  let detail = null;
  function loadDetail() {
    detail ||= fetch(ATLAS_10).then((r) => r.json()).then((w) => {
      const hi = topojson.feature(w, w.objects.countries).features;
      const idxByName = new Map(countries.map((k) => [k.en, k.idx]));
      let extra = countries.length + 1000;
      hi.forEach((f) => { const n = f.properties?.name || ''; f.id = idxByName.has(n) ? idxByName.get(n) : extra++; f.properties = { name: n }; unwrapFeature(f); });
      map.getSource('countries').setData({ type: 'FeatureCollection', features: hi });
      // feature-state is keyed by id; re-assert it on the new geometry
      const f = focused; focused = null; setFocused(f);
      refresh();
    }).catch((e) => console.warn('Detaylı sınırlar yüklenemedi', e));
  }

  /* ── ambient: slow idle spin in world view ── */
  // (no per-frame paint updates: restyling 2,500 points keeps the GPU busy and breaks rendering)
  function tick(now) {
    requestAnimationFrame(tick);
    if (!reduced && !focused && hoverCity < 0 && !dragging && !map.isMoving() && now - lastTouch > 7000 && map.getZoom() < CITY_Z) {
      const c = map.getCenter();
      map.jumpTo({ center: [c.lng + 0.04, c.lat] });
    }
  }
  requestAnimationFrame(tick);

  new MutationObserver(() => { readPalette(); paintAll(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(() => map.resize()).observe(wrap);

  refresh();
  wrap.dataset.zoom = '1';
  if (!reduced) map.easeTo({ zoom: HOME_Z, center: [30, 34], duration: 2000, easing: (t) => 1 - Math.pow(1 - t, 3) });

  return { refresh, flyTo, zoom, reset, stamp };
}
