// @description Converts @time expressions in outgoing messages into Discord timestamps
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions messages

/*
 * BetterTimeMention - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Ported from Equicord's BetterTimeMention plugin
 * (src/equicordplugins/betterTimeMention). Rewrites human-friendly @time
 * durations, clock times, and timezones in outgoing messages into Discord
 * <t:UNIX:style> timestamps, skipping fenced and inline code blocks.
 */

const VALID_STYLE_FLAGS = new Set(["t", "T", "d", "D", "f", "F", "R"]);

const DURATION_UNITS = {
    s: 1,
    sec: 1,
    secs: 1,
    second: 1,
    seconds: 1,
    m: 60,
    min: 60,
    mins: 60,
    minute: 60,
    minutes: 60,
    h: 3600,
    hr: 3600,
    hrs: 3600,
    hour: 3600,
    hours: 3600,
    d: 86400,
    day: 86400,
    days: 86400,
    w: 604800,
    wk: 604800,
    wks: 604800,
    week: 604800,
    weeks: 604800,
};

/**
 * Common timezone abbreviations mapped to fixed UTC offsets in minutes.
 * Works natively in pure JS even when QuickJS lacks Intl timezone data.
 */
const TZ_ABBREV_OFFSETS = {
    UTC: 0,
    GMT: 0,
    WET: 0,
    WEST: 60,
    BST: 60,
    WAT: 60,
    CET: 60,
    CEST: 120,
    EET: 120,
    SAST: 120,
    CAT: 120,
    EEST: 180,
    MSK: 180,
    TRT: 180,
    EAT: 180,
    GST: 240,
    IST: 330,
    NPT: 345,
    ICT: 420,
    WIB: 420,
    HKT: 480,
    SGT: 480,
    PHT: 480,
    AWST: 480,
    WITA: 480,
    JST: 540,
    KST: 540,
    WIT: 540,
    ACST: 570,
    AEST: 600,
    ACDT: 630,
    AEDT: 660,
    NZST: 720,
    NZDT: 780,
    NST: -210,
    NDT: -150,
    AST: -240,
    ADT: -180,
    BRT: -180,
    ART: -180,
    EST: -300,
    EDT: -240,
    CST: -360,
    CDT: -300,
    MST: -420,
    MDT: -360,
    PST: -480,
    PDT: -420,
    AKST: -540,
    AKDT: -480,
    HST: -600,
};

/**
 * Abbreviations that collide with common prose words (e.g. "eat", "cat", "ist").
 * Require UPPERCASE when appearing after a clock time so regular text is not consumed.
 */
const UPPERCASE_ONLY_AFTER_CLOCK = new Set([
    "ART",
    "AST",
    "CAT",
    "EAT",
    "IST",
    "WAT",
    "WET",
    "WIT",
]);

/** @type {Map<string, Intl.DateTimeFormat | null>} */
const ianaFormatterCache = new Map();

const settings = phoenix.settings.define({
    defaultDurationStyle: {
        type: "select",
        title: "Default duration style",
        description: "Discord timestamp format used for relative durations like @time 24m",
        options: [
            { value: "R", label: "Relative (:R)" },
            { value: "t", label: "Short time (:t)" },
            { value: "f", label: "Short date/time (:f)" },
        ],
        default: "R",
    },
    defaultClockStyle: {
        type: "select",
        title: "Default clock style",
        description: "Discord timestamp format used for clock times like @time 15:00",
        options: [
            { value: "t", label: "Short time (:t)" },
            { value: "f", label: "Short date/time (:f)" },
            { value: "R", label: "Relative (:R)" },
        ],
        default: "t",
    },
    rollPastTimesToTomorrow: {
        type: "switch",
        title: "Roll past times to tomorrow",
        description: "When a clock time has already passed today, target tomorrow instead",
        default: true,
    },
    prefix: {
        type: "text",
        title: "Trigger prefix",
        description: "Prefix that starts a time mention in outgoing messages (default @time)",
        default: "@time",
    },
});

// --- Timezone & date calculation helpers ---

