(() => {
  'use strict';

  /* ───────── Categories ───────── */
  const CATS = [
    { key: 'doku', name: 'Şehir dokusu', short: 'Doku', best: 'En iyi doku', color: 'var(--chart-1)' },
    { key: 'gastro', name: 'Gastronomi', short: 'Gastro', best: 'En iyi gastronomi', color: 'var(--chart-2)' },
    { key: 'guven', name: 'Güvenli hissetme', short: 'Güven', best: 'En güvenli', color: 'var(--chart-3)' },
    { key: 'fiyat', name: 'Fiyat / performans', short: 'F/P', best: 'En iyi fiyat/performans', color: 'var(--cat-4)' },
    { key: 'ulasim', name: 'Ulaşım', short: 'Ulaşım', best: 'En iyi ulaşım', color: 'var(--chart-5)' },
  ];
  const STORE = 'sehir10:v1';
  const SESSION = 'sehir10:session';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // filled from cities.json (official / major cities, names in their own language)
  let PLACES = [];
  let byId = new Map();
  const norm = (s) => String(s).toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const findPlace = (name) => { const k = norm(name); return PLACES.find((p) => p.keys.includes(k)); };

  const regionTR = (() => {
    try {
      const d = new Intl.DisplayNames(['tr'], { type: 'region' });
      return (cc) => { try { return /^[A-Z]{2}$/.test(cc) ? d.of(cc) : null; } catch (e) { return null; } };
    } catch (e) { return () => null; }
  })();
  // name is Turkish; en / local are only used so searches in other spellings still find the city
  const toPlace = ([id, name, en, local, cc, adm0, lat, lon, pop]) => ({ id, name, en, local, cc, adm0, lat, lon, pop, country: regionTR(cc) || adm0 });

  /* cities.json is built by tools/build_cities.py (Natural Earth + Türkiye's 81 il merkezi) */
  async function loadPlaces() {
    let list;
    try {
      list = (await fetch('cities.json').then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })).map(toPlace);
    } catch (e) {
      console.warn('cities.json yüklenemedi, kısa liste kullanılıyor', e);
      list = (window.CITIES || []).map((c) => ({ ...c, en: '', local: '', adm0: '', pop: c.r === 1 ? 1e6 : 1e5 }));
    }
    const groups = new Map();
    for (const p of list) {
      p.key = norm(p.name);
      p.keys = [p.key, p.en && norm(p.en), p.local && norm(p.local)].filter(Boolean);
      p.ckey = norm(p.country); p.top = 0;
      const g = p.cc || p.country;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    for (const g of groups.values()) g.sort((a, b) => b.pop - a.pop).slice(0, 3).forEach((p, i) => { if (p.pop) p.top = i + 1; });
    PLACES = list;
    byId = new Map(list.map((p) => [p.id, p]));
    migrate();
  }

  // ratings saved against an older city list: attach them to the nearest city in the new one
  function migrate() {
    const legacy = new Map((window.CITIES || []).map((c) => [c.id, c]));
    let changed = false;
    for (const r of cities) {
      const cur = byId.get(r.cid);
      if (cur) { if (r.city !== cur.name || r.country !== cur.country) { r.city = cur.name; r.country = cur.country; changed = true; } continue; }
      const old = legacy.get(r.cid) || (r.lat != null ? r : null);
      if (!old) continue;
      let best = null, bd = 0.6;
      const k = Math.cos((old.lat * Math.PI) / 180);
      for (const p of PLACES) {
        const d = Math.hypot(p.lat - old.lat, (p.lon - old.lon) * k);
        if (d < bd) { bd = d; best = p; }
      }
      if (best && !cities.some((x) => x.cid === best.id)) { r.cid = best.id; r.id = best.id; r.city = best.name; r.country = best.country; changed = true; }
    }
    if (changed) { persist(); resetGrid(); render(); }
  }

  /* ───────── Helpers ───────── */
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const avg = (s) => {
    const vals = CATS.map((c) => s[c.key]).filter(Boolean);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const fmt = (n) => (n >= 9.995 ? '10' : n.toFixed(1));
  const tier = (n) => (!n ? 'none' : n < 5 ? 'low' : n < 7 ? 'mid' : n < 8.5 ? 'good' : 'top');
  const buzz = () => { try { navigator.vibrate?.(6); } catch (e) {} };
  const retrigger = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
  const byTr = (a, b) => a.localeCompare(b, 'tr');
  const initials = (h) => h.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '?';
  const hueOf = (h) => { let x = 0; for (const ch of h) x = (x * 31 + ch.charCodeAt(0)) >>> 0; const n = (x % 5) + 1; return n === 4 ? 'var(--cat-4)' : `var(--chart-${n})`; };
  const stamp = (h, cls = '') => `<span class="stamp ${cls}" style="--c:${hueOf(h)}" aria-hidden="true">${esc(initials(h))}</span>`;

  function tween(el, to, dur = 520) {
    const from = parseFloat(el.dataset.v) || 0;
    el.dataset.v = to;
    cancelAnimationFrame(el._raf);
    if (reduced || from === to) { el.textContent = to ? fmt(to) : '–'; return; }
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const v = from + (to - from) * (1 - Math.pow(1 - p, 3));
      el.textContent = p === 1 && !to ? '–' : fmt(v);
      if (p < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }

  /* ───────── Server ───────── */
  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION)); } catch (e) {}

  async function api(path, { method = 'GET', body } = {}) {
    let r;
    try {
      r = await fetch('/api/' + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session.token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) { throw Object.assign(new Error('Sunucuya ulaşılamadı'), { status: 0 }); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Sunucuya ulaşılamadı'), { status: r.status });
    return data;
  }
  const fromServer = (r) => {
    const p = byId.get(r.cid);
    return { id: r.cid, cid: r.cid, city: p?.name || r.city, country: p?.country || r.country, date: r.date || '', scores: r.scores, createdAt: r.updatedAt };
  };
  const toServer = (c) => ({ cid: c.cid, city: c.city, country: c.country, date: c.date || '', scores: c.scores });

  /* ───────── State ───────── */
  let cities = load();
  let sortKey = 'overall';
  let editingId = null;
  let draft = null;
  let globe = null;

  function load() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(STORE)) || []; } catch (e) {}
    return list.map((c) => {
      if (!c.cid) { const p = findPlace(c.city); if (p) { c.cid = p.id; c.country = c.country || p.country; } }
      if (c.cid) c.id = c.cid;
      delete c.note;
      return c;
    });
  }
  function persist() { try { localStorage.setItem(STORE, JSON.stringify(cities)); } catch (e) {} }
  const recordFor = (cid) => cities.find((c) => c.cid === cid);
  const ratedMap = () => new Map(cities.filter((c) => c.cid).map((c) => [c.cid, c]));

  function setSession(s) {
    session = s;
    try { s ? localStorage.setItem(SESSION, JSON.stringify(s)) : localStorage.removeItem(SESSION); } catch (e) {}
    paintMe();
    render();
  }
  function adopt(user) {
    cities = user.ratings.map(fromServer);
    persist();
    resetGrid();
    render();
  }
  async function syncMe() {
    if (!session) return;
    try { adopt((await api('me')).user); }
    catch (e) { if (e.status === 401) { setSession(null); cities = []; persist(); resetGrid(); render(); } }
  }

  /* ───────── DOM refs ───────── */
  const grid = $('#grid'), empty = $('#empty'), sorter = $('#sorter');
  const sheet = $('#sheet'), form = $('#form'), raters = $('#raters');
  const liveScore = $('#liveScore'), liveBox = $('#liveBox'), sheetHead = $('#sheetHead');
  const sheetTitle = $('#sheetTitle'), sheetMode = $('#sheetMode'), remaining = $('#remaining'), saveBtn = $('#saveBtn');
  const deleteBtn = $('#deleteBtn');
  const globeWrap = $('#globeWrap'), globeStatus = $('#globeStatus');
  const cardEls = new Map();
  const resetGrid = () => { cardEls.forEach((el) => el.remove()); cardEls.clear(); };

  /* ───────── Globe ───────── */
  Promise.all([
    loadPlaces().catch((e) => console.warn('Dünya şehir listesi yüklenemedi', e)),
    import('./globe.js'),
  ])
    .then(([, m]) => m.createGlobe({
      wrap: globeWrap,
      cities: PLACES,
      reduced,
      onPick: pick,
      getRated: ratedMap,
      tierOf: (r) => tier(avg(r.scores)),
      describe: (r) => (r ? fmt(avg(r.scores)) : ''),
    
    }))
    .then((g) => { globe = g; globeWrap.classList.remove('loading'); globeStatus.hidden = true; })
    .catch((err) => {
      console.error(err);
      globeWrap.classList.add('failed');
      globeStatus.textContent = 'Küre yüklenemedi. Aramadan şehir seçebilirsin.';
    });

  globeWrap.addEventListener('click', (e) => {
    const z = e.target.closest('[data-zbtn]')?.dataset.zbtn; if (!z || !globe) return;
    if (z === 'in') globe.zoom(0.8); else if (z === 'out') globe.zoom(1.25); else globe.reset();
  });

  // pointing at a colour in the legend leaves only those cities lit
  const legend = $('#legend');
  const showKind = (e) => globe?.highlight(e.target.closest?.('[data-kind]')?.dataset.kind || null);
  legend.addEventListener('pointerover', showKind);
  legend.addEventListener('focusin', showKind);
  for (const t of ['pointerleave', 'focusout']) legend.addEventListener(t, () => globe?.highlight(null));

  function pick(place) {
    buzz();
    openSheet(recordFor(place.id)?.id, place, !!globe);
  }

  function goTo(place, open) {
    if (view !== 'atlas') { location.hash = '#/'; setTimeout(() => goTo(place, open), 60); return; }
    const atlas = $('#atlas');
    const b = atlas.getBoundingClientRect();
    const needScroll = b.top < -80 || b.top > innerHeight * 0.4;
    if (needScroll) atlas.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    const fly = () => {
      if (globe) globe.flyTo(place, () => { if (open) setTimeout(() => pick(place), reduced ? 0 : 220); });
      else if (open) pick(place);
    };
    needScroll && !reduced ? setTimeout(fly, 450) : fly();
  }

  /* ───────── Search ───────── */
  const search = $('#search'), results = $('#results');
  let hits = [], active = 0;
  function runSearch() {
    const q = norm(search.value.trim());
    if (!q) return closeResults();
    hits = PLACES
      .map((p) => ({ p, s: p.keys.some((k) => k.startsWith(q)) ? 0 : p.keys.some((k) => k.includes(q)) ? 1 : p.ckey.startsWith(q) ? 2 : -1 }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s || (b.p.pop || 0) - (a.p.pop || 0) || byTr(a.p.name, b.p.name))
      .slice(0, 7).map((x) => x.p);
    active = 0;
    paintResults();
  }
  function paintResults() {
    results.hidden = false;
    search.setAttribute('aria-expanded', 'true');
    results.innerHTML = hits.length
      ? hits.map((p, i) => {
          const rec = recordFor(p.id), o = rec ? avg(rec.scores) : 0;
          return `<li role="option" id="res-${i}" aria-selected="${i === active}" data-i="${i}" class="res">
            <span class="res-txt"><b>${esc(p.name)}</b><i>${esc(p.country)}</i></span>
            ${rec ? `<span class="res-sc" data-tier="${tier(o)}">${fmt(o)}</span>` : ''}</li>`;
        }).join('')
      : `<li class="res-empty">Sonuç yok</li>`;
    if (hits.length) search.setAttribute('aria-activedescendant', `res-${active}`);
  }
  function setActive(i) {
    active = (i + hits.length) % hits.length;
    results.querySelectorAll('.res').forEach((el, j) => el.setAttribute('aria-selected', j === active));
    search.setAttribute('aria-activedescendant', `res-${active}`);
  }
  function closeResults() {
    results.hidden = true; hits = [];
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  }
  function choose(p) { closeResults(); search.value = ''; search.blur(); goTo(p, true); }

  search.addEventListener('input', runSearch);
  search.addEventListener('focus', () => { if (search.value.trim()) runSearch(); });
  search.addEventListener('blur', () => setTimeout(closeResults, 120));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { search.value = ''; closeResults(); search.blur(); return; }
    if (!hits.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(hits[active]); }
  });
  results.addEventListener('pointerdown', (e) => e.preventDefault());
  results.addEventListener('pointermove', (e) => { const li = e.target.closest('.res'); if (li && +li.dataset.i !== active) setActive(+li.dataset.i); });
  results.addEventListener('click', (e) => { const li = e.target.closest('.res'); if (li) choose(hits[+li.dataset.i]); });

  const focusSearch = () => {
    if (view !== 'atlas') { location.hash = '#/'; setTimeout(focusSearch, 60); return; }
    $('#atlas').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    search.focus({ preventScroll: true });
  };

  /* ───────── Sorter ───────── */
  sorter.innerHTML = [{ key: 'overall', short: 'Genel', color: 'var(--foreground)' }, ...CATS]
    .map((c) => `<button class="chip" type="button" data-sort="${c.key}" aria-pressed="${c.key === sortKey}"><i style="--c:${c.color}"></i>${c.short}</button>`)
    .join('') + '<span class="sorter-pill" aria-hidden="true"></span>';
  const pill = sorter.querySelector('.sorter-pill');
  const movePill = () => {
    const b = sorter.querySelector('[aria-pressed="true"]'); if (!b || !b.offsetWidth) return;
    pill.style.width = b.offsetWidth + 'px';
    pill.style.transform = `translateX(${b.offsetLeft}px)`;
  };
  sorter.addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b || b.dataset.sort === sortKey) return;
    sortKey = b.dataset.sort;
    sorter.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c === b));
    movePill();
    b.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    render();
  });
  addEventListener('resize', movePill);
  document.fonts?.ready.then(movePill);

  /* ───────── Rendering: your cards ───────── */
  function sorted() {
    const val = (c) => (sortKey === 'overall' ? avg(c.scores) : c.scores[sortKey]);
    return [...cities].sort((a, b) => val(b) - val(a) || avg(b.scores) - avg(a.scores) || byTr(a.city, b.city));
  }

  function cardHTML(c) {
    const o = avg(c.scores);
    return `
      <div class="card-top"><span class="rank"></span></div>
      <div class="card-head">
        <div><h3 class="city"><button type="button" class="city-btn" data-action="edit">${esc(c.city)}</button></h3>${c.country ? `<p class="country">${esc(c.country)}</p>` : ''}</div>
        <div class="overall" data-tier="${tier(o)}" aria-label="Genel puan ${fmt(o)}"><span class="ov" data-v="0">–</span></div>
      </div>
      <ul class="bars">
        ${CATS.map((cat, row) => `
          <li class="bar" data-key="${cat.key}" style="--c:${cat.color};--row:${row}">
            <span class="bar-label">${cat.short}</span>
            <span class="segs" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<span class="seg${i < c.scores[cat.key] ? ' on' : ''}" style="--i:${i}"></span>`).join('')}</span>
            <span class="bar-val">${c.scores[cat.key]}</span>
          </li>`).join('')}
      </ul>
      ${c.cid ? '<button class="mini locate" type="button" data-action="locate">Kürede göster</button>' : ''}`;
  }

  function buildCard(c, animate) {
    const el = document.createElement('article');
    el.className = 'card fresh' + (animate ? ' is-new' : '');
    el.dataset.id = c.id;
    el.innerHTML = cardHTML(c);
    tween(el.querySelector('.ov'), avg(c.scores), 700);
    setTimeout(() => el.classList.remove('fresh', 'is-new'), 1300);
    return el;
  }

  function flip(mutate) {
    const first = new Map();
    for (const el of grid.children) first.set(el, el.getBoundingClientRect());
    mutate();
    if (reduced) return;
    for (const el of grid.children) {
      const a = first.get(el); if (!a) continue;
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (dx || dy) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.9,.3,1)' });
    }
  }

  function render({ fresh = new Set(), replace = new Set() } = {}) {
    empty.hidden = cities.length > 0;
    grid.hidden = cities.length === 0;
    $('.sorter-wrap').hidden = cities.length < 2;
    $('#myCount').textContent = cities.length || '';
    $('#localNote').hidden = !!session || cities.length === 0;
    requestAnimationFrame(movePill);
    globe?.refresh();

    const list = sorted();
    flip(() => {
      list.forEach((c, i) => {
        let el = cardEls.get(c.id);
        if (!el || replace.has(c.id)) {
          const n = buildCard(c, fresh.has(c.id) || replace.has(c.id));
          if (el) el.replaceWith(n);
          el = n; cardEls.set(c.id, el);
        }
        el.querySelector('.rank').textContent = i + 1;
        if (sortKey === 'overall') el.removeAttribute('data-focus'); else el.dataset.focus = sortKey;
        el.querySelectorAll('.bar').forEach((b) => b.classList.toggle('is-focus', b.dataset.key === sortKey));
        if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
      });
    });
  }

  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]'); if (!btn) return;
    const id = btn.closest('.card').dataset.id;
    const rec = cities.find((c) => c.id === id);
    if (btn.dataset.action === 'edit') openSheet(id);
    if (btn.dataset.action === 'locate' && byId.get(rec?.cid)) goTo(byId.get(rec.cid), false);
  });

  function remove(id) {
    const idx = cities.findIndex((c) => c.id === id); if (idx < 0) return;
    const removed = cities[idx];
    const el = cardEls.get(id);
    cities.splice(idx, 1); persist();
    if (session) api('ratings/' + encodeURIComponent(removed.cid), { method: 'DELETE' }).catch((e) => toast(esc(e.message)));
    const finish = () => { cardEls.delete(id); flip(() => el?.remove()); render(); };
    if (reduced || !el) finish(); else { el.classList.add('is-leaving'); el.addEventListener('animationend', finish, { once: true }); }
    toast(`<b>${esc(removed.city)}</b> silindi`, {
      label: 'Geri al',
      fn: () => {
        cities.push(removed); persist(); render({ fresh: new Set([removed.id]) }); globe?.stamp(removed.cid);
        if (session) api('ratings/' + encodeURIComponent(removed.cid), { method: 'PUT', body: toServer(removed) }).catch((e) => toast(esc(e.message)));
      },
    });
  }

  /* ───────── Toast ───────── */
  const toastEl = $('#toast'), toastMsg = $('#toastMsg'), toastBtn = $('#toastUndo'), toastBar = $('#toastBar');
  let toastTimer, toastFn;
  function toast(msg, { label, fn, ms = 5000 } = {}) {
    clearTimeout(toastTimer);
    toastMsg.innerHTML = msg;
    toastFn = fn;
    toastBtn.hidden = !fn;
    toastBtn.textContent = label || '';
    toastEl.classList.remove('out');
    toastEl.hidden = false;
    retrigger(toastEl, 'in');
    toastBar.style.setProperty('--t', ms + 'ms');
    retrigger(toastBar, 'run');
    toastTimer = setTimeout(hideToast, ms);
  }
  function hideToast() {
    toastEl.classList.add('out');
    setTimeout(() => { toastEl.hidden = true; toastEl.classList.remove('out'); }, reduced ? 0 : 240);
  }
  toastBtn.addEventListener('click', () => { clearTimeout(toastTimer); hideToast(); toastFn?.(); toastFn = null; });

  /* ───────── Raters ───────── */
  raters.innerHTML = CATS.map((cat, i) => `
    <div class="rater" data-key="${cat.key}" style="--c:${cat.color};--i:${i}">
      <div class="rater-head">
        <span class="rater-name">${cat.short}</span>
        <span class="rater-val"><b>–</b></span>
      </div>
      <div class="cells" role="slider" tabindex="0" aria-label="${cat.name}" aria-valuemin="1" aria-valuemax="10" aria-valuenow="0" aria-valuetext="Puanlanmadı">
        ${Array.from({ length: 10 }, (_, i) => `<span class="cell" data-v="${i + 1}" style="--n:${i}"><i>${i + 1}</i></span>`).join('')}
      </div>
    </div>`).join('');

  const raterMap = {};
  raters.querySelectorAll('.rater').forEach((r) => {
    const key = r.dataset.key;
    const cellsEl = r.querySelector('.cells');
    const cells = [...cellsEl.children];
    raterMap[key] = { r, cellsEl, cells, num: r.querySelector('.rater-val b') };
    let dragging = false;

    const valAt = (x) => {
      const b = cellsEl.getBoundingClientRect();
      return Math.max(1, Math.min(10, Math.ceil(((x - b.left) / b.width) * 10)));
    };
    const preview = (v) => {
      const cur = draft.scores[key] || 0;
      cells.forEach((c, i) => {
        c.classList.toggle('pre', v > cur && i < v && i >= cur);
        c.classList.toggle('hot', i === v - 1);
      });
    };

    cellsEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      cellsEl.setPointerCapture(e.pointerId);
      setScore(key, valAt(e.clientX));
    });
    cellsEl.addEventListener('pointermove', (e) => {
      const v = valAt(e.clientX);
      if (dragging) setScore(key, v);
      if (e.pointerType === 'mouse' || dragging) preview(v);
    });
    const end = () => { dragging = false; };
    cellsEl.addEventListener('pointerup', end);
    cellsEl.addEventListener('pointercancel', () => { end(); preview(0); });
    cellsEl.addEventListener('pointerleave', () => { if (!dragging) preview(0); });
    cellsEl.addEventListener('lostpointercapture', () => { end(); preview(0); });

    cellsEl.addEventListener('keydown', (e) => {
      const cur = draft.scores[key] || 0;
      let v = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = Math.min(10, cur + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = Math.max(1, cur - 1 || 1);
      else if (e.key === 'Home') v = 1;
      else if (e.key === 'End') v = 10;
      else if (/^[0-9]$/.test(e.key)) v = e.key === '0' ? 10 : +e.key;
      if (v == null) return;
      e.preventDefault();
      setScore(key, v);
      if (/^[0-9]$/.test(e.key)) {
        const i = CATS.findIndex((c) => c.key === key);
        if (CATS[i + 1]) raterMap[CATS[i + 1].key].cellsEl.focus();
      }
    });
  });

  function paintRater(key, v, prev = 0, animate = true) {
    const { r, cellsEl, cells, num } = raterMap[key];
    cells.forEach((c, i) => {
      const dist = prev < v ? i - prev : prev - 1 - i;
      c.style.setProperty('--d', animate && !reduced ? Math.max(0, dist) * 22 + 'ms' : '0ms');
      c.classList.toggle('on', i < v);
      c.classList.toggle('edge', i === v - 1);
      c.classList.remove('pre');
    });
    num.textContent = v || '–';
    r.classList.toggle('done', v > 0);
    r.classList.remove('missing');
    cellsEl.setAttribute('aria-valuenow', v);
    cellsEl.setAttribute('aria-valuetext', v ? String(v) : 'Puanlanmadı');
    r.classList.remove('maxed', 'floor');
    if (!animate) return;
    retrigger(num, 'bump');
    if (v === 10) retrigger(r, 'maxed');
    if (v === 1) retrigger(r, 'floor');
  }

  function setScore(key, v) {
    const prev = draft.scores[key] || 0;
    if (prev === v) return;
    draft.scores[key] = v;
    buzz();
    paintRater(key, v, prev);
    updateLive(true);
  }

  function updateLive(animate) {
    const o = avg(draft.scores);
    const rated = CATS.filter((c) => draft.scores[c.key]).length;
    liveBox.dataset.tier = tier(o);
    if (animate) { tween(liveScore, o, 380); retrigger(liveBox, 'bump'); }
    else { liveScore.dataset.v = o; liveScore.textContent = o ? fmt(o) : '–'; }
    const left = 5 - rated;
    $('#progress').querySelectorAll('span').forEach((s, i) => s.classList.toggle('on', i < rated));
    remaining.textContent = left ? `${rated}/5` : '';
    saveBtn.setAttribute('aria-disabled', String(!!left));
    if (animate && rated === 5 && CATS.every((c) => draft.scores[c.key] === 10)) retrigger(sheetHead, 'perfect');
  }

  /* ───────── Sheet ───────── */
  let sheetBeside = false;
  // a small popup: next to the city in the middle of the globe, otherwise in the middle of the screen
  function placeSheet() {
    const g = globeWrap.getBoundingClientRect(), w = sheet.offsetWidth, h = sheet.offsetHeight, gap = 30, edge = 12;
    const x = g.left + g.width / 2, y = g.top + g.height / 2;
    const fit = (v, size, room) => Math.max(edge, Math.min(v, room - size - edge));
    let left = (innerWidth - w) / 2, top = (innerHeight - h) / 2, ox = w / 2, oy = h / 2;
    if (sheetBeside && g.width && y > 0 && y < innerHeight) {
      if (x + gap + w + edge <= innerWidth) { left = x + gap; top = y - h / 2; }
      else { left = x - w / 2; top = y + gap; }
      left = fit(left, w, innerWidth); top = fit(top, h, innerHeight);
      ox = x - left; oy = y - top;
    }
    sheet.style.left = `${Math.round(left)}px`; sheet.style.top = `${Math.round(top)}px`;
    sheet.style.transformOrigin = `${Math.round(ox)}px ${Math.round(oy)}px`;   // it grows out of the city
  }
  addEventListener('resize', () => { if (sheet.open) placeSheet(); });

  function openSheet(id, place, beside) {
    editingId = id || null;
    const c = id ? cities.find((x) => x.id === id) : null;
    if (!c && !place) return;
    draft = c
      ? { ...c, scores: { ...c.scores } }
      : { id: place.id, cid: place.id, city: place.name, country: place.country, date: '', scores: {} };
    sheetMode.textContent = draft.country || '';
    sheetTitle.textContent = draft.city;
    saveBtn.textContent = c ? 'Güncelle' : 'Kaydet';
    deleteBtn.hidden = !c;
    CATS.forEach((cat) => paintRater(cat.key, draft.scores[cat.key] || 0, 0, false));
    updateLive(false);
    sheet.classList.remove('closing');
    sheetBeside = !!beside;
    sheet.showModal();
    placeSheet();
    setTimeout(() => raterMap[CATS[0].key].cellsEl.focus({ preventScroll: true }), reduced ? 0 : 120);
  }

  function closeSheet() {
    if (!sheet.open || sheet.classList.contains('closing')) return;
    if (reduced) { sheet.close(); return; }
    sheet.classList.add('closing');
    sheet.addEventListener('animationend', () => { sheet.classList.remove('closing'); sheet.close(); }, { once: true });
  }

  $('#closeSheet').addEventListener('click', closeSheet);
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  deleteBtn.addEventListener('click', () => { const id = editingId; closeSheet(); setTimeout(() => remove(id), reduced ? 0 : 220); });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const missing = CATS.filter((c) => !draft.scores[c.key]);
    if (missing.length) {
      missing.forEach((c) => retrigger(raterMap[c.key].r, 'missing'));
      const first = raterMap[missing[0].key];
      first.r.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      first.cellsEl.focus({ preventScroll: true });
      return;
    }
    const rec = { ...draft };
    const wasEdit = !!editingId;
    const fresh = new Set(), replace = new Set();
    if (wasEdit) {
      cities = cities.map((c) => (c.id === editingId ? rec : c));
      replace.add(editingId);
    } else {
      rec.createdAt = Date.now();
      cities.push(rec);
      fresh.add(rec.id);
    }
    persist();
    if (session) api('ratings/' + encodeURIComponent(rec.cid), { method: 'PUT', body: toServer(rec) })
      .catch((err) => toast(`<b>${esc(rec.city)}</b> kaydedilemedi: ${esc(err.message)}`));
    closeSheet();
    setTimeout(() => {
      render({ fresh, replace });
      globe?.stamp(rec.cid);
      toast(`<b>${esc(rec.city)}</b> · ${fmt(avg(rec.scores))}`, {
        label: 'Göster',
        ms: 4000,
        fn: () => cardEls.get(rec.id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' }),
      });
    }, reduced ? 0 : 220);
  });

  /* ───────── Account ───────── */
  const auth = $('#auth'), authForm = $('#authForm'), authErr = $('#authErr'), authSubmit = $('#authSubmit');
  const meLink = $('#meLink'), loginBtn = $('#loginBtn');
  let authMode = 'signup';

  function paintMe() {
    meLink.hidden = !session;
    loginBtn.hidden = !!session;
    if (session) {
      meLink.href = '#/@' + session.handle;
      meLink.innerHTML = `${stamp(session.handle, 'sm')}<span class="me-name">@${esc(session.handle)}</span>`;
      meLink.setAttribute('aria-label', 'Seyahatnamen');
    }
  }
  function setAuthMode(m) {
    authMode = m;
    auth.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === m));
    authSubmit.textContent = m === 'signup' ? 'Hesap aç' : 'Giriş yap';
    authForm.password.autocomplete = m === 'signup' ? 'new-password' : 'current-password';
    authErr.textContent = '';
  }
  function openAuth(m = 'signup') {
    setAuthMode(m);
    authForm.reset();
    auth.showModal();
    authForm.handle.focus();
  }
  auth.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]')?.dataset.mode;
    if (m) { setAuthMode(m); authForm.handle.focus(); }
    if (e.target === auth) auth.close();
  });
  $('#authCancel').addEventListener('click', () => auth.close());
  loginBtn.addEventListener('click', () => openAuth(cities.length ? 'signup' : 'login'));
  document.addEventListener('click', (e) => { const m = e.target.closest('[data-auth]')?.dataset.auth; if (m) openAuth(m); });

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const handle = authForm.handle.value.trim().toLowerCase();
    const password = authForm.password.value;
    authSubmit.setAttribute('aria-busy', 'true');
    authErr.textContent = '';
    try {
      const { token, user } = await api(authMode, { method: 'POST', body: { handle, password } });
      setSession({ token, handle: user.handle });
      // ratings made on this device before signing in go along with the account
      const local = cities.filter((c) => c.cid && !user.ratings.some((r) => r.cid === c.cid));
      const merged = local.length ? (await api('ratings', { method: 'PUT', body: local.map(toServer) })).user : user;
      adopt(merged);
      auth.close();
      toast(`<b>@${esc(user.handle)}</b> olarak girdin`);
      route();
    } catch (err) {
      authErr.textContent = err.message;
    } finally {
      authSubmit.removeAttribute('aria-busy');
    }
  });

  async function logout() {
    try { await api('logout', { method: 'POST' }); } catch (e) {}
    setSession(null);
    cities = []; persist(); resetGrid(); render();
    location.hash = '#/';
  }

  /* ───────── Router ───────── */
  let view = 'atlas';
  const views = { atlas: $('#view-atlas'), people: $('#view-people'), profile: $('#view-profile') };

  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
    const next = h === 'sosyal' || h === 'insanlar' ? 'people' : h.startsWith('@') ? 'profile' : 'atlas';
    const changed = next !== view;
    view = next;
    for (const [k, el] of Object.entries(views)) el.hidden = k !== next;
    document.querySelectorAll('.tabs a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.view === next));
    meLink.toggleAttribute('aria-current', next === 'profile' && session && h.slice(1).toLowerCase() === session.handle);
    if (changed) scrollTo({ top: 0 });
    if (next === 'people') showPeople();
    if (next === 'profile') showProfile(h.slice(1).toLowerCase());
    if (next === 'atlas') requestAnimationFrame(movePill);
  }
  addEventListener('hashchange', route);

  /* ───────── People ───────── */
  const summary = (ratings) => {
    const R = ratings.map((r) => ({ ...r, o: avg(r.scores) }));
    const best = [...R].sort((a, b) => b.o - a.o)[0];
    return {
      n: R.length,
      countries: new Set(R.map((r) => r.country)).size,
      mean: R.length ? R.reduce((a, r) => a + r.o, 0) / R.length : 0,
      best,
    };
  };

  async function showPeople() {
    const list = $('#people'), commons = $('#commons');
    list.setAttribute('aria-busy', 'true');
    let people;
    try { people = (await api('people')).people; }
    catch (e) { list.innerHTML = `<li class="muted-line">${esc(e.message)}</li>`; commons.innerHTML = ''; list.removeAttribute('aria-busy'); return; }
    list.removeAttribute('aria-busy');
    if (view !== 'people') return;

    people = people.map((p) => ({ ...p, s: summary(p.ratings) }))
      .sort((a, b) => b.s.n - a.s.n || b.s.mean - a.s.mean || byTr(a.handle, b.handle));
    $('#view-people h1').innerHTML = `Sosyal <span class="count">${people.length}</span>`;

    list.innerHTML = people.length ? `
      <li class="people-cols" aria-hidden="true"><span></span><span></span><span>Şehir</span><span>Ülke</span><span>Ort.</span><span class="hide-sm">En yüksek</span></li>
      ${people.map((p) => `
      <li><a class="person" href="#/@${esc(p.handle)}">
        ${stamp(p.handle)}
        <span class="person-name">@${esc(p.handle)}${session?.handle === p.handle ? ' <em>sen</em>' : ''}</span>
        <span class="num">${p.s.n}</span>
        <span class="num">${p.s.countries}</span>
        <span class="num" data-tone="${tier(p.s.mean)}">${p.s.n ? fmt(p.s.mean) : '–'}</span>
        <span class="person-best hide-sm">${p.s.best ? `${esc(p.s.best.city)} <b>${fmt(p.s.best.o)}</b>` : ''}</span>
      </a></li>`).join('')}`
      : `<li class="muted-line">Henüz kimse yok.</li>`;

    // everyone's ratings together
    const byCity = new Map();
    for (const p of people) for (const r of p.ratings) {
      const k = r.cid;
      if (!byCity.has(k)) byCity.set(k, { city: byId.get(k)?.name || r.city, country: byId.get(k)?.country || r.country, sum: 0, n: 0 });
      const x = byCity.get(k); x.sum += avg(r.scores); x.n++;
    }
    const all = [...byCity.values()].map((x) => ({ ...x, o: x.sum / x.n }));
    const most = [...all].sort((a, b) => b.n - a.n || b.o - a.o).slice(0, 5);
    const minN = all.some((x) => x.n >= 2) ? 2 : 1;
    const top = all.filter((x) => x.n >= minN).sort((a, b) => b.o - a.o || b.n - a.n).slice(0, 5);
    const row = (x, val, unit) => `<li><span class="c-city">${esc(x.city)}<i>${esc(x.country)}</i></span><span class="c-val">${val}${unit ? `<small>${unit}</small>` : ''}</span></li>`;
    commons.innerHTML = all.length ? `
      <section><h2 class="eyebrow">En çok puanlanan</h2><ol class="c-list">${most.map((x) => row(x, x.n, 'kişi')).join('')}</ol></section>
      <section><h2 class="eyebrow">En yüksek ortalama${minN > 1 ? ' · en az 2 kişi' : ''}</h2><ol class="c-list">${top.map((x) => row(x, fmt(x.o))).join('')}</ol></section>` : '';
  }

  /* ───────── Travelogue ───────── */
  let tSort = 'overall';
  let tData = null;

  async function showProfile(handle) {
    const box = $('#travelogue');
    const isMe = session?.handle === handle;
    if (isMe) {
      tData = { handle, isMe, ratings: cities.map((c) => ({ ...c })) };
    } else {
      if (tData?.handle !== handle) box.innerHTML = '';
      box.setAttribute('aria-busy', 'true');
      try {
        const { person } = await api('people/' + encodeURIComponent(handle));
        tData = { handle: person.handle, isMe: false, ratings: person.ratings.map(fromServer) };
      } catch (e) {
        box.removeAttribute('aria-busy');
        box.innerHTML = `<p class="muted-line">${e.status === 404 ? `@${esc(handle)} diye biri yok.` : esc(e.message)}</p>`;
        return;
      }
      box.removeAttribute('aria-busy');
      if (view !== 'profile') return;
    }
    paintTravelogue();
  }

  function paintTravelogue() {
    const { handle, isMe, ratings } = tData;
    const box = $('#travelogue');
    const R = ratings.map((r) => ({ ...r, o: avg(r.scores) }));
    const head = (stats) => `
      <header class="t-head">
        ${stamp(handle, 'lg')}
        <div class="t-id">
          <p class="eyebrow">Seyahatname</p>
          <h1>@${esc(handle)}</h1>
        </div>
        ${isMe ? '<button class="mini" type="button" data-t="logout">Çıkış yap</button>' : ''}
      </header>
      ${stats}`;

    if (!R.length) {
      box.innerHTML = head('') + `<p class="muted-line">${isMe ? 'Henüz puan yok. <a href="#/">Atlas</a>tan bir şehir seç.' : 'Henüz puan yok.'}</p>`;
      return;
    }

    const counts = Array(11).fill(0);
    R.forEach((r) => CATS.forEach((c) => counts[r.scores[c.key]]++));
    let mode = 10; for (let v = 10; v >= 1; v--) if (counts[v] > counts[mode]) mode = v;
    const maxCount = Math.max(...counts);
    const mean = R.reduce((a, r) => a + r.o, 0) / R.length;
    const byCountry = new Map(); R.forEach((r) => byCountry.set(r.country, (byCountry.get(r.country) || 0) + 1));
    const topCountry = [...byCountry].sort((a, b) => b[1] - a[1] || byTr(a[0], b[0]))[0];
    const catMean = CATS.map((c) => ({ ...c, m: R.reduce((a, r) => a + r.scores[c.key], 0) / R.length }));

    const pickBy = (fn, dir = -1) => [...R].sort((a, b) => dir * (fn(a) - fn(b)) || b.o - a.o || byTr(a.city, b.city))[0];
    const best = pickBy((r) => r.o);
    const enler = [
      { label: 'En yüksek puan', r: best, v: best.o, avg: true },
      ...CATS.map((c) => { const r = pickBy((x) => x.scores[c.key]); return { label: c.best, r, v: r.scores[c.key] }; }),
    ];
    if (R.length >= 2) { const w = pickBy((r) => r.o, 1); enler.push({ label: 'En düşük puan', r: w, v: w.o, low: true, avg: true }); }

    const stats = `
      <dl class="t-stats">
        <div><dt>Şehir</dt><dd>${R.length}</dd></div>
        <div><dt>Ülke</dt><dd>${byCountry.size}</dd></div>
        <div><dt>Ortalama</dt><dd>${fmt(mean)}</dd></div>
        <div><dt>En çok verdiği puan</dt><dd>${mode}<small>${counts[mode]} kez</small></dd></div>
        ${topCountry[1] > 1 ? `<div><dt>En çok gittiği ülke</dt><dd class="t-word">${esc(topCountry[0])}<small>${topCountry[1]} şehir</small></dd></div>` : ''}
      </dl>`;

    const enlerHTML = `
      <section class="t-enler" aria-labelledby="t-enler">
        <h2 class="eyebrow" id="t-enler">Enler</h2>
        <ol>
          ${enler.map((e) => `
            <li${e.low ? ' class="low"' : ''}>
              <span class="e-label">${e.label}</span>
              <span class="e-city"><b>${esc(e.r.city)}</b><i>${esc(e.r.country)}</i></span>
              <span class="e-val" data-tier="${tier(e.v)}">${e.avg ? fmt(e.v) : e.v}</span>
            </li>`).join('')}
        </ol>
      </section>`;

    const dist = `
      <section class="t-dist" aria-labelledby="t-dist">
        <h2 class="eyebrow" id="t-dist">Verdiği puanlar <span>${R.length * 5}</span></h2>
        <div class="hist" role="img" aria-label="${Array.from({ length: 10 }, (_, i) => `${i + 1}: ${counts[i + 1]}`).join(', ')}">
          ${Array.from({ length: 10 }, (_, i) => {
            const v = i + 1, n = counts[v];
            return `<div class="h-col${v === mode ? ' is-mode' : ''}" style="--h:${maxCount ? n / maxCount : 0};--i:${i}">
              <span class="h-n">${n || ''}</span><span class="h-bar"></span><span class="h-v">${v}</span></div>`;
          }).join('')}
        </div>
      </section>
      <section class="t-cats" aria-labelledby="t-cats">
        <h2 class="eyebrow" id="t-cats">Kategori ortalaması</h2>
        <ul>
          ${catMean.map((c, i) => `
            <li style="--c:${c.color};--w:${c.m / 10};--i:${i}">
              <span>${c.name}</span><span class="cm-track"><span></span></span><b>${fmt(c.m)}</b>
            </li>`).join('')}
        </ul>
      </section>`;

    const val = (r) => (tSort === 'overall' ? r.o : tSort === 'city' ? 0 : r.scores[tSort]);
    const rows = [...R].sort((a, b) => (tSort === 'city' ? byTr(a.city, b.city) : val(b) - val(a) || b.o - a.o || byTr(a.city, b.city)));
    const th = (key, label, cls = '') => `<th scope="col" class="${cls}" aria-sort="${tSort === key ? (key === 'city' ? 'ascending' : 'descending') : 'none'}"><button type="button" data-tsort="${key}">${label}</button></th>`;
    const heat = (v) => `style="--heat:${Math.max(0, (v - 3) / 7)}"`;
    const table = `
      <section class="t-book" aria-labelledby="t-book">
        <h2 class="eyebrow" id="t-book">Bütün puanlar</h2>
        <div class="book-scroll">
          <table class="book">
            <thead><tr>${th('city', 'Şehir', 'c-name')}${CATS.map((c) => th(c.key, c.short)).join('')}${th('overall', 'Genel', 'c-all')}</tr></thead>
            <tbody>
              ${rows.map((r) => `
                <tr>
                  <th scope="row" class="c-name">${byId.get(r.cid) ? `<button type="button" data-cid="${esc(r.cid)}">${esc(r.city)}</button>` : esc(r.city)}<i>${esc(r.country)}</i></th>
                  ${CATS.map((c) => `<td ${heat(r.scores[c.key])}>${r.scores[c.key]}</td>`).join('')}
                  <td class="c-all" ${heat(r.o)}>${fmt(r.o)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>`;

    box.innerHTML = head(stats) + `<div class="t-grid">${enlerHTML}<div class="t-side">${dist}</div></div>` + table;
  }

  $('#travelogue').addEventListener('click', (e) => {
    const s = e.target.closest('[data-tsort]')?.dataset.tsort;
    if (s) {
      tSort = s; paintTravelogue();
      $(`#travelogue [data-tsort="${s}"]`)?.focus();
      return;
    }
    const cid = e.target.closest('[data-cid]')?.dataset.cid;
    if (cid && byId.get(cid)) { goTo(byId.get(cid), false); return; }
    if (e.target.closest('[data-t="logout"]')) logout();
  });

  /* ───────── Global ───────── */
  $('#addBtn').addEventListener('click', focusSearch);
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || sheet.open || auth.open) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    e.preventDefault(); focusSearch();
  });

  const themeBtn = $('#themeToggle');
  themeBtn.addEventListener('click', () => {
    const root = document.documentElement;
    const dark = !root.classList.contains('dark');
    const apply = () => { root.classList.toggle('dark', dark); try { localStorage.setItem('sehir10:theme', dark ? 'dark' : 'light'); } catch (e) {} };
    if (!document.startViewTransition || reduced) return apply();
    const b = themeBtn.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    const rMax = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(apply).ready.then(() => {
      root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${rMax}px at ${x}px ${y}px)`] },
        { duration: 560, easing: 'cubic-bezier(.2,.9,.3,1)', pseudoElement: '::view-transition-new(root)' });
    });
  });

  paintMe();
  render({ fresh: new Set(cities.map((c) => c.id)) });
  route();
  syncMe().then(() => { if (view === 'profile') route(); });
})();
