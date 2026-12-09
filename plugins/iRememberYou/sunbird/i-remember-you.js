// @description Locally archives friends, DMs, group DMs, servers, and people you chat with as a searchable backup
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway

/*
 * IRememberYou - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Equicord's IRememberYou (src/equicordplugins/iRememberYou,
 * Equicord contributors, GPL-3.0-or-later).
 *
 * Passively records friends, DMs, group DMs, servers, server owners, and
 * contacts you communicate with from Phoenix's local cache.sqlite and live
 * Gateway events (zero extra Discord API traffic). Persists a bounded,
 * deduplicated archive in phoenix.storage with 30-second dirty-throttled
 * flushes and a searchable viewer with JSON / Markdown export.
 */

const STORAGE_KEY = "archive";
const ARCHIVE_VERSION = 1;
const FLUSH_INTERVAL_MS = 30000;
const DEFAULT_MAX_USERS = 5000;
const DEFAULT_MAX_SERVERS = 500;
const DEFAULT_MAX_GROUP_DMS = 500;
const MAX_SOURCES_PER_USER = 16;
const KNOWN_USER_CACHE_LIMIT = 8000;
const CHANNEL_GUILD_CACHE_LIMIT = 4000;
const RECENT_MESSAGE_CACHE_LIMIT = 500;
const VIEWER_MAX_USERS = 200;
const VIEWER_MAX_SERVERS = 150;
const VIEWER_MAX_GROUPS = 150;

const RELATIONSHIP_FRIEND = 1;
const CHANNEL_DM = 1;
const CHANNEL_GROUP_DM = 3;

const PRIORITY_SOURCES = ["friend", "chatted", "dm", "group"];

const settings = phoenix.settings.define({
    ignoreBots: {
        type: "switch",
        title: "Ignore bots and webhooks",
        description: "Skip bot accounts and webhook authors when archiving contacts",
        default: true,
    },
    recordGuildInteractions: {
        type: "switch",
        title: "Record server replies and mentions",
        description: "Archive users you reply to or mention in servers (and users who reply to or mention you) with the chatted tag",
        default: true,
    },
    maxUsers: {
        type: "number",
        title: "Max archived users",
        description: "Upper bound on stored users (friends, DMs, and chatted contacts are kept ahead of passive entries)",
        default: DEFAULT_MAX_USERS,
    },
    maxServers: {
        type: "number",
        title: "Max archived servers",
        description: "Upper bound on stored servers",
        default: DEFAULT_MAX_SERVERS,
    },
    maxGroupDms: {
        type: "number",
        title: "Max archived group DMs",
        description: "Upper bound on stored group DMs",
        default: DEFAULT_MAX_GROUP_DMS,
    },
    openViewer: {
        type: "button",
        title: "Open archive viewer",
        description: "Browse, filter, and export your archived users, servers, and group DMs",
        onPress() {
            openArchivePage({ filter: "all", query: "" });
        },
    },
    copyJson: {
        type: "button",
        title: "Copy backup JSON",
        description: "Copy the full archive as formatted JSON to your clipboard",
        onPress() {
            copyJsonExport();
        },
    },
    copyMarkdown: {
        type: "button",
        title: "Copy readable Markdown",
        description: "Copy a human-readable Markdown backup to your clipboard",
        onPress() {
            copyMarkdownExport();
        },
    },
    saveNow: {
        type: "button",
        title: "Save archive now",
        description: "Immediately flush pending archive changes to Sunbird storage",
        onPress() {
            const wrote = flushArchive(true);
            phoenix.ui?.toast?.(wrote ? "Saved IRememberYou archive" : "Could not save archive");
        },
    },
});

let alive = true;
let dirty = false;
let lastFlushAt = 0;

/** @type {string | null} */
let currentUserId = null;

/** @type {any} */
let activePageHandle = null;

/** @type {(() => void)[]} */
const removers = [];

/**
 * In-memory user metadata lookup cache (bounded) used to enrich ID-only
 * relationships, DM recipients, server owners, and replies.
 * @type {Map<string, { username: string | null, globalName: string | null, bot: boolean }>}
 */
const knownUsers = new Map();

/**
 * Known DM and group DM channels keyed by channelId.
 * @type {Map<string, { type: number, name: string | null, recipientIds: string[] }>}
 */
const dmChannels = new Map();

/**
 * Bounded channelId -> guildId lookup learned from cache.sqlite and gateway events.
 * @type {Map<string, string>}
 */
const channelGuildMap = new Map();

/**
 * Bounded messageId -> { authorId, author } lookup for reply target resolution.
 * @type {Map<string, { authorId: string, author: any }>}
 */
const recentMessages = new Map();

// --- Small utilities (QuickJS-safe) ---

function pad20(id) {
    const clean = String(id).trim();
    return clean.length >= 20 ? clean : "0".repeat(20 - clean.length) + clean;
}

function plainId(raw) {
    if (raw == null) return null;
    const tail = String(raw).split(":").pop()?.trim() || "";
    if (!/^\d{1,20}$/.test(tail)) return null;
    const stripped = tail.replace(/^0+(?=\d)/, "");
    return stripped === "0" ? null : stripped;
}

function cleanString(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function clampBound(value, fallback, min, max) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(num)));
}

function getMaxUsers() {
    return clampBound(settings.maxUsers, DEFAULT_MAX_USERS, 10, 25000);
}

function getMaxServers() {
    return clampBound(settings.maxServers, DEFAULT_MAX_SERVERS, 5, 5000);
}

function getMaxGroupDms() {
    return clampBound(settings.maxGroupDms, DEFAULT_MAX_GROUP_DMS, 5, 5000);
}

function boundedSet(map, key, value, limit) {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= limit) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
}

function formatDate(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "unknown";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "unknown";
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

function formatDateTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "never";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "never";
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    return `${formatDate(ms)} ${hh}:${mm} UTC`;
}

function escapeMarkdownCell(text) {
    if (text == null) return "";
    return String(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") {
        ctx.reply(text);
    } else {
        phoenix.ui?.toast?.(text);
    }
}

// --- Archive model & persistence ---

function createEmptyArchive() {
    return {
        version: ARCHIVE_VERSION,
        updatedAt: 0,
        users: {},
        servers: {},
        groupDms: {},
    };
}

function normalizeSources(rawSources) {
    const out = [];
    if (Array.isArray(rawSources)) {
        for (const item of rawSources) {
            const s = cleanString(item);
            if (s && !out.includes(s)) out.push(s);
        }
    }
    return capSources(out);
}

function capSources(sources) {
    if (sources.length <= MAX_SOURCES_PER_USER) return sources;
    const priority = [];
    const rest = [];
    for (const s of sources) {
        if (PRIORITY_SOURCES.includes(s)) priority.push(s);
        else rest.push(s);
    }
    const keepRest = Math.max(0, MAX_SOURCES_PER_USER - priority.length);
    return priority.concat(rest.slice(rest.length - keepRest));
}

