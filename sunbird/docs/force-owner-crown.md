# ForceOwnerCrown

- **Origin:** Vencord `ForceOwnerCrown`
- **Target file:** `plugins/forceOwnerCrown/sunbird/force-owner-crown.js`
- **Viability:** 100%
- **Permissions:** `gateway`

---

## Goal
Always show a crown icon next to a server owner's name (and optionally group DM owners), even in servers that have hoisted admin roles which normally hide Discord's built-in owner crown.

## Data Flow
1. Maintain `ownerIds = new Set<string>()` (or per-guild `guildOwner = new Map<guildId, ownerId>()` + `ownerGuilds = new Map<ownerId, Set<guildId>>()`):
   - Bootstrap from `cache.sqlite` on load:
     - `SELECT k, json_extract(CAST(v AS TEXT), '$.properties.owner_id') AS owner_id, json_extract(CAST(v AS TEXT), '$.owner_id') AS fallback_owner FROM guilds`
     - Group DMs: `SELECT k, json_extract(CAST(v AS TEXT), '$.owner_id') AS owner_id FROM channels WHERE json_extract(CAST(v AS TEXT), '$.type') = 3`
   - Update live on `GUILD_CREATE`, `GUILD_UPDATE`, `GUILD_DELETE`, `CHANNEL_CREATE`, `CHANNEL_UPDATE`.
2. **Note on decoration context:** `addMemberDecoration` and `addMessageHeaderDecoration` receive `{ userId }` (without `guildId`).
   - To avoid showing a crown for someone in a server they *don't* own, read the active guild from `meta.selected` (cached on channel switch or quick sync state tracked from `meta.selected` / `messageCreate`) so the crown only renders when `guildOwner.get(activeGuildId) === userId`!
   - When the active guild changes, call `memberDeco.update()` and `headerDeco.update()` so crowns redraw cleanly for the new server.

## UI
- Inline gold crown SVG (`color: 0xFFF0B232`) rendered via:
  - `phoenix.ui.addMemberDecoration` (member list)
  - `phoenix.ui.addMessageHeaderDecoration` (next to author name in chat — toggleable)

## Settings
- `showInMemberList` (`switch`, default `true`)
- `showInChat` (`switch`, default `true`)
- `includeGroupDMs` (`switch`, default `true`)

## Implementation Checklist
- [ ] `cache.sqlite` + gateway owner map (`guildId -> ownerId`, `groupChannelId -> ownerId`).
- [ ] Track active guild/channel and invalidate decorators on switch.
- [ ] Clean gold crown SVG icon + `onUnload` cleanup.
