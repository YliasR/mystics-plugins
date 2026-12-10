# Sunbird Plugin Migration Plan

Master plan for migrating Mystic's daily-driver **Vencord** plugins, **custom plugins**, and selected **Equicord** plugins to **Discord Phoenix + [Sunbird](https://github.com/sunbird-tools/sunbird)** on Windows Desktop.

Last audited: **2026-12-08** against:
- `%APPDATA%\Vencord\settings\settings.json`
- `sunbird-tools/sunbird` (core bundled plugins + open PRs)
- `sunbird-tools/plugins` (extra bundled plugins)
- `Equicord/Equicord` (GPL-3.0)

> **License note:** This repo (`mystics-plugins`) is `GPL-3.0-or-later`, which is compatible with porting Vencord/Equicord plugins (preserve copyright/author attribution). If any plugin is ever PR'd upstream to `sunbird-tools/sunbird` (`EUPL-1.2`), it must be written clean-room.

---

## 1. Already Done (in this repo)

| Plugin | Location | Notes |
|---|---|---|
| **ListenAlongFix (+ MusicControls & Lyrics)** | [plugins/listenAlongFix/sunbird/](../plugins/listenAlongFix/sunbird/README.md) | `listen-along-fix.js` + zero-dep Rust `listen-along-relay.exe` + upgraded Spicetify extension. Includes local Spotify playback controls & toggleable LRCLIB synced lyrics! |
| **ReactionNotifier** | [plugins/reactionNotifier/sunbird/](../plugins/reactionNotifier/sunbird/README.md) | `reaction-notifier.js` — desktop banners, `cache.sqlite` previews & active-channel check, merge/remove, click-to-jump. |
| **CustomIdle** | [plugins/customIdle/sunbird/](../plugins/customIdle/sunbird/README.md) | `custom-idle.js` — `0` (never auto-idle) & `>10` min delay via `gateway.onSend(3)`. *(Note: Vencord setting was `2.1` min; `<10` min is not yet possible in Sunbird.)* |
| **DecodeBase64 (+ Encode)** | [plugins/decodeBase64/sunbird/](../plugins/decodeBase64/sunbird/README.md) | `decode-base64.js` — UTF-8 Base64 message action (`Decode Base64`) + `/b64encode` & `/b64decode`. |
| **BetterTimeMention** | [plugins/betterTimeMention/sunbird/](../plugins/betterTimeMention/sunbird/README.md) | `better-time-mention.js` — code-block-safe `@time ...` rewriter + `/time [preview] <expr>`. |
| **ActivityToggles (Game + Spotify)** | [plugins/activityToggles/sunbird/](../plugins/activityToggles/sunbird/README.md) | `activity-toggles.js` — account-row toggles for Game Activity & Share Spotify Activity (`twoButtons`, `spotifyOnly`, `picker`). |
| **ReplyTimestamp** | [plugins/replyTimestamp/sunbird/](../plugins/replyTimestamp/sunbird/README.md) | `reply-timestamp.js` — snowflake-decoded timestamp on replies (including deleted/uncached targets). |
| **ForceOwnerCrown** | [plugins/forceOwnerCrown/sunbird/](../plugins/forceOwnerCrown/sunbird/README.md) | `force-owner-crown.js` — gold owner crown in member list & chat headers (+ group DMs). |
| **ImageFilename** | [plugins/imageFilename/sunbird/](../plugins/imageFilename/sunbird/README.md) | `image-filename.js` — image attachment filename, size, dimensions, or URL under messages. |
| **BypassStatus** | [plugins/bypassStatus/sunbird/](../plugins/bypassStatus/sunbird/README.md) | `bypass-status.js` — DND bypass banners for allowlisted users/channels/servers + context submenu & `/bypass`. |
| **MutualGroupDMs** | [plugins/mutualGroupDMs/sunbird/](../plugins/mutualGroupDMs/sunbird/README.md) | `mutual-group-dms.js` — **Mutual Group DMs** profile tab from local `cache.sqlite` with click-to-open. |
| **BetterMutualServers** | [plugins/betterMutualServers/sunbird/](../plugins/betterMutualServers/sunbird/README.md) | `better-mutual-servers.js` — **Mutual Servers** profile tab with join dates, nicknames, cached roles, and on-demand detail fetch. |
| **StatusPresets** | [plugins/statusPresets/sunbird/](../plugins/statusPresets/sunbird/README.md) | `status-presets.js` — saved custom status presets (`text`, emoji, expiry), account button picker, `/status`, native `set_setting` + `fixed64` protobuf fallback. |
| **ZipPreview** | [plugins/zipPreview/sunbird/](../plugins/zipPreview/sunbird/README.md) | Rust/WASM `sunbird-sdk` plugin — HTTP `Range` Central Directory reader (ZIP64, SFX, 4 MiB cap), folder tree page, **Copy file list**, and summary line. |
| **IRememberYou (+ Cloud Backup)** | [plugins/iRememberYou/sunbird/](../plugins/iRememberYou/sunbird/README.md) | `i-remember-you.js` + cross-platform `sync-backup.mjs` — passive `cache.sqlite` + Gateway contact archive, `/remember`, `openPage` viewer, JSON/Markdown exports, and cloud-folder sync (iCloud, Google Drive, OneDrive, Dropbox, or custom). |
| **SpotifyShareCommands** | [plugins/spotifyShareCommands/sunbird/](../plugins/spotifyShareCommands/sunbird/README.md) | `spotify-share-commands.js` — `/track`, `/album`, `/artist`, `/cover` from Spotify presence with optional `listen-along-relay` `/player` fallback. |
| **MessageLinkEmbeds** | [plugins/messageLinkEmbeds/sunbird/](../plugins/messageLinkEmbeds/sunbird/README.md) | `message-link-embeds.js` — `cache.sqlite` + rate-limited `/messages?around=` previews with text accessory & experimental synthetic embed mode, code/`<...>` skipping, and list filtering. |
| **UrbanDictionary** | [plugins/urbanDictionary/sunbird/](../plugins/urbanDictionary/sunbird/README.md) | `urban-dictionary.js` — `/urban <term>` with `[bracket]` stripping and `local` / `sheet` / `send` output modes. |
| **Wikisearch** | [plugins/wikisearch/sunbird/](../plugins/wikisearch/sunbird/README.md) | `wikisearch.js` — `/wiki <query>` with REST summary + 404 OpenSearch fallback, configurable language, and `local` / `sheet` / `send` output modes. |
| **PinDMs (Interim)** | [plugins/pinDMs/sunbird/](../plugins/pinDMs/sunbird/README.md) | `pin-dms.js` — categorized pinned DMs/groups (`slay` etc.), Home-rail drawer, `📌` DM markers, `/pins` subcommands, Vencord JSON import/export, and auto-upgrade when PR `#491` (`setDmListSections`) lands on Windows. |