function normalizeRecipientIds(rawIds) {
    const out = [];
    if (!Array.isArray(rawIds)) return out;
    for (const raw of rawIds) {
        const id = plainId(raw);
        if (id && id !== currentUserId && !out.includes(id)) out.push(id);
    }
    return out;
}

function sanitizeArchive(raw) {
    const base = createEmptyArchive();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;

    const now = Date.now();
    if (Number.isFinite(raw.updatedAt) && raw.updatedAt > 0) {
        base.updatedAt = raw.updatedAt;
    }

    if (raw.users && typeof raw.users === "object" && !Array.isArray(raw.users)) {
        for (const [k, entry] of Object.entries(raw.users)) {
            if (!entry || typeof entry !== "object") continue;
            const id = plainId(entry.id ?? k);
            if (!id) continue;
            const firstSeen = Number.isFinite(entry.firstSeen) && entry.firstSeen > 0 ? entry.firstSeen : now;
            const lastSeenRaw = Number.isFinite(entry.lastSeen) && entry.lastSeen > 0 ? entry.lastSeen : firstSeen;
            base.users[id] = {
                id,
                username: cleanString(entry.username),
                globalName: cleanString(entry.globalName ?? entry.global_name),
                nickname: cleanString(entry.nickname),
                firstSeen: Math.min(firstSeen, lastSeenRaw),
                lastSeen: Math.max(firstSeen, lastSeenRaw),
                sources: normalizeSources(entry.sources),
            };
        }
    }

    if (raw.servers && typeof raw.servers === "object" && !Array.isArray(raw.servers)) {
        for (const [k, entry] of Object.entries(raw.servers)) {
            if (!entry || typeof entry !== "object") continue;
            const id = plainId(entry.id ?? k);
            if (!id) continue;
            const firstSeen = Number.isFinite(entry.firstSeen) && entry.firstSeen > 0 ? entry.firstSeen : now;
            const lastSeenRaw = Number.isFinite(entry.lastSeen) && entry.lastSeen > 0 ? entry.lastSeen : firstSeen;
            base.servers[id] = {
                id,
                name: cleanString(entry.name),
                ownerId: plainId(entry.ownerId ?? entry.owner_id),
                firstSeen: Math.min(firstSeen, lastSeenRaw),
                lastSeen: Math.max(firstSeen, lastSeenRaw),
            };
        }
    }

    if (raw.groupDms && typeof raw.groupDms === "object" && !Array.isArray(raw.groupDms)) {
        for (const [k, entry] of Object.entries(raw.groupDms)) {
            if (!entry || typeof entry !== "object") continue;
            const id = plainId(entry.id ?? k);
            if (!id) continue;
            const firstSeen = Number.isFinite(entry.firstSeen) && entry.firstSeen > 0 ? entry.firstSeen : now;
            const lastSeenRaw = Number.isFinite(entry.lastSeen) && entry.lastSeen > 0 ? entry.lastSeen : firstSeen;
            base.groupDms[id] = {
                id,
                name: cleanString(entry.name),
                recipientIds: normalizeRecipientIds(entry.recipientIds ?? entry.recipient_ids),
                firstSeen: Math.min(firstSeen, lastSeenRaw),
                lastSeen: Math.max(firstSeen, lastSeenRaw),
            };
        }
    }

    return base;
}

let archive = createEmptyArchive();
try {
    archive = sanitizeArchive(phoenix.storage?.get?.(STORAGE_KEY));
    lastFlushAt = archive.updatedAt || 0;
} catch (err) {
    phoenix.log?.warn?.("Failed to load stored archive:", err);
    archive = createEmptyArchive();
}

function userPriorityScore(user) {
    const sources = Array.isArray(user?.sources) ? user.sources : [];
    if (sources.includes("friend")) return 3;
    if (sources.includes("chatted") || sources.includes("dm")) return 2;
    if (sources.includes("group")) return 1;
    return 0;
}

function pruneMapByRecency(recordMap, maxCount, scoreFn) {
    const keys = Object.keys(recordMap);
    if (keys.length <= maxCount) return false;
    keys.sort((a, b) => {
        const ea = recordMap[a];
        const eb = recordMap[b];
        if (scoreFn) {
            const sa = scoreFn(ea);
            const sb = scoreFn(eb);
            if (sa !== sb) return sa - sb; // lower priority evicted first
        }
        const la = ea?.lastSeen || 0;
        const lb = eb?.lastSeen || 0;
        if (la !== lb) return la - lb; // oldest lastSeen evicted first
        return a < b ? -1 : a > b ? 1 : 0;
    });
    const toRemove = keys.length - maxCount;
    for (let i = 0; i < toRemove; i++) {
        delete recordMap[keys[i]];
    }
    return toRemove > 0;
}

function pruneArchive() {
    let changed = false;
    if (pruneMapByRecency(archive.users, getMaxUsers(), userPriorityScore)) changed = true;
    if (pruneMapByRecency(archive.servers, getMaxServers(), null)) changed = true;
    if (pruneMapByRecency(archive.groupDms, getMaxGroupDms(), null)) changed = true;
    return changed;
}

function flushArchive(force = false) {
    if (!force && !dirty) return false;
    pruneArchive();
    const now = Date.now();
    archive.version = ARCHIVE_VERSION;
    archive.updatedAt = now;
    try {
        phoenix.storage.set(STORAGE_KEY, archive);
        dirty = false;
        lastFlushAt = now;
        return true;
    } catch (err) {
        phoenix.log?.error?.("Failed to persist archive:", err);
        return false;
    }
}

// --- Recording & deduplication ---

function setCurrentUserId(rawId) {
    const id = plainId(rawId);
    if (!id) return null;
    if (currentUserId === id) return currentUserId;
    currentUserId = id;
    if (archive.users[id]) {
        delete archive.users[id];
        dirty = true;
    }
    for (const gdm of Object.values(archive.groupDms)) {
        const idx = gdm.recipientIds.indexOf(id);
        if (idx !== -1) {
            gdm.recipientIds.splice(idx, 1);
            dirty = true;
        }
    }
    return currentUserId;
}

function cacheKnownUser(rawUser, fallbackId) {
    if (!rawUser || typeof rawUser !== "object") return null;
    const id = plainId(rawUser.id ?? fallbackId);
    if (!id) return null;
    const prev = knownUsers.get(id);
    const username = cleanString(rawUser.username) ?? prev?.username ?? null;
    const globalName = cleanString(rawUser.global_name ?? rawUser.globalName) ?? prev?.globalName ?? null;
    const bot = rawUser.bot === true || (rawUser.bot === undefined && !!prev?.bot);
    const info = { username, globalName, bot };
    boundedSet(knownUsers, id, info, KNOWN_USER_CACHE_LIMIT);

    // Enrich an already-archived user if metadata improved.
    const existing = archive.users[id];
    if (existing && id !== currentUserId) {
        if (settings.ignoreBots && bot) return info;
        if (username && existing.username !== username) {
            existing.username = username;
            dirty = true;
        }
        if (globalName && existing.globalName !== globalName) {
            existing.globalName = globalName;
            dirty = true;
        }
    }
    return info;
}

