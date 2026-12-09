# BypassStatus for Sunbird (Discord Phoenix)

Port of Equicord's `BypassStatus` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix. While you are on **Do Not Disturb**, you still get in-app banners for messages from the users, channels and servers you choose. Everyone else stays muted.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `bypass-status.js`.

## How it works
- **Your status** is read from `READY` sessions, `SESSIONS_REPLACE`, your own `PRESENCE_UPDATE`, and `USER_SETTINGS_PROTO_UPDATE`. It falls back to libdiscord's `get_settings` command, retried for about 30 s after load.
- **Incoming messages** (`MESSAGE_CREATE`) trigger a banner when the author, the channel, or the server is on an allowlist. These messages never do:
  - your own messages
  - messages from blocked users
  - bots and webhooks (optional)
  - `@silent` messages (optional)
  - messages in the channel you have open (Phoenix's `meta.selected` row in `cache.sqlite`)
- **The banner** (`phoenix.ui.notify`) shows the author's avatar and display name, `#channel · Server` / `Direct message` / the group DM name, and up to 160 characters of the message. Without text it says `Attachment`, `Sticker`, or `Embed`. On DND the accent dot is red. Clicking **Open** jumps to the message (`discord://-/channels/...`). If links cannot be opened, the message link is copied instead.

## Managing the allowlists
| Where | How |
|---|---|
| **Message menu** | Right-click a message → **Bypass Status** → **Toggle Bypass for Author / Channel / Server**. A toast confirms the new state. |
| **`/bypass`** | `/bypass` or `/bypass list` shows your status and every list with names resolved from the cache. `/bypass add\|remove\|toggle user\|channel\|server [id or mention]` edits a list. Channel/server default to the current one, and `/bypass add <@id>` or `<#id>` works without the type word. `/bypass clear user\|channel\|server\|all` empties lists. Replies are local, so nothing is sent. |
| **Settings** | Multiline **Users / Channels / Servers** fields with IDs separated by commas or new lines. |

The lists are stored in `phoenix.storage` (`bypassUsers`, `bypassChannels`, `bypassGuilds`). Sunbird does not let plugins write text settings. So each time a settings field changes (or the plugin loads), the plugin applies only the difference: IDs you typed are added and IDs you deleted are removed. Toggles from the menu or `/bypass` therefore stick, but **they do not show up in the settings fields**. Use `/bypass list` to see the full lists.

## Settings
| Setting | Default | Description |
|---|---|---|
| **Only while on Do Not Disturb** | On | Turn it off to get these banners in every status (a priority notifier). |
| **Ignore bots** | On | Skip bot and webhook messages. |
| **Respect silent messages** | On | Skip messages sent with `@silent` (flag `1 << 12`). |
| **Require a mention in allowlisted servers** | Off | Allowlisted servers only trigger a banner when you or `@everyone`/`@here` are mentioned. Allowlisted users and channels always notify. |
| **Banner duration (seconds)** | 0 | `0` keeps the banner until you click or dismiss it. |
| **Users / Channels / Servers** | empty | ID lists, merged into the stored allowlists (see above). |

## Permissions
`gateway` for gateway events and `cache.sqlite` lookups. `discord-read` for the `get_settings` status fallback.

## Limitations vs Equicord
- **No sound:** Sunbird has no audio API yet, so banners are visual only.
- **No window-focus check:** only the open channel is suppressed (same as ReactionNotifier).
- **Unknown status:** while "Only while on Do Not Disturb" is on and the plugin has not yet seen your status, no banners are shown. `/bypass list` shows the status it detected.
- **Role mentions:** with "Require a mention", only direct mentions and `@everyone`/`@here` count. Role pings do not.
- **Fixed menu labels:** the message menu rows cannot change their label to show the current state, so a toast reports the result instead.

## License
GPL-3.0-or-later. Based on Equicord's `BypassStatus` (Equicord contributors, GPL-3.0-or-later).
