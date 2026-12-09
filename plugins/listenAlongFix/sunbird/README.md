# ListenAlongFix for Sunbird (Discord Phoenix)

Runs **Spotify Listen Along**, **local Spotify playback controls**, and **optional synced lyrics (LRCLIB)** on **Discord Phoenix** via [Sunbird](https://github.com/sunbird-tools/sunbird) using your Spicetify extension (`../spicetify/listenAlongFix.js`).

## Architecture

Sunbird's QuickJS sandbox allows outbound `fetch` to `127.0.0.1` (`http` permission) but cannot bind a listening socket. A tiny zero-dependency Rust relay sits between the two:

```text
Phoenix + Sunbird plugin ──POST /state, /command (token)──▶ listen-along-relay (:32145) ◀──GET /state, /events (SSE)── Spicetify
                         ◀──POST /take-release, GET /player                              ◀──POST /release, /player────
```

The Spicetify extension stays 100% backward-compatible with Vencord's `native.ts` (it silently skips `/player` and `/take-command` if the Vencord bridge returns 404).

## Setup

### 1. Build and run the relay
```powershell
cd plugins\listenAlongFix\sunbird\relay
cargo build --release
```
The standalone silent binary is built at `target\release\listen-along-relay.exe`. Run it once (or drop a shortcut in `Win+R` → `shell:startup`). On first run it creates a random token at:
`%LOCALAPPDATA%\ListenAlongRelay\token.txt`

### 2. Install the Sunbird plugin
1. Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `listen-along-fix.js`.
2. Paste the token from `%LOCALAPPDATA%\ListenAlongRelay\token.txt` into **Relay token**.
3. Toggle **Show Spotify playback controls**, **Show synced lyrics**, **Hide controls while paused**, and **Pinned user ID** to taste.

### 3. Re-apply the Spicetify extension
Run `node install.mjs --skip-vencord --plugins listenAlongFix` so Spotify gets the updated `listenAlongFix.js` with playback reporting and remote controls.

## Features
- **Listen Along:** Pinned-user prompt card above your account row, live now-playing/progress card with Stop button, right-click any Spotify listener's message → **Listen Along (Spotify)**, and `/listenalong [userId | stop]`.
- **Local Spotify Controls:** When not listening along, the same native card shows your current track, album art, live progress bar, and **Previous / Play-Pause / Next** buttons.
- **Toggleable Synced Lyrics:** Powered by free `lrclib.net` (zero API key). Shows the active synced lyric line inside the panel and adds a **Lyrics** button + `/lyrics` command for the full scrollable sheet with Copy. Turning **Show synced lyrics** off disables all lyric UI and makes zero requests to LRCLIB.
