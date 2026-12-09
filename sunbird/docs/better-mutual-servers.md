# BetterMutualServers

- **Origin:** Equicord `BetterMutualServers` (`src/equicordplugins/betterMutualServers`)
- **Target file:** `plugins/betterMutualServers/sunbird/better-mutual-servers.js`
- **Viability:** 75% (dedicated profile tab/page instead of inline edits to Discord's native Mutual Servers list)
- **Permissions:** `gateway discord-read`

---

## Goal
Show a user's **join date** and **roles** for every mutual server you share with them.

## Why It's a Profile Tab / Page on Sunbird
Sunbird cannot inject inline GPUI components inside Discord's built-in Mutual Servers list rows. However, `phoenix.ui.addProfileTab` registers a custom tab (which on Desktop Phoenix appears as a message-menu action opening a native profile page for that user!).

## Data Flow
1. On tab/page open for `userId`:
   - Fetch `GET /users/${userId}/profile?with_mutual_guilds=true` via `phoenix.discord.get` (cached in memory for 5 minutes per user so reopening doesn't re-fetch).
   - Resolve each mutual guild's name, icon, and role definitions from `cache.sqlite` (`guilds` table) + `GUILD_CREATE` cache.
   - Check member details (join date + role IDs) from:
     - `cache.sqlite` / `GUILD_CREATE` members cache
     - If missing for a guild and user clicks "Load details", optionally fetch or show cached-only (avoid spamming `GUILD_MEMBERS_REQUEST` automatically so account safety stays high!).
2. Render each mutual server as a `ProfileBlock` (`type: "entry"`):
   - `avatar`: server icon URL (`https://cdn.discordapp.com/icons/{guildId}/{icon}.png?size=80`)
   - `title`: server name
   - `subtitle`: `Joined Nov 12, 2024` (if known)
   - `text`: role names list (e.g. `Admin · VIP · Member` or `No roles cached`)

## Settings
- `maxRolesShown` (`number`, default `5`): max roles listed per server before `+N more`.
- `cacheMinutes` (`number`, default `5`): how long to cache profile lookups.

## Implementation Checklist
- [ ] Profile fetcher (`GET /users/{id}/profile?with_mutual_guilds=true`) with 5-min bounded cache.
- [ ] `cache.sqlite` guild name/icon/roles lookup + member join-date/roles cache from `GUILD_CREATE` / `GUILD_MEMBER_UPDATE`.
- [ ] `phoenix.ui.addProfileTab` rendering clean `entry` blocks.
- [ ] Clean unload & cache clear.
