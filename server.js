#!/usr/bin/env node
// Private TV Player: a small local server for playing M3U playlists in the browser.
// No dependencies. Run with: node server.js   (then open http://localhost:8787)

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const { Readable } = require('stream');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const { createSources, fmtDuration } = require('./sources');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'playlists.json');
const MEDIA_DIR = path.join(DATA_DIR, 'media'); // where dropped video files are copied
const DROPPED_ID = 'dropped-videos';
const GUIDE_DIR = path.join(DATA_DIR, 'guides'); // cached TV guide data per playlist
const GUIDE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const TORRENT_DIR = path.join(DATA_DIR, 'torrents'); // downloaded torrent data + saved .torrent files
const SUBS_DIR = path.join(DATA_DIR, 'subtitles'); // added subtitle files, stored as WebVTT
const THUMB_DIR = path.join(DATA_DIR, 'thumbs'); // still frames for downloaded and dropped videos
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const USER_AGENT = process.env.PLAYER_USER_AGENT || 'Mozilla/5.0 (PrivateTVPlayer)';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  // media
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg',
  '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.m3u8': 'application/vnd.apple.mpegurl', '.m3u': 'audio/x-mpegurl',
  '.m4s': 'video/iso.segment', '.vtt': 'text/vtt', '.key': 'application/octet-stream',
};

// ---------------------------------------------------------------- storage

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { playlists: [] };
  }
}

function saveDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

let db = loadDb();

// ---------------------------------------------------------------- M3U parsing

function parseAttributes(str) {
  const attrs = {};
  const re = /([\w-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(str))) attrs[m[1].toLowerCase()] = m[2];
  return attrs;
}

// Splits "#EXTINF:-1 tvg-id="x" group-title="News, World",Channel Name" at the
// first comma that is outside quotes.
function splitExtinf(body) {
  let inQuote = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ',' && !inQuote) return [body.slice(0, i), body.slice(i + 1)];
  }
  return [body, ''];
}

function resolveEntryUrl(raw, base) {
  const value = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value; // already absolute (http, rtmp, file...)
  if (base && /^https?:\/\//i.test(base)) {
    try { return new URL(value, base).href; } catch { return value; }
  }
  if (base && base.startsWith('/')) {
    // playlist was a local file; resolve relative paths against its folder
    return path.resolve(path.dirname(base), value);
  }
  return value;
}

function parseM3U(text, base) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const items = [];
  let pending = null;
  let groupFromExtgrp = null;
  let headerAttrs = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      headerAttrs = parseAttributes(line);
      continue;
    }
    if (line.startsWith('#EXTINF')) {
      const body = line.slice(line.indexOf(':') + 1);
      const [meta, title] = splitExtinf(body);
      const attrs = parseAttributes(meta);
      const duration = parseFloat(meta);
      pending = {
        name: (title || attrs['tvg-name'] || '').trim(),
        logo: attrs['tvg-logo'] || '',
        group: attrs['group-title'] || '',
        tvgId: attrs['tvg-id'] || '',
        country: attrs['tvg-country'] || '',
        language: attrs['tvg-language'] || '',
        duration: Number.isFinite(duration) ? duration : -1,
      };
      continue;
    }
    if (line.startsWith('#EXTGRP:')) {
      groupFromExtgrp = line.slice(8).trim();
      continue;
    }
    if (line.startsWith('#')) continue; // other directives (#EXTVLCOPT, #KODIPROP...)

    const url = resolveEntryUrl(line, base);
    const entry = pending || { name: '', logo: '', group: '', tvgId: '', duration: -1 };
    if (!entry.group && groupFromExtgrp) entry.group = groupFromExtgrp;
    if (!entry.name) entry.name = decodeURIComponent(url.split(/[/\\]/).pop() || url).replace(/\.[^.]+$/, '');
    items.push({ ...entry, url });
    pending = null;
    groupFromExtgrp = null;
  }

  return { items, epgUrl: headerAttrs['x-tvg-url'] || headerAttrs['url-tvg'] || '' };
}

// ---------------------------------------------------------------- fetching playlists

function expandHome(p) {
  if (p.startsWith('~/')) return path.join(require('os').homedir(), p.slice(2));
  return p;
}

async function readPlaylistSource(source) {
  const s = source.trim();
  if (/^https?:\/\//i.test(s)) {
    const res = await fetch(s, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' });
    if (!res.ok) throw new Error(`Playlist download failed (HTTP ${res.status})`);
    return { text: await res.text(), base: res.url || s };
  }
  const filePath = path.resolve(expandHome(s.replace(/^file:\/\//i, '')));
  const text = fs.readFileSync(filePath, 'utf8');
  return { text, base: filePath };
}

// ---------------------------------------------------------------- local media allow-list
// Local files can only be served if a saved playlist references them.

function isLocalPath(u) {
  return u.startsWith('/') || /^file:\/\//i.test(u) || /^[a-zA-Z]:[\\/]/.test(u);
}

function localPathOf(u) {
  return path.resolve(decodeURI(u.replace(/^file:\/\//i, '')));
}

function allowedLocalFiles() {
  const set = new Set();
  for (const pl of db.playlists) {
    for (const it of pl.items) if (isLocalPath(it.url)) set.add(localPathOf(it.url));
  }
  return set;
}

function isAllowedLocal(filePath) {
  const allowed = allowedLocalFiles();
  if (allowed.has(filePath)) return true;
  // Allow files that sit next to an allowed local .m3u8 (HLS segments).
  for (const a of allowed) {
    if (/\.m3u8$/i.test(a) && filePath.startsWith(path.dirname(a) + path.sep)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- HTTP helpers

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(data);
}

function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveFile(req, res, filePath, { allowRange = true } = {}) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { res.writeHead(404); return res.end('Not found'); }
  if (!stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = allowRange && req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (m && !m[1] && m[2]) { start = Math.max(0, stat.size - parseInt(m[2], 10)); end = stat.size - 1; }
    if (start >= stat.size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
      return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      'content-type': type,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${stat.size}`,
      'accept-ranges': 'bytes',
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': stat.size, 'accept-ranges': 'bytes' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

// ---------------------------------------------------------------- stream proxy
// Some streams block browsers via CORS or need a different user agent. The proxy
// fetches them from this machine and rewrites HLS manifests so every segment,
// key and sub-playlist also goes through the proxy.

// prefix is '' for this machine, or '/k/<token>' for AirPlay devices on the network.
function proxyUrlFor(target, prefix = '') {
  return prefix + '/proxy?url=' + encodeURIComponent(target);
}

function rewriteManifest(text, base, prefix = '') {
  const abs = (u) => { try { return new URL(u, base).href; } catch { return u; } };
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${proxyUrlFor(abs(u), prefix)}"`);
    }
    return proxyUrlFor(abs(t), prefix);
  }).join('\n');
}

async function handleProxy(req, res, target) {
  if (!/^https?:\/\//i.test(target || '')) return sendJson(res, 400, { error: 'Only http(s) URLs can be proxied' });
  const headers = { 'user-agent': USER_AGENT, 'accept-encoding': 'identity' };
  if (req.headers.range) headers.range = req.headers.range;

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(target, { headers, redirect: 'follow', signal: controller.signal });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 502, { error: 'Upstream fetch failed: ' + err.message });
    return;
  }

  const ctype = (upstream.headers.get('content-type') || '').toLowerCase();
  const finalUrl = upstream.url || target;
  const looksLikeManifest = /mpegurl/.test(ctype) || /\.m3u8?(\?|$)/i.test(new URL(finalUrl).pathname);

  if (looksLikeManifest && upstream.ok) {
    const text = await upstream.text();
    if (text.trimStart().startsWith('#EXTM3U')) {
      const body = rewriteManifest(text, finalUrl, req.mediaPrefix || '');
      res.writeHead(200, {
        'content-type': 'application/vnd.apple.mpegurl',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      });
      return res.end(body);
    }
    res.writeHead(upstream.status, { 'content-type': ctype || 'application/octet-stream' });
    return res.end(text);
  }

  const out = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const v = upstream.headers.get(h);
    if (v) out[h] = v;
  }
  res.writeHead(upstream.status, out);
  if (!upstream.body || req.method === 'HEAD') return res.end();
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// ---------------------------------------------------------------- dropped video files
// The browser can't tell us where a dropped file lives on disk, so the file is
// streamed to data/media and added to the "Dropped videos" playlist.

function safeFileName(name) {
  const base = path.basename(String(name || 'video')).replace(/[^\w.\- ()\[\]]+/g, '_').slice(-120);
  return base || 'video';
}

function handleUpload(req, res, url) {
  const original = decodeURIComponent(req.headers['x-filename'] || url.searchParams.get('name') || 'video');
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const filePath = path.join(MEDIA_DIR, `${Date.now().toString(36)}-${safeFileName(original)}`);
  const out = fs.createWriteStream(filePath);
  let failed = false;
  const fail = (err) => {
    if (failed) return;
    failed = true;
    out.destroy();
    fs.rm(filePath, { force: true }, () => {});
    if (!res.headersSent) sendJson(res, 500, { error: 'Upload failed: ' + (err ? err.message : 'connection closed') });
  };
  req.on('aborted', () => fail(new Error('upload was cancelled')));
  req.on('error', fail);
  out.on('error', fail);
  out.on('finish', () => {
    if (failed) return;
    let pl = db.playlists.find((p) => p.id === DROPPED_ID);
    const now = new Date().toISOString();
    if (!pl) {
      pl = { id: DROPPED_ID, name: 'Dropped videos', source: null, epgUrl: '', items: [], addedAt: now, updatedAt: now };
      db.playlists.push(pl);
    }
    pl.items.push({
      name: original.replace(/\.[^.]+$/, ''),
      logo: '', group: '', tvgId: '', duration: -1,
      url: filePath,
    });
    pl.updatedAt = now;
    saveDb(db);
    sendJson(res, 201, playlistSummary(pl));
  });
  req.pipe(out);
}

// Remove copied files in data/media that no playlist uses any more.
function cleanupMedia() {
  let names;
  try { names = fs.readdirSync(MEDIA_DIR); } catch { return; }
  const used = allowedLocalFiles();
  for (const n of names) {
    const p = path.join(MEDIA_DIR, n);
    if (!used.has(p)) fs.rm(p, { force: true }, () => {});
  }
}

// ---------------------------------------------------------------- stream checker
// Looks at the first bytes of each stream to guess whether the browser can play it.
// Statuses: ok (likely plays), warn (may not play everywhere), bad (format browsers
// can't decode), offline (no answer, HTTP error, or not a video).

const PROBE_TIMEOUT_MS = 8000;
const PROBE_BYTES = 192 * 1024;

const TS_VIDEO = {
  0x1b: ['ok', 'H.264'], 0x24: ['warn', 'HEVC (H.265) video, which some browsers can\'t decode'],
  0x01: ['bad', 'MPEG-1 video'], 0x02: ['bad', 'MPEG-2 video'], 0x10: ['bad', 'MPEG-4 Part 2 video'], 0xea: ['bad', 'VC-1 video'],
  0x42: ['bad', 'AVS video'], 0xd2: ['bad', 'AVS2 video'],
};
const TS_AUDIO = {
  0x0f: ['ok', 'AAC'], 0x11: ['ok', 'AAC'], 0x03: ['ok', 'MP3'], 0x04: ['ok', 'MP3'],
  0x81: ['warn', 'Dolby AC-3 audio, which may be silent'], 0x87: ['warn', 'Dolby E-AC-3 audio, which may be silent'],
};

// Reads the PAT/PMT of an MPEG-TS buffer and returns the elementary stream types.
function tsStreamTypes(b) {
  let o = 0;
  while (o + 376 < b.length && !(b[o] === 0x47 && b[o + 188] === 0x47)) o++;
  if (o + 376 >= b.length) return null;
  let pmtPid = -1;
  for (; o + 188 <= b.length; o += 188) {
    if (b[o] !== 0x47) continue;
    const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
    const pusi = b[o + 1] & 0x40;
    const afc = (b[o + 3] >> 4) & 3;
    let p = o + 4;
    if (afc & 2) p += 1 + b[p];
    if (!(afc & 1) || !pusi || p >= o + 188) continue;
    p += 1 + b[p]; // pointer field
    const sectionLen = ((b[p + 1] & 0x0f) << 8) | b[p + 2];
    const end = Math.min(p + 3 + sectionLen - 4, o + 188);
    if (pid === 0 && b[p] === 0x00) {
      for (let i = p + 8; i + 4 <= end; i += 4) {
        const prog = (b[i] << 8) | b[i + 1];
        if (prog !== 0) { pmtPid = ((b[i + 2] & 0x1f) << 8) | b[i + 3]; break; }
      }
    } else if (pid === pmtPid && b[p] === 0x02) {
      const types = [];
      const infoLen = ((b[p + 10] & 0x0f) << 8) | b[p + 11];
      for (let i = p + 12 + infoLen; i + 5 <= end;) {
        let type = b[i];
        const esInfoLen = ((b[i + 3] & 0x0f) << 8) | b[i + 4];
        if (type === 0x06) { // private data: look for AC-3 / E-AC-3 descriptors
          for (let d = i + 5; d + 2 <= i + 5 + esInfoLen; d += 2 + b[d + 1]) {
            if (b[d] === 0x6a) type = 0x81;
            if (b[d] === 0x7a) type = 0x87;
          }
        }
        types.push(type);
        i += 5 + esInfoLen;
      }
      return types;
    }
  }
  return null;
}

function judgeTs(buf) {
  const types = tsStreamTypes(buf);
  if (!types) return { s: 'warn', why: 'MPEG-TS stream, but its tracks could not be read' };
  const video = types.filter((t) => TS_VIDEO[t]).map((t) => TS_VIDEO[t]);
  const audio = types.filter((t) => TS_AUDIO[t]).map((t) => TS_AUDIO[t]);
  const bad = video.find((v) => v[0] === 'bad');
  if (bad) return { s: 'bad', why: `${bad[1]}, which browsers can't play` };
  const warn = [...video, ...audio].find((v) => v[0] === 'warn');
  if (video.length && !video.some((v) => v[0] === 'ok') && !warn) return { s: 'warn', why: 'Unrecognised video format' };
  if (warn) return { s: 'warn', why: warn[1] };
  const desc = [video[0] && video[0][1], audio[0] && audio[0][1]].filter(Boolean).join(' + ');
  return { s: 'ok', why: desc ? `${desc}` : 'MPEG-TS stream' };
}

async function fetchHead(url, { bytes = PROBE_BYTES, range = true } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const headers = { 'user-agent': USER_AGENT, 'accept-encoding': 'identity' };
    if (range) headers.range = `bytes=0-${bytes - 1}`;
    const res = await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal });
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      try {
        while (size < bytes) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(Buffer.from(value));
          size += value.length;
        }
      } catch (err) {
        if (!size) throw err; // a live stream cut off by the timeout is fine if we got data
      }
      ctrl.abort();
    }
    return { status: res.status, ok: res.ok, type: (res.headers.get('content-type') || '').toLowerCase(), url: res.url || url, body: Buffer.concat(chunks) };
  } finally {
    clearTimeout(timer);
  }
}

function judgeBytes(buf, type, url) {
  const head = buf.subarray(0, 16);
  const ascii = head.toString('latin1');
  if (buf.toString('utf8', 0, 7) === '#EXTM3U' || buf.toString('utf8', 3, 10) === '#EXTM3U') return { hls: true };
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) return judgeTs(buf);
  if (buf.length > 400 && tsStreamTypes(buf)) return judgeTs(buf); // TS with junk in front
  if (ascii.slice(4, 8) === 'ftyp' || ascii.slice(4, 8) === 'moov' || ascii.slice(4, 8) === 'styp') return { s: 'ok', why: 'MP4 file' };
  if (ascii.startsWith('FLV')) return { s: 'ok', why: 'FLV stream' };
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return /webm/.test(type) || /\.webm(\?|$)/i.test(url) ? { s: 'ok', why: 'WebM file' } : { s: 'warn', why: 'MKV file. It plays only if it holds H.264/VP9/AV1 video' };
  }
  if (ascii.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return { s: 'ok', why: 'Audio stream' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 11) === 'AVI') return { s: 'bad', why: 'AVI file, which browsers can\'t play' };
  if (/text\/html/.test(type) || /^\s*</.test(buf.toString('utf8', 0, 64))) return { s: 'offline', why: 'Returned a web page instead of video' };
  if (/^(video|audio)\//.test(type)) return { s: 'ok', why: type };
  return { s: 'warn', why: 'Unrecognised stream format' };
}

