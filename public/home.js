'use strict';
// Home dashboard, the top search bar, watch history ("Continue watching")
// and the three views: home, browse (just the list) and watch (player on top). Runs after app.js and uses its
// state and functions (state, play, selectPlaylist, keyOf, icon, ...).

// ------------------------------------------------------------------ helpers

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

// A stable colour pair per name, for artwork when there is no picture.
function hueOf(text) {
  let n = 0;
  for (const ch of String(text || '')) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return n % 360;
}
function artStyle(text) {
  const a = hueOf(text);
  const b = (a + 70) % 360;
  const x = 20 + (a % 60), y = 15 + (b % 50);
  return `--art-a:hsl(${a} 70% 55% / .75);--art-b:hsl(${b} 75% 50% / .6);--art-x:${x}%;--art-y:${y}%`;
}

function initials(name) {
  return (name || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 3).toUpperCase() || '▶';
}

// A channel logo, or its initials on a coloured square when there is none.
function logoEl(item, cls = 'h-logo') {
  const fallback = () => h('span', { class: `${cls} mono`, style: `--hue:${hueOf(item.name)}` }, initials(item.name));
  if (!item.logo) return fallback();
  const img = h('img', { class: cls, src: item.logo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.onerror = () => img.replaceWith(fallback());
  return img;
}

const findIdx = (key) => (state.current && key ? state.current.items.findIndex((it) => keyOf(it) === key) : -1);
const guideNow = (idx) => (idx >= 0 && state.guide[idx] && state.guide[idx].now) || null;
const progressOf = (p) => Math.min(100, Math.max(0, ((Date.now() - p.s) / (p.e - p.s)) * 100));
const minsLeft = (p) => Math.max(0, Math.round((p.e - Date.now()) / 60000));

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const d = Math.round(hrs / 24);
  return d === 1 ? 'Yesterday' : `${d} days ago`;
}

// ------------------------------------------------------------------ views

// While something plays, home and browse keep it going in a small player in the corner.
function currentView() { return document.body.dataset.view || 'home'; }

function setView(view) {
  if (view === 'watch' && !document.body.dataset.playing) view = 'browse';
  const changed = currentView() !== view;
  document.body.dataset.view = view;
  $('homeView').hidden = view !== 'home';
  $('navHome').setAttribute('aria-current', view === 'home' ? 'page' : 'false');
  if (changed) $('layout').scrollTop = 0;
  if (view === 'home') { rememberPosition(true); renderHome(); }
}

function setPlaying(title) {
  if (title) document.body.dataset.playing = '1';
  else delete document.body.dataset.playing;
  $('miniOpen').textContent = title || '';
  setView(title ? 'watch' : currentView());
  $('layout').scrollTop = 0;
}

function stopPlaying() {
  rememberPosition(true);
  session++;
  closeEmbed();
  stopEngine();
  state.playingKey = null;
  markPlaying();
  updateDownloads();
  setPlaying('');
  hooks.refresh();
}

// ------------------------------------------------------------------ watch history

const HISTORY_KEY = 'ptv.history';
let pendingResume = null;
let lastSave = 0;

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
}
function saveHistory(list) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 30)));
}
const finished = (e) => !e.live && e.dur > 0 && e.pos >= e.dur - 30;

hooks.play = (item) => {
  setPlaying(displayName(item));
  const key = keyOf(item);
  const list = loadHistory();
  const old = list.find((e) => e.key === key);
  const live = isLive(item);
  const entry = {
    key, pl: srcOf(item).id, name: displayName(item), logo: item.logo || '', group: item.group || '',
    plName: item._plName || (state.current && state.current.name) || '', live, t: Date.now(),
    pos: old && !finished(old) ? old.pos : 0, dur: old ? old.dur : 0,
  };
  saveHistory([entry, ...list.filter((e) => e.key !== key)]);
  pendingResume = !live && entry.pos > 15 ? { key, pos: entry.pos } : null;
};
hooks.embed = (title) => setPlaying(title);
hooks.remember = () => rememberPosition(true);
hooks.view = () => { if (currentView() !== 'home') setView('browse'); };

