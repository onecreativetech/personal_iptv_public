'use strict';

// ------------------------------------------------------------------ state

const state = {
  playlists: [],
  current: null,        // full playlist object (with items)
  filtered: [],         // items after search/group/favorite filters
  rendered: 0,          // how many filtered items are in the DOM
  playingKey: null,     // `${playlistId}|${url}`
  favOnly: false,
  playableOnly: false,
  ffmpeg: false,        // server can convert incompatible streams
  checking: new Set(),  // entry indexes being checked right now
  favorites: new Set(JSON.parse(localStorage.getItem('ptv.favorites') || '[]')),
  guide: {},            // entry index -> { now, next } from the TV guide
  guideInfo: null,      // { source, matched, error, loadedAt }
  section: ['movies', 'docs'].includes(localStorage.getItem('ptv.section')) ? localStorage.getItem('ptv.section') : 'tv', // which tab
  guideShift: 0,        // how far the guide grid is moved from now, in ms
  torrents: {},         // infoHash -> download progress
  browsing: false,      // the Internet Archive browser is showing instead of a playlist
};

const PAGE = 120;
if (window.mpegts) mpegts.LoggingControl.applyConfig({ enableAll: false, enableError: false });
const START_TIMEOUT_MS = 20000;

const $ = (id) => document.getElementById(id);

// Filled in by home.js (the Home dashboard and the top search bar).
const hooks = { play() {}, embed() {}, stopped() {}, started() {}, remember() {}, refresh() {}, syncSearch() {}, view() {}, resumeAt: () => 0 };
const video = $('video');
const overlay = $('overlay');

// ------------------------------------------------------------------ icons
// Small monochrome line icons drawn with the current text colour.

const ICON_PATHS = {
  ok: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16.2 9.6"/>',
  warn: '<path d="M10.3 4.3a2 2 0 0 1 3.4 0l7.5 13a2 2 0 0 1-1.7 3H4.5a2 2 0 0 1-1.7-3z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>',
  bad: '<circle cx="12" cy="12" r="9"/><path d="M5.7 5.7l12.6 12.6"/>',
  offline: '<path d="M2 8.8a15 15 0 0 1 4.2-2.7"/><path d="M10.7 5.1A15 15 0 0 1 22 8.8"/><path d="M5 12.6a10 10 0 0 1 5.2-2.6"/><path d="M14.5 10.6a10 10 0 0 1 4.5 2"/><path d="M8.5 16.3a5 5 0 0 1 7 0"/><path d="M12 20h.01"/><path d="M3 3l18 18"/>',
  checking: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  starFilled: '<path fill="currentColor" d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  refresh: '<path d="M20 11A8 8 0 0 0 5.4 6.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 21v-5h-5"/>',
  guide: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4M7 14h4M7 17h7"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  prev: '<path d="M19 6v12l-9-6z"/><path d="M6 6v12"/>',
  next: '<path d="M5 6v12l9-6z"/><path d="M18 6v12"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  convert: '<path d="M4 7h13l-3-3"/><path d="M20 17H7l3 3"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.2a2.5 2.5 0 1 0 0 3.6"/><path d="M17 10.2a2.5 2.5 0 1 0 0 3.6"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  download: '<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 20h14"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/><path d="M9 8h7M9 11h5"/>',
  tv: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M8 2.5l4 3.5 4-3.5"/>',
  swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/>',
  magnet: '<path d="M6 4h4v8a2 2 0 0 0 4 0V4h4v8a6 6 0 0 1-12 0z"/><path d="M6 8h4M14 8h4"/>',
  dot: '<circle cx="12" cy="12" r="6" fill="currentColor"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17h.01"/>',
};

function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `ico ico-${name} ${cls}`.trim();
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`;
  return span;
}

// A button with an icon and a text label that can change.
function setButton(btn, iconName, label) {
  btn.innerHTML = '';
  if (iconName) btn.append(icon(iconName));
  if (label) {
    const l = document.createElement('span');
    l.className = 'label';
    l.textContent = label;
    btn.append(l);
  }
}

// Country flag (bundled SVGs) or a globe for multi-country regions.
function flagEl(code, cls = '') {
  if (!code) return null;
  if (code.startsWith('X-') || !VALID_CODES.has(code)) {
    const g = icon('globe', `flag-globe ${cls}`);
    g.title = regionLabel(code);
    return g;
  }
  const img = document.createElement('img');
  img.className = `flag ${cls}`.trim();
  img.src = `vendor/flags/${code.toLowerCase()}.svg`;
  img.alt = '';
  img.title = regionLabel(code);
  img.loading = 'lazy';
  img.onerror = () => img.replaceWith(icon('globe', `flag-globe ${cls}`));
  return img;
}

// ------------------------------------------------------------------ helpers

// The page is newer than the server process when the app was updated while it
// was running. Say how to fix that instead of a bare "Unknown endpoint".
const STALE_SERVER = 'The player is still running an older version in the background. Close its Terminal window (or Command Prompt on Windows) and open start.command (start.bat) again.';
function apiError(res, data) {
  if (res.status === 404 && data.error === 'Unknown endpoint') return new Error(STALE_SERVER);
  return new Error(data.error || `Request failed (${res.status})`);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res, data);
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, Math.max(3000, msg.length * 60));
}

function showOverlay(text) {
  overlay.classList.remove('clickable');
  overlay.textContent = text;
  overlay.hidden = !text;
}

function keyOf(item) {
  return `${item._pl || state.current.id}|${item.url}`;
}

// The playlist an entry really belongs to, and its position there. In
// "All sources" each entry is a copy that remembers where it came from.
function srcOf(item) {
  if (item._pl) return { id: item._pl, index: item._idx };
  return { id: state.current.id, index: state.current.items.indexOf(item) };
}

function saveFavorites() {
  localStorage.setItem('ptv.favorites', JSON.stringify([...state.favorites]));
}

function isLocal(url) {
  return url.startsWith('/') || /^file:\/\//i.test(url) || /^[a-zA-Z]:[\\/]/.test(url);
}

// ------------------------------------------------------------------ playlists

async function loadPlaylists(selectId) {
  state.playlists = await api('/api/playlists');
  let pick = null;
  const chosen = selectId && state.playlists.find((p) => p.id === selectId);
  if (chosen) { setSectionTabs(chosen.section); pick = chosen.id; }
  else {
    const mine = sectionPlaylists();
    const wanted = selectId === 'all' ? 'all'
      : localStorage.getItem(`ptv.lastPlaylist.${state.section}`) || localStorage.getItem('ptv.lastPlaylist');
    // With two or more sources, "All sources" is the default view.
    if (mine.length > 1 && (wanted === 'all' || !mine.some((p) => p.id === wanted))) pick = 'all';
    else pick = (mine.find((p) => p.id === wanted) || mine[0] || {}).id || null;
  }
  renderPlaylists();
  if (pick && !(state.browsing && !selectId)) await selectPlaylist(pick);
  else if (!pick && !state.browsing) {
    state.current = null;
    setGuideLayout(false);
    applyFilters();
    openBrowse();
  }
}

// ------------------------------------------------------------------ TV / Movies tabs

function sectionPlaylists() {
  return state.playlists.filter((p) => (p.section || 'tv') === state.section);
}

const SECTION_TEXT = {
  tv: { heading: 'TV sources', search: "Search channels or what's on  ( / )", label: 'TV' },
  movies: { heading: 'Movie sources', search: 'Search titles  ( / )', label: 'Movies' },
  docs: { heading: 'Documentary sources', search: 'Search titles  ( / )', label: 'Docs' },
};

function setSectionTabs(section) {
  state.section = SECTION_TEXT[section] ? section : 'tv';
  localStorage.setItem('ptv.section', state.section);
  for (const b of document.querySelectorAll('.rail-tabs button')) b.setAttribute('aria-selected', String(b.dataset.section === state.section));
  $('playlistsHeading').textContent = SECTION_TEXT[state.section].heading;
  updateSearchPlaceholder();
}

// The search box says what it searches: every source, or just the one picked.
function updateSearchPlaceholder() {
  const cur = state.current && (state.current.section || 'tv') === state.section ? state.current : null;
  $('search').placeholder = !cur ? SECTION_TEXT[state.section].search
    : cur.all ? `Search all ${cur.sources.length} sources  ( / )`
    : `Search ${cur.name}  ( / )`;
  hooks.syncSearch();
}

async function setSection(section) {
  if (section === state.section && !state.browsing) return;
  closeArchive();
  setSectionTabs(section);
  await loadPlaylists();
}

const TAB_ICONS = { tv: 'tv', movies: 'film', docs: 'book' };
for (const b of document.querySelectorAll('.rail-tabs button')) {
  const label = b.textContent;
  b.textContent = '';
  b.append(icon(TAB_ICONS[b.dataset.section], 'tab-ico'));
  const l = document.createElement('span');
  l.textContent = label;
  b.append(l);
  b.addEventListener('click', () => setSection(b.dataset.section).catch((err) => toast(err.message)));
}
setSectionTabs(state.section);

// The free sources of each tab. TV has live channels and on-demand shows.
function openBrowse(which = 'archive') {
  if (which === 'free') openFreeChannels();
  else openArchive();
}

// Small menu to move a playlist to another tab.
function moveSection(pl, anchor) {
  document.querySelector('.move-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'move-menu';
  const head = document.createElement('div');
  head.className = 'move-head';
  head.textContent = 'Move to';
  menu.append(head);
  for (const sec of Object.keys(SECTION_TEXT)) {
    if (sec === (pl.section || 'tv')) continue;
    const b = document.createElement('button');
    b.textContent = SECTION_TEXT[sec].label;
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      menu.remove();
      try {
        await api(`/api/playlists/${pl.id}`, { method: 'PATCH', body: { section: sec } });
        toast(`Moved “${pl.name}” to ${SECTION_TEXT[sec].label}`);
        if (state.current && state.current.id === pl.id) state.current = null;
        await loadPlaylists();
      } catch (err) { toast(err.message); }
    });
    menu.append(b);
  }
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, r.right - 140)}px`;
  document.body.append(menu);
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
}

