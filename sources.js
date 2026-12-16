'use strict';
// Free sources that the rights holders publish themselves, grouped by tab.
//
// How each one plays:
//   archive  Internet Archive files, handled by server.js (saved to a playlist)
//   commons  Wikimedia Commons video files (public domain / Creative Commons)
//   loc      Library of Congress National Screening Room files
//   youtube  an official YouTube channel, played in YouTube's own embedded player
//   vimeo    a Vimeo channel, played in Vimeo's own embedded player
//   feed     an RSS feed whose posts embed YouTube or Vimeo videos
//   link     a website or app with no open stream: opens the service
//
// YouTube and Vimeo only allow playback through their own players, so their
// videos are never pulled out as stream URLs.

const UA = 'PrivateTVPlayer/1.0 (local personal player)';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const YT_BASE = process.env.YOUTUBE_BASE || 'https://www.youtube.com';
const YT_API = process.env.YOUTUBE_API_BASE || 'https://www.googleapis.com/youtube/v3';
const COMMONS_API = process.env.COMMONS_API || 'https://commons.wikimedia.org/w/api.php';
const LOC_BASE = (process.env.LOC_BASE || 'https://www.loc.gov').replace(/\/+$/, '');
const VIMEO_BASE = process.env.VIMEO_BASE || 'https://vimeo.com';

const yt = (id, name, kinds, handle, about, channelId = '') => ({ id, name, kinds, type: 'youtube', handle, channelId, about, site: `https://www.youtube.com/@${handle}` });
const link = (id, name, kinds, site, about, search = '') => ({ id, name, kinds, type: 'link', site, about, search });