// Pick up films and episodes where they were left.
hooks.started = (item) => {
  const r = pendingResume;
  pendingResume = null;
  if (!r || r.key !== keyOf(item)) return;
  const jump = () => { video.currentTime = r.pos; toast(`Resumed at ${clock(r.pos)}`); };
  if (!(state.attempt && state.attempt.remux)) { if (video.duration > r.pos + 30) jump(); return; }
  // ffmpeg is still writing this version, so wait until it has reached that point.
  const mine = session;
  const until = Date.now() + 90000;
  const wait = () => {
    if (mine !== session || Date.now() > until) return;
    const end = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
    if (end > r.pos + 2) jump(); else setTimeout(wait, 400);
  };
  wait();
};

function rememberPosition(force) {
  if (!state.playingKey || !(video.duration > 0) || !Number.isFinite(video.duration)) return;
  if (!force && Date.now() - lastSave < 5000) return;
  lastSave = Date.now();
  const list = loadHistory();
  const e = list.find((x) => x.key === state.playingKey);
  if (!e || e.live) return;
  if (pendingResume || (e.pos > video.currentTime + 30 && video.currentTime < 5)) return; // not back at the old spot yet
  e.pos = video.currentTime;
  e.dur = (state.attempt && state.attempt.remux && state.tracks && state.tracks.duration) || video.duration;
  saveHistory(list);
}
video.addEventListener('timeupdate', () => rememberPosition(false));
video.addEventListener('pause', () => rememberPosition(true));
video.addEventListener('ended', () => rememberPosition(true));
window.addEventListener('beforeunload', () => rememberPosition(true));

// Play a history entry: switch to its playlist first when needed.
async function playEntry(e) {
  let idx = findIdx(e.key);
  if (idx < 0) {
    if (!state.playlists.some((p) => p.id === e.pl)) { toast(`The playlist “${e.plName}” was removed`); return; }
    await selectPlaylist(e.pl);
    idx = findIdx(e.key);
  }
  if (idx < 0) { toast(`“${e.name}” is no longer in ${e.plName}`); return; }
  play(idx);
}

function forget(key) {
  saveHistory(loadHistory().filter((e) => e.key !== key));
  renderHome();
}

// ------------------------------------------------------------------ home

let heroPick = 0;

// What the hero banner features: what's on now on channels you watch or
// like, then anything with a guide entry, then your last channel.
function featured() {
  if (!state.current) return [];
  const items = state.current.items;
  const out = [];
  const add = (i) => { if (i >= 0 && i < items.length && !out.includes(i) && !items[i].series) out.push(i); };
  const last = findIdx(state.playingKey || localStorage.getItem('ptv.lastPlayed'));
  const favs = items.map((it, i) => (state.favorites.has(keyOf(it)) ? i : -1)).filter((i) => i >= 0);
  if (guideNow(last)) add(last);
  for (const i of favs) if (guideNow(i)) add(i);
  for (const i of Object.keys(state.guide).map(Number)) { if (out.length >= 4) break; if (guideNow(i)) add(i); }
  add(last);
  for (const i of favs) add(i);
  for (let i = 0; out.length < 4 && i < items.length; i++) add(i);
  return out.slice(0, 4);
}

function renderHome() {
  if (currentView() !== 'home') return;
  const root = $('homeView');
  root.innerHTML = '';
  root.append(...[renderHero(), renderContinue(), renderOnNow(), ...renderLibrary(), renderCategories()].filter(Boolean));
}

// Films and shows from the Movies and Documentaries tabs, one row per playlist.
const libraryCache = new Map(); // playlist id -> { at, items }
function renderLibrary() {
  const rows = [];
  for (const pl of state.playlists.filter((p) => (p.section || 'tv') !== 'tv' && p.count).slice(0, 6)) {
    const slot = h('div', { class: 'home-row' });
    rows.push(slot);
    const stamp = `${pl.updatedAt}|${pl.count}`;
    const draw = (full) => {
      const cards = full.items.slice(0, 24).map((item, i) => {
        item._pl = pl.id; item._idx = i;
        return mediaCard({ item, index: i }, () => openFromHome(pl.id, i));
      });
      const row = makeShelf(pl.name, cards, () => selectPlaylist(pl.id).then(() => setView('browse')).catch((err) => toast(err.message)), pl.count);
      if (full.items.slice(0, 24).filter((it) => it.logo).length > 12 && !pl.archive) row.classList.add('posters');
      slot.replaceChildren(row);
    };
    const hit = libraryCache.get(pl.id);
    if (hit && hit.stamp === stamp) { draw(hit); continue; }
    api(`/api/playlists/${pl.id}`).then((full) => {
      const entry = { stamp, items: full.items.slice(0, 24) };
      libraryCache.set(pl.id, entry);
      draw(entry);
    }).catch(() => slot.remove());
  }
  return rows;
}