// Drag a playlist up or down the rail to reorder it within its tab.
let draggingId = null;
function makeReorderable(li, id) {
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    draggingId = id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-ptv-playlist', id);
    requestAnimationFrame(() => li.classList.add('dragging'));
  });
  li.addEventListener('dragend', () => {
    draggingId = null;
    li.classList.remove('dragging');
    for (const el of $('playlistList').querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  });
  li.addEventListener('dragover', (e) => {
    if (!draggingId || draggingId === id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = li.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', async (e) => {
    if (!draggingId || draggingId === id) return;
    e.preventDefault();
    const after = li.classList.contains('drop-after');
    li.classList.remove('drop-before', 'drop-after');
    const ids = sectionPlaylists().map((p) => p.id).filter((x) => x !== draggingId);
    ids.splice(ids.indexOf(id) + (after ? 1 : 0), 0, draggingId);
    try {
      state.playlists = await api('/api/playlists/order', { method: 'PUT', body: { ids } });
      renderPlaylists();
    } catch (err) { toast(err.message); }
  });
}

function renderPlaylists() {
  const list = $('playlistList');
  list.innerHTML = '';
  const mine = sectionPlaylists();
  const movies = state.section !== 'tv';
  $('noPlaylists').hidden = mine.length > 0;
  $('noPlaylists').textContent = {
    tv: 'No TV playlists yet. Add free channels above, an M3U file or URL, or log in to an Xtream provider.',
    movies: 'No movie playlists yet. Play a free film above, log in to an Xtream provider for its movies, add a torrent, or drop video files below.',
    docs: 'No documentary playlists yet. Play a free documentary above, or move a playlist here with its swap button.',
  }[state.section];

  const browse = $('browseList');
  browse.hidden = false;
  browse.innerHTML = '';
  const BROWSE = {
    tv: [
      { which: 'free', icon: 'tv', label: 'Free live channels', title: 'Free live channels published by services and broadcasters' },
      { which: 'archive', icon: 'globe', label: 'Free shows', title: 'Free shows from official channels, broadcasters and archives. Search them all or pick one.' },
    ],
    movies: [{ which: 'archive', icon: 'globe', label: 'Free films', title: 'Free films from studios, open-movie projects and public archives. Search them all or pick one.' }],
    docs: [{ which: 'archive', icon: 'globe', label: 'Free documentaries', title: 'Free documentaries from broadcasters, official channels and archives. Search them all or pick one.' }],
  }[state.section];
  if (mine.length > 1) {
    const li = document.createElement('li');
    li.className = 'all-sources';
    if (!state.browsing && state.current && state.current.all) li.classList.add('selected');
    const name = document.createElement('span');
    name.className = 'pl-name';
    name.append(icon('layers', 'pl-ico'), document.createTextNode('All sources'));
    const count = document.createElement('span');
    count.className = 'pl-count';
    count.textContent = mine.reduce((n, p) => n + (p.count || 0), 0);
    li.title = 'Browse and search every source in this tab at once';
    li.append(name, count);
    li.addEventListener('click', () => selectPlaylist('all').catch((err) => toast(err.message)));
    browse.append(li);
  }
  for (const b of BROWSE) {
    const li = document.createElement('li');
    if (state.browsing === b.which) li.classList.add('selected');
    const name = document.createElement('span');
    name.className = 'pl-name';
    name.append(icon(b.icon, 'pl-ico'), document.createTextNode(b.label));
    li.title = b.title;
    li.append(name);
    li.addEventListener('click', () => openBrowse(b.which));
    browse.append(li);
  }

  for (const pl of mine) {
    const li = document.createElement('li');
    li.dataset.id = pl.id;
    if (!state.browsing && state.current && state.current.id === pl.id) li.classList.add('selected');
    li.title = pl.source || 'Uploaded playlist';

    const name = document.createElement('span');
    name.className = 'pl-name';
    name.textContent = pl.name;
    name.prepend(icon(pl.torrent ? 'magnet' : pl.archive ? 'film' : pl.id === 'dropped-videos' ? 'download'
      : (pl.section || 'tv') === 'tv' ? 'tv' : 'list', 'pl-ico'));
    const count = document.createElement('span');
    count.className = 'pl-count';
    count.textContent = pl.count;

    const actions = document.createElement('span');
    actions.className = 'pl-actions';
    const mk = (iconName, title, fn) => {
      const b = document.createElement('button');
      b.append(icon(iconName));
      b.setAttribute('aria-label', title);
      b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
      return b;
    };
    if (pl.source || pl.xtream) actions.append(mk('refresh', pl.xtream ? 'Reload from provider' : 'Refresh from source', () => refreshPlaylist(pl)));
    if (!movies) actions.append(mk('guide', pl.epgUrl ? 'TV guide link (set)' : 'Add a TV guide link', () => setGuideUrl(pl)));
    actions.append(mk('swap', 'Move to another tab', (btn) => moveSection(pl, btn)));
    actions.append(mk('edit', 'Rename', () => renamePlaylist(pl)));
    actions.append(mk('close', 'Remove', () => deletePlaylist(pl)));

    li.append(name, count, actions);
    if (pl.torrent) paintRailBar(li.appendChild(downloadBar(pl.torrent.infoHash)));
    li.addEventListener('click', () => selectPlaylist(pl.id));
    makeReorderable(li, pl.id);
    list.append(li);
  }
  renderGroupRail();
  updateDownloads();
}

// TV categories, listed under the open source in the rail.
function renderGroupRail() {
  for (const el of document.querySelectorAll('.group-rail')) el.remove();
  if (state.browsing || !state.current || listMode() === 'media') return;
  const counts = groupCounts();
  if (counts.length < 2) return;
  const row = document.createElement('li');
  row.className = 'group-rail';
  const ul = document.createElement('ul');
  const active = $('groupFilter').value;
  for (const [name, n] of [['', state.current.items.length], ...counts]) {
    const li = document.createElement('li');
    if (name === active) li.className = 'on';
    const l = document.createElement('span');
    l.textContent = name || 'All channels';
    l.title = l.textContent;
    const c = document.createElement('small');
    c.textContent = n;
    li.append(l, c);
    li.addEventListener('click', () => pickGroup(name));
    ul.append(li);
  }
  row.append(ul);
  const at = state.current.all ? $('browseList').querySelector('.all-sources') : $('playlistList').querySelector(`[data-id="${CSS.escape(state.current.id)}"]`);
  if (at) at.after(row);
}

function groupCounts() {
  const region = $('regionFilter').value;
  const counts = new Map();
  for (const it of state.current ? state.current.items : []) {
    if (it.group && (!region || (region === '-' ? !it.region : it.region === region))) counts.set(it.group, (counts.get(it.group) || 0) + 1);
  }
  return [...counts].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
}

function pickGroup(name) {
  $('groupFilter').value = name;
  applyFilters();
}

// The same categories as chips above films and shows.
function renderChips() {
  const box = $('groupChips');
  const counts = state.current && listMode() === 'media' ? groupCounts() : [];
  box.hidden = counts.length < 2;
  const scroll = box.scrollLeft;
  box.innerHTML = '';
  if (box.hidden) return;
  for (const name of ['', ...counts.map((c) => c[0])]) {
    const b = document.createElement('button');
    b.textContent = name || 'All';
    b.setAttribute('aria-pressed', String($('groupFilter').value === name));
    b.addEventListener('click', () => pickGroup(name));
    box.append(b);
  }
  box.scrollLeft = scroll;
}

// Every source in the current tab joined into one list. Entries are copies
// that remember their playlist (_pl), its name and their position there.
async function loadAllSources() {
  const section = state.section;
  const full = (await Promise.all(sectionPlaylists().map((p) => api(`/api/playlists/${p.id}`).catch(() => null)))).filter(Boolean);
  const items = [];
  const health = {};
  const offsets = {};
  for (const pl of full) {
    offsets[pl.id] = items.length;
    pl.items.forEach((it, i) => items.push({ ...it, _pl: pl.id, _plName: pl.name, _idx: i }));
    Object.assign(health, pl.health || {});
  }
  const sources = full.map((p) => ({ id: p.id, name: p.name, epgUrl: p.epgUrl || '' }));
  return { id: 'all', all: true, name: 'All sources', section, items, health, offsets, sources,
    epgUrl: sources.some((s) => s.epgUrl) ? 'several' : '' };
}

let selectRun = 0;
async function selectPlaylist(id) {
  closeArchive();
  const run = ++selectRun;
  const pl = id === 'all' ? await loadAllSources() : await api(`/api/playlists/${id}`);
  if (run !== selectRun) return; // another source was picked while this one loaded
  state.current = pl;
  if (!pl.all && pl.section && pl.section !== state.section) setSectionTabs(pl.section);
  localStorage.setItem(`ptv.lastPlaylist.${state.section}`, id);
  annotateRegions(state.current);
  state.guide = {};
  state.guideInfo = null;
  setGuideLayout(false);
  if (!pl.all) localStorage.setItem('ptv.lastPlaylist', id);
  if (pl.torrent) api('/api/torrents/open', { method: 'POST', body: { hash: pl.torrent.infoHash } }).catch(() => {});
  updateSearchPlaceholder();
  renderPlaylists();
  renderRegions();
  renderGroups();
  checkRun++;
  state.checking.clear();
  setButton($('checkBtn'), 'pulse', 'Check streams');
  applyFilters();
  updateHealthStatus();
  fetchGuide();
  hooks.refresh();
}

// ------------------------------------------------------------------ TV guide

let guideTimer;
async function fetchGuide(reload = false) {
  clearTimeout(guideTimer);
  const pl = state.current;
  if (!pl || !pl.epgUrl) { updateGuideStatus(); return; }
  if (!state.guideInfo) { state.guideInfo = { loading: true }; updateGuideStatus(); }
  try {
    const g = pl.all ? await allGuides(pl, reload) : await api(`/api/playlists/${pl.id}/guide${reload ? '?reload=1' : ''}`);
    if (!state.current || state.current.id !== pl.id) return;
    state.guide = g.entries || {};
    state.guideInfo = g;
    setGuideLayout(Object.keys(state.guide).length > 0);
    rerenderList();
    updateNowPlayingGuide();
    hooks.refresh();
  } catch (err) {
    state.guideInfo = { error: err.message };
  }
  updateGuideStatus();
  guideTimer = setTimeout(fetchGuide, 60000); // programmes change; refresh "now" every minute
}

// Guides of every source that has one, renumbered to the joined list.
async function allGuides(pl, reload) {
  const entries = {};
  let matched = 0;
  const errors = [];
  await Promise.all(pl.sources.filter((s) => s.epgUrl).map(async (s) => {
    try {
      const g = await api(`/api/playlists/${s.id}/guide${reload ? '?reload=1' : ''}`);
      for (const [i, v] of Object.entries(g.entries || {})) entries[pl.offsets[s.id] + Number(i)] = v;
      matched += g.matched || 0;
      if (g.error) errors.push(`${s.name}: ${g.error}`);
    } catch (err) { errors.push(`${s.name}: ${err.message}`); }
  }));
  return { entries, matched, error: errors.join('; ') };
}

function updateGuideStatus() {
  const el = $('guideStatus');
  const info = state.guideInfo;
  if (!state.current || !state.current.epgUrl) {
    const live = state.current && listMode() !== 'media' && !state.current.all && state.current.id !== 'dropped-videos' && !state.current.torrent && !(state.current.xtream && state.current.xtream.kind !== 'live');
    el.textContent = live ? 'No TV guide. Add one with the calendar button on the playlist.' : '';
  } else if (!info || info.loading) {
    el.textContent = 'Loading TV guide…';
  } else if (info.error && !info.matched) {
    el.textContent = `TV guide: ${info.error}`;
  } else {
    el.textContent = `TV guide: ${info.matched} channel${info.matched === 1 ? '' : 's'} matched`;
  }
}

function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// The guide grid: channels down the side, three hours across the top.
const GUIDE_SLOT = 30 * 60000;
const GUIDE_SPAN = 6 * GUIDE_SLOT;
const guideStart = () => Math.floor((Date.now() + state.guideShift - GUIDE_SLOT / 2) / GUIDE_SLOT) * GUIDE_SLOT;
const guidePos = (t) => Math.min(100, Math.max(0, ((t - guideStart()) / GUIDE_SPAN) * 100));

function guideTrack(index) {
  const track = document.createElement('div');
  track.className = 'track';
  const g = state.guide[index];
  const list = g ? g.list || [g.now, g.next].filter(Boolean) : [];
  const playing = keyOf(state.current.items[index]) === state.playingKey;
  for (const p of list) {
    const l = guidePos(p.s), r = guidePos(p.e);
    if (r - l < 0.4) continue;
    const now = p.s <= Date.now() && p.e > Date.now();
    const slot = document.createElement('div');
    slot.className = `slot-p${now ? ' now' : p.e <= Date.now() ? ' past' : ''}${now && playing ? ' sel' : ''}`;
    slot.style.cssText = `left:${l}%;width:calc(${r - l}% - 4px)`;
    slot.title = [p.t || 'Untitled', `${fmtTime(p.s)} – ${fmtTime(p.e)}`, now && g.now ? g.now.d : ''].filter(Boolean).join('\n');
    const t = document.createElement('b');
    t.textContent = p.t || 'Untitled';
    const time = document.createElement('span');
    time.textContent = `${fmtTime(p.s)} – ${fmtTime(p.e)}${now ? ` · ${Math.max(0, Math.round((p.e - Date.now()) / 60000))} min left` : ''}`;
    slot.append(t, time);
    track.append(slot);
  }
  if (!track.childNodes.length) {
    track.classList.add('empty');
    track.textContent = 'No programme info';
  }
  return track;
}

function renderGuideHead() {
  const head = $('listHead');
  head.hidden = listMode() !== 'guide' || !state.filtered.length;
  $('channelList').style.setProperty('--now', guidePos(Date.now()));
  const at = Date.now() - guideStart();
  $('channelList').classList.toggle('no-now', at < 0 || at > GUIDE_SPAN);
  if (head.hidden) return;
  head.innerHTML = '';
  const who = document.createElement('div');
  who.className = 'guide-nav';
  const day = document.createElement('span');
  day.textContent = new Date(guideStart()).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
  const nav = (label, title, shift, off) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.disabled = off;
    b.addEventListener('click', () => { state.guideShift = shift; rerenderList(); });
    return b;
  };
  who.append(day,
    nav('‹', 'Earlier', Math.max(0, state.guideShift - 3 * GUIDE_SLOT), state.guideShift <= 0),
    nav('Now', 'Back to now', 0, state.guideShift === 0),
    nav('›', 'Later', state.guideShift + 3 * GUIDE_SLOT, state.guideShift >= 9 * GUIDE_SLOT));
  const times = document.createElement('div');
  times.className = 'guide-times';
  for (let k = 0; k < GUIDE_SPAN / GUIDE_SLOT; k++) {
    const t = document.createElement('span');
    t.textContent = fmtTime(guideStart() + k * GUIDE_SLOT);
    times.append(t);
  }
  head.append(who, times);
}

function setGuideLayout(on) {
  state.hasGuide = on;
  if (!on) state.guideShift = 0;
}

// How the open list is laid out: TV as a guide grid (or channel tiles when it
// has no guide), films and shows as pictures.
function listMode() {
  if (state.section !== 'tv' || (state.current && state.current.archive)) return 'media';
  return state.hasGuide ? 'guide' : 'tiles';
}

function rerenderList() {
  const box = $('layout');
  const scroll = box.scrollTop;
  const rendered = state.rendered;
  applyFilters();
  while (state.rendered < rendered && state.rendered < state.units.length) renderMore();
  box.scrollTop = scroll;
}

function updateNowPlayingGuide() {
  const box = $('npGuide');
  const idx = currentIndex();
  const g = idx >= 0 ? state.guide[idx] : null;
  const streamTitle = state.streamTitle;
  if (!g && !streamTitle) { box.hidden = true; return; }
  box.hidden = false;
  const nowEl = $('npNow');
  const nextEl = $('npNext');
  const src = $('npSource');
  src.innerHTML = '';
  if (g && g.now) src.textContent = ''; // the title and times say it
  else if (streamTitle) src.append(icon('pulse'), document.createTextNode('On now · from the stream'));
  else src.append(icon('guide'), document.createTextNode('Up next · TV guide'));
  const streamEl = $('npStream');
  streamEl.hidden = !(streamTitle && g && g.now && streamTitle !== g.now.t);
  streamEl.textContent = streamEl.hidden ? '' : `Stream says: ${streamTitle}`;
  if (!g || !g.now) {
    nowEl.innerHTML = '';
    if (streamTitle && (!g || !g.now)) {
      const label = document.createElement('div');
      label.className = 'np-guide-title';
      label.textContent = streamTitle;
      nowEl.append(label);
    }
    nextEl.textContent = g && g.next ? `Next at ${fmtTime(g.next.s)}: ${g.next.t}` : '';
    return;
  }
  if (g.now) {
    const pct = Math.min(100, Math.max(0, ((Date.now() - g.now.s) / (g.now.e - g.now.s)) * 100));
    nowEl.innerHTML = '';
    const label = document.createElement('div');
    label.className = 'np-guide-title';
    label.textContent = g.now.t;
    const time = document.createElement('div');
    time.className = 'np-guide-time';
    const left = Math.max(0, Math.round((g.now.e - Date.now()) / 60000));
    time.textContent = `${fmtTime(g.now.s)} – ${fmtTime(g.now.e)} · ${left} min left`;
    const bar = document.createElement('div');
    bar.className = 'np-guide-bar';
    bar.innerHTML = '<span></span>';
    bar.firstChild.style.width = pct + '%';
    nowEl.append(label, time, bar);
    if (g.now.d) {
      const d = document.createElement('p');
      d.className = 'np-guide-desc';
      d.textContent = g.now.d;
      nowEl.append(d);
    }
  } else {
    nowEl.textContent = '';
  }
  nextEl.textContent = g.next ? `Next at ${fmtTime(g.next.s)}: ${g.next.t}` : '';
}

async function setGuideUrl(pl) {
  const value = prompt('TV guide (XMLTV) link or file path for this playlist. It can be .xml or .xml.gz. Leave empty to remove.', pl.epgUrl || '');
  if (value === null) return;
  await api(`/api/playlists/${pl.id}`, { method: 'PATCH', body: { epgUrl: value.trim() } });
  await loadPlaylists(state.current && state.current.all ? 'all' : pl.id);
}

async function refreshPlaylist(pl) {
  toast(`Refreshing ${pl.name}…`);
  try {
    const updated = await api(`/api/playlists/${pl.id}/refresh`, { method: 'POST' });
    toast(`${updated.name}: ${updated.count} entries`);
    await loadPlaylists(state.current && state.current.all ? 'all' : pl.id);
  } catch (err) {
    toast(err.message);
  }
}

async function renamePlaylist(pl) {
  const name = prompt('New name for this playlist', pl.name);
  if (!name || !name.trim()) return;
  await api(`/api/playlists/${pl.id}`, { method: 'PATCH', body: { name } });
  await loadPlaylists(state.current ? state.current.id : pl.id);
}

async function deletePlaylist(pl) {
  if (!confirm(`Remove “${pl.name}” from the player?`)) return;
  await api(`/api/playlists/${pl.id}`, { method: 'DELETE' });
  if (state.current && state.current.id === pl.id) {
    state.current = null;
    localStorage.removeItem('ptv.lastPlaylist');
    localStorage.removeItem(`ptv.lastPlaylist.${state.section}`);
  }
  await loadPlaylists();
}

// ------------------------------------------------------------------ channel list

// ------------------------------------------------------------------ country / region detection
// Uses, in order: the tvg-country attribute, prefixes like "UK:", "|FR|", "[US]"
// on the channel name or group, groups named after a country ("Germany",
// "USA Sports"), and tvg-id endings like "cnn.us".

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const REGION_NAME_TO_CODE = new Map();
// Retired or non-country codes that would shadow real ones (East Germany, Metropolitan France…).
const RETIRED_CODES = new Set(['DD', 'FX', 'YU', 'CS', 'SU', 'ZR', 'TP', 'BU', 'NT', 'QO', 'EU', 'EZ', 'UN', 'ZZ', 'AN', 'XA', 'XB']);
const VALID_CODES = new Set();
for (let a = 65; a <= 90; a++) {
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    let name;
    try { name = regionNames.of(code); } catch { continue; }
    if (!name || name === code || /unknown/i.test(name) || RETIRED_CODES.has(code)) continue;
    VALID_CODES.add(code);
    // First code wins, so "France" maps to FR rather than the old FX code.
    if (!REGION_NAME_TO_CODE.has(name.toLowerCase())) REGION_NAME_TO_CODE.set(name.toLowerCase(), code);
  }
}
// Common IPTV spellings and multi-country regions.
const REGION_ALIASES = {
  UK: 'GB', USA: 'US', UAE: 'AE', KSA: 'SA', CAN: 'CA', GER: 'DE', DEU: 'DE', FRA: 'FR', ESP: 'ES', ITA: 'IT',
  POR: 'PT', NED: 'NL', HOL: 'NL', SWE: 'SE', NOR: 'NO', DEN: 'DK', FIN: 'FI', POL: 'PL', TUR: 'TR', GRE: 'GR',
  RUS: 'RU', UKR: 'UA', IND: 'IN', PAK: 'PK', BRA: 'BR', MEX: 'MX', ARG: 'AR', AUS: 'AU', NZL: 'NZ', IRL: 'IE',
  BEL: 'BE', SUI: 'CH', AUT: 'AT', ROM: 'RO', ROU: 'RO', BUL: 'BG', ALB: 'AL', CRO: 'HR', SRB: 'RS', HUN: 'HU',
  CZE: 'CZ', SVK: 'SK', SLO: 'SI', JPN: 'JP', KOR: 'KR', CHN: 'CN', PHI: 'PH', IRN: 'IR', ISR: 'IL', EGY: 'EG',
  MAR: 'MA', ALG: 'DZ', TUN: 'TN', NGA: 'NG', RSA: 'ZA', SA: 'SA', GB: 'GB',
  ARAB: 'X-ARAB', ARABIC: 'X-ARAB', AR: 'X-ARAB', LAT: 'X-LATAM', LATAM: 'X-LATAM', LATINO: 'X-LATAM', LATIN: 'X-LATAM',
  EXYU: 'X-EXYU', 'EX-YU': 'X-EXYU', YU: 'X-EXYU', AFR: 'X-AFRICA', AFRICA: 'X-AFRICA', ASIA: 'X-ASIA',
  EU: 'X-EUROPE', EUR: 'X-EUROPE', EUROPE: 'X-EUROPE', INT: 'X-INTL', INTL: 'X-INTL', WORLD: 'X-INTL',
  CARIB: 'X-CARIB', CARIBBEAN: 'X-CARIB', KURD: 'X-KURD', KURDISH: 'X-KURD',
};
const PSEUDO_REGIONS = {
  'X-ARAB': 'Arabic', 'X-LATAM': 'Latin America', 'X-EXYU': 'Ex-Yugoslavia', 'X-AFRICA': 'Africa',
  'X-ASIA': 'Asia', 'X-EUROPE': 'Europe', 'X-INTL': 'International', 'X-CARIB': 'Caribbean', 'X-KURD': 'Kurdish',
};
// Two-letter codes that collide with common IPTV words.
const NOT_REGIONS = new Set(['TV', 'FM', 'AM', 'HD', 'SD', 'VIP', 'PPV', 'VOD', 'NEW', 'ALL', 'TOP', 'MY', 'IT_']);
for (const [name, code] of Object.entries({ 'usa': 'US', 'uk': 'GB', 'england': 'GB', 'scotland': 'GB', 'wales': 'GB', 'great britain': 'GB',
  'holland': 'NL', 'turkey': 'TR', 'turkiye': 'TR', 'türkiye': 'TR', 'czech republic': 'CZ', 'korea': 'KR', 'south korea': 'KR', 'russia': 'RU', 'iran': 'IR',
  'vietnam': 'VN', 'ivory coast': 'CI', 'bosnia': 'BA', 'macedonia': 'MK', 'emirates': 'AE', 'arabic': 'X-ARAB', 'arab': 'X-ARAB',
  'latin america': 'X-LATAM', 'latino': 'X-LATAM', 'ex-yu': 'X-EXYU', 'ex yu': 'X-EXYU', 'africa': 'X-AFRICA', 'asia': 'X-ASIA',
  'europe': 'X-EUROPE', 'international': 'X-INTL', 'caribbean': 'X-CARIB', 'kurdish': 'X-KURD' })) {
  REGION_NAME_TO_CODE.set(name, code);
}