function recordUser(opts) {
    if (!opts) return null;
    const rawUser = opts.user && typeof opts.user === "object" ? opts.user : null;
    const id = plainId(opts.id ?? rawUser?.id);
    if (!id) return null;
    if (currentUserId && id === currentUserId) return null;

    if (rawUser) cacheKnownUser(rawUser, id);
    const cached = knownUsers.get(id);

    const isBot = opts.bot === true || rawUser?.bot === true || cached?.bot === true;
    if (settings.ignoreBots && isBot) return null;

    const now = Number.isFinite(opts.timestamp) && opts.timestamp > 0 ? opts.timestamp : Date.now();
    const username = cleanString(opts.username ?? rawUser?.username) ?? cached?.username ?? null;
    const globalName = cleanString(opts.globalName ?? rawUser?.global_name ?? rawUser?.globalName) ?? cached?.globalName ?? null;
    const nickname = cleanString(opts.nickname);
    const softNickname = cleanString(opts.softNickname);

    const incomingSources = [];
    if (typeof opts.source === "string") {
        const s = cleanString(opts.source);
        if (s) incomingSources.push(s);
    }
    if (Array.isArray(opts.sources)) {
        for (const item of opts.sources) {
            const s = cleanString(item);
            if (s && !incomingSources.includes(s)) incomingSources.push(s);
        }
    }

    let entry = archive.users[id];
    let changed = false;

    if (!entry) {
        entry = {
            id,
            username,
            globalName,
            nickname: nickname ?? softNickname ?? null,
            firstSeen: now,
            lastSeen: now,
            sources: capSources(incomingSources),
        };
        archive.users[id] = entry;
        changed = true;
    } else {
        if (username && entry.username !== username) {
            entry.username = username;
            changed = true;
        }
        if (globalName && entry.globalName !== globalName) {
            entry.globalName = globalName;
            changed = true;
        }
        if (nickname && entry.nickname !== nickname) {
            entry.nickname = nickname;
            changed = true;
        } else if (softNickname && !entry.nickname) {
            entry.nickname = softNickname;
            changed = true;
        }
        if (now < entry.firstSeen) {
            entry.firstSeen = now;
            changed = true;
        }
        if (now > entry.lastSeen) {
            entry.lastSeen = now;
            changed = true;
        }
        for (const src of incomingSources) {
            if (!entry.sources.includes(src)) {
                entry.sources.push(src);
                changed = true;
            }
        }
        if (entry.sources.length > MAX_SOURCES_PER_USER) {
            entry.sources = capSources(entry.sources);
            changed = true;
        }
    }

    if (changed) {
        if (Object.keys(archive.users).length > getMaxUsers()) {
            pruneMapByRecency(archive.users, getMaxUsers(), userPriorityScore);
        }
        dirty = true;
    }

    return archive.users[id] || null;
}

function renameGuildSourceTags(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    const oldTag = `guild:${oldName}`;
    const newTag = `guild:${newName}`;
    for (const user of Object.values(archive.users)) {
        const idx = user.sources.indexOf(oldTag);
        if (idx === -1) continue;
        if (user.sources.includes(newTag)) {
            user.sources.splice(idx, 1);
        } else {
            user.sources[idx] = newTag;
        }
        dirty = true;
    }
}

function recordServer(rawGuild, fallbackId, timestamp) {
    if (!rawGuild || typeof rawGuild !== "object") return null;
    const props = rawGuild.properties && typeof rawGuild.properties === "object" ? rawGuild.properties : rawGuild;
    const id = plainId(rawGuild.id ?? props.id ?? fallbackId);
    if (!id) return null;

    const now = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now();
    const name = cleanString(props.name ?? rawGuild.name);
    const ownerId = plainId(props.owner_id ?? rawGuild.owner_id ?? props.ownerId ?? rawGuild.ownerId);

    let entry = archive.servers[id];
    let changed = false;

    if (!entry) {
        entry = {
            id,
            name,
            ownerId,
            firstSeen: now,
            lastSeen: now,
        };
        archive.servers[id] = entry;
        changed = true;
    } else {
        if (name && entry.name !== name) {
            const oldName = entry.name;
            entry.name = name;
            changed = true;
            if (oldName) renameGuildSourceTags(oldName, name);
        }
        if (ownerId && entry.ownerId !== ownerId) {
            entry.ownerId = ownerId;
            changed = true;
        }
        if (now < entry.firstSeen) {
            entry.firstSeen = now;
            changed = true;
        }
        if (now > entry.lastSeen) {
            entry.lastSeen = now;
            changed = true;
        }
    }

    if (changed) {
        if (Object.keys(archive.servers).length > getMaxServers()) {
            pruneMapByRecency(archive.servers, getMaxServers(), null);
        }
        dirty = true;
    }

    // Cache guild members and channel -> guild mappings for later resolution.
    const members = rawGuild.members ?? props.members;
    if (Array.isArray(members)) {
        for (const m of members) {
            if (m?.user) cacheKnownUser(m.user);
        }
    }
    const channels = rawGuild.channels ?? props.channels;
    if (Array.isArray(channels)) {
        for (const ch of channels) {
            const chId = plainId(ch?.id);
            if (chId) boundedSet(channelGuildMap, chId, id, CHANNEL_GUILD_CACHE_LIMIT);
        }
    }

    // Archive server owner with guild source.
    if (ownerId && ownerId !== currentUserId) {
        const guildSource = `guild:${entry.name || id}`;
        const ownerRecord = recordUser({
            id: ownerId,
            source: guildSource,
            timestamp: now,
        });
        if (ownerRecord && !ownerRecord.username && !ownerRecord.globalName) {
            enrichUserFromSql(ownerId);
        }
    }

    return archive.servers[id] || null;
}

function extractChannelRecipients(ch) {
    const byId = new Map();
    if (Array.isArray(ch?.recipient_ids)) {
        for (const raw of ch.recipient_ids) {
            const id = plainId(raw);
            if (id && id !== currentUserId) byId.set(id, null);
        }
    }
    if (Array.isArray(ch?.recipients)) {
        for (const u of ch.recipients) {
            const id = plainId(u?.id ?? u);
            if (!id || id === currentUserId) continue;
            if (u && typeof u === "object") {
                cacheKnownUser(u, id);
                byId.set(id, u);
            } else if (!byId.has(id)) {
                byId.set(id, null);
            }
        }
    }
    return byId;
}

