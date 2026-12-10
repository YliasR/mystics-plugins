# ActivityToggles for Sunbird (Discord Phoenix)

Port of Vencord's `GameActivityToggle` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix, extended with a **Share Spotify Activity** toggle.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `activity-toggles.js`.

## How it works
By default, adds icon buttons inside the account row next to Mute (`phoenix.ui.addAccountButton`), where a hidden activity shows a slashed icon tinted red. You can also switch **Placement** in settings to:
- **Above account bar (stacked row)** (`phoenix.ui.addUserPanel`), which keeps the account bar uncrowded and automatically falls back to `addAccountButton` if `addUserPanel` is unavailable or throws.
- **In message composer bar (next to Emoji)** (`phoenix.ui.addComposerButton`), which uses an independent chat-bar hook if a newer Discord Canary build breaks Sunbird's user-panel hook (`addUserPanel` and `addAccountButton` share the same user-panel render hook).

You can also use the **Toggle activities now** button in plugin settings to open the picker directly even if bar hooks are unavailable.

| Toggle | Read | Write |
|---|---|---|
| **Game Activity** | `phoenix.discord.command("get_settings")` → `show_current_game` | `command("set_setting", { key: "status.show_current_game", value })` |
| **Spotify Activity** | `GET /users/@me/connections` → the `spotify` entry's `show_activity` | `PATCH /users/@me/connections/spotify/<id>` with `{ show_activity }` |

- Each toggle has an in-flight lock, so double-clicks cannot send overlapping writes, and reads that started before a write are discarded.
- State re-syncs on `READY`, `USER_SETTINGS_PROTO_UPDATE` (game) and `USER_CONNECTIONS_UPDATE` (Spotify), so changes made in Discord's own settings show up on the buttons.
- With no Spotify account connected, the Spotify button says so and does nothing.

## Settings
| Setting | Default | Description |
|---|---|---|
| **Placement** | Inside account bar (next to Mute) | `Inside account bar (next to Mute)` (`phoenix.ui.addAccountButton`), `Above account bar (stacked row)` (`phoenix.ui.addUserPanel`, falls back to account bar on error), or `In message composer bar (next to Emoji)` (`phoenix.ui.addComposerButton`, independent of the user-panel hook on newer Canary builds). |
| **Buttons** | Game + Spotify buttons | `Game + Spotify buttons`, `Spotify button only` (pair with Sunbird's bundled `game-activity-toggle`), or `One button with a picker` (opens a menu with `Game Activity: ON/OFF` and `Spotify Activity: ON/OFF`). Works in all placements. |
| **Confirmation toasts** | On | Short toast after a successful toggle. Errors are always shown. |
| **Toggle activities now** | — | Button that opens the activity picker directly from settings. |

## Permissions
`gateway` (sync events), `discord-read` (connections, `get_settings`), `discord-write` (`set_setting`, connection `PATCH`).

## Limitations
- `addAccountButton` has no right-click menu yet, which is why the picker mode exists.
- If you keep Sunbird's bundled `game-activity-toggle` enabled, use **Spotify button only** to avoid two gamepad buttons.
- `phoenix.discord.*` rejects until Phoenix has made its own first API request; the plugin retries for ~30 s after loading and also resyncs on the events above.

## License
GPL-3.0-or-later. Based on Vencord's `GameActivityToggle` (Vencord contributors, GPL-3.0-or-later).
