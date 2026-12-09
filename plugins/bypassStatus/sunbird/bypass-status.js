// @description Still get banners from chosen users, channels and servers while on Do Not Disturb
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read

/*
 * BypassStatus - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Equicord's BypassStatus (Equicord contributors, GPL-3.0-or-later).
 *
 * Shows an in-app desktop banner for messages from allowlisted users, channels
 * or servers while your status is Do Not Disturb (or always, if configured).
 * Allowlists live in `phoenix.storage` and are managed from a message context
 * submenu, the `/bypass` command, or the multiline ID fields in settings.
 */

const PREVIEW_CHARS = 160;
const SILENT_FLAG = 1 << 12;
const CHANNEL_DM = 1;
const CHANNEL_GROUP_DM = 3;
const RELATIONSHIP_BLOCKED = 2;
const DND_ACCENT = 0xfff23f43;
const SEEN_LIMIT = 200;
const BANNER_LIMIT = 100;
const CHANNEL_GUILD_LIMIT = 2000;
const BOOT_ATTEMPTS = 10;
const BOOT_RETRY_MS = 3000;
const SNOWFLAKE_RE = /^\d{15,21}$/;
const KNOWN_STATUSES = ["online", "idle", "dnd", "invisible", "offline"];

/** Allowlist kinds: storage key, settings key, and how they read in messages. */
const KINDS = {
    user: { key: "bypassUsers", noun: "user", plural: "Users" },
    channel: { key: "bypassChannels", noun: "channel", plural: "Channels" },
    guild: { key: "bypassGuilds", noun: "server", plural: "Servers" },
};
const KIND_NAMES = Object.keys(KINDS);
/** Storage key holding the last settings text applied for each kind. */
const SNAPSHOT_KEY = "settingsSnapshot";

const settings = phoenix.settings.define({
    onlyWhenDnd: {
        type: "switch",
        title: "Only while on Do Not Disturb",
        description: "Turn off to get these banners in every status (a priority notifier for the people and places you pick)",
        default: true,
    },
    ignoreBots: {
        type: "switch",
        title: "Ignore bots",
        description: "Skip messages from bots and webhooks",
        default: true,
    },
    respectSilentMessages: {
        type: "switch",
        title: "Respect silent messages",
        description: "Skip messages sent with @silent",
        default: true,
    },
    requireMentionInGuilds: {
        type: "switch",
        title: "Require a mention in allowlisted servers",
        description: "For servers on the list, only show a banner when you (or @everyone/@here) are mentioned. Allowlisted users and channels always notify.",
        default: false,
    },
    durationSeconds: {
        type: "number",
        title: "Banner duration (seconds)",
        description: "0 keeps banners until you click or dismiss them",
        default: 0,
    },
    bypassUsers: {
        type: "text",
        title: "Users",
        description: "User IDs, separated by commas or new lines. Edits here are merged into the list the context menu and /bypass manage.",
        default: "",
        multiline: true,
        onChange(value) {
            applySettingsText("user", value);
        },
    },
    bypassChannels: {
        type: "text",
        title: "Channels",
        description: "Channel IDs (including DMs and group DMs), separated by commas or new lines.",
        default: "",
        multiline: true,
        onChange(value) {
            applySettingsText("channel", value);
        },
    },
    bypassGuilds: {
        type: "text",
        title: "Servers",
        description: "Server IDs, separated by commas or new lines.",
        default: "",
        multiline: true,
        onChange(value) {
            applySettingsText("guild", value);
        },
    },
});

let alive = true;

/** @type {string | null} */
let currentUserId = null;

/** Your own status as last seen ("online", "idle", "dnd", "invisible", "offline"), or null. */
let myStatus = null;

/** @type {Set<string>} */
const blockedUsers = new Set();

/** channelId -> guildId ("" for DMs), learned from gateway messages. */
const channelGuilds = new Map();

/** Message IDs that already produced a banner, so duplicate events do not stack. */
const seenMessages = new Set();

/** messageId -> dismiss function for banners still on screen. */
const banners = new Map();

// --- Small helpers ---

function pad20(id) {
    const clean = String(id).trim();
    return clean.length >= 20 ? clean : "0".repeat(20 - clean.length) + clean;
}