function recordPrivateChannel(ch, fallbackChannelId, timestamp) {
    if (!ch || typeof ch !== "object") return null;
    const type = Number(ch.type);
    if (type !== CHANNEL_DM && type !== CHANNEL_GROUP_DM) return null;

    const channelId = plainId(ch.id ?? fallbackChannelId);
    if (!channelId) return null;

    const now = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now();
    const recipientsMap = extractChannelRecipients(ch);
    const recipientIds = Array.from(recipientsMap.keys());
    const name = cleanString(ch.name);

    dmChannels.set(channelId, {
        type,
        name,
        recipientIds,
    });

    if (type === CHANNEL_DM) {
        for (const [uid, userObj] of recipientsMap.entries()) {
            const rec = recordUser({
                id: uid,
                user: userObj,
                source: "dm",
                timestamp: now,
            });
            if (rec && !rec.username && !rec.globalName) {
                enrichUserFromSql(uid);
            }
        }
        return dmChannels.get(channelId);
    }

    // Group DM (type === 3)
    let entry = archive.groupDms[channelId];
    let changed = false;

    if (!entry) {
        entry = {
            id: channelId,
            name,
            recipientIds: recipientIds.slice(),
            firstSeen: now,
            lastSeen: now,
        };
        archive.groupDms[channelId] = entry;
        changed = true;
    } else {
        if (name && entry.name !== name) {
            entry.name = name;
            changed = true;
        }
        for (const uid of recipientIds) {
            if (!entry.recipientIds.includes(uid)) {
                entry.recipientIds.push(uid);
                changed = true;
            }
        }
        if (now < entry.firstSeen) {
            entry.firstSeen = now;
            changed = true;
        }
        if (now > entry.lastSeen) {
            entry.lastSeen = now;
            changed = true;
        }
    }

    if (changed) {
        if (Object.keys(archive.groupDms).length > getMaxGroupDms()) {
            pruneMapByRecency(archive.groupDms, getMaxGroupDms(), null);
        }
        dirty = true;
    }

    for (const [uid, userObj] of recipientsMap.entries()) {
        const rec = recordUser({
            id: uid,
            user: userObj,
            source: "group",
            timestamp: now,
        });
        if (rec && !rec.username && !rec.globalName) {
            enrichUserFromSql(uid);
        }
    }

    return archive.groupDms[channelId] || null;
}

function recordRelationship(rel, fallbackKey, timestamp) {
    if (!rel || typeof rel !== "object") return null;
    if (Number(rel.type) !== RELATIONSHIP_FRIEND) return null;
    const id = plainId(rel.user_id ?? rel.id ?? rel.user?.id ?? fallbackKey);
    if (!id || id === currentUserId) return null;

    const rec = recordUser({
        id,
        user: rel.user && typeof rel.user === "object" ? rel.user : null,
        nickname: cleanString(rel.nickname),
        source: "friend",
        timestamp,
    });
    if (rec && !rec.username && !rec.globalName) {
        enrichUserFromSql(id);
    }
    return rec;
}

// --- Phoenix cache.sqlite bootstrap & lookups ---

