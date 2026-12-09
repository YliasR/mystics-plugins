# SpotifyShareCommands

- **Origin:** Vencord `SpotifyShareCommands`
- **Target file:** `plugins/spotifyShareCommands/sunbird/spotify-share-commands.js`
- **Viability:** 95%
- **Permissions:** `gateway` *(+ `http` if reading from `listen-along-relay` for paused/hidden-activity fallback)*

---

## Goal
Provide quick slash commands to share what you're currently listening to on Spotify right into the current chat:
- `/track` — sends `https://open.spotify.com/track/{id}`
- `/album` — sends album name/link (or searches/formats from activity + relay)
- `/artist` — sends artist name (or artist URL if available from relay)
- `/cover` — sends the album cover art URL (`https://i.scdn.co/image/...`)

## Where Own Track Data Comes From
1. **Primary (zero external deps):** Watch your own `PRESENCE_UPDATE` (and `READY` / `READY_SUPPLEMENTAL` presences for `currentUserId`) for your Spotify activity (`sync_id`, `details`, `state`, `assets.large_text`, `assets.large_image`).
   - Works automatically whenever Spotify activity sharing is enabled!
   - Gives `trackId` (`sync_id`), `title` (`details`), `artist` (`state`), `album` (`assets.large_text`), and `coverUrl` (`https://i.scdn.co/image/...`).
2. **Bonus fallback (if Spotify activity sharing is turned off or paused):** If `listen-along-relay` is extended for `MusicControls` (see [music-controls.md](music-controls.md)), query `GET http://127.0.0.1:32145/local-player` so `/track`, `/album`, `/artist`, `/cover` work even with Spotify activity hidden AND include real Spotify album/artist URLs!

## Sunbird APIs Used
- `phoenix.commands.register(...)` for `track`, `album`, `artist`, `cover`:
  - Returning a string sends it as your message in the open channel.
  - If nothing is playing, call `phoenix.ui.toast("Nothing playing on Spotify")` and return nothing (so nothing is sent).

## Implementation Checklist
- [ ] Own Spotify presence tracker (`READY` + `PRESENCE_UPDATE` + `meta.me` bootstrap).
- [ ] Optional `listen-along-relay` fallback when local player endpoint is configured.
- [ ] Register `/track`, `/album`, `/artist`, `/cover` commands + `onUnload` cleanup.