function getIanaFormatter(timeZone) {
    if (ianaFormatterCache.has(timeZone)) {
        return ianaFormatterCache.get(timeZone);
    }
    if (typeof Intl !== "object" || !Intl || typeof Intl.DateTimeFormat !== "function") {
        ianaFormatterCache.set(timeZone, null);
        return null;
    }

    let fmt = null;
    try {
        fmt = new Intl.DateTimeFormat("en-US", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
        });
        // Verify formatToParts works in this runtime
        if (typeof fmt.formatToParts !== "function") {
            fmt = null;
        } else {
            fmt.formatToParts(new Date(0));
        }
    } catch {
        try {
            fmt = new Intl.DateTimeFormat("en-US", {
                timeZone,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: false,
            });
            if (typeof fmt.formatToParts !== "function") {
                fmt = null;
            } else {
                fmt.formatToParts(new Date(0));
            }
        } catch {
            fmt = null;
        }
    }

    ianaFormatterCache.set(timeZone, fmt);
    return fmt;
}

function extractZonedParts(fmt, date) {
    const parts = fmt.formatToParts(date);
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    let second = 0;

    for (const p of parts) {
        if (p.type === "year") year = Number(p.value);
        else if (p.type === "month") month = Number(p.value);
        else if (p.type === "day") day = Number(p.value);
        else if (p.type === "hour") hour = Number(p.value);
        else if (p.type === "minute") minute = Number(p.value);
        else if (p.type === "second") second = Number(p.value);
    }

    if (hour === 24) hour = 0;
    return { year, month, day, hour, minute, second };
}

function zonedWallTimeToUtcMs(fmt, year, month, day, hour, minute, second) {
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    const p1 = extractZonedParts(fmt, new Date(targetAsUtc));
    const seen1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second);
    const refined = targetAsUtc - (seen1 - targetAsUtc);

    // Second pass handles DST boundary transitions accurately
    const p2 = extractZonedParts(fmt, new Date(refined));
    const seen2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second);
    return targetAsUtc - (seen2 - refined);
}

/**
 * Fallback parser for Etc/UTC and Etc/GMT(+/-N) when Intl is unavailable.
 * Note: IANA Etc/GMT uses POSIX signs (Etc/GMT+2 is UTC-2).
 */
function parseEtcOffsetMinutes(tzName) {
    const lower = tzName.toLowerCase();
    if (lower === "etc/utc" || lower === "etc/gmt" || lower === "etc/gmt+0" || lower === "etc/gmt-0" || lower === "etc/uct" || lower === "etc/zulu") {
        return 0;
    }
    const m = /^etc\/gmt([+-])(\d{1,2})$/i.exec(tzName);
    if (!m) return null;
    const hours = Number(m[2]);
    if (!Number.isInteger(hours) || hours > 14) return null;
    // POSIX sign inversion: Etc/GMT+2 means UTC-2, Etc/GMT-2 means UTC+2
    return (m[1] === "+" ? -1 : 1) * hours * 60;
}

function resolveClockToUnixSec(clock, tz, nowMs, rollToTomorrow) {
    const { hour, minute, second } = clock;

    if (!tz) {
        const target = new Date(nowMs);
        target.setHours(hour, minute, second, 0);
        if (rollToTomorrow && target.getTime() <= nowMs) {
            target.setDate(target.getDate() + 1);
        }
        return Math.floor(target.getTime() / 1000);
    }

    if (tz.type === "offset") {
        const offsetMs = tz.offsetMinutes * 60_000;
        const shiftedNow = new Date(nowMs + offsetMs);
        const y = shiftedNow.getUTCFullYear();
        const mo = shiftedNow.getUTCMonth();
        const d = shiftedNow.getUTCDate();
        let targetUtcMs = Date.UTC(y, mo, d, hour, minute, second) - offsetMs;
        if (rollToTomorrow && targetUtcMs <= nowMs) {
            targetUtcMs += 86_400_000;
        }
        return Math.floor(targetUtcMs / 1000);
    }

    if (tz.type === "iana" && tz.formatter) {
        const nowParts = extractZonedParts(tz.formatter, new Date(nowMs));
        let targetUtcMs = zonedWallTimeToUtcMs(
            tz.formatter,
            nowParts.year,
            nowParts.month,
            nowParts.day,
            hour,
            minute,
            second
        );
        if (rollToTomorrow && targetUtcMs <= nowMs) {
            // Normalize tomorrow's calendar date in UTC to handle month/year rollovers cleanly
            const nextDay = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
            targetUtcMs = zonedWallTimeToUtcMs(
                tz.formatter,
                nextDay.getUTCFullYear(),
                nextDay.getUTCMonth() + 1,
                nextDay.getUTCDate(),
                hour,
                minute,
                second
            );
        }
        return Math.floor(targetUtcMs / 1000);
    }

    return null;
}

// --- Expression parsers ---

