// @description Shows when the replied-to message was sent, right on the reply
// @version 1.0.0
// @author mystic
// @platform desktop

/*
 * ReplyTimestamp - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Vencord's ReplyTimestamp (Vencord contributors, GPL-3.0-or-later).
 * The time is decoded from the referenced message's snowflake ID, so it works
 * even when the original message is deleted or not cached. No permissions needed.
 */

const DISCORD_EPOCH = 1420070400000n;
const MESSAGE_TYPE_REPLY = 19;
const REFERENCE_TYPE_FORWARD = 1;
const MUTED_COLOR = 0xff949ba4;
const RELATIVE_REFRESH_MS = 60_000;
const PREFIX = "↪ ";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const settings = phoenix.settings.define({
    format: {
        type: "select",
        title: "Format",
        description: "How the replied-to message's time is written",
        options: [
            { value: "smart", label: "Smart, 24h (14:32 · Yesterday 14:32 · 12 Nov 14:32 · 12 Nov 2024)" },
            { value: "smart12", label: "Smart, 12h (2:32 PM · Yesterday 2:32 PM · …)" },
            { value: "short24", label: "Short date, 24h (12/11/2024 14:32)" },
            { value: "short12", label: "Short date, 12h (12/11/2024 2:32 PM)" },
            { value: "full", label: "Full (Tuesday, 12 November 2024 14:32)" },
            { value: "relative", label: "Relative (3h ago)" },
        ],
        default: "smart",
        onChange(value) {
            format = value;
            redrawAll();
            if (value === "relative") startRelativeRefresh();
        },
    },
    placement: {
        type: "select",
        title: "Placement",
        description: "After the reply's timestamp in its header, or on a line under its content",
        options: [
            { value: "header", label: "Header (after the timestamp)" },
            { value: "content", label: "Under the message content" },
        ],
        default: "header",
        onChange(value) {
            register(value);
        },
    },
});

let alive = true;
/** Tracked separately so redraws triggered from `onChange` see the new value. */
let format = settings.format;
/** @type {(() => void) & { update?: (id?: string) => void } | null} */
let removeAccessory = null;
let relativeLoopRunning = false;

/** Decodes a Discord snowflake to a Date, or null when it is not one. */
function snowflakeToDate(id) {
    if (id == null) return null;
    const str = String(id).trim();
    if (!/^\d{1,20}$/.test(str)) return null;
    let ms;
    try {
        ms = Number((BigInt(str) >> 22n) + DISCORD_EPOCH);
    } catch {
        return null;
    }
    if (!Number.isFinite(ms) || ms <= Number(DISCORD_EPOCH)) return null;
    return new Date(ms);
}

function pad2(n) {
    return n < 10 ? `0${n}` : String(n);
}

function time24(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function time12(d) {
    const h = d.getHours();
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${pad2(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`;
}

function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function formatSmart(d, now, clock) {
    const t = clock(d);
    const day = startOfDay(d);
    const today = startOfDay(now);
    if (day === today) return t;
    const yesterday = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    if (day === yesterday) return `Yesterday ${t}`;
    const dayMonth = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    if (d.getFullYear() === now.getFullYear()) return `${dayMonth} ${t}`;
    return `${dayMonth} ${d.getFullYear()}`;
}

function formatShort(d, clock) {
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${clock(d)}`;
}

function formatFull(d) {
    return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()} ${time24(d)}`;
}

function formatRelative(d, now) {
    const secs = Math.floor((now.getTime() - d.getTime()) / 1000);
    if (secs < 60) return "just now";
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30.4375);
    if (months < 12) return `${months}mo ago`;
    return `${Math.floor(days / 365.25)}y ago`;
}

function formatTimestamp(d, format, now = new Date()) {
    switch (format) {
        case "smart12":
            return formatSmart(d, now, time12);
        case "short24":
            return formatShort(d, time24);
        case "short12":
            return formatShort(d, time12);
        case "full":
            return formatFull(d);
        case "relative":
            return formatRelative(d, now);
        case "smart":
        default:
            return formatSmart(d, now, time24);
    }
}

/** The replied-to message's ID, or null when the message is not a reply. */
function replyTargetId(message) {
    if (!message) return null;
    if (message.type != null && Number(message.type) !== MESSAGE_TYPE_REPLY) return null;
    const ref = message.message_reference;
    if (ref && Number(ref.type) === REFERENCE_TYPE_FORWARD) return null;
    const id = message.referenced_message?.id ?? ref?.message_id;
    return id != null ? String(id) : null;
}

function render(ctx) {
    if (!alive) return null;
    const refId = replyTargetId(ctx?.message);
    if (!refId) return null;
    const date = snowflakeToDate(refId);
    if (!date) return null;
    return { text: PREFIX + formatTimestamp(date, format), color: MUTED_COLOR };
}

function unregister() {
    const remove = removeAccessory;
    removeAccessory = null;
    if (!remove) return;
    try {
        remove();
    } catch {}
}

function register(placement) {
    unregister();
    if (!alive) return;
    removeAccessory = phoenix.ui.addMessageAccessory({
        placement: placement === "content" ? "content" : "header",
        render,
    });
}

function redrawAll() {
    if (!removeAccessory || typeof removeAccessory.update !== "function") return;
    try {
        removeAccessory.update();
    } catch {}
}

// Relative times go stale, so redraw them once a minute while that format is selected.
async function startRelativeRefresh() {
    if (relativeLoopRunning) return;
    relativeLoopRunning = true;
    try {
        while (alive && format === "relative") {
            await phoenix.sleep(RELATIVE_REFRESH_MS);
            if (alive && format === "relative") redrawAll();
        }
    } finally {
        relativeLoopRunning = false;
    }
}

register(settings.placement);
if (format === "relative") startRelativeRefresh();

phoenix.onUnload(() => {
    alive = false;
    unregister();
});
