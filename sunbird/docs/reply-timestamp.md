# ReplyTimestamp

- **Origin:** Vencord `ReplyTimestamp`
- **Target file:** `plugins/replyTimestamp/sunbird/reply-timestamp.js`
- **Viability:** 100%
- **Permissions:** none (reads `ctx.message.message_reference` / `referenced_message` directly)

---

## Goal
Show the timestamp of the replied-to message on replies, computed directly from its Discord snowflake ID (so it works even if the replied-to message is deleted or uncached!).

## How Snowflake Timestamps Work
Discord epoch = `1420070400000` (2015-01-01T00:00:00Z):
```js
const DISCORD_EPOCH = 1420070400000n;
function snowflakeToDate(id) {
    return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
}
```

## Sunbird Implementation
- Register `phoenix.ui.addMessageAccessory({ placement: "header", render(ctx) { ... } })` (or `"content"` — on Desktop Phoenix, `"header"` draws under/near the message; verify exact visual placement and make `"header"` vs `"content"` a setting!).
- Check `const refId = ctx.message?.referenced_message?.id || ctx.message?.message_reference?.message_id;`.
- If `!refId` (not a reply), return `null`.
- Format `snowflakeToDate(refId)`:
  - Same day: `↪ 14:32`
  - Yesterday: `↪ Yesterday 14:32`
  - Same year: `↪ 12 Nov 14:32`
  - Older: `↪ 12 Nov 2024`
  - Optional relative format (`↪ 3h ago`) via setting.
- Return `{ text: formatted, color: 0xFF949BA4 }` (subtle muted color).

## Settings
- `format` (`select`: `"smart"`, `"short24"`, `"short12"`, `"full"`, default `"smart"`)
- `placement` (`select`: `"header"`, `"content"`, default `"header"`)

## Implementation Checklist
- [ ] Snowflake → Date helper using `BigInt`.
- [ ] Clean formatter supporting 24h/12h and relative dates.
- [ ] `phoenix.ui.addMessageAccessory` registration + `onUnload` cleanup.