function judgeHlsText(text) {
  if (/#EXT-X-KEY:[^\n]*METHOD=SAMPLE-AES/i.test(text) || /KEYFORMAT="(com\.widevine|com\.microsoft|com\.apple\.streamingkeydelivery)/i.test(text)) {
    return { s: 'bad', why: 'DRM-protected stream' };
  }
  const codecs = [...text.matchAll(/CODECS="([^"]+)"/gi)].map((m) => m[1].toLowerCase()).join(',');
  if (codecs) {
    const hasAvc = /avc1|avc3/.test(codecs);
    if (!hasAvc && /hvc1|hev1/.test(codecs)) return { s: 'warn', why: 'HEVC (H.265) video, which some browsers can\'t decode' };
    if (/ac-3|ec-3/.test(codecs) && !/mp4a/.test(codecs)) return { s: 'warn', why: 'Dolby audio, which may be silent' };
    if (hasAvc || /av01|vp09/.test(codecs)) return { s: 'ok', why: 'HLS stream' };
  }
  return null;
}

async function probeHls(manifestUrl, text, depth = 0) {
  const verdict = judgeHlsText(text);
  if (verdict) return verdict;
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const firstUri = lines.find((l) => l && !l.startsWith('#'));
  if (!firstUri) return { s: 'offline', why: 'Empty HLS playlist' };
  const next = new URL(firstUri, manifestUrl).href;
  if (/#EXT-X-STREAM-INF/.test(text) && depth < 2) {
    const r = await fetchHead(next, { bytes: 256 * 1024, range: false });
    if (!r.ok) return { s: 'offline', why: `Stream variant answered HTTP ${r.status}` };
    return probeHls(r.url, r.body.toString('utf8'), depth + 1);
  }
  if (/#EXT-X-MAP/.test(text)) return { s: 'ok', why: 'HLS stream (fMP4)' };
  const seg = await fetchHead(next, { bytes: 96 * 1024 });
  if (!seg.ok) return { s: 'offline', why: `Stream segment answered HTTP ${seg.status}` };
  const v = judgeBytes(seg.body, seg.type, seg.url);
  if (v.hls) return { s: 'warn', why: 'Unusual HLS layout' };
  return v.s === 'ok' ? { s: 'ok', why: `HLS · ${v.why}` } : v;
}

async function probeEntry(url) {
  if (url.startsWith('xtream-series:')) return { s: 'ok', why: 'Series: click to load its episodes' };
  if (parseTorrentUrl(url)) {
    // Judge by file type only: checking would start downloading the torrent.
    const pl = db.playlists.find((p) => p.items.some((it) => it.url === url));
    const it = pl && pl.items.find((x) => x.url === url);
    const name = (it && it.fileName) || '';
    if (/\.(avi|wmv|mpg|mpeg|vob)$/i.test(name)) return { s: 'bad', why: 'A format browsers can\'t play (ffmpeg can convert it)' };
    if (/\.mkv$/i.test(name)) return { s: 'warn', why: 'MKV file. It plays only if it holds H.264/VP9/AV1 video' };
    return { s: 'ok', why: 'Torrent file (streams while downloading)' };
  }
  if (/^(rtmp|rtsp|udp|rtp|mms|srt):/i.test(url)) return { s: 'bad', why: `${url.split(':')[0].toUpperCase()} links can't play in a browser` };
  if (isLocalPath(url)) {
    const filePath = localPathOf(url);
    let fd;
    try {
      fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(PROBE_BYTES);
      const n = fs.readSync(fd, buf, 0, PROBE_BYTES, 0);
      const v = judgeBytes(buf.subarray(0, n), MIME[path.extname(filePath).toLowerCase()] || '', filePath);
      if (v.hls) return judgeHlsText(buf.subarray(0, n).toString('utf8')) || { s: 'ok', why: 'Local HLS stream' };
      return v;
    } catch {
      return { s: 'offline', why: 'File not found' };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  if (!/^https?:\/\//i.test(url)) return { s: 'bad', why: 'Unsupported link type' };
  try {
    const r = await fetchHead(url);
    if (!r.ok) return { s: 'offline', why: `Server answered HTTP ${r.status}` };
    if (!r.body.length) return { s: 'offline', why: 'No data received' };
    const v = judgeBytes(r.body, r.type, r.url);
    if (v.hls) return await probeHls(r.url, r.body.toString('utf8'));
    return v;
  } catch (err) {
    const why = err.name === 'AbortError' ? 'No response within 8 seconds' : `Unreachable (${(err.cause && err.cause.code) || err.message})`;
    return { s: 'offline', why };
  }
}

async function checkEntries(pl, indices) {
  pl.health ||= {};
  const out = {};
  const queue = indices.filter((i) => pl.items[i]);
  const worker = async () => {
    while (queue.length) {
      const i = queue.shift();
      const url = pl.items[i].url;
      const h = { ...(await probeEntry(url)), at: Date.now() };
      pl.health[url] = h;
      out[i] = h;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  saveDb(db);
  return out;
}

// ---------------------------------------------------------------- TV guide (XMLTV)
// Playlists often point to an XMLTV guide in their header (url-tvg / x-tvg-url).
// The guide is downloaded, trimmed to the next day or so, matched to the
// playlist's channels by tvg-id (or by name), and cached in data/guides.

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return XML_ENTITIES[e.toLowerCase()] ?? m;
    })
    .trim();
}

// "20261213220000 +0100" -> epoch ms
function parseXmltvTime(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}):?(\d{2})?/.exec(String(v || '').trim());
  if (!m) return NaN;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const sign = m[7] ? (m[7][0] === '-' ? -1 : 1) : 1;
  const offset = m[7] ? sign * (Math.abs(parseInt(m[7], 10)) * 60 + parseInt(m[8] || '0', 10)) : 0;
  return utc - offset * 60000;
}

function normName(s) {
  return String(s || '').toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|hevc|h265)\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

async function openGuideStream(source) {
  const s = source.trim();
  let stream;
  if (/^https?:\/\//i.test(s)) {
    const res = await fetch(s, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`Guide download failed (HTTP ${res.status})`);
    stream = Readable.fromWeb(res.body);
  } else {
    stream = fs.createReadStream(path.resolve(expandHome(s.replace(/^file:\/\//i, ''))));
  }
  // Sniff for gzip by its magic bytes rather than trusting the file name.
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('readable', () => {
      const head = stream.read(2);
      if (head) stream.unshift(head);
      if (head && head[0] === 0x1f && head[1] === 0x8b) resolve(stream.pipe(zlib.createGunzip()));
      else resolve(stream);
    });
  });
}

// Streams the XMLTV file and keeps programmes from 3h ago to 30h ahead.
async function parseXmltv(source) {
  const input = await openGuideStream(source);
  input.setEncoding('utf8');
  const channels = {};   // id -> [display names]
  const programmes = {}; // channel id -> [{s, e, t, d}]
  const from = Date.now() - 3 * 3600e3;
  const to = Date.now() + 30 * 3600e3;
  let buf = '';
  const progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  const chanRe = /<channel\b[^>]*\bid="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/g;
  const attr = (a, n) => { const m = new RegExp(`\\b${n}="([^"]*)"`).exec(a); return m ? m[1] : ''; };

  const consume = (final) => {
    let m;
    let last = 0;
    chanRe.lastIndex = 0;
    while ((m = chanRe.exec(buf))) {
      const id = xmlText(m[1]);
      const names = [...m[2].matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g)].map((x) => xmlText(x[1]));
      channels[id] = names;
      last = Math.max(last, chanRe.lastIndex);
    }
    progRe.lastIndex = 0;
    while ((m = progRe.exec(buf))) {
      last = Math.max(last, progRe.lastIndex);
      const start = parseXmltvTime(attr(m[1], 'start'));
      const stop = parseXmltvTime(attr(m[1], 'stop'));
      if (!(stop > from && start < to)) continue;
      const ch = xmlText(attr(m[1], 'channel'));
      const title = /<title\b[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
      const desc = /<desc\b[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
      (programmes[ch] ||= []).push({
        s: start, e: Number.isFinite(stop) ? stop : start + 3600e3,
        t: title ? xmlText(title[1]) : '',
        d: desc ? xmlText(desc[1]).slice(0, 400) : '',
      });
    }
    // Keep only the unfinished tail of the buffer.
    buf = final ? '' : buf.slice(last);
  };

  for await (const chunk of input) {
    buf += chunk;
    if (buf.length > 4 * 1024 * 1024) consume(false);
  }
  consume(true);
  for (const list of Object.values(programmes)) list.sort((a, b) => a.s - b.s);
  return { channels, programmes };
}

// Map each playlist entry to a guide channel id.
function matchGuide(pl, guide) {
  const byId = new Map();
  const byName = new Map();
  for (const [id, names] of Object.entries(guide.channels)) {
    byId.set(id.toLowerCase(), id);
    for (const n of names) if (!byName.has(normName(n))) byName.set(normName(n), id);
  }
  for (const id of Object.keys(guide.programmes)) if (!byId.has(id.toLowerCase())) byId.set(id.toLowerCase(), id);
  const map = {};
  pl.items.forEach((it, i) => {
    const id = (it.tvgId && byId.get(it.tvgId.toLowerCase())) || byName.get(normName(it.name)) || byId.get(normName(it.name));
    if (id && guide.programmes[id]) map[i] = id;
  });
  return map;
}

const guideCache = new Map();   // playlist id -> { loadedAt, source, programmes, map, error }
const guideLoading = new Map(); // playlist id -> promise

function guideFile(id) { return path.join(GUIDE_DIR, `${id}.json`); }

function loadGuide(pl, force = false) {
  const source = pl.epgUrl;
  let cached = guideCache.get(pl.id);
  if (!cached) {
    try { cached = JSON.parse(fs.readFileSync(guideFile(pl.id), 'utf8')); guideCache.set(pl.id, cached); } catch { /* none yet */ }
  }
  const fresh = cached && cached.source === source && Date.now() - cached.loadedAt < GUIDE_MAX_AGE_MS;
  if (!source || (fresh && !force)) return Promise.resolve(cached || null);
  if (guideLoading.has(pl.id)) return guideLoading.get(pl.id);

  const p = (async () => {
    try {
      const guide = await parseXmltv(source);
      const map = matchGuide(pl, guide);
      const used = {};
      for (const id of new Set(Object.values(map))) used[id] = guide.programmes[id];
      const entry = { loadedAt: Date.now(), source, programmes: used, map, error: '' };
      guideCache.set(pl.id, entry);
      fs.mkdirSync(GUIDE_DIR, { recursive: true });
      fs.writeFileSync(guideFile(pl.id), JSON.stringify(entry));
      return entry;
    } catch (err) {
      const entry = { ...(cached || { programmes: {}, map: {} }), loadedAt: Date.now() - GUIDE_MAX_AGE_MS + 10 * 60e3, source, error: err.message };
      guideCache.set(pl.id, entry); // retry in ~10 minutes
      return entry;
    } finally {
      guideLoading.delete(pl.id);
    }
  })();
  guideLoading.set(pl.id, p);
  return p;
}

function nowAndNext(entry) {
  const now = Date.now();
  const out = {};
  if (!entry) return out;
  for (const [index, id] of Object.entries(entry.map)) {
    const list = entry.programmes[id] || [];
    const i = list.findIndex((p) => p.s <= now && p.e > now);
    const nextIdx = i >= 0 ? i + 1 : list.findIndex((p) => p.s > now);
    const cur = i >= 0 ? list[i] : null;
    const nxt = nextIdx >= 0 ? list[nextIdx] : null;
    // Everything the guide grid can show: from an hour ago to eight hours ahead.
    const shown = list.filter((p) => p.e > now - 3600e3 && p.s < now + 8 * 3600e3).map(({ s, e, t }) => ({ s, e, t }));
    if (cur || nxt) out[index] = { now: cur, next: nxt, list: shown };
  }
  return out;
}

function dropGuide(id) {
  guideCache.delete(id);
  fs.rm(guideFile(id), { force: true }, () => {});
}

// ---------------------------------------------------------------- ffmpeg fallback
// When ffmpeg is installed, streams the browser can't decode (MPEG-2, HEVC,
// Dolby audio, RTMP/RTSP/UDP, AVI...) are converted on the fly to H.264/AAC
// in MPEG-TS, which the page plays with mpegts.js.

function findFfmpeg() {
  const candidates = [
    process.env.FFMPEG_PATH, 'ffmpeg',
    '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg',
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-hide_banner', '-version'], { timeout: 5000 });
      if (r.status === 0) return c;
    } catch { /* try next */ }
  }
  return null;
}
const FFMPEG = findFfmpeg();
const activeTranscodes = new Set();
const MAX_TRANSCODES = 2;

function isPlaylistUrl(u) {
  return db.playlists.some((pl) => pl.items.some((it) => it.url === u));
}

async function handleTranscode(req, res, url) {
  if (!FFMPEG) return sendJson(res, 501, { error: 'ffmpeg is not installed' });
  const target = url.searchParams.get('url') || '';
  // Only convert entries of saved playlists, so this can't be used to read arbitrary files.
  if (!isPlaylistUrl(target)) return sendJson(res, 403, { error: 'That stream is not in any saved playlist.' });
  // Local files and torrent files are read at playback speed (-re) like a live feed.
  const local = isLocalPath(target) || !!parseTorrentUrl(target);
  if (!local && !/^(https?|rtmps?|rtsp|udp|rtp|mms|srt):/i.test(target)) return sendJson(res, 400, { error: 'Unsupported link type' });

  // Files with several audio tracks use the preferred language. Live streams aren't
  // probed: many providers allow only one connection at a time.
  let audio = 0;
  if (local) audio = url.searchParams.has('audio') ? Number(url.searchParams.get('audio')) || 0 : preferredAudio((await probeTracks(target)).audio);
  if (res.destroyed) return; // stopped while we were looking

  // Keep the machine responsive: stop the oldest conversion if too many run.
  while (activeTranscodes.size >= MAX_TRANSCODES) {
    const oldest = activeTranscodes.values().next().value;
    oldest.kill('SIGKILL');
    activeTranscodes.delete(oldest);
  }

  const copyVideo = url.searchParams.get('video') === 'copy';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (local) args.push('-re', '-i', ffInput(target));
  else {
    if (/^https?:/i.test(target)) args.push('-user_agent', USER_AGENT, '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '4');
    if (/^rtsp:/i.test(target)) args.push('-rtsp_transport', 'tcp');
    args.push('-i', target);
  }
  args.push('-map', '0:v:0?', '-map', `0:a:${audio}?`);
  if (copyVideo) args.push('-c:v', 'copy');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-vf', 'scale=-2:min(ih\\,1080)', '-g', '50');
  args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-f', 'mpegts', 'pipe:1');

  const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  activeTranscodes.add(ff);
  let stderr = '';
  ff.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' });
  ff.stdout.pipe(res);
  const stop = () => { activeTranscodes.delete(ff); if (ff.exitCode === null) ff.kill('SIGKILL'); };
  req.on('close', stop);
  ff.on('error', () => { stop(); res.destroy(); });
  ff.on('close', (code) => {
    activeTranscodes.delete(ff);
    if (code && stderr) console.error(`ffmpeg (${target}): ${stderr.trim().split('\n').pop()}`);
    res.end();
  });
}

// ---------------------------------------------------------------- Xtream Codes
// Many IPTV providers give a server address, username and password instead of
// an M3U file. Their API lists live channels, movies and series by category.

function xtreamBase(server) {
  let s = String(server || '').trim();
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s);
  return `${u.protocol}//${u.host}`; // drop any path such as /player_api.php or /get.php
}

async function xtreamApi(cfg, action, extra = '') {
  const url = `${cfg.server}/player_api.php?username=${encodeURIComponent(cfg.username)}&password=${encodeURIComponent(cfg.password)}${action ? `&action=${action}` : ''}${extra}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`The provider answered HTTP ${res.status}`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new Error('The provider did not answer like an Xtream Codes server'); }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The provider did not answer within 30 seconds');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function xtreamLogin(input) {
  const cfg = { server: xtreamBase(input.server), username: String(input.username || '').trim(), password: String(input.password || '') };
  if (!cfg.username || !cfg.password) throw new Error('Enter your username and password.');
  const info = await xtreamApi(cfg, '');
  if (!info || !info.user_info || String(info.user_info.auth) !== '1') throw new Error('The provider rejected that username or password.');
  const formats = info.user_info.allowed_output_formats || [];
  cfg.liveExt = formats.includes('m3u8') ? 'm3u8' : 'ts';
  // Some providers report the real streaming host separately.
  const si = info.server_info || {};
  if (si.url && si.port && !/^(localhost|127\.)/.test(si.url)) {
    const proto = si.server_protocol === 'https' ? 'https' : 'http';
    const port = proto === 'https' ? (si.https_port || si.port) : si.port;
    cfg.streamBase = `${proto}://${si.url}${port && !['80', '443'].includes(String(port)) ? ':' + port : ''}`;
  }
  return { cfg, info };
}

async function xtreamItems(cfg, kind) {
  const u = encodeURIComponent(cfg.username);
  const p = encodeURIComponent(cfg.password);
  const base = cfg.streamBase || cfg.server;
  const catAction = { live: 'get_live_categories', movies: 'get_vod_categories', series: 'get_series_categories' }[kind];
  const listAction = { live: 'get_live_streams', movies: 'get_vod_streams', series: 'get_series' }[kind];
  const [cats, list] = await Promise.all([xtreamApi(cfg, catAction), xtreamApi(cfg, listAction)]);
  const catName = new Map((Array.isArray(cats) ? cats : []).map((c) => [String(c.category_id), c.category_name]));
  const rows = Array.isArray(list) ? list : [];
  if (kind === 'live') {
    return rows.map((r) => ({
      name: r.name || `Channel ${r.stream_id}`, logo: r.stream_icon || '', group: catName.get(String(r.category_id)) || '',
      tvgId: r.epg_channel_id || '', duration: -1,
      url: `${base}/live/${u}/${p}/${r.stream_id}.${cfg.liveExt || 'ts'}`,
    }));
  }
  if (kind === 'movies') {
    return rows.map((r) => ({
      name: r.name || `Movie ${r.stream_id}`, logo: r.stream_icon || '', group: catName.get(String(r.category_id)) || '',
      tvgId: '', duration: -1,
      url: `${base}/movie/${u}/${p}/${r.stream_id}.${r.container_extension || 'mp4'}`,
    }));
  }
  return rows.map((r) => ({
    name: r.name || `Series ${r.series_id}`, logo: r.cover || '', group: catName.get(String(r.category_id)) || '',
    tvgId: '', duration: -1, series: true,
    url: `xtream-series:${r.series_id}`,
  }));
}

async function xtreamEpisodes(cfg, seriesId, seriesName) {
  const u = encodeURIComponent(cfg.username);
  const p = encodeURIComponent(cfg.password);
  const base = cfg.streamBase || cfg.server;
  const data = await xtreamApi(cfg, 'get_series_info', `&series_id=${encodeURIComponent(seriesId)}`);
  const seasons = data && data.episodes ? data.episodes : {};
  const out = [];
  for (const season of Object.keys(seasons).sort((a, b) => Number(a) - Number(b))) {
    for (const ep of seasons[season] || []) {
      const num = `S${String(season).padStart(2, '0')}E${String(ep.episode_num || '').padStart(2, '0')}`;
      const title = ep.title && !ep.title.includes(seriesName) ? ep.title : (ep.info && ep.info.name) || '';
      out.push({
        name: title ? `${num} · ${title}` : num,
        logo: (ep.info && ep.info.movie_image) || '', group: seriesName, tvgId: '', duration: -1,
        url: `${base}/series/${u}/${p}/${ep.id}.${ep.container_extension || 'mp4'}`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- settings

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; }
}
function saveSettings(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2));
}
let settings = loadSettings();
// Environment variables win over the settings page, so a key can stay out of data/.
const osdbKey = () => process.env.OSDB_API_KEY || settings.osdbKey || '';
const youtubeKey = () => process.env.YOUTUBE_API_KEY || settings.youtubeKey || '';

// ---------------------------------------------------------------- subtitles
// Subtitles are kept per entry URL in data/playlists.json (playlist.subs) and
// their text in data/subtitles/<id>.vtt. SRT, ASS/SSA and VTT files are accepted.

function decodeText(buf) {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  try { return new TextDecoder('windows-1252').decode(buf); } catch { return utf8; }
}

function srtToVtt(text) {
  const body = text.replace(/\r/g, '').replace(/^﻿/, '').trim()
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    .replace(/(\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return 'WEBVTT\n\n' + body + '\n';
}

function assTime(t) {
  const m = /(\d+):(\d{2}):(\d{2})[.:](\d{2})/.exec(t.trim());
  if (!m) return '00:00:00.000';
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}.${m[4]}0`;
}

function assToVtt(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  const out = ['WEBVTT', ''];
  for (const line of lines) {
    if (/^Format:/i.test(line) && fields.includes('text')) {
      const f = line.slice(7).split(',').map((x) => x.trim().toLowerCase());
      if (f.includes('start') && f.includes('text')) fields = f;
    }
    if (!/^Dialogue:/i.test(line)) continue;
    const parts = line.slice(9).split(',');
    const textIdx = fields.indexOf('text');
    const row = {};
    fields.forEach((f, i) => { row[f] = i === textIdx ? parts.slice(i).join(',') : (parts[i] || '').trim(); });
    const cue = (row.text || '').replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    if (!cue) continue;
    out.push(`${assTime(row.start)} --> ${assTime(row.end)}`, cue, '');
  }
  return out.join('\n');
}

function toVtt(text, name = '') {
  const t = text.replace(/^﻿/, '');
  if (/^WEBVTT/.test(t.trimStart())) return t;
  if (/\.(ass|ssa)$/i.test(name) || /^\[Script Info\]/m.test(t)) return assToVtt(t);
  return srtToVtt(t);
}

// Two-letter code for the ways files name a language: "eng", "English", "pt-BR".
const LANG_CODES = {
  eng: 'en', english: 'en', spa: 'es', spanish: 'es', espanol: 'es', por: 'pt', portuguese: 'pt', brazilian: 'pt',
  fre: 'fr', fra: 'fr', french: 'fr', ger: 'de', deu: 'de', german: 'de', ita: 'it', italian: 'it', dut: 'nl', nld: 'nl', dutch: 'nl',
  jpn: 'ja', japanese: 'ja', kor: 'ko', korean: 'ko', chi: 'zh', zho: 'zh', chinese: 'zh', rus: 'ru', russian: 'ru',
  ara: 'ar', arabic: 'ar', hin: 'hi', hindi: 'hi', pol: 'pl', polish: 'pl', swe: 'sv', swedish: 'sv', tur: 'tr', turkish: 'tr',
};
function langCode(v) {
  const s = String(v || '').trim().toLowerCase().split(/[-_ (]/)[0];
  return s === 'und' ? '' : LANG_CODES[s] || s;
}
const preferredLang = () => (settings.subLang && settings.subLang !== 'off' ? langCode(settings.subLang) : 'en');

function guessLang(name) {
  const base = name.replace(SUB_EXT, '');
  const word = base.toLowerCase().split(/[^a-z]+/).filter((w) => w && !/^(forced|sdh|hi|cc)$/.test(w)).pop() || '';
  if (word.length > 3 && LANG_CODES[word]) return LANG_CODES[word];
  const m = /(?:^|[._ -])([a-z]{2,3})(?:[._ -](?:forced|sdh|hi|cc))?$/i.exec(base);
  return m && (LANG_CODES[m[1].toLowerCase()] || Object.values(LANG_CODES).includes(m[1].toLowerCase())) ? langCode(m[1]) : '';
}

// Subtitle files often don't say their language. English is easy to recognise.
function looksEnglish(vtt) {
  const words = vtt.slice(0, 40000).toLowerCase().match(/[a-z']+/g) || [];
  const common = words.filter((w) => /^(the|you|and|that|what|is|this|have|it's|don't)$/.test(w)).length;
  return words.length > 20 && common / words.length > 0.08;
}

function addSubtitle(pl, url, { vtt, label, lang, source }) {
  fs.mkdirSync(SUBS_DIR, { recursive: true });
  const id = crypto.randomUUID();
  if (!lang && looksEnglish(vtt)) lang = 'en';
  fs.writeFileSync(path.join(SUBS_DIR, `${id}.vtt`), vtt);
  pl.subs ||= {};
  (pl.subs[url] ||= []).push({ id, label: label || lang || 'Subtitles', lang: lang || '', source: source || 'file' });
  saveDb(db);
  return pl.subs[url];
}

function cleanupSubs() {
  let names;
  try { names = fs.readdirSync(SUBS_DIR); } catch { return; }
  const used = new Set();
  for (const pl of db.playlists) for (const list of Object.values(pl.subs || {})) for (const s of list) used.add(`${s.id}.vtt`);
  for (const n of names) if (!used.has(n)) fs.rm(path.join(SUBS_DIR, n), { force: true }, () => {});
}

// Embedded subtitle tracks, read with ffprobe / ffmpeg (text formats only).
const FFPROBE = FFMPEG ? FFMPEG.replace(/ffmpeg(\.exe)?$/i, (m, ext) => `ffprobe${ext || ''}`) : null;
const TEXT_SUB_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer', 'eia_608']);

function ffInput(target) {
  const tor = parseTorrentUrl(target);
  if (tor) {
    const pl = torrentPlaylist(tor.hash);
    const item = pl && pl.items.find((it) => it.url === target);
    return (item && finishedTorrentFile(item)) || `http://127.0.0.1:${PORT}/torrent/${tor.hash}/${tor.index}`;
  }
  return isLocalPath(target) ? localPathOf(target) : target;
}

// Audio and subtitle tracks inside a file. Answers are kept, because the player
// asks again each time the file is played.
const trackCache = new Map();
function probeTracks(target) {
  if (trackCache.has(target)) return trackCache.get(target);
  const job = new Promise((resolve) => {
    const none = { available: false, audio: [], tracks: [], duration: 0 };
    if (!FFPROBE) return resolve(none);
    const p = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=index,codec_type,codec_name:stream_tags=language,title', '-of', 'json', ffInput(target)], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 30000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => { clearTimeout(timer); resolve(none); });
    p.on('close', () => {
      clearTimeout(timer);
      let data = {};
      try { data = JSON.parse(out); } catch { /* unreadable, or not enough downloaded yet */ }
      const streams = data.streams || [];
      const list = (type) => streams.filter((st) => st.codec_type === type).map((st, n) => ({
        n, codec: st.codec_name || '', lang: langCode(st.tags && st.tags.language), title: (st.tags && st.tags.title) || '',
      }));
      resolve({
        available: streams.length > 0, duration: Number(data.format && data.format.duration) || 0,
        audio: list('audio'), tracks: list('subtitle').map((t) => ({ ...t, text: TEXT_SUB_CODECS.has(t.codec) })),
      });
    });
  });
  trackCache.set(target, job);
  job.then((r) => { if (!r.available) trackCache.delete(target); });
  return job;
}

// Which audio track to play: the preferred language, leaving commentaries for last.
function preferredAudio(audio) {
  const mine = audio.filter((a) => a.lang === preferredLang());
  return (mine.find((a) => !/comment/i.test(a.title)) || mine[0] || { n: 0 }).n;
}

function extractEmbeddedSub(target, n) {
  return new Promise((resolve, reject) => {
    if (!FFMPEG) return reject(new Error('ffmpeg is not installed'));
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', ffInput(target), '-map', `0:s:${n}`, '-f', 'webvtt', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 120000);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.on('error', reject);
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.startsWith('WEBVTT')) resolve(out);
      else reject(new Error(err.trim().split('\n').pop() || 'Could not read that subtitle track'));
    });
  });
}