async function sqlRows(query, ...args) {
    if (typeof phoenix.stores?.sql !== "function") return [];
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

function parseRowJson(row) {
    const raw = row?.v;
    if (typeof raw !== "string") return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

async function ensureCurrentUser(ctx) {
    if (currentUserId) return currentUserId;
    if (ctx?.currentUserId) return setCurrentUserId(ctx.currentUserId);
    const me = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ? LIMIT 1", "me");
    if (!alive) return null;
    if (me?.id != null) return setCurrentUserId(me.id);
    return null;
}

/** @type {Set<string>} */
const inFlightSqlUsers = new Set();

function enrichUserFromSql(userId) {
    if (!alive || !userId || typeof phoenix.stores?.sql !== "function") return;
    if (knownUsers.has(userId) || inFlightSqlUsers.has(userId)) return;
    inFlightSqlUsers.add(userId);
    sqlJson("SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ? LIMIT 1", pad20(userId))
        .then((u) => {
            if (!alive || !u) return;
            cacheKnownUser(u, userId);
        })
        .catch(() => {})
        .finally(() => {
            inFlightSqlUsers.delete(userId);
        });
}

async function lookupChannelFromSql(channelId) {
    const rows = await sqlRows(
        "SELECT k, CAST(v AS TEXT) AS v FROM channels WHERE k LIKE ? LIMIT 1",
        `%:${pad20(channelId)}`
    );
    if (!alive || rows.length === 0) return null;
    const row = rows[0];
    const ch = parseRowJson(row);
    if (!ch || typeof ch !== "object") return null;

    const keyParts = typeof row.k === "string" ? row.k.split(":") : [];
    const keyGuild = keyParts.length >= 2 ? plainId(keyParts[0]) : null;
    const guildId = plainId(ch.guild_id) ?? keyGuild;
    const type = ch.type != null ? Number(ch.type) : null;

    if (type === CHANNEL_DM || type === CHANNEL_GROUP_DM) {
        recordPrivateChannel(ch, channelId, Date.now());
    } else if (guildId) {
        boundedSet(channelGuildMap, channelId, guildId, CHANNEL_GUILD_CACHE_LIMIT);
    }
    return { ch, type, guildId };
}

async function lookupGuildName(guildId) {
    if (!guildId) return null;
    const existing = archive.servers[guildId];
    if (existing?.name) return existing.name;
    const raw = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1", pad20(guildId));
    if (!alive || !raw) return null;
    const srv = recordServer(raw, guildId, Date.now());
    return srv?.name ?? null;
}

async function bootstrapFromCache() {
    if (!alive || typeof phoenix.stores?.sql !== "function") return;
    const now = Date.now();

    await ensureCurrentUser();
    if (!alive) return;

    // 1. Load cached users into lookup map (and enrich any already-archived users).
    const userRows = await sqlRows("SELECT k, CAST(v AS TEXT) AS v FROM users");
    if (!alive) return;
    for (const row of userRows) {
        const u = parseRowJson(row);
        if (!u) continue;
        cacheKnownUser(u, plainId(row.k));
    }

    // 2. Load friends from relationships table.
    const relRows = await sqlRows("SELECT k, CAST(v AS TEXT) AS v FROM relationships");
    if (!alive) return;
    for (const row of relRows) {
        const rel = parseRowJson(row);
        if (!rel) continue;
        recordRelationship(rel, plainId(row.k), now);
    }

    // 3. Load servers and their owners from guilds table.
    const guildRows = await sqlRows("SELECT k, CAST(v AS TEXT) AS v FROM guilds");
    if (!alive) return;
    for (const row of guildRows) {
        const g = parseRowJson(row);
        if (!g) continue;
        recordServer(g, plainId(row.k), now);
    }

    // 4. Load DMs, group DMs, and channel -> guild map from channels table.
    const channelRows = await sqlRows("SELECT k, CAST(v AS TEXT) AS v FROM channels");
    if (!alive) return;
    for (const row of channelRows) {
        const ch = parseRowJson(row);
        if (!ch) continue;
        const keyParts = typeof row.k === "string" ? row.k.split(":") : [];
        const keyGuild = keyParts.length >= 2 ? plainId(keyParts[0]) : null;
        const keyChannel = keyParts.length >= 1 ? plainId(keyParts[keyParts.length - 1]) : null;
        const chId = plainId(ch.id ?? keyChannel);
        if (!chId) continue;

        const type = Number(ch.type);
        if (type === CHANNEL_DM || type === CHANNEL_GROUP_DM) {
            recordPrivateChannel(ch, chId, now);
        } else {
            const gId = plainId(ch.guild_id) ?? keyGuild;
            if (gId) boundedSet(channelGuildMap, chId, gId, CHANNEL_GUILD_CACHE_LIMIT);
        }
    }
}

// --- Gateway message handling ---

async function handleMessageCreate(msg) {
    if (!alive || !msg || typeof msg !== "object") return;
    const channelId = plainId(msg.channel_id ?? msg.channelId);
    const authorId = plainId(msg.author?.id);
    if (!channelId || !authorId) return;

    const now = Date.now();
    const me = await ensureCurrentUser();
    if (!alive) return;

    if (msg.author) cacheKnownUser(msg.author, authorId);
    if (msg.referenced_message?.author) {
        cacheKnownUser(msg.referenced_message.author);
    }
    if (Array.isArray(msg.mentions)) {
        for (const m of msg.mentions) {
            if (m && typeof m === "object") cacheKnownUser(m);
        }
    }

    const msgId = plainId(msg.id);
    if (msgId) {
        boundedSet(recentMessages, msgId, { authorId, author: msg.author || null }, RECENT_MESSAGE_CACHE_LIMIT);
    }

    if (settings.ignoreBots && (msg.author?.bot === true || msg.webhook_id != null)) {
        return;
    }

    let guildId = plainId(msg.guild_id ?? msg.guildId) ?? channelGuildMap.get(channelId) ?? null;
    let dmInfo = dmChannels.get(channelId) || null;

    if (!guildId && !dmInfo) {
        const looked = await lookupChannelFromSql(channelId);
        if (!alive) return;
        if (looked) {
            guildId = looked.guildId;
            dmInfo = dmChannels.get(channelId) || null;
        }
    }

    const isDm = !guildId && (dmInfo?.type === CHANNEL_DM || Number(msg.channel_type) === CHANNEL_DM || (!dmInfo && msg.guild_id == null));
    const isGroupDm = !guildId && (dmInfo?.type === CHANNEL_GROUP_DM || Number(msg.channel_type) === CHANNEL_GROUP_DM);

    // Resolve reply target if this message is a reply.
    let replyTargetId = plainId(msg.referenced_message?.author?.id);
    let replyTargetUser = msg.referenced_message?.author || null;
    if (!replyTargetId && msg.message_reference?.message_id) {
        const refId = plainId(msg.message_reference.message_id);
        const cachedRef = refId ? recentMessages.get(refId) : null;
        if (cachedRef) {
            replyTargetId = cachedRef.authorId;
            replyTargetUser = cachedRef.author;
        }
    }

    const mentionsList = Array.isArray(msg.mentions) ? msg.mentions : [];
    const mentionsMe = !!(me && mentionsList.some((u) => plainId(u?.id ?? u) === me));
    const interactionUserId = plainId(msg.interaction_metadata?.user?.id ?? msg.interaction?.user?.id);
    const interactsWithMe = !!(me && (replyTargetId === me || mentionsMe || interactionUserId === me));

    // 1. Direct Message (1-on-1 DM)
    if (isDm && !isGroupDm) {
        if (me && authorId === me) {
            const partnerIds = dmInfo?.recipientIds || [];
            for (const pid of partnerIds) {
                if (pid === me) continue;
                const rec = recordUser({
                    id: pid,
                    sources: ["dm", "chatted"],
                    timestamp: now,
                });
                if (rec && !rec.username && !rec.globalName) enrichUserFromSql(pid);
            }
        } else {
            recordUser({
                id: authorId,
                user: msg.author,
                sources: ["dm", "chatted"],
                timestamp: now,
            });
            if (!dmInfo) {
                dmChannels.set(channelId, { type: CHANNEL_DM, name: null, recipientIds: [authorId] });
            } else if (!dmInfo.recipientIds.includes(authorId)) {
                dmInfo.recipientIds.push(authorId);
            }
        }
        return;
    }

    // 2. Group DM
    if (isGroupDm) {
        const existingGroup = archive.groupDms[channelId];
        if (existingGroup) {
            if (now > existingGroup.lastSeen) {
                existingGroup.lastSeen = now;
                dirty = true;
            }
            if (authorId !== me && !existingGroup.recipientIds.includes(authorId)) {
                existingGroup.recipientIds.push(authorId);
                dirty = true;
            }
        }
        if (me && authorId === me) {
            if (replyTargetId && replyTargetId !== me) {
                recordUser({
                    id: replyTargetId,
                    user: replyTargetUser,
                    sources: ["group", "chatted"],
                    timestamp: now,
                });
            }
            for (const u of mentionsList) {
                const uid = plainId(u?.id ?? u);
                if (!uid || uid === me) continue;
                recordUser({
                    id: uid,
                    user: typeof u === "object" ? u : null,
                    sources: ["group", "chatted"],
                    timestamp: now,
                });
            }
        } else {
            recordUser({
                id: authorId,
                user: msg.author,
                sources: ["group", "chatted"],
                timestamp: now,
            });
        }
        return;
    }

    // 3. Guild message interactions
    if (guildId && settings.recordGuildInteractions) {
        const gName = await lookupGuildName(guildId);
        if (!alive) return;
        const guildTag = `guild:${gName || guildId}`;

        if (me && authorId === me) {
            // You replied to or mentioned someone in a server.
            if (replyTargetId && replyTargetId !== me) {
                recordUser({
                    id: replyTargetId,
                    user: replyTargetUser,
                    sources: [guildTag, "chatted"],
                    timestamp: now,
                });
            }
            for (const u of mentionsList) {
                const uid = plainId(u?.id ?? u);
                if (!uid || uid === me) continue;
                recordUser({
                    id: uid,
                    user: typeof u === "object" ? u : null,
                    sources: [guildTag, "chatted"],
                    timestamp: now,
                });
            }
        } else if (interactsWithMe) {
            // Someone replied to you, mentioned you, or triggered an interaction with you.
            recordUser({
                id: authorId,
                user: msg.author,
                softNickname: cleanString(msg.member?.nick),
                sources: [guildTag, "chatted"],
                timestamp: now,
            });
        }
    }
}

// --- Gateway subscriptions ---

function listen(eventName, handler) {
    const signal = phoenix.gateway?.[eventName];
    if (!signal) return;
    const remove = phoenix.on(signal, (payload) => {
        if (!alive) return;
        try {
            const res = handler(payload);
            if (res && typeof res.catch === "function") {
                res.catch((err) => phoenix.log?.warn?.(`gateway ${eventName} error:`, err));
            }
        } catch (err) {
            phoenix.log?.warn?.(`gateway ${eventName} handler failed:`, err);
        }
    });
    if (typeof remove === "function") removers.push(remove);
}

listen("ready", (payload) => {
    const now = Date.now();
    if (payload?.user?.id) setCurrentUserId(payload.user.id);
    if (Array.isArray(payload?.users)) {
        for (const u of payload.users) cacheKnownUser(u);
    }
    if (Array.isArray(payload?.relationships)) {
        for (const r of payload.relationships) recordRelationship(r, null, now);
    }
    if (Array.isArray(payload?.private_channels)) {
        for (const ch of payload.private_channels) recordPrivateChannel(ch, null, now);
    }
    if (Array.isArray(payload?.guilds)) {
        for (const g of payload.guilds) recordServer(g, null, now);
    }
});

listen("guildCreate", (payload) => {
    recordServer(payload, null, Date.now());
});

listen("guildUpdate", (payload) => {
    recordServer(payload, null, Date.now());
});

listen("relationshipAdd", (payload) => {
    recordRelationship(payload, null, Date.now());
});

listen("channelCreate", (payload) => {
    const chId = plainId(payload?.id);
    if (!chId) return;
    const type = Number(payload?.type);
    if (type === CHANNEL_DM || type === CHANNEL_GROUP_DM) {
        recordPrivateChannel(payload, chId, Date.now());
    } else {
        const gId = plainId(payload?.guild_id ?? payload?.guildId);
        if (gId) boundedSet(channelGuildMap, chId, gId, CHANNEL_GUILD_CACHE_LIMIT);
    }
});

listen("channelUpdate", (payload) => {
    const chId = plainId(payload?.id);
    if (!chId) return;
    const type = Number(payload?.type);
    if (type === CHANNEL_DM || type === CHANNEL_GROUP_DM) {
        recordPrivateChannel(payload, chId, Date.now());
    }
});

listen("messageCreate", (payload) => handleMessageCreate(payload));

// --- Querying, formatting & exports ---

function displayNameForId(userId) {
    const archived = archive.users[userId];
    if (archived) {
        return archived.nickname || archived.globalName || archived.username || `User ${userId}`;
    }
    const cached = knownUsers.get(userId);
    if (cached) {
        return cached.globalName || cached.username || `User ${userId}`;
    }
    return `User ${userId}`;
}

function computeStats() {
    const users = Object.values(archive.users);
    let friends = 0;
    let chatted = 0;
    let dms = 0;
    for (const u of users) {
        if (u.sources.includes("friend")) friends++;
        if (u.sources.includes("chatted")) chatted++;
        if (u.sources.includes("dm")) dms++;
    }
    return {
        users: users.length,
        friends,
        chatted,
        dms,
        servers: Object.keys(archive.servers).length,
        groupDms: Object.keys(archive.groupDms).length,
    };
}

function buildExportPayload() {
    const stats = computeStats();
    return {
        schema: "i-remember-you/v1",
        exportedAt: new Date().toISOString(),
        counts: stats,
        users: archive.users,
        servers: archive.servers,
        groupDms: archive.groupDms,
    };
}

function exportJson() {
    return JSON.stringify(buildExportPayload(), null, 2);
}

function exportMarkdown() {
    const stats = computeStats();
    const users = Object.values(archive.users).sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));
    const servers = Object.values(archive.servers).sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));
    const groups = Object.values(archive.groupDms).sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));

    const lines = [
        "# IRememberYou Backup",
        "",
        `- Exported: ${new Date().toISOString()}`,
        `- Users: ${stats.users} (${stats.friends} friends, ${stats.chatted} chatted, ${stats.dms} DMs)`,
        `- Servers: ${stats.servers}`,
        `- Group DMs: ${stats.groupDms}`,
        "",
        `## Users (${users.length})`,
        "",
    ];

    if (users.length === 0) {
        lines.push("_None archived yet._", "");
    } else {
        lines.push("| Display Name | Username | Nickname | User ID | Sources | First Seen | Last Seen |");
        lines.push("|---|---|---|---|---|---|---|");
        for (const u of users) {
            const display = u.globalName || u.username || "";
            const uname = u.username ? `@${u.username}` : "";
            lines.push(
                `| ${escapeMarkdownCell(display)} | ${escapeMarkdownCell(uname)} | ${escapeMarkdownCell(u.nickname || "")} | \`${u.id}\` | ${escapeMarkdownCell(u.sources.join(", "))} | ${formatDate(u.firstSeen)} | ${formatDate(u.lastSeen)} |`
            );
        }
        lines.push("");
    }

    lines.push(`## Servers (${servers.length})`, "");
    if (servers.length === 0) {
        lines.push("_None archived yet._", "");
    } else {
        lines.push("| Name | Server ID | Owner | First Seen | Last Seen |");
        lines.push("|---|---|---|---|---|");
        for (const s of servers) {
            const ownerLabel = s.ownerId ? `${displayNameForId(s.ownerId)} (\`${s.ownerId}\`)` : "";
            lines.push(
                `| ${escapeMarkdownCell(s.name || "Unknown Server")} | \`${s.id}\` | ${escapeMarkdownCell(ownerLabel)} | ${formatDate(s.firstSeen)} | ${formatDate(s.lastSeen)} |`
            );
        }
        lines.push("");
    }

    lines.push(`## Group DMs (${groups.length})`, "");
    if (groups.length === 0) {
        lines.push("_None archived yet._", "");
    } else {
        lines.push("| Name | Channel ID | Recipients | Last Seen |");
        lines.push("|---|---|---|---|");
        for (const g of groups) {
            const members = g.recipientIds.map((uid) => `${displayNameForId(uid)} (${uid})`).join(", ");
            lines.push(
                `| ${escapeMarkdownCell(g.name || "Unnamed Group DM")} | \`${g.id}\` | ${escapeMarkdownCell(members)} | ${formatDate(g.lastSeen)} |`
            );
        }
        lines.push("");
    }

    return lines.join("\n");
}

