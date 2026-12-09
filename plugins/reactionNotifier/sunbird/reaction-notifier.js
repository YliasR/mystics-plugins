// @description Shows an in-app banner when someone reacts to your message: who, which emoji, and where
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read

/*
 * ReactionNotifier - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Shows a native desktop banner when someone reacts to one of your messages,
 * merging multiple reactions on the same message and letting you jump straight
 * to it on click.
 */

const PREVIEW_CHARS = 120;
const RECENT_MSG_LIMIT = 500;
const USER_CACHE_LIMIT = 2000;
const RELATIONSHIP_BLOCKED = 2;
const CHANNEL_DM = 1;
const CHANNEL_GROUP_DM = 3;

const settings = phoenix.settings.define({
    showWhen: {
        type: "select",
        title: "When to show a banner",
        description: "Sunbird cannot read OS window focus yet, so choose between hiding only for the open channel or always showing.",
        options: [
            { value: "notViewing", label: "Unless I'm looking at that channel" },
            { value: "always", label: "Always" },
        ],
        default: "notViewing",
    },
    durationSeconds: {
        type: "number",
        title: "Banner duration (seconds)",
        description: "0 keeps banners until you click or dismiss them (recommended since timers do not pause while unfocused).",
        default: 0,
    },
    ignoreMuted: {
        type: "switch",
        title: "Ignore muted servers and channels",
        description: "Skip reactions in muted servers, categories, and channels",
        default: false,
    },
    dmsOnly: {
        type: "switch",
        title: "DMs and group DMs only",
        description: "Only notify for reactions in direct messages and group DMs",
        default: false,
    },
    clearAll: {
        type: "button",
        title: "Clear active banners",
        description: "Dismiss all currently visible reaction banners",
        onPress() {
            clearAllToasts();
            phoenix.ui.toast("Cleared reaction banners");
        },
    },
});

/** @type {string | null} */
let currentUserId = null;

/** @type {Set<string>} */
const blockedUsers = new Set();

/** @type {Map<string, string>} userId -> friend nickname */
const friendNicks = new Map();

/** @type {Map<string, { username?: string, globalName?: string, avatar?: string | null }>} */
const userCache = new Map();

/** @type {Map<string, { authorId: string, preview: string | undefined }>} messageId -> info */
const recentMessages = new Map();

/**
 * Per-guild mute settings keyed by guildId (or "null" for DMs).
 * @type {Map<string, { muted: boolean, muteUntil: number | null, overrides: Map<string, { muted: boolean, muteUntil: number | null }> }>}
 */
const guildMuteSettings = new Map();

/**
 * Active reaction banners keyed by messageId.
 * @type {Map<string, {
 *   messageId: string,
 *   channelId: string,
 *   guildId: string | null,
 *   location: string,
 *   preview: string | undefined,
 *   reactors: { userId: string, emojiKey: string, nick?: string | null }[],
 *   emojis: Map<string, { id?: string | null, name: string, animated?: boolean }>,
 *   burst: boolean,
 *   dismiss: (() => void) | null
 * }>}
 */
const activeToasts = new Map();

let alive = true;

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

function rememberUser(user) {
    if (!user || !user.id) return;
    const id = String(user.id);
    if (userCache.size >= USER_CACHE_LIMIT && !userCache.has(id)) {
        const oldest = userCache.keys().next().value;
        if (oldest !== undefined) userCache.delete(oldest);
    }
    const prev = userCache.get(id) || {};
    userCache.set(id, {
        username: user.username ?? prev.username,
        globalName: user.global_name ?? user.globalName ?? prev.globalName,
        avatar: user.avatar !== undefined ? user.avatar : prev.avatar,
    });
}

function summarizeMessage(msg) {
    if (!msg) return undefined;
    const text = typeof msg.content === "string" ? msg.content.trim() : "";
    if (text) return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
    if (Array.isArray(msg.attachments) && msg.attachments.length) return "Attachment";
    if (Array.isArray(msg.sticker_items) && msg.sticker_items.length) return "Sticker";
    if (Array.isArray(msg.embeds) && msg.embeds.length) return "Embed";
    return undefined;
}