// OpenSubtitles.com REST API (free consumer key from opensubtitles.com/consumers).
const OSDB = 'https://api.opensubtitles.com/api/v1';

async function osdbFetch(pathname, init = {}) {
  const key = osdbKey();
  if (!key) throw new Error('Add your OpenSubtitles API key in the subtitle settings first.');
  const res = await fetch(OSDB + pathname, {
    ...init,
    signal: AbortSignal.timeout(20000),
    headers: { 'Api-Key': key, 'User-Agent': 'PrivateTVPlayer v1.0', 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers || {}) },
  }).catch((err) => { throw new Error(`Couldn't reach OpenSubtitles (${(err.cause && err.cause.code) || err.message}). Check your internet connection.`); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.errors?.[0] || `OpenSubtitles answered HTTP ${res.status}`);
  return data;
}

// The OpenSubtitles "moviehash": file size + 64-bit sums of the first and last 64 KB.
function movieHash(filePath) {
  const size = fs.statSync(filePath).size;
  if (size < 131072) return null;
  const fd = fs.openSync(filePath, 'r');
  try {
    let hash = BigInt(size);
    const buf = Buffer.alloc(65536);
    for (const pos of [0, size - 65536]) {
      fs.readSync(fd, buf, 0, 65536, pos);
      for (let i = 0; i < 65536; i += 8) hash = (hash + buf.readBigUInt64LE(i)) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, '0');
  } finally {
    fs.closeSync(fd);
  }
}

async function osdbSearch({ query, languages, url }) {
  const params = new URLSearchParams();
  if (languages) params.set('languages', languages);
  if (url && isLocalPath(url)) {
    try { const h = movieHash(localPathOf(url)); if (h) params.set('moviehash', h); } catch { /* file gone */ }
  }
  if (query) params.set('query', query);
  const data = await osdbFetch(`/subtitles?${params}`);
  return (data.data || []).slice(0, 40).map((r) => {
    const a = r.attributes || {};
    const file = (a.files || [])[0] || {};
    return {
      fileId: file.file_id, name: file.file_name || a.release || '', lang: a.language || '',
      release: a.release || '', downloads: a.download_count || 0, hashMatch: !!a.moviehash_match,
      hearingImpaired: !!a.hearing_impaired, title: a.feature_details?.title || '',
    };
  }).filter((r) => r.fileId);
}

async function osdbDownload(fileId) {
  const data = await osdbFetch('/download', { method: 'POST', body: JSON.stringify({ file_id: fileId, sub_format: 'srt' }) });
  if (!data.link) throw new Error(data.message || 'OpenSubtitles did not return a download link');
  const res = await fetch(data.link, { headers: { 'User-Agent': 'PrivateTVPlayer v1.0' } });
  if (!res.ok) throw new Error(`Subtitle download failed (HTTP ${res.status})`);
  return { text: decodeText(Buffer.from(await res.arrayBuffer())), name: data.file_name || 'subtitles.srt', remaining: data.remaining };
}

// ---------------------------------------------------------------- stills
// Videos on this computer (dropped, local, or a finished torrent file) have no
// artwork, so the movie grid shows a frame from a few minutes in.

const thumbFile = (url) => path.join(THUMB_DIR, `${crypto.createHash('sha1').update(url).digest('hex')}.jpg`);
let thumbQueue = Promise.resolve(); // one at a time

