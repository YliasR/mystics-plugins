# IRememberYou for Sunbird (Discord Phoenix)

Port of Equicord's `IRememberYou` (`src/equicordplugins/iRememberYou`) for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

Passively remembers everyone you interact with — friends, DM partners, group DM members, servers & server owners, and people you chat with — so if your Discord account is ever lost or locked, you have a local, searchable backup of usernames, display names, nicknames, IDs, and servers.

> **Upstream note:** `sunbird-tools/sunbird` PR `#529` (`missmenot-account-backup`) was tracked as an active upstream account-backup PR in the migration plan (audited 2026-12-08; live GitHub PR status could not be queried from this environment). This plugin provides a complete standalone `IRememberYou` implementation today with zero extra Discord API calls.

## Install

Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `i-remember-you.js`.

## How it works

### Zero-traffic collection
The plugin never makes extra Discord REST API requests. It builds its archive purely from:
1. **`cache.sqlite` bootstrap (`phoenix.stores.sql`)** on load:
   - `meta` (`me`) to exclude your own account.
   - `users` to enrich ID-only entries with usernames and global display names (with `pad20` point lookups and `CAST(v AS TEXT)`).
   - `relationships` (`type === 1`) for friends and friend nicknames (`"friend"` source).
   - `guilds` for servers and server owners (`"guild:<name>"` source).
   - `channels` for 1-on-1 DMs (`"dm"` source) and group DMs (`"group"` source + recipient list).
2. **Live Gateway events**:
   - `READY`, `GUILD_CREATE`, `GUILD_UPDATE` (also updates `"guild:<name>"` tags when a server is renamed), `RELATIONSHIP_ADD`, `CHANNEL_CREATE`, `CHANNEL_UPDATE`.
   - `MESSAGE_CREATE`: records DM partners, group DM participants, and server reply/mention/interaction contacts with the `"chatted"` source and updated `lastSeen` timestamp.
   - Removing a friend or leaving a server does **not** erase archived contacts — the archive keeps everyone you previously knew.

### Bounded, deduplicated persistence
- Stored in `phoenix.storage` under key `"archive"` (`users`, `servers`, `groupDms`).
- Dirty mutations are flushed at most once every **30 seconds** via a `phoenix.sleep` loop, plus an immediate final flush on `phoenix.onUnload` (or via `/remember save` / the **Save archive now** settings button).
- Archive caps (`maxUsers`, `maxServers`, `maxGroupDms`) keep storage bounded. When `maxUsers` is exceeded, eviction prioritizes keeping `"friend"` > `"chatted"` / `"dm"` > `"group"` > passive `"guild:*"` entries, evicting the oldest `lastSeen` entries in the lowest tier first.

## Browsing & exporting

- **Settings → IRememberYou:**
  - **Open archive viewer** opens the searchable/scrollable `phoenix.ui.openPage` viewer with summary counts, category filter buttons (**All**, **Friends**, **Chatted**, **Servers**, **Group DMs**), **Search / Filter**, **Copy JSON**, and **Copy Markdown**.
  - **Copy backup JSON** / **Copy readable Markdown** export directly to your clipboard (`phoenix.ui.copy`).
- **`/remember` command:**
  - `/remember` — open the archive viewer.
  - `/remember <query>` — open the viewer pre-filtered by username, display name, nickname, ID, server name, or source tag.
  - `/remember friends | chatted | dms | servers | groups` — open filtered by category (optionally followed by a search query, e.g. `/remember friends alice`).
  - `/remember json` / `/remember md` — copy the full JSON or Markdown backup to your clipboard.
  - `/remember stats` — show archive counts locally.
  - `/remember save` — flush pending changes immediately.

## Settings

| Setting | Default | Description |
|---|---|---|
| **Ignore bots and webhooks** | On | Skip bot accounts and webhook authors when archiving contacts. |
| **Record server replies and mentions** | On | Archive users you reply to or mention in servers (and users who reply to or mention you) with the `chatted` tag. |
| **Max archived users** | `5000` | Upper bound on stored users (friends, DMs, and chatted contacts are preserved ahead of passive entries). |
| **Max archived servers** | `500` | Upper bound on stored servers. |
| **Max archived group DMs** | `500` | Upper bound on stored group DMs. |
| **Open archive viewer** | — | Opens the `openPage` contact browser. |
| **Copy backup JSON** | — | Copies the full archive JSON to your clipboard. |
| **Copy readable Markdown** | — | Copies a Markdown table backup to your clipboard. |
| **Save archive now** | — | Flushes pending changes to Sunbird storage immediately. |

## Cloud backup (Windows, macOS, Linux)