function isIdentChar(ch) {
    return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function matchTrailingFlag(str, pos) {
    if (pos + 1 < str.length && str.charCodeAt(pos) === 58) {
        const flag = str[pos + 1];
        if (VALID_STYLE_FLAGS.has(flag) && !isIdentChar(str[pos + 2])) {
            return { flag, nextPos: pos + 2 };
        }
    }
    return { flag: null, nextPos: pos };
}

function skipHorizontalSpaces(str, pos) {
    let i = pos;
    while (i < str.length && (str[i] === " " || str[i] === "\t")) {
        i++;
    }
    return i;
}

/**
 * Parses relative durations such as:
 *   24m, 1h 30m, 1h30m, 2 hours, 3d 4h, 45s, 1w, -15m, 2h ago, 24m:R
 */
function tryParseDuration(str, nowMs) {
    let pos = 0;
    let negative = false;

    if (str[pos] === "-") {
        negative = true;
        pos++;
    } else if (str[pos] === "+") {
        pos++;
    }

    let totalSeconds = 0;
    let segmentCount = 0;
    let lastEnd = pos;

    while (pos < str.length) {
        const slice = str.slice(pos);
        const m = /^(\d+(?:\.\d+)?)[ \t]*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)(?=$|[^A-Za-z_])/i.exec(slice);
        if (!m) break;

        const amount = Number(m[1]);
        const unitSec = DURATION_UNITS[m[2].toLowerCase()];
        if (!Number.isFinite(amount) || !unitSec) break;

        totalSeconds += amount * unitSec;
        segmentCount++;
        lastEnd = pos + m[0].length;
        pos = skipHorizontalSpaces(str, lastEnd);
    }

    if (segmentCount === 0) return null;

    pos = lastEnd;

    // Optional trailing "ago"
    const agoMatch = /^[ \t]+ago(?=$|[^A-Za-z0-9_])/i.exec(str.slice(pos));
    if (agoMatch) {
        negative = true;
        pos += agoMatch[0].length;
    }

    const { flag, nextPos } = matchTrailingFlag(str, pos);
    const deltaSeconds = Math.round(totalSeconds) * (negative ? -1 : 1);
    const unixSec = Math.floor(nowMs / 1000) + deltaSeconds;

    return {
        unixSec,
        kind: "duration",
        explicitStyle: flag,
        consumedLength: nextPos,
    };
}

/**
 * Parses a clock time token starting at `pos`:
 *   - 12-hour with am/pm: 3:30pm, 3:30 pm, 9am, 12am, 12:00:30pm
 *   - 24-hour with colon: 15:00, 02:45, 9:05, 23:59:30
 *   - 4-digit HHMM: 0300, 1530, 2359
 */
function tryParseClockToken(str, pos) {
    const slice = str.slice(pos);

    // 1. 12-hour clock with am/pm
    const m12 = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?[ \t]*(am|pm)(?=$|[^A-Za-z0-9_])/i.exec(slice);
    if (m12) {
        const rawHour = Number(m12[1]);
        const minute = m12[2] !== undefined ? Number(m12[2]) : 0;
        const second = m12[3] !== undefined ? Number(m12[3]) : 0;
        if (rawHour < 1 || rawHour > 12 || minute > 59 || second > 59) {
            return null;
        }
        const isPm = m12[4].toLowerCase() === "pm";
        const hour = rawHour === 12 ? (isPm ? 12 : 0) : (isPm ? rawHour + 12 : rawHour);
        return { hour, minute, second, nextPos: pos + m12[0].length };
    }

    // 2. 24-hour HH:MM or HH:MM:SS
    const m24 = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?=$|[^A-Za-z0-9_])/.exec(slice);
    if (m24) {
        const hour = Number(m24[1]);
        const minute = Number(m24[2]);
        const second = m24[3] !== undefined ? Number(m24[3]) : 0;
        if (hour > 23 || minute > 59 || second > 59) {
            return null;
        }
        const after = slice.slice(m24[0].length);
        // Reject invalid hybrid forms like "15:00 pm"
        if (/^[ \t]*(?:am|pm)(?=$|[^A-Za-z0-9_])/i.test(after)) {
            return null;
        }
        return { hour, minute, second, nextPos: pos + m24[0].length };
    }

    // 3. 4-digit HHMM (e.g. 0300, 1530)
    const m4 = /^(\d{2})(\d{2})(?=$|[^A-Za-z0-9_])/.exec(slice);
    if (m4) {
        const hour = Number(m4[1]);
        const minute = Number(m4[2]);
        if (hour > 23 || minute > 59) {
            return null;
        }
        const after = slice.slice(m4[0].length);
        if (/^[ \t]*(?:am|pm)(?=$|[^A-Za-z0-9_])/i.test(after)) {
            return null;
        }
        return { hour, minute, second: 0, nextPos: pos + m4[0].length };
    }

    return null;
}

