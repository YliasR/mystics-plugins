# ActivityToggles (Game + Spotify Activity)

- **Origin:** Vencord `GameActivityToggle` + right-click **"Share Spotify Activity"** menu (from Mystic's screenshot)
- **Target file:** `plugins/activityToggles/sunbird/activity-toggles.js`
- **Viability:** 95%
- **Permissions:** `gateway discord-read discord-write`

---

## Context
Sunbird already bundles `game-activity-toggle` (a single gamepad button next to Mute that toggles `status.show_current_game`), **but it does not toggle Spotify activity sharing**.

In Vencord (shown in Mystic's screenshot), the gamepad icon sits next to Mute in the account row and lets you toggle **both** Game Rich Presence and **Share Spotify Activity**.

## How Discord Stores Both Toggles
1. **Game Activity (`show_current_game`):**
   - Read via `phoenix.discord.command("get_settings", {})` → `show_current_game`.
   - Toggle via `phoenix.discord.command("set_setting", { key: "status.show_current_game", value: !shown })` (exact same call Sunbird's bundled `game-activity-toggle` uses!).
2. **Spotify Activity (`show_activity` on your Spotify connection):**
   - Read connections via `phoenix.discord.get("/users/@me/connections")` → find entry where `type === "spotify"` → read `id` and `show_activity`.
   - Toggle via `phoenix.discord.patch("/users/@me/connections/spotify/" + spotifyId, { show_activity: !shown })`.
   - *(Also listen to `phoenix.gateway.userConnectionsUpdate` if present to stay in sync if changed in Discord Settings.)*

## UI Options in Sunbird
Sunbird's `addAccountButton` does not expose a right-click context menu yet (though PR `#520` is adding button context menus for header/composer), so there are two clean UX modes (configurable via setting):

1. **Two dedicated buttons in the account row (`phoenix.ui.addAccountButton`):**
   - **Gamepad icon** (toggles Game Activity; slashed/red tint when hidden)
   - **Spotify icon** (toggles Share Spotify Activity; slashed/red tint when hidden)
   - *(If you keep Sunbird's bundled `game-activity-toggle` enabled, you can disable the Game button here and only show the Spotify button!)*
2. **Single combined button (`mode: "picker"`):**
   - One gamepad button in the account row; clicking opens `phoenix.ui.choose(...)` with:
     - `Game Activity: ON / OFF`
     - `Spotify Activity: ON / OFF`

## Settings
- `mode` (`select`: `"twoButtons"`, `"spotifyOnly"`, `"picker"`, default `"twoButtons"`)
- `showToasts` (`switch`, default `true`): brief confirmation toast when toggling.

## Implementation Checklist
- [ ] Read `show_current_game` via `discord.command("get_settings")` and Spotify `show_activity` via `GET /users/@me/connections`.
- [ ] Crisp inline SVGs (gamepad + Spotify icon, plus slashed danger-tinted state when off).
- [ ] Toggle handlers with in-flight lock so double-clicks can't race.
- [ ] Sync state on `READY`, `USER_SETTINGS_PROTO_UPDATE`, and `USER_CONNECTIONS_UPDATE`.
- [ ] Clean button removal in `phoenix.onUnload`.