Sunbird stores the archive locally through phoenix.storage. The zero-dependency [sync-backup.mjs](sync-backup.mjs) copies this JSON to any local or cloud-synced file using Node.js 22+. Your cloud client handles uploading it; the script needs no provider credentials.

Run from this directory:

```sh
node sync-backup.mjs --help
node sync-backup.mjs --source "/path/to/storage.json" --dest "/path/to/cloud/Backups/i-remember-you.json" --keep-snapshots 14 --dry-run
node sync-backup.mjs --dest "/path/to/cloud/Backups/i-remember-you.json" --keep-snapshots 14
```

Source discovery searches LOCALAPPDATA and APPDATA on Windows, ~/Library/Application Support on macOS, and ~/.config and ~/.local/share (including XDG overrides and Flatpak ~/.var/app/*/config and data) on Linux, under DiscordPhoenix/sunbird. It selects the newest matching JSON containing an archive with users and servers. Use --source to choose another installation. Run /remember save first to flush pending changes.

--dest is a **file path**, with parent directories created as needed. Examples:

- Windows: "C:\Users\you\OneDrive\Backups\i-remember-you.json", or a Google Drive, Dropbox, iCloud Drive, or Nextcloud folder selected in Explorer.
- macOS iCloud: "~/Library/Mobile Documents/com~apple~CloudDocs/Backups/i-remember-you.json".
- macOS Google Drive/OneDrive/Dropbox: choose the actual provider folder under ~/Library/CloudStorage.
- Linux: "~/Dropbox/Backups/i-remember-you.json", "~/Nextcloud/Backups/i-remember-you.json", or any mounted/synced Google Drive, OneDrive, or custom folder.

Without --dest, common cloud folders are detected; exactly one must exist. Otherwise the script lists detected folders and requests an explicit destination. Mounted Google Drive letters and nonstandard provider locations require --dest. Ensure the provider client is running and the destination is available locally.

Writes use a unique temporary file beside the destination followed by rename. Existing backups are replaced only after valid JSON is read. --keep-snapshots N keeps up to N daily UTC snapshots in the adjacent snapshots directory; repeated runs replace today's snapshot. Pruning touches only i-remember-you-YYYY-MM-DD.json files. --dry-run validates and reports changes without writing or pruning.

### Scheduling

Use absolute paths to Node, the script, source, and destination in schedulers. Keep the script at that location. Test the command manually first. Scheduling is configured through the OS, not script install/uninstall flags.

- **Windows Task Scheduler:** Create Basic Task → Daily → Start a program. Program: full path from `where.exe node`. Arguments: `"C:\path\sync-backup.mjs" --source "C:\path\storage.json" --dest "C:\path\cloud\i-remember-you.json" --keep-snapshots 14`. Run as your own user. Optionally add an At log on trigger in task properties and enable Run task as soon as possible after a scheduled start is missed. Remove it by deleting the task.
- **macOS launchd:** save the following as ~/Library/LaunchAgents/local.sunbird.backup.plist, replacing paths. Load with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.sunbird.backup.plist`. Remove with `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/local.sunbird.backup.plist`, then delete the plist. XML-escape paths containing & or <.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.sunbird.backup</string>
<key>ProgramArguments</key><array>
<string>/absolute/path/to/node</string><string>/absolute/path/to/sync-backup.mjs</string>
<string>--source</string><string>/absolute/path/to/storage.json</string>
<string>--dest</string><string>/absolute/path/to/cloud/i-remember-you.json</string>
<string>--keep-snapshots</string><string>14</string>
</array>
<key>RunAtLoad</key><true/>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>0</integer></dict>
</dict></plist>
```

- **Linux cron:** run `crontab -e` and add the line below, replacing paths. Remove that line to uninstall. Cron runs while the machine is awake; use a systemd user timer with Persistent=true if missed-run catch-up is needed. Quote paths containing spaces and escape literal percent signs as required by cron.

```cron
0 21 * * * /absolute/path/to/node /absolute/path/to/sync-backup.mjs --source /absolute/path/to/storage.json --dest /absolute/path/to/cloud/i-remember-you.json --keep-snapshots 14
```

Backups contain personal contact data: choose a private destination. Manual export remains available with /remember json or /remember md.

## Permissions
- `gateway`: listen to Gateway events (`READY`, `GUILD_CREATE`, `GUILD_UPDATE`, `RELATIONSHIP_ADD`, `CHANNEL_CREATE`, `CHANNEL_UPDATE`, `MESSAGE_CREATE`) and read Phoenix's local `cache.sqlite` store.

## License
GPL-3.0-or-later. Port of Equicord's `IRememberYou` (Equicord contributors, GPL-3.0-or-later).
