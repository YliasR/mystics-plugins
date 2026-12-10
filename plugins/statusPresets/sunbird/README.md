# StatusPresets for Sunbird

Install `status-presets.js` in Settings → Sunbird. Requires gateway, discord-read and discord-write.

By default, adds an icon button inside the account bar next to Mute (`phoenix.ui.addAccountButton`) that opens the preset picker. In settings, **Placement** can be changed to **Inside account bar (next to Mute)**, **Above account bar (stacked row)** (`phoenix.ui.addUserPanel`, showing your current custom status with **Choose preset** and **Clear status** buttons and falling back to `addAccountButton` if unavailable or throwing), **In message composer bar (next to Emoji)** (`phoenix.ui.addComposerButton`, useful on newer Discord Canary builds where Sunbird's user-panel hook is unavailable), or **Hidden (use /status or settings)**. **Manage presets** opens the picker directly from settings, and `/status` manages presets from chat. The picker can save the current status, clear it, or delete presets.

- `/status save Work | Concentrating | 🦊 | 1h`
- `/status use Work`
- `/status delete Work`
- `/status clear`
- `/status list`

Saving an existing name updates it. Emoji accepts Unicode or `<:name:id>` custom emoji. Expiry accepts NEVER (default), TODAY (next local midnight), 30m, 1h, 4h, or a positive integer duration in milliseconds. Expiry starts when applied. Saved current statuses default to NEVER.

The plugin discovers `set_setting` through `hello`, then tries `status.custom_status`. If unsupported, it PATCHes a pure JavaScript Base64 protobuf partial update: PreloadedUserSettings field 11, custom_status field 2; text 1, emoji_id 2, emoji_name 3, expires_at_ms 4. Only that nested field is sent; Discord's settings-proto endpoint merges partial updates. Empty custom_status clears it. Existing unrelated settings are not serialized or replaced. Native command and partial-update behavior still require verification on a live Phoenix build. No live Phoenix instance was available during implementation.

Current status is read from READY user_settings, own PRESENCE_UPDATE activities, or get_settings. Saving current status requires one of these sources to expose it. The picker uses the status text as its preset name; use the save command for a different name.

GPL-3.0-or-later. Inspired by Equicord StatusPresets and attributed to Equicord contributors.
