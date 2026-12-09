# DecodeBase64 (+ Encode)

- **Origin:** Equicord `DecodeBase64` (`src/equicordplugins/baseDecoder`) + requested Base64 encoder
- **Target file:** `plugins/decodeBase64/sunbird/decode-base64.js`
- **Viability:** 100%
- **Permissions:** none (uses only local UI + slash commands + clipboard)

---

## Goal
1. **Decode:** Right-click any message containing Base64 text → decode it (UTF-8 safe) and display it in a sheet with a **Copy** button.
2. **Encode:** Slash commands to encode text to Base64 (either send directly or copy/display locally), plus a decode command for arbitrary strings.

## Why QuickJS needs a custom Base64 helper
QuickJS does **not** ship `atob` / `btoa` or `TextEncoder` / `TextDecoder`. Implement pure-JS UTF-8 ↔ Base64 (~50 lines):
- Support both standard (`+`, `/`) and URL-safe (`-`, `_`) Base64, with or without `=` padding.
- Reject decoded output containing excessive non-printable control characters (so random alphanumeric strings don't falsely trigger).

## Detection heuristic (for message menu visibility)
- Scan `ctx.message?.content` for candidate tokens:
  - Minimum length 8 (configurable), length `% 4 === 0` (or valid unpadded), matches `/^[A-Za-z0-9+/_-]{8,}={0,2}$/`.
  - Skip URLs, Discord mentions (`<@...>`), custom emojis (`<:name:id>`), and pure numbers/snowflakes.
  - Decode candidate(s); treat as valid only if valid UTF-8 and printable ratio ≥ 85%.

## UI & Commands
1. **Message context menu (`phoenix.ui.addMessageAction`):**
   - `label: "Decode Base64"`
   - `visible(ctx)`: true when at least one valid Base64 token decodes cleanly.
   - `onPress(ctx)`:
     - Opens `phoenix.ui.showSheet({ title: "Decoded Base64", text, monospace: true, options: ["Copy", "Close"] })`.
     - If multiple Base64 chunks exist in one message, label each chunk (`#1`, `#2`, ...) and copy either all or the chosen one.
2. **Slash commands (`phoenix.commands.register`):**
   - `/b64encode <text>`: encodes `<text>` to Base64. Based on setting `encodeAction` (`"send"` | `"copy"` | `"local"`), either returns the Base64 string to send in chat, copies to clipboard + toast, or replies locally via `ctx.reply(...)`.
   - `/b64decode <text>`: decodes `<text>` and shows it locally via `ctx.reply(...)` (or `showSheet` if long).

## Settings
- `minLength` (`number`, default `8`): minimum token length to consider Base64.
- `encodeAction` (`select`: `"send"`, `"copy"`, `"local"`, default `"send"`): what `/b64encode` does with the result.
- `autoCopyOnDecode` (`switch`, default `false`): automatically copy decoded output when opening the sheet.

## Implementation Checklist
- [ ] Pure-JS UTF-8 encode/decode + Base64 encode/decode with unit tests (ASCII, emoji/UTF-8, URL-safe, padding edge cases).
- [ ] Token extractor that ignores URLs, mentions, and plain words.
- [ ] `addMessageAction` + `showSheet` copy flow.
- [ ] `/b64encode` and `/b64decode` commands + `onUnload` cleanup.