async function videoThumb(item) {
  const out = thumbFile(item.url);
  if (fs.existsSync(out)) return out;
  if (!FFMPEG) return null;
  const input = isLocalPath(item.url) ? localPathOf(item.url) : finishedTorrentFile(item);
  if (!input || !fs.existsSync(input)) return null;
  const job = thumbQueue.then(async () => {
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(THUMB_DIR, { recursive: true });
    const { duration } = await probeTracks(isLocalPath(item.url) ? item.url : input);
    await new Promise((resolve) => {
      const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(Math.min(duration * 0.2, 600)), '-i', input,
        '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out], { stdio: 'ignore' });
      const timer = setTimeout(() => p.kill('SIGKILL'), 20000);
      p.on('error', resolve);
      p.on('close', () => { clearTimeout(timer); resolve(); });
    });
    return fs.existsSync(out) ? out : null;
  });
  thumbQueue = job.catch(() => null);
  return job;
}

// ---------------------------------------------------------------- choosing an audio track
// Browsers play a file's first audio track and offer no way to pick another, and
// most can't decode Dolby or DTS. For those files ffmpeg copies the picture as it
// is, takes the wanted audio track, and writes HLS, which keeps seeking working.

const REMUX_DIR = path.join(DATA_DIR, 'remux');
let remuxJob = null; // { key, dir, ff, err, at }

function stopRemux() {
  if (!remuxJob) return;
  if (remuxJob.ff.exitCode === null) remuxJob.ff.kill('SIGKILL');
  fs.rm(remuxJob.dir, { recursive: true, force: true }, () => {});
  remuxJob = null;
}
setInterval(() => { if (remuxJob && Date.now() - remuxJob.at > 30 * 60 * 1000) stopRemux(); }, 5 * 60 * 1000).unref();