const SOURCES = [
  // Internet Archive (server.js does the work)
  { id: 'archive', name: 'Internet Archive', kinds: ['movies', 'docs', 'tv'], type: 'archive', site: 'https://archive.org/details/movies',
    about: 'Public-domain and Creative Commons films from the Internet Archive.' },

  // ---- Documentaries
  yt('dw_documentary', 'DW Documentary', ['docs'], 'DWDocumentary', "Full documentaries from Deutsche Welle, Germany's public broadcaster. Up to 4K.", 'UCW39zufHfsuGgpLviKh297Q'),
  yt('dw_documental', 'DW Documental (Spanish)', ['docs'], 'DWDocumental', 'Deutsche Welle documentaries in Spanish.', 'UCQ1GpKa15ulyoQuxz7H4rng'),
  yt('dw_doku', 'DW Doku (German)', ['docs'], 'dwdoku', 'Deutsche Welle documentaries in German.', 'UCH1kA4LQsyjKeW0mPLOAdGQ'),
  yt('frontline', 'FRONTLINE PBS', ['docs'], 'frontline', 'Full investigative documentaries from PBS and GBH.', 'UC3ScyryU9Oy9Wse3a8OAmYQ'),
  yt('nasa', 'NASA', ['docs'], 'NASA', 'NASA films, mission coverage and live events. Public domain.', 'UCLA_DiR1FfKNvjuUpBHmylQ'),
  yt('arte_docs', 'ARTE.tv Documentary', ['docs'], 'artetvdocumentary', 'Documentaries from ARTE, the Franco-German public broadcaster.', 'UCVogAsASqbceBmQMi1WA39g'),
  yt('aje', 'Al Jazeera English', ['docs'], 'AlJazeeraEnglish', 'Witness, 101 East, Fault Lines and other full episodes from Al Jazeera.', 'UCNye-wNBqNL5ZzHSJj3l8Bg'),
  yt('free_documentary', 'Free Documentary', ['docs'], 'FreeDocumentary', 'Licensed documentaries from the distributor Autentic, many in 4K.', 'UCijcd0GR0fkxCAZwkiuWqtQ'),
  yt('free_documentary_nature', 'Free Documentary – Nature', ['docs'], 'FreeDocumentaryNature', "Autentic's nature and wildlife documentaries.", 'UCQtW2oz8ec8pHjjxawujNjg'),
  yt('real_stories', 'Real Stories', ['docs'], 'RealStories', 'Licensed documentaries from Little Dot Studios.', 'UCu4XcDBdnZkV6-5z2f16M0g'),
  yt('wonder', 'Wonder', ['docs'], 'WonderDocs', 'Science and nature documentaries from Little Dot Studios.', 'UCRAAdF42hZcTHAorbbDuivw'),
  yt('timeline', 'Timeline – World History', ['docs'], 'TimelineChannel', 'History documentaries from Little Dot Studios.', 'UC88lvyJe7aHZmcvzvubDFRg'),
  link('vimeo_staffpicks', 'Vimeo Staff Picks', ['docs', 'movies'], 'https://vimeo.com/channels/staffpicks', 'Short films and documentaries picked by Vimeo, posted by the filmmakers.', 'https://vimeo.com/search?q='),
  yt('nfb_youtube', 'NFB on YouTube', ['docs'], 'NFB', 'Documentaries and animation from the National Film Board of Canada.', 'UCeihXBww7ckKsKDF3JX13gA'),
  yt('sotw_youtube', 'Short of the Week on YouTube', ['docs', 'movies'], 'ShortoftheWeek', 'Award-winning short films, shared with their filmmakers.', 'UCyp-EzJrdTOd9uNPvmdst-w'),
  { id: 'short_of_the_week', name: 'Short of the Week', kinds: ['docs', 'movies'], type: 'feed', feed: 'https://www.shortoftheweek.com/feed/', site: 'https://www.shortoftheweek.com',
    about: 'Hand-picked short films, shared by their filmmakers.' },
  link('nasa_plus', 'NASA+', ['docs'], 'https://plus.nasa.gov', "NASA's free streaming service, no ads."),
  link('pbs', 'PBS', ['docs', 'tv'], 'https://www.pbs.org/video/', 'NOVA, Nature, American Experience and more. Recent episodes are free in the US.', 'https://www.pbs.org/search/?q='),
  link('arte', 'ARTE.tv', ['docs'], 'https://www.arte.tv/en/', 'High-end documentaries. Free, though some titles are Europe-only.', 'https://www.arte.tv/en/search/?q='),
  link('nfb', 'NFB (National Film Board of Canada)', ['docs', 'movies'], 'https://www.nfb.ca', 'Thousands of documentaries and animations, free worldwide.', 'https://www.nfb.ca/search/?q='),

  // ---- Movies
  yt('warner', 'Warner Bros. Entertainment', ['movies'], 'warnerbrosentertainment', 'Warner Bros. catalogue films, free with ads (plus trailers).', 'UCgKkNPU2Ib7_TcyAl8M2S-w'),
  yt('paramount', 'Paramount Movies', ['movies'], 'ParamountMovies', "Paramount's free film channel.", 'UC9YHyj7QSkkSg2pjQ7M8Khg'),
  yt('lionsgate', 'Lionsgate', ['movies'], 'Lionsgate', 'Lionsgate free film events and clips. Changes often.', 'UCJ6nMHaJPZvsJ-HmUmj1SeA'),
  yt('filmrise_movies', 'FilmRise Movies', ['movies'], 'FilmRiseMovies', 'Licensed full-length films from the distributor FilmRise.', 'UC8IHAQMuiJdY6ALuhG7iU8Q'),
  yt('popcornflix', 'Popcornflix', ['movies'], 'popcornflix', 'Licensed full-length films from Popcornflix.', 'UCVFYikepF-avelvuIaQ_lHA'),
  link('shout_factory', 'Shout! Factory TV', ['movies', 'tv'], 'https://www.shoutfactorytv.com', 'Free cult films and classic series from Shout! Factory.'),
  yt('moviedome', 'Moviedome', ['movies'], 'Moviedome', 'Licensed full-length films from Moviedome.', 'UCh4JH8axA_jUjB8YoRnm0cg'),
  yt('blender_studio', 'Blender Studio', ['movies'], 'BlenderStudio', 'Open movies and behind-the-scenes films from Blender Studio.', 'UCz75RVbH8q2jdBJ4SnwuZZQ'),
  { id: 'blender', name: 'Blender open movies', kinds: ['movies'], type: 'commons', query: '"Blender Foundation" filesize:>100000 -intitle:hacks -intitle:tutorial -intitle:tips -intitle:"Blender Today"', site: 'https://studio.blender.org/films/',
    about: 'Sintel, Tears of Steel, Big Buck Bunny and other open movies from the Blender Foundation, Creative Commons, up to 4K.' },
  { id: 'commons_films', name: 'Wikimedia Commons films', kinds: ['movies'], type: 'commons', query: 'filesize:>150000 (film OR movie)', site: 'https://commons.wikimedia.org/wiki/Category:Films',
    about: 'Public-domain and Creative Commons films hosted on Wikimedia Commons.' },
  { id: 'commons_docs', name: 'Wikimedia Commons documentaries', kinds: ['docs'], type: 'commons', query: 'filesize:>60000 (documentary OR documental OR documentaire)', site: 'https://commons.wikimedia.org/wiki/Category:Documentary_films',
    about: 'Public-domain and Creative Commons documentaries hosted on Wikimedia Commons.' },
  link('loc', 'Library of Congress Screening Room', ['movies', 'docs'], 'https://www.loc.gov/collections/national-screening-room/', 'Public-domain films from the Library of Congress. Its site blocks apps from searching it, so it opens there.', 'https://www.loc.gov/collections/national-screening-room/?q='),
  link('youtube_free', 'YouTube Free to watch', ['movies', 'tv'], 'https://www.youtube.com/feed/storefront', 'Hundreds of licensed films and shows with ads, US only.'),
  link('tubi', 'Tubi', ['movies', 'tv'], 'https://tubitv.com', 'Free on-demand films and series, in its own app.', 'https://tubitv.com/search/'),
  link('pluto', 'Pluto TV', ['movies', 'tv'], 'https://pluto.tv/on-demand', 'Free on-demand films and series, in its own app.'),
  link('plex', 'Plex', ['movies', 'tv'], 'https://watch.plex.tv', 'Free on-demand films and series, in its own app.'),
  link('roku', 'The Roku Channel', ['movies', 'tv'], 'https://therokuchannel.roku.com', 'Free on-demand films and series, in its own app.'),
  link('prime_free', 'Prime Video (free with ads)', ['movies', 'tv'], 'https://www.amazon.com/gp/video/storefront', 'Free titles with ads, in its own app.'),
  link('fawesome', 'Fawesome', ['movies'], 'https://fawesome.tv', 'Free on-demand films, in its own app.'),
  link('kanopy', 'Kanopy', ['movies', 'docs'], 'https://www.kanopy.com', 'Free with a public library card: Criterion, A24 and PBS films. No ads.', 'https://www.kanopy.com/en/search?query='),
  link('hoopla', 'Hoopla', ['movies', 'docs', 'tv'], 'https://www.hoopladigital.com', 'Free with a public library card.', 'https://www.hoopladigital.com/search?q='),

  // ---- TV shows
  yt('filmrise_truecrime', 'FilmRise True Crime', ['tv'], 'FilmRiseTrueCrime', 'Full true-crime episodes, such as Forensic Files.', 'UCU4BHh9Dwfd7-I_xTZ5037Q'),
  yt('bbc_studios', 'BBC Studios', ['tv'], 'BBCStudios', 'Official clips and full episodes from BBC Studios.', 'UC2ccm1GajfSujz7T18d7cKA'),
  yt('mr_bean', 'Mr Bean', ['tv'], 'MrBean', 'The official Mr Bean channel: full episodes and the cartoon.', 'UCkAGrHCLFmlK3H2kd6isipg'),
  link('iplayer', 'BBC iPlayer (UK)', ['tv', 'docs'], 'https://www.bbc.co.uk/iplayer', 'Full series on demand. UK only, needs a TV licence.', 'https://www.bbc.co.uk/iplayer/search?q='),
  link('itvx', 'ITVX (UK)', ['tv'], 'https://www.itv.com', 'Full series on demand. UK only.'),
  link('channel4', 'Channel 4 (UK)', ['tv'], 'https://www.channel4.com', 'Full series on demand. UK only.'),
  link('cbc_gem', 'CBC Gem (Canada)', ['tv'], 'https://gem.cbc.ca', 'Full series on demand. Canada only.'),
  link('abc_iview', 'ABC iview (Australia)', ['tv'], 'https://iview.abc.net.au', 'Full series on demand. Australia only.'),
  link('sbs', 'SBS On Demand (Australia)', ['tv', 'movies'], 'https://www.sbs.com.au/ondemand', 'Series and films on demand. Australia only.'),
  link('ard', 'ARD Mediathek (Germany)', ['tv', 'docs'], 'https://www.ardmediathek.de', 'Full series and documentaries. Some titles Germany only.'),
  link('zdf', 'ZDF Mediathek (Germany)', ['tv', 'docs'], 'https://www.zdf.de', 'Full series and documentaries. Some titles Germany only.'),
  link('francetv', 'france.tv (France)', ['tv'], 'https://www.france.tv', 'Full series on demand. France only.'),
  link('rtve', 'RTVE Play (Spain)', ['tv'], 'https://www.rtve.es/play/', 'Full series on demand. Some titles Spain only.'),
  link('raiplay', 'RaiPlay (Italy)', ['tv'], 'https://www.raiplay.it', 'Full series on demand. Some titles Italy only.'),
];