function plainId(raw) {
    if (raw == null) return null;
    const tail = String(raw).split(":").pop() || "";
    if (!/^\d+$/.test(tail)) return null;
    const stripped = tail.replace(/^0+/, "");
    return stripped || "0";
}

function remember(map, key, value, limit) {
    if (map.size >= limit && !map.has(key)) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
}

function rememberSeen(id) {
    if (seenMessages.size >= SEEN_LIMIT) {
        const oldest = seenMessages.values().next().value;
        if (oldest !== undefined) seenMessages.delete(oldest);
    }
    seenMessages.add(id);
}

/** Splits comma/whitespace-separated text into unique snowflake IDs. */
function parseIdList(text) {
    const out = [];
    if (typeof text !== "string") return out;
    for (const part of text.split(/[\s,;]+/)) {
        const id = normalizeId(part);
        if (id && !out.includes(id)) out.push(id);
    }
    return out;
}

/** Accepts a bare ID or a `<@id>`, `<@!id>`, `<#id>` mention. */
function normalizeId(raw) {
    if (raw == null) return null;
    const m = /^<(?:@!?|#)(\d+)>$/.exec(String(raw).trim());
    const id = m ? m[1] : String(raw).trim();
    return SNOWFLAKE_RE.test(id) ? id : null;
}

function parseMaybeJson(value) {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") ctx.reply(text);
    else phoenix.ui.toast(text);
}

// --- Allowlist storage ---

function readList(kind) {
    const raw = phoenix.storage.get(KINDS[kind].key);
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const v of raw) {
        const id = normalizeId(v);
        if (id && !out.includes(id)) out.push(id);
    }
    return out;
}

function writeList(kind, list) {
    phoenix.storage.set(KINDS[kind].key, list);
}

function hasId(kind, id) {
    return id != null && readList(kind).includes(String(id));
}

/** Adds or removes `id`; `want` forces a state, otherwise it flips. Returns the new state. */
function setMembership(kind, id, want) {
    const list = readList(kind);
    const idx = list.indexOf(id);
    const next = want === undefined ? idx === -1 : !!want;
    if (next && idx === -1) list.push(id);
    if (!next && idx !== -1) list.splice(idx, 1);
    writeList(kind, list);
    return next;
}

function readSnapshot() {
    const snap = phoenix.storage.get(SNAPSHOT_KEY);
    return snap && typeof snap === "object" && !Array.isArray(snap) ? snap : {};
}

/**
 * Plugins cannot write text settings, so the settings field and the stored list
 * are kept in step by diffing: IDs added to the field since the last time it was
 * read are added to the list, IDs deleted from the field are removed from it.
 * Context-menu and /bypass changes go straight to the stored list.
 */
function applySettingsText(kind, text) {
    const now = parseIdList(text);
    const snap = readSnapshot();
    const before = parseIdList(typeof snap[kind] === "string" ? snap[kind] : "");
    const list = readList(kind);
    let changed = false;
    for (const id of now) {
        if (!before.includes(id) && !list.includes(id)) {
            list.push(id);
            changed = true;
        }
    }
    for (const id of before) {
        if (now.includes(id)) continue;
        const idx = list.indexOf(id);
        if (idx !== -1) {
            list.splice(idx, 1);
            changed = true;
        }
    }
    if (changed) writeList(kind, list);
    snap[kind] = now.join(",");
    phoenix.storage.set(SNAPSHOT_KEY, snap);
}

function syncAllFromSettings() {
    for (const kind of KIND_NAMES) {
        const text = settings[KINDS[kind].key];
        applySettingsText(kind, typeof text === "string" ? text : "");
    }
}

// --- Own status tracking ---

function normalizeStatus(value) {
    if (typeof value !== "string") return null;
    const s = value.trim().toLowerCase();
    return KNOWN_STATUSES.includes(s) ? s : null;
}

function setMyStatus(value, source) {
    const s = normalizeStatus(value);
    if (!s || s === myStatus) return;
    myStatus = s;
    phoenix.log.debug(`status -> ${s} (${source})`);
}