/**
 * Parses a timezone specifier starting at `pos`:
 *   - UTC / GMT / UTC+2 / GMT-5:30 / UTC+0530
 *   - IANA timezone (e.g. Europe/Berlin, America/New_York) via Intl.DateTimeFormat
 *   - Common abbreviations (CET, CEST, EST, EDT, PST, PDT, JST, etc.)
 *
 * @param {string} str
 * @param {number} pos
 * @param {"before" | "after"} positionKind
 */
function tryParseTimezoneToken(str, pos, positionKind) {
    const slice = str.slice(pos);

    // 1. Fixed UTC / GMT offset
    const mOffset = /^(?:UTC|GMT)(?:([+-])(?:(\d{2})(\d{2})|(\d{1,2})(?::(\d{2}))?))?(?=$|[^A-Za-z0-9_])/i.exec(slice);
    if (mOffset) {
        let offsetMinutes = 0;
        if (mOffset[1]) {
            const sign = mOffset[1] === "-" ? -1 : 1;
            const hours = mOffset[2] !== undefined ? Number(mOffset[2]) : Number(mOffset[4]);
            const mins = mOffset[3] !== undefined
                ? Number(mOffset[3])
                : mOffset[5] !== undefined
                    ? Number(mOffset[5])
                    : 0;
            if (hours > 14 || mins >= 60) return null;
            offsetMinutes = sign * (hours * 60 + mins);
            if (offsetMinutes < -720 || offsetMinutes > 840) return null;
        }
        return {
            type: "offset",
            offsetMinutes,
            nextPos: pos + mOffset[0].length,
        };
    }

    // 2. IANA timezone name (Area/Location or Area/Sub/Location)
    const mIana = /^([A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,2})(?=$|[^A-Za-z0-9_/])/.exec(slice);
    if (mIana) {
        const candidate = mIana[1];
        const fmt = getIanaFormatter(candidate);
        if (fmt) {
            return {
                type: "iana",
                timeZone: candidate,
                formatter: fmt,
                nextPos: pos + mIana[0].length,
            };
        }
        const etcOffset = parseEtcOffsetMinutes(candidate);
        if (etcOffset !== null) {
            return {
                type: "offset",
                offsetMinutes: etcOffset,
                nextPos: pos + mIana[0].length,
            };
        }
        return null;
    }

    // 3. Common timezone abbreviation
    const mAbbr = /^([A-Za-z]{2,5})(?=$|[^A-Za-z0-9_])/.exec(slice);
    if (mAbbr) {
        const raw = mAbbr[1];
        const upper = raw.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(TZ_ABBREV_OFFSETS, upper)) {
            if (positionKind === "after" && UPPERCASE_ONLY_AFTER_CLOCK.has(upper) && raw !== upper) {
                return null;
            }
            return {
                type: "offset",
                offsetMinutes: TZ_ABBREV_OFFSETS[upper],
                nextPos: pos + mAbbr[0].length,
            };
        }
    }

    return null;
}

/**
 * Parses clock time expressions with optional leading or trailing timezone
 * and optional Discord :flag suffix.
 */
function tryParseClockWithTz(str, nowMs, rollToTomorrow) {
    // Form A: <timezone> <clock>[:flag]
    const leadingTz = tryParseTimezoneToken(str, 0, "before");
    if (leadingTz) {
        const afterWs = skipHorizontalSpaces(str, leadingTz.nextPos);
        if (afterWs > leadingTz.nextPos) {
            const clock = tryParseClockToken(str, afterWs);
            if (clock) {
                const { flag, nextPos } = matchTrailingFlag(str, clock.nextPos);
                const unixSec = resolveClockToUnixSec(clock, leadingTz, nowMs, rollToTomorrow);
                if (unixSec !== null) {
                    return {
                        unixSec,
                        kind: "clock",
                        explicitStyle: flag,
                        consumedLength: nextPos,
                    };
                }
            }
        }
    }

    // Form B: <clock> [<timezone>][:flag]
    const clock = tryParseClockToken(str, 0);
    if (!clock) return null;

    let tz = null;
    let endPos = clock.nextPos;

    const afterWs = skipHorizontalSpaces(str, clock.nextPos);
    if (afterWs > clock.nextPos) {
        const trailingTz = tryParseTimezoneToken(str, afterWs, "after");
        if (trailingTz) {
            tz = trailingTz;
            endPos = trailingTz.nextPos;
        }
    }

    const { flag, nextPos } = matchTrailingFlag(str, endPos);
    const unixSec = resolveClockToUnixSec(clock, tz, nowMs, rollToTomorrow);
    if (unixSec === null) return null;

    return {
        unixSec,
        kind: "clock",
        explicitStyle: flag,
        consumedLength: nextPos,
    };
}