function regionLabel(code) {
  return PSEUDO_REGIONS[code] || (VALID_CODES.has(code) ? regionNames.of(code) : code);
}

function codeFromToken(token) {
  const t = token.toUpperCase().replace(/[^A-Z-]/g, '');
  if (!t || NOT_REGIONS.has(t)) return null;
  if (REGION_ALIASES[t]) return REGION_ALIASES[t];
  if (t.length === 2 && VALID_CODES.has(t)) return t;
  return null;
}

const PREFIX_RE = /^\s*(?:[\[|(]\s*)?([A-Za-z]{2,7}(?:-[A-Za-z]{2})?)\s*(?:[\]|):▎•»\-–—]|\s\|)/;

function detectRegion(item) {
  // 1. tvg-country (may list several, e.g. "US;CA"; use the first)
  if (item.country) {
    const c = codeFromToken(item.country.split(/[;,|\s]/)[0]);
    if (c) return c;
  }
  // 2. "UK: BBC One", "|FR| TF1", "[US] CNN", "DE - Sport"
  for (const text of [item.name, item.group]) {
    const m = PREFIX_RE.exec(text || '');
    if (m && m[1] === m[1].toUpperCase()) { // "UK:" yes, "Sky -" no
      const c = codeFromToken(m[1]);
      if (c) return c;
    }
  }
  // 3. Groups named after a country: "Germany", "USA Sports", "News (France)"
  const group = (item.group || '').toLowerCase().replace(/[^\p{L}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (group) {
    if (REGION_NAME_TO_CODE.has(group)) return REGION_NAME_TO_CODE.get(group);
    const words = group.split(' ');
    for (let n = Math.min(3, words.length); n >= 1; n--) {
      for (let i = 0; i + n <= words.length; i++) {
        const phrase = words.slice(i, i + n).join(' ');
        if (REGION_NAME_TO_CODE.has(phrase) && (n > 1 || phrase.length > 3 || ['usa', 'uk'].includes(phrase))) return REGION_NAME_TO_CODE.get(phrase);
      }
    }
    // 2- or 3-letter tokens in the group like "UK Sports" or "Sports US"
    for (const w of words) {
      if (w.length >= 2 && w.length <= 3 && w === w.toLowerCase()) {
        const orig = (item.group.match(new RegExp(`\\b${w}\\b`, 'i')) || [''])[0];
        if (orig && orig === orig.toUpperCase()) {
          const c = codeFromToken(orig);
          if (c) return c;
        }
      }
    }
  }
  // 4. tvg-id like "CNN.us" or "bbcone.uk"
  const id = /\.([a-z]{2})(?:@[\w-]+)?$/i.exec(item.tvgId || '');
  if (id) {
    const c = codeFromToken(id[1]);
    if (c) return c;
  }
  return '';
}

function annotateRegions(pl) {
  for (const it of pl.items) it.region = detectRegion(it);
}

function renderRegions() {
  const sel = $('regionFilter');
  const counts = new Map();
  for (const it of state.current ? state.current.items : []) if (it.region) counts.set(it.region, (counts.get(it.region) || 0) + 1);
  const wanted = localStorage.getItem('ptv.region') || '';
  sel.innerHTML = '<option value="">All countries</option>';
  const entries = [...counts].map(([code, n]) => [code, regionLabel(code), n]).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [code, label, n] of entries) {
    const o = document.createElement('option');
    o.value = code;
    o.textContent = `${label} (${n})`;
    sel.append(o);
  }
  const unknown = state.current ? state.current.items.filter((it) => !it.region).length : 0;
  if (entries.length && unknown) {
    const o = document.createElement('option');
    o.value = '-';
    o.textContent = `Unknown (${unknown})`;
    sel.append(o);
  }
  sel.value = [...sel.options].some((o) => o.value === wanted) ? wanted : '';
  // Hide the filter when nothing in the playlist hints at a country.
  $('regionRow').hidden = entries.length === 0;
  renderRegionPicker();
}

// Custom country picker with flags; the hidden <select> keeps the value.
function renderRegionPicker() {
  const sel = $('regionFilter');
  const opt = sel.options[sel.selectedIndex];
  const btn = $('regionBtn');
  btn.innerHTML = '';
  const code = sel.value;
  btn.append(code && code !== '-' ? flagEl(code) : icon(code === '-' ? 'question' : 'globe'));
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = opt ? opt.textContent : 'All countries';
  btn.append(label, icon('chevron', 'chev'));
}

function fillRegionList(filter = '') {
  const list = $('regionList');
  list.innerHTML = '';
  const q = filter.trim().toLowerCase();
  const sel = $('regionFilter');
  for (const o of sel.options) {
    if (q && !o.textContent.toLowerCase().includes(q)) continue;
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.dataset.value = o.value;
    if (o.value === sel.value) li.classList.add('selected');
    li.append(o.value && o.value !== '-' ? flagEl(o.value) : icon(o.value === '-' ? 'question' : 'globe'));
    const m = /^(.*) \((\d+)\)$/.exec(o.textContent);
    const name = document.createElement('span');
    name.className = 'label';
    name.textContent = m ? m[1] : o.textContent;
    li.append(name);
    if (m) {
      const n = document.createElement('span');
      n.className = 'count';
      n.textContent = m[2];
      li.append(n);
    }
    li.addEventListener('click', () => pickRegion(o.value));
    list.append(li);
  }
}

function openRegionPanel(open) {
  const panel = $('regionPanel');
  panel.hidden = !open;
  $('regionBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    $('regionSearch').value = '';
    fillRegionList();
    $('regionSearch').focus();
    const sel = $('regionList').querySelector('.selected');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }
}

function pickRegion(value) {
  $('regionFilter').value = value;
  $('regionFilter').dispatchEvent(new Event('change'));
  openRegionPanel(false);
}

function renderGroups() {
  const sel = $('groupFilter');
  const keep = sel.value;
  const region = $('regionFilter').value;
  const groups = new Set();
  for (const it of state.current ? state.current.items : []) {
    if (it.group && (!region || (region === '-' ? !it.region : it.region === region))) groups.add(it.group);
  }
  sel.innerHTML = '<option value="">All groups</option>';
  for (const g of [...groups].sort((a, b) => a.localeCompare(b))) {
    const o = document.createElement('option');
    o.value = g;
    o.textContent = g;
    sel.append(o);
  }
  sel.value = groups.has(keep) ? keep : '';
}

function applyFilters() {
  const items = state.current ? state.current.items : [];
  const q = $('search').value.trim().toLowerCase();
  const group = $('groupFilter').value;
  const region = $('regionFilter').value;
  state.filtered = items
    .map((item, index) => ({ item, index }))
    .filter(({ item, index }) =>
      (!group || item.group === group) &&
      (!region || (region === '-' ? !item.region : item.region === region)) &&
      (!q || item.name.toLowerCase().includes(q) || (item.group || '').toLowerCase().includes(q) ||
        (item.region && regionLabel(item.region).toLowerCase().includes(q)) || guideMatches(index, q)) &&
      (!state.favOnly || state.favorites.has(keyOf(item))) &&
      (!state.playableOnly || !isUnplayable(healthOf(item))));
  const mode = listMode();
  const plain = !q && !group && !state.favOnly && !state.playableOnly;
  state.units = state.filtered;
  if (mode === 'media' && plain && groupCounts().length > 1) {
    // Nothing picked yet: one row per category.
    const rows = new Map();
    for (const f of state.filtered) { const g = f.item.group || 'Other'; if (!rows.has(g)) rows.set(g, []); rows.get(g).push(f); }
    state.units = [...rows].map(([name, entries]) => ({ shelf: name, entries }));
  }
  const list = $('channelList');
  list.className = `channel-list ${mode === 'media' ? 'media-grid' : mode === 'guide' ? 'guide-grid' : 'tile-grid'}`;
  list.classList.toggle('shelves', state.units !== state.filtered);
  list.classList.toggle('posters', mode === 'media' && usesPosters());
  $('layout').dataset.mode = mode;
  const local = state.current && (state.current.torrent || state.current.id === 'dropped-videos');
  $('checkBtn').hidden = $('playableToggle').hidden = !!local;
  $('listTitle').textContent = group || (state.current ? state.current.name : '');
  const noun = mode === 'media' ? 'title' : 'channel';
  $('channelCount').textContent = !state.current ? '' : state.filtered.length === items.length
    ? `${items.length} ${noun}${items.length === 1 ? '' : 's'}` : `${state.filtered.length} of ${items.length} ${noun}s`;
  list.innerHTML = '';
  state.rendered = 0;
  renderGuideHead();
  renderChips();
  renderGroupRail();
  renderMore();
}

// Film libraries come with upright posters; videos from files and free sources
// have wide pictures or none.
function usesPosters() {
  const pl = state.current;
  if (!pl || pl.archive || pl.torrent || pl.id === 'dropped-videos') return false;
  const some = state.filtered.slice(0, 200);
  return some.length > 0 && some.filter(({ item }) => item.logo && !/archive\.org|ytimg/.test(item.logo)).length > some.length / 2;
}

// ------------------------------------------------------------------ stream status

const STATUS_LABEL = {
  ok: 'Likely plays',
  warn: 'May not play in every browser',
  bad: "Format browsers can't play",
  offline: 'Offline or not responding',
};

function isUnplayable(h) {
  if (!h) return false;
  if (h.s === 'offline') return true;
  // With ffmpeg, a "bad" format can still be converted unless playing it already failed.
  return h.s === 'bad' && (!state.ffmpeg || h.played);
}

function healthOf(item) {
  return state.current && state.current.health ? state.current.health[item.url] : null;
}

function statusIcon(index, item) {
  if (state.checking.has(index)) {
    const spin = icon('checking', 'st st-checking');
    spin.title = 'Checking…';
    return spin;
  }
  const h = healthOf(item);
  if (!h) return null;
  const el = icon(h.s, `st st-${h.s}`);
  const when = new Date(h.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  const conv = state.ffmpeg && (h.s === 'bad' || h.s === 'warn') && !h.played ? '\nffmpeg will try to convert it when you play it.' : '';
  el.title = `${STATUS_LABEL[h.s]}: ${h.why}${conv}\n${h.played ? 'Last played' : 'Checked'} ${when}`;
  return el;
}

function updateHealthStatus(progress) {
  const el = $('healthStatus');
  el.innerHTML = '';
  if (!state.current) return;
  if (progress) { el.append(icon('checking', 'st st-checking'), document.createTextNode(progress)); return; }
  const counts = { ok: 0, warn: 0, bad: 0, offline: 0 };
  for (const it of state.current.items) { const h = healthOf(it); if (h) counts[h.s]++; }
  if (!Object.values(counts).some(Boolean)) return;
  for (const k of ['ok', 'warn', 'bad', 'offline']) {
    if (!counts[k]) continue;
    const span = document.createElement('span');
    span.title = STATUS_LABEL[k];
    span.append(icon(k, `st st-${k}`), document.createTextNode(counts[k]));
    el.append(span);
  }
}

let checkRun = 0;
async function checkStreams() {
  const btn = $('checkBtn');
  if (state.checking.size) { checkRun++; state.checking.clear(); setButton(btn, 'pulse', 'Check streams'); rerenderList(); updateHealthStatus(); return; }
  if (!state.current) return;
  const run = ++checkRun;
  const pl = state.current;
  const indexes = state.filtered.map((f) => f.index);
  if (indexes.length > 500 && !confirm(`Check all ${indexes.length} streams? This can take a few minutes. Narrow the list with search or a group to check fewer.`)) return;
  setButton(btn, 'close', 'Stop');
  let done = 0;
  try {
    for (let i = 0; i < indexes.length && run === checkRun; i += 24) {
      const batch = indexes.slice(i, i + 24);
      batch.forEach((x) => state.checking.add(x));
      rerenderList();
      updateHealthStatus(`Checking ${Math.min(i + batch.length, indexes.length)} of ${indexes.length}…`);
      const bySource = new Map();
      for (const x of batch) {
        const src = srcOf(pl.items[x]);
        if (!bySource.has(src.id)) bySource.set(src.id, []);
        bySource.get(src.id).push({ x, idx: src.index });
      }
      const answers = await Promise.all([...bySource].map(async ([id, list]) => {
        const results = await api(`/api/playlists/${id}/check`, { method: 'POST', body: { indices: list.map((o) => o.idx) } });
        return list.map((o) => [o.x, results[o.idx]]);
      }));
      if (run !== checkRun || state.current !== pl) return;
      pl.health ||= {};
      for (const [x, h] of answers.flat()) if (h) pl.health[pl.items[x].url] = h;
      batch.forEach((x) => state.checking.delete(x));
      done += batch.length;
    }
  } catch (err) {
    toast(err.message);
  } finally {
    if (run === checkRun) {
      state.checking.clear();
      setButton(btn, 'pulse', 'Check streams');
      rerenderList();
      updateHealthStatus();
      if (done) toast(`Checked ${done} stream${done === 1 ? '' : 's'}`);
    }
  }
}

function recordPlayback(item, s, why) {
  if (!state.current) return;
  const pl = state.current;
  pl.health ||= {};
  pl.health[item.url] = { s, why, at: Date.now(), played: true };
  api(`/api/playlists/${srcOf(item).id}/health`, { method: 'POST', body: { url: item.url, s, why } }).catch(() => {});
  const li = $('channelList').querySelector(`[data-index="${pl.items.indexOf(item)}"]`);
  if (li) li.replaceWith(listEntry({ item, index: pl.items.indexOf(item) }));
  markPlaying();
  updateHealthStatus();
}

function guideMatches(index, q) {
  const g = state.guide[index];
  if (!g) return false;
  return [g.now, g.next].some((p) => p && (p.t.toLowerCase().includes(q) || (p.d || '').toLowerCase().includes(q)));
}

const sentinelObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) renderMore();
}, { root: matchMedia('(max-width: 1000px)').matches ? null : $('layout'), rootMargin: '600px' });
const listEntry = (f) => (listMode() === 'media' ? mediaCard(f) : channelRow(f));

function renderMore() {
  const list = $('channelList');
  const old = list.querySelector('.sentinel');
  if (old) { sentinelObserver.unobserve(old); old.remove(); }

  const end = Math.min(state.rendered + (state.units === state.filtered ? PAGE : 8), state.units.length);
  const frag = document.createDocumentFragment();
  for (let i = state.rendered; i < end; i++) frag.append(state.units[i].shelf ? shelfRow(state.units[i]) : listEntry(state.units[i]));
  state.rendered = end;
  list.append(frag);

  if (state.rendered < state.units.length) {
    const s = document.createElement('li');
    s.className = 'sentinel';
    list.append(s);
    sentinelObserver.observe(s);
  } else if (!list.querySelector('.more-row')) {
    const row = archiveBridge();
    if (row) list.append(row);
  }
}

// After a search, offer the same search across every free source of the tab.
function archiveBridge() {
  const q = $('search').value.trim();
  if (!q) return null;
  const li = document.createElement('li');
  li.className = 'more-row';
  const b = document.createElement('button');
  b.className = 'ghost';
  b.append(icon('search'), document.createTextNode(`Search free ${ARCHIVE_TEXT[state.section].noun} for “${q}”`));
  b.addEventListener('click', () => openArchive(q, 'all'));
  li.append(b);
  return li;
}

