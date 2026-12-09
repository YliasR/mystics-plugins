# BetterMutualServers for Sunbird (Discord Phoenix)

Port of Equicord's `BetterMutualServers` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `better-mutual-servers.js`.

## How it works
Adds a **Mutual Servers** profile tab (`phoenix.ui.addProfileTab`) that lists every server you share with a user along with:
- Server icon and name (resolved from Phoenix's local `cache.sqlite` `guilds` table and Gateway events).
- Join date (`Joined Nov 12, 2024`) and server nickname (when set).
- Cached roles sorted by role position, truncated to `+N more` past the configured limit.
- **Open Server** action (`discord://-/channels/{guildId}`) and an on-demand **Load details** action for servers where member details are not yet cached locally.

Mutual server lists are fetched once per user via `GET /users/{id}/profile?with_mutual_guilds=true` and cached in memory (bounded to 100 users) for the configured duration. Member join dates and roles are populated passively from `cache.sqlite` and Gateway events (`READY`, `GUILD_CREATE`, `GUILD_MEMBER_ADD`, `GUILD_MEMBER_UPDATE`, `GUILD_MEMBERS_CHUNK`, `GUILD_MEMBER_LIST_UPDATE`, `MESSAGE_CREATE`) so the plugin never spams `GUILD_MEMBERS_REQUEST` automatically.

## Settings
| Setting | Default | Description |
|---|---|---|
| **Max roles shown per server** | `5` | Maximum number of roles listed before collapsing remaining roles into `+N more` (`0` shows only the role count). |
| **Profile cache duration (minutes)** | `5` | How long mutual server profile lookups stay cached in memory (`0` disables caching). |
| **Clear profile cache** | — | Clears cached mutual server lookups immediately. |

## Permissions
- `gateway`: listen to guild, role, and member updates and read Phoenix's `cache.sqlite` store.
- `discord-read`: fetch `GET /users/{id}/profile?with_mutual_guilds=true` (and single-server `guild_id` profile lookups when clicking **Load details**).

## Limitations
- Sunbird cannot inject inline elements into Discord's built-in Mutual Servers list rows, so details are shown in a dedicated **Mutual Servers** profile tab/page instead.
- If a user's member object for a mutual server has not been seen in `cache.sqlite` or Gateway events yet, roles appear as `No roles cached` until seen or until you click **Load details**.

## License
GPL-3.0-or-later. Port of Equicord's `BetterMutualServers` (Equicord contributors, GPL-3.0-or-later).
