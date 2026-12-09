# MutualGroupDMs

- **Origin:** Vencord `MutualGroupDMs`
- **Target file:** `plugins/mutualGroupDMs/sunbird/mutual-group-dms.js`
- **Viability:** 95%
- **Permissions:** `gateway`

---

## Goal
Show every **Group DM** you share with a user right from their profile tab/page, with a click-to-open button for each group DM.

## Data Flow (Zero Extra API Calls!)
All private channels (including Group DMs, `type === 3`) are already stored locally in Phoenix's `cache.sqlite` `channels` table:
1. Query `phoenix.stores.sql`:
   ```sql
   SELECT k, CAST(v AS TEXT) AS v
   FROM channels
   WHERE json_extract(CAST(v AS TEXT), '$.type') = 3
   ```
2. Filter Group DMs whose `recipient_ids` (or `recipients[].id`) include `ctx.userId`.
3. Resolve each group's name (custom `name`, else comma-joined recipient display names from `users` table), member count, and group icon (`https://cdn.discordapp.com/channel-icons/{id}/{icon}.png?size=80`).

## UI
- Register `phoenix.ui.addProfileTab({ title: "Mutual Group DMs", async render(ctx) { ... } })`:
  - Returns one `ProfileBlock` (`type: "entry"`) per shared Group DM:
    - `avatar`: group icon URL (if any)
    - `title`: group name
    - `subtitle`: `{N} members`
    - `text`: member list snippet
    - `actions`: `[{ label: "Open Group DM", onPress: () => phoenix.ui.openUrl("discord://-/channels/@me/" + channelId) }]`
  - If none found, returns a clean `{ type: "text", text: "No mutual group DMs." }`.
- Also works cleanly on Desktop Phoenix where profile tabs open as a native page from the message menu!

## Implementation Checklist
- [ ] `cache.sqlite` Group DM + recipient name query.
- [ ] `addProfileTab` renderer with Open Group DM button (`discord://-/channels/@me/{id}`).
- [ ] Clean unload.
