# ZipPreview

- **Origin:** Equicord `ZipPreview` (`src/equicordplugins/zipPreview`)
- **Target file:** `plugins/zipPreview/sunbird/zip-preview.js`
- **Viability:** 90% (message action tree viewer + optional inline summary line)
- **Permissions:** `http` *(only needed if Discord attachment URLs redirect off `cdn.discordapp.com`; test first without `http` — `cdn.discordapp.com` is allowed by default, though `phoenix.fetch` requires `http` permission!)*
- **Confirmed permission:** `http` (`phoenix.fetch` always requires `http` in `permissions.rs`).

---

## Goal
Inspect the file list inside `.zip` attachments right inside Discord Phoenix without downloading or extracting the whole archive.

## How It Works Without Downloading Giant ZIPs
ZIP files store their **Central Directory** (every filename, compressed size, uncompressed size, and folder structure) at the **very end** of the file:
1. Send `phoenix.fetch(attachment.url, { method: "GET", headers: { Range: "bytes=-65557" } })` (the last 64 KiB + 22-byte EOCD record).
2. Find the End of Central Directory signature (`0x06054b50` = `PK\x05\x06`) from the end.
3. Read `cdSize` and `cdOffset`. If the Central Directory isn't fully contained in the tail chunk, fetch the exact byte range `bytes=${cdOffset}-${cdOffset + cdSize - 1}` (capped at e.g. 512 KiB).
4. Walk Central Directory headers (`0x02014b50` = `PK\x01\x02`) in pure JS (~70 lines, **zero decompression needed**) to extract `{ path, size, compressedSize, isDir }`.

> **QuickJS binary note:** Check `phoenix.d.ts` — `FetchResponse` exposes `.text()` (UTF-8 lossy string!), **not** `arrayBuffer()`.
> **Important catch to verify first!** In `crates/runtime/src/js/http.rs`, `response_object` runs `String::from_utf8_lossy(&response.body)`! That replaces non-UTF-8 bytes in binary ZIP headers with U+FFFD (`\uFFFD`), which would corrupt binary offsets in JS!
>
> **Two clean solutions:**
> 1. **WASM plugin (`sunbird-sdk`):** Look at `wit/http.wit` — WASM `http.fetch` returns `body: list<u8>` (**exact raw bytes**, zero UTF-8 mangling!!). So writing `ZipPreview` as a tiny Rust/WASM plugin (or checking if Sunbird adds `bytes()` to JS `FetchResponse`) handles binary ZIP headers with 100% precision!
> 2. **Verify `Range` header support** on Discord's attachment CDN (`cdn.discordapp.com/attachments/...`) in the first test.

## UI in Sunbird
1. **Message action (`add_message_action`):**
   - `label: "Preview ZIP contents"`
   - `conditional: true` — visible only when `message.attachments` contains a `.zip` file.
   - Fetches Central Directory via HTTP `Range` request, builds an indented ASCII folder tree with human-readable sizes (`14 files, 2.4 MB uncompressed`), and displays it in `open_page` / scrollable viewer with a **Copy file list** button.
2. **Optional message accessory (`Decoration::MessageContent`):**
   - Toggleable setting to lazily fetch the ZIP header (bounded cache, max 200 entries, only on `.zip` attachments under a size cap) and display a compact line under the message: `📦 archive.zip — 14 files (2.4 MB)`.

## Implementation Checklist
- [ ] Build as **Rust → WASM (`sunbird-sdk`)** so `http::fetch` gives raw `Vec<u8>` bytes (avoids QuickJS `from_utf8_lossy` corruption!).
- [ ] Pure-Rust zero-dep ZIP EOCD + Central Directory parser (~90 lines, with unit tests on real zip bytes).
- [ ] HTTP `Range` tail fetch + fallback when CDN ignores `Range` (strict size cap, e.g. 4 MiB).
- [ ] Tree formatter + `open_page` viewer with Copy button.
- [ ] Optional `MessageContent` summary decorator with bounded cache.