---

## 2. Already Provided by Sunbird (no port needed)

Cross-checked against your enabled Vencord plugins in `settings.json`:

| Vencord Plugin | Sunbird Equivalent | Source Repo |
|---|---|---|
| `AlwaysExpandRoles` | `always-expand-roles` | `sunbird-tools/sunbird` |
| `CallTimer` | `call-timer` | `sunbird-tools/sunbird` |
| `DisableCallIdle` | `disable-call-idle` | `sunbird-tools/sunbird` |
| `FakeNitro` | `fakenitro` | `sunbird-tools/plugins` |
| `GameActivityToggle` | `game-activity-toggle` | `sunbird-tools/sunbird` *(missing Spotify toggle — see `docs/activity-toggles.md`)* |
| `MemberCount` | `member-count` | `sunbird-tools/sunbird` *(server tooltip; not above member list)* |
| `MessageLatency` | `message-latency` | `sunbird-tools/sunbird` |
| `MessageLogger` | `message-logger` | `sunbird-tools/plugins` *(includes edit history + persistence)* |
| `NoTrack` | `no-telemetry` | `sunbird-tools/sunbird` |
| `PermissionsViewer` | `permissions-viewer` | `sunbird-tools/plugins` |
| `PlatformIndicators` | `platform-indicators` | `sunbird-tools/plugins` |
| `ReadAllNotificationsButton` | `read-all` | `sunbird-tools/sunbird` |
| `RelationshipNotifier` | `relationship-notifier` | `sunbird-tools/plugins` *(includes offline startup diff)* |
| `ReverseImageSearch` | `reverse-image-search` | `sunbird-tools/sunbird` |
| `ShowHiddenThings` (timeouts) | `show-timeout-duration` | `sunbird-tools/sunbird` |
| `SilentTyping` | `silent-typing` | `sunbird-tools/sunbird` |
| `SpotifyCrack` | `spotify-tweaks` | `sunbird-tools/sunbird` |
| `Translate` | `translate` | `sunbird-tools/sunbird` *(supports Kagi & Google)* |
| `ValidUser` | `valid-user` | `sunbird-tools/sunbird` |

