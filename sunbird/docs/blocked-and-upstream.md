# Blocked, Upstream-Tracked, and Low-Priority Vencord Plugins

Complete accounting of the remaining enabled plugins from `%APPDATA%\Vencord\settings\settings.json` so nothing is forgotten or duplicated.

---

## 1. Tracked in Active Upstream Sunbird PRs (wait / test PR instead of rewriting)

| Vencord Plugin | Sunbird PR | Status / Notes |
|---|---|---|
| **PinDMs** | `sunbird-tools/sunbird#491` | Draft/conflicting PR adding `setDmListSections` + `dm-folders` (Linux x86-64 only for now, absent on Windows/macOS). Interim [pin-dms.js](../../plugins/pinDMs/sunbird/README.md) is implemented with Vencord category import/export, Home-rail drawer, `/pins`, `📌` markers, and automatic `setDmListSections` support once Windows support lands. |
| **UserMessagesPronouns** | `#428` & `#513` | Shows pronouns next to names from cached profiles. |
| **ShowHiddenChannels** | `#408` | Native hidden-channels support in Phoenix. |
| **USRBG** | `#375` | Custom profile banners from USRBG. |
| **FakeProfileThemes** | `#372` | Profile theme color decoding/encoding. |
| **FavoriteGifSearch** | `#163` | GIF picker hooks (`setGifFavoritesSearch`). |

---

## 2. Blocked in Sunbird Plugin Sandbox (needs a native Rust PR to `sunbird-tools/sunbird`)

### VolumeBooster (>200% per-user voice gain)
- **Why blocked:** Sunbird has no voice-mixer / per-user audio gain API yet (PR `#239` is only UI notification sound volume).
- **What's needed:** A small Rust hook in `sunbird-tools/sunbird` raising Phoenix's per-user volume slider cap and verifying Phoenix's native voice engine accepts gain `> 2.0`.
- **Short-term workaround:** Equalizer APO / VoiceMeeter (global boost, not per-user).

### Hideaway (Mystic's custom passcode server/DM hider)
- **Why blocked:** Sunbird cannot hide arbitrary server-rail icons or DM list rows in GPUI yet, nor intercept right-clicks on the Discover button or navigation redirects.
- **Watch:** Sunbird PRs `#491` (DM list sections), `#406` (channel sidebar rows), and `#66` (server rail hooks) are actively opening up those surfaces — revisit once those land!

### IrcColors
- **Why blocked:** `addMessageHeaderDecoration` / `addMemberDecoration` only append text/icons *after* the username; Sunbird cannot recolor the username text itself (only whole-message `tint` under content).

### MaskedLinkPaste
- **Why blocked:** Sunbird exposes `messages.onSend` and `ui.insert-composer`, but no composer clipboard-paste event or selection-range read hook.

### OpenInApp (`spotify://`, `steam://`, `epic://`, `tidal://`, `itunes://`)
- **Why blocked:** `phoenix.ui.openUrl` strictly allows only `http://`, `https://`, and `discord://` schemes (enforced in `permissions.rs`).
- **Possible workaround:** Only doable via a Sunbird PR widening `openUrl` to allowlisted schemes, OR a local relay endpoint that launches allowlisted URI schemes via `ShellExecuteW`.

### CharacterCounter
- **Why blocked on desktop:** Sunbird does not expose live composer text changes on Desktop Phoenix yet (PR `#513` explicitly restricted `character-counter` to `platform: "mobile"`).

---

## 3. Verify Native Phoenix Behavior First (likely drop or tiny 1-liner)

Check on live Phoenix before writing a plugin:
- **FriendsSince** — check if Phoenix already displays "Friends since …" on user profiles; if not, trivial 40-line `addProfileTab` calling `GET /users/{id}/profile`.
- **PauseInvitesForever** — check if Phoenix already allows indefinite invite pause; if not, a simple `/pauseinvites` command calling `PUT /guilds/{id}/incident-actions`.
- **ImageZoom / UnlockedAvatarZoom** — Phoenix has a native media viewer (and Sunbird's `view-icons` unlocks copying/saving avatars); lens zoom isn't possible in JS.
- **ShikiCodeblocks** — Phoenix renders native code highlighting in GPUI; custom Shiki themes aren't injectable from JS.
- **FullSearchContext** — check if Phoenix's search results already share the full message context menu.
- **FavoriteEmojiFirst** — emoji picker ordering is native GPUI, not exposed to plugins.
- **ExpressionManager** — picker recents/edit hooks aren't exposed on desktop.

---

## 4. Cut / Web-Only (not needed on Phoenix)

- **Web/Electron-only fixes:** `FixDiscordCss`, `FixImagesQuality`, `FixYoutubeEmbeds`, `BetterYouTubeEmbeds`, `FixSpotifyEmbeds`, `NoTypingAnimation`, `WebKeybinds`, `WebScreenShareFixes`, `WebContextMenus`, `YoutubeAdblock`, `Experiments`, `MoreCommands`, `MoreKaomoji`.
- **Vencord internals:** all `*API` plugins, `Settings`, `SupportHelper`, `CrashHandler`, `ConcatenatedComponentExtractor`.
- **Low-priority / cosmetic cuts:** `Decor` (third-party avatar decoration catalog — needs native GPUI avatar overlay hook), `petpet` (GIF generation in QuickJS without Canvas), `GreetStickerPicker`, `FullUserInChatbox`, `SuperReactionTweaks`, `NoSystemBadge`.