async function openFromHome(id, index) {
  try {
    await selectPlaylist(id);
    if (state.current.items[index].series) { setView('browse'); openSeries(index); } else play(index);
  } catch (err) { toast(err.message); }
}

function tag(text, cls = '') { return h('span', { class: `tag ${cls}`.trim() }, text); }

function renderHero() {
  if (!state.playlists.length) {
    return h('section', { class: 'hero welcome', style: artStyle('Private TV') },
      h('div', { class: 'hero-art' }),
      h('div', { class: 'hero-body' },
        h('div', { class: 'tags' }, tag('Getting started')),
        h('h1', {}, 'Your TV, films and', h('br'), 'playlists in one place'),
        h('p', {}, 'Add an M3U playlist, log in to an Xtream provider, drop video files anywhere on this page, or start with free channels and films.'),
        h('div', { class: 'hero-actions' },
          h('button', { class: 'primary', onclick: () => $('addPlaylistBtn').click() }, icon('plus'), 'Add a playlist'),
          h('button', { onclick: () => { setSection('tv').then(() => { setView('browse'); openBrowse('free'); }); } }, icon('tv'), 'Free live channels'),
          h('button', { onclick: () => { setSection('movies').then(() => { setView('browse'); openBrowse('archive'); }); } }, icon('film'), 'Free films'))));
  }
  const picks = featured();
  if (!picks.length) {
    return h('section', { class: 'hero', style: artStyle(state.current ? state.current.name : '') },
      h('div', { class: 'hero-art' }),
      h('div', { class: 'hero-body' },
        h('h1', {}, state.current ? state.current.name : 'Nothing here yet'),
        h('p', {}, 'This list is empty. Pick another playlist on the left, or add one.')));
  }
  heroPick = Math.min(heroPick, picks.length - 1);
  const idx = picks[heroPick];
  const item = state.current.items[idx];
  const g = state.guide[idx] || {};
  const now = g.now;
  const live = isLive(item);
  const fav = state.favorites.has(keyOf(item));
  const playing = keyOf(item) === state.playingKey;

  const tags = h('div', { class: 'tags' });
  if (item.group) tags.append(tag(item.group));
  if (item.region) {
    const f = flagEl(item.region, 'flag-sm');
    tags.append(h('span', { class: 'tag' }, f, regionLabel(item.region)));
  }
  tags.append(tag(state.current.all ? item._plName : state.current.name, 'soft'));

  const meta = h('div', { class: 'hero-meta' }, logoEl(item, 'h-logo sm'), h('span', {}, displayName(item)));
  if (now) meta.append(h('span', { class: 'dot-sep' }, `${fmtTime(now.s)}–${fmtTime(now.e)} · ${minsLeft(now)} min left`));
  else if (g.next) meta.append(h('span', { class: 'dot-sep' }, `Next at ${fmtTime(g.next.s)}: ${g.next.t}`));

  const desc = now && now.d ? now.d
    : now ? `On now on ${item.name}.${g.next ? ` Next at ${fmtTime(g.next.s)}: ${g.next.t}.` : ''}`
    : live ? `Live from ${state.current.all ? item._plName : state.current.name}.`
    : `From ${state.current.all ? item._plName : state.current.name}.`;

  const hero = h('section', { class: 'hero', style: artStyle(item.name) },
    h('div', { class: 'hero-art' }, item.logo ? h('img', { class: 'hero-backdrop', src: item.logo, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null),
    h('div', { class: 'hero-emblem' }, logoEl(item, 'h-logo xl')),
    live ? h('span', { class: 'live-badge hero-live' }, 'Live') : null,
    h('div', { class: 'hero-body' },
      tags,
      h('h1', {}, now ? now.t : displayName(item)),
      h('p', {}, desc),
      meta,
      now ? h('div', { class: 'bar hero-bar' }, h('i', { style: `width:${progressOf(now)}%` })) : null,
      h('div', { class: 'hero-actions' },
        h('button', { class: 'primary', onclick: () => (playing && document.body.dataset.playing ? setView('watch') : play(idx)) }, icon('play'), playing && document.body.dataset.playing ? 'Back to it' : live ? 'Watch live' : 'Play'),
        h('button', { class: fav ? 'on' : '', onclick: () => { toggleFav(item); } }, icon(fav ? 'starFilled' : 'star'), fav ? 'Favourite' : 'Add to favourites'),
        h('button', { onclick: () => setView('browse') }, icon('list'), 'Open list'))),
  );
  if (picks.length > 1) {
    hero.append(h('div', { class: 'hero-dots' }, picks.map((_, i) =>
      h('button', { class: i === heroPick ? 'on' : '', 'aria-label': `Featured ${i + 1}`, onclick: () => { heroPick = i; renderHome(); } }))));
  }
  return hero;
}

function toggleFav(item) {
  const key = keyOf(item);
  if (state.favorites.has(key)) state.favorites.delete(key); else state.favorites.add(key);
  saveFavorites();
  if (key === state.playingKey) updateFavButton();
  rerenderList();
  renderHome();
}

const CAT_ICONS = [[/news|noticias|notícias/i, 'guide'], [/sport|deport|esport|futbol|football|soccer/i, 'pulse'], [/movie|film|cine|pel[ií]cula/i, 'film'],
  [/kid|child|infantil|cartoon|anim/i, 'star'], [/doc|nature|science|history|learn/i, 'book'], [/music|m[uú]sica|radio/i, 'layers'], [/series|show|entertain/i, 'tv']];
const catIcon = (name) => (CAT_ICONS.find(([re]) => re.test(name)) || [null, 'list'])[1];

function renderCategories() {
  const box = h('section', { class: 'cats' });
  const counts = new Map();
  for (const it of (state.current && state.current.items) || []) if (it.group) counts.set(it.group, (counts.get(it.group) || 0) + 1);
  const groups = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (groups.length >= 2) {
    box.append(h('div', { class: 'hd' }, h('h2', {}, 'Categories'),
      h('button', { class: 'link', onclick: () => setView('browse') }, 'View all')));
    box.append(h('div', { class: 'cat-grid' }, groups.map(([name, n]) =>
      h('button', { class: 'cat', style: artStyle(name), title: name, onclick: () => openGroup(name) },
        icon(catIcon(name), 'cat-ico'), h('span', { class: 'cat-name' }, name), h('small', {}, String(n))))));
    return box;
  }
  // No groups to show: shortcuts to the free sources instead.
  const tiles = [
    ['Free live channels', 'tv', () => setSection('tv').then(() => { setView('browse'); openBrowse('free'); })],
    ['Free shows', 'globe', () => setSection('tv').then(() => { setView('browse'); openBrowse('archive'); })],
    ['Free films', 'film', () => setSection('movies').then(() => { setView('browse'); openBrowse('archive'); })],
    ['Free documentaries', 'book', () => setSection('docs').then(() => { setView('browse'); openBrowse('archive'); })],
    ['Add a playlist', 'plus', () => $('addPlaylistBtn').click()],
    ['Add video files', 'download', () => $('dropInput').click()],
  ];
  box.append(h('div', { class: 'hd' }, h('h2', {}, 'Browse')));
  box.append(h('div', { class: 'cat-grid' }, tiles.map(([name, ic, fn]) =>
    h('button', { class: 'cat', style: artStyle(name), onclick: () => Promise.resolve(fn()).catch((err) => toast(err.message)) },
      icon(ic, 'cat-ico'), h('span', { class: 'cat-name' }, name)))));
  return box;
}

function openGroup(name) {
  const sel = $('groupFilter');
  if (![...sel.options].some((o) => o.value === name)) sel.append(h('option', { value: name }, name));
  sel.value = name;
  $('search').value = '';
  hooks.syncSearch();
  applyFilters();
  setView('browse');
}

function renderContinue() {
  const list = loadHistory().filter((e) => !finished(e) && state.playlists.some((p) => p.id === e.pl)).slice(0, 12);
  const cards = [];
  if (!list.length) return null;
  for (const e of list) {
    const idx = findIdx(e.key);
    const url = e.key.slice(e.key.indexOf('|') + 1);
    const still = !e.logo && (url.startsWith('torrent:') || isLocal(url));
    const now = e.live ? guideNow(idx) : null;
    const pct = e.live ? (now ? progressOf(now) : 0) : e.dur ? (e.pos / e.dur) * 100 : 0;
    const left = e.live ? (now ? now.t : 'Live channel') : e.pos ? clock(e.pos) : 'Not started';
    const right = e.live ? (now ? `${minsLeft(now)} min left` : ago(e.t)) : e.dur ? clock(e.dur) : ago(e.t);
    cards.push(h('li', { class: 'cw-card', style: artStyle(e.name), role: 'button', tabindex: '0', title: `Play ${e.name}`,
      onclick: () => playEntry(e).catch((err) => toast(err.message)),
      onkeydown: (ev) => { if (ev.key === 'Enter') playEntry(e).catch((err) => toast(err.message)); } },
      h('div', { class: 'cw-art' }, e.logo ? h('img', { src: e.logo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (ev) => ev.target.remove() }) : h('span', { class: 'cw-mono' }, initials(e.name)),
        still ? h('img', { class: 'still', src: stillUrl(url), alt: '', loading: 'lazy', onerror: (ev) => ev.target.remove() }) : null),
      h('div', { class: 'cw-tags' }, e.live ? h('span', { class: 'live-badge' }, 'Live') : null, h('span', { class: 'tag' }, e.group || e.plName)),
      h('button', { class: 'cw-x', title: 'Remove from Continue watching', 'aria-label': 'Remove', onclick: (ev) => { ev.stopPropagation(); forget(e.key); } }, icon('close')),
      h('div', { class: 'cw-body' },
        h('div', { class: 'cw-title' }, e.name),
        h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })),
        h('div', { class: 'cw-times' }, h('span', {}, left), h('span', {}, right)))));
  }
  return makeShelf('Continue watching', cards);
}

