# PinDMs — Sunbird plugin (Discord Phoenix)

`pin-dms.js` puts your DMs and group DMs into named, collapsible categories (for example `Pinned` or `slay`). You can jump to them from a Pins drawer, a **Pinned DMs** button under Home, an optional account panel, and a `/pins` command. Pinned 1:1 DM users get a pin marker.

Port of Vencord's **PinDMs** (Vencord contributors, GPL-3.0-or-later). Licensed `GPL-3.0-or-later`.

> **Interim plugin.** Stock Sunbird has no API for regrouping rows in Discord's native DM list, so on stock Sunbird this plugin **cannot** add Vencord-style sections above "Direct Messages". Upstream PR [`sunbird-tools/sunbird#491`](https://github.com/sunbird-tools/sunbird/pull/491) adds that (`phoenix.ui.setDmListSections` plus a bundled `dm-folders` plugin). On a runtime that has it, this plugin draws its categories as real DM-list sections as well. See [vs. PR #491](#vs-pr-491-dm-folders).

## Install

Settings → Sunbird → install `pin-dms.js` from file or URL. Permissions: `gateway` only (read-only `cache.sqlite` plus gateway events). Desktop only.

## Features

| Feature | How |
|---|---|
| Categories | Stored per account in `phoenix.storage` (`categories:<userId>`) in Vencord PinDMs' shape: `{ id, name, color, collapsed, channels }`. A DM is in at most one category. |
| Pin from a DM | Message menu → **Pin DM** → `Pin to <category>` / `Unpin`. Shows only in DMs and group DMs. |
| Pin from the DM list | Right-click a DM (person or group) → **Pin DM** submenu. Rows relabel to `✓ <category>` / `Unpin from <category>`. |
| Pins drawer | `/pins open`, the **Pinned DMs** server-list button, or the settings button. Shows one collapsible section per category with status (🟢 🌙 ⛔ ⚫ when a presence was seen, 👥 for groups), a `•` unread mark, and unread counts. Clicking a DM opens `discord://-/channels/@me/<id>`. |
| Manage (in the drawer) | Unpin, move a DM, reorder categories, delete a category, copy JSON, refresh names. |
| Pin marker | `addMemberDecoration` draws a pin in the category's color after pinned 1:1 DM users. |
| Account panel (off by default) | `addUserPanel` above the account row: **All**, plus one button per category that opens a quick picker. |
| Native sections | Only when `phoenix.ui.setDmListSections` exists (PR #491 builds). Draws real collapsible DM-list sections; a collapsed section still shows its unread DMs. |

### `/pins` subcommands

On Desktop Phoenix each one is its own command with option pills, e.g. `pins pin`.

| Command | Options |
|---|---|
| `/pins open` | — |
| `/pins list` | — (reply only you see) |
| `/pins pin` | `category?` (autocomplete; created if missing, default first or `Pinned`), `dm?` (autocomplete; channel id, user id, `<@mention>` or `channels/@me/` link; defaults to the open DM) |
| `/pins unpin` | `dm?` |
| `/pins create` | `name`, `color?` (`#rrggbb`, `#rgb`, or grey/teal/green/blue/purple/pink/gold/orange/red/slate) |
| `/pins rename` | `category`, `name` |
| `/pins color` | `category`, `color` |
| `/pins delete` | `category` (its DMs are unpinned) |
| `/pins collapse` | `category`, `collapsed?` (leave it out to toggle) |
| `/pins move` | `category`, `position` (1 = top) |
| `/pins import` | `json`, `mode?` (`merge` default / `replace`) |
| `/pins export` | — (copies JSON to the clipboard) |

A `category` can be given by name, unique name prefix, or 1-based position.

### Importing from Vencord / Equicord

`/pins import` accepts:
- a category array, `[{ "id", "name", "color", "collapsed", "channels": [...] }]`
- `{ "categories": [...] }`, or an object keyed per account (`PinDMsCategories-<userId>` or a bare id), which picks the current account
- Vencord's old `pinnedDMs` comma-separated id list, which goes into `Pinned`

With `merge`, categories with the same name absorb the incoming DMs and the rest are appended. `/pins export` produces the same shape.

## Settings

- **Pinned DMs button under Home** (on): `addServerListButton`.
- **Pins panel above your account** (off): `addUserPanel`.
- **Pin marker on pinned DMs** (on): `addMemberDecoration`.
- **Native DM list sections** (on): only does anything when the runtime has `setDmListSections`. Don't run `dm-folders` at the same time, because only the most recent registration shows.
- **Open pinned DMs**: button.

## vs. PR #491 (`dm-folders`)

| | This plugin on stock Sunbird | PR #491 `dm-folders` |
|---|---|---|
| Sections inside Discord's DM list | ❌ no API on `main` | ✅ `setDmListSections` hooks the DM list's `DmListOrder` reads |
| Platform | Desktop Phoenix (Windows, Linux, macOS) | **Linux x86-64 only**; the API is absent on Windows and macOS |
| Quick access | Drawer page, Home-rail button, account panel, `/pins` | Native sections; a folder panel as fallback |
| Data shape | Vencord/Equicord PinDMs | Equicord PinDMs |

When #491 lands, and its Windows support with it, you can either keep this plugin, which switches to native sections on its own, or move to `dm-folders` with `/pins export` → its import.

## Caveats

- On stock Sunbird the DM list itself stays in Discord's order; pins are shown in the drawer and panel, and marked with the pin icon.
- `openPage` only renders text, code and buttons, so the drawer can't show avatar images.
- Online status only appears for users whose presence update this session has seen. Unread state comes from `cache.sqlite` `read_states` and is refreshed every 15 s and on new messages.
- Phoenix keys member decorations by user, so the pin marker also appears next to that user in server member lists. The setting turns it off.
- The DM context-menu row depends on Phoenix passing a `user` or `channel` target for DM-list rows. The message action and `/pins` work either way.
- DMs that aren't in Phoenix's cache (never opened on this client) can't be resolved by user id until they are.