function resolveStyle(parsed) {
    if (parsed.explicitStyle && VALID_STYLE_FLAGS.has(parsed.explicitStyle)) {
        return parsed.explicitStyle;
    }
    const configured = parsed.kind === "duration"
        ? settings.defaultDurationStyle
        : settings.defaultClockStyle;
    if (typeof configured === "string" && VALID_STYLE_FLAGS.has(configured)) {
        return configured;
    }
    return parsed.kind === "duration" ? "R" : "t";
}

function parseTimeExpression(expr, nowMs) {
    const rollToTomorrow = settings.rollPastTimesToTomorrow !== false;
    const duration = tryParseDuration(expr, nowMs);
    if (duration) return duration;
    return tryParseClockWithTz(expr, nowMs, rollToTomorrow);
}

// --- Code-block-safe message rewriter ---

function effectivePrefix() {
    const raw = typeof settings.prefix === "string" ? settings.prefix.trim() : "";
    return raw || "@time";
}

function replaceInPlainSegment(segment, prefix, nowMs) {
    const lowerSegment = segment.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    const prefixLen = prefix.length;

    let out = "";
    let cursor = 0;
    let changed = false;

    while (cursor < segment.length) {
        const idx = lowerSegment.indexOf(lowerPrefix, cursor);
        if (idx === -1) {
            out += segment.slice(cursor);
            break;
        }

        // Ensure prefix is not glued inside another word (e.g. email@time)
        if (idx > 0 && isIdentChar(segment[idx - 1])) {
            out += segment.slice(cursor, idx + prefixLen);
            cursor = idx + prefixLen;
            continue;
        }

        const afterPrefix = idx + prefixLen;
        const exprStart = skipHorizontalSpaces(segment, afterPrefix);
        if (exprStart === afterPrefix || exprStart >= segment.length) {
            out += segment.slice(cursor, afterPrefix);
            cursor = afterPrefix;
            continue;
        }

        // Do not parse across newlines
        const nlIdx = segment.indexOf("\n", exprStart);
        const lineEnd = nlIdx === -1 ? segment.length : nlIdx;
        const candidate = segment.slice(exprStart, lineEnd);

        const parsed = parseTimeExpression(candidate, nowMs);
        if (!parsed) {
            out += segment.slice(cursor, afterPrefix);
            cursor = afterPrefix;
            continue;
        }

        const style = resolveStyle(parsed);
        out += segment.slice(cursor, idx);
        out += `<t:${parsed.unixSec}:${style}>`;
        cursor = exprStart + parsed.consumedLength;
        changed = true;
    }

    return { text: out, changed };
}

/**
 * Rewrites all matching @time expressions outside fenced (```) and inline (`) code blocks.
 * Returns the updated string when at least one replacement occurred, or undefined otherwise.
 * @param {string} text
 * @param {number} nowMs
 * @returns {string | undefined}
 */