/** Picks the aggregate status out of a READY / SESSIONS_REPLACE session list. */
function statusFromSessions(sessions) {
    if (!Array.isArray(sessions) || sessions.length === 0) return null;
    const all = sessions.find((s) => s && s.session_id === "all");
    if (all && normalizeStatus(all.status)) return normalizeStatus(all.status);
    const active = sessions.find((s) => s && s.active && normalizeStatus(s.status));
    if (active) return normalizeStatus(active.status);
    for (const s of sessions) {
        const st = normalizeStatus(s?.status);
        if (st) return st;
    }
    return null;
}

/**
 * Finds a status in a settings-like object: `status: "dnd"`, `status: { status: "dnd" }`,
 * `status: { status: { value: "dnd" } }`, or a flat `"status.status"` key.
 */
function statusFromSettingsObject(obj, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 4) return null;
    const direct = normalizeStatus(obj.status) || normalizeStatus(obj["status.status"]);
    if (direct) return direct;
    const s = obj.status;
    if (s && typeof s === "object") {
        const inner = normalizeStatus(s.status) || normalizeStatus(s.status?.value) || normalizeStatus(s.value);
        if (inner) return inner;
    }
    for (const key of ["settings", "proto", "user_settings"]) {
        const found = statusFromSettingsObject(obj[key], depth + 1);
        if (found) return found;
    }
    return null;
}

async function refreshStatusFromSettings() {
    if (typeof phoenix.discord?.command !== "function") return false;
    let raw;
    try {
        raw = await phoenix.discord.command("get_settings", {});
    } catch (err) {
        phoenix.log.debug("get_settings failed:", err);
        return false;
    }
    if (!alive) return false;
    const st = statusFromSettingsObject(parseMaybeJson(raw));
    if (!st) return false;
    setMyStatus(st, "get_settings");
    return true;
}

function shouldBypassStatus() {
    if (!settings.onlyWhenDnd) return true;
    return myStatus === "dnd";
}

// --- Phoenix cache.sqlite queries ---

async function sqlRows(query, ...args) {
    if (!phoenix.stores?.sql) return [];
    try {
        const rows = await phoenix.stores.sql(query, ...args);
        return Array.isArray(rows) ? rows : [];
    } catch {
        return [];
    }
}

async function sqlJson(query, ...args) {
    const rows = await sqlRows(query, ...args);
    const raw = rows[0]?.v;
    if (typeof raw !== "string") return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

async function ensureCurrentUser(ctx) {
    if (currentUserId) return currentUserId;
    if (ctx?.currentUserId) {
        currentUserId = String(ctx.currentUserId);
        return currentUserId;
    }
    const me = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "me");
    if (me?.id != null) {
        currentUserId = String(me.id);
        return currentUserId;
    }
    return null;
}

async function getSelectedChannelId() {
    const selected = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "selected");
    if (!selected || typeof selected !== "object") return null;
    const ch = selected.channel_id ?? selected.channelId ?? selected.channel;
    return ch != null ? plainId(ch) : null;
}

/** Returns `{ row, guildId }` for a channel; guildId is null for DMs or when unknown. */
async function lookupChannel(channelId) {
    const rows = await sqlRows(
        "SELECT k, CAST(v AS TEXT) AS v FROM channels WHERE k LIKE ? LIMIT 1",
        `%:${pad20(channelId)}`
    );
    const r = rows[0];
    if (!r) return { row: null, guildId: null };
    let row = null;
    try {
        row = typeof r.v === "string" ? JSON.parse(r.v) : null;
    } catch {}
    const keyGuild = typeof r.k === "string" && r.k.includes(":") ? plainId(r.k.split(":")[0]) : null;
    const rowGuild = row?.guild_id != null ? plainId(row.guild_id) : null;
    const guildId = rowGuild && rowGuild !== "0" ? rowGuild : keyGuild && keyGuild !== "0" ? keyGuild : null;
    return { row, guildId };
}

async function guildIdForChannel(channelId) {
    if (!channelId) return null;
    const known = channelGuilds.get(String(channelId));
    if (known !== undefined) return known || null;
    const { guildId } = await lookupChannel(channelId);
    return guildId;
}