function copyJsonExport() {
    const json = exportJson();
    phoenix.ui.copy(json);
    const stats = computeStats();
    phoenix.ui?.toast?.(`Copied JSON backup (${stats.users} users, ${stats.servers} servers, ${stats.groupDms} group DMs)`);
    return json;
}

function copyMarkdownExport() {
    const md = exportMarkdown();
    phoenix.ui.copy(md);
    const stats = computeStats();
    phoenix.ui?.toast?.(`Copied Markdown backup (${stats.users} users, ${stats.servers} servers, ${stats.groupDms} group DMs)`);
    return md;
}

function matchesQuery(haystackParts, queryLower) {
    if (!queryLower) return true;
    for (const part of haystackParts) {
        if (part && String(part).toLowerCase().includes(queryLower)) return true;
    }
    return false;
}

function filterUsers(filter, queryLower) {
    const out = [];
    for (const u of Object.values(archive.users)) {
        if (filter === "friends" && !u.sources.includes("friend")) continue;
        if (filter === "chatted" && !u.sources.includes("chatted")) continue;
        if (filter === "dms" && !u.sources.includes("dm")) continue;
        if (filter === "servers" || filter === "groups") continue;
        if (queryLower && !matchesQuery([u.id, u.username, u.globalName, u.nickname, u.sources.join(" ")], queryLower)) {
            continue;
        }
        out.push(u);
    }
    out.sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));
    return out;
}

function filterServers(filter, queryLower) {
    if (filter !== "all" && filter !== "servers") return [];
    const out = [];
    for (const s of Object.values(archive.servers)) {
        const ownerName = s.ownerId ? displayNameForId(s.ownerId) : "";
        if (queryLower && !matchesQuery([s.id, s.name, s.ownerId, ownerName], queryLower)) {
            continue;
        }
        out.push(s);
    }
    out.sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));
    return out;
}

