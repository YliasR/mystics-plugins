# ZipPreview for Sunbird

Shows the files inside `.zip` attachments in Discord Phoenix without downloading the archive.

- **Preview ZIP contents** message action, shown only on messages with a `.zip` attachment
  (if a message has several, you pick one). It opens a page with the file and folder counts, the
  uncompressed, compressed and archive sizes, a folder tree with file sizes, and a
  **Copy file list** button that copies one `path<TAB>bytes` line per file.
- **Summary under messages** setting (on by default). After you preview an archive, the message
  gets a line like `📦 archive.zip — 14 files (2.4 MB)`. The last 200 summaries are kept in
  memory until Discord restarts.

Permission: `http`, to fetch attachment bytes with `http::fetch`.

## How it works

A ZIP archive keeps its file list, the Central Directory, at the end of the file. The plugin
requests `Range: bytes=-65557`, which is the largest possible End of Central Directory record plus
its comment, and reads only the metadata from it. Nothing is decompressed.

1. Finds the End of Central Directory record. If the comment contains a fake signature, the
   record that ends exactly at the end of the file wins. ZIP64 records and archives with leading
   bytes, such as self-extracting stubs, are supported.
2. If the Central Directory is not already in that tail, it fetches exactly
   `bytes=<start>-<end>` (at most 4 MiB).
3. If the server ignores `Range` and returns `200`, the whole file is used when it is 4 MiB or
   smaller and refused otherwise. A `416` on the suffix range falls back to one plain request.
4. Reads every Central Directory entry: path (UTF-8, CP437, or the Info-ZIP Unicode Path field),
   uncompressed size, compressed size, folder flag (trailing slash, DOS or Unix attributes) and
   encryption flag.

It is a Rust/WASM plugin, not a JavaScript one. In JS, Sunbird's `FetchResponse` only has `text()`
and `json()`, and `text()` runs `String::from_utf8_lossy` on the body, which corrupts binary ZIP
headers. In WASM, `http::fetch` returns the body as raw bytes.

## Layout

| Path | Contents |
|---|---|
| `src/zip.rs` | EOCD, ZIP64 and Central Directory parser (no dependencies) |
| `src/loader.rs` | Range request planner and reply validation, no I/O |
| `src/format.rs` | Sizes, folder tree, summary line, copy list |
| `src/plugin.rs` | Sunbird glue (message action, page, decorator, settings), built for `wasm32` only |
| `tests/archives.rs` | End-to-end tests on real archives served by a fake HTTP server |
| `tests/fixtures/` | Archives written by CPython `zipfile` (normal and ZIP64), .NET `Compress-Archive` and `bsdtar` |

## Test

The parser, loader and formatter build on the host with no dependencies:

```sh
cargo test
```

## Build

Requirements: Rust 1.88 or newer, the `wasm32-unknown-unknown` target and
[`wasm-tools`](https://github.com/bytecodealliance/wasm-tools) 1.263 or newer. The
`sunbird-sdk` dependency is fetched from `sunbird-tools/sunbird` at a pinned commit (see
`Cargo.toml`).

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-tools --locked

cargo build --release --target wasm32-unknown-unknown
wasm-tools component new target/wasm32-unknown-unknown/release/zip_preview.wasm -o zip-preview.wasm
wasm-tools validate --features all zip-preview.wasm
```

You can also build it with Sunbird's own packer, which adds a `wasm-opt` pass and the nightly
`build-std` size settings. Copy this folder to `plugins/zip-preview` in a `sunbird-tools/sunbird`
checkout, add `"zip-preview"` to `plugins/Cargo.toml` `members`, replace the `sunbird-sdk` line
with `sunbird-sdk = { workspace = true }`, then run:

```sh
cargo run -p plugin-pack -- plugins/zip-preview --out dist
```

## Install

In Discord Phoenix, go to Settings → Sunbird, install `zip-preview.wasm` from file and grant `http`.

## Limitations

- Desktop message decorations only get a message id, so a summary line appears only after you have
  previewed that message. Archives are not fetched in the background.
- Split (multi-disk) archives are reported as unsupported.
- The tree shows at most 2,000 lines. The copied file list always has every file.
- Discord CDN attachment URLs expire. Messages loaded long ago may need to be reloaded before you
  preview them.

Inspired by Equicord's ZipPreview plugin, by the Equicord contributors. Licensed under
GPL-3.0-or-later.