function channelRow({ item, index }) {
  const li = document.createElement('li');
  li.dataset.index = index;
  if (keyOf(item) === state.playingKey) li.classList.add('playing');

  const num = document.createElement('span');
  num.className = 'num';
  num.textContent = index + 1;

  let logo;
  if (item.logo) {
    logo = document.createElement('img');
    logo.className = 'logo';
    logo.loading = 'lazy';
    logo.referrerPolicy = 'no-referrer';
    logo.src = item.logo;
    logo.alt = '';
    logo.onerror = () => logo.replaceWith(placeholderLogo(item));
  } else {
    logo = placeholderLogo(item);
  }

  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.name;
  info.append(name);
  if (item._plName || item.group || item.region || item.size) {
    const g = document.createElement('div');
    g.className = 'group';
    g.textContent = [item.group || regionLabel(item.region), item.size ? fmtBytes(item.size) : ''].filter(Boolean).join(' · ');
    if (item._plName) {
      const tag = document.createElement('span');
      tag.className = 'src-tag';
      tag.textContent = item._plName;
      g.prepend(tag, g.textContent ? ' · ' : '');
    }
    info.append(g);
  }
  // Country flag in front of the second line (or the name when there is none).
  const flag = flagEl(item.region, 'flag-sm');
  if (flag) (info.children[1] || info.firstChild).prepend(flag);

  const who = document.createElement('div');
  who.className = 'who';
  who.append(num, logo, info);
  li.append(who);
  // Fixed-width slots keep the columns lined up whether or not a row has an icon.
  const stSlot = document.createElement('span');
  stSlot.className = 'slot slot-st';
  const st = statusIcon(index, item);
  if (st) stSlot.append(st);
  who.append(stSlot);
  const h = healthOf(item);
  if (h && (h.s === 'bad' || h.s === 'offline')) li.classList.add('dim');
  const starSlot = document.createElement('span');
  starSlot.className = 'slot slot-star';
  if (state.favorites.has(keyOf(item))) {
    const star = icon('starFilled', 'star');
    star.title = 'Favorite';
    starSlot.append(star);
  }
  who.append(starSlot);
  if (state.hasGuide) li.append(guideTrack(index));
  cardAction(li, () => (item.series ? openSeries(index) : play(index)), `Play ${item.name}`);
  return li;
}

// "Demo.Show.S01E02.Title.1080p.WEB.x264" reads better as "Demo Show S01E02 Title".
function displayName(item) {
  if (!item.fileName) return item.name;
  return cleanTitle(`${item.name}.mkv`) || item.name;
}

// A film, episode or video as a picture with its details underneath.
function mediaCard({ item, index }, onPlay) {
  const li = document.createElement('li');
  li.className = 'mcard';
  li.dataset.index = index;
  if (keyOf(item) === state.playingKey) li.classList.add('playing');
  const h = healthOf(item);
  if (h && (h.s === 'bad' || h.s === 'offline')) li.classList.add('dim');
  const title = displayName(item);

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  thumb.style.cssText = artStyle(title);
  const mono = document.createElement('span');
  mono.className = 'thumb-title';
  mono.textContent = title;
  thumb.append(mono);
  const tor = /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(item.url);
  if (item.logo) thumb.prepend(thumbImg(item.logo));
  else if (tor ? fileProgress(tor) === 1 : isLocal(item.url)) thumb.prepend(stillImg(item));

  if (item.duration > 0) {
    const d = document.createElement('span');
    d.className = 'duration';
    d.textContent = clock(item.duration);
    thumb.append(d);
  }
  const go = document.createElement('span');
  go.className = 'thumb-play';
  go.append(icon('play'));
  thumb.append(go);
  const seen = watched().get(keyOf(item));
  if (seen) {
    const bar = document.createElement('div');
    bar.className = 'bar seen';
    bar.innerHTML = '<i></i>';
    bar.firstChild.style.width = `${seen}%`;
    thumb.append(bar);
  }

  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = title;
  name.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'src-line';
  sub.textContent = [item._plName, item.group, item.size ? fmtBytes(item.size) : ''].filter(Boolean).join(' · ');
  info.append(name, sub);
  if (tor) {
    const dl = document.createElement('div');
    dl.className = 'dl';
    dl.dataset.hash = tor[1].toLowerCase();
    dl.dataset.file = tor[2];
    dl.innerHTML = '<div class="bar"><i></i></div><span></span>';
    info.append(dl);
    paintFileBar(dl);
  }

  const fav = document.createElement('button');
  const on = state.favorites.has(keyOf(item));
  fav.className = `mcard-btn${on ? ' on' : ''}`;
  fav.title = on ? 'Remove from favorites' : 'Add to favorites';
  fav.setAttribute('aria-label', fav.title);
  fav.append(icon(on ? 'starFilled' : 'star'));
  fav.addEventListener('click', () => {
    if (!state.favorites.delete(keyOf(item))) state.favorites.add(keyOf(item));
    saveFavorites();
    updateFavButton();
    li.replaceWith(mediaCard({ item, index }, onPlay));
  });
  li.append(thumb, info, fav);
  const st = statusIcon(index, item);
  if (st && !(h && h.s === 'ok')) sub.prepend(st);
  if (srcOf(item).id === 'dropped-videos') {
    const rm = document.createElement('button');
    rm.className = 'mcard-btn remove';
    rm.title = 'Remove this video (deletes the copy the player made)';
    rm.append(icon('close'));
    rm.setAttribute('aria-label', 'Remove');
    rm.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`Remove “${item.name}” from Dropped videos?`)) return;
      if (keyOf(item) === state.playingKey) { session++; stopEngine(); showOverlay(''); }
      await api(`/api/playlists/dropped-videos/items/${srcOf(item).index}`, { method: 'DELETE' });
      await loadPlaylists(state.current.all ? 'all' : 'dropped-videos');
    });
    li.append(rm);
  }
  cardAction(li, () => (onPlay ? onPlay(index) : item.series ? openSeries(index) : play(index)), `Play ${title}`);
  return li;
}

function thumbImg(src) {
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.src = src;
  img.onload = () => img.parentElement && img.parentElement.classList.add('has-img');
  img.onerror = () => img.remove();
  return img;
}

// A still for a video on this computer. ffmpeg makes it on the server; when it
// can't, the browser opens the video out of sight and takes one itself.
const stillUrl = (url) => `/api/thumb?url=${encodeURIComponent(url)}`;
const noStill = new Set(); // videos this browser couldn't take a still from
let stillQueue = Promise.resolve(); // one at a time

function stillImg(item) {
  const img = thumbImg(stillUrl(item.url));
  img.onerror = () => {
    const thumb = img.parentElement;
    img.remove();
    if (noStill.has(item.url)) return;
    stillQueue = stillQueue.then(async () => {
      if (!thumb || !thumb.isConnected || noStill.has(item.url)) return;
      const jpg = await grabStill(item).catch(() => null);
      if (!jpg) { noStill.add(item.url); return; }
      await fetch(stillUrl(item.url), { method: 'PUT', body: jpg }).catch(() => {});
      const src = URL.createObjectURL(jpg);
      const own = thumbImg(src);
      own.addEventListener('load', () => URL.revokeObjectURL(src));
      thumb.prepend(own);
    });
  };
  return img;
}

async function grabStill(item) {
  if (guessKind(item.fileName || item.url) !== 'native') return null;
  const { src } = buildDirectAttempts(item.url, item)[0];
  const v = document.createElement('video');
  const until = (event) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 15000);
    v.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(timer); reject(new Error('unreadable')); }, { once: true });
  });
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  try {
    const ready = until('loadeddata');
    v.src = src.startsWith('/torrent/') ? `${src}?still` : src;
    await ready;
    if (!v.videoWidth) return null; // sound only
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = Math.round((640 * v.videoHeight) / v.videoWidth);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const length = Number.isFinite(v.duration) ? v.duration : 0;
    // A few minutes in, or a bit later if that spot is a black frame.
    for (const part of [0.2, 0.3, 0.45]) {
      const seeked = until('seeked');
      v.currentTime = Math.min(length * part, 3000 * part);
      await seeked;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let light = 0;
      for (let i = 0; i < px.length; i += 400) light += px[i] + px[i + 1] + px[i + 2];
      if (light / (px.length / 400) / 3 > 16) break;
    }
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}

// How far each title was watched, in percent.
function watched() {
  const out = new Map();
  try {
    for (const e of JSON.parse(localStorage.getItem('ptv.history') || '[]')) if (!e.live && e.dur > 0 && e.pos > 15) out.set(e.key, Math.min(100, (e.pos / e.dur) * 100));
  } catch { /* no history */ }
  return out;
}

// A titled row of cards with arrows and "View all".
function makeShelf(title, cards, viewAll, count) {
  const box = document.createElement('section');
  box.className = 'shelf';
  const head = document.createElement('div');
  head.className = 'hd';
  const h2 = document.createElement('h2');
  h2.textContent = title;
  if (count) { const n = document.createElement('small'); n.textContent = count; h2.append(n); }
  const tools = document.createElement('div');
  tools.className = 'shelf-tools';
  if (viewAll) {
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = 'View all';
    b.addEventListener('click', viewAll);
    tools.append(b);
  }
  const strip = document.createElement('ul');
  strip.className = 'strip';
  strip.append(...cards);
  const arrow = (dir, label) => {
    const b = document.createElement('button');
    b.className = `shelf-arrow ${dir < 0 ? 'left' : ''}`;
    b.setAttribute('aria-label', label);
    b.append(icon('chevron'));
    b.addEventListener('click', () => strip.scrollBy({ left: dir * strip.clientWidth * 0.85, behavior: 'smooth' }));
    return b;
  };
  const back = arrow(-1, 'Scroll back'), next = arrow(1, 'Scroll on');
  const sync = () => {
    back.disabled = strip.scrollLeft < 4;
    next.disabled = strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 4;
    back.hidden = next.hidden = back.disabled && next.disabled;
  };
  strip.addEventListener('scroll', sync, { passive: true });
  new ResizeObserver(sync).observe(strip);
  tools.append(back, next);
  head.append(h2, tools);
  box.append(head, strip);
  return box;
}

// One category as a row that scrolls sideways.
function shelfRow({ shelf, entries }) {
  const li = document.createElement('li');
  li.className = 'shelf-row';
  li.append(makeShelf(shelf, entries.slice(0, 24).map((f) => mediaCard(f)), shelf === 'Other' ? null : () => pickGroup(shelf), entries.length));
  return li;
}

async function openSeries(index) {
  const item = state.current.items[index];
  const src = srcOf(item);
  toast(`Loading episodes of ${item.name}…`);
  try {
    const r = await api(`/api/playlists/${src.id}/series/${src.index}`, { method: 'POST' });
    await selectPlaylist(src.id);
    const sel = $('groupFilter');
    if (![...sel.options].some((o) => o.value === r.group)) {
      const o = document.createElement('option');
      o.value = r.group; o.textContent = r.group; sel.append(o);
    }
    sel.value = r.group;
    $('search').value = '';
    hooks.syncSearch();
    applyFilters();
    toast(`${r.count} episodes`);
  } catch (err) {
    toast(err.message);
  }
}

function placeholderLogo(item) {
  const d = document.createElement('div');
  d.className = 'logo placeholder';
  d.textContent = (item.name || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 3).toUpperCase() || '▶';
  return d;
}

function markPlaying() {
  for (const el of $('channelList').querySelectorAll('.playing')) el.classList.remove('playing');
  for (const el of $('channelList').querySelectorAll('.slot-p.sel')) el.classList.remove('sel');
  if (!state.current) return;
  const idx = currentIndex();
  const el = $('channelList').querySelector(`[data-index="${idx}"]`);
  if (!el) return;
  el.classList.add('playing');
  el.querySelector('.slot-p.now')?.classList.add('sel');
}

// ------------------------------------------------------------------ playback

let engine = null;      // { destroy() }
let attemptTimer = null;
let session = 0;        // increments on every play() so stale callbacks are ignored

function stopEngine() {
  clearTimeout(attemptTimer);
  if (engine) {
    try { engine.destroy(); } catch { /* ignore */ }
    engine = null;
  }
  video.removeAttribute('src');
  video.load();
}

function guessKind(url) {
  const p = url.split(/[?#]/)[0].toLowerCase();
  if (/\.m3u8$/.test(p) || /\/(index|playlist|master|chunklist)[^/]*\.m3u8?$/.test(p)) return 'hls';
  if (/\.(ts|m2ts|mts|flv)$/.test(p)) return 'mpegts';
  if (/\.(mp4|m4v|webm|mov|mkv|ogv|mp3|m4a|aac|ogg|wav)$/.test(p)) return 'native';
  return 'unknown';
}

function buildAttempts(item, audio) {
  const url = item.url;
  const h = healthOf(item);
  const transcode = state.ffmpeg ? {
    kind: 'mpegts', transcode: true,
    src: '/transcode?url=' + encodeURIComponent(url) + (h && /Dolby/.test(h.why) ? '&video=copy' : '') + (audio === undefined ? '' : `&audio=${audio}`),
  } : null;
  if (/^(rtmp|rtsp|udp|rtp|mms|srt):/i.test(url)) return transcode ? [transcode] : [];
  const attempts = buildDirectAttempts(url, item);
  if (!transcode) return attempts;
  // A chosen audio track: ffmpeg swaps the sound and leaves the picture alone.
  if (needsRemux(item, audio)) attempts.unshift({ kind: 'hls', remux: true, src: `/remux?url=${encodeURIComponent(url)}&audio=${audio}` });
  // Go straight to conversion when we already know the browser can't decode it.
  if (h && (h.s === 'bad' || /ffmpeg/.test(h.why)) && !(attempts[0] && attempts[0].remux)) return [transcode, ...attempts];
  return [...attempts, transcode];
}

function buildDirectAttempts(url, item) {
  const tor = /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(url);
  if (tor) {
    const src = `/torrent/${tor[1]}/${tor[2]}`;
    const k = guessKind((item && item.fileName) || '');
    const kinds = k === 'unknown' || k === 'hls' ? ['native', 'mpegts'] : k === 'native' ? ['native'] : [k, 'native'];
    return kinds.map((kind) => ({ kind, src, torrent: true }));
  }
  const kind = guessKind(url);
  const local = isLocal(url);
  const direct = local ? '/local?path=' + encodeURIComponent(url) : url;
  const proxied = '/proxy?url=' + encodeURIComponent(url);
  const sources = local ? [direct] : [direct, proxied];

  const kinds = kind === 'unknown' ? ['hls', 'mpegts', 'native'] : [kind];
  if (kind === 'native' && local) kinds.push('mpegts'); // e.g. a .ts saved as .mp4

  const attempts = [];
  for (const k of kinds) for (const src of sources) attempts.push({ kind: k, src, viaProxy: src === proxied });
  return attempts;
}

function startEngine(attempt, onFail, onOk) {
  const { kind, src } = attempt;
  const ok = () => onOk();

  if (kind === 'hls') {
    // Safari plays HLS itself, and only a natively played stream can be sent to AirPlay.
    if (IS_SAFARI && !attempt.remux && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = airplaySrc(src);
      engine = { destroy() {} };
    } else if (window.Hls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: !attempt.remux, maxBufferLength: 30, startPosition: attempt.remux ? 0 : -1,
        manifestLoadingTimeOut: attempt.remux ? 65000 : 10000, levelLoadingTimeOut: attempt.remux ? 65000 : 10000 });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hls._recovered) {
          hls._recovered = true;
          hls.recoverMediaError();
          return;
        }
        onFail(`HLS ${data.details || data.type}`);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        const want = hls.audioTracks.findIndex((t) => isPreferred(t.lang, t.name) && !/descri|comment/i.test(t.name));
        if (want >= 0 && !isPreferred((hls.audioTracks[hls.audioTrack] || {}).lang, '')) hls.audioTrack = want;
        renderAudioList();
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => renderAudioList());
      hls.loadSource(src);
      hls.attachMedia(video);
      engine = { hls, destroy: () => hls.destroy() };
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src; // Safari plays HLS natively
      engine = { destroy() {} };
    } else {
      return onFail('HLS is not supported in this browser');
    }
  } else if (kind === 'mpegts') {
    if (!window.mpegts || !mpegts.getFeatureList().mseLivePlayback) return onFail('MPEG-TS playback is not supported');
    const isLive = !src.startsWith('/local') && !src.startsWith('/torrent/'); // remote .ts URLs are almost always live channels
    const player = mpegts.createPlayer(
      { type: !attempt.transcode && /\.flv/i.test(decodeURIComponent(src)) ? 'flv' : 'mpegts', url: new URL(src, location.href).href, isLive },
      { enableWorker: true, liveBufferLatencyChasing: true, lazyLoad: false },
    );
    player.on(mpegts.Events.ERROR, (type, detail) => onFail(`Stream ${type}: ${detail}`));
    player.attachMediaElement(video);
    player.load();
    engine = {
      destroy: () => {
        for (const step of ['pause', 'unload', 'detachMediaElement', 'destroy']) {
          try { player[step](); } catch { /* already torn down */ }
        }
      },
    };
  } else {
    video.src = airplaySrc(src);
    engine = { destroy() {} };
  }

  video.addEventListener('playing', ok, { once: true });
  video.play().catch(() => { /* autoplay may be blocked until the user interacts; the controls still work */ });
}

// ------------------------------------------------------------------ AirPlay
// Safari hands AirPlay devices the video's URL and they fetch it themselves.
// Remote streams work as they are. Videos served by this player (local files,
// torrents, proxied streams) need the player's network address, which the user
// turns on once ("AirPlay sharing"). MSE players (mpegts.js) can't be sent at all.