function rewriteTimeMentions(text, nowMs) {
    if (typeof text !== "string" || !text) return undefined;
    const prefix = effectivePrefix();
    if (text.toLowerCase().indexOf(prefix.toLowerCase()) === -1) {
        return undefined;
    }

    let out = "";
    let plainStart = 0;
    let i = 0;
    let changed = false;

    while (i < text.length) {
        if (text.charCodeAt(i) !== 96) {
            i++;
            continue;
        }

        // Count consecutive backticks
        let tickCount = 0;
        while (i + tickCount < text.length && text.charCodeAt(i + tickCount) === 96) {
            tickCount++;
        }

        let closeEnd = -1;
        if (tickCount >= 3) {
            // Fenced code block: look for closing run of >= tickCount backticks
            let search = i + tickCount;
            while (search < text.length) {
                const nextTick = text.indexOf("`", search);
                if (nextTick === -1) break;
                let run = 0;
                while (nextTick + run < text.length && text.charCodeAt(nextTick + run) === 96) {
                    run++;
                }
                if (run >= tickCount) {
                    closeEnd = nextTick + run;
                    break;
                }
                search = nextTick + run;
            }
        } else {
            // Inline code span: look for matching exact run of tickCount backticks
            let search = i + tickCount;
            while (search < text.length) {
                const nextTick = text.indexOf("`", search);
                if (nextTick === -1) break;
                let run = 0;
                while (nextTick + run < text.length && text.charCodeAt(nextTick + run) === 96) {
                    run++;
                }
                if (run === tickCount) {
                    closeEnd = nextTick + run;
                    break;
                }
                search = nextTick + run;
            }
        }

        if (closeEnd !== -1) {
            if (i > plainStart) {
                const res = replaceInPlainSegment(text.slice(plainStart, i), prefix, nowMs);
                out += res.text;
                if (res.changed) changed = true;
            }
            out += text.slice(i, closeEnd);
            i = closeEnd;
            plainStart = closeEnd;
        } else {
            // Unclosed backticks: treat as plain text
            i += tickCount;
        }
    }

    if (plainStart < text.length) {
        const res = replaceInPlainSegment(text.slice(plainStart), prefix, nowMs);
        out += res.text;
        if (res.changed) changed = true;
    }

    return changed ? out : undefined;
}

// --- Message hook & /time command ---

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") {
        ctx.reply(text);
    } else {
        phoenix.ui.toast(text);
    }
}

const removers = [];

if (typeof phoenix.messages?.onSend === "function") {
    removers.push(
        phoenix.messages.onSend((text) => {
            if (typeof text !== "string" || !text) return;
            return rewriteTimeMentions(text, Date.now());
        })
    );
} else {
    phoenix.log.warn("phoenix.messages.onSend is unavailable on this platform/build");
}

if (typeof phoenix.commands?.register === "function") {
    removers.push(
        phoenix.commands.register({
            name: "time",
            description: "Generate a Discord timestamp (usage: /time [preview] <expr>)",
            options: [
                { name: "expression", description: "Time expression (or 'preview <expr>')", type: "text", required: false },
            ],
            execute(args, ctx) {
                const rawInput = ctx?.options?.expression ?? args;
                const raw = typeof rawInput === "string" ? rawInput.trim() : "";
                if (!raw) {
                    const p = effectivePrefix();
                    replyLocal(
                        ctx,
                        [
                            "Usage: /time [preview] <expression>",
                            `Inline in messages: ${p} 24m | ${p} 1h 30m:f | ${p} 15:00 | ${p} 9am EST | ${p} Europe/Berlin 15:00`,
                            "Flags: :t :T :d :D :f :F :R",
                        ].join("\n")
                    );
                    return;
                }

                let preview = false;
                let expr = raw;
                const previewMatch = /^preview(?:[ \t]+|$)/i.exec(expr);
                if (previewMatch) {
                    preview = true;
                    expr = expr.slice(previewMatch[0].length).trim();
                }

                // Allow users who type "/time @time 24m" by stripping the configured prefix
                const prefix = effectivePrefix();
                if (expr.toLowerCase().startsWith(prefix.toLowerCase())) {
                    const rest = expr.slice(prefix.length);
                    if (/^[ \t]+/.test(rest)) {
                        expr = rest.trim();
                    }
                }

                if (!expr) {
                    replyLocal(ctx, "Usage: /time preview <expression>");
                    return;
                }

                const parsed = parseTimeExpression(expr, Date.now());
                if (!parsed || parsed.consumedLength !== expr.length) {
                    replyLocal(
                        ctx,
                        `Could not parse time expression: "${expr}". Examples: 24m, 1h 30m:f, 2h ago, 15:00, 3:30pm, 0300 GMT+2, 14:30 CET, Europe/Berlin 15:00`
                    );
                    return;
                }

                const style = resolveStyle(parsed);
                const tag = `<t:${parsed.unixSec}:${style}>`;
                if (preview) {
                    const iso = new Date(parsed.unixSec * 1000).toISOString();
                    replyLocal(ctx, `${tag}  (\`${tag}\`, UTC: ${iso})`);
                    return;
                }

                return tag;
            },
        })
    );
}

phoenix.onUnload(() => {
    for (const remove of removers) {
        try {
            remove();
        } catch {}
    }
    removers.length = 0;
    ianaFormatterCache.clear();
});
