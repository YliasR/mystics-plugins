# ReactionNotifier for Sunbird (Discord Phoenix)

Port of `ReactionNotifier` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `reaction-notifier.js`.

## What works
- In-app bottom-right desktop banners showing who reacted, which emoji (or super reaction), `#channel · Server` / DM, message preview, and the reactor's avatar.
- Merges multiple reactions on the same message into one banner and updates/removes on `MESSAGE_REACTION_REMOVE`.
- Clicking **Open** on a banner jumps straight to the message (`discord://-/channels/...`).
- Filters: `Unless I'm looking at that channel` (reads Phoenix's `meta.selected` row), `Ignore muted servers/channels`, `DMs only`, and blocked users.
- `/clearreactions` slash command (or the **Clear active banners** button in plugin settings) to dismiss all sticky banners at once.

## Differences from the Vencord version (Sunbird runtime limits)
- **No window-focus detection:** Sunbird does not expose OS focus state, so timers cannot pause while Discord is in the background. `Banner duration` defaults to `0` (sticky until clicked or dismissed) for that reason.
- **Plain-text custom emojis:** Desktop banner bodies are text-only, so custom emojis render as `:name:` instead of inline images.
- **Fixed position:** Sunbird's native banners always appear in the bottom-right corner (up to 3 visible at once, older ones queued).
