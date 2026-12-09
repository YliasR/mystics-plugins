# MessageLinkEmbeds

- **Origin:** Vencord `MessageLinkEmbeds`
- **Target file:** `plugins/messageLinkEmbeds/sunbird/message-link-embeds.js`
- **Viability:** 85%
- **Permissions:** `gateway discord-read` *(add `rewrite` if injecting rich native embeds directly into `messageCreate`)*

---

## Goal
When someone posts a Discord message link (`https://discord.com/channels/{guildId|@me}/{channelId}/{messageId}`), render a quote preview showing the linked message's author, content, channel/server, and timestamp.

## Two Rendering Approaches in Sunbird

### Option A — Native Discord Embed Injection (`rewrite` on `MESSAGE_CREATE`)
- Intercept incoming `messageCreate` (or enqueue a local `messageUpdate` after fetching):
  - Parse Discord message links in `message.content`.
  - Check local `cache.sqlite` `messages` table first (**zero API traffic** when cached!).
  - If not cached, fetch via `phoenix.discord.get("/channels/" + channelId + "/messages?around=" + messageId + "&limit=1")` (with strict rate/concurrency cap: max 2 in-flight, max 3 links per message, bounded LRU cache of 300 messages).
  - Call `phoenix.messages.updateLocal` (or `enqueue` `MESSAGE_UPDATE`) adding a clean synthetic `Embed` (`author`, `description`, `footer` with `#channel · Server`, `timestamp`, image thumbnail if attachment was an image).
- **Pros:** Looks like a genuine Discord quote embed with avatar + image preview!

### Option B — Text Accessory Fallback (`addMessageAccessory`)
- Simpler, zero gateway rewrites: shows `↪ Author (#channel): "snippet…"` under the message via `addMessageAccessory`, refreshing via `handle.update(messageId)` once fetched.
- **Best design:** Start with Option B or support Option A behind a toggle after verifying `messages.updateLocal` on your Phoenix build!

## Safety & Privacy Guards
- Never fetch more than 3 links per message.
- Never fetch links for blacklisted servers/channels (`listMode`: `"blacklist"` / `"whitelist"`, matching your Vencord setting).
- Skip links inside code blocks or `<angle brackets>` (suppressed embeds).
- Ignore 403/404 responses and cache misses for 10 minutes so inaccessible channels are never re-queried.

## Settings
- `maxLinksPerMessage` (`number`, default `3`)
- `fetchUncached` (`switch`, default `true`): turn off to only preview locally cached messages.
- `listMode` (`select`: `"blacklist"`, `"whitelist"`, default `"blacklist"`)
- `idList` (`text`, multiline): server/channel IDs.

## Implementation Checklist
- [ ] Message link regex (handles `discord.com`, `ptb.discord.com`, `canary.discord.com`, `discordapp.com`; skips `<...>` and code blocks).
- [ ] Local `cache.sqlite` lookup + rate-limited `phoenix.discord.get` with bounded LRU cache (including negative cache).
- [ ] Render via `messages.updateLocal` synthetic embed (verify on live Phoenix; fallback to `addMessageAccessory`).
- [ ] Blacklist/whitelist filter + `onUnload` cleanup.