// TV channels with what's on now, as cards. Films get their own rows (renderLibrary).
function renderOnNow() {
  const items = (state.current && state.current.items) || [];
  if (!items.length || listMode() === 'media') return null;
  const favs = items.map((it, i) => (state.favorites.has(keyOf(it)) ? i : -1)).filter((i) => i >= 0);
  const withGuide = Object.keys(state.guide).map(Number).filter((i) => guideNow(i));
  let picks = [...favs.filter((i) => guideNow(i)), ...withGuide];
  if (!picks.length) picks = [...favs, ...items.map((_, i) => i)];
  picks = [...new Set(picks)].slice(0, 24);
  const cards = picks.map((i) => {
    const it = items[i];
    const now = guideNow(i);
    return h('li', { class: `now-card${keyOf(it) === state.playingKey ? ' playing' : ''}`, role: 'button', tabindex: '0', onclick: () => play(i),
      onkeydown: (ev) => { if (ev.key === 'Enter') play(i); } },
      h('div', { class: 'now-who' }, logoEl(it), h('span', {}, it.name)),
      h('b', {}, now ? now.t : it.group || 'Live'),
      now ? h('div', { class: 'bar' }, h('i', { style: `width:${progressOf(now)}%` })) : null,
      now ? h('small', {}, `${fmtTime(now.s)} – ${fmtTime(now.e)} · ${minsLeft(now)} min left`) : null);
  });
  return makeShelf(withGuide.length ? 'On now' : favs.length ? 'Favourites' : 'Channels', cards, () => setView('browse'), items.length);
}

