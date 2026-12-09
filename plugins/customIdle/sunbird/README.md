# CustomIdle for Sunbird (Discord Phoenix)

Port of `CustomIdle` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `custom-idle.js`.

## How it works
Hooks outgoing gateway opcode `3` (`PRESENCE_UPDATE`) frames via `phoenix.gateway.onSend(3, ...)` (`hooks` permission):
- **`Idle timeout = 0` (default, never auto-idle):** Drops automatic 10-minute idle flips completely, while rewriting activity-carrying presence updates (e.g. Spotify or game changes) to keep your active status (`online`).
- **`Keep manual Idle` (default on):** Lets manual Idle picks from your status menu pass through untouched.
- **`Idle timeout > 10` (delay mode):** Suppresses auto-idle for `(timeout - 10)` extra minutes and resets the timer when you send a message, type, or touch voice.

## Limitations (Sunbird runtime)
- **Timeouts under 10 minutes** aren't possible yet because Sunbird does not expose OS idle time or a `gateway.send` primitive to synthesize brand-new op 3 frames.
- In **delay mode (`> 10` min)**, after the extra window elapses, Idle applies on the next op 3 refresh Phoenix sends (such as a presence/activity update); `0` (never auto-idle) is 100% reliable.
