# Private TV

A free player for your own M3U playlists, IPTV logins, TV guides and video files. It runs on your own Mac or PC and opens in your browser, so nothing you watch is uploaded anywhere.

More about it: <https://labs.onecreativetech.com/private-tv/>

![Private TV's Home screen](docs/home.webp)

## Install and start it (Mac and Windows)

It takes about five minutes the first time. After that, starting it is a double-click.

### 1. Install Node.js

Download the **LTS** version from <https://nodejs.org> and install it like any other app. Private TV needs version 18 or newer. Torrents need version 22 or newer.

### 2. Download Private TV

On this page, click the green **Code** button, then **Download ZIP**. Unzip it somewhere you'll find it again, such as your Documents folder.

Or, if you use Git:

```bash
git clone https://github.com/onecreativetech/personal_iptv_public.git
```

### 3. Start it

- **Mac:** open the folder and double-click **`start.command`**. The first time, macOS may say it can't be opened. If so, right-click (or Control-click) the file, choose **Open**, then click **Open** again. You only do this once.
  - If it says you don't have permission, open Terminal, type `chmod +x ` (with a space at the end), drag `start.command` into the Terminal window, press Enter, and double-click it again.
- **Windows:** open the folder and double-click **`start.bat`**. If Windows SmartScreen warns you, click **More info**, then **Run anyway**.

A small terminal window opens. The first time, it installs one library for torrents, which takes a minute. Then your browser opens **<http://localhost:8787>**.

Keep the terminal window open while you watch. Close it to stop the player. To start it again later, double-click the same file.

### 4. Add something to watch

- Click **Add playlist** in the sidebar, then paste an M3U link, pick a file, paste the playlist's text, log in with an **Xtream Codes** provider, or add a **torrent**.
- Or drag video files, playlists or subtitle files anywhere onto the window.
- No playlist yet? Open **Free live channels** or **Free shows / Free films** in the sidebar.

Your playlists, favourites and settings are saved in the `data/` folder next to the app.

### Optional: install ffmpeg

With ffmpeg, the player converts streams your browser can't play by itself (MPEG-2, HEVC, Dolby audio, RTMP/RTSP).

- **Mac** (with [Homebrew](https://brew.sh)): `brew install ffmpeg`
- **Windows:** `winget install ffmpeg`

Then close the player and start it again. It finds ffmpeg by itself.

### Start it from a terminal instead

```bash
cd personal_iptv_public
npm install
node server.js
```

Then open <http://localhost:8787>. To use another port: `PORT=9000 node server.js` (Mac and Linux) or `set PORT=9000` then `node server.js` (Windows Command Prompt).

### Updating

Download the new ZIP and unzip it over the old folder, or run `git pull`. Your `data/` folder is kept. If an older copy is still running in the background, the new one stops it and takes its place.

### Troubleshooting

- **"Node.js is not installed":** install it from <https://nodejs.org>, then close and reopen the start file.
- **The browser didn't open:** go to <http://localhost:8787> yourself.
- **A channel won't play:** it may be offline. Use **Check streams** to test the whole list, and install ffmpeg for formats the browser can't decode.

## Using it

![Watching a channel, with the TV guide under the player](docs/watch.webp)

### Home and watch views

The player opens on **Home**: a featured banner with what's on now on your channels (or your last channel), then rows for **Continue watching** with progress bars, **On now**, and each of your film playlists. Click anything to start watching. Films and episodes pick up where you left off, and you can remove a card with its ✕. Your watch history stays in this browser only.

The player takes the full width of the page, with the title, what's on now and what's next under it, and the list under that:

- **Live TV** is one grid of channels by time. Use ‹ and › to look earlier or later. The playlist's categories are in the sidebar, under its name. A playlist without a TV guide shows its channels as tiles.
- **Movies** and **Documentaries** are pictures: a row per category with **View all**, or a grid once you pick a category or search. Upright posters are used when the playlist has them. Finished downloads and dropped videos get a still from the video. If ffmpeg isn't installed, the browser takes it, for formats it can play.

When you go back to a list or to Home, the video keeps playing in a small player in the corner. Click its title to make it large again, or ✕ to stop it. The search bar at the top searches the list you're in.

## Adding playlists

Click **+ Add playlist** and use one of three ways:

- **URL or file path**: an `http(s)://` link to an `.m3u`/`.m3u8` file, or a path on your computer such as `~/Movies/list.m3u`. These can be refreshed later with the ↻ button.
- **Upload file**: pick an `.m3u` file from your computer.
- **Paste text**: paste the playlist contents.

You can also **drag and drop** files anywhere on the window, or click the drop area under your playlists to pick files:

- `.m3u` / `.m3u8` playlists become new playlists. Relative paths inside a dropped file can't be resolved, so add playlists of local videos by file path instead.
- Video and audio files (MP4, MOV, MKV, WebM, TS, MP3 and more) are copied into `data/media/` and added to a **Dropped videos** playlist, and the first one starts playing. Browsers don't reveal where a dropped file lives, which is why the player keeps its own copy. Removing a video (✕) or the playlist deletes that copy.

Playlists are saved in `data/playlists.json`, so they are still there after a restart.

## What it plays

| Source | How it plays |
| --- | --- |
| HLS streams (`.m3u8`) | hls.js (or Safari's built-in HLS) |
| MPEG-TS and FLV streams (`.ts`, `.flv`, and IPTV links with no extension) | mpegts.js |
| MP4, WebM, MP3 and other files the browser supports | the browser's own player |
| Local video files listed in a playlist added by file path | served by the local server, with seeking |

The playlist reader understands `#EXTINF` titles plus `tvg-logo`, `group-title`, `tvg-id` and `#EXTGRP`, so channels show their logos and can be filtered by group.

RTMP, RTSP and UDP links can't play in any web browser. The player tells you when it meets one.

## Blocked streams and the local proxy

Some stream servers refuse to send video to a web page (a CORS block). When a stream fails to start directly, the player automatically retries through `/proxy` on the local server, which fetches the stream from your computer and rewrites HLS playlists so every segment goes through it too. You'll see "via local proxy" under the channel name when that happens.

To send a different User-Agent to stream servers: `PLAYER_USER_AGENT="VLC/3.0.20" node server.js`.

## Xtream Codes providers

If your IPTV provider gave you a server address, username and password instead of an M3U link, choose **+ Add playlist → Xtream Codes**. Tick Live TV, Movies and/or Series and each becomes its own playlist, grouped by the provider's categories. Live TV gets the provider's TV guide automatically. In Series, click a show to load its episodes. Use ↻ on the playlist to reload it from the provider. Your login is stored only on this computer, in `data/playlists.json`.

## ffmpeg: play almost anything

Browsers can't decode some formats IPTV often uses: MPEG-2 video, HEVC on some browsers, Dolby AC-3/E-AC-3 audio, AVI, and RTMP/RTSP/UDP links. If [ffmpeg](https://ffmpeg.org) is installed, the player converts those streams on the fly to H.264/AAC when they won't play directly. Video is left as is when only the audio needs converting, which keeps the CPU load low.

- **Mac:** `brew install ffmpeg`
- **Windows:** `winget install ffmpeg` (then open a new window so it's on the PATH)

Restart the player afterwards. The terminal says whether ffmpeg was found, and you can point to a specific copy with `FFMPEG_PATH=/path/to/ffmpeg`. Converted channels show "Converted with ffmpeg" under their name. Seeking isn't available while a local file is being converted.

## TV, Movies and Docs

The player has three tabs at the top of the playlist column. **TV** holds your live channel playlists. **Movies** holds your film playlists: Xtream movies and series, torrents, dropped video files, and M3U lists made mostly of video files. Each playlist goes to the right tab automatically; use the swap button on a playlist to move it to the other tab.

With two or more playlists in a tab, **All sources** at the top of the rail joins them into one list you can search at once. Click a single playlist to browse or search just that one.

The TV tab has **Free live channels**: free live channels that broadcasters and services publish themselves. [Free-TV](https://github.com/Free-TV/IPTV) lists free-to-air broadcasters worldwide. The other lists (local and public channels, Samsung TV Plus, Xumo Play, Tubi, STIRR, The Roku Channel, Plex, DistroTV) come from the open [iptv-org](https://github.com/iptv-org/iptv) project. Each one you add becomes a playlist you can refresh.

Each tab also has free on-demand sources: **Free shows** (TV), **Free films** (Movies) and **Free documentaries** (Docs). Only sources whose rights holders give the videos away themselves are included:

- **Official YouTube channels** such as DW Documentary, FRONTLINE PBS, NASA, ARTE.tv Documentary, Al Jazeera English, Free Documentary, Real Stories, Warner Bros., Paramount Movies, FilmRise and Mr Bean. These play in YouTube's own embedded player, as YouTube requires. Without a key each channel shows its latest 15 videos. Add a free YouTube Data API key (offered under the results) to search up to 500 videos per channel.
- **Short of the Week**, played in Vimeo's or YouTube's player.
- **Files** from the Internet Archive, and Blender's open movies and other films on Wikimedia Commons. Files you play are kept in a "Saved free…" playlist in the tab.
- **Services with their own apps** (Kanopy, Hoopla, Vimeo Staff Picks, the Library of Congress, NFB, PBS, BBC iPlayer, Tubi, Pluto TV and others). These can't play inside the player, so they show as links, with a "Search there" button when the site has a search page.

"All free sources" searches every source of the tab at once. The picker narrows it to one source.

## Torrents

Choose **+ Add playlist → Torrent** and paste a magnet link or pick a `.torrent` file (you can also paste a magnet link in the URL box, or drop `.torrent` files on the window). The torrent's video and audio files become a playlist. Each file starts playing within seconds. The pieces for the spot you're watching are fetched first, so seeking works too. While a torrent plays, the player shows its peers, download speed and how much of the file is downloaded.

- All of its files download as soon as you add it. What you're watching always comes first: the spot you're at, then the rest of that file, then the files after it. Other torrents wait while the one you're watching or have open is downloading.
- A bar under the torrent's name in the sidebar shows how far it is, and each file has its own. When everything is downloaded, the magnet icon turns into a filled dot. Unfinished downloads carry on the next time you start the player. The player keeps 20 GB of your disk free (or a tenth of a disk smaller than 200 GB); start it with `TORRENT_RESERVE_GB=…` to change that. A torrent that wouldn't fit isn't downloaded in full, and says so.
- Subtitle files that come with the torrent are attached to the matching video automatically.
- MKV/AVI files the browser can't play are converted with ffmpeg, the same as streams.
- Downloads are kept in `data/torrents` so they play instantly next time. Removing the playlist deletes them.
- While a torrent downloads it also shares what it has. A finished one that nobody has watched for 10 minutes is closed, so it stops sharing.

Torrent streaming uses [WebTorrent](https://webtorrent.io). Only add torrents you have the right to download.

## Audio language and subtitles

Videos play with **English audio and English subtitles** when they have them. Pick others for a video with the CC button, or change the preferred language there (`off` turns automatic subtitles off).

- Choosing between a file's audio tracks needs ffmpeg, which also makes Dolby and DTS sound playable. The picture isn't converted.
- Subtitles stored inside a torrent's video turn on once that file has finished downloading, because the whole file has to be read.

Press the CC button under the player (or <kbd>C</kbd>) to pick or add subtitles for whatever is playing:

- **Add a file:** `.srt`, `.vtt`, `.ass` or `.ssa`, or drop the file on the window. Old non-UTF-8 files are converted automatically.
- **From the video:** text subtitle tracks inside MKV/MP4 files (needs ffmpeg). Picture-based tracks (PGS, DVD) are listed but can't be converted.
- **OpenSubtitles:** search by title in any language. For local files the player also matches by file hash for exact results. Add a free API key from <https://www.opensubtitles.com/en/consumers> in the subtitle settings (or start with `OSDB_API_KEY=…`).
- Tracks a stream carries itself (for example HLS subtitles) appear in the same menu.

The player remembers your choice for each video.

## AirPlay

In Safari, use the AirPlay button on the video to send it to an Apple TV or AirPlay speaker. Safari plays HLS streams natively so they can be handed over.

Streams from the internet AirPlay as they are, because the TV fetches them directly. Local files, torrents and streams that go through the local proxy live on this computer, so the TV needs a way to reach it. The first time you AirPlay one, the player asks to turn on **AirPlay sharing**. You can also switch it under "Shortcuts, AirPlay and status icons". It opens a second port (`PORT + 1`, so 8788 by default) on your home network that serves only videos, and only under a private random link. macOS may ask whether to allow incoming connections for node: choose Allow.

**Subtitles on the TV.** An AirPlay device only gets the video, not the page's captions, so the player puts the subtitle file you picked inside the stream it sends. HLS videos get it added directly. Single files (MP4, MKV, torrents) are repackaged to HLS by ffmpeg on the fly, so they need ffmpeg installed (Mac: `brew install ffmpeg`). Subtitle files only fit recorded videos, not live channels; captions that are already part of a live stream go to the TV as they are.

Channels that play through MPEG-TS (raw `.ts` streams, and anything converted by ffmpeg) can't be sent with AirPlay. Use Screen Mirroring from Control Center for those.

## TV guide: search what's on now

If a playlist's header names an XMLTV guide (`url-tvg` or `x-tvg-url`), the player downloads it (plain `.xml` or `.xml.gz`) and matches channels by `tvg-id`, or by name when there's no id. To add or change a guide, use the calendar button on the playlist. An **On now** column then appears next to the channel names, showing each programme's title, time slot, minutes left and a progress bar. Under the player you see the current programme, its description and what's next. Some streams also send their own title (ID3 tags in HLS, common on radio-style and some TV streams). When they do, it's shown under the player too, even without a TV guide. The search box matches programme titles and descriptions as well as channel names. Guides are cached in `data/guides/` and re-downloaded every 6 hours.

## Stream status

**Check streams** tests every channel in the current list (respecting search, group and favorites) by reading the first bytes of each stream, and marks it:

- ✓ (circle with a tick) likely plays (H.264/AAC, MP4, WebM…)
- ⚠ (triangle) may not play in every browser (HEVC/H.265 video, Dolby AC-3/E-AC-3 audio, MKV)
- ⊘ (crossed circle) a format browsers can't play (MPEG-2, AVI, DRM-protected, RTMP/RTSP/UDP links)
- crossed-out wifi: offline (no answer within 8 seconds, HTTP error, or a web page instead of video)

Playing a channel updates its icon with the real result. **Playable only** hides offline channels, and also formats browsers can't play when ffmpeg isn't installed. Hover over an icon to see the reason.

## Features

- Search, group filter, and favorites (★)
- Country/region filter with flags (flag images from [flag-icons](https://github.com/lipis/flag-icons), MIT). The country comes from `tvg-country`, prefixes like `UK:`, `|FR|` or `[US]` on the channel or group name, groups named after a country ("Germany", "USA Sports"), or `tvg-id` endings like `cnn.us`. It also recognises IPTV regions such as Arabic, Latin America and Ex-Yu. Searching for a country name works too.
- Channel logos, now-playing bar, previous/next
- Remembers your last playlist and channel
- Handles playlists with tens of thousands of entries
- Collapsible playlist column (button at top left, or <kbd>P</kbd>)
- Keyboard: <kbd>Space</kbd> play/pause, <kbd>↑</kbd>/<kbd>↓</kbd> change channel, <kbd>F</kbd> fullscreen, <kbd>M</kbd> mute, <kbd>/</kbd> search

## Privacy and safety

The server only listens on `127.0.0.1`, so other devices on your network can't reach it. It only serves local video files that appear in a playlist you've added.

To watch from another device on your network (for example a TV browser), start it with `HOST=0.0.0.0 node server.js`. Anyone on your network can then use it, including the proxy.
