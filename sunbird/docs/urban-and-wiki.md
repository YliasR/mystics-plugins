# UrbanDictionary & Wikisearch

- **Origin:** Vencord `UrbanDictionary` & `Wikisearch`
- **Target files:**
  - `plugins/urbanDictionary/sunbird/urban-dictionary.js`
  - `plugins/wikisearch/sunbird/wikisearch.js`
- **Viability:** 100%
- **Permissions:** `http` *(+ `messages` if using `messages.addLocal` embeds)*

---

## 1. UrbanDictionary (`/urban <term>`)
- **API:** `GET https://api.urbandictionary.com/v0/define?term=<encoded>` (free, no API key).
- **Formatting:**
  - Strip `[brackets]` around cross-linked words in `definition` and `example`.
  - Show top definition, example, author, and `👍 thumbs_up / 👎 thumbs_down` + permalink.
- **Display options (setting `outputMode`):**
  - `"local"` (default): `ctx.reply(...)` or `phoenix.messages.addLocal(ctx.channelId, "", { author: "Urban Dictionary", embeds: [...] })` — visible only to you.
  - `"sheet"`: `phoenix.ui.showSheet({ title, text, options: ["Send to chat", "Copy", "Open in browser", "Close"] })`.
  - `"send"`: returns formatted text directly to the channel.

## 2. Wikisearch (`/wiki <query>`)
- **API:** Wikipedia REST summary + OpenSearch fallback (free, no API key):
  - `GET https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encoded}` (Send a polite `User-Agent` header per Wikimedia policy!)
  - If 404, query `GET https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encoded}&limit=1&format=json` and fetch the top hit's summary.
- **Formatting:**
  - Title, short description, extract paragraph, thumbnail image (in local embed), and full article URL.
- **Display options:** same `"local"` / `"sheet"` / `"send"` setting + configurable `language` (default `"en"`, e.g. `"nl"` supported too!).

## QuickJS Note
No `encodeURIComponent`? QuickJS **does** include standard ES `encodeURIComponent`, so query encoding works natively. Remember `res.json()` is synchronous.

## Implementation Checklist
- [ ] `urban-dictionary.js`: `/urban` command, bracket cleaner, local embed / sheet / send output modes.
- [ ] `wikisearch.js`: `/wiki` command, summary + OpenSearch fallback, configurable Wikipedia language, polite `User-Agent`.
- [ ] Clean `onUnload` for both.
