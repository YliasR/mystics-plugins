# MessageLinkEmbeds for Sunbird (Discord Phoenix)

Port of Vencord's `MessageLinkEmbeds` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `message-link-embeds.js`.

## How it works
When a message contains a link to another Discord message (`https://discord.com/channels/{guildId|@me}/{channelId}/{messageId}`), a preview of the linked message is shown: author, text, channel/server and time.

- **Hosts:** `discord.com`, `ptb.discord.com`, `canary.discord.com` and `discordapp.com` (plus `www.`).
- **Skipped:** links inside fenced (```` ``` ````) or inline (`` ` ``) code, links wrapped in `<...>` (suppressed embeds), and links pointing at the message itself. Duplicate links in one message are previewed once.
- **Lookup order:**
  1. In-memory LRU cache (300 linked messages).
  2. Phoenix's local `cache.sqlite` (`messages`, `channels`, `guilds`, `users`; zero API traffic).
  3. `GET /channels/{channelId}/messages?around={messageId}&limit=1` through `phoenix.discord`, only when **Fetch uncached messages** is on.
- **Rate limiting:** at most 2 API requests in flight across all messages, at most 3 links per message, and identical lookups are shared.
- **Negative cache:** `403`, `404` and "message not found" results are remembered for 10 minutes, other errors (5xx, network) for 1 minute, so inaccessible channels are not re-queried.

### Preview styles
| Style | What it does |
|---|---|
| **Text line** (default) | Draws `↪ Author (#channel): "snippet…"` under the message with `addMessageAccessory`, refreshed per message with `update(messageId)` once the lookup finishes. |
| **Embed (experimental)** | Adds a synthetic rich embed (author + avatar, text, `#channel · Server` footer, timestamp, image thumbnail) to the message locally. When every link is already cached it is injected straight into `MESSAGE_CREATE`; otherwise it is applied with `phoenix.messages.updateLocal`, then a local `MESSAGE_UPDATE` (`phoenix.enqueue`) if that is refused. When neither path is accepted, the text line is shown instead. Later `MESSAGE_UPDATE`s from Discord (e.g. link unfurls) keep the embed; editing the message re-evaluates its links. |

Nothing is ever sent to Discord: embeds exist only in this client. Switching back to the text line, or unloading the plugin, removes the synthetic embeds again.

## Settings
| Setting | Default | Description |
|---|---|---|
| **Preview style** | Text line | `Text line under the message` or `Embed (experimental)`. |
| **Max links per message** | `3` | `0` disables previews; values above `3` are capped at `3`. |
| **Fetch uncached messages** | On | Off = only preview messages already in Phoenix's local cache. |
| **List mode** | Blacklist | `Blacklist`: never preview when an ID matches. `Whitelist`: only preview when an ID matches. |
| **Server / channel / user IDs** | *(empty)* | IDs separated by spaces, commas or new lines. Matched against the server, channel and author of the message holding the link, and the server and channel the link points to. |
| **Clear preview cache** | — | Forgets cached previews and failed lookups. |

## Permissions
- `gateway` — `messageCreate` / `messageUpdate` / `messageDelete` listeners, `cache.sqlite` reads (`phoenix.stores.sql`), and (implied `rewrite`) the `MESSAGE_CREATE` / `MESSAGE_UPDATE` hooks and `enqueue` used by the embed style.
- `discord-read` — `phoenix.discord.get` for uncached linked messages.
- `messages` — `phoenix.messages.updateLocal` for the embed style.

## Limitations
- The embed style is experimental: whether `messages.updateLocal` accepts non-local messages depends on the Phoenix build, which is why the `enqueue` and text-line fallbacks exist. Older messages loaded from history only get an embed after they are drawn and looked up.
- The server of the message holding the link is only known for messages seen on the gateway (or that carry `guild_id`), so list matching on it may miss older history messages; the target server/channel and author always match.
- User accounts cannot fetch a single message directly, so uncached lookups use `around=…&limit=1`, which needs read-history access to the linked channel.

## License
GPL-3.0-or-later. Based on Vencord's `MessageLinkEmbeds` (Vencord contributors, GPL-3.0-or-later).