### Watch Upstream Sunbird PRs (active as of 2026-12-08)
Don't duplicate work unless these stall:
- `PinDMs` → PR **#491** (`dm-folders` + DM list sections — still draft/conflicting & Linux x86-64 only; interim `plugins/pinDMs/sunbird/` built for Windows today)
- `UserMessagesPronouns` → PR **#428** & PR **#513**
- `ShowHiddenChannels` → PR **#408**
- `USRBG` → PR **#375**
- `FakeProfileThemes` → PR **#372**
- `FavoriteGifSearch` → PR **#163**
- Account backup (similar to `IRememberYou`) → PR **#529** (`missmenot-account-backup`)

---

## 3. Plugins to Build (Recommended Order)

Each item has a dedicated implementation spec under `sunbird/docs/`.

### Phase 1 — Quick Wins (**DONE** — pure JS, zero external tools, high daily value)
| # | Plugin | Origin | Viability | Spec |
|---|---|---|---|---|
| 1 | ~~**DecodeBase64 (+ Encode)**~~ **DONE** | Equicord | 100% | [docs/decode-base64.md](docs/decode-base64.md) |
| 2 | ~~**BetterTimeMention**~~ **DONE** | Equicord | 100% | [docs/better-time-mention.md](docs/better-time-mention.md) |
| 3 | ~~**ActivityToggles (Game + Spotify)**~~ **DONE** | Vencord / Screenshot | 95% | [docs/activity-toggles.md](docs/activity-toggles.md) |
| 4 | ~~**ReplyTimestamp**~~ **DONE** | Vencord | 100% | [docs/reply-timestamp.md](docs/reply-timestamp.md) |
| 5 | ~~**ForceOwnerCrown**~~ **DONE** | Vencord | 100% | [docs/force-owner-crown.md](docs/force-owner-crown.md) |
| 6 | ~~**ImageFilename**~~ **DONE** | Vencord | 100% | [docs/image-filename.md](docs/image-filename.md) |

### Phase 2 — Medium Utility & Social Plugins (**DONE**)
| # | Plugin | Origin | Viability | Spec |
|---|---|---|---|---|
| 7 | ~~**BypassStatus**~~ **DONE** | Equicord | 85–90% *(no custom sound)* | [docs/bypass-status.md](docs/bypass-status.md) |
| 8 | ~~**StatusPresets**~~ **DONE** | Equicord | 85% *(custom text statuses)* | [docs/status-presets.md](docs/status-presets.md) |
| 9 | ~~**ZipPreview**~~ **DONE** | Equicord | 90% *(Rust/WASM tree + summary)* | [docs/zip-preview.md](docs/zip-preview.md) |
| 10 | ~~**IRememberYou (+ Cloud Backup)**~~ **DONE** | Equicord | 90% *(cross-platform `sync-backup.mjs`)* | [docs/i-remember-you.md](docs/i-remember-you.md) |
| 11 | ~~**MutualGroupDMs**~~ **DONE** | Vencord | 95% | [docs/mutual-group-dms.md](docs/mutual-group-dms.md) |
| 12 | ~~**BetterMutualServers**~~ **DONE** | Equicord | 75% *(profile tab page, not inline)* | [docs/better-mutual-servers.md](docs/better-mutual-servers.md) |