async function guildName(guildId) {
    const guild = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1", pad20(guildId));
    return guild?.properties?.name || guild?.name || null;
}

async function describeLocation(channelId, guildId, channelType) {
    const { row } = await lookupChannel(channelId);
    const type = channelType ?? (row?.type != null ? Number(row.type) : null);
    if (type === CHANNEL_DM) return "Direct message";
    if (type === CHANNEL_GROUP_DM) return (row?.name && String(row.name).trim()) || "Group DM";
    const chName = row?.name ? `#${row.name}` : "Unknown channel";
    if (!guildId) return chName;
    const gName = await guildName(guildId);
    return gName ? `${chName} · ${gName}` : chName;
}

async function loadBlockedFromCache() {
    const rows = await sqlRows(
        "SELECT json_extract(CAST(v AS TEXT), '$.user_id') AS id, " +
        "json_extract(CAST(v AS TEXT), '$.type') AS type FROM relationships"
    );
    for (const r of rows) {
        const id = plainId(r.id);
        if (id && Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
    }
}

// --- Banner ---

function summarizeMessage(msg) {
    const text = typeof msg?.content === "string" ? msg.content.trim() : "";
    if (text) return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
    if (Array.isArray(msg?.attachments) && msg.attachments.length) return "Attachment";
    if (Array.isArray(msg?.sticker_items) && msg.sticker_items.length) return "Sticker";
    if (Array.isArray(msg?.embeds) && msg.embeds.length) return "Embed";
    return "";
}

function avatarUrl(author) {
    const id = author?.id != null ? String(author.id) : null;
    if (!id) return undefined;
    const hash = author.avatar;
    if (typeof hash === "string" && /^[a-zA-Z0-9_]+$/.test(hash)) {
        return `https://cdn.discordapp.com/avatars/${id}/${hash}.png?size=80`;
    }
    try {
        const index = Number((BigInt(id) >> 22n) % 6n);
        return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
    } catch {
        return undefined;
    }
}

function displayName(msg) {
    const nick = msg.member?.nick;
    if (typeof nick === "string" && nick.trim()) return nick.trim();
    return msg.author?.global_name || msg.author?.username || "Someone";
}

function jumpTo(guildId, channelId, messageId) {
    const path = `${guildId || "@me"}/${channelId}/${messageId}`;
    try {
        if (typeof phoenix.ui.openUrl === "function") {
            phoenix.ui.openUrl(`discord://-/channels/${path}`);
            return;
        }
    } catch {}
    phoenix.ui.copy(`https://discord.com/channels/${path}`);
    phoenix.ui.toast("Message link copied");
}

function showBanner(msg, guildId, location) {
    const messageId = String(msg.id);
    const channelId = String(msg.channel_id);
    const secs = Number.isFinite(settings.durationSeconds) ? Math.max(0, settings.durationSeconds) : 0;
    const preview = summarizeMessage(msg);
    const options = {
        title: displayName(msg),
        body: preview ? `${location}\n${preview}` : location,
        image: avatarUrl(msg.author),
        imageShape: "circle",
        durationMs: secs > 0 ? Math.round(secs * 1000) : 0,
        onPress() {
            banners.delete(messageId);
            jumpTo(guildId, channelId, messageId);
        },
    };
    if (myStatus === "dnd") options.accent = DND_ACCENT;
    const dismiss = phoenix.ui.notify(options);
    if (typeof dismiss === "function") {
        if (banners.size >= BANNER_LIMIT) {
            const oldest = banners.keys().next().value;
            if (oldest !== undefined) banners.delete(oldest);
        }
        banners.set(messageId, dismiss);
    }
}

function dismissAllBanners() {
    for (const dismiss of banners.values()) {
        try {
            dismiss();
        } catch {}
    }
    banners.clear();
}

// --- Message handling ---

function isMentioned(msg, me) {
    if (msg.mention_everyone) return true;
    if (Array.isArray(msg.mentions) && msg.mentions.some((u) => u && String(u.id) === me)) return true;
    return false;
}

async function handleMessage(msg) {
    if (!alive || !msg || msg.id == null || msg.channel_id == null || !msg.author?.id) return;
    const messageId = String(msg.id);
    const channelId = String(msg.channel_id);
    const authorId = String(msg.author.id);
    const guildId = msg.guild_id != null ? String(msg.guild_id) : null;
    remember(channelGuilds, channelId, guildId || "", CHANNEL_GUILD_LIMIT);

    if (seenMessages.has(messageId)) return;
    if (!shouldBypassStatus()) return;

    const me = await ensureCurrentUser();
    if (me && authorId === me) return;
    if (blockedUsers.has(authorId)) return;
    if (settings.ignoreBots && (msg.author.bot || msg.webhook_id != null)) return;
    if (settings.respectSilentMessages && (Number(msg.flags) & SILENT_FLAG) !== 0) return;

    const userMatch = hasId("user", authorId);
    const channelMatch = hasId("channel", channelId);
    let guildMatch = guildId != null && hasId("guild", guildId);
    if (guildMatch && !userMatch && !channelMatch && settings.requireMentionInGuilds) {
        guildMatch = me != null && isMentioned(msg, me);
    }
    if (!userMatch && !channelMatch && !guildMatch) return;

    const selected = await getSelectedChannelId();
    if (selected && selected === channelId) return;

    const channelType = msg.channel_type != null ? Number(msg.channel_type) : null;
    const location = await describeLocation(channelId, guildId, channelType);
    if (!alive || seenMessages.has(messageId)) return;
    rememberSeen(messageId);
    showBanner(msg, guildId, location);
}

// --- Gateway listeners ---

const gw = phoenix.gateway || {};

if (gw.ready) {
    phoenix.on(gw.ready, (payload) => {
        if (payload?.user?.id) currentUserId = String(payload.user.id);
        const fromSessions = statusFromSessions(payload?.sessions);
        if (fromSessions) setMyStatus(fromSessions, "ready.sessions");
        else {
            const fromSettings = statusFromSettingsObject(payload?.user_settings);
            if (fromSettings) setMyStatus(fromSettings, "ready.user_settings");
        }
        if (Array.isArray(payload?.relationships)) {
            blockedUsers.clear();
            for (const r of payload.relationships) {
                const id = r?.id != null ? String(r.id) : r?.user?.id != null ? String(r.user.id) : null;
                if (id && Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
            }
        }
        if (!myStatus) refreshStatusFromSettings().catch(() => {});
    });
}

if (gw.sessionsReplace) {
    phoenix.on(gw.sessionsReplace, (payload) => {
        const list = Array.isArray(payload) ? payload : payload?.sessions;
        const st = statusFromSessions(list);
        if (st) setMyStatus(st, "sessions_replace");
    });
}

if (gw.presenceUpdate) {
    phoenix.on(gw.presenceUpdate, (payload) => {
        const uid = payload?.user?.id != null ? String(payload.user.id) : null;
        if (!uid || !currentUserId || uid !== currentUserId) return;
        setMyStatus(payload.status, "presence_update");
    });
}

if (gw.userSettingsProtoUpdate) {
    phoenix.on(gw.userSettingsProtoUpdate, (payload) => {
        const st = statusFromSettingsObject(payload);
        if (st) setMyStatus(st, "user_settings_proto_update");
        else refreshStatusFromSettings().catch(() => {});
    });
}

if (gw.userSettingsUpdate) {
    phoenix.on(gw.userSettingsUpdate, (payload) => {
        const st = statusFromSettingsObject(payload);
        if (st) setMyStatus(st, "user_settings_update");
    });
}

if (gw.relationshipAdd) {
    phoenix.on(gw.relationshipAdd, (r) => {
        const id = r?.id != null ? String(r.id) : r?.user?.id != null ? String(r.user.id) : null;
        if (!id) return;
        if (Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
        else blockedUsers.delete(id);
    });
}

if (gw.relationshipRemove) {
    phoenix.on(gw.relationshipRemove, (r) => {
        if (r?.id != null) blockedUsers.delete(String(r.id));
    });
}

if (gw.messageCreate) {
    phoenix.on(gw.messageCreate, (msg) => {
        handleMessage(msg).catch((err) => phoenix.log.error("messageCreate:", err));
    });
} else {
    phoenix.log.warn("MESSAGE_CREATE gateway handle not found in this Phoenix build");
}

// --- Message context submenu ---

const removers = [];

async function toggleFromMenu(kind, ctx) {
    const msg = ctx?.message;
    const channelId = ctx?.channelId != null ? String(ctx.channelId) : msg?.channel_id != null ? String(msg.channel_id) : null;
    let id = null;
    let label = "";
    if (kind === "user") {
        const author = msg?.author;
        id = author?.id != null ? String(author.id) : null;
        if (!id) {
            phoenix.ui.toast("Could not find the message author");
            return;
        }
        const me = await ensureCurrentUser(ctx);
        if (me && id === me) {
            phoenix.ui.toast("That is your own message");
            return;
        }
        label = author.global_name || author.username || id;
    } else if (kind === "channel") {
        id = channelId;
        if (!id) {
            phoenix.ui.toast("Could not find the channel");
            return;
        }
        label = "this channel";
    } else {
        const fromMsg = msg?.guild_id != null ? String(msg.guild_id) : null;
        id = fromMsg || (await guildIdForChannel(channelId));
        if (!id) {
            phoenix.ui.toast("This message is not in a server");
            return;
        }
        label = (await guildName(id)) || "this server";
    }
    if (!alive) return;
    const added = setMembership(kind, id);
    phoenix.ui.toast(added ? `Bypass on for ${label}` : `Bypass off for ${label}`);
}

if (typeof phoenix.ui?.addMessageAction === "function") {
    removers.push(
        phoenix.ui.addMessageAction({
            label: "Bypass Status",
            children: [
                { label: "Toggle Bypass for Author", onPress: (ctx) => runToggle("user", ctx) },
                { label: "Toggle Bypass for Channel", onPress: (ctx) => runToggle("channel", ctx) },
                { label: "Toggle Bypass for Server", onPress: (ctx) => runToggle("guild", ctx) },
            ],
        })
    );
}

function runToggle(kind, ctx) {
    toggleFromMenu(kind, ctx).catch((err) => {
        phoenix.log.error("toggle:", err);
        phoenix.ui.toast("Could not update the bypass list");
    });
}

// --- /bypass command ---

const KIND_ALIASES = {
    user: "user", users: "user", author: "user", u: "user",
    channel: "channel", channels: "channel", c: "channel", dm: "channel",
    server: "guild", servers: "guild", guild: "guild", guilds: "guild", s: "guild", g: "guild",
};

const USAGE = [
    "Usage:",
    "/bypass [list]: show the allowlists and your current status",
    "/bypass add|remove|toggle user|channel|server [id or mention]",
    "  (channel/server without an id uses the current one)",
    "/bypass clear user|channel|server|all",
].join("\n");

async function formatList(kind) {
    const ids = readList(kind);
    if (ids.length === 0) return `${KINDS[kind].plural}: none`;
    const lines = [`${KINDS[kind].plural} (${ids.length}):`];
    for (const id of ids) {
        let name = null;
        if (kind === "user") {
            const u = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ? LIMIT 1", pad20(id));
            name = u?.global_name || u?.username || null;
        } else if (kind === "channel") {
            const { row } = await lookupChannel(id);
            name = row?.name ? (Number(row.type) === CHANNEL_GROUP_DM ? row.name : `#${row.name}`) : null;
        } else {
            name = await guildName(id);
        }
        lines.push(name ? `• ${name} (${id})` : `• ${id}`);
    }
    return lines.join("\n");
}

async function statusSummary() {
    const st = myStatus || "unknown";
    const mode = settings.onlyWhenDnd ? "only while on Do Not Disturb" : "in every status";
    const active = shouldBypassStatus() ? "active" : "inactive";
    return `Status: ${st}. Bypass banners show ${mode} (currently ${active}).`;
}

async function runBypassCommand(args, ctx) {
    const opts = ctx?.options || {};
    // Desktop fills `ctx.options`; when it does, skipped options must not shift onto the next word.
    const hasOptions = Object.keys(opts).length > 0;
    const words = !hasOptions && typeof args === "string" ? args.trim().split(/\s+/).filter(Boolean) : [];
    const action = String(opts.action ?? words[0] ?? "list").toLowerCase();
    const rawKind = opts.type ?? words[1];
    const rawId = opts.id ?? words[2];

    if (action === "list" || action === "ls") {
        const parts = [await statusSummary()];
        for (const kind of KIND_NAMES) parts.push(await formatList(kind));
        replyLocal(ctx, parts.join("\n\n"));
        return;
    }
    if (action === "help") {
        replyLocal(ctx, USAGE);
        return;
    }

    if (action === "clear") {
        const target = String(rawKind ?? "").toLowerCase();
        const kinds = target === "all" ? KIND_NAMES : KIND_ALIASES[target] ? [KIND_ALIASES[target]] : null;
        if (!kinds) {
            replyLocal(ctx, USAGE);
            return;
        }
        for (const kind of kinds) writeList(kind, []);
        replyLocal(ctx, target === "all" ? "Cleared every bypass list" : `Cleared bypass ${KINDS[kinds[0]].noun}s`);
        return;
    }

    if (action !== "add" && action !== "remove" && action !== "rm" && action !== "toggle") {
        replyLocal(ctx, USAGE);
        return;
    }

    let kind = rawKind != null ? KIND_ALIASES[String(rawKind).toLowerCase()] : null;
    let idText = rawId;
    // Allow `/bypass add <@id>` or `/bypass add <#id>` without a type word.
    if (!kind && rawKind != null) {
        const m = /^<(@!?|#)(\d+)>$/.exec(String(rawKind));
        if (m) {
            kind = m[1] === "#" ? "channel" : "user";
            idText = m[2];
        }
    }
    if (!kind) {
        replyLocal(ctx, USAGE);
        return;
    }

    let id = idText != null ? normalizeId(idText) : null;
    if (idText != null && !id) {
        replyLocal(ctx, `"${idText}" is not a valid ID`);
        return;
    }
    if (!id && kind === "channel" && ctx?.channelId) id = String(ctx.channelId);
    if (!id && kind === "guild" && ctx?.channelId) id = await guildIdForChannel(String(ctx.channelId));
    if (!id) {
        replyLocal(ctx, kind === "guild" ? "Not in a server; pass a server ID" : `Pass a ${KINDS[kind].noun} ID`);
        return;
    }

    const want = action === "add" ? true : action === "toggle" ? undefined : false;
    const before = hasId(kind, id);
    const now = setMembership(kind, id, want);
    const noun = KINDS[kind].noun;
    if (before === now) {
        replyLocal(ctx, now ? `${noun} ${id} is already on the bypass list` : `${noun} ${id} is not on the bypass list`);
    } else {
        replyLocal(ctx, now ? `Added ${noun} ${id} to the bypass list` : `Removed ${noun} ${id} from the bypass list`);
    }
}

if (typeof phoenix.commands?.register === "function") {
    removers.push(
        phoenix.commands.register({
            name: "bypass",
            description: "Manage BypassStatus allowlists (list, add, remove, toggle, clear)",
            options: [
                { name: "action", description: "list, add, remove, toggle, clear or help", type: "text" },
                { name: "type", description: "user, channel, server (or all for clear)", type: "text" },
                { name: "id", description: "ID or mention; channel/server default to the current one", type: "text" },
            ],
            execute(args, ctx) {
                return runBypassCommand(args, ctx).catch((err) => {
                    phoenix.log.error("/bypass:", err);
                    replyLocal(ctx, "Could not run /bypass");
                });
            },
        })
    );
}

// --- Startup ---

syncAllFromSettings();

(async () => {
    await ensureCurrentUser();
    await loadBlockedFromCache();
    // phoenix.discord.* rejects until the app has made a request of its own, so retry briefly.
    for (let i = 0; i < BOOT_ATTEMPTS && alive && !myStatus; i++) {
        if (await refreshStatusFromSettings()) break;
        await phoenix.sleep(BOOT_RETRY_MS);
    }
})();

phoenix.onUnload(() => {
    alive = false;
    dismissAllBanners();
    seenMessages.clear();
    channelGuilds.clear();
    for (const remove of removers.splice(0)) {
        try {
            remove();
        } catch {}
    }
});
