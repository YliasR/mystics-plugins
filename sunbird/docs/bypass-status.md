# BypassStatus

- **Origin:** Equicord `BypassStatus` (`src/equicordplugins/bypassStatus`)
- **Target file:** `plugins/bypassStatus/sunbird/bypass-status.js`
- **Viability:** 85–90% (in-app banners work cleanly; custom notification sound is not available in Sunbird yet)
- **Permissions:** `gateway discord-read`

---

## Goal
Still receive desktop in-app notifications from chosen **users**, **channels**, or **servers** while your status is **Do Not Disturb (DND)** — without disabling DND for everyone else.

## How It Works in Sunbird
1. **Track your own status:**
   - Read initial status from `READY` / `PRESENCE_UPDATE` for `currentUserId` (or `meta` / `get_settings` if available), plus listen to `USER_SETTINGS_PROTO_UPDATE` / `PRESENCE_UPDATE`.
   - Setting `onlyWhenDnd` (`switch`, default `true`): only fire bypass banners while your status is `"dnd"` (turn off to act as a VIP priority notifier in any status).
2. **Watch incoming messages (`phoenix.gateway.messageCreate`):**
   - Ignore own messages (`author.id === currentUserId`) and optionally bots (`ignoreBots`) and silent messages (`(flags & (1 << 12)) !== 0`).
   - Ignore if you're already viewing that channel (`meta.selected` check from `cache.sqlite`, same technique as `ReactionNotifier`).
   - Match if ANY of the following is in the allowlist:
     - `author.id` in `bypassUsers`
     - `channel_id` in `bypassChannels`
     - `guild_id` in `bypassGuilds`
   - Optional filter `requireMentionInGuilds` (`switch`, default `false`): for allowlisted guilds, only bypass when mentioned (or always for allowlisted users/DMs/channels).
3. **Show desktop banner (`phoenix.ui.notify`):**
   - Shows author display name, channel/server location, message snippet (up to 160 chars, or Attachment/Sticker/Embed), author avatar (`cdn.discordapp.com`), optional accent color, and `durationMs` (configurable, `0` = sticky).
   - `onPress()` jumps straight to `discord://-/channels/{guildId|@me}/{channelId}/{messageId}`.
4. **Easy management (no manual ID copying required!):**
   - **Message context menu submenu (`phoenix.ui.addMessageAction` with `children`):**
     - `Toggle Bypass for Author`
     - `Toggle Bypass for Channel`
     - `Toggle Bypass for Server` (when in a guild)
   - Persist allowlists in `phoenix.storage` (and mirror/edit via multiline text settings or `/bypass` slash command to list/add/remove).

## Settings
- `onlyWhenDnd` (`switch`, default `true`)
- `ignoreBots` (`switch`, default `true`)
- `respectSilentMessages` (`switch`, default `true`)
- `requireMentionInGuilds` (`switch`, default `false`)
- `durationSeconds` (`number`, default `0` — sticky until clicked/dismissed)
- `bypassUsers`, `bypassChannels`, `bypassGuilds` (`text` multiline, comma/newline-separated IDs synced with context menu toggles)

## Limitations vs Equicord
- **No custom audio chime:** Sunbird does not expose a JS audio playback API (`playAudio`) yet. Banners are visual-only unless Sunbird adds a sound API (or a local helper plays a chime).
- **No OS window-focus check:** Same as `ReactionNotifier`, only open-channel suppression (`meta.selected`) is available.

## Implementation Checklist
- [ ] Self-status tracker (`READY` + `PRESENCE_UPDATE` + `USER_SETTINGS_PROTO_UPDATE`).
- [ ] Persistent allowlist store (`phoenix.storage` + settings sync) + context-menu submenu toggles.
- [ ] `MESSAGE_CREATE` filter + `cache.sqlite` channel/guild name resolution.
- [ ] `phoenix.ui.notify` banner with avatar and click-to-jump.
- [ ] `/bypass` command to view/manage lists quickly.