const IS_SAFARI = !!window.WebKitPlaybackTargetAvailabilityEvent;

function airplayReady() {
  const a = state.airplay;
  return !!(a && a.running && a.token && a.hosts && a.hosts.length);
}

function lanUrl(src) {
  const a = state.airplay;
  return `http://${a.hosts[0]}:${a.port}/k/${a.token}${src}`;
}

function airplaySrc(src) {
  if (!src.startsWith('/') || !video.webkitCurrentPlaybackTargetIsWireless || !airplayReady()) return src;
  return lanUrl(src);
}

// AirPlay route changes can fire repeatedly (the route drops and reconnects
// while the source changes), so handle one at a time, switch the source at most
// once per video, and never ask about sharing twice in a row.
let airplayBusy = false;
let airplayDeclined = false;

// The URL the TV should play for the current source, or null for "as it is".
// A chosen subtitle file goes along inside an HLS stream the player builds.
function airplayTarget(a) {
  const sub = state.subChoice && state.subChoice.startsWith('added:') ? state.subChoice.slice(6) : '';
  if (sub) return lanUrl(`/airplay/master.m3u8?src=${encodeURIComponent(a.src)}&sub=${sub}${a.kind === 'hls' ? '&kind=hls' : ''}`);
  if (!a.src.startsWith('/')) return null; // remote URL: the AirPlay device fetches it directly
  return lanUrl(a.src);
}

async function ensureAirplaySharing() {
  if (airplayReady()) return true;
  if (airplayDeclined) return false;
  const ok = confirm('To AirPlay this video, the player has to share it on your home network so your TV can fetch it. Only videos are shared, behind a private link. Turn on AirPlay sharing?\n\n(macOS may ask whether to allow incoming connections for "node". Choose Allow.)');
  if (!ok) { airplayDeclined = true; return false; }
  const r = await api('/api/settings', { method: 'PATCH', body: { airplay: true } });
  state.airplay = r.airplay;
  renderAirplay();
  if (!airplayReady()) throw new Error((r.airplay && r.airplay.error) || "AirPlay sharing couldn't start. Is this computer on a network?");
  return true;
}

function switchSource(src) {
  const t = video.currentTime;
  const wasPaused = video.paused;
  video.src = src;
  video.addEventListener('loadedmetadata', () => {
    if (t && Number.isFinite(video.duration)) video.currentTime = t;
    if (!wasPaused) video.play().catch(() => {});
  }, { once: true });
}

async function onAirplayChange(force = false) {
  if ((airplayBusy && !force) || !video.webkitCurrentPlaybackTargetIsWireless) return;
  const a = state.attempt;
  if (!a) return;
  if (a.kind === 'mpegts' || a.transcode) {
    if (!a.airplayWarned) toast("AirPlay can't receive this channel's format (MPEG-TS). Use Screen Mirroring from Control Center to show it on your TV.");
    a.airplayWarned = true;
    return;
  }
  airplayBusy = true;
  try {
    const needsLan = a.src.startsWith('/') || (state.subChoice || '').startsWith('added:');
    if (needsLan && !(await ensureAirplaySharing())) return;
    let target = airplayTarget(a);
    if (target && target.includes('/airplay/master.m3u8')) {
      // Check it first, so a problem shows as a message instead of a stuck TV.
      const r = await fetch(target).catch(() => null);
      if (!r || !r.ok) {
        const err = r ? (await r.json().catch(() => ({}))).error : '';
        toast(`Subtitles can't go to the TV for this video${err ? `: ${err}` : '.'}`);
        target = a.src.startsWith('/') ? lanUrl(a.src) : null;
      }
    }
    const want = target || a.src;
    if (video.currentSrc === want || video.src === want) return; // already on it
    switchSource(want);
  } finally {
    // Ignore the burst of route events the source change itself causes.
    setTimeout(() => { airplayBusy = false; }, 1500);
  }
}

function renderAirplay() {
  const a = state.airplay || {};
  $('airplayToggle').checked = !!a.enabled;
  $('airplayStatus').textContent = a.error
    ? a.error
    : a.running
      ? `On. AirPlay devices fetch videos from this computer on port ${a.port}. In Safari, pick your TV with the AirPlay button on the video.`
      : 'Off. Streams from the internet still AirPlay; turn this on to AirPlay local files, torrents and streams that need the proxy (Safari only).';
}

$('airplayToggle').addEventListener('change', async (e) => {
  try {
    const r = await api('/api/settings', { method: 'PATCH', body: { airplay: e.target.checked } });
    state.airplay = r.airplay;
  } catch (err) { toast(err.message); }
  renderAirplay();
});

video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
  onAirplayChange().catch((err) => toast(err.message));
});

// Titles sent inside the stream (ID3 "TIT2"/"TPE1" tags in HLS, as radio and
// some TV streams do). hls.js and Safari expose them as metadata text tracks.
function setStreamTitle(title) {
  const t = String(title || '').replace(/\0/g, '').trim();
  if (!t || t === state.streamTitle) return;
  state.streamTitle = t;
  updateNowPlayingGuide();
}

video.textTracks.addEventListener('addtrack', (e) => {
  const track = e.track;
  if (track.kind !== 'metadata') return;
  track.mode = 'hidden';
  track.addEventListener('cuechange', () => {
    let title = '';
    let artist = '';
    for (const cue of track.activeCues || []) {
      const v = cue.value;
      if (!v) continue;
      if (v.key === 'TIT2') title = v.data;
      else if (v.key === 'TPE1') artist = v.data;
      else if (v.key === 'TXXX' && /title/i.test(v.info || '')) title = v.data;
      else if (v.key === 'StreamTitle') title = v.data;
    }
    if (title || artist) setStreamTitle([artist, title].filter(Boolean).join(' – '));
  });
});

// opts.audio: play this audio track instead of the file's first one.
function play(index, opts = {}) {
  if (!state.current) return;
  const item = state.current.items[index];
  if (!item) return;
  const mySession = ++session;
  closeEmbed();

  state.playingKey = keyOf(item);
  state.streamTitle = '';
  hooks.play(item);
  localStorage.setItem('ptv.lastPlayed', state.playingKey);
  updateNowPlaying(item);
  markPlaying();
  stopEngine();
  state.audio = opts.audio;
  state.subChoice = 'off';
  if (opts.audio === undefined) state.tracks = null;
  loadSubtitles(item).then(() => { if (mySession === session) loadTracks(item, index); });
  updateDownloads();

  let attempts = buildAttempts(item, opts.audio);
  // While AirPlaying, only sources the TV can fetch itself are worth trying.
  if (video.webkitCurrentPlaybackTargetIsWireless) {
    const sendable = attempts.filter((a) => a.kind !== 'mpegts' && !a.transcode);
    if (sendable.length) attempts = sendable;
  }
  if (!attempts.length) {
    recordPlayback(item, 'bad', "This link type can't play in a browser");
    showOverlay('This stream type (RTMP, RTSP, UDP…) can\'t play in a web browser. Install ffmpeg (Mac: brew install ffmpeg, Windows: winget install ffmpeg) and restart the player to have it converted.');
    return;
  }

  let i = 0;
  const errors = [];
  const next = (reason) => {
    if (mySession !== session) return;
    if (reason) errors.push(reason);
    stopEngine();
    if (i >= attempts.length) {
      const last = errors[errors.length - 1] || 'unknown error';
      const decodeProblem = errors.some((e) => /Media error 3|bufferAdd|codec|MSE|incompatible|not supported|Unsupported/i.test(e));
      recordPlayback(item, decodeProblem ? 'bad' : 'offline', `Didn't play: ${last}`);
      showOverlay(decodeProblem
        ? `“${item.name}” uses a video or audio format this browser can't decode.${state.ffmpeg ? '' : ' Install ffmpeg (Mac: brew install ffmpeg, Windows: winget install ffmpeg) and restart the player to have it converted.'}\n(${last})`
        : `Couldn't play “${item.name}”. The stream may be offline.\n(${last})`);
      return;
    }
    const attempt = attempts[i++];
    state.attempt = attempt;
    showOverlay(attempt.remux ? 'Switching audio…' : attempt.transcode ? 'Converting with ffmpeg…' : attempt.torrent ? 'Connecting to peers…' : i === 1 ? 'Loading…' : `Retrying${attempt.viaProxy ? ' through the local proxy' : ''}…`);

    let settled = false;
    const fail = (why) => { if (settled || mySession !== session) return; settled = true; video.onerror = null; next(why); };
    const okay = () => {
      if (settled || mySession !== session) return;
      settled = true;
      clearTimeout(attemptTimer);
      video.onerror = null;
      showOverlay('');
      renderMeta(item, attempt);
      hooks.started(item);
      if (video.webkitCurrentPlaybackTargetIsWireless) onAirplayChange(true).catch((err) => toast(err.message));
      const prev = healthOf(item);
      recordPlayback(item, 'ok', attempt.transcode ? 'Plays after conversion with ffmpeg'
        : prev && prev.s === 'ok' && !prev.played ? prev.why : 'Played in this browser');
    };
    video.onerror = () => fail(`Media error ${video.error ? video.error.code : ''}`.trim());
    const limit = attempt.transcode || attempt.torrent || attempt.remux ? START_TIMEOUT_MS * 4 : START_TIMEOUT_MS;
    attemptTimer = setTimeout(() => {
      // Paused but loaded (autoplay blocked) counts as success.
      // While AirPlaying the TV does the loading, so don't tear the source down.
      if (video.readyState >= 2 || video.webkitCurrentPlaybackTargetIsWireless) okay(); else fail('Timed out waiting for the stream');
    }, limit);
    startEngine(attempt, fail, okay);
  };
  next();
}

// A channel (not a film or file): TV tab, no running time, not on this computer.
function isLive(item) {
  return !!(state.current && state.current.section === 'tv' && !state.current.archive && !(item.duration > 0)
    && !isLocal(item.url) && !item.url.startsWith('torrent:')
    && !/\.(mp4|m4v|mkv|webm|mov|avi|ogv)(\?|#|$)/i.test(item.url));
}

function renderMeta(item, attempt) {
  const el = $('npMeta');
  el.innerHTML = '';
  if (isLive(item)) {
    const b = document.createElement('span');
    b.className = 'live-badge';
    b.textContent = 'Live';
    el.append(b);
  }
  const flag = flagEl(item.region, 'flag-md');
  if (flag) {
    const c = document.createElement('span');
    c.className = 'meta-chip';
    c.append(flag, document.createTextNode(regionLabel(item.region)));
    el.append(c);
  }
  const text = metaLine(item, attempt);
  if (text) el.append(document.createTextNode(text));
  if (attempt && attempt.transcode) el.append(chip('convert', 'Converted with ffmpeg'));
  else if (attempt && attempt.viaProxy) el.append(chip('shield', 'Via local proxy'));
}

function chip(iconName, label) {
  const c = document.createElement('span');
  c.className = 'meta-chip';
  c.append(icon(iconName), document.createTextNode(label));
  return c;
}

function metaLine(item, attempt) {
  const parts = [];
  if (item.group) parts.push(item.group);
  if (attempt && attempt.torrent) parts.push(attempt.kind === 'native' ? 'Torrent' : `Torrent · ${attempt.kind.toUpperCase()}`);
  else if (attempt && !attempt.transcode && !attempt.remux) parts.push(attempt.kind === 'native' ? 'Direct file' : attempt.kind.toUpperCase());
  return parts.join(' · ');
}

function updateNowPlaying(item) {
  $('npTitle').textContent = displayName(item);
  renderMeta(item);
  const logo = $('npLogo');
  if (item.logo) { logo.src = item.logo; logo.hidden = false; logo.onerror = () => { logo.hidden = true; }; }
  else logo.hidden = true;
  updateFavButton();
  updateNowPlayingGuide();
}

function currentIndex() {
  if (!state.current) return -1;
  return state.current.items.findIndex((it) => keyOf(it) === state.playingKey);
}

function step(delta) {
  if (!state.filtered.length) return;
  const idx = currentIndex();
  let pos = state.filtered.findIndex((f) => f.index === idx);
  pos = pos === -1 ? 0 : (pos + delta + state.filtered.length) % state.filtered.length;
  play(state.filtered[pos].index);
}

function updateFavButton() {
  const on = state.favorites.has(state.playingKey);
  setButton($('favBtn'), on ? 'starFilled' : 'star');
  $('favBtn').classList.toggle('on', on);
}

// ------------------------------------------------------------------ add playlist dialog

let activeTab = 'url';

function setTab(tab) {
  activeTab = tab;
  for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
  for (const body of document.querySelectorAll('.tab-body')) body.hidden = body.dataset.body !== tab;
}

async function submitAdd(e) {
  e.preventDefault();
  const err = $('addError');
  err.hidden = true;
  const body = { name: $('plName').value };
  try {
    if (activeTab === 'url') {
      body.source = $('plSource').value.trim();
      if (!body.source) throw new Error('Enter a playlist URL or file path.');
      if (/^magnet:\?/i.test(body.source)) { $('tMagnet').value = body.source; setTab('torrent'); return submitAdd(e); }
    } else if (activeTab === 'file') {
      const file = $('plFile').files[0];
      if (!file) throw new Error('Choose a playlist file.');
      body.content = await file.text();
      if (!body.name) body.name = file.name.replace(/\.m3u8?$/i, '');
    } else if (activeTab === 'paste') {
      body.content = $('plText').value;
      if (!body.content.trim()) throw new Error('Paste the contents of a playlist.');
    }
    $('submitAdd').disabled = true;
    $('submitAdd').textContent = 'Adding…';
    if (activeTab === 'torrent') {
      const file = $('tFile').files[0];
      const magnet = $('tMagnet').value.trim();
      if (!file && !magnet) throw new Error('Paste a magnet link or choose a .torrent file.');
      $('submitAdd').textContent = 'Fetching torrent details…';
      const pl = await addTorrent(file || magnet, body.name);
      $('addDialog').close();
      $('addForm').reset();
      await loadPlaylists(pl.id);
      return;
    }
    if (activeTab === 'xtream') {
      const xt = {
        name: body.name,
        server: $('xtServer').value.trim(),
        username: $('xtUser').value.trim(),
        password: $('xtPass').value,
        live: $('xtLive').checked, movies: $('xtMovies').checked, series: $('xtSeries').checked,
      };
      if (!xt.server) throw new Error('Enter the server address your provider gave you.');
      $('submitAdd').textContent = 'Signing in…';
      const created = await api('/api/xtream', { method: 'POST', body: xt });
      $('addDialog').close();
      $('addForm').reset();
      toast(created.map((p) => `${p.name}: ${p.count}`).join(' · '));
      await loadPlaylists(created[0].id);
      return;
    }
    const pl = await api('/api/playlists', { method: 'POST', body });
    $('addDialog').close();
    $('addForm').reset();
    toast(`Added ${pl.name} (${pl.count} entries)`);
    await loadPlaylists(pl.id);
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  } finally {
    $('submitAdd').disabled = false;
    $('submitAdd').textContent = 'Add';
  }
}

// ------------------------------------------------------------------ wiring

$('addPlaylistBtn').addEventListener('click', () => { setTab('url'); $('addError').hidden = true; $('addDialog').showModal(); });
$('cancelAdd').addEventListener('click', () => $('addDialog').close());
$('addForm').addEventListener('submit', submitAdd);
for (const b of document.querySelectorAll('.tab')) b.addEventListener('click', () => setTab(b.dataset.tab));

let searchTimer;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyFilters, 120); });
$('groupFilter').addEventListener('change', () => applyFilters());
$('regionBtn').addEventListener('click', () => openRegionPanel($('regionPanel').hidden));
$('regionSearch').addEventListener('input', (e) => fillRegionList(e.target.value));
$('regionSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { openRegionPanel(false); $('regionBtn').focus(); }
  if (e.key === 'Enter') {
    e.preventDefault();
    const first = $('regionList').querySelector('li');
    if (first) pickRegion(first.dataset.value);
  }
});
document.addEventListener('click', (e) => {
  if (!$('regionPanel').hidden && e.target.isConnected && !$('regionPicker').contains(e.target)) openRegionPanel(false);
});