// /remux?url=<entry>&audio=<n>  -> the playlist;  /remux/<key>/<file>  -> its segments
async function handleRemux(req, res, url, prefix) {
  const m = /^\/remux\/([0-9a-f]{16})\/([\w.-]+)$/.exec(url.pathname);
  if (m) {
    if (!remuxJob || remuxJob.key !== m[1]) { res.writeHead(404); return res.end(); }
    remuxJob.at = Date.now();
    res.setHeader('cache-control', 'no-store');
    return serveFile(req, res, path.join(remuxJob.dir, m[2]));
  }
  const target = url.searchParams.get('url') || '';
  const audio = Number(url.searchParams.get('audio')) || 0;
  if (!FFMPEG) return sendJson(res, 501, { error: 'ffmpeg is not installed' });
  if (!isPlaylistUrl(target) || !(isLocalPath(target) || parseTorrentUrl(target))) return sendJson(res, 403, { error: 'That video is not in any saved playlist.' });
  const key = crypto.createHash('sha1').update(`${target}|${audio}`).digest('hex').slice(0, 16);
  if (!remuxJob || remuxJob.key !== key || remuxJob.ff.exitCode > 0) {
    const track = (await probeTracks(target)).audio[audio];
    stopRemux();
    const dir = path.join(REMUX_DIR, `${key}-${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    const ff = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', ffInput(target),
      '-map', '0:v:0', '-map', `0:a:${audio}`, '-c:v', 'copy',
      ...(track && track.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']),
      '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'event', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
      '-hls_segment_filename', path.join(dir, 's_%05d.m4s'), path.join(dir, 'index.m3u8')], { stdio: ['ignore', 'ignore', 'pipe'] });
    remuxJob = { key, dir, ff, err: '', at: Date.now() };
    const job = remuxJob;
    ff.on('error', (err) => { job.err = err.message; });
    ff.stderr.on('data', (d) => { job.err = (job.err + d).slice(-1000); });
  }
  const job = remuxJob;
  job.at = Date.now();
  const list = path.join(job.dir, 'index.m3u8');
  for (let i = 0; i < 240 && !fs.existsSync(list); i++) {
    if (job.ff.exitCode !== null || job !== remuxJob) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!fs.existsSync(list)) return sendJson(res, 502, { error: job.err.trim().split('\n').pop() || 'ffmpeg could not switch the audio track' });
  // Copying is quick, so give ffmpeg a moment to finish: a complete list can be seeked right away.
  for (let i = 0; i < 12 && job.ff.exitCode === null; i++) await new Promise((r) => setTimeout(r, 125));
  const file = (n) => `${prefix}/remux/${key}/${n}`;
  const text = fs.readFileSync(list, 'utf8').replace(/URI="([^"]+)"/g, (_, u) => `URI="${file(path.basename(u))}"`)
    .split('\n').map((l) => (l && !l.startsWith('#') ? file(path.basename(l)) : l)).join('\n');
  res.writeHead(200, { 'content-type': MIME['.m3u8'], 'cache-control': 'no-store' });
  res.end(text);
}

// ---------------------------------------------------------------- torrents
// Built on WebTorrent (installed with `npm install`). A torrent becomes a
// playlist whose entries are its video/audio files, with URLs like
// "torrent:<infoHash>/<fileIndex>". Every file downloads as soon as the torrent
// is added, in this order:
//   1. the spot being watched (so playback and seeking don't wait),
//   2. the rest of the file being watched, or the first file of the open torrent,
//   3. the files after it in the list, then everything else.
// While something being watched is still downloading, other torrents wait.
// Unfinished downloads resume when the player starts. Finished torrents that
// nobody has watched for 10 minutes are closed, which stops sharing them.

const MEDIA_EXT = /\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts|mts|flv|wmv|mpg|mpeg|vob|ogv|mp3|m4a|aac|flac|ogg|opus|wav)$/i;
const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i;
const TORRENT_IDLE_MS = 10 * 60 * 1000;
let torrentClient = null;
let torrentClientStarting = null; // shared, so torrents opened together use one client
let torrentLoadError = '';
const torrentUse = new Map(); // infoHash -> last time it was streamed

function getTorrentClient() {
  torrentClientStarting ||= startTorrentClient().catch((err) => { torrentClientStarting = null; throw err; });
  return torrentClientStarting;
}

async function startTorrentClient() {
  try {
    const { default: WebTorrent } = await import('webtorrent');
    // TCP only: WebTorrent tries uTP first and falls back to TCP only after
    // several timed-out retries (~40 s per peer), which held up the start of
    // playback whenever uTP didn't connect.
    torrentClient = new WebTorrent({ maxConns: 80, utp: false });
    torrentClient.on('error', (err) => console.error('torrent:', err.message));
    return torrentClient;
  } catch (err) {
    torrentLoadError = err.code === 'ERR_MODULE_NOT_FOUND'
      ? 'Torrent support needs one extra install: run "npm install" in the player folder (the start scripts do this for you), then restart.'
      : `Torrent support could not start: ${err.message}`;
    throw new Error(torrentLoadError);
  }
}

function torrentFileSaved(hash) { return path.join(TORRENT_DIR, `${hash}.torrent`); }

// Adds (or finds) a torrent and waits for its metadata.
async function openTorrent(torrentId, { timeoutMs = 90000 } = {}) {
  const client = await getTorrentClient();
  const existing = await client.get(torrentId).catch(() => null);
  if (existing && existing.ready) return existing;
  return new Promise((resolve, reject) => {
    const t = existing || client.add(torrentId, { path: TORRENT_DIR, deselect: true });
    const timer = setTimeout(() => {
      reject(new Error('No peers sent the torrent details within 90 seconds. The torrent may have no seeders.'));
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      if (t.torrentFile) {
        fs.mkdirSync(TORRENT_DIR, { recursive: true });
        fs.writeFile(torrentFileSaved(t.infoHash), Buffer.from(t.torrentFile), () => {});
      }
      torrentUse.set(t.infoHash, Date.now());
      resolve(t);
      setImmediate(planDownloads);
    };
    if (t.ready) done();
    else t.once('ready', done);
    t.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

// Re-open a torrent from its saved .torrent file (or magnet) after a pause or restart.
// Requests that arrive together share one attempt, because a torrent can't be added twice.
const torrentsOpening = new Map(); // infoHash -> promise
function torrentByHash(hash) {
  if (!torrentsOpening.has(hash)) {
    torrentsOpening.set(hash, reopenTorrent(hash).finally(() => torrentsOpening.delete(hash)));
  }
  return torrentsOpening.get(hash);
}

async function reopenTorrent(hash) {
  const pl = db.playlists.find((p) => p.torrent && p.torrent.infoHash === hash);
  if (!pl) throw new Error('That torrent is not in any playlist.');
  const saved = torrentFileSaved(hash);
  // The saved copy can be empty if the player was closed while writing it.
  const copy = fs.existsSync(saved) ? fs.readFileSync(saved) : Buffer.alloc(0);
  const id = copy.length ? copy : pl.torrent.magnet;
  return openTorrent(id);
}

function torrentItems(t) {
  return t.files
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => MEDIA_EXT.test(f.name))
    .sort((a, b) => a.f.path.localeCompare(b.f.path, undefined, { numeric: true }))
    .map(({ f, i }) => {
      const parts = f.path.split(/[\\/]/);
      return {
        name: f.name.replace(/\.[^.]+$/, ''),
        logo: '', group: parts.length > 2 ? parts[parts.length - 2] : '', tvgId: '', duration: -1,
        url: `torrent:${t.infoHash}/${i}`, size: f.length, fileName: f.name, path: f.path,
      };
    });
}

async function addTorrentPlaylist(torrentId, name) {
  const t = await openTorrent(torrentId);
  const existing = db.playlists.find((p) => p.torrent && p.torrent.infoHash === t.infoHash);
  if (existing) return { pl: existing, existed: true };
  const items = torrentItems(t);
  if (!items.length) throw new Error('This torrent has no video or audio files.');
  const now = new Date().toISOString();
  const pl = {
    id: crypto.randomUUID(),
    name: (name || '').trim() || t.name || 'Torrent',
    source: null,
    torrent: { infoHash: t.infoHash, magnet: t.magnetURI, size: t.length, dirName: t.name },
    epgUrl: '', items, addedAt: now, updatedAt: now,
  };
  db.playlists.push(pl);
  saveDb(db);
  attachTorrentSubs(pl, t).catch((err) => console.error('torrent subtitles:', err.message));
  return { pl, existed: false };
}

// Subtitle files that come with the torrent are attached to the matching video:
// "Film.en.srt" next to it, "Subs/English.srt", or "Subs/<episode>/2_English.srt".
async function attachTorrentSubs(pl, t) {
  const done = new Set(pl.torrent.subsAdded || []);
  for (const [i, f] of t.files.entries()) {
    if (done.has(i) || !SUB_EXT.test(f.name) || f.length > 5e6) continue;
    const folders = f.path.toLowerCase().split(/[\\/]/).slice(0, -1);
    const base = f.name.replace(SUB_EXT, '').toLowerCase();
    const target = pl.items.length === 1 ? pl.items[0]
      : pl.items.find((it) => { const n = it.name.toLowerCase(); return base === n || base.startsWith(`${n}.`) || folders.includes(n); });
    if (!target) continue;
    const buf = Buffer.from(await f.arrayBuffer());
    if (!db.playlists.includes(pl)) return;
    const vtt = toVtt(decodeText(buf), f.name);
    if (/-->/.test(vtt)) addSubtitle(pl, target.url, { vtt, lang: guessLang(f.name), label: f.name.replace(SUB_EXT, ''), source: 'file' });
    done.add(i);
    pl.torrent.subsAdded = [...done];
    saveDb(db);
  }
}

// ---- download order

let watching = null;   // { hash, index, open } the torrent file being played, and how many requests are reading it
let watchedAt = 0;
let opened = '';       // infoHash of the torrent open in the list
const torrentPlans = new Map(); // infoHash -> the order last given to WebTorrent
const torrentNotes = new Map(); // infoHash -> why it isn't downloading

const torrentPlaylist = (hash) => db.playlists.find((p) => p.torrent && p.torrent.infoHash === hash);
const isWatching = () => !!watching && (watching.open > 0 || Date.now() - watchedAt < 60000);

// First unfinished file to fetch: the one in focus, then those after it, then the ones before.
function nextTorrentFile(t, focus) {
  const pl = torrentPlaylist(t.infoHash);
  const order = pl ? pl.items.map((it) => parseTorrentUrl(it.url)).filter(Boolean).map((x) => x.index) : [];
  const at = Math.max(0, order.indexOf(focus));
  return [...order.slice(at), ...order.slice(0, at)].find((i) => t.files[i] && t.files[i].progress < 1) ?? -1;
}

function planDownloads() {
  if (!torrentClient) return;
  const open = torrentClient.torrents.filter((t) => t.ready && !t.destroyed && torrentPlaylist(t.infoHash));
  const watched = isWatching() ? open.find((t) => t.infoHash === watching.hash) : null;
  const watchedFile = watched && watched.files[watching.index];
  // Others wait only while the watched file is really arriving, so a file with no peers can't block them.
  const exclusive = watchedFile && watchedFile.progress < 1 && watched.downloadSpeed > 0 ? watched
    : !watchedFile || watchedFile.progress === 1 ? open.find((t) => t.infoHash === opened && t.progress < 1 && t.downloadSpeed > 0) : null;
  // Share out the free space, starting with the torrent in focus. One that doesn't
  // fit after those before it isn't downloaded in full.
  let room = spaceForTorrents();
  const rank = (t) => (t === watched ? 0 : t.infoHash === opened ? 1 : 2);
  for (const t of [...open].sort((a, b) => rank(a) - rank(b))) {
    const pl = torrentPlaylist(t.infoHash);
    const last = t.pieces.length - 1;
    if (t.progress === 1) {
      torrentPlans.delete(t.infoHash);
      torrentNotes.delete(t.infoHash);
      if (!pl.torrent.done) { pl.torrent.done = true; saveDb(db); }
      continue;
    }
    let plan;
    const waiting = !!exclusive && exclusive !== t;
    const left = t.length * (1 - t.progress);
    const fits = room === null || left <= room;
    if (fits && room !== null) room -= left;
    if (!fits) {
      plan = 'full';
      torrentNotes.set(t.infoHash, 'Not enough disk space');
    } else if (waiting) {
      plan = 'wait';
      torrentNotes.set(t.infoHash, 'Waiting');
    } else {
      plan = String(nextTorrentFile(t, t === watched ? watching.index : -1));
      torrentNotes.delete(t.infoHash);
    }
    if (torrentPlans.get(t.infoHash) === plan) continue;
    torrentPlans.set(t.infoHash, plan);
    t.deselect(0, last);
    if (plan === 'full' || plan === 'wait') continue;
    // WebTorrent gives the piece range being streamed priority 1. The file in
    // focus gets 0 and the rest -1. It joins ranges that touch, so one piece is
    // left out on each side; the next plan picks those up.
    const f = t.files[Number(plan)];
    if (!f) { t.select(0, last, 0); continue; }
    const from = Math.floor(f.offset / t.pieceLength);
    const to = Math.floor((f.offset + f.length - 1) / t.pieceLength);
    if (to + 2 <= last) t.select(to + 2, last, -1);
    if (from - 2 >= 0) t.select(0, from - 2, -1);
    t.select(from, to, 0);
  }
}
setInterval(planDownloads, 2000).unref();

// Bytes torrents may still use. Some of the disk is always left free: 20 GB, or
// a tenth of a smaller disk. TORRENT_RESERVE_GB changes that.
function spaceForTorrents() {
  try {
    const d = fs.statfsSync(fs.existsSync(TORRENT_DIR) ? TORRENT_DIR : ROOT);
    const set = parseFloat(process.env.TORRENT_RESERVE_GB);
    const reserve = set >= 0 ? set * 1e9 : Math.min(20e9, (d.blocks * d.bsize) / 10);
    return Math.max(0, d.bavail * d.bsize - reserve);
  } catch { return null; }
}

// Carry on with unfinished downloads from last time.
async function resumeTorrents() {
  for (const pl of db.playlists.filter((p) => p.torrent && !p.torrent.done)) {
    torrentByHash(pl.torrent.infoHash).then((t) => {
      // Playlists saved by older versions don't know where their files are on disk.
      for (const it of pl.items) { const x = parseTorrentUrl(it.url); if (x && t.files[x.index]) it.path = t.files[x.index].path; }
      saveDb(db);
      return attachTorrentSubs(pl, t);
    }).catch((err) => console.error(`torrent (${pl.name}): ${err.message}`));
  }
}

// Where a torrent file is on disk, once all of it is there.
function finishedTorrentFile(item) {
  const x = parseTorrentUrl(item.url);
  const pl = x && torrentPlaylist(x.hash);
  if (!pl || !item.path) return null;
  const t = torrentClient && torrentClient.torrents.find((o) => o.infoHash === x.hash);
  const ready = pl.torrent.done || (t && t.ready && t.files[x.index] && t.files[x.index].progress === 1);
  const file = path.join(TORRENT_DIR, item.path);
  return ready && file.startsWith(TORRENT_DIR + path.sep) && fs.existsSync(file) ? file : null;
}

function parseTorrentUrl(u) {
  const m = /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(u || '');
  return m ? { hash: m[1].toLowerCase(), index: Number(m[2]) } : null;
}

async function handleTorrentStream(req, res, hash, index) {
  const pl = torrentPlaylist(hash);
  if (!pl) return sendJson(res, 404, { error: 'Unknown torrent' });
  // ffmpeg and ffprobe read through here too, and so does the browser to take a
  // still (?still); the player itself decides the focus.
  if (!/[?&]still\b/.test(req.url) && (!/^Lavf/i.test(req.headers['user-agent'] || '') || !isWatching())) {
    if (!watching || watching.hash !== hash || watching.index !== index) watching = { hash, index, open: 0 };
    const mark = watching;
    mark.open++;
    watchedAt = Date.now();
    res.on('close', () => { mark.open--; watchedAt = Date.now(); });
    planDownloads();
  }
  // A finished file plays straight from disk.
  const item = pl.items.find((it) => it.url.toLowerCase() === `torrent:${hash}/${index}`);
  const onDisk = item && finishedTorrentFile(item);
  if (onDisk) return serveFile(req, res, onDisk);
  const t = await torrentByHash(hash);
  const file = t.files[index];
  if (!file) return sendJson(res, 404, { error: 'File not found in torrent' });
  torrentUse.set(hash, Date.now());
  const size = file.length;
  const type = MIME[path.extname(file.name).toLowerCase()] || 'application/octet-stream';
  let start = 0;
  let end = size - 1;
  let status = 200;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    if (m[1]) start = parseInt(m[1], 10);
    if (m[2]) end = Math.min(parseInt(m[2], 10), size - 1);
    if (!m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
    if (start >= size || start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    status = 206;
  }
  const headers = { 'content-type': type, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  // Fetch the first few MB of this request first, so playback (or a seek) starts
  // as soon as possible instead of waiting behind other pieces.
  try {
    const pieceLen = t.pieceLength;
    const first = Math.floor((file.offset + start) / pieceLen);
    const ahead = Math.max(1, Math.ceil((8 * 1024 * 1024) / pieceLen));
    const last = Math.min(Math.floor((file.offset + end) / pieceLen), first + ahead);
    t.critical(first, last);
    // MP4/MOV files often keep their index (the "moov" box) at the very end, and
    // MKV keeps its cues there; players need it before they can start, so fetch
    // the tail early too instead of after the whole file.
    if (start === 0 && /\.(mp4|m4v|mov|mkv|webm)$/i.test(file.name)) {
      const tailBytes = Math.min(file.length, Math.max(4 * 1024 * 1024, Math.floor(file.length * 0.005)));
      const tailFirst = Math.floor((file.offset + file.length - tailBytes) / pieceLen);
      const tailLast = Math.floor((file.offset + file.length - 1) / pieceLen);
      t.critical(tailFirst, tailLast);
    }
  } catch { /* older API */ }
  const stream = file.createReadStream({ start, end });
  const keepAlive = setInterval(() => torrentUse.set(hash, Date.now()), 30000);
  const stop = () => { clearInterval(keepAlive); stream.destroy(); };
  req.on('close', stop);
  stream.on('error', () => { clearInterval(keepAlive); res.destroy(); });
  stream.on('end', () => clearInterval(keepAlive));
  stream.pipe(res);
}

function torrentStats() {
  const out = {};
  for (const pl of db.playlists) if (pl.torrent && pl.torrent.done) out[pl.torrent.infoHash] = { ready: true, done: true, peers: 0, down: 0, up: 0, progress: 1, files: [] };
  if (!torrentClient) return out;
  for (const t of torrentClient.torrents) {
    out[t.infoHash] = {
      ready: t.ready, done: t.ready && t.progress === 1, peers: t.numPeers, down: Math.round(t.downloadSpeed), up: Math.round(t.uploadSpeed),
      progress: t.ready ? t.progress : 0, downloaded: t.downloaded, note: torrentNotes.get(t.infoHash) || '',
      files: t.ready ? t.files.map((f) => Math.floor(f.progress * 1000) / 1000) : [],
    };
  }
  return out;
}

async function removeTorrent(hash, { deleteData = false } = {}) {
  if (torrentClient) {
    const t = await torrentClient.get(hash).catch(() => null);
    if (t) await new Promise((resolve) => torrentClient.remove(t, { destroyStore: deleteData }, () => resolve()));
  }
  torrentUse.delete(hash);
  torrentPlans.delete(hash);
  torrentNotes.delete(hash);
  if (deleteData) {
    fs.rm(torrentFileSaved(hash), { force: true }, () => {});
  }
}

// Close finished torrents nobody is watching (keeps their data on disk).
setInterval(() => {
  if (!torrentClient) return;
  for (const t of torrentClient.torrents) {
    if (!torrentUse.has(t.infoHash)) torrentUse.set(t.infoHash, Date.now());
    if (torrentPlaylist(t.infoHash) && !(t.ready && t.progress === 1)) continue; // still downloading
    if (Date.now() - torrentUse.get(t.infoHash) > TORRENT_IDLE_MS) removeTorrent(t.infoHash).catch(() => {});
  }
}, 60000).unref();

// ---------------------------------------------------------------- API

// ---------------------------------------------------------------- TV / Movies sections
// Every playlist lives under the TV tab or the Movies tab. The user can move one;
// otherwise it's guessed from where it came from and what it holds.
const SECTIONS = ['tv', 'movies', 'docs'];
const VOD_EXT = /\.(mp4|m4v|mkv|avi|mov|webm|wmv|ogv|mpg|mpeg)(\?|#|$)/i;
function sectionOf(pl) {
  if (SECTIONS.includes(pl.section)) return pl.section;
  if (pl.archive || pl.torrent || pl.id === DROPPED_ID) return 'movies';
  if (pl.xtream) return pl.xtream.kind === 'live' ? 'tv' : 'movies';
  const items = pl.items.slice(0, 500);
  if (!items.length) return 'tv';
  const vod = items.filter((it) => VOD_EXT.test(it.url) || it.duration > 0).length;
  return vod / items.length > 0.6 ? 'movies' : 'tv';
}

// ---------------------------------------------------------------- Free channels
// Free, ad-supported channels that their own services publish openly, as listed
// by the iptv-org project (one playlist per service). Pluto TV isn't offered:
// its list goes through a third-party redirector, not Pluto's own servers.
const IPTV_RAW = 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams';
const FREE_CHANNEL_SOURCES = [
  { id: 'us_local', name: 'US local and public channels', about: 'Local stations, city and county government, public access and community channels that stream themselves.' },
  { id: 'us_samsung', name: 'Samsung TV Plus (US)', about: 'Free ad-supported channels from Samsung TV Plus.' },
  { id: 'us_xumo', name: 'Xumo Play (US)', about: 'Free ad-supported channels from Xumo Play.' },
  { id: 'us_tubi', name: 'Tubi (US)', about: 'Free live channels from Tubi.' },
  { id: 'us_stirr', name: 'STIRR (US)', about: 'Free local news, weather and entertainment channels from STIRR.' },
  { id: 'us_roku', name: 'The Roku Channel (US)', about: 'Free live channels from The Roku Channel.' },
  { id: 'us_plex', name: 'Plex (US)', about: 'Free live channels from Plex.' },
  { id: 'us_distro', name: 'DistroTV (US)', about: 'Free channels from DistroTV.' },
].map((s) => ({ ...s, url: `${IPTV_RAW}/${s.id}.m3u` }));
// Free-TV/IPTV only lists channels broadcasters give out free-to-air, one tested link each.
FREE_CHANNEL_SOURCES.unshift({ id: 'free_tv', name: 'Free-TV: free-to-air channels worldwide', url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8',
  about: 'Public and free-to-air broadcasters from around the world, mostly in HD. A stricter list that only takes channels their broadcasters give out for free.' });

// ---------------------------------------------------------------- Internet Archive
// Public-domain and freely licensed films from archive.org's moving image collections.
const ARCHIVE_BASE = (process.env.ARCHIVE_BASE || 'https://archive.org').replace(/\/+$/, '');
// Each collection is a search, grouped by the tab it belongs to.
const ARCHIVE_COLLECTIONS = {
  movies_all: { name: 'All films', kind: 'movies', q: '' }, // filled in below from every movie collection
  feature_films: { name: 'Feature films', kind: 'movies', q: 'collection:(feature_films)' },
  genre_action: { name: 'Action', kind: 'movies', q: 'collection:(feature_films) AND subject:(action)' },
  genre_adventure: { name: 'Adventure', kind: 'movies', q: 'collection:(feature_films) AND subject:(adventure)' },
  Comedy_Films: { name: 'Comedy', kind: 'movies', q: 'collection:(Comedy_Films)' },
  genre_crime: { name: 'Crime', kind: 'movies', q: 'collection:(feature_films) AND subject:(crime)' },
  genre_drama: { name: 'Drama', kind: 'movies', q: 'collection:(feature_films) AND subject:(drama)' },
  genre_family: { name: 'Family', kind: 'movies', q: 'collection:(feature_films) AND subject:(family)' },
  genre_noir: { name: 'Film noir', kind: 'movies', q: 'collection:(feature_films) AND subject:("film noir" OR noir)' },
  genre_horror: { name: 'Horror', kind: 'movies', q: 'collection:(feature_films) AND subject:(horror)' },
  genre_musical: { name: 'Musicals', kind: 'movies', q: 'collection:(feature_films) AND subject:(musical)' },
  genre_mystery: { name: 'Mystery', kind: 'movies', q: 'collection:(feature_films) AND subject:(mystery)' },
  genre_romance: { name: 'Romance', kind: 'movies', q: 'collection:(feature_films) AND subject:(romance)' },
  SciFi_Horror: { name: 'Sci-fi and horror', kind: 'movies', q: 'collection:(SciFi_Horror)' },
  silent_films: { name: 'Silent films', kind: 'movies', q: 'collection:(silent_films)' },
  genre_thriller: { name: 'Thriller', kind: 'movies', q: 'collection:(feature_films) AND subject:(thriller)' },
  genre_war: { name: 'War', kind: 'movies', q: 'collection:(feature_films) AND subject:(war)' },
  genre_western: { name: 'Westerns', kind: 'movies', q: 'collection:(feature_films) AND subject:(western)' },
  animationandcartoons: { name: 'Cartoons', kind: 'movies', q: 'collection:(animationandcartoons)' },
  classic_tv: { name: 'Classic TV', kind: 'movies', q: 'collection:(classic_tv)' },
  tv_all: { name: 'All TV collections', kind: 'tv', q: '' }, // filled in below
  tv_classic: { name: 'Classic TV', kind: 'tv', q: 'collection:(classic_tv)' },
  docs_all: { name: 'All sources', kind: 'docs', q: '' }, // filled in below from every docs collection
  docs_features: { name: 'Documentary features', kind: 'docs', q: 'collection:(feature_films) AND subject:(documentary)' },
  docs_pd: { name: 'Public-domain documentaries', kind: 'docs', q: 'subject:(documentary) AND licenseurl:(*publicdomain*)' },
  docs_cc: { name: 'Creative Commons documentaries', kind: 'docs', q: 'subject:(documentary) AND licenseurl:(*creativecommons*)' },
  prelinger: { name: 'Prelinger Archives (vintage educational and industrial)', kind: 'docs', q: 'collection:(prelinger)' },
  nasa: { name: 'NASA films', kind: 'docs', q: 'collection:(nasa) AND subject:(film OR documentary OR video)' },
};
// "All" searches every collection of its tab at once. Genres are subjects
// inside feature_films, so only the collections themselves are needed.
for (const [allId, kind] of [['movies_all', 'movies'], ['docs_all', 'docs'], ['tv_all', 'tv']]) {
  ARCHIVE_COLLECTIONS[allId].q = '(' + Object.entries(ARCHIVE_COLLECTIONS)
    .filter(([id, c]) => c.kind === kind && id !== allId && !id.startsWith('genre_'))
    .map(([, c]) => `(${c.q})`).join(' OR ') + ')';
}
const ARCHIVE_DEFAULT = { movies: 'movies_all', docs: 'docs_all', tv: 'tv_all' };
const ARCHIVE_PLAYLISTS = {
  movies: { id: 'internet-archive', name: 'Internet Archive films' },
  docs: { id: 'internet-archive-docs', name: 'Internet Archive documentaries' },
  tv: { id: 'internet-archive-tv', name: 'Internet Archive TV' },
};
const ARCHIVE_SORTS = {
  popular: 'downloads desc',
  newest: 'publicdate desc',
  oldestAdded: 'publicdate asc',
  yearNew: 'year desc',
  year: 'year asc',
  title: 'titleSorter asc',
  titleDesc: 'titleSorter desc',
};

async function archiveJson(pathname) {
  let r;
  try {
    r = await fetch(ARCHIVE_BASE + pathname, { headers: { 'user-agent': 'PrivateTVPlayer/1.0' }, signal: AbortSignal.timeout(20000) });
  } catch (err) {
    throw new Error("Couldn't reach the Internet Archive. Check your connection and try again.");
  }
  if (!r.ok) throw new Error(`The Internet Archive answered ${r.status}. Try again in a moment.`);
  return r.json();
}

const firstOf = (v) => (Array.isArray(v) ? v[0] : v);
function shortText(v, n = 400) {
  const t = String(firstOf(v) || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

async function archiveSearch({ q = '', collection = 'feature_films', sort = 'popular', page = 1 }) {
  const coll = ARCHIVE_COLLECTIONS[collection] || ARCHIVE_COLLECTIONS.feature_films;
  const clean = String(q).replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim().slice(0, 100);
  let query = `${coll.q} AND mediatype:(movies)`;
  if (clean) query += ` AND (title:(${clean}) OR subject:(${clean}) OR creator:(${clean}))`;
  const params = new URLSearchParams({ q: query, rows: '50', page: String(Math.max(1, Number(page) || 1)), output: 'json' });
  for (const f of ['identifier', 'title', 'year', 'description', 'downloads', 'runtime', 'publicdate']) params.append('fl[]', f);
  params.append('sort[]', ARCHIVE_SORTS[sort] || ARCHIVE_SORTS.popular);
  const data = await archiveJson(`/advancedsearch.php?${params}`);
  const resp = data.response || {};
  return {
    total: resp.numFound || 0,
    items: (resp.docs || []).map((d) => ({
      id: d.identifier,
      title: shortText(d.title, 200) || d.identifier,
      year: String(firstOf(d.year) || '').slice(0, 4),
      description: shortText(d.description),
      downloads: d.downloads || 0,
      runtime: archiveRuntime(d.runtime),
      seconds: archiveSeconds(d.runtime),
      uploaded: String(d.publicdate || '').slice(0, 10),
      thumb: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(d.identifier)}`,
    })),
  };
}