function filterGroupDms(filter, queryLower) {
    if (filter !== "all" && filter !== "groups") return [];
    const out = [];
    for (const g of Object.values(archive.groupDms)) {
        const memberNames = g.recipientIds.map(displayNameForId).join(" ");
        if (queryLower && !matchesQuery([g.id, g.name, g.recipientIds.join(" "), memberNames], queryLower)) {
            continue;
        }
        out.push(g);
    }
    out.sort((a, b) => (b.lastSeen - a.lastSeen) || (a.id < b.id ? -1 : 1));
    return out;
}

function formatUserLine(u) {
    const primary = u.globalName || u.username || `User ${u.id}`;
    const handle = u.username && u.username !== primary ? ` (@${u.username})` : "";
    const nick = u.nickname ? ` [nick: ${u.nickname}]` : "";
    const tags = u.sources.length ? `[${u.sources.join(", ")}]` : "[]";
    return `${primary}${handle}${nick} · ID: ${u.id} · ${tags} · ${formatDate(u.firstSeen)} → ${formatDate(u.lastSeen)}`;
}

function formatServerLine(s) {
    const owner = s.ownerId ? `${displayNameForId(s.ownerId)} (${s.ownerId})` : "unknown";
    return `${s.name || "Unknown Server"} · ID: ${s.id} · Owner: ${owner} · ${formatDate(s.firstSeen)} → ${formatDate(s.lastSeen)}`;
}

function formatGroupDmLine(g) {
    const names = g.recipientIds.map(displayNameForId).join(", ");
    const count = g.recipientIds.length;
    return `${g.name || "Unnamed Group DM"} · ID: ${g.id} · ${count} recipient${count === 1 ? "" : "s"}${names ? ` (${names})` : ""} · last seen ${formatDate(g.lastSeen)}`;
}

// --- Viewer UI (phoenix.ui.openPage with graceful fallback) ---

function closeActivePage() {
    const handle = activePageHandle;
    activePageHandle = null;
    if (!handle) return;
    try {
        if (typeof handle === "function") handle();
        else if (typeof handle.close === "function") handle.close();
        else if (typeof handle.remove === "function") handle.remove();
    } catch {}
}

async function promptForSearch(currentFilter, currentQuery) {
    if (!alive) return;
    if (typeof phoenix.ui?.prompt === "function") {
        try {
            const value = await phoenix.ui.prompt({
                title: "Search IRememberYou Archive",
                placeholder: "Username, display name, ID, server, or tag (friend, chatted, dm)",
                defaultValue: currentQuery || "",
            });
            if (!alive || value == null) return;
            openArchivePage({ filter: currentFilter, query: String(value).trim(), reuseHandle: true });
            return;
        } catch {}
    }

    if (typeof phoenix.ui?.choose === "function") {
        const topServers = Object.values(archive.servers)
            .sort((a, b) => b.lastSeen - a.lastSeen)
            .slice(0, 8);
        const choices = [
            { label: "Show All", filter: "all", query: "" },
            { label: "Friends only", filter: "friends", query: "" },
            { label: "Chatted contacts only", filter: "chatted", query: "" },
            { label: "DM contacts only", filter: "dms", query: "" },
            { label: "Servers only", filter: "servers", query: "" },
            { label: "Group DMs only", filter: "groups", query: "" },
        ];
        for (const s of topServers) {
            if (!s.name) continue;
            choices.push({ label: `Server: ${s.name}`, filter: "all", query: `guild:${s.name}` });
        }
        try {
            const idx = await phoenix.ui.choose({
                title: "Filter Archive (or use /remember <query>)",
                options: choices.map((c) => c.label),
            });
            if (!alive || idx == null || idx < 0 || idx >= choices.length) return;
            const picked = choices[idx];
            openArchivePage({ filter: picked.filter, query: picked.query, reuseHandle: true });
            return;
        } catch {}
    }

    phoenix.ui?.toast?.("Use /remember <query> to search by name, ID, or server");
}

function buildViewerSections(filter, query) {
    const queryLower = query.toLowerCase();
    const stats = computeStats();
    const users = filterUsers(filter, queryLower);
    const servers = filterServers(filter, queryLower);
    const groups = filterGroupDms(filter, queryLower);

    const viewLabel = query ? `${filter} · query "${query}"` : filter;
    const savedLine = dirty
        ? `Last saved: ${formatDateTime(lastFlushAt)} (unsaved changes pending)`
        : `Last saved: ${formatDateTime(lastFlushAt)}`;

    const summaryLines = [
        `Users: ${stats.users} total (${stats.friends} friends · ${stats.chatted} chatted · ${stats.dms} DMs)`,
        `Servers: ${stats.servers} · Group DMs: ${stats.groupDms}`,
        `View: ${viewLabel} · ${savedLine}`,
        "Tip: Use /remember <query> to search any name, ID, server, or tag.",
    ];

    const actionButtons = [
        {
            label: "Copy JSON",
            onPress() {
                if (!alive) return;
                copyJsonExport();
            },
        },
        {
            label: "Copy Markdown",
            onPress() {
                if (!alive) return;
                copyMarkdownExport();
            },
        },
        {
            label: "Search / Filter",
            onPress() {
                if (!alive) return;
                promptForSearch(filter, query);
            },
        },
        {
            label: "All",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "all", query, reuseHandle: true });
            },
        },
        {
            label: "Friends",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "friends", query, reuseHandle: true });
            },
        },
        {
            label: "Chatted",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "chatted", query, reuseHandle: true });
            },
        },
        {
            label: "Servers",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "servers", query, reuseHandle: true });
            },
        },
        {
            label: "Group DMs",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "groups", query, reuseHandle: true });
            },
        },
    ];

    if (filter !== "all" || query) {
        actionButtons.push({
            label: "Clear Filter",
            onPress() {
                if (!alive) return;
                openArchivePage({ filter: "all", query: "", reuseHandle: true });
            },
        });
    }

    if (dirty) {
        actionButtons.push({
            label: "Save Now",
            onPress() {
                if (!alive) return;
                flushArchive(true);
                phoenix.ui?.toast?.("Saved IRememberYou archive");
                openArchivePage({ filter, query, reuseHandle: true });
            },
        });
    }

    const sections = [
        { type: "text", title: "Archive Summary", text: summaryLines.join("\n") },
        { type: "buttons", title: "Actions & Filters", buttons: actionButtons },
    ];

    if (filter !== "servers" && filter !== "groups") {
        const shownUsers = users.slice(0, VIEWER_MAX_USERS);
        const userLines = shownUsers.map(formatUserLine);
        if (users.length > shownUsers.length) {
            userLines.push("", `... showing ${shownUsers.length} of ${users.length} matching users. Use /remember <query> or Copy JSON/Markdown for the full list.`);
        }
        sections.push({
            type: "code",
            title: `Users (${users.length})`,
            text: userLines.length ? userLines.join("\n") : "No matching users.",
            monospace: true,
            highlight: false,
        });
    }

    if (filter === "all" || filter === "servers") {
        const shownServers = servers.slice(0, VIEWER_MAX_SERVERS);
        const serverLines = shownServers.map(formatServerLine);
        if (servers.length > shownServers.length) {
            serverLines.push("", `... showing ${shownServers.length} of ${servers.length} matching servers.`);
        }
        sections.push({
            type: "code",
            title: `Servers (${servers.length})`,
            text: serverLines.length ? serverLines.join("\n") : "No matching servers.",
            monospace: true,
            highlight: false,
        });
    }

    if (filter === "all" || filter === "groups") {
        const shownGroups = groups.slice(0, VIEWER_MAX_GROUPS);
        const groupLines = shownGroups.map(formatGroupDmLine);
        if (groups.length > shownGroups.length) {
            groupLines.push("", `... showing ${shownGroups.length} of ${groups.length} matching group DMs.`);
        }
        sections.push({
            type: "code",
            title: `Group DMs (${groups.length})`,
            text: groupLines.length ? groupLines.join("\n") : "No matching group DMs.",
            monospace: true,
            highlight: false,
        });
    }

    return sections;
}