const PAGE = 30;
const CACHE_MS = 30 * 60 * 1000;
const KEY_CACHE_MS = 6 * 60 * 60 * 1000;

const decodeXml = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const plain = (s, n = 400) => {
  const t = decodeXml(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? m[1] : ''; };
const attr = (xml, name, a) => { const m = xml.match(new RegExp(`<${name}\\s[^>]*?${a}="([^"]*)"`)); return m ? decodeXml(m[1]) : ''; };
const fmtDuration = (sec) => {
  if (!(sec > 0)) return '';
  if (sec < 90) return `${Math.round(sec)} sec`;
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};
// ISO 8601 durations from the YouTube API, e.g. PT1H2M3S.
const isoSeconds = (d) => { const m = String(d || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0; };
const cleanQuery = (q) => String(q || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

function createSources({ archiveSearch, getYoutubeKey }) {
  const cache = new Map(); // key -> { at, value }
  const cached = async (key, ms, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    return value;
  };

  async function get(url, { json = false, browser = false, timeout = 15000 } = {}) {
    let r;
    try {
      r = await fetch(url, {
        headers: browser
          ? { 'user-agent': BROWSER_UA, 'accept-language': 'en-US,en;q=0.8', cookie: 'CONSENT=YES+1; SOCS=CAI' }
          : { 'user-agent': UA, accept: json ? 'application/json' : '*/*' },
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      throw new Error(`couldn't connect (${(err.cause && err.cause.code) || err.name})`);
    }
    if (!r.ok) throw new Error(`answered HTTP ${r.status}`);
    return json ? r.json() : r.text();
  }

  // ---------------------------------------------------------------- YouTube
  // A channel's id comes from its public page once, then stays cached.
  async function channelId(src) {
    if (src.channelId) return src.channelId;
    return cached(`ytid:${src.handle}`, 7 * 24 * 3600 * 1000, async () => {
      const html = await get(`${YT_BASE}/@${encodeURIComponent(src.handle)}`, { browser: true });
      const m = html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/<link rel="canonical" href="[^"]*\/channel\/(UC[\w-]{22})"/) || html.match(/"channelId":"(UC[\w-]{22})"/);
      if (!m) throw new Error('channel not found');
      return m[1];
    });
  }
  const ytEmbed = (id) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
  const ytItem = (src, v) => ({
    id: v.id, title: v.title, description: v.description, date: v.date, year: '', uploaded: v.date,
    thumb: v.thumb || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, runtime: v.runtime || '', seconds: v.seconds || 0,
    play: 'embed', embed: ytEmbed(v.id), page: `https://www.youtube.com/watch?v=${v.id}`, via: 'YouTube',
  });

  // Without a key: the channel's public RSS feed (its latest 15 uploads).
  // With a free YouTube Data API key: up to its latest 500 uploads.
  async function youtubeVideos(src) {
    const id = await channelId(src);
    const key = getYoutubeKey();
    if (key) {
      return cached(`ytapi:${id}`, KEY_CACHE_MS, async () => {
        const out = [];
        let pageToken = '';
        for (let i = 0; i < 10; i++) {
          const params = new URLSearchParams({ part: 'snippet', playlistId: 'UU' + id.slice(2), maxResults: '50', key });
          if (pageToken) params.set('pageToken', pageToken);
          let data;
          try { data = await get(`${YT_API}/playlistItems?${params}`, { json: true }); } catch (err) {
            if (out.length) break;
            throw new Error(`YouTube API ${err.message}. Check the API key.`);
          }
          for (const it of data.items || []) {
            const s = it.snippet || {};
            const vid = s.resourceId && s.resourceId.videoId;
            if (!vid || /^(Private|Deleted) video$/.test(s.title)) continue;
            const th = s.thumbnails || {};
            out.push({ id: vid, title: s.title, description: plain(s.description), date: (s.publishedAt || '').slice(0, 10), thumb: (th.medium || th.high || th.default || {}).url });
          }
          pageToken = data.nextPageToken;
          if (!pageToken) break;
        }
        // Lengths come from a second call, 50 videos at a time.
        for (let i = 0; i < out.length; i += 50) {
          const batch = out.slice(i, i + 50);
          try {
            const data = await get(`${YT_API}/videos?${new URLSearchParams({ part: 'contentDetails', id: batch.map((v) => v.id).join(','), key })}`, { json: true });
            const len = new Map((data.items || []).map((it) => [it.id, isoSeconds(it.contentDetails && it.contentDetails.duration)]));
            for (const v of batch) { v.seconds = len.get(v.id) || 0; v.runtime = fmtDuration(v.seconds); }
          } catch { break; }
        }
        return { videos: out, full: true };
      });
    }
    return cached(`ytrss:${id}`, CACHE_MS, async () => {
      const xml = await get(`${YT_BASE}/feeds/videos.xml?channel_id=${id}`);
      const videos = (xml.match(/<entry>[\s\S]*?<\/entry>/g) || []).map((e) => ({
        id: plain(tag(e, 'yt:videoId')),
        title: plain(tag(e, 'title'), 200),
        description: plain(tag(e, 'media:description')),
        date: plain(tag(e, 'published')).slice(0, 10),
        thumb: attr(e, 'media:thumbnail', 'url'),
      })).filter((v) => /^[\w-]{11}$/.test(v.id));
      return { videos, full: false };
    });
  }

  // ---------------------------------------------------------------- Vimeo and feeds
  async function vimeoVideos(src) {
    return cached(`vimeo:${src.channel}`, CACHE_MS, async () => {
      // Vimeo's simple public API first, then the channel's RSS feed.
      try {
        const list = await get(`${VIMEO_BASE}/api/v2/channel/${encodeURIComponent(src.channel)}/videos.json`, { json: true, browser: true });
        const out = (Array.isArray(list) ? list : []).filter((v) => /^\d+$/.test(String(v.id))).map((v) => ({
          id: String(v.id), title: plain(v.title, 200), description: plain(v.description), date: String(v.upload_date || '').slice(0, 10),
          year: '', uploaded: String(v.upload_date || '').slice(0, 10), thumb: v.thumbnail_large || v.thumbnail_medium || '', runtime: fmtDuration(Number(v.duration)), seconds: Number(v.duration) || 0,
          play: 'embed', embed: `https://player.vimeo.com/video/${v.id}?autoplay=1`, page: `https://vimeo.com/${v.id}`, via: 'Vimeo',
        }));
        if (out.length) return out;
      } catch {}
      const xml = await get(`${VIMEO_BASE}/channels/${encodeURIComponent(src.channel)}/videos/rss`, { browser: true });
      return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map((it) => {
        const linkUrl = plain(tag(it, 'link'));
        const vid = (linkUrl.match(/vimeo\.com\/(?:.*\/)?(\d+)/) || attr(it, 'media:player', 'url').match(/video\/(\d+)/) || [])[1];
        if (!vid) return null;
        const descHtml = decodeXml(tag(it, 'description'));
        return {
          id: vid, title: plain(tag(it, 'title'), 200), description: plain(descHtml),
          date: dateOf(tag(it, 'pubDate')), year: '', uploaded: dateOf(tag(it, 'pubDate')),
          thumb: attr(it, 'media:thumbnail', 'url') || ((descHtml.match(/<img[^>]+src="([^"]+)"/) || [])[1] || ''),
          play: 'embed', embed: `https://player.vimeo.com/video/${vid}?autoplay=1`, page: `https://vimeo.com/${vid}`, via: 'Vimeo',
        };
      }).filter(Boolean);
    });
  }

  function dateOf(s) {
    const d = new Date(plain(s));
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  // Posts that embed a YouTube or Vimeo video play in that player; the rest open the post.
  async function feedVideos(src) {
    return cached(`feed:${src.id}`, CACHE_MS, async () => {
      const xml = await get(src.feed);
      return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map((it, i) => {
        const body = decodeXml(tag(it, 'content:encoded') + ' ' + tag(it, 'description'));
        const pageUrl = plain(tag(it, 'link'));
        const vimeo = (body.match(/(?:player\.vimeo\.com\/video\/|vimeo\.com\/)(\d{5,})/) || [])[1];
        const ytId = (body.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=)|youtu\.be\/)([\w-]{11})/) || [])[1];
        const thumb = attr(it, 'media:content', 'url') || attr(it, 'media:thumbnail', 'url') || ((body.match(/<img[^>]+src="([^"]+)"/) || [])[1] || '') || (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : '');
        const base = { id: vimeo ? `v${vimeo}` : ytId ? `y${ytId}` : `p${i}`, title: plain(tag(it, 'title'), 200), description: plain(tag(it, 'description')), date: dateOf(tag(it, 'pubDate')), thumb, page: pageUrl };
        base.year = '';
        base.uploaded = base.date;
        if (vimeo) return { ...base, play: 'embed', embed: `https://player.vimeo.com/video/${vimeo}?autoplay=1`, via: 'Vimeo' };
        if (ytId) return { ...base, play: 'embed', embed: ytEmbed(ytId), via: 'YouTube' };
        return /^https?:\/\//.test(pageUrl) ? { ...base, play: 'link' } : null;
      }).filter(Boolean);
    });
  }

  // Search a cached list locally: every word must appear in the title or description.
  function filterList(list, q, sort, page) {
    const words = cleanQuery(q).toLowerCase().split(' ').filter(Boolean);
    let items = words.length ? list.filter((v) => { const t = `${v.title} ${v.description}`.toLowerCase(); return words.every((w) => t.includes(w)); }) : list.slice();
    items = sortItems(items, sort);
    const start = (page - 1) * PAGE;
    return { total: items.length, items: items.slice(start, start + PAGE) };
  }

  function sortItems(items, sort) {
    const by = {
      newest: (a, b) => (b.date || '').localeCompare(a.date || ''),
      yearNew: (a, b) => (b.date || b.year || '').localeCompare(a.date || a.year || ''),
      oldestAdded: (a, b) => (a.date || '').localeCompare(b.date || ''),
      year: (a, b) => (a.date || a.year || '9').localeCompare(b.date || b.year || '9'),
      title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }),
      titleDesc: (a, b) => b.title.localeCompare(a.title, undefined, { sensitivity: 'base' }),
    }[sort];
    return by ? items.slice().sort(by) : items;
  }

  // ---------------------------------------------------------------- Wikimedia Commons
  const COMMONS_SORT = { newest: 'create_timestamp_desc', oldestAdded: 'create_timestamp_asc', title: 'title_natural_asc', titleDesc: 'title_natural_desc' };
  function pickCommonsFile(vi) {
    // Prefer a transcode no taller than 1080p (MP4, then WebM), else the original.
    const ders = (vi.derivatives || []).filter((d) => d.src && /video\/(mp4|webm)/.test(d.type || ''));
    const score = (d) => (/mp4/.test(d.type) ? 1 : 0) + Math.min(Number(d.height || 0), 1080) * 10 - (Number(d.height || 0) > 1080 ? 5000 : 0);
    ders.sort((a, b) => score(b) - score(a));
    if (ders.length && Number(ders[0].height || 0) >= Number(vi.height || 0) * 0.5) return { url: ders[0].src, height: Number(ders[0].height || 0) };
    if (/video\/(mp4|webm)/.test(vi.mime || '')) return { url: vi.url, height: Number(vi.height || 0) };
    return ders[0] ? { url: ders[0].src, height: Number(ders[0].height || 0) } : null;
  }
  function commonsItem(p) {
    const vi = (p.videoinfo || [])[0];
    if (!vi) return null;
    const meta = vi.extmetadata || {};
    const file = pickCommonsFile(vi);
    if (!file) return null;
    const name = p.title.replace(/^File:/, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    const date = plain(meta.DateTimeOriginal && meta.DateTimeOriginal.value, 40);
    const year = (date.match(/\b(1[89]\d\d|20\d\d)\b/) || [])[1] || '';
    return {
      id: p.title, title: plain(meta.ObjectName && meta.ObjectName.value, 200) || name, year,
      description: plain(meta.ImageDescription && meta.ImageDescription.value),
      runtime: fmtDuration(Number(vi.duration)), seconds: Math.round(Number(vi.duration) || 0), duration: Math.round(Number(vi.duration) || 0) || -1,
      uploaded: String(vi.timestamp || '').slice(0, 10),
      thumb: vi.thumburl || '', play: 'file', url: file.url, quality: file.height ? `${file.height}p` : '',
      license: plain(meta.LicenseShortName && meta.LicenseShortName.value, 60), page: vi.descriptionurl || '',
    };
  }
  async function commonsSearch(src, q, sort, page) {
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrnamespace: '6',
      gsrsearch: `filetype:video ${src.query} ${cleanQuery(q)}`.trim(), gsrlimit: String(PAGE), gsroffset: String((page - 1) * PAGE),
      gsrinfo: 'totalhits', prop: 'videoinfo', viprop: 'url|size|mime|derivatives|extmetadata|timestamp', viurlwidth: '320',
      viextmetadatafilter: 'ObjectName|ImageDescription|DateTimeOriginal|LicenseShortName',
    });
    if (COMMONS_SORT[sort]) params.set('gsrsort', COMMONS_SORT[sort]);
    const data = await get(`${COMMONS_API}?${params}`, { json: true });
    const pages = ((data.query && data.query.pages) || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
    const items = pages.map(commonsItem).filter(Boolean);
    return { total: (data.query && data.query.searchinfo && data.query.searchinfo.totalhits) || items.length, items };
  }
  async function commonsResolve(title) {
    if (!/^File:[^|#<>[\]{}]{1,240}$/.test(title)) throw new Error('Not a Wikimedia Commons file.');
    const params = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', titles: title, prop: 'videoinfo', viprop: 'url|size|mime|derivatives|extmetadata|timestamp', viurlwidth: '320', viextmetadatafilter: 'ObjectName|ImageDescription|DateTimeOriginal|LicenseShortName' });
    const data = await get(`${COMMONS_API}?${params}`, { json: true });
    const item = commonsItem(((data.query && data.query.pages) || [])[0] || {});
    if (!item) throw new Error('That file is no longer on Wikimedia Commons.');
    return item;
  }

  // ---------------------------------------------------------------- Library of Congress
  const LOC_SORT = { newest: 'date_desc', yearNew: 'date_desc', year: 'date', oldestAdded: 'date', title: 'title_s', titleDesc: 'title_s_desc' };
  async function locSearch(src, q, sort, page, kind) {
    const params = new URLSearchParams({ fo: 'json', c: String(PAGE), sp: String(page), fa: 'online-format:video' });
    const words = [cleanQuery(q), kind === 'docs' ? 'documentary' : ''].filter(Boolean).join(' ');
    if (words) params.set('q', words);
    if (LOC_SORT[sort]) params.set('sb', LOC_SORT[sort]);
    const data = await get(`${LOC_BASE}/collections/national-screening-room/?${params}`, { json: true });
    const items = (data.results || []).map((r) => {
      const id = String(r.id || r.url || '');
      if (!/^https?:\/\/www\.loc\.gov\/item\/[\w-]+\/?$/.test(id)) return null;
      const date = String(r.date || '');
      return {
        id, title: plain(r.title, 200), year: (date.match(/\d{4}/) || [''])[0], date,
        description: plain([].concat(r.description || []).join(' ')),
        thumb: [].concat(r.image_url || []).filter(Boolean).pop() || '', play: 'file', page: id,
      };
    }).filter(Boolean);
    return { total: (data.pagination && data.pagination.of) || items.length, items };
  }
  async function locResolve(id) {
    if (!/^https?:\/\/www\.loc\.gov\/item\/[\w-]+\/?$/.test(id)) throw new Error('Not a Library of Congress item.');
    const data = await get(`${LOC_BASE}${new URL(id).pathname.replace(/\/?$/, '/')}?fo=json`, { json: true });
    const files = [];
    const walk = (v) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === 'object') {
        if (typeof v.url === 'string' && /video\/mp4|\.mp4($|\?)/i.test(`${v.mimetype || ''} ${v.url}`)) files.push(v);
        Object.values(v).forEach(walk);
      }
    };
    walk(data.resources || (data.item && data.item.resources) || []);
    files.sort((a, b) => Number(b.height || b.size || 0) - Number(a.height || a.size || 0));
    if (!files.length) throw new Error('This Library of Congress item has no video file the player can use.');
    const it = data.item || {};
    const url = files[0].url.startsWith('//') ? 'https:' + files[0].url : files[0].url;
    return {
      id, url, title: plain(it.title || (data.title), 200) || 'Library of Congress film',
      year: (String(it.date || '').match(/\d{4}/) || [''])[0], thumb: [].concat(data.image_url || it.image_url || []).filter(Boolean).pop() || '',
      duration: -1,
    };
  }

  // ---------------------------------------------------------------- one source
  async function searchOne(src, { q, sort, page, kind, collection }) {
    switch (src.type) {
      case 'archive': {
        const data = await archiveSearch({ q, collection, sort, page, kind });
        return { total: data.total, items: data.items.map((f) => ({ ...f, play: 'archive', page: `https://archive.org/details/${f.id}` })) };
      }
      case 'youtube': {
        const { videos, full } = await youtubeVideos(src);
        const res = filterList(videos, q, sort, page);
        res.items = res.items.map((v) => ytItem(src, v));
        res.partial = !full;
        // Without a query, the first row plays the whole channel in YouTube's player.
        if (page === 1 && !cleanQuery(q)) {
          const id = await channelId(src);
          res.items.unshift({
            id: `channel:${id}`, title: `Watch the whole ${src.name} channel`, description: "Plays every upload in YouTube's own player, newest first.",
            thumb: res.items[0] ? res.items[0].thumb : '', play: 'embed', via: 'YouTube', channel: true,
            embed: `https://www.youtube-nocookie.com/embed/videoseries?list=UU${id.slice(2)}&autoplay=1&rel=0`, page: src.site,
          });
        }
        return res;
      }
      case 'vimeo': return filterList(await vimeoVideos(src), q, sort, page);
      case 'feed': return filterList(await feedVideos(src), q, sort, page);
      case 'commons': return commonsSearch(src, q, sort, page);
      case 'loc': return locSearch(src, q, sort, page, kind);
      default: return { total: 0, items: [] };
    }
  }

  const tagItems = (src, items) => items.map((it) => ({ ...it, source: src.id, sourceName: src.name, key: `${src.id}:${it.id}` }));
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('took too long to answer')), ms))]);

  // Search one source, or every playable source of a tab at once.
  async function search({ kind = 'movies', source = 'all', q = '', sort = 'popular', page = 1, collection = '' }) {
    page = Math.max(1, Math.min(200, Number(page) || 1));
    const forKind = SOURCES.filter((s) => s.kinds.includes(kind));
    if (source !== 'all') {
      const src = forKind.find((s) => s.id === source);
      if (!src) throw new Error('Unknown source.');
      if (src.type === 'link') return { total: 0, items: [], links: [publicSource(src, cleanQuery(q))], errors: [] };
      try {
        const res = await searchOne(src, { q, sort, page, kind, collection });
        return { total: res.total, items: tagItems(src, res.items), partial: !!res.partial, links: [], errors: [] };
      } catch (err) {
        return { total: 0, items: [], links: [], errors: [{ source: src.id, name: src.name, error: err.message }] };
      }
    }
    const playable = forKind.filter((s) => s.type !== 'link');
    const results = await Promise.all(playable.map(async (src) => {
      try {
        // Searching everything skips each channel's "whole channel" row.
        const res = await withTimeout(searchOne(src, { q, sort, page, kind, collection: '' }), 20000);
        return { src, total: res.total, items: tagItems(src, res.items.filter((it) => !it.channel)), partial: !!res.partial };
      } catch (err) {
        return { src, error: err.message, total: 0, items: [] };
      }
    }));
    // Mix the sources together, a few from each in turn, unless a sort was picked.
    let items = [];
    if (sort === 'popular') {
      const queues = results.map((r) => r.items.slice());
      while (queues.some((qu) => qu.length)) for (const qu of queues) items.push(...qu.splice(0, 2));
    } else items = sortItems(results.flatMap((r) => r.items), sort);
    const qText = cleanQuery(q);
    return {
      total: results.reduce((n, r) => n + (r.total || 0), 0),
      items,
      partial: results.some((r) => r.partial),
      more: results.some((r) => r.items.length && (r.total || 0) > page * PAGE),
      errors: results.filter((r) => r.error).map((r) => ({ source: r.src.id, name: r.src.name, error: r.error })),
      links: page === 1 ? forKind.filter((s) => s.type === 'link').map((s) => publicSource(s, qText)) : [],
    };
  }

  // Look up a file again by id, so the play URL never comes from the browser.
  async function resolve(source, id) {
    const src = SOURCES.find((s) => s.id === source);
    if (!src) throw new Error('Unknown source.');
    if (src.type === 'commons') return { ...(await commonsResolve(id)), sourceName: src.name };
    if (src.type === 'loc') return { ...(await locResolve(id)), sourceName: src.name };
    throw new Error("This source doesn't have files to save.");
  }

  function publicSource(s, q = '') {
    return {
      id: s.id, name: s.name, kinds: s.kinds, type: s.type, about: s.about, site: s.site,
      searchUrl: s.search && q ? s.search + encodeURIComponent(q) : '',
    };
  }

  return { list: (kind) => SOURCES.filter((s) => !kind || s.kinds.includes(kind)).map((s) => publicSource(s)), search, resolve };
}

module.exports = { createSources, SOURCES, fmtDuration };
