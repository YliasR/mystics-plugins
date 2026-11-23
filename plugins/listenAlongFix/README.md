# ListenAlongFix

Makes Discord's **Spotify Listen Along** work again with the Spotify **desktop app**. Works on Windows, macOS and Linux.

## The problem

When you click *Listen Along*, Discord asks Spotify's Web API to play your friend's track on your desktop client. The API reports success, but the desktop app never starts playing. The web player still works, which is why "use Spotify in the browser" is the usual workaround.

## How this fixes it

Instead of relying on the remote command, the track is played through Spotify's local player:

```
Discord (Listen Along state) ──► Vencord plugin ──► http://127.0.0.1:32145/state ──► Spicetify extension ──► local player
```

- **`vencord/`**: a Vencord userplugin. It reads Discord's own Listen Along state (`SpotifyStore.getSyncingWith()`) plus the host's presence, and serves it on a localhost-only HTTP endpoint. Only `https://xpui.app.spotify.com` (the Spotify client) gets CORS access.
- **`spicetify/listenAlongFix.js`**: a Spicetify extension. It gets state changes pushed from that endpoint (with a 1 s poll as fallback), plays the host's track, keeps you within ~2.5 s of the host, and pauses when the host does.

If you change the track or pause manually, Listen Along stops until you join again. Nothing leaves your machine.

Discord ends Listen Along on its own when your playback stops matching the host's for about 5 seconds, for example when Spotify is slow to switch tracks or the host pauses. The plugin only treats it as a real stop when you were still in sync (you clicked stop in Discord). Otherwise it keeps following the host, waits a grace period if they stopped playing (default 20 s, configurable in the plugin settings), and re-joins Discord's Listen Along once you're back in sync, so the "Listening along" indicator comes back.

You can put one person's Discord user ID in the plugin settings (Developer Mode, then right-click their profile and choose Copy User ID). When they start playing Spotify, a small card above your account panel (bottom left) asks first. **Listen Along** joins; the close button dismisses it until their Spotify activity drops and comes back. If you ignore it, it disappears on its own after 30 seconds, the same as dismissing it. That person also gets a longer reconnect window (default 5 minutes) before the plugin gives up on them.

## Requirements

On top of the [general requirements](../../README.md#requirements):

- Spotify desktop with [Spicetify](https://spicetify.app). Spotify from Snap isn't supported by Spicetify; use Flatpak, AUR or the .deb.
- Spotify Premium (Discord requires it for Listen Along)

Only the person clicking *Listen Along* needs this. The friend you listen along with doesn't.

## Install

Pick ListenAlongFix when running `node install.mjs` (see the [main README](../../README.md#install)). The installer builds the Vencord plugin, then installs and enables the Spicetify extension and runs `spicetify backup apply`.

If a Spotify update wiped Spicetify, run `node install.mjs --skip-vencord` to redo only the Spotify side.

## What can break it

Every failure mode is graceful: Listen Along just stops working, nothing else is affected.

| Cause | Likelihood | Symptom / fix |
|---|---|---|
| Spotify update breaks Spicetify | Most common | Wait for a Spicetify update, then `node install.mjs --skip-vencord` |
| Discord renames `SpotifyStore.getSyncingWith()` or changes Spotify activity data | Low (stable for years, Discord's own Listen Along uses it) | `/state` never shows `active: true`; plugin needs updating |
| Vencord changes its plugin API | Low | The install fails at build time, before touching your installed Vencord |
| Spotify fixes the original bug | - | Harmless (both paths play the same track); uninstall if you like |

To see which side broke, open `http://127.0.0.1:32145/state` during Listen Along:

- If it doesn't load, or `active` stays `false`, the Discord/Vencord side broke.
- If `active` is `true` but nothing plays, the Spotify/Spicetify side broke.

## Uninstall

1. Re-run `node install.mjs` without ListenAlongFix, or see [uninstalling everything](../../README.md#uninstall).
2. Run `spicetify config extensions listenAlongFix.js-` then `spicetify apply`.

## Troubleshooting

- **Spotify DevTools** (`spicetify enable-devtools`, then Ctrl/Cmd+Shift+I): look for `[ListenAlongFix]` logs.
- **Discord console** (Ctrl/Cmd+Shift+I): errors are prefixed with `[ListenAlongFix]`.
- **Port 32145 in use**: change `PORT` in `vencord/native.ts` and `BRIDGE_URL` in `spicetify/listenAlongFix.js`, then re-run the installer.
