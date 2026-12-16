#!/bin/bash
# Double-click this file in Finder to start the player and open it in your browser.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get it from https://nodejs.org (version 18 or newer) and try again."
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi
# Torrent support uses one library (WebTorrent). Install it the first time.
if [ ! -d node_modules/webtorrent ] && command -v npm >/dev/null 2>&1; then
  echo "Installing torrent support (one time)…"
  npm install --omit=dev --no-audit --no-fund || echo "Couldn't install torrent support. Everything else still works."
fi
PORT="${PORT:-8787}"
( sleep 1 && open "http://localhost:$PORT" ) &
PORT="$PORT" node server.js
