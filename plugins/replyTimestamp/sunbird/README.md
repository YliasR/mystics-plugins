# ReplyTimestamp for Sunbird (Discord Phoenix)

Port of Vencord's `ReplyTimestamp` for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `reply-timestamp.js`.

## How it works
Adds a muted `↪ <time>` label to every reply showing when the replied-to message was sent (`phoenix.ui.addMessageAccessory`).

The time is decoded from the referenced message's snowflake ID (`(id >> 22) + 1420070400000`), so it works even when the original message is deleted or not cached. Forwards and system messages that carry a message reference (pins, thread starters) are skipped.

## Settings
| Setting | Default | Options |
|---|---|---|
| **Format** | Smart, 24h | `Smart, 24h` (`14:32` · `Yesterday 14:32` · `12 Nov 14:32` · `12 Nov 2024`), `Smart, 12h`, `Short date, 24h` (`12/11/2024 14:32`), `Short date, 12h` (`12/11/2024 2:32 PM`), `Full` (`Tuesday, 12 November 2024 14:32`), `Relative` (`3h ago`) |
| **Placement** | Header | `Header` (after the reply's own timestamp) or `Under the message content` |

## Permissions
None. The plugin only reads `message_reference` / `referenced_message` from the message Phoenix passes to the accessory.

## Limitations
- In **Relative** mode, labels are redrawn once a minute; other formats are not redrawn at midnight, so "today" / "Yesterday" labels refresh the next time a message is drawn again.
- Times use the system time zone of the Phoenix process.

## License
GPL-3.0-or-later. Based on Vencord's `ReplyTimestamp` (Vencord contributors, GPL-3.0-or-later).