// Archive runtimes come as "1:23:45", "83 min" or a bare number of minutes.
function archiveRuntime(v) {
  const t = shortText(v, 20);
  if (/^\d+$/.test(t)) return Number(t) < 400 ? `${t} min` : fmtDuration(Number(t));
  return t.includes(':') ? fmtDuration(parseRuntime(t)) || t : t;
}

function archiveSeconds(v) {
  const t = shortText(v, 20);
  if (/^\d+$/.test(t)) return Number(t) < 400 ? Number(t) * 60 : Number(t);
  if (t.includes(':')) return Math.max(0, parseRuntime(t));
  const h = t.match(/(\d+)\s*h/i), m = t.match(/(\d+)\s*m/i), sec = t.match(/(\d+)\s*s/i);
  return h || m || sec ? (h ? +h[1] * 3600 : 0) + (m ? +m[1] * 60 : 0) + (sec ? +sec[1] : 0) : 0;
}

function parseRuntime(v) {
  const t = String(firstOf(v) || '');
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t));
  const parts = t.split(':').map(Number);
  if (parts.length >= 2 && parts.every((n) => !Number.isNaN(n))) return parts.reduce((a, n) => a * 60 + n, 0);
  return -1;
}

// Pick the best file a browser can play: H.264 MP4 first (largest), then WebM/Ogg,
// then anything else, which ffmpeg converts.
function pickArchiveFile(files) {
  const videos = files.filter((f) => /\.(mp4|m4v|webm|ogv|mkv|avi|mpe?g|mov)$/i.test(f.name));
  const score = (f) => {
    const fmt = String(f.format || '');
    if (/\.(mp4|m4v)$/i.test(f.name) && /h\.264|mpeg4/i.test(fmt)) return 4;
    if (/\.(mp4|m4v)$/i.test(f.name)) return 3;
    if (/\.(webm|ogv)$/i.test(f.name)) return 2;
    return 1;
  };
  videos.sort((a, b) => score(b) - score(a) || Number(b.size || 0) - Number(a.size || 0));
  return videos[0] || null;
}

async function archiveItem(id) {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(id)) throw new Error('Not an Internet Archive item.');
  const data = await archiveJson(`/metadata/${encodeURIComponent(id)}`);
  if (!data || !data.metadata) throw new Error('That film is no longer on the Internet Archive.');
  const files = Array.isArray(data.files) ? data.files : [];
  const file = pickArchiveFile(files);
  if (!file) throw new Error("This entry has no video file the player can use.");
  const m = data.metadata;
  const dl = (name) => `${ARCHIVE_BASE}/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
  const subs = files.filter((f) => /\.(srt|vtt)$/i.test(f.name)).slice(0, 4).map((f) => ({ name: f.name, url: dl(f.name) }));
  const year = String(firstOf(m.year) || firstOf(m.date) || '').slice(0, 4);
  const collections = [].concat(m.collection || []);
  return {
    id,
    title: shortText(m.title, 200) || id,
    year: /^\d{4}$/.test(year) ? year : '',
    description: shortText(m.description, 600),
    license: shortText(m.licenseurl, 200),
    group: (ARCHIVE_COLLECTIONS[collections.find((c) => ARCHIVE_COLLECTIONS[c])] || {}).name || 'Internet Archive',
    url: dl(file.name),
    duration: parseRuntime(file.length || m.runtime),
    thumb: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(id)}`,
    subs,
  };
}

// Save a film to the "Internet Archive films" playlist (once) and return where it is.
async function addArchiveFilm(id, kind = 'movies') {
  const film = await archiveItem(id);
  const now = new Date().toISOString();
  const target = ARCHIVE_PLAYLISTS[kind] || ARCHIVE_PLAYLISTS.movies;
  let pl = db.playlists.find((p) => p.id === target.id);
  if (!pl) {
    pl = { id: target.id, name: target.name, source: null, epgUrl: '', archive: true, items: [], addedAt: now, updatedAt: now };
    if (kind !== 'movies') pl.section = kind;
    db.playlists.push(pl);
  }
  let index = pl.items.findIndex((it) => it.archiveId === id || it.url === film.url);
  if (index === -1) {
    pl.items.unshift({
      name: film.year ? `${film.title} (${film.year})` : film.title,
      logo: film.thumb, group: film.group, tvgId: '', duration: film.duration,
      url: film.url, archiveId: id,
    });
    index = 0; // newest first
    pl.updatedAt = now;
    saveDb(db);
    // Attach the film's own subtitle files, if it has any.
    for (const s of film.subs) {
      try {
        const r = await fetch(s.url, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) continue;
        const vtt = toVtt(decodeText(Buffer.from(await r.arrayBuffer())), s.name);
        if (vtt) addSubtitle(pl, film.url, { vtt, label: s.name.replace(/\.[^.]+$/, ''), lang: guessLang(s.name), source: 'archive' });
      } catch {}
    }
  }
  return { playlist: playlistSummary(pl), index, film };
}

// ---------------------------------------------------------------- Other free sources
// Official channels, open-movie and public-domain libraries: see sources.js.
const sources = createSources({
  archiveSearch: ({ collection, kind, ...rest }) => archiveSearch({ ...rest, collection: ARCHIVE_COLLECTIONS[collection] ? collection : ARCHIVE_DEFAULT[kind] || 'movies_all' }),
  getYoutubeKey: () => youtubeKey(),
});
const FREE_PLAYLISTS = {
  movies: { id: 'free-films', name: 'Saved free films' },
  docs: { id: 'free-docs', name: 'Saved free documentaries' },
  tv: { id: 'free-tv', name: 'Saved free shows' },
};

// Save a Wikimedia Commons or Library of Congress file to the tab's "Saved free…"
// playlist (once). The file is looked up again here, never taken from the browser.
async function addFreeFile(source, id, kind) {
  const film = await sources.resolve(source, id);
  const now = new Date().toISOString();
  const target = FREE_PLAYLISTS[kind] || FREE_PLAYLISTS.movies;
  let pl = db.playlists.find((p) => p.id === target.id);
  if (!pl) {
    pl = { id: target.id, name: target.name, source: null, epgUrl: '', archive: true, section: kind, items: [], addedAt: now, updatedAt: now };
    db.playlists.push(pl);
  }
  let index = pl.items.findIndex((it) => it.freeId === `${source}:${id}` || it.url === film.url);
  if (index === -1) {
    pl.items.unshift({
      name: film.year && !film.title.includes(film.year) ? `${film.title} (${film.year})` : film.title,
      logo: film.thumb || '', group: film.sourceName, tvgId: '', duration: film.duration || -1,
      url: film.url, freeId: `${source}:${id}`,
    });
    index = 0;
    pl.updatedAt = now;
    saveDb(db);
  }
  return { playlist: playlistSummary(pl), index };
}

