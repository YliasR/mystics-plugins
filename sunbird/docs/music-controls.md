# MusicControls (Spotify Controls + Synced Lyrics)

- **Origin:** Equicord `MusicControls` (`src/equicordplugins/musicControls`) & Vencord `SpotifyControls`
- **Target file:** `plugins/musicControls/sunbird/music-controls.js` *(+ optional Spicetify relay extension)*
- **Viability:** 90% (best via extending the `ListenAlongFix` Spicetify relay!)
- **Permissions:** `http` *(+ `gateway` if reading track from presence)*

---



## How to Port This Cleanly to Sunbird

Sunbird's native `phoenix.ui.addUserPanel` sits **in the exact same spot above your account row** and natively supports:
- `image`: album cover art
- `title`: track name (and artist)
- `subtitle`: multi-line text via `\n` — **can show the live synced current lyric line right below the track/artist!**
- `progress`: `{ value, start, end }` live seek bar (`1:23` / `3:45`)
- `buttons`: `⏮` Previous, `⏯` Play/Pause, `⏭` Next, `🎵` Lyrics (opens full scrollable lyrics in `phoenix.ui.showSheet` / `openPage`!)

### Playback Control Backend: Two Options

#### Option A — Extend `listen-along-relay` + Spicetify (Recommended!)
Since you already run Spicetify + `listen-along-relay.exe`:
- Spicetify reports local playback state (`track`, `artist`, `album`, `art`, `durationMs`, `positionMs`, `isPlaying`, `shuffle`, `repeat`) to `listen-along-relay` and polls/receives commands (`play`, `pause`, `toggle`, `next`, `prev`, `seek`).
- **Pros:** Zero Spotify OAuth/API keys, zero Web API rate limits, instant latency, works even when Spotify's Web API is flaky, and coordinates cleanly with `ListenAlongFix`!

#### Option B — Pure Sunbird via Spotify Web API (No Spicetify required)
- Uses Spotify OAuth token (saved in a `type: "secret"` setting or fetched via PKCE) and calls Spotify Web API (`GET /v1/me/player`, `PUT /v1/me/player/play`, `/pause`, `POST /next`, `/previous`).
- **Cons:** Requires Spotify Developer app / token refresh handling, hits Web API rate limits if polled every second, and suffers from the same Spotify desktop remote-control quirks that made `ListenAlongFix` necessary in the first place.

### Lyrics Source (Zero API Key!)
- Fetch synced lyrics directly from **`https://lrclib.net/api/get?track_name=...&artist_name=...&album_name=...&duration=...`** via `phoenix.fetch` (`http` permission).
- Parse LRC timestamps (`[mm:ss.xx] line text`) in ~20 lines of pure JS.
- Cache parsed lyrics per track ID in memory (bounded to 50 tracks) so seeking/replaying never re-fetches.
- Display the active synced line in `addUserPanel.subtitle` (updated every ~500ms while playing), and open the full lyrics in `phoenix.ui.showSheet({ title, text, options: ["Copy Lyrics", "Close"] })` when pressing the Lyrics button!

## Settings
- `showLyrics` (`switch`, default `true`): show live synced lyric line in the player panel.
- `hideWhenPaused` (`switch`, default `false`): hide the panel after Spotify is paused for N seconds.
- `previousRestartsTrack` (`switch`, default `true`): clicking Previous after 3s restarts the current song instead of skipping back.
- `relayUrl` / `relayToken` (shared with `ListenAlongFix` if using Option A).

## Implementation Checklist
- [ ] Decide Option A (extend `listen-along-relay` + Spicetify) vs Option B (Spotify Web API).
- [ ] Build pure-JS LRC parser + `lrclib.net` fetcher with bounded LRU cache.
- [ ] Render `addUserPanel` with album art, track/artist + live lyric line, progress bar, and SVG playback buttons.
- [ ] Full-lyrics viewer via `phoenix.ui.showSheet` with Copy action.
- [ ] Coordinate panel visibility with `ListenAlongFix` (or unify into one clean panel when listening along).
