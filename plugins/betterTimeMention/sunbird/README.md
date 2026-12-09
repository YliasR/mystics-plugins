# BetterTimeMention for Sunbird (Discord Phoenix)

Port of Equicord's `BetterTimeMention` (`src/equicordplugins/betterTimeMention`) for [Sunbird](https://github.com/sunbird-tools/sunbird) on Desktop Phoenix.

## Install
Open Discord Phoenix → **Settings → Sunbird** → install from file → pick `better-time-mention.js`.

## Supported Syntax
Write `@time ...` anywhere in an outgoing message (outside inline `` `...` `` and fenced ```` ```...``` ```` code blocks) to convert it into a Discord `<t:UNIX:style>` timestamp before sending:

- **Relative durations:**
  - `@time 24m`, `@time 1h 30m`, `@time 1h30m`, `@time 2 hours`, `@time 3d 4h`, `@time 45s`, `@time 1w`
  - Past times: `@time -15m`, `@time 2h ago`, `@time 1h 30m ago`
- **Clock times & timezones:**
  - Local time: `@time 15:00`, `@time 3:30pm`, `@time 0300`
  - Fixed offsets & abbreviations: `@time UTC 02:45`, `@time 0300 GMT+2`, `@time 14:30 CET`, `@time 9am EST`, `@time 14:30 UTC-5:30`
  - IANA timezones (when `Intl.DateTimeFormat` timezone data is available in the runtime): `@time Europe/Berlin 15:00`, `@time 15:00 America/New_York`
- **Optional Discord format flag suffix:**
  - `:t` (short time), `:T` (long time), `:d` (short date), `:D` (long date), `:f` (short date/time), `:F` (long date/time), `:R` (relative)
  - Example: `@time 24m:R` → `<t:1765229900:R>`, `@time 15:00:F` → `<t:...:F>`

## Slash Command
- `/time <expr>` — parses the expression and sends the `<t:UNIX:style>` timestamp to the current channel.
- `/time preview <expr>` — previews the resulting timestamp locally without sending.

## Settings
- **Default duration style** (`R` / `t` / `f`, default `R`): Default format flag for relative durations.
- **Default clock style** (`t` / `f` / `R`, default `t`): Default format flag for clock times.
- **Roll past times to tomorrow** (default on): Rolls already-passed clock times forward by one day.
- **Trigger prefix** (default `@time`): Prefix used to trigger timestamp conversion in outgoing messages.

## Permissions
- `messages` — required for `phoenix.messages.onSend` outgoing message rewriting.

## License & Attribution
Licensed under `GPL-3.0-or-later`. Ported from Equicord's `BetterTimeMention` plugin (`src/equicordplugins/betterTimeMention`).