function playlistSummary(pl) {
  return {
    id: pl.id, name: pl.name, source: pl.source, epgUrl: pl.epgUrl || '',
    section: sectionOf(pl), sectionSet: SECTIONS.includes(pl.section), archive: !!pl.archive,
    xtream: pl.xtream ? { server: pl.xtream.server, username: pl.xtream.username, kind: pl.xtream.kind } : null,
    torrent: pl.torrent ? { infoHash: pl.torrent.infoHash, size: pl.torrent.size } : null,
    count: pl.items.length, addedAt: pl.addedAt, updatedAt: pl.updatedAt,
  };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'playlists', id?, action?]

  // POST /api/upload  (raw file body, X-Filename header)
  if (req.method === 'POST' && parts[1] === 'upload') return handleUpload(req, res, url);

  // GET /api/status
  if (req.method === 'GET' && parts[1] === 'status') {
    return sendJson(res, 200, { app: 'private-tv-player', pid: process.pid, ffmpeg: !!FFMPEG, osdb: !!osdbKey(), osdbFromEnv: !!process.env.OSDB_API_KEY, subLang: settings.subLang || 'en', airplay: airplayStatus() });
  }

  // GET /api/thumb?url=<entry>  -> a still from a video on this computer
  // PUT the same with a JPEG    -> keeps a still the browser took (for when ffmpeg isn't installed)
  if (parts[1] === 'thumb') {
    const entry = url.searchParams.get('url') || '';
    const item = /^torrent:/i.test(entry) || isLocalPath(entry)
      ? db.playlists.flatMap((p) => p.items).find((it) => it.url === entry) : null;
    if (item && req.method === 'PUT') {
      const chunks = [];
      let size = 0;
      for await (const c of req) { size += c.length; if (size > 2e6) break; chunks.push(c); }
      const jpg = Buffer.concat(chunks);
      if (size > 2e6 || jpg.subarray(0, 3).toString('hex') !== 'ffd8ff') return sendJson(res, 400, { error: 'Not a small JPEG picture' });
      fs.mkdirSync(THUMB_DIR, { recursive: true });
      fs.writeFileSync(thumbFile(entry), jpg);
      return sendJson(res, 200, { ok: true });
    }
    const file = item && req.method === 'GET' && await videoThumb(item).catch(() => null);
    if (!file) return sendJson(res, 404, { error: 'No picture for this video' });
    res.setHeader('cache-control', 'max-age=86400');
    res.setHeader('content-type', 'image/jpeg');
    return fs.createReadStream(file).pipe(res);
  }

  // GET /api/free-channels
  if (req.method === 'GET' && parts[1] === 'free-channels') {
    const added = new Map(db.playlists.filter((p) => p.source).map((p) => [p.source, p.id]));
    return sendJson(res, 200, { sources: FREE_CHANNEL_SOURCES.map((s) => ({ ...s, playlistId: added.get(s.url) || null })) });
  }

  // GET /api/sources?kind= | /api/sources/search?kind=&source=&q=&sort=&page=&collection= | POST /api/sources/add { source, id, kind }
  if (parts[1] === 'sources') {
    const kindOf = (k) => (SECTIONS.includes(k) ? k : 'movies');
    if (req.method === 'GET' && !parts[2]) {
      return sendJson(res, 200, { sources: sources.list(url.searchParams.get('kind') ? kindOf(url.searchParams.get('kind')) : ''), youtubeKey: !!youtubeKey() });
    }
    if (req.method === 'GET' && parts[2] === 'search') {
      const p = Object.fromEntries(url.searchParams);
      try {
        return sendJson(res, 200, await sources.search({ ...p, kind: kindOf(p.kind) }));
      } catch (err) { return sendJson(res, 400, { error: err.message }); }
    }
    if (req.method === 'POST' && parts[2] === 'add') {
      const body = JSON.parse((await readBody(req)) || '{}');
      try {
        return sendJson(res, 200, await addFreeFile(String(body.source || ''), String(body.id || ''), kindOf(body.kind)));
      } catch (err) { return sendJson(res, 502, { error: err.message }); }
    }
  }

  // GET /api/archive/collections | /api/archive/search?q=&collection=&sort=&page= | POST /api/archive/add { id }
  if (parts[1] === 'archive') {
    if (req.method === 'GET' && parts[2] === 'collections') {
      return sendJson(res, 200, {
        collections: Object.entries(ARCHIVE_COLLECTIONS).map(([id, c]) => ({ id, name: c.name, kind: c.kind })),
        defaults: ARCHIVE_DEFAULT,
      });
    }
    if (req.method === 'GET' && parts[2] === 'search') {
      try {
        return sendJson(res, 200, await archiveSearch(Object.fromEntries(url.searchParams)));
      } catch (err) { return sendJson(res, 502, { error: err.message }); }
    }
    if (req.method === 'POST' && parts[2] === 'add') {
      const body = JSON.parse((await readBody(req)) || '{}');
      try {
        return sendJson(res, 200, await addArchiveFilm(String(body.id || ''), SECTIONS.includes(body.kind) ? body.kind : 'movies'));
      } catch (err) { return sendJson(res, 502, { error: err.message }); }
    }
  }

  // POST /api/torrents/open  { hash }  -> the torrent now open in the list goes first
  if (req.method === 'POST' && parts[1] === 'torrents' && parts[2] === 'open') {
    opened = String(JSON.parse((await readBody(req)) || '{}').hash || '');
    planDownloads();
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/torrents  { magnet, name? }  or raw .torrent body with X-Filename header
  if (req.method === 'POST' && parts[1] === 'torrents') {
    let torrentId;
    let name = '';
    if (/json/.test(req.headers['content-type'] || '')) {
      const body = JSON.parse((await readBody(req)) || '{}');
      torrentId = String(body.magnet || '').trim();
      name = body.name || '';
      if (!/^magnet:\?/i.test(torrentId) && !/^[0-9a-f]{40}$/i.test(torrentId)) return sendJson(res, 400, { error: 'Paste a magnet link (it starts with magnet:?).' });
    } else {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      torrentId = Buffer.concat(chunks);
      if (!torrentId.length) return sendJson(res, 400, { error: 'Empty .torrent file' });
    }
    const { pl, existed } = await addTorrentPlaylist(torrentId, name);
    return sendJson(res, existed ? 200 : 201, { ...playlistSummary(pl), existed });
  }

  // GET /api/torrents  -> live stats (peers, speed, progress)
  if (req.method === 'GET' && parts[1] === 'torrents') {
    return sendJson(res, 200, { available: !torrentLoadError, error: torrentLoadError, stats: torrentStats() });
  }

  // PATCH /api/settings  { osdbKey?, subLang? }
  if (req.method === 'PATCH' && parts[1] === 'settings') {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (typeof body.osdbKey === 'string') settings.osdbKey = body.osdbKey.trim();
    if (typeof body.subLang === 'string') settings.subLang = body.subLang.trim().toLowerCase();
    if (typeof body.youtubeKey === 'string') settings.youtubeKey = body.youtubeKey.trim().slice(0, 100);
    if (typeof body.airplay === 'boolean') {
      settings.airplay = body.airplay;
      if (body.airplay) startLan(); else stopLan();
      if (body.airplay) await new Promise((r) => setTimeout(r, 150)); // let the listener report a port clash
    }
    saveSettings(settings);
    return sendJson(res, 200, { ok: true, osdb: !!osdbKey(), youtubeKey: !!youtubeKey(), subLang: settings.subLang || 'en', airplay: airplayStatus() });
  }

  // GET /api/opensubtitles/search?query=&languages=&playlist=&url=
  if (req.method === 'GET' && parts[1] === 'opensubtitles') {
    const u = url.searchParams.get('url') || '';
    const results = await osdbSearch({
      query: url.searchParams.get('query') || '',
      languages: url.searchParams.get('languages') || preferredLang(),
      url: isPlaylistUrl(u) ? u : '',
    });
    return sendJson(res, 200, results);
  }

  // POST /api/xtream  { server, username, password, name?, live, movies, series }
  if (req.method === 'POST' && parts[1] === 'xtream') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const { cfg } = await xtreamLogin(body);
    const kinds = ['live', 'movies', 'series'].filter((k) => body[k]);
    if (!kinds.length) return sendJson(res, 400, { error: 'Pick at least one of live TV, movies or series.' });
    const baseName = (body.name || '').trim() || new URL(cfg.server).hostname;
    const label = { live: 'Live TV', movies: 'Movies', series: 'Series' };
    const created = [];
    for (const kind of kinds) {
      const items = await xtreamItems(cfg, kind);
      if (!items.length) continue;
      const now = new Date().toISOString();
      const pl = {
        id: crypto.randomUUID(),
        name: kinds.length > 1 ? `${baseName} · ${label[kind]}` : baseName,
        source: null,
        xtream: { ...cfg, kind },
        epgUrl: kind === 'live' ? `${cfg.server}/xmltv.php?username=${encodeURIComponent(cfg.username)}&password=${encodeURIComponent(cfg.password)}` : '',
        items, addedAt: now, updatedAt: now,
      };
      db.playlists.push(pl);
      created.push(playlistSummary(pl));
    }
    if (!created.length) return sendJson(res, 400, { error: 'The provider returned no channels, movies or series for this account.' });
    saveDb(db);
    return sendJson(res, 201, created);
  }

  if (parts[1] !== 'playlists') return sendJson(res, 404, { error: 'Unknown endpoint' });

  // PUT /api/playlists/order  { ids: [...] } -> those playlists take the places
  // they already hold, in the given order (one tab's playlists at a time).
  if (req.method === 'PUT' && parts[2] === 'order' && parts.length === 3) {
    const body = JSON.parse((await readBody(req)) || '{}');
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const moving = ids.map((id) => db.playlists.find((p) => p.id === id)).filter(Boolean);
    if (moving.length !== ids.length || new Set(ids).size !== ids.length) return sendJson(res, 400, { error: 'Unknown playlist in the new order.' });
    const slots = db.playlists.map((p, i) => (ids.includes(p.id) ? i : -1)).filter((i) => i >= 0);
    slots.forEach((slot, k) => { db.playlists[slot] = moving[k]; });
    saveDb(db);
    return sendJson(res, 200, db.playlists.map(playlistSummary));
  }

  // GET /api/playlists
  if (req.method === 'GET' && parts.length === 2) {
    return sendJson(res, 200, db.playlists.map(playlistSummary));
  }

  // POST /api/playlists  { name?, source? (URL or path), content? (raw m3u text) }
  if (req.method === 'POST' && parts.length === 2) {
    const body = JSON.parse((await readBody(req)) || '{}');
    let text = body.content;
    let base = '';
    const source = (body.source || '').trim();
    if (!text) {
      if (!source) return sendJson(res, 400, { error: 'Give a playlist URL, a file path, or the file itself.' });
      ({ text, base } = await readPlaylistSource(source));
    }
    const parsed = parseM3U(text, base);
    if (!parsed.items.length) return sendJson(res, 400, { error: 'No playable entries were found in that playlist.' });
    const now = new Date().toISOString();
    const fallbackName = source ? decodeURIComponent(source.split(/[/\\]/).pop().split('?')[0]) : 'Playlist';
    const pl = {
      id: crypto.randomUUID(),
      name: (body.name || '').trim() || fallbackName || 'Playlist',
      source: source || null,
      epgUrl: parsed.epgUrl,
      items: parsed.items,
      addedAt: now,
      updatedAt: now,
    };
    db.playlists.push(pl);
    saveDb(db);
    return sendJson(res, 201, playlistSummary(pl));
  }

  const pl = db.playlists.find((p) => p.id === parts[2]);
  if (!pl) return sendJson(res, 404, { error: 'Playlist not found' });

  // GET /api/playlists/:id
  if (req.method === 'GET' && parts.length === 3) {
    return sendJson(res, 200, { ...playlistSummary(pl), items: pl.items, health: pl.health || {} });
  }

  // PATCH /api/playlists/:id  { name }
  if (req.method === 'PATCH' && parts.length === 3) {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (typeof body.name === 'string' && body.name.trim()) pl.name = body.name.trim();
    if (SECTIONS.includes(body.section)) pl.section = body.section;
    else if (body.section === 'auto') delete pl.section;
    if (typeof body.epgUrl === 'string' && body.epgUrl.trim() !== pl.epgUrl) {
      pl.epgUrl = body.epgUrl.trim();
      pl.epgCustom = true; // keep the user's guide link when the playlist is refreshed
      dropGuide(pl.id);
    }
    pl.updatedAt = new Date().toISOString();
    saveDb(db);
    return sendJson(res, 200, playlistSummary(pl));
  }

  // DELETE /api/playlists/:id
  if (req.method === 'DELETE' && parts.length === 3) {
    db.playlists = db.playlists.filter((p) => p !== pl);
    saveDb(db);
    if (pl.torrent) {
      await removeTorrent(pl.torrent.infoHash, { deleteData: true });
      // WebTorrent stores files under data/torrents/<torrent name>
      const dir = path.join(TORRENT_DIR, path.basename(pl.torrent.dirName || ''));
      if (pl.torrent.dirName && dir.startsWith(TORRENT_DIR + path.sep)) fs.rm(dir, { recursive: true, force: true }, () => {});
    }
    for (const it of pl.items) { fs.rm(thumbFile(it.url), { force: true }, () => {}); trackCache.delete(it.url); }
    cleanupMedia();
    cleanupSubs();
    dropGuide(pl.id);
    return sendJson(res, 200, { ok: true });
  }

  // DELETE /api/playlists/:id/items/:index
  if (req.method === 'DELETE' && parts[3] === 'items' && parts[4] !== undefined) {
    const i = Number(parts[4]);
    if (!Number.isInteger(i) || i < 0 || i >= pl.items.length) return sendJson(res, 404, { error: 'Entry not found' });
    pl.items.splice(i, 1);
    pl.updatedAt = new Date().toISOString();
    if (!pl.items.length && pl.id === DROPPED_ID) db.playlists = db.playlists.filter((p) => p !== pl);
    saveDb(db);
    cleanupMedia();
    return sendJson(res, 200, playlistSummary(pl));
  }

  // POST /api/playlists/:id/series/:index  -> replace a series entry with its episodes
  if (req.method === 'POST' && parts[3] === 'series') {
    const i = Number(parts[4]);
    const item = pl.items[i];
    if (!pl.xtream || !item || !item.series) return sendJson(res, 404, { error: 'Series not found' });
    const episodes = await xtreamEpisodes(pl.xtream, item.url.split(':')[1], item.name);
    if (!episodes.length) return sendJson(res, 404, { error: 'The provider has no episodes for this series.' });
    pl.items.splice(i, 1, ...episodes);
    pl.updatedAt = new Date().toISOString();
    saveDb(db);
    return sendJson(res, 200, { first: i, count: episodes.length, group: item.name });
  }

  // Subtitles for one entry: /api/playlists/:id/subs?url=<entry url>
  if (parts[3] === 'subs') {
    const entryUrl = url.searchParams.get('url') || '';
    if (!pl.items.some((it) => it.url === entryUrl)) return sendJson(res, 404, { error: 'Entry not found' });
    pl.subs ||= {};
    // GET: added subtitles plus embedded tracks (ffprobe)
    if (req.method === 'GET' && !parts[4]) {
      const embedded = url.searchParams.get('embedded') === '1' ? await probeTracks(entryUrl) : null;
      const onDisk = isLocalPath(entryUrl) || !!finishedTorrentFile(pl.items.find((it) => it.url === entryUrl));
      return sendJson(res, 200, { added: pl.subs[entryUrl] || [], embedded, audio: embedded ? preferredAudio(embedded.audio) : 0, onDisk });
    }
    // POST raw file body (X-Filename header): add a subtitle file
    if (req.method === 'POST' && parts[4] === 'file') {
      const name = decodeURIComponent(req.headers['x-filename'] || 'subtitles.srt');
      const raw = await new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size > 10 * 1024 * 1024) { reject(new Error('Subtitle file is too large')); req.destroy(); } else chunks.push(c); });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });
      const vtt = toVtt(decodeText(raw), name);
      if (!/-->/.test(vtt)) return sendJson(res, 400, { error: 'No subtitles were found in that file.' });
      const lang = guessLang(name);
      return sendJson(res, 201, addSubtitle(pl, entryUrl, { vtt, lang, label: name.replace(/\.(srt|vtt|ass|ssa)$/i, ''), source: 'file' }));
    }
    // POST { n, label, lang }: save an embedded track as WebVTT
    if (req.method === 'POST' && parts[4] === 'embedded') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const vtt = await extractEmbeddedSub(entryUrl, Number(body.n) || 0);
      return sendJson(res, 201, addSubtitle(pl, entryUrl, { vtt, lang: body.lang, label: body.label, source: 'embedded' }));
    }
    // POST { fileId, lang, label }: download from OpenSubtitles
    if (req.method === 'POST' && parts[4] === 'opensubtitles') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const { text, name } = await osdbDownload(body.fileId);
      return sendJson(res, 201, addSubtitle(pl, entryUrl, { vtt: toVtt(text, name), lang: body.lang, label: body.label || name, source: 'opensubtitles' }));
    }
    // DELETE /subs/<subId>
    if (req.method === 'DELETE' && parts[4]) {
      pl.subs[entryUrl] = (pl.subs[entryUrl] || []).filter((s) => s.id !== parts[4]);
      if (!pl.subs[entryUrl].length) delete pl.subs[entryUrl];
      saveDb(db);
      cleanupSubs();
      return sendJson(res, 200, pl.subs[entryUrl] || []);
    }
    return sendJson(res, 404, { error: 'Unknown endpoint' });
  }

  // POST /api/playlists/:id/check  { indices: [..] }  (at most 60 per call)
  if (req.method === 'POST' && parts[3] === 'check') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const indices = (Array.isArray(body.indices) ? body.indices : []).map(Number).filter(Number.isInteger).slice(0, 60);
    return sendJson(res, 200, await checkEntries(pl, indices));
  }

  // POST /api/playlists/:id/health  { url, s, why }  (result of actually playing it)
  if (req.method === 'POST' && parts[3] === 'health') {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (!pl.items.some((it) => it.url === body.url) || !['ok', 'warn', 'bad', 'offline'].includes(body.s)) {
      return sendJson(res, 400, { error: 'Bad status' });
    }
    pl.health ||= {};
    pl.health[body.url] = { s: body.s, why: String(body.why || '').slice(0, 200), at: Date.now(), played: true };
    saveDb(db);
    return sendJson(res, 200, { ok: true });
  }

  // GET /api/playlists/:id/guide[?reload=1]  -> what's on now and next, by entry index
  if (req.method === 'GET' && parts[3] === 'guide') {
    if (!pl.epgUrl) return sendJson(res, 200, { source: '', entries: {} });
    const entry = await loadGuide(pl, url.searchParams.get('reload') === '1');
    return sendJson(res, 200, {
      source: pl.epgUrl,
      loadedAt: entry ? entry.loadedAt : null,
      error: entry ? entry.error : '',
      matched: entry ? Object.keys(entry.map).length : 0,
      entries: nowAndNext(entry),
    });
  }

  // POST /api/playlists/:id/refresh  (re-download from its URL or file)
  if (req.method === 'POST' && parts[3] === 'refresh') {
    let parsed;
    if (pl.xtream) {
      parsed = { items: await xtreamItems(pl.xtream, pl.xtream.kind), epgUrl: pl.epgUrl };
    } else {
      if (!pl.source) return sendJson(res, 400, { error: 'This playlist was uploaded, so there is nothing to refresh from.' });
      const { text, base } = await readPlaylistSource(pl.source);
      parsed = parseM3U(text, base);
    }
    if (!parsed.items.length) return sendJson(res, 400, { error: 'The refreshed playlist has no entries.' });
    pl.items = parsed.items;
    if (!pl.epgCustom) pl.epgUrl = parsed.epgUrl;
    if (pl.health) {
      const urls = new Set(pl.items.map((it) => it.url));
      for (const u of Object.keys(pl.health)) if (!urls.has(u)) delete pl.health[u];
    }
    dropGuide(pl.id);
    pl.updatedAt = new Date().toISOString();
    saveDb(db);
    return sendJson(res, 200, playlistSummary(pl));
  }

  return sendJson(res, 404, { error: 'Unknown endpoint' });
}

// ---------------------------------------------------------------- router

// ---------------------------------------------------------------- AirPlay sharing
// An Apple TV fetches the video itself, so it can't use this machine's
// 127.0.0.1 address. When the user turns on AirPlay sharing, a second listener
// on the home network serves only the video routes, and only under a secret
// path (/k/<token>/...), so other devices can't browse the player or its API.
let lanServer = null;
let lanError = '';
const lanPort = () => Number(process.env.AIRPLAY_PORT) || PORT + 1;

