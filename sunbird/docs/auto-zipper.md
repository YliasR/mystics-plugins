# AutoZipper (Blocked Analysis)

- **Origin:** Equicord `AutoZipper` (`src/equicordplugins/autoZipper`)
- **Viability:** **Blocked on Sunbird** (cannot be implemented purely as a Sunbird plugin)

---

## What AutoZipper Does
Automatically zips specified file types (e.g. `.exe`, `.bat`, `.dll`) and dropped folders right before Discord uploads them.

## Why It's Blocked in Sunbird
1. **No filesystem / folder read access:** Neither QuickJS nor WASM plugins can read arbitrary local files or folders from disk.
2. **No binary upload interception:** `phoenix.discord.onRequest` only intercepts UTF-8 text JSON bodies — it cannot intercept multipart/GCS binary attachment uploads or swap uploaded file bytes for a newly-built `.zip` archive.
3. **No drag-and-drop / file-picker hook:** Sunbird does not hook GPUI's file drop or attachment queue before Phoenix computes attachment metadata (`/channels/{id}/attachments`).

## Practical Alternatives
- **Windows native:** Right-click file/folder → **Compress to → ZIP file** (Windows 11 Explorer) before dropping into Discord.
- **If you really want automatic zipping:** Would require a native Rust hook in `sunbird-tools/sunbird`'s desktop attachment pipeline (high maintenance whenever Phoenix updates its upload code — probably not worth carrying).