setInterval(() => { if (listMode() === 'guide' && currentView() !== 'home') rerenderList(); if (currentView() === 'home') renderHome(); }, 60000);

// ------------------------------------------------------------------ top bar

function searchTarget() { return state.browsing === 'archive' ? $('archiveSearch') : $('search'); }

hooks.syncSearch = () => {
  const t = searchTarget();
  $('topSearch').placeholder = state.browsing === 'free' ? 'Search channels' : t.placeholder.replace(/\s*\(\s*\/\s*\)\s*$/, '');
  if (document.activeElement !== $('topSearch')) $('topSearch').value = t.value;
};
$('topSearch').addEventListener('input', () => {
  if (currentView() !== 'browse') setView('browse');
  if (state.browsing === 'free') closeArchive();
  const t = searchTarget();
  t.value = $('topSearch').value;
  t.dispatchEvent(new Event('input'));
});
$('topSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && state.browsing === 'archive') $('archiveSearch').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
});

$('miniOpen').addEventListener('click', () => setView('watch'));
$('miniClose').append(icon('close'));
$('miniClose').addEventListener('click', stopPlaying);

hooks.refresh = () => {
  if (currentView() === 'home') renderHome();
};

// ------------------------------------------------------------------ navigation

$('navHome').prepend(icon('layers'));
$('navHome').addEventListener('click', () => setView('home'));
for (const b of document.querySelectorAll('.rail-tabs button')) b.addEventListener('click', () => setView('browse'));
for (const id of ['playlistList', 'browseList']) {
  $(id).addEventListener('click', (e) => { if (e.target.closest('li')) setView('browse'); });
}

hooks.syncSearch();
setView('home');
