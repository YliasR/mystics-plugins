# IRememberYou (+ OneDrive / Custom Export)

- **Origin:** Equicord `IRememberYou` (`src/equicordplugins/iRememberYou`)
- **Target file:** `plugins/iRememberYou/sunbird/i-remember-you.js`
- **Viability:** 90% (note: Sunbird also has open PR `#529` `missmenot-account-backup` — check before building!)
- **Permissions:** `gateway` *(add `http` only if using optional local-relay direct file export)*

---

## Goal
Locally remember everyone you've communicated with (DMs, group DMs, friends, servers & server owners, people you talk to) so if your account is ever lost/locked, you have a searchable backup of usernames, IDs, display names, and servers.

## What Gets Saved (in `phoenix.storage`)
Bounded JSON archive keyed by `userId` and `guildId`:
- **Users:** `{ id, username, globalName, nickname, firstSeen, lastSeen, sources: ["friend" | "dm" | "group" | "guild:<name>" | "chatted"] }`
- **Servers:** `{ id, name, ownerId, firstSeen, lastSeen }`
- **Group DMs:** `{ id, name, recipientIds, lastSeen }`

### Collection Sources (zero extra Discord API traffic!)
1. **Bootstrap from `cache.sqlite`** (`phoenix.stores.sql` on `users`, `relationships`, `guilds`, `channels`).
2. **Live gateway updates:**
   - `READY`, `GUILD_CREATE`, `RELATIONSHIP_ADD`, `CHANNEL_CREATE`
   - `MESSAGE_CREATE`: record anyone you message in a DM or reply to/interact with (updates `lastSeen` and adds `"chatted"` tag).
3. **Throttled persistence:** Flush to `phoenix.storage` at most once every 30s when dirty (and on `phoenix.onUnload`), instead of rewriting JSON on every single message.

## Browsing UI
- **Settings button / `/remember` command:** Opens `phoenix.ui.openPage` showing counts (friends, chatted users, servers), searchable/scrollable list, and quick export buttons (**Copy JSON**, **Copy Markdown**, **Export to folder** if relay enabled).

## Exporting to OneDrive / Custom Folder
Sunbird's QuickJS sandbox intentionally has **no arbitrary filesystem write API** — `phoenix.storage` only writes to Sunbird's own plugin data folder (`%LOCALAPPDATA%\DiscordPhoenix\sunbird\...`). Three clean ways to get automatic OneDrive backups:

1. **Zero-code Windows mirror (Recommended — works automatically in the background!):**
   - Point a tiny Windows Scheduled Task (on logon / daily) or a hardlink/symlink at Sunbird's plugin storage JSON file to mirror it straight into `C:\Users\ylias\OneDrive\Backups\Discord\i-remember-you.json`.
   - Zero extra permissions in Sunbird, zero extra running processes, instant OneDrive cloud sync.
2. **Manual export anytime (built into the plugin):**
   - Settings button **"Copy Backup JSON"** / **"Copy Readable List"** (`phoenix.ui.copy(...)` + `showSheet`), ready to paste/save anywhere.
3. **Optional "Export to Path" button via local relay (`http` perm):**
   - If you want an in-app button that writes directly to a configured OneDrive path (e.g. `C:\Users\ylias\OneDrive\Backups\discord-contacts.json`), add a token-authenticated endpoint to a small local helper (or `listen-along-relay`) restricted to a single pre-configured backup file path.

## Implementation Checklist
- [ ] Check status of Sunbird upstream PR `#529` (`missmenot-account-backup`) first.
- [ ] `cache.sqlite` bootstrap + gateway collectors (`READY`, `GUILD_CREATE`, `MESSAGE_CREATE`, `RELATIONSHIP_ADD`).
- [ ] Debounced persistence to `phoenix.storage` (bounded size & clean deduplication).
- [ ] `openPage` viewer + Copy JSON / Copy Markdown export actions.
- [ ] Document/script the 1-command Windows Task Scheduler OneDrive mirror (or optional relay export).