function lanAddresses() {
  const out = [];
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  // Home networks first (192.168.x, 10.x, 172.16-31.x), then anything else.
  const home = (ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  return out.sort((a, b) => home(b) - home(a));
}

function airplayStatus() {
  return {
    enabled: !!settings.airplay, running: !!lanServer, error: lanError,
    port: lanPort(), token: settings.airplay ? settings.airplayToken : '', hosts: lanAddresses(),
  };
}

function startLan(tries = 0) {
  if (lanServer) return;
  if (!settings.airplayToken) { settings.airplayToken = crypto.randomBytes(18).toString('base64url'); saveSettings(settings); }
  const expected = Buffer.from(settings.airplayToken);
  const srv = http.createServer(async (req, res) => {
    const m = /^\/k\/([A-Za-z0-9_-]{8,64})(\/.*)$/.exec((req.url || '').split('?')[0]);
    const given = m ? Buffer.from(m[1]) : Buffer.alloc(0);
    if (!m || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      res.writeHead(404); return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    const url = new URL(m[2] + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''), 'http://lan');
    req.mediaPrefix = `/k/${m[1]}`;
    try {
      if (!(await handleMedia(req, res, url))) { res.writeHead(404); res.end(); }
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Server error' }); else res.destroy();
    }
  });
  srv.on('error', (err) => {
    lanServer = null;
    // Right after a restart the old copy may still hold the port for a moment.
    if (err.code === 'EADDRINUSE' && tries < 10 && settings.airplay) {
      setTimeout(() => startLan(tries + 1), 1000);
      return;
    }
    lanError = err.code === 'EADDRINUSE' ? `Port ${lanPort()} is in use, so AirPlay sharing couldn't start.` : err.message;
    console.error('AirPlay sharing:', lanError);
    lanServer = null;
  });
  srv.listen(lanPort(), '0.0.0.0', () => {
    lanError = '';
    console.log(`AirPlay sharing is on: devices on your network can play videos from port ${lanPort()}.`);
  });
  lanServer = srv;
}

function stopLan() {
  if (!lanServer) return;
  lanServer.close();
  lanServer.closeAllConnections?.();
  lanServer = null;
}

// ---------------------------------------------------------------- subtitles over AirPlay
// An AirPlay device only gets the video URL, never the page's <track> captions.
// To show subtitles on the TV they have to be part of an HLS stream as a WebVTT
// rendition. HLS sources are wrapped in a small master playlist that adds one;
// single files (MP4, MKV, torrents) are repackaged to HLS by ffmpeg with the
// subtitles included.

const SUB_ID = /^[0-9a-f-]{36}$/;
const subFile = (id) => path.join(SUBS_DIR, `${id}.vtt`);

// First presentation timestamp in an MPEG-TS buffer (90 kHz), or null.
function tsFirstPts(b) {
  let o = 0;
  while (o + 376 < b.length && !(b[o] === 0x47 && b[o + 188] === 0x47)) o++;
  for (; o + 188 <= b.length; o += 188) {
    if (b[o] !== 0x47 || !(b[o + 1] & 0x40)) continue;
    const afc = (b[o + 3] >> 4) & 3;
    let p = o + 4;
    if (afc & 2) p += 1 + b[p];
    if (!(afc & 1) || p + 14 > o + 188) continue;
    if (b[p] !== 0 || b[p + 1] !== 0 || b[p + 2] !== 1) continue; // PES start code
    const sid = b[p + 3];
    if (sid < 0xc0 || sid > 0xef) continue; // audio or video streams only
    if (!(b[p + 7] & 0x80)) continue; // no PTS
    const q = p + 9;
    return ((b[q] & 0x0e) * 536870912) + (b[q + 1] << 22) + ((b[q + 2] & 0xfe) << 14) + (b[q + 3] << 7) + (b[q + 4] >> 1);
  }
  return null;
}

// Read an HLS playlist given as one of the player's own paths or a remote URL.
async function readHlsSource(src) {
  if (src.startsWith('/local?')) {
    const file = localPathOf(new URL(src, 'http://x').searchParams.get('path') || '');
    if (!isAllowedLocal(file)) throw new Error('That file is not in any saved playlist.');
    return { text: fs.readFileSync(file, 'utf8'), base: pathToFileURL(file).href, local: true };
  }
  const target = src.startsWith('/proxy?') ? new URL(src, 'http://x').searchParams.get('url') : src;
  if (!/^https?:\/\//i.test(target || '')) throw new Error('Unsupported source');
  const r = await fetch(target, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`The stream answered ${r.status}`);
  return { text: await r.text(), base: r.url || target, local: false };
}

// The URL the TV should use for a playlist entry found in a manifest.
function hlsEntryUrl(u, src, prefix) {
  if (src.local) {
    const abs = new URL(u, src.base);
    return abs.protocol === 'file:' ? `${prefix}/local?path=${encodeURIComponent(fileURLToPath(abs))}` : proxyUrlFor(abs.href, prefix);
  }
  return proxyUrlFor(new URL(u, src.base).href, prefix);
}

async function fetchStart(url) {
  if (url.protocol === 'file:') {
    const fd = fs.openSync(fileURLToPath(url), 'r');
    try { const b = Buffer.alloc(65536); const n = fs.readSync(fd, b, 0, b.length, 0); return b.subarray(0, n); } finally { fs.closeSync(fd); }
  }
  const r = await fetch(url, { headers: { 'user-agent': USER_AGENT, range: 'bytes=0-65535' }, signal: AbortSignal.timeout(15000) });
  return Buffer.from(await r.arrayBuffer()).subarray(0, 65536);
}

// Total duration (seconds) and first PTS of a media playlist. Live playlists have no end.
async function mediaInfo(text, base) {
  if (!/#EXT-X-ENDLIST/.test(text)) return { live: true };
  let dur = 0;
  let first = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^#EXTINF:([\d.]+)/.exec(lines[i]);
    if (m) dur += Number(m[1]);
    else if (first === null && lines[i].trim() && !lines[i].startsWith('#')) first = lines[i].trim();
  }
  let pts = 0;
  if (first && !/#EXT-X-MAP/.test(text)) {
    try { pts = tsFirstPts(await fetchStart(new URL(first, base))) ?? 0; } catch { pts = 0; }
  }
  return { live: false, dur, pts };
}

function subtitleMeta(id) {
  for (const pl of db.playlists) {
    for (const list of Object.values(pl.subs || {})) {
      const s = list.find((x) => x.id === id);
      if (s) return s;
    }
  }
  return { label: 'Subtitles', lang: '' };
}

function subsRendition(prefix, id, dur, pts) {
  const meta = subtitleMeta(id);
  const name = String(meta.label || 'Subtitles').replace(/"/g, "'");
  const lang = /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(meta.lang || '') ? `,LANGUAGE="${meta.lang}"` : '';
  const uri = `${prefix}/airplay/subs.m3u8?sub=${id}&dur=${dur.toFixed(3)}&pts=${pts}`;
  return `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="${name}"${lang},DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,URI="${uri}"`;
}

async function airplayHlsMaster(srcPath, id, prefix) {
  const src = await readHlsSource(srcPath);
  if (!src.text.trimStart().startsWith('#EXTM3U')) throw new Error('Not an HLS playlist');
  const lines = src.text.split(/\r?\n/);
  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    // Master playlist: measure the first variant, then add the subtitle group to every variant.
    const firstVariant = lines[lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF')) + 1];
    const vUrl = new URL(firstVariant.trim(), src.base);
    const vText = vUrl.protocol === 'file:' ? fs.readFileSync(fileURLToPath(vUrl), 'utf8')
      : await (await fetch(vUrl, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) })).text();
    const info = await mediaInfo(vText, vUrl.href);
    if (info.live) throw new Error('Subtitle files only fit recorded videos, not live channels.');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (i === 0) { out.push(l, subsRendition(prefix, id, info.dur, info.pts)); continue; }
      if (l.startsWith('#EXT-X-MEDIA') && /TYPE=SUBTITLES/.test(l)) continue; // replace existing subtitle groups
      if (l.startsWith('#EXT-X-STREAM-INF')) out.push(l.replace(/,SUBTITLES="[^"]*"/, '') + ',SUBTITLES="subs"');
      else if (l.startsWith('#')) out.push(l.replace(/URI="([^"]+)"/g, (_, u) => `URI="${hlsEntryUrl(u, src, prefix)}"`));
      else if (l.trim()) out.push(hlsEntryUrl(l.trim(), src, prefix));
      else out.push(l);
    }
    return out.join('\n');
  }
  const info = await mediaInfo(src.text, src.base);
  if (info.live) throw new Error('Subtitle files only fit recorded videos, not live channels.');
  const media = src.local ? `${prefix}${srcPath}` : proxyUrlFor(src.base, prefix);
  return ['#EXTM3U', '#EXT-X-VERSION:3', subsRendition(prefix, id, info.dur, info.pts),
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,SUBTITLES="subs"', media, ''].join('\n');
}

// ffmpeg jobs that repackage a file to HLS with the subtitles in it.
const airplayJobs = new Map(); // key -> { dir, ff, at }
const AIRPLAY_DIR = path.join(DATA_DIR, 'airplay');

function stopAirplayJob(key) {
  const job = airplayJobs.get(key);
  if (!job) return;
  if (job.ff.exitCode === null) job.ff.kill('SIGKILL');
  fs.rm(job.dir, { recursive: true, force: true }, () => {});
  airplayJobs.delete(key);
}

async function airplayFileMaster(srcPath, id, prefix) {
  if (!FFMPEG) throw Object.assign(new Error('Install ffmpeg (Mac: brew install ffmpeg) and restart the player to show subtitles on the TV for this video.'), { status: 501 });
  let input;
  if (srcPath.startsWith('/local?')) {
    input = localPathOf(new URL(srcPath, 'http://x').searchParams.get('path') || '');
    if (!isAllowedLocal(input)) throw new Error('That file is not in any saved playlist.');
  } else if (/^\/torrent\/[0-9a-f]{40}\/\d+$/i.test(srcPath)) {
    input = `http://127.0.0.1:${PORT}${srcPath}`;
  } else if (/^https?:\/\//i.test(srcPath) && isPlaylistUrl(srcPath)) {
    input = srcPath;
  } else throw new Error('That video is not in any saved playlist.');
  const key = crypto.createHash('sha1').update(`${input}|${id}`).digest('hex').slice(0, 16);
  let job = airplayJobs.get(key);
  if (!job) {
    for (const k of [...airplayJobs.keys()]) stopAirplayJob(k); // one TV, one job
    const dir = path.join(AIRPLAY_DIR, key);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (/^https?:/i.test(input)) args.push('-user_agent', USER_AGENT);
    args.push('-i', input, '-i', subFile(id),
      '-map', '0:v:0', '-map', '0:a:0?', '-map', '1:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-c:s', 'webvtt',
      '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'event', '-hls_flags', 'independent_segments',
      '-hls_segment_filename', path.join(dir, 'v_%05d.ts'),
      '-master_pl_name', 'master.m3u8', '-var_stream_map', 'v:0,a:0,s:0,sgroup:subs',
      path.join(dir, 'stream_%v.m3u8'));
    const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    ff.on('close', (code) => { if (code) console.error('AirPlay subtitles (ffmpeg):', err.trim().split('\n').pop()); });
    job = { dir, ff, at: Date.now(), err: () => err };
    airplayJobs.set(key, job);
  }
  job.at = Date.now();
  // Wait for the first segments to exist.
  const master = path.join(job.dir, 'master.m3u8');
  for (let i = 0; i < 60 && !fs.existsSync(master); i++) {
    if (job.ff.exitCode !== null) throw new Error("ffmpeg couldn't repackage this video: " + (job.err().trim().split('\n').pop() || 'unknown error'));
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!fs.existsSync(master)) throw new Error('ffmpeg is taking too long to start.');
  return fs.readFileSync(master, 'utf8').split(/\r?\n/)
    .map((l) => (l.trim() && !l.startsWith('#') ? `${prefix}/airplay/job/${key}/${l.trim()}` : l.replace(/URI="([^"/]+)"/g, (_, u) => `URI="${prefix}/airplay/job/${key}/${u}"`)))
    .join('\n');
}

// Drop repackaged files nobody has asked for in a while.
setInterval(() => {
  for (const [k, job] of airplayJobs) if (Date.now() - job.at > 30 * 60 * 1000) stopAirplayJob(k);
}, 5 * 60 * 1000).unref();

async function handleAirplay(req, res, url, prefix) {
  const hlsHead = { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
  if (url.pathname === '/airplay/master.m3u8') {
    const id = url.searchParams.get('sub') || '';
    const srcPath = url.searchParams.get('src') || '';
    if (!SUB_ID.test(id) || !fs.existsSync(subFile(id))) return sendJson(res, 404, { error: 'Subtitles not found' });
    try {
      const isHls = /\.m3u8?(\?|$)/i.test(decodeURIComponent(srcPath)) || url.searchParams.get('kind') === 'hls';
      const body = isHls ? await airplayHlsMaster(srcPath, id, prefix) : await airplayFileMaster(srcPath, id, prefix);
      res.writeHead(200, hlsHead);
      return res.end(body);
    } catch (err) {
      return sendJson(res, err.status || 502, { error: err.message });
    }
  }
  if (url.pathname === '/airplay/subs.m3u8') {
    const id = url.searchParams.get('sub') || '';
    if (!SUB_ID.test(id)) return sendJson(res, 404, { error: 'Subtitles not found' });
    const dur = Math.max(1, Number(url.searchParams.get('dur')) || 1);
    const pts = Math.max(0, Math.floor(Number(url.searchParams.get('pts')) || 0));
    res.writeHead(200, hlsHead);
    return res.end(['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(dur)}`, '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD', `#EXTINF:${dur.toFixed(3)},`, `${prefix}/airplay/subs.vtt?sub=${id}&pts=${pts}`, '#EXT-X-ENDLIST', ''].join('\n'));
  }
  if (url.pathname === '/airplay/subs.vtt') {
    const id = url.searchParams.get('sub') || '';
    if (!SUB_ID.test(id) || !fs.existsSync(subFile(id))) { res.writeHead(404); return res.end(); }
    const pts = Math.max(0, Math.floor(Number(url.searchParams.get('pts')) || 0));
    const text = fs.readFileSync(subFile(id), 'utf8').replace(/^﻿/, '');
    const body = text.replace(/^WEBVTT[^\n]*\n/, (h) => `${h}X-TIMESTAMP-MAP=MPEGTS:${pts},LOCAL:00:00:00.000\n`);
    res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    return res.end(body);
  }
  const jm = /^\/airplay\/job\/([0-9a-f]{16})\/([\w.-]+\.(m3u8|ts|vtt))$/.exec(url.pathname);
  if (jm && airplayJobs.has(jm[1])) {
    const job = airplayJobs.get(jm[1]);
    job.at = Date.now();
    const file = path.join(job.dir, jm[2]);
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    if (jm[3] === 'm3u8') {
      res.writeHead(200, hlsHead);
      return res.end(fs.readFileSync(file, 'utf8'));
    }
    if (jm[3] === 'vtt') {
      // ffmpeg's MPEG-TS output starts at 1.4 s (its default mux delay); tell the
      // TV so the cues line up with the picture.
      let text = fs.readFileSync(file, 'utf8');
      if (!/X-TIMESTAMP-MAP/.test(text)) text = text.replace(/^WEBVTT[^\n]*\n/, (h) => `${h}X-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n`);
      res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      return res.end(text);
    }
    res.setHeader('cache-control', 'no-store');
    return serveFile(req, res, file);
  }
  res.writeHead(404);
  return res.end();
}

// Video, subtitle and stream routes. Shared by the main server and, when AirPlay
// sharing is on, the network listener that AirPlay devices fetch from.
async function handleMedia(req, res, url) {
  const prefix = req.mediaPrefix || '';
  const subMatch = /^\/subtitles\/([0-9a-f-]{36})\.vtt$/.exec(url.pathname);
  if (subMatch) {
    res.setHeader('cache-control', 'no-store');
    serveFile(req, res, path.join(SUBS_DIR, `${subMatch[1]}.vtt`), { allowRange: false });
    return true;
  }
  const tm = /^\/torrent\/([0-9a-f]{40})\/(\d+)$/i.exec(url.pathname);
  if (tm) { await handleTorrentStream(req, res, tm[1].toLowerCase(), Number(tm[2])); return true; }
  if (url.pathname === '/transcode') { await handleTranscode(req, res, url); return true; }
  if (/^\/remux(\/|$)/.test(url.pathname)) { await handleRemux(req, res, url, prefix); return true; }
  if (url.pathname.startsWith('/airplay/')) { await handleAirplay(req, res, url, prefix); return true; }
  if (url.pathname === '/proxy') { await handleProxy(req, res, url.searchParams.get('url')); return true; }

  if (url.pathname === '/local') {
    const filePath = localPathOf(url.searchParams.get('path') || '');
    if (!isAllowedLocal(filePath)) { sendJson(res, 403, { error: 'That file is not in any saved playlist.' }); return true; }
    if (/\.m3u8$/i.test(filePath)) {
      // rewrite relative segment paths so they are served through /local too
      const text = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).map((line) => {
        const t = line.trim();
        if (!t || t.startsWith('#') || /^https?:\/\//i.test(t)) return line;
        return prefix + '/local?path=' + encodeURIComponent(path.resolve(path.dirname(filePath), t));
      }).join('\n');
      res.writeHead(200, { 'content-type': MIME['.m3u8'], 'cache-control': 'no-store' });
      res.end(text);
      return true;
    }
    serveFile(req, res, filePath);
    return true;
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    if (await handleMedia(req, res, url)) return;

    // static files
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    return serveFile(req, res, filePath, { allowRange: false });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Server error' });
    else res.destroy();
  }
});

// If an older copy of the player is still running on this port (for example
// one started before an update), stop it and take its place, so the browser
// never talks to stale code.
function findListenerPid(port) {
  try {
    if (process.platform === 'win32') {
      const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 5000 }).stdout || '';
      for (const line of out.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 5 && /LISTENING/i.test(cols[3]) && cols[1].endsWith(':' + port)) return Number(cols[4]) || null;
      }
    } else {
      const out = spawnSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8', timeout: 5000 }).stdout || '';
      const pid = Number(out.trim().split(/\s+/)[0]);
      return pid || null;
    }
  } catch {}
  return null;
}

async function replaceOldInstance() {
  let status;
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/status`, { signal: AbortSignal.timeout(3000) });
    status = await r.json();
  } catch { return false; }
  // Only stop something that is recognisably this player.
  const ours = status && (status.app === 'private-tv-player' || ('ffmpeg' in status && 'osdb' in status));
  if (!ours) return false;
  const pid = Number(status.pid) || findListenerPid(PORT);
  if (!pid || pid === process.pid) return false;
  console.log(`An older copy of the player is running (process ${pid}). Replacing it…`);
  try { process.kill(pid, 'SIGTERM'); } catch { return false; }
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try { process.kill(pid, 0); } catch { return true; } // gone
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
  await new Promise((r) => setTimeout(r, 300));
  return true;
}

function startListening(retried) {
  const onError = async (err) => {
    server.off('listening', onListening);
    if (err.code === 'EADDRINUSE' && !retried && await replaceOldInstance()) return startListening(true);
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already used by another program. Close it, or start with a different PORT.`);
    } else console.error(err);
    process.exit(1);
  };
  const onListening = () => {
    server.off('error', onError);
    console.log(`Private TV Player is running at http://localhost:${PORT}`);
    console.log(`Playlists are saved in ${DATA_FILE}`);
    console.log(FFMPEG ? `ffmpeg found (${FFMPEG}): incompatible streams will be converted.` : 'ffmpeg not found: install it (Mac: brew install ffmpeg, Windows: winget install ffmpeg) to play MPEG-2, HEVC, Dolby audio and RTMP/RTSP streams.');
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(PORT, HOST);
}

if (require.main === module) {
  startListening(false);
  if (settings.airplay) startLan();
  fs.rmSync(REMUX_DIR, { recursive: true, force: true }); // left over from last time
  server.once('listening', () => { resumeTorrents().catch(() => {}); });
}

module.exports = { parseM3U, rewriteManifest, server };