// Icons on the fixed buttons.
setButton($('addPlaylistBtn'), 'plus', 'Add playlist');
setButton($('favToggle'), 'star', 'Favorites');
setButton($('checkBtn'), 'pulse', 'Check streams');
setButton($('playableToggle'), 'ok', 'Playable only');
setButton($('prevBtn'), 'prev');
setButton($('nextBtn'), 'next');
setButton($('favBtn'), 'star');
setButton($('copyBtn'), 'copy');
setButton($('subsBtn'), 'cc');
setButton($('subsAddFile'), 'file', 'Add a file');
setButton($('subsEmbeddedBtn'), 'film', 'From the video');
setButton($('subsSearchBtn'), 'search', 'OpenSubtitles');
$('subsBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleSubsPanel($('subsPanel').hidden); });
document.addEventListener('click', (e) => {
  // Ignore clicks on rows that were re-rendered (no longer in the page).
  if (!$('subsPanel').hidden && e.target.isConnected && !e.target.closest('.subs-wrap')) toggleSubsPanel(false);
});
$('subsAddFile').addEventListener('click', () => $('subsFileInput').click());
$('subsFileInput').addEventListener('change', (e) => { if (e.target.files[0]) uploadSubtitleFile(e.target.files[0]); e.target.value = ''; });
$('subsEmbeddedBtn').addEventListener('click', showEmbedded);
$('subsSearchBtn').addEventListener('click', () => {
  $('subsSearch').hidden = !$('subsSearch').hidden;
  $('subsEmbedded').hidden = true;
  if (!$('subsSearch').hidden) {
    if (!state.osdb) { $('subsSettings').hidden = false; $('osKey').focus(); }
    else $('osQuery').focus();
  }
});
$('osGo').addEventListener('click', searchOpenSubtitles);
$('osQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchOpenSubtitles(); });
$('subsSaveSettings').addEventListener('click', async () => {
  const body = { subLang: $('subLangPref').value.trim() };
  if ($('osKey').value.trim()) body.osdbKey = $('osKey').value.trim();
  const r = await api('/api/settings', { method: 'PATCH', body });
  state.osdb = r.osdb;
  state.subLang = r.subLang;
  $('osKey').value = '';
  toast('Subtitle settings saved');
  toggleSubsPanel(true);
});
for (const [k, text] of [['ok', 'likely plays'], ['warn', 'may not play in every browser'], ['bad', "format browsers can't play"], ['offline', 'offline or not responding']]) {
  const item = document.createElement('span');
  item.className = 'legend-item';
  item.append(icon(k, `st st-${k}`), document.createTextNode(text));
  $('legend').append(item);
}

$('regionFilter').addEventListener('change', () => {
  renderRegionPicker();
  localStorage.setItem('ptv.region', $('regionFilter').value);
  renderGroups();
  applyFilters();
});
$('favToggle').addEventListener('click', () => {
  state.favOnly = !state.favOnly;
  $('favToggle').classList.toggle('active', state.favOnly);
  setButton($('favToggle'), state.favOnly ? 'starFilled' : 'star', 'Favorites');
  applyFilters();
});

$('checkBtn').addEventListener('click', checkStreams);
$('playableToggle').addEventListener('click', () => {
  state.playableOnly = !state.playableOnly;
  $('playableToggle').classList.toggle('active', state.playableOnly);
  applyFilters();
});

function setSidebar(collapsed) {
  $('shell').classList.toggle('collapsed', collapsed);
  $('sidebarToggle').setAttribute('aria-expanded', String(!collapsed));
  localStorage.setItem('ptv.sidebarCollapsed', collapsed ? '1' : '');
}
setSidebar(!!localStorage.getItem('ptv.sidebarCollapsed'));
$('sidebarToggle').addEventListener('click', () => setSidebar(!$('shell').classList.contains('collapsed')));

$('prevBtn').addEventListener('click', () => step(-1));
$('nextBtn').addEventListener('click', () => step(1));
$('favBtn').addEventListener('click', () => {
  if (!state.playingKey) return;
  if (state.favorites.has(state.playingKey)) state.favorites.delete(state.playingKey);
  else state.favorites.add(state.playingKey);
  saveFavorites();
  updateFavButton();
  hooks.refresh();
  rerenderList();
});
$('copyBtn').addEventListener('click', async () => {
  const idx = currentIndex();
  if (idx < 0) return;
  try {
    await navigator.clipboard.writeText(state.current.items[idx].url);
    toast('Stream URL copied');
  } catch {
    prompt('Stream URL', state.current.items[idx].url);
  }
});

document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || $('addDialog').open) {
    if (e.key === 'Escape' && tag === 'input') e.target.blur();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  switch (e.key) {
    case ' ': e.preventDefault(); video.paused ? video.play() : video.pause(); break;
    case 'ArrowDown': case 'PageDown': e.preventDefault(); step(1); break;
    case 'ArrowUp': case 'PageUp': e.preventDefault(); step(-1); break;
    case 'f': case 'F':
      if (document.fullscreenElement) document.exitFullscreen();
      else video.requestFullscreen().catch(() => {});
      break;
    case 'm': case 'M': video.muted = !video.muted; break;
    case '/': e.preventDefault(); $('topSearch').focus(); break;
    case 'c': case 'C': toggleSubsPanel($('subsPanel').hidden); break;
    case 'p': case 'P': setSidebar(!$('shell').classList.contains('collapsed')); break;
    default: break;
  }
});

// ------------------------------------------------------------------ subtitles
// Added subtitles (files, embedded tracks, OpenSubtitles) are stored by the
// server per entry and shown with <track> elements. Streams that carry their
// own subtitle tracks (HLS) appear in the same menu.

const SUB_SOURCE_LABEL = { file: 'Your file', embedded: 'From the video', opensubtitles: 'OpenSubtitles' };

function currentItem() {
  const idx = currentIndex();
  return idx >= 0 ? state.current.items[idx] : null;
}

function clearSubTracks() {
  for (const t of video.querySelectorAll('track[data-sub]')) t.remove();
  state.subs = [];
}

// ---- preferred language (English unless changed in the subtitle settings)

