# BetterTimeMention

- **Origin:** Equicord `BetterTimeMention` (`src/equicordplugins/betterTimeMention`)
- **Target file:** `plugins/betterTimeMention/sunbird/better-time-mention.js`
- **Viability:** 100%
- **Permissions:** `messages`

---

## Goal
Rewrite human-friendly `@time ...` expressions in outgoing messages into Discord's native `<t:UNIX:style>` timestamps before the message is sent.

## Supported Syntax (parity with Equicord)
1. **Relative durations (from now):**
   - `@time 24m`, `@time 1h 30m`, `@time 2 hours`, `@time 3d 4h`, `@time 45s`, `@time 1w`
   - Optional `-` / `ago` for past times (`@time -15m`, `@time 2h ago`)
2. **Clock times & timezones:**
   - `@time 15:00`, `@time 3:30pm`, `@time 0300` (local time; rolls to tomorrow if already passed unless disabled)
   - `@time UTC 02:45`, `@time 0300 GMT+2`, `@time 14:30 CET`, `@time 9am EST`
   - `@time Europe/Berlin 15:00` (IANA timezone via `Intl.DateTimeFormat` — verify QuickJS `Intl` support; include a clean fallback table for common abbreviations + UTC/GMT offsets!)
3. **Optional Discord format flag suffix:**
   - Append `:t` (short time), `:T` (long time), `:d` (short date), `:D` (long date), `:f` (short date/time), `:F` (long date/time), `:R` (relative).
   - Example: `@time 24m:R` → `<t:1765229900:R>`.

## Sunbird APIs Used
- `phoenix.messages.onSend((text, ctx) => ...)`:
  - Ignore text inside fenced code blocks (`` ```...``` ``) and inline code (`` `...` ``).
  - Replace all matching `@time ...` spans with `<t:${unixSec}:${style}>`.
  - Return the modified string only if at least one replacement occurred (otherwise return `undefined`).
- `phoenix.commands.register({ name: "time", ... })`:
  - Optional helper `/time <expr>` that parses the same expression and either sends `<t:...>` or previews it locally.

## Settings
- `defaultDurationStyle` (`select`: `R`, `t`, `f`, default `R`)
- `defaultClockStyle` (`select`: `t`, `f`, `R`, default `t`)
- `rollPastTimesToTomorrow` (`switch`, default `true`)
- `prefix` (`text`, default `@time`)

## QuickJS Compatibility Note
Check whether Sunbird's QuickJS build includes full `Intl.DateTimeFormat(..., { timeZone })`. If not:
- Support fixed offsets (`UTC`, `GMT`, `GMT+2`, `UTC-5:30`, `CET`/`CEST`, `EST`/`EDT`, `PST`/`PDT`, `JST`, etc.) natively in pure JS, and gracefully try `Intl` for IANA names like `Europe/Brussels`.

## Implementation Checklist
- [ ] Duration parser (`s`, `m`, `h`, `d`, `w` + compound forms like `1h 30m`).
- [ ] Clock + timezone offset parser (12h/24h, `HHMM`, `UTC`/`GMT±H`, common TZ aliases, optional `Intl` IANA lookup).
- [ ] Code-block-safe replacer in `phoenix.messages.onSend`.
- [ ] Unit test suite covering every example from Equicord's README + edge cases.