function openArchivePage(options = {}) {
    if (!alive) return;
    const filter = options.filter || "all";
    const query = typeof options.query === "string" ? options.query.trim() : "";
    const reuseHandle = !!options.reuseHandle;
    const title = query ? `IRememberYou · "${query}"` : "IRememberYou Archive";
    const sections = buildViewerSections(filter, query);

    if (typeof phoenix.ui?.openPage === "function") {
        if (reuseHandle && activePageHandle && typeof activePageHandle.update === "function") {
            try {
                activePageHandle.update({ title, sections });
                return;
            } catch {}
        }
        closeActivePage();
        try {
            activePageHandle = phoenix.ui.openPage({ title, sections });
        } catch (err) {
            phoenix.log?.error?.("openPage failed:", err);
        }
        return;
    }

    if (typeof phoenix.ui?.showSheet === "function") {
        const text = sections
            .filter((s) => s.type === "text" || s.type === "code")
            .map((s) => `${s.title}\n${s.text}`)
            .join("\n\n");
        phoenix.ui
            .showSheet({
                title,
                text,
                monospace: true,
                options: ["Copy JSON", "Copy Markdown", "Close"],
            })
            .then((picked) => {
                if (!alive) return;
                if (picked === 0) copyJsonExport();
                else if (picked === 1) copyMarkdownExport();
            })
            .catch(() => {});
        return;
    }

    const stats = computeStats();
    phoenix.ui?.toast?.(`IRememberYou: ${stats.users} users, ${stats.servers} servers, ${stats.groupDms} group DMs`);
}

// --- /remember slash command ---

const COMMAND_USAGE = [
    "IRememberYou commands:",
    "/remember — open the searchable archive viewer",
    "/remember <query> — open the archive filtered by name, ID, server, or tag",
    "/remember friends | chatted | dms | servers | groups — filter by category",
    "/remember json | md — copy full JSON or Markdown backup to clipboard",
    "/remember stats — show archive counts",
    "/remember save — flush pending archive changes immediately",
].join("\n");

const FILTER_ALIASES = {
    all: "all",
    friend: "friends",
    friends: "friends",
    chat: "chatted",
    chatted: "chatted",
    dm: "dms",
    dms: "dms",
    server: "servers",
    servers: "servers",
    guild: "servers",
    guilds: "servers",
    group: "groups",
    groups: "groups",
    groupdm: "groups",
    groupdms: "groups",
};

if (typeof phoenix.commands?.register === "function") {
    removers.push(
        phoenix.commands.register({
            name: "remember",
            description: "Browse, search, or export your IRememberYou contact archive",
            options: [
                { name: "query", description: "Search query or subcommand (friends, chatted, dms, servers, groups, json, md, stats, save)", type: "text", required: false },
            ],
            execute(args, ctx) {
                if (!alive) return;
                if (ctx?.currentUserId) setCurrentUserId(ctx.currentUserId);

                const raw = typeof args === "string"
                    ? args.trim()
                    : Array.isArray(args)
                        ? args.join(" ").trim()
                        : typeof ctx?.options?.query === "string"
                            ? ctx.options.query.trim()
                            : "";

                if (!raw) {
                    openArchivePage({ filter: "all", query: "" });
                    return;
                }

                const parts = raw.split(/\s+/);
                const first = parts[0].toLowerCase();
                const rest = parts.slice(1).join(" ").trim();

                if (first === "help") {
                    replyLocal(ctx, COMMAND_USAGE);
                    return;
                }

                if (first === "stats" || first === "count") {
                    const stats = computeStats();
                    replyLocal(
                        ctx,
                        `IRememberYou archive: ${stats.users} users (${stats.friends} friends, ${stats.chatted} chatted, ${stats.dms} DMs), ${stats.servers} servers, ${stats.groupDms} group DMs. Last saved: ${formatDateTime(lastFlushAt)}${dirty ? " (unsaved changes pending)" : ""}.`
                    );
                    return;
                }

                if (first === "save" || first === "flush") {
                    const wrote = flushArchive(true);
                    replyLocal(ctx, wrote ? "Saved IRememberYou archive." : "Could not save IRememberYou archive.");
                    return;
                }

                if (first === "json" || (first === "export" && rest.toLowerCase() === "json")) {
                    copyJsonExport();
                    replyLocal(ctx, "Copied IRememberYou JSON backup to clipboard.");
                    return;
                }

                if (
                    first === "md"
                    || first === "markdown"
                    || (first === "export" && (rest.toLowerCase() === "md" || rest.toLowerCase() === "markdown"))
                ) {
                    copyMarkdownExport();
                    replyLocal(ctx, "Copied IRememberYou Markdown backup to clipboard.");
                    return;
                }

                if (first === "search" || first === "find") {
                    openArchivePage({ filter: "all", query: rest });
                    return;
                }

                if (FILTER_ALIASES[first]) {
                    openArchivePage({ filter: FILTER_ALIASES[first], query: rest });
                    return;
                }

                openArchivePage({ filter: "all", query: raw });
            },
        })
    );
}

// --- Background bootstrap & 30s dirty flush loop ---

async function flushLoop() {
    if (typeof phoenix.sleep !== "function") return;
    while (alive) {
        try {
            await phoenix.sleep(FLUSH_INTERVAL_MS);
        } catch {
            break;
        }
        if (!alive) break;
        if (dirty) {
            flushArchive(false);
        }
    }
}

bootstrapFromCache().catch((err) => {
    phoenix.log?.warn?.("cache.sqlite bootstrap failed:", err);
});

flushLoop();

// --- Clean unload ---

phoenix.onUnload(() => {
    alive = false;
    if (dirty) {
        flushArchive(true);
    }
    closeActivePage();
    for (const remove of removers) {
        try {
            remove();
        } catch {}
    }
    removers.length = 0;
    knownUsers.clear();
    dmChannels.clear();
    channelGuildMap.clear();
    recentMessages.clear();
    inFlightSqlUsers.clear();
});