function rememberMessage(msg) {
    if (!msg?.id || !msg?.author?.id) return;
    const id = String(msg.id);
    if (recentMessages.size >= RECENT_MSG_LIMIT && !recentMessages.has(id)) {
        const oldest = recentMessages.keys().next().value;
        if (oldest !== undefined) recentMessages.delete(oldest);
    }
    recentMessages.set(id, {
        authorId: String(msg.author.id),
        preview: summarizeMessage(msg),
    });
}

function parseMuteUntil(config) {
    const end = config?.end_time;
    if (!end) return null;
    const ts = Date.parse(end);
    return Number.isFinite(ts) ? ts : null;
}

function isMuteActive(entry, now) {
    if (!entry || !entry.muted) return false;
    if (entry.muteUntil != null && now >= entry.muteUntil) return false;
    return true;
}

function ingestGuildSettingsEntry(entry) {
    if (!entry || typeof entry !== "object") return;
    const key = entry.guild_id != null ? String(entry.guild_id) : "null";
    const overrides = new Map();
    if (Array.isArray(entry.channel_overrides)) {
        for (const ov of entry.channel_overrides) {
            if (!ov?.channel_id) continue;
            overrides.set(String(ov.channel_id), {
                muted: !!ov.muted,
                muteUntil: parseMuteUntil(ov.mute_config),
            });
        }
    }
    guildMuteSettings.set(key, {
        muted: !!entry.muted,
        muteUntil: parseMuteUntil(entry.mute_config),
        overrides,
    });
}

function isMuted(guildId, channelId, parentId) {
    const now = Date.now();
    const gs = guildMuteSettings.get(guildId ? String(guildId) : "null");
    if (!gs) return false;
    const chOv = gs.overrides.get(String(channelId));
    if (chOv) return isMuteActive(chOv, now);
    if (parentId) {
        const catOv = gs.overrides.get(String(parentId));
        if (catOv) return isMuteActive(catOv, now);
    }
    return isMuteActive(gs, now);
}

function avatarUrlFor(userId) {
    const cached = userCache.get(userId);
    const hash = cached?.avatar;
    if (typeof hash === "string" && /^[a-zA-Z0-9_]+$/.test(hash)) {
        return `https://cdn.discordapp.com/avatars/${userId}/${hash}.png?size=80`;
    }
    try {
        const index = Number((BigInt(userId) >> 22n) % 6n);
        return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
    } catch {
        return undefined;
    }
}

function displayNameFor(userId, nick) {
    const cached = userCache.get(userId);
    return (nick && String(nick).trim())
        || friendNicks.get(userId)
        || cached?.globalName
        || cached?.username
        || "Someone";
}

function emojiKey(emoji) {
    return emoji.id ? String(emoji.id) : String(emoji.name || "");
}

function formatEmoji(emoji) {
    if (!emoji) return "";
    return emoji.id ? `:${emoji.name || "emoji"}:` : String(emoji.name || "");
}

// --- Phoenix cache.sqlite queries ---

async function sqlJson(query, ...args) {
    if (!phoenix.stores?.sql) return null;
    try {
        const rows = await phoenix.stores.sql(query, ...args);
        const raw = rows?.[0]?.v;
        if (typeof raw !== "string") return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

async function ensureCurrentUser() {
    if (currentUserId) return currentUserId;
    const me = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "me");
    if (me?.id != null) {
        currentUserId = String(me.id);
        return currentUserId;
    }
    if (phoenix.discord?.me) {
        try {
            const u = await phoenix.discord.me();
            if (u?.id) {
                currentUserId = String(u.id);
                return currentUserId;
            }
        } catch {}
    }
    return null;
}

async function getSelectedChannelId() {
    const selected = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "selected");
    if (!selected || typeof selected !== "object") return null;
    const ch = selected.channel_id ?? selected.channelId ?? selected.channel;
    return ch != null ? plainId(ch) : null;
}

