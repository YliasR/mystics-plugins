# UrbanDictionary for Sunbird (Discord Phoenix)

Port of Vencord's `UrbanDictionary` (`src/plugins/urbanDictionary`) for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `urban-dictionary.js`.

## Usage
- `/urban <term>` — looks up the top definition for `<term>` on Urban Dictionary (no API key required).
- Automatically strips Urban Dictionary `[bracket]` cross-link markers from definitions and examples.
- Displays the top definition, example (when present), author, `👍 / 👎` vote counts, and permalink.

## Settings
- **Output mode** (`local` / `sheet` / `send`, default `local`):
  - **Local message (`local`)**: inserts a local embed visible only to you via `phoenix.messages.addLocal` (falls back to `ctx.reply` if unavailable).
  - **Popup sheet (`sheet`)**: opens a sheet with **Send to chat**, **Copy**, **Open in browser**, and **Close** actions.
  - **Send directly to chat (`send`)**: formats and sends the definition directly to the current channel.

## Permissions
- `http` — required to query `https://api.urbandictionary.com/v0/define`.
- `messages` — used to render local embeds via `phoenix.messages.addLocal` (falls back to `ctx.reply` if unavailable).

## License & Attribution
Licensed under `GPL-3.0-or-later`. Ported from Vencord's `UrbanDictionary` plugin ([Vendicated/Vencord](https://github.com/Vendicated/Vencord)).
