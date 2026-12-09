# ImageFilename

- **Origin:** Vencord `ImageFilename`
- **Target file:** `plugins/imageFilename/sunbird/image-filename.js`
- **Viability:** 100%
- **Permissions:** none

---

## Goal
Display the filename (and optionally file size / dimensions / URL) under messages that contain image attachments, since Discord hides filenames on inline image previews.

## Sunbird Implementation
- Register `phoenix.ui.addMessageAccessory({ placement: "content", render(ctx) { ... } })`.
- Filter `ctx.message?.attachments` to images (`content_type?.startsWith("image/")` or extension `.png/.jpg/.jpeg/.webp/.gif/.avif/.bmp`).
- If none, return `null`.
- Format each image:
  - Default: `🖼 photo.png (1.2 MB · 1920×1080)` (size and dimensions toggleable)
  - Multiple images: join with ` · ` or `\n` (capped cleanly so 10-image dumps stay compact).
  - If `showFullUrl` is enabled (matching Vencord setting), show the attachment URL without query params or full URL.
- Return `{ text, color: 0xFF949BA4 }`.

## Settings
- `showDimensions` (`switch`, default `true`)
- `showFileSize` (`switch`, default `true`)
- `showFullUrl` (`switch`, default `false`)

## Implementation Checklist
- [ ] Image attachment matcher (MIME type + extension fallback).
- [ ] Human-readable byte formatter (`KB`/`MB`).
- [ ] `addMessageAccessory` registration + `onUnload` cleanup.