async function loadRelationshipsFromCache() {
    if (!phoenix.stores?.sql) return;
    try {
        const rows = await phoenix.stores.sql(
            "SELECT json_extract(CAST(v AS TEXT), '$.user_id') AS id, " +
            "json_extract(CAST(v AS TEXT), '$.type') AS type, " +
            "json_extract(CAST(v AS TEXT), '$.nickname') AS nickname FROM relationships"
        );
        for (const r of rows || []) {
            const id = plainId(r.id);
            if (!id) continue;
            if (Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
            if (typeof r.nickname === "string" && r.nickname.trim()) {
                friendNicks.set(id, r.nickname.trim());
            }
        }
    } catch {}
}

async function lookupMessage(channelId, messageId) {
    const mem = recentMessages.get(messageId);
    if (mem) return mem;
    const key = `${pad20(channelId)}:${pad20(messageId)}`;
    let msg = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM messages WHERE k = ? LIMIT 1", key);
    if (!msg) {
        msg = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM messages WHERE k LIKE ? LIMIT 1", `%:${pad20(messageId)}`);
    }
    if (!msg) return null;
    const info = {
        authorId: msg.author?.id != null ? String(msg.author.id) : null,
        preview: summarizeMessage(msg),
    };
    if (info.authorId) {
        recentMessages.set(messageId, info);
    }
    return info;
}

async function lookupChannelInfo(channelId, eventGuildId) {
    const ch = await sqlJson(
        "SELECT CAST(v AS TEXT) AS v FROM channels WHERE k LIKE ? LIMIT 1",
        `%:${pad20(channelId)}`
    );
    const type = ch?.type != null ? Number(ch.type) : null;
    const isPrivate = type === CHANNEL_DM || type === CHANNEL_GROUP_DM || (!eventGuildId && ch?.guild_id == null);
    const guildId = eventGuildId
        ? String(eventGuildId)
        : ch?.guild_id != null && String(ch.guild_id) !== "0"
            ? String(ch.guild_id)
            : null;
    const parentId = ch?.parent_id != null ? String(ch.parent_id) : null;

    if (type === CHANNEL_DM) {
        return { location: "Direct message", guildId: null, parentId: null, isPrivate: true };
    }
    if (type === CHANNEL_GROUP_DM) {
        return { location: (ch?.name && String(ch.name).trim()) || "Group DM", guildId: null, parentId: null, isPrivate: true };
    }

    const chName = ch?.name ? `#${ch.name}` : "Unknown channel";
    if (guildId) {
        const guild = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1", pad20(guildId));
        const gName = guild?.properties?.name || guild?.name;
        return {
            location: gName ? `${chName} · ${gName}` : chName,
            guildId,
            parentId,
            isPrivate: false,
        };
    }
    return { location: chName, guildId: null, parentId, isPrivate };
}

async function ensureUserLoaded(userId) {
    if (userCache.has(userId)) return;
    const cached = await sqlJson("SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ? LIMIT 1", pad20(userId));
    if (cached) {
        rememberUser({ id: userId, ...cached });
        return;
    }
    if (phoenix.discord?.get) {
        try {
            const res = await phoenix.discord.get(`/users/${userId}`);
            if (res.ok) {
                const u = res.json();
                if (u?.id) rememberUser(u);
            }
        } catch {}
    }
}

// --- Banner management ---

function clearAllToasts() {
    for (const toast of activeToasts.values()) {
        if (toast.dismiss) {
            try {
                toast.dismiss();
            } catch {}
        }
    }
    activeToasts.clear();
}

function showBanner(toast) {
    if (!alive) return;
    if (toast.dismiss) {
        try {
            toast.dismiss();
        } catch {}
        toast.dismiss = null;
    }

    const seenIds = [];
    const nickByUser = new Map();
    for (let i = toast.reactors.length - 1; i >= 0; i--) {
        const r = toast.reactors[i];
        if (!nickByUser.has(r.userId) && r.nick) nickByUser.set(r.userId, r.nick);
        if (!seenIds.includes(r.userId)) seenIds.push(r.userId);
    }

    const names = seenIds.map((id) => displayNameFor(id, nickByUser.get(id)));
    const who = names.length === 1
        ? names[0]
        : names.length === 2
            ? `${names[0]} and ${names[1]}`
            : `${names[0]} and ${names.length - 1} others`;
    const verb = toast.burst ? "super reacted" : "reacted";
    const emojiList = Array.from(toast.emojis.values()).map(formatEmoji).filter(Boolean).join(" ");
    const latestUserId = seenIds[0];

    const secs = Number.isFinite(settings.durationSeconds) ? Math.max(0, settings.durationSeconds) : 0;
    const durationMs = secs > 0 ? Math.round(secs * 1000) : 0;
    const body = toast.preview ? `${toast.location}\n${toast.preview}` : toast.location;

    toast.dismiss = phoenix.ui.notify({
        title: `${who} ${verb} ${emojiList}`.trim(),
        body,
        image: latestUserId ? avatarUrlFor(latestUserId) : undefined,
        imageShape: "circle",
        durationMs,
        onPress() {
            activeToasts.delete(toast.messageId);
            const path = `${toast.guildId ?? "@me"}/${toast.channelId}/${toast.messageId}`;
            try {
                if (phoenix.ui.openUrl) {
                    phoenix.ui.openUrl(`discord://-/channels/${path}`);
                    return;
                }
            } catch {}
            phoenix.ui.copy(`https://discord.com/channels/${path}`);
            phoenix.ui.toast("Message link copied");
        },
    });
}

async function handleReactionAdd(e) {
    if (!alive || !e || !e.emoji) return;
    const me = await ensureCurrentUser();
    const userId = e.user_id != null ? String(e.user_id) : null;
    const channelId = e.channel_id != null ? String(e.channel_id) : null;
    const messageId = e.message_id != null ? String(e.message_id) : null;
    if (!me || !userId || !channelId || !messageId) return;
    if (userId === me) return;
    if (blockedUsers.has(userId)) return;

    if (e.member?.user) rememberUser(e.member.user);

    let msgAuthorId = e.message_author_id != null ? String(e.message_author_id) : null;
    const cachedMsg = await lookupMessage(channelId, messageId);
    if (!msgAuthorId) msgAuthorId = cachedMsg?.authorId ?? null;
    if (msgAuthorId !== me) return;

    const chInfo = await lookupChannelInfo(channelId, e.guild_id);
    if (settings.dmsOnly && !chInfo.isPrivate) return;
    if (settings.ignoreMuted && isMuted(chInfo.guildId, channelId, chInfo.parentId)) return;

    if (settings.showWhen === "notViewing") {
        const selected = await getSelectedChannelId();
        if (selected && selected === channelId) return;
    }

    await ensureUserLoaded(userId);
    if (!alive) return;

    const key = emojiKey(e.emoji);
    const burst = !!e.burst || Number(e.type) === 1;
    let toast = activeToasts.get(messageId);
    if (toast) {
        toast.reactors = toast.reactors.filter((r) => !(r.userId === userId && r.emojiKey === key));
    } else {
        toast = {
            messageId,
            channelId,
            guildId: chInfo.guildId,
            location: chInfo.location,
            preview: cachedMsg?.preview,
            reactors: [],
            emojis: new Map(),
            burst: false,
            dismiss: null,
        };
        activeToasts.set(messageId, toast);
    }

    toast.reactors.push({ userId, emojiKey: key, nick: e.member?.nick ?? null });
    toast.emojis.set(key, { id: e.emoji.id ?? null, name: e.emoji.name ?? "", animated: !!e.emoji.animated });
    toast.burst = toast.burst || burst;

    showBanner(toast);
}

function handleReactionRemove(e) {
    if (!alive || !e || !e.emoji) return;
    const messageId = e.message_id != null ? String(e.message_id) : null;
    const userId = e.user_id != null ? String(e.user_id) : null;
    if (!messageId || !userId) return;

    const toast = activeToasts.get(messageId);
    if (!toast) return;

    const key = emojiKey(e.emoji);
    toast.reactors = toast.reactors.filter((r) => !(r.userId === userId && r.emojiKey === key));
    if (!toast.reactors.some((r) => r.emojiKey === key)) {
        toast.emojis.delete(key);
    }

    if (toast.reactors.length === 0) {
        if (toast.dismiss) {
            try {
                toast.dismiss();
            } catch {}
        }
        activeToasts.delete(messageId);
    } else {
        showBanner(toast);
    }
}

// --- Gateway listeners ---

if (phoenix.gateway.ready) {
    phoenix.on(phoenix.gateway.ready, (payload) => {
        if (payload?.user?.id) currentUserId = String(payload.user.id);
        if (Array.isArray(payload?.users)) {
            for (const u of payload.users) rememberUser(u);
        }
        if (Array.isArray(payload?.relationships)) {
            blockedUsers.clear();
            for (const r of payload.relationships) {
                const id = r?.id != null ? String(r.id) : r?.user?.id != null ? String(r.user.id) : null;
                if (!id) continue;
                if (r.user) rememberUser(r.user);
                if (Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
                if (typeof r.nickname === "string" && r.nickname.trim()) friendNicks.set(id, r.nickname.trim());
            }
        }
        const ugs = payload?.user_guild_settings?.entries ?? payload?.user_guild_settings;
        if (Array.isArray(ugs)) {
            for (const entry of ugs) ingestGuildSettingsEntry(entry);
        }
    });
}

if (phoenix.gateway.userGuildSettingsUpdate) {
    phoenix.on(phoenix.gateway.userGuildSettingsUpdate, (entry) => {
        ingestGuildSettingsEntry(entry);
    });
}

if (phoenix.gateway.relationshipAdd) {
    phoenix.on(phoenix.gateway.relationshipAdd, (r) => {
        const id = r?.id != null ? String(r.id) : r?.user?.id != null ? String(r.user.id) : null;
        if (!id) return;
        if (r.user) rememberUser(r.user);
        if (Number(r.type) === RELATIONSHIP_BLOCKED) blockedUsers.add(id);
        else blockedUsers.delete(id);
        if (typeof r.nickname === "string" && r.nickname.trim()) friendNicks.set(id, r.nickname.trim());
        else friendNicks.delete(id);
    });
}

if (phoenix.gateway.relationshipRemove) {
    phoenix.on(phoenix.gateway.relationshipRemove, (r) => {
        const id = r?.id != null ? String(r.id) : null;
        if (!id) return;
        blockedUsers.delete(id);
        friendNicks.delete(id);
    });
}

if (phoenix.gateway.messageCreate) {
    phoenix.on(phoenix.gateway.messageCreate, (msg) => {
        if (msg?.author) rememberUser(msg.author);
        rememberMessage(msg);
    });
}

if (phoenix.gateway.messageReactionAdd) {
    phoenix.on(phoenix.gateway.messageReactionAdd, (e) => {
        handleReactionAdd(e).catch((err) => phoenix.log.error("reactionAdd:", err));
    });
} else {
    phoenix.log.warn("MESSAGE_REACTION_ADD gateway handle not found in this Phoenix build");
}

if (phoenix.gateway.messageReactionRemove) {
    phoenix.on(phoenix.gateway.messageReactionRemove, (e) => {
        try {
            handleReactionRemove(e);
        } catch (err) {
            phoenix.log.error("reactionRemove:", err);
        }
    });
}

const removeClearCommand = phoenix.commands.register({
    name: "clearreactions",
    description: "Dismiss all active ReactionNotifier banners",
    execute() {
        const count = activeToasts.size;
        clearAllToasts();
        phoenix.ui.toast(count ? `Cleared ${count} reaction banner${count === 1 ? "" : "s"}` : "No active reaction banners");
    },
});

// Bootstrap from cache.sqlite if enabled after READY already fired.
(async () => {
    await ensureCurrentUser();
    await loadRelationshipsFromCache();
})();

phoenix.onUnload(() => {
    alive = false;
    clearAllToasts();
    try {
        removeClearCommand();
    } catch {}
});
