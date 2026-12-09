# StatusPresets

- **Origin:** Equicord `StatusPresets` (`src/equicordplugins/statusPresets`)
- **Target file:** `plugins/statusPresets/sunbird/status-presets.js`
- **Viability:** 85%
- **Permissions:** `discord-read discord-write` *(and `gateway` if reading current custom status from `READY`)*

---

## What It Is
Confirmed from Equicord's source: **yes, it is for custom text statuses!** It saves reusable custom status presets (`text`, optional `emoji`, optional `clearAfter` duration like 30m / 1h / 4h / Today / Never) so you can swap between saved custom statuses in one click.

## How It Works in Sunbird
1. **Preset data model (persisted in `phoenix.storage` under `"presets"`):**
   ```json
   [
     {
       "id": "preset_1",
       "label": "Matching w/ bf",
       "text": "matching status text",
       "emojiName": "🦊",
       "emojiId": null,
       "clearAfter": "NEVER"
     }
   ]
   ```
   `clearAfter` options: `"NEVER"`, `"TODAY"` (next local midnight), or duration in ms (`30m`, `1h`, `4h`).
2. **Applying a custom status in Phoenix:**
   - **First verify on live Phoenix** via DevTools console (`phoenix.discord.command("hello")`): check if `libdiscord` exposes a named command for setting custom status (e.g. `set_custom_status` or `set_setting` with `status.custom_status`), which is the cleanest native path because `libdiscord` handles the protobuf encoding for `/users/@me/settings-proto/1` automatically!
   - **Fallback (if `set_setting` doesn't cover `custom_status`):** Observe Phoenix's own `PATCH /users/@me/settings-proto/1` payload (or encode the minimal `PreloadedUserSettings` protobuf wire bytes for field `11.custom_status` in ~40 lines of pure JS — `text`, `emoji_id`, `emoji_name`, `expires_at_ms` are simple length-delimited/varint protobuf fields!).
3. **UI for switching & managing presets:**
   - **Account-bar button (`phoenix.ui.addAccountButton`):** Opens a `phoenix.ui.choose(...)` picker listing all saved presets + **"Save current status as preset"** + **"Clear status"**.
   - **Slash command `/status`:**
     - `/status` → opens the preset picker (or lists presets locally)
     - `/status save <name> | <text> | [emoji]` → saves a new preset
     - `/status use <name>` → applies a preset immediately
     - `/status delete <name>` → deletes a preset
     - `/status clear` → clears custom status
   - **Settings page:** Button to open preset manager (`openPage` or `choose`), plus option to toggle the account-bar button on/off.

## Prerequisite Verification (10-second live check on Phoenix)
Before coding the apply path, run once in Sunbird's console (`Ctrl+Shift+I`):
```js
await phoenix.discord.command("hello")
```
Look for `set_setting` / `set_custom_status` / `custom_status` in the command list so we use Phoenix's native command if available instead of hand-encoding protobuf.

## Implementation Checklist
- [ ] Verify exact `libdiscord` command for setting `custom_status` (fallback: minimal pure-JS protobuf encoder for `PreloadedUserSettings`).
- [ ] Preset CRUD persisted in `phoenix.storage`.
- [ ] `addAccountButton` quick picker (`phoenix.ui.choose`).
- [ ] `/status` slash command (`save`, `use`, `delete`, `clear`, `list`).
- [ ] Expiry calculation (`TODAY` → local midnight, fixed durations, `NEVER`).
