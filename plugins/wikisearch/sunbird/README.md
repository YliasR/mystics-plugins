# Wikisearch for Sunbird (Discord Phoenix)

Port of Vencord's `Wikisearch` (`src/plugins/wikisearch`) for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `wikisearch.js`.

## Usage
- `/wiki <query>` — fetches the Wikipedia REST summary for `<query>` (no API key required).
- If the direct title lookup returns `404`, automatically falls back to Wikipedia's OpenSearch API (`action=opensearch&limit=1`) and loads the top matching article's summary.
- Sends a polite `User-Agent` header on every Wikimedia request.
- Displays the article title, short description, summary extract, thumbnail image (in local embeds), and full article URL.

## Settings
- **Wikipedia language** (default `en`): Wikipedia language subdomain code (for example `en`, `nl`, `de`, `fr`, `simple`). Invalid codes safely fall back to `en`.
- **Output mode** (`local` / `sheet` / `send`, default `local`):
  - **Local message (`local`)**: inserts a local embed (with thumbnail when available) visible only to you via `phoenix.messages.addLocal` (falls back to `ctx.reply` if unavailable).
  - **Popup sheet (`sheet`)**: opens a sheet with **Send to chat**, **Copy**, **Open in browser**, and **Close** actions.
  - **Send directly to chat (`send`)**: formats and sends the summary and link directly to the current channel.

## Permissions
- `http` — required to query Wikipedia's REST summary and OpenSearch endpoints.
- `messages` — used to render local embeds via `phoenix.messages.addLocal` (falls back to `ctx.reply` if unavailable).

## License & Attribution
Licensed under `GPL-3.0-or-later`. Ported from Vencord's `Wikisearch` plugin ([Vendicated/Vencord](https://github.com/Vendicated/Vencord)).