### Phase 3 — Rich / Network / Companion-Backed Plugins (**DONE**)
| # | Plugin | Origin | Viability | Spec |
|---|---|---|---|---|
| 13 | ~~**MusicControls (Spotify + Lyrics)**~~ **DONE** | Equicord / Vencord | Integrated into `ListenAlongFix` | [docs/music-controls.md](docs/music-controls.md) |
| 14 | ~~**SpotifyShareCommands**~~ **DONE** | Vencord | 95% | [docs/spotify-share-commands.md](docs/spotify-share-commands.md) |
| 15 | ~~**MessageLinkEmbeds**~~ **DONE** | Vencord | 85% | [docs/message-link-embeds.md](docs/message-link-embeds.md) |
| 16 | ~~**UrbanDictionary & Wikisearch**~~ **DONE** | Vencord | 100% | [docs/urban-and-wiki.md](docs/urban-and-wiki.md) |

### Phase 4 — Blocked / Native-Hook Required / Low Priority
Documented with exact blockers and workarounds in:
- [docs/auto-zipper.md](docs/auto-zipper.md) — **Blocked** (sandbox cannot read local folders or rewrite binary multipart uploads)
- [docs/blocked-and-upstream.md](docs/blocked-and-upstream.md) — **VolumeBooster**, **Hideaway**, **IrcColors**, **MaskedLinkPaste**, **OpenInApp**, **CharacterCounter**, **FriendsSince**, **PauseInvitesForever**, and remaining low-priority/native Vencord items (`Decor`, `ExpressionManager`, `FullSearchContext`, `ImageZoom`, `UnlockedAvatarZoom`, `ShikiCodeblocks`, `petpet`, `FavoriteEmojiFirst`, `GreetStickerPicker`, `FullUserInChatbox`, `SuperReactionTweaks`, `NoSystemBadge`).

---

## 4. Sunbird QuickJS Rules of Thumb (for every implementation)

Keep these in mind when building each plugin:
- **Single-file JS bundles:** Every plugin starts with `// @description`, `// @version`, `// @author`, `// @platform desktop`, `// @permissions ...` headers and installs straight from **Settings → Sunbird**.
- **No browser globals:** QuickJS has no `setTimeout`/`setInterval` (use `await phoenix.sleep(ms)`), no `atob`/`btoa`, no `URL`/`URLSearchParams`, no DOM.
- **`phoenix.fetch` responses are synchronous:** `res.ok`, `res.status`, `res.text()`, `res.json()` are synchronous methods (not Promises).
- **`cache.sqlite` schema:** Every table uses `(k TEXT PRIMARY KEY NOT NULL, v BLOB NOT NULL) WITHOUT ROWID`. Always cast `SELECT CAST(v AS TEXT) AS v` (or `json_extract(CAST(v AS TEXT), '$.field')`). Snowflakes in keys are zero-padded to 20 digits (`pad20(id)`).
  - `meta`: `k = 'me'` (current user JSON), `k = 'selected'` (current channel/guild).
  - `users`: `k = pad20(userId)`
  - `guilds`: `k = pad20(guildId)`
  - `channels`: `k = pad20(guildIdOr0) + ':' + pad20(channelId)`
  - `messages`: `k = pad20(channelId) + ':' + pad20(messageId)`
  - `relationships`: `v` holds `{ user_id, type, nickname }` (`type === 2` is blocked).
- **Minimal permissions:** Declare only what is needed (`gateway`, `discord-read`, `discord-write`, `http`, `messages`, `hooks`). Discord CDN images (`cdn.discordapp.com`) do **not** require `http`.
- **Clean unload:** Always undo timers (`alive = false`), panels, actions, commands, and hooks in `phoenix.onUnload(...)`.
- **Verification:** Run `node --check <plugin>.js` and a mock-`phoenix` behavioral test before loading into Phoenix.