const LANG_CODES = { eng: 'en', english: 'en', spa: 'es', spanish: 'es', por: 'pt', portuguese: 'pt', fre: 'fr', fra: 'fr', french: 'fr',
  ger: 'de', deu: 'de', german: 'de', ita: 'it', italian: 'it', dut: 'nl', nld: 'nl', jpn: 'ja', japanese: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', rus: 'ru' };
function langCode(v) {
  const s = String(v || '').trim().toLowerCase().split(/[-_ (]/)[0];
  return LANG_CODES[s] || s;
}
const preferredLang = () => (state.subLang === 'off' ? 'en' : langCode(state.subLang || 'en'));
// Goes by the language tag, or by the label when there is no tag ("English").
function isPreferred(lang, label) {
  const code = langCode(lang);
  return code && code !== 'und' ? code === preferredLang() : langCode(label) === preferredLang();
}

async function loadSubtitles(item) {
  clearSubTracks();
  state.autoSub = false;
  if (!item || !state.current) return;
  try {
    const r = await api(`/api/playlists/${srcOf(item).id}/subs?url=${encodeURIComponent(item.url)}`);
    if (currentItem() !== item) return;
    state.subs = r.added || [];
    for (const sub of state.subs) {
      const tr = document.createElement('track');
      tr.kind = 'subtitles';
      tr.label = sub.label;
      if (sub.lang) tr.srclang = sub.lang;
      tr.src = `/subtitles/${sub.id}.vtt`;
      tr.dataset.sub = sub.id;
      tr.addEventListener('load', tidyCues);
      video.append(tr);
    }
    // What was picked for this video last time, otherwise the preferred language.
    const last = localStorage.getItem(`ptv.sub.${item.url}`);
    if (last === 'off') selectSubtitle('off', false);
    else if (last && last.startsWith('stream:')) selectSubtitle(last, false);
    else if (last && state.subs.some((x) => x.id === last)) selectSubtitle(`added:${last}`, false);
    else { state.autoSub = state.subLang !== 'off'; autoSubtitle(); }
  } catch { /* no subtitles */ }
  renderSubsList();
}

// Turn on subtitles in the preferred language, unless the viewer chose otherwise.
function autoSubtitle() {
  if (!state.autoSub) return false;
  const mine = subtitleTracks().filter((t) => isPreferred(t.track.language, t.label));
  const pick = mine.find((t) => !/forced|comment/i.test(t.label)) || mine[0];
  if (pick && pick.key !== state.subChoice) selectSubtitle(pick.key, false);
  return !!pick;
}

// Audio and subtitle tracks inside a file on this computer or in a torrent.
const PLAYABLE_AUDIO = /^(aac|mp3|opus|vorbis|flac|pcm)/;
async function loadTracks(item, index) {
  if (!state.ffmpeg || !(isLocal(item.url) || item.url.startsWith('torrent:'))) return;
  const mine = session;
  let r;
  try { r = await api(`/api/playlists/${srcOf(item).id}/subs?url=${encodeURIComponent(item.url)}&embedded=1`); } catch { return; }
  if (mine !== session || !r.embedded || !r.embedded.available) return;
  state.tracks = { url: item.url, audio: r.embedded.audio, subs: r.embedded.tracks, duration: r.embedded.duration, onDisk: r.onDisk };
  renderAudioList();
  if (state.audio === undefined && !(state.attempt && state.attempt.transcode) && !video.webkitCurrentPlaybackTargetIsWireless) {
    const saved = localStorage.getItem(`ptv.audio.${item.url}`);
    const want = saved !== null && r.embedded.audio[saved] ? Number(saved) : r.audio;
    if (needsRemux(item, want)) return play(index, { audio: want }); // starts again with the right sound
  }
  useEmbeddedSubtitles(item);
}

function needsRemux(item, n) {
  const a = n !== undefined && state.ffmpeg && state.tracks && state.tracks.url === item.url && state.tracks.audio[n];
  return !!a && (n > 0 || !PLAYABLE_AUDIO.test(a.codec));
}

// Subtitles inside the file are taken out once the whole file is on disk,
// because ffmpeg has to read it from start to end.
async function useEmbeddedSubtitles(item) {
  if (!state.autoSub || autoSubtitle()) return;
  const mine = session;
  const found = state.tracks.subs.filter((t) => t.text && isPreferred(t.lang, t.title));
  const t = found.find((x) => !/forced|comment/i.test(x.title)) || found[0];
  if (!t) return;
  if (!state.tracks.onDisk) { state.subsWhenDone = item.url; return; }
  state.subsWhenDone = '';
  try {
    await api(`/api/playlists/${srcOf(item).id}/subs/embedded?url=${encodeURIComponent(item.url)}`, { method: 'POST',
      body: { n: t.n, lang: t.lang, label: [t.title, t.lang.toUpperCase()].filter(Boolean).join(' · ') } });
    if (mine === session) await loadSubtitles(item);
  } catch { /* the menu still offers every track */ }
}

// ---- audio menu

function audioChoices() {
  if (engine && engine.hls && engine.hls.audioTracks.length > 1) {
    return engine.hls.audioTracks.map((t, n) => ({ label: t.name || t.lang || `Track ${n + 1}`, note: (t.lang || '').toUpperCase(), on: n === engine.hls.audioTrack, pick: () => { engine.hls.audioTrack = n; } }));
  }
  if (video.audioTracks && video.audioTracks.length > 1) {
    return [...video.audioTracks].map((t, n) => ({ label: t.label || t.language || `Track ${n + 1}`, note: '', on: t.enabled, pick: () => { [...video.audioTracks].forEach((x, k) => { x.enabled = k === n; }); renderAudioList(); } }));
  }
  const item = currentItem();
  if (!item || !state.tracks || state.tracks.url !== item.url || state.tracks.audio.length < 2) return [];
  return state.tracks.audio.map((a) => ({
    label: a.title || (a.lang ? new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' }).of(a.lang) : `Track ${a.n + 1}`), note: a.codec.toUpperCase(), on: a.n === (state.audio || 0),
    pick: () => {
      localStorage.setItem(`ptv.audio.${item.url}`, a.n);
      hooks.remember();
      play(currentIndex(), { audio: a.n });
    },
  }));
}

function renderAudioList() {
  const list = audioChoices();
  $('audioBox').hidden = list.length < 2;
  $('audioList').innerHTML = '';
  for (const a of list) {
    const li = document.createElement('li');
    if (a.on) li.className = 'selected';
    const l = document.createElement('span');
    l.className = 'label';
    l.textContent = a.label;
    const n = document.createElement('span');
    n.className = 'note';
    n.textContent = a.note;
    li.append(l, n);
    li.addEventListener('click', a.pick);
    $('audioList').append(li);
  }
}

// Safari can switch a file's audio track itself.
video.addEventListener('loadedmetadata', () => {
  const list = video.audioTracks ? [...video.audioTracks] : [];
  const want = list.findIndex((t) => isPreferred(t.language, t.label));
  if (list.length > 1 && want >= 0) list.forEach((t, k) => { t.enabled = k === want; });
  renderAudioList();
});

// All selectable tracks: added ones plus the stream's own.
function subtitleTracks() {
  const out = [];
  for (const t of video.textTracks) {
    if (t.kind !== 'subtitles' && t.kind !== 'captions') continue;
    const el = [...video.querySelectorAll('track[data-sub]')].find((x) => x.track === t);
    if (el) {
      const sub = (state.subs || []).find((x) => x.id === el.dataset.sub);
      out.push({ key: `added:${el.dataset.sub}`, track: t, label: t.label || 'Subtitles', note: sub ? SUB_SOURCE_LABEL[sub.source] || '' : '', sub });
    } else {
      out.push({ key: `stream:${t.language}|${t.label}`, track: t, label: t.label || t.language || 'Subtitles', note: 'In the stream' });
    }
  }
  return out;
}

function selectSubtitle(key, remember = true) {
  state.subChoice = key;
  for (const s of subtitleTracks()) s.track.mode = s.key === key ? 'showing' : 'disabled';
  const item = currentItem();
  if (remember) state.autoSub = false;
  if (remember && item) localStorage.setItem(`ptv.sub.${item.url}`, key.replace(/^added:/, ''));
  $('subsBtn').classList.toggle('on', key !== 'off');
  renderSubsList();
  // On AirPlay, subtitles travel inside the stream, so the TV's source changes with them.
  if (video.webkitCurrentPlaybackTargetIsWireless && remember) onAirplayChange(true).catch((err) => toast(err.message));
}

// Subtitles always sit centered at the bottom, whatever position the file asks
// for. The gap below them is set in style.css (text-track-container).
const tidiedCues = new WeakSet();
function tidyCues() {
  for (const { track } of subtitleTracks()) {
    if (track.mode !== 'showing') continue;
    for (const cue of track.cues || []) {
      if (tidiedCues.has(cue)) continue;
      tidiedCues.add(cue);
      try {
        cue.region = null;
        cue.align = 'center';
        cue.position = 'auto';
        cue.size = 90;
        cue.snapToLines = true;
        cue.line = 'auto';
      } catch { /* a track the browser draws itself */ }
    }
  }
}
for (const event of ['progress', 'timeupdate', 'seeking']) video.addEventListener(event, tidyCues);

// Re-apply the chosen track after the engine reloads the video.
function reapplySubtitle() {
  if (state.subChoice) for (const s of subtitleTracks()) s.track.mode = s.key === state.subChoice ? 'showing' : 'disabled';
}
video.addEventListener('loadedmetadata', reapplySubtitle);
video.textTracks.addEventListener('addtrack', () => { reapplySubtitle(); autoSubtitle(); renderSubsList(); });

function renderSubsList() {
  const list = $('subsList');
  if (!list) return;
  list.innerHTML = '';
  const mk = (key, label, note, sub) => {
    const li = document.createElement('li');
    li.className = (state.subChoice || 'off') === key ? 'selected' : '';
    const l = document.createElement('span');
    l.className = 'label';
    l.textContent = label;
    li.append(l);
    if (note) {
      const n = document.createElement('span');
      n.className = 'note';
      n.textContent = note;
      li.append(n);
    }
    if (sub) {
      const rm = document.createElement('button');
      rm.className = 'ghost tiny';
      rm.title = 'Remove these subtitles';
      rm.append(icon('close'));
      rm.addEventListener('click', async (e) => {
        e.stopPropagation();
        const item = currentItem();
        await api(`/api/playlists/${srcOf(item).id}/subs/${sub.id}?url=${encodeURIComponent(item.url)}`, { method: 'DELETE' });
        if (state.subChoice === key) state.subChoice = 'off';
        await loadSubtitles(item);
      });
      li.append(rm);
    }
    li.addEventListener('click', () => selectSubtitle(key));
    list.append(li);
  };
  mk('off', 'Off', '');
  for (const s of subtitleTracks()) mk(s.key, s.label, s.note, s.sub);
}

function toggleSubsPanel(open) {
  const panel = $('subsPanel');
  panel.hidden = !open;
  $('subsBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    renderSubsList();
    renderAudioList();
    $('osKey').value = '';
    $('osKey').placeholder = state.osdb ? (state.osdbFromEnv ? 'Set by OSDB_API_KEY' : 'Saved. Type a new key to replace it') : 'Free key from opensubtitles.com/consumers';
    $('subLangPref').value = state.subLang || '';
    const item = currentItem();
    $('osQuery').value = item ? cleanTitle(item.name) : '';
    $('osLang').value = preferredLang();
    $('subsSettings').hidden = state.osdb && !!state.subLang;
  }
}

// "The.Matrix.1999.1080p.BluRay.x264" -> "The Matrix 1999"
function cleanTitle(name) {
  return name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ')
    .replace(/\b(1080p|720p|2160p|480p|4k|uhd|hdr|bluray|brrip|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|aac|ac3|dts|proper|repack|extended)\b.*$/i, '')
    .replace(/\s*[\[(].*?[\])]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

async function uploadSubtitleFile(file) {
  const item = currentItem();
  if (!item) { toast('Start playing something first, then add subtitles to it.'); return; }
  const res = await fetch(`/api/playlists/${srcOf(item).id}/subs/file?url=${encodeURIComponent(item.url)}`, {
    method: 'POST', headers: { 'x-filename': encodeURIComponent(file.name) }, body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || 'Could not add those subtitles'); return; }
  await loadSubtitles(item);
  const added = state.subs[state.subs.length - 1];
  if (added) selectSubtitle(`added:${added.id}`);
  toast(`Subtitles added: ${file.name}`);
}

async function showEmbedded() {
  const box = $('subsEmbedded');
  box.hidden = !box.hidden;
  $('subsSearch').hidden = true;
  if (box.hidden) return;
  const item = currentItem();
  if (!item) { box.textContent = 'Start playing something first.'; return; }
  if (!state.ffmpeg) { box.textContent = 'Reading subtitles from inside a video needs ffmpeg (Mac: brew install ffmpeg, Windows: winget install ffmpeg).'; return; }
  box.textContent = 'Looking inside the video…';
  try {
    const r = await api(`/api/playlists/${srcOf(item).id}/subs?url=${encodeURIComponent(item.url)}&embedded=1`);
    const tracks = (r.embedded && r.embedded.tracks) || [];
    box.innerHTML = '';
    if (!tracks.length) { box.textContent = 'This video has no subtitle tracks inside it.'; return; }
    const ul = document.createElement('ul');
    ul.className = 'subs-results';
    for (const t of tracks) {
      const li = document.createElement('li');
      const label = [t.title, t.lang && t.lang.toUpperCase()].filter(Boolean).join(' · ') || `Track ${t.n + 1}`;
      const l = document.createElement('span');
      l.className = 'label';
      l.textContent = label;
      const n = document.createElement('span');
      n.className = 'note';
      n.textContent = t.text ? t.codec : `${t.codec} (picture-based, can't convert)`;
      li.append(l, n);
      if (t.text) {
        const b = document.createElement('button');
        b.className = 'ghost tiny';
        b.title = 'Use this track';
        b.append(icon('download'));
        b.addEventListener('click', async () => {
          b.disabled = true;
          n.textContent = 'Extracting…';
          try {
            await api(`/api/playlists/${srcOf(item).id}/subs/embedded?url=${encodeURIComponent(item.url)}`, { method: 'POST', body: { n: t.n, lang: t.lang, label } });
            await loadSubtitles(item);
            const added = state.subs[state.subs.length - 1];
            if (added) selectSubtitle(`added:${added.id}`);
            n.textContent = 'Added';
          } catch (err) { n.textContent = err.message; b.disabled = false; }
        });
        li.append(b);
      }
      ul.append(li);
    }
    box.append(ul);
  } catch (err) {
    box.textContent = err.message;
  }
}

async function searchOpenSubtitles() {
  const item = currentItem();
  const out = $('osResults');
  out.innerHTML = '<li class="muted">Searching…</li>';
  try {
    const q = new URLSearchParams({ query: $('osQuery').value.trim(), languages: $('osLang').value.trim() });
    if (item) q.set('url', item.url);
    const results = await api(`/api/opensubtitles/search?${q}`);
    out.innerHTML = '';
    if (!results.length) { out.innerHTML = '<li class="muted">Nothing found. Try a shorter title or another language.</li>'; return; }
    for (const r of results) {
      const li = document.createElement('li');
      const l = document.createElement('span');
      l.className = 'label';
      l.textContent = r.release || r.name;
      l.title = r.name;
      const n = document.createElement('span');
      n.className = 'note';
      n.textContent = [r.lang.toUpperCase(), r.hashMatch ? 'exact match' : '', `${r.downloads}↓`].filter(Boolean).join(' · ');
      const b = document.createElement('button');
      b.className = 'ghost tiny';
      b.title = 'Download and use';
      b.append(icon('download'));
      b.addEventListener('click', async () => {
        if (!item) { toast('Start playing something first.'); return; }
        b.disabled = true;
        n.textContent = 'Downloading…';
        try {
          await api(`/api/playlists/${srcOf(item).id}/subs/opensubtitles?url=${encodeURIComponent(item.url)}`, { method: 'POST', body: { fileId: r.fileId, lang: r.lang, label: `${r.lang.toUpperCase()} · ${r.release || r.name}`.slice(0, 80) } });
          await loadSubtitles(item);
          const added = state.subs[state.subs.length - 1];
          if (added) selectSubtitle(`added:${added.id}`);
          n.textContent = 'Added';
        } catch (err) { n.textContent = err.message; b.disabled = false; }
      });
      li.append(l, n, b);
      out.append(li);
    }
  } catch (err) {
    out.innerHTML = '';
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = err.message;
    out.append(li);
  }
}

// ------------------------------------------------------------------ free sources
// Each tab has free sources (see sources.js on the server): the Internet Archive,
// official YouTube and Vimeo channels, open-movie and public archives, and
// services that only play in their own apps. "All free sources" searches every
// playable one at once; the picker narrows it to one.

const archive = { kind: '', q: null, source: 'all', collection: '', sort: '', page: 1, total: 0, loading: false, run: 0, collections: null, defaults: {}, sources: {}, youtubeKey: false };
const ARCHIVE_TEXT = {
  movies: { title: 'Free films', sub: 'Films that studios, filmmakers and archives give away themselves', search: 'Search titles, genres, directors', noun: 'films' },
  docs: { title: 'Free documentaries', sub: 'Documentaries that broadcasters, filmmakers and archives give away themselves', search: 'Search topics, titles, people', noun: 'documentaries' },
  tv: { title: 'Free shows', sub: 'Episodes that rights holders and broadcasters give away themselves', search: 'Search shows and episodes', noun: 'shows' },
};
const TYPE_LABEL = { youtube: 'YouTube channel', vimeo: 'Vimeo channel', feed: 'Short films', commons: 'Files', loc: 'Files', archive: 'Files', link: 'Opens their site' };

function showBrowse(which) {
  state.browsing = which;
  $('channelView').hidden = true;
  $('archiveView').hidden = which !== 'archive';
  $('freeView').hidden = which !== 'free';
  hooks.view();
  renderPlaylists();
  hooks.syncSearch();
}

function openArchive(q = null, source = null) {
  const kind = ARCHIVE_TEXT[state.section] ? state.section : 'movies';
  showBrowse('archive');
  const t = ARCHIVE_TEXT[kind];
  $('archiveTitle').textContent = t.title;
  $('archiveSearch').placeholder = t.search;
  Promise.all([loadArchiveCollections(), loadSources(kind)]).then(() => {
    const fresh = archive.kind !== kind;
    if (fresh) {
      archive.kind = kind;
      fillSourcePicker();
      fillArchiveCollections();
      $('archiveSearch').value = '';
    }
    if (source && $('archiveSource').querySelector(`option[value="${source}"]`)) { $('archiveSource').value = source; sourceChanged(false); }
    if (q !== null) $('archiveSearch').value = q;
    updateSourceText();
    if (fresh || q !== null || source || archive.q === null) archiveSearch();
  }).catch((err) => toast(err.message));
}

function closeArchive() {
  if (!state.browsing) return;
  state.browsing = false;
  $('archiveView').hidden = true;
  $('freeView').hidden = true;
  $('channelView').hidden = false;
  hooks.syncSearch();
}

async function loadArchiveCollections() {
  if (archive.collections) return;
  const data = await api('/api/archive/collections');
  archive.collections = data.collections;
  archive.defaults = data.defaults || {};
  $('archiveSort').value = localStorage.getItem('ptv.archiveSort') || 'popular';
  if (!$('archiveSort').value) $('archiveSort').value = 'popular';
}

async function loadSources(kind) {
  if (archive.sources[kind]) return;
  const data = await api(`/api/sources?kind=${kind}`);
  archive.sources[kind] = data.sources;
  archive.youtubeKey = data.youtubeKey;
}

function fillArchiveCollections() {
  const sel = $('archiveCollection');
  sel.innerHTML = '';
  for (const c of archive.collections.filter((x) => x.kind === archive.kind)) sel.append(new Option(c.name, c.id));
  sel.value = localStorage.getItem(`ptv.archiveColl3.${archive.kind}`) || archive.defaults[archive.kind] || '';
  if (!sel.value && sel.options.length) sel.selectedIndex = 0;
}

// The picker: every free source, those that play here first.
function fillSourcePicker() {
  const sel = $('archiveSource');
  sel.innerHTML = '';
  const list = archive.sources[archive.kind] || [];
  const playable = list.filter((s) => s.type !== 'link');
  sel.append(new Option(`All free sources (${playable.length})`, 'all'));
  const groups = [
    ['Play here', playable],
    ['Opens their own site or app', list.filter((s) => s.type === 'link')],
  ];
  for (const [label, items] of groups) {
    if (!items.length) continue;
    const g = document.createElement('optgroup');
    g.label = label;
    for (const s of items) g.append(new Option(s.name, s.id));
    sel.append(g);
  }
  sel.value = localStorage.getItem(`ptv.source.${archive.kind}`) || 'all';
  if (!sel.value) sel.value = 'all';
  sourceChanged(false);
}

function currentSource() {
  return (archive.sources[archive.kind] || []).find((s) => s.id === $('archiveSource').value) || null;
}

// Collections only exist on the Internet Archive; sorting means nothing for a link.
function sourceChanged(save = true) {
  const src = currentSource();
  if (save) localStorage.setItem(`ptv.source.${archive.kind}`, $('archiveSource').value);
  $('archiveCollection').hidden = !src || src.type !== 'archive';
  $('archiveSort').hidden = !!src && src.type === 'link';
  updateSourceText();
}

function updateSourceText() {
  const src = currentSource();
  const t = ARCHIVE_TEXT[archive.kind] || ARCHIVE_TEXT.movies;
  $('archiveSub').textContent = src ? src.about : t.sub;
  $('archiveSearch').placeholder = src ? `Search ${src.name}` : `Search all free ${t.noun}  ·  ${t.search.replace(/^Search /, '')}`;
}

// ------------------------------------------------------------------ free channels

async function openFreeChannels() {
  showBrowse('free');
  const list = $('freeList');
  list.innerHTML = '';
  list.append(archiveNote('Loading…'));
  try {
    const { sources } = await api('/api/free-channels');
    list.innerHTML = '';
    for (const src of sources) list.append(freeRow(src));
  } catch (err) {
    list.innerHTML = '';
    list.append(archiveNote(err.message));
  }
}

function freeRow(src) {
  const li = document.createElement('li');
  li.className = 'film free';
  const ico = icon('tv', 'free-ico');
  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = src.name;
  const desc = document.createElement('div');
  desc.className = 'desc';
  desc.textContent = src.about;
  const btn = document.createElement('button');
  btn.className = 'play-btn';
  if (src.playlistId) {
    setButton(btn, 'play', 'Open');
    btn.addEventListener('click', () => loadPlaylists(src.playlistId).catch((err) => toast(err.message)));
  } else {
    setButton(btn, 'plus', 'Add channels');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      setButton(btn, 'checking', 'Adding…');
      try {
        const pl = await api('/api/playlists', { method: 'POST', body: { name: src.name, source: src.url } });
        toast(`Added ${src.name} (${pl.count} channels)`);
        await loadPlaylists(pl.id);
      } catch (err) {
        toast(err.message);
        btn.disabled = false;
        setButton(btn, 'plus', 'Add channels');
      }
    });
  }
  info.append(name, desc, btn);
  li.append(ico, info);
  return li;
}

async function archiveSearch(more = false) {
  const list = $('archiveList');
  const run = ++archive.run;
  if (!more) {
    archive.q = $('archiveSearch').value.trim();
    archive.source = $('archiveSource').value || 'all';
    archive.collection = $('archiveCollection').value;
    archive.sort = $('archiveSort').value;
    archive.page = 1;
    list.innerHTML = '';
    $('archiveCount').textContent = '';
    list.append(archiveNote(archive.source === 'all' ? 'Searching every free source…' : 'Loading…'));
  } else archive.page++;
  archive.loading = true;
  const noun = ARCHIVE_TEXT[archive.kind].noun;
  try {
    const params = new URLSearchParams({ kind: archive.kind, source: archive.source, q: archive.q, collection: archive.collection, sort: archive.sort, page: archive.page });
    const data = await api(`/api/sources/search?${params}`);
    if (run !== archive.run) return;
    archive.total = data.total;
    for (const el of list.querySelectorAll('li.note, li.more, li.src-notes')) el.remove();
    for (const film of data.items) list.append(archiveRow(film));
    const shown = list.querySelectorAll('li.film:not(.channel-row)').length;
    $('archiveCount').textContent = data.total ? `${shown} of ${data.total.toLocaleString()} ${noun}` : '';
    const src = currentSource();
    if (!shown && !(src && src.type === 'link')) {
      list.append(archiveNote(archive.q ? `Nothing matches “${archive.q}” here. Try another source or fewer words.` : `No ${noun} found.`));
    }
    const more = archive.source === 'all' ? data.more : shown < data.total && data.items.length;
    if (more) {
      const li = document.createElement('li');
      li.className = 'more';
      const b = document.createElement('button');
      b.textContent = 'Show more';
      b.addEventListener('click', () => { b.disabled = true; archiveSearch(true); });
      li.append(b);
      list.append(li);
    }
    if (!more) list.append(...sourceNotes(data));
    else if (archive.page === 1) list.querySelector('li.more').before(...sourceNotes(data));
  } catch (err) {
    if (run !== archive.run) return;
    for (const el of list.querySelectorAll('li.note, li.more')) el.remove();
    list.append(archiveNote(err.message));
  } finally {
    if (run === archive.run) archive.loading = false;
  }
}

// Under the results: sources that didn't answer, the YouTube key offer, and
// services that only play on their own site (with a search link when they have one).
function sourceNotes(data) {
  const out = [];
  if (archive.page > 1) return out;
  if (data.errors && data.errors.length) {
    out.push(archiveNote(`Couldn't reach ${data.errors.map((e) => e.name).join(', ')} just now (${data.errors[0].error}). The rest are shown.`));
  }
  if (data.partial && !archive.youtubeKey) out.push(youtubeKeyRow());
  if (data.links && data.links.length) {
    const head = document.createElement('li');
    head.className = 'note src-head';
    head.textContent = data.links.length > 1 ? 'Also free, in their own apps or sites' : 'This one plays on its own site';
    out.push(head);
    for (const l of data.links) out.push(linkRow(l));
  }
  for (const el of out) el.classList.add('src-notes');
  return out;
}

function youtubeKeyRow() {
  const li = document.createElement('li');
  li.className = 'note yt-key';
  const p = document.createElement('div');
  p.textContent = "YouTube channels show their latest 15 videos. To search each channel's full catalogue, add a free YouTube Data API key (console.cloud.google.com → YouTube Data API v3 → Credentials).";
  const row = document.createElement('div');
  row.className = 'row';
  const input = document.createElement('input');
  input.type = 'password';
  input.placeholder = 'YouTube API key';
  input.autocomplete = 'off';
  const b = document.createElement('button');
  b.className = 'ghost';
  b.textContent = 'Save';
  b.addEventListener('click', async () => {
    if (!input.value.trim()) return;
    b.disabled = true;
    try {
      const r = await api('/api/settings', { method: 'PATCH', body: { youtubeKey: input.value.trim() } });
      archive.youtubeKey = r.youtubeKey;
      toast('YouTube key saved');
      archiveSearch();
    } catch (err) { toast(err.message); b.disabled = false; }
  });
  row.append(input, b);
  li.append(p, row);
  return li;
}

function linkRow(l) {
  const li = document.createElement('li');
  li.className = 'film free link-row';
  const ico = icon('globe', 'free-ico');
  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = l.name;
  const desc = document.createElement('div');
  desc.className = 'desc';
  desc.textContent = l.about;
  const row = document.createElement('div');
  row.className = 'btn-row';
  const open = (url) => window.open(url, '_blank', 'noopener');
  cardAction(li, () => open(l.site), `Open ${l.name}`);
  if (l.searchUrl) {
    const sb = document.createElement('a');
    sb.className = 'text-link';
    sb.href = l.searchUrl;
    sb.target = '_blank';
    sb.rel = 'noopener';
    sb.append(icon('search'), document.createTextNode(`Search there for “${archive.q}”`));
    row.append(sb);
  }
  info.append(name, desc);
  if (l.searchUrl) info.append(row);
  li.append(ico, info);
  return li;
}

function archiveNote(text) {
  const li = document.createElement('li');
  li.className = 'note';
  li.textContent = text;
  return li;
}

// Every result looks the same: a 16:9 picture with its length in the corner, then
// the title, the source, and views and upload date. The description shows on hover.
function archiveRow(film) {
  const li = document.createElement('li');
  li.className = 'film vcard';
  if (film.channel) li.classList.add('channel-row');
  li.dataset.key = film.key || film.id;
  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => { img.remove(); thumb.classList.add('empty'); };
  if (film.thumb) { img.src = film.thumb; thumb.append(img); } else thumb.classList.add('empty');
  thumb.prepend(icon(film.play === 'link' ? 'globe' : 'film', 'thumb-ico'));
  const badge = film.seconds > 0 ? clock(film.seconds) : film.runtime;
  if (badge) {
    const d = document.createElement('span');
    d.className = 'duration';
    d.textContent = badge;
    thumb.append(d);
  }
  if (film.quality && /^(2160|4320)p$|^(1[4-9]\d\d|[2-9]\d\d\d)p$/.test(film.quality)) {
    const q = document.createElement('span');
    q.className = 'q-badge';
    q.textContent = '4K';
    thumb.append(q);
  }
  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = film.title;
  const src = document.createElement('div');
  src.className = 'src-line';
  src.textContent = [film.sourceName || currentSource()?.name, film.year].filter(Boolean).join(' · ');
  const meta = document.createElement('div');
  meta.className = 'meta-line';
  if (film.downloads) {
    const v = document.createElement('span');
    v.append(icon('play'), document.createTextNode(compactNumber(film.downloads)));
    meta.append(v);
  }
  const ago = timeAgo(film.uploaded);
  if (ago) { const t = document.createElement('span'); t.textContent = ago; t.title = `Uploaded ${film.uploaded}`; meta.append(t); }
  if (film.play === 'link') { const t = document.createElement('span'); t.textContent = 'Opens their site'; meta.append(t); }
  info.append(name, src);
  if (meta.childNodes.length) info.append(meta);
  if (film.description) {
    const desc = document.createElement('div');
    desc.className = 'desc';
    desc.textContent = film.description;
    info.append(desc);
  }
  // The whole card plays (or opens the site); there is no separate button.
  const go = () => {
    if (li.getAttribute('aria-busy') === 'true') return;
    if (film.play === 'embed') playEmbed(film, li);
    else if (film.play === 'link') window.open(film.page, '_blank', 'noopener');
    else playFreeFile(film, li);
  };
  cardAction(li, go, film.play === 'link' ? `Open “${film.title}” on its site` : `Play “${film.title}”`);
  li.append(thumb, info);
  return li;
}

function clock(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0');
}

function compactNumber(n) {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0).toLowerCase();
}

function timeAgo(date) {
  const t = Date.parse(date ? `${date}T12:00:00` : '');
  if (Number.isNaN(t)) return '';
  const days = Math.max(0, Math.floor((Date.now() - t) / 86400000));
  if (days === 0) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} mo ago`;
  const years = Math.floor(days / 365.25);
  return `${years} ${years === 1 ? 'yr' : 'yrs'} ago`;
}

function markBrowsePlaying(li) {
  for (const el of $('archiveList').querySelectorAll('li.playing')) el.classList.remove('playing');
  if (li) li.classList.add('playing');
}

// Internet Archive, Wikimedia Commons and Library of Congress files are saved to
// a playlist of the tab, then played from there like any other entry.
// A card that acts as one button: click, Enter or Space.
function cardAction(li, go, label) {
  li.classList.add('card');
  li.tabIndex = 0;
  li.setAttribute('role', 'button');
  li.setAttribute('aria-label', label);
  li.addEventListener('click', (e) => { if (!e.target.closest('a, button')) go(); });
  li.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === li) { e.preventDefault(); go(); } });
}

async function playFreeFile(film, li) {
  li.setAttribute('aria-busy', 'true');
  try {
    const res = film.play === 'archive'
      ? await api('/api/archive/add', { method: 'POST', body: { id: film.id, kind: archive.kind } })
      : await api('/api/sources/add', { method: 'POST', body: { source: film.source, id: film.id, kind: archive.kind } });
    state.current = await api(`/api/playlists/${res.playlist.id}`);
    annotateRegions(state.current);
    state.guide = {};
    state.guideInfo = null;
    setGuideLayout(false);
    localStorage.setItem(`ptv.lastPlaylist.${archive.kind}`, res.playlist.id);
    applyFilters();
    play(res.index);
    markBrowsePlaying(li);
    state.playlists = await api('/api/playlists');
    renderPlaylists();
  } catch (err) {
    toast(err.message);
  } finally {
    li.removeAttribute('aria-busy');
  }
}

// YouTube and Vimeo videos play in the site's own embedded player, over the video area.
function playEmbed(film, li) {
  session++;
  stopEngine();
  video.pause();
  video.removeAttribute('src');
  video.load();
  showOverlay('');
  state.playingKey = null;
  markPlaying();
  const frame = $('embedFrame');
  frame.src = film.embed;
  frame.hidden = false;
  hooks.embed(film.title);
  $('npTitle').textContent = film.title;
  const meta = $('npMeta');
  meta.innerHTML = '';
  meta.append(document.createTextNode([film.sourceName, film.via ? `${film.via} player` : ''].filter(Boolean).join(' · ')));
  if (film.page) {
    const a = document.createElement('a');
    a.href = film.page;
    a.target = '_blank';
    a.rel = 'noopener';
    a.className = 'np-link';
    a.textContent = `Open on ${film.via || 'site'}`;
    meta.append(document.createTextNode(' · '), a);
  }
  const logo = $('npLogo');
  if (film.thumb) { logo.src = film.thumb; logo.hidden = false; } else logo.hidden = true;
  $('npGuide').hidden = true;
  $('torrentStats').hidden = true;
  markBrowsePlaying(li);
}

function closeEmbed() {
  const frame = $('embedFrame');
  if (frame.hidden) return;
  frame.src = 'about:blank';
  frame.hidden = true;
}

let archiveTimer;
$('archiveSearch').addEventListener('input', () => {
  clearTimeout(archiveTimer);
  archiveTimer = setTimeout(() => archiveSearch(), 450);
});
$('archiveSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(archiveTimer); archiveSearch(); } });
$('archiveSource').addEventListener('change', () => { sourceChanged(); archiveSearch(); });
$('archiveCollection').addEventListener('change', () => { localStorage.setItem(`ptv.archiveColl3.${archive.kind}`, $('archiveCollection').value); archiveSearch(); });
$('archiveSort').addEventListener('change', () => { localStorage.setItem('ptv.archiveSort', $('archiveSort').value); archiveSearch(); });

// ------------------------------------------------------------------ torrents

async function addTorrent(fileOrMagnet, name = '') {
  let res;
  if (typeof fileOrMagnet === 'string') {
    res = await fetch('/api/torrents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ magnet: fileOrMagnet, name }) });
  } else {
    res = await fetch('/api/torrents', { method: 'POST', headers: { 'content-type': 'application/x-bittorrent', 'x-filename': encodeURIComponent(fileOrMagnet.name) }, body: fileOrMagnet });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res, data);
  toast(data.existed ? `${data.name} is already in your playlists` : `Added ${data.name} (${data.count} file${data.count === 1 ? '' : 's'})`);
  return data;
}

function fmtBytes(n) {
  if (!n && n !== 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

// ---- download progress: a bar under each torrent in the rail, one under each of
// its files, and the details under the player.

function downloadBar(hash) {
  const el = document.createElement('div');
  el.className = 'pl-dl';
  el.dataset.hash = hash;
  el.innerHTML = '<div class="bar"><i></i></div><span></span>';
  return el;
}

function paintRailBar(el) {
  const st = state.torrents[el.dataset.hash];
  el.hidden = !st || st.done;
  // A filled dot takes the magnet's place once everything is downloaded.
  const ico = el.parentElement && el.parentElement.querySelector('.pl-ico');
  const done = !!st && st.done;
  if (ico && ico.classList.contains('done') !== done) {
    const now = icon(done ? 'dot' : 'magnet', `pl-ico${done ? ' done' : ''}`);
    if (done) now.title = 'Downloaded';
    ico.replaceWith(now);
  }
  if (el.hidden) return;
  const pct = Math.floor(st.progress * 100);
  el.querySelector('i').style.width = `${pct}%`;
  el.lastChild.textContent = !st.ready ? 'Finding peers…' : `${pct}% · ${st.note || (st.down ? `${fmtBytes(st.down)}/s` : st.peers ? 'Starting…' : 'No peers yet')}`;
}

function fileProgress(m) {
  const st = state.torrents[m[1].toLowerCase()];
  return !st ? 0 : st.done ? 1 : st.files[Number(m[2])] || 0;
}

function paintFileBar(el) {
  const p = fileProgress([null, el.dataset.hash, el.dataset.file]);
  el.hidden = p === 1 || !state.torrents[el.dataset.hash];
  el.querySelector('i').style.width = `${p * 100}%`;
  el.lastChild.textContent = p ? `${Math.floor(p * 100)}%` : 'Queued';
}

let torrentTimer = null;
async function updateDownloads() {
  clearTimeout(torrentTimer);
  const any = state.playlists.some((p) => p.torrent);
  if (!any) { $('torrentStats').hidden = true; return; }
  let r;
  try { r = await api('/api/torrents'); } catch { torrentTimer = setTimeout(updateDownloads, 5000); return; }
  clearTimeout(torrentTimer);
  state.torrents = r.stats;
  for (const el of document.querySelectorAll('.pl-dl')) paintRailBar(el);
  for (const el of document.querySelectorAll('.mcard .dl:not([hidden])')) {
    paintFileBar(el);
    if (!el.hidden || !state.torrents[el.dataset.hash]) continue;
    // Just finished: the card can show a still now.
    const card = el.closest('.mcard');
    const item = state.current && state.current.items[card.dataset.index];
    if (item && item.url.toLowerCase() === `torrent:${el.dataset.hash}/${el.dataset.file}` && !card.querySelector('img')) {
      card.querySelector('.thumb').prepend(stillImg(item));
    }
  }
  renderTorrentStats(r);
  const busy = state.playlists.some((p) => p.torrent && !(state.torrents[p.torrent.infoHash] || {}).done);
  if (busy) torrentTimer = setTimeout(updateDownloads, 2000);
}

// Peers, speed and progress of the torrent file being played.
function renderTorrentStats(r) {
  const el = $('torrentStats');
  const item = currentItem();
  const m = item && document.body.dataset.playing && /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(item.url);
  if (!m) { el.hidden = true; return; }
  const st = r.stats[m[1].toLowerCase()];
  const p = fileProgress(m);
  if (p === 1 && state.subsWhenDone === item.url) {
    state.subsWhenDone = '';
    loadTracks(item, currentIndex());
  }
  el.hidden = p === 1;
  if (el.hidden) return;
  el.innerHTML = '';
  el.append(icon('magnet'));
  if (!r.available) el.append(document.createTextNode(r.error));
  else if (!st || !st.ready) el.append(document.createTextNode(`Finding peers… ${st ? st.peers : 0} connected`));
  else {
    const subs = state.subsWhenDone === item.url ? ' · subtitles turn on when it finishes' : '';
    el.append(document.createTextNode(`${st.peers} peer${st.peers === 1 ? '' : 's'} · ${fmtBytes(st.down)}/s · ${Math.floor(p * 100)}% of this file downloaded${subs}`));
    const bar = document.createElement('span');
    bar.className = 'tbar';
    const fill = document.createElement('span');
    fill.style.width = `${p * 100}%`;
    bar.append(fill);
    el.append(bar);
  }
}

// ------------------------------------------------------------------ drag and drop

const PLAYLIST_RE = /\.m3u8?$/i;
const VIDEO_RE = /\.(mp4|m4v|mov|webm|mkv|ogv|avi|ts|m2ts|mts|flv|mp3|m4a|aac|ogg|wav|flac)$/i;

function setDropStatus(title, sub, progress) {
  $('dropTitle').textContent = title || 'Drop videos or playlists';
  $('dropSub').textContent = sub || 'or click to browse';
  const bar = $('dropBar');
  bar.hidden = progress == null;
  if (progress != null) bar.firstElementChild.style.width = `${Math.round(progress * 100)}%`;
  $('dropZone').classList.toggle('busy', !!title);
}

function uploadVideo(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('x-filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(file);
  });
}

let busy = false;

async function handleFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  if (busy) { toast('Still adding the last files. Try again in a moment.'); return; }
  busy = true;

  const subFiles = files.filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f.name));
  for (const f of subFiles) await uploadSubtitleFile(f);
  const torrentFiles = files.filter((f) => /\.torrent$/i.test(f.name));
  let lastTorrent = null;
  for (const f of torrentFiles) {
    setDropStatus(`Adding ${f.name}`, 'Fetching torrent details…');
    try { lastTorrent = await addTorrent(f); } catch (err) { toast(`${f.name}: ${err.message}`); }
  }
  if (torrentFiles.length) setDropStatus();
  if (lastTorrent) await loadPlaylists(lastTorrent.id);
  if (subFiles.length + torrentFiles.length === files.length) { busy = false; return; }
  const playlists = files.filter((f) => !subFiles.includes(f) && !torrentFiles.includes(f) && (PLAYLIST_RE.test(f.name) || /mpegurl/i.test(f.type)));
  const videos = files.filter((f) => !playlists.includes(f) && !torrentFiles.includes(f) && !subFiles.includes(f) &&
    (VIDEO_RE.test(f.name) || /^(video|audio)\//.test(f.type)));
  const skipped = files.length - subFiles.length - torrentFiles.length - playlists.length - videos.length;
  const messages = [];
  let selectId = null;
  let playLast = false;

  try {
    for (const f of playlists) {
      setDropStatus(`Adding ${f.name}`, 'Reading playlist…');
      const content = await f.text();
      if (/#EXT-X-(TARGETDURATION|STREAM-INF)/.test(content)) {
        messages.push(`${f.name} is an HLS stream file. Add it with its file path in “+ Add playlist” so its segments can be found.`);
        continue;
      }
      try {
        const pl = await api('/api/playlists', { method: 'POST', body: { name: f.name.replace(PLAYLIST_RE, ''), content } });
        selectId = pl.id;
        messages.push(`Added ${pl.name} (${pl.count} entries)`);
      } catch (err) {
        messages.push(`${f.name}: ${err.message}`);
      }
    }

    for (let i = 0; i < videos.length; i++) {
      const f = videos[i];
      const counter = videos.length > 1 ? ` (${i + 1} of ${videos.length})` : '';
      setDropStatus(`Adding video${counter}`, f.name, 0);
      try {
        await uploadVideo(f, (p) => setDropStatus(`Adding video${counter}`, `${f.name} · ${Math.round(p * 100)}%`, p));
        selectId = 'dropped-videos';
        playLast = true;
      } catch (err) {
        messages.push(`${f.name}: ${err.message}`);
      }
    }
    if (videos.length) messages.push(`${videos.length} video${videos.length > 1 ? 's' : ''} added to Dropped videos`);
    if (skipped) messages.push(`${skipped} file${skipped > 1 ? 's' : ''} skipped (not a video or playlist)`);
  } finally {
    busy = false;
    setDropStatus();
  }

  if (selectId) {
    await loadPlaylists(selectId);
    if (playLast && state.current && state.current.id === 'dropped-videos') {
      play(state.current.items.length - videos.length >= 0 ? state.current.items.length - videos.length : 0);
    }
  }
  if (messages.length) toast(messages.map((m) => (/[.!?]$/.test(m) ? m : m + '.')).join(' '));
}

$('dropZone').addEventListener('click', () => { if (!busy) $('dropInput').click(); });
$('dropZone').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('dropInput').click(); }
});
$('dropInput').addEventListener('change', (e) => {
  handleFiles(e.target.files);
  e.target.value = '';
});

// Whole-window drop target. A counter keeps the overlay steady while dragging over children.
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $('dropOverlay').hidden = false;
  $('dropZone').classList.add('over');
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) { $('dropOverlay').hidden = true; $('dropZone').classList.remove('over'); }
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropOverlay').hidden = true;
  $('dropZone').classList.remove('over');
  if ($('addDialog').open) $('addDialog').close();
  handleFiles(e.dataTransfer.files);
});

api('/api/status').then((st) => {
  state.airplay = st.airplay || null;
  renderAirplay();
  state.ffmpeg = !!st.ffmpeg;
  state.osdb = !!st.osdb;
  state.osdbFromEnv = !!st.osdbFromEnv;
  state.subLang = st.subLang || 'en';
  $('ffmpegStatus').textContent = st.ffmpeg
    ? 'ffmpeg is installed, so streams the browser can\'t decode are converted automatically.'
    : 'Install ffmpeg (Mac: brew install ffmpeg, Windows: winget install ffmpeg) and restart the player to convert MPEG-2, HEVC, Dolby audio and RTMP/RTSP streams.';
}).catch(() => {});

loadPlaylists().then(() => {
  if (state.current) markPlaying();
}).catch((err) => toast(err.message));

