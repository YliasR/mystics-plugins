# DecodeBase64 (+ Encode) for Sunbird (Discord Phoenix)

Port of Equicord's `DecodeBase64` (`src/equicordplugins/baseDecoder`) for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix, extended with Base64 encoding and slash commands.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `decode-base64.js`.

## Features
- **Message context menu (`Decode Base64`):** Automatically appears on messages containing valid UTF-8 Base64 (standard or URL-safe, padded or unpadded) while ignoring URLs, Discord mentions/emojis/timestamps, pure numbers, and random non-Base64 words.
- **Multi-chunk support:** When a message contains multiple Base64 strings, each chunk is labeled (`#1`, `#2`, …) in the sheet with options to copy all or an individual chunk.
- **`/b64encode <text>`:** Encodes UTF-8 text (including emojis and non-ASCII characters) to Base64 and either sends it in chat, copies it to the clipboard, or displays it locally depending on settings.
- **`/b64decode <base64>`:** Decodes standard or URL-safe Base64 locally via reply, or opens a monospace sheet with a **Copy** button for long output.
- **Zero permissions required:** Pure-JS UTF-8 and Base64 implementation compatible with QuickJS (no `atob`/`btoa` or `TextEncoder`/`TextDecoder`).

## Settings
- **Minimum Base64 length** (default `8`): Minimum token length to detect in messages.
- **`/b64encode` output action** (`send` / `copy` / `local`, default `send`): Whether `/b64encode` sends directly to chat, copies to clipboard, or replies locally.
- **Auto-copy on decode** (default off): Automatically copies decoded output to the clipboard when decoding.

## License & Attribution
Licensed under `GPL-3.0-or-later`. Inspired by and ported from Equicord's `DecodeBase64` plugin (`src/equicordplugins/baseDecoder`).
