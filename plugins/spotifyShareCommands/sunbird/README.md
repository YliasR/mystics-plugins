# SpotifyShareCommands

Install `spotify-share-commands.js` through Settings → Sunbird on desktop.

- `/track` sends the Spotify track URL.
- `/album` and `/artist` send their names.
- `/cover` sends the Spotify CDN cover URL.

Enable Spotify activity sharing for presence tracking. The plugin reads your own READY, READY_SUPPLEMENTAL and PRESENCE_UPDATE activities; cache.sqlite meta.me supplies your identity when enabled after login. Activity data is only available after a presence event.

Optional fallback: enable **Use local relay fallback**, configure the loopback base URL and the listen-along-relay bridge token. This uses the existing authenticated `GET /player` endpoint with `X-Bridge-Token`, which returns `{ player: ... }` (paused tracks can also be shared). The current relay provides album and artist names, not their Spotify URLs. No polling occurs.

Permissions: `gateway http`. HTTP is declared for the optional relay; the default configuration makes zero HTTP requests. Denied or unavailable HTTP access is caught and presence sharing remains usable. The token is sent only to a configured localhost/127.0.0.1 HTTP port. Nothing is sent when playback or the requested detail is unavailable; a local toast explains why.

Commands and event subscriptions are removed on unload; outstanding operations cannot send after unload. QuickJS compatible, without browser globals.

Licensed GPL-3.0-or-later. Adapted from the Vencord SpotifyShareCommands plugin: https://github.com/Vendicated/Vencord.
