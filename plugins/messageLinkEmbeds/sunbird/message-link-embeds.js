// @description Shows a preview of Discord message links: author, text, channel and time
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read messages

/*
 * MessageLinkEmbeds - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Vencord's MessageLinkEmbeds (Vencord contributors, GPL-3.0-or-later).
 * When a message contains a link to another Discord message, the linked message
 * is looked up in Phoenix's local cache.sqlite first and only fetched from the
 * API when it is not cached (at most two requests in flight). The preview is
 * drawn as a text line under the message, or, in embed mode, as a synthetic
 * Discord embed injected into the message locally.
 */

const CACHE_LIMIT = 300;
const MESSAGE_STATE_LIMIT = 500;
const LOOKUP_MEMO_LIMIT = 500;
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
const ERROR_TTL_MS = 60 * 1000;
const MAX_IN_FLIGHT = 2;
const HARD_MAX_LINKS = 3;
const DEFAULT_MAX_LINKS = 3;
const ACCESSORY_SNIPPET = 120;
const EMBED_SNIPPET = 350;
const MUTED_COLOR = 0xff949ba4;
const EMBED_COLOR = 0x4e5058;
const PREFIX = "↪ ";
const DISCORD_EPOCH = 1420070400000n;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif)(?:$|\?)/i;
const LINK_RE =
    /https?:\/\/(?:(?:www|ptb|canary)\.)?discord(?:app)?\.com\/channels\/(@me|\d{15,21})\/(\d{15,21})\/(\d{15,21})(?![\w])/gi;
const ID_RE = /\d{15,21}/g;

const settings = phoenix.settings.define({
    renderMode: {
        type: "select",
        title: "Preview style",
        description:
            "A text line under the message, or a synthetic Discord embed added to the message locally (falls back to the text line when the embed cannot be applied).",
        options: [
            { value: "accessory", label: "Text line under the message" },
            { value: "embed", label: "Embed (experimental)" },
        ],
        default: "accessory",
        onChange() {
            resetMessages();
        },
    },
    maxLinksPerMessage: {
        type: "number",
        title: "Max links per message",
        description: `How many message links are previewed per message (0 disables, capped at ${HARD_MAX_LINKS}).`,
        default: DEFAULT_MAX_LINKS,
        onChange() {
            resetMessages();
        },
    },
    fetchUncached: {
        type: "switch",
        title: "Fetch uncached messages",
        description: "Ask Discord for linked messages that are not in Phoenix's local cache. Turn off to only preview cached messages.",
        default: true,
        onChange() {
            resetMessages();
        },
    },
    listMode: {
        type: "select",
        title: "List mode",
        description: "Blacklist: never preview for the listed IDs. Whitelist: only preview for the listed IDs.",
        options: [
            { value: "blacklist", label: "Blacklist" },
            { value: "whitelist", label: "Whitelist" },
        ],
        default: "blacklist",
        onChange() {
            resetMessages();
        },
    },
    idList: {
        type: "text",
        title: "Server / channel / user IDs",
        description:
            "IDs separated by spaces, commas or new lines. Matched against the server, channel and author of the message holding the link, and the server and channel it points to.",
        default: "",
        multiline: true,
        onChange() {
            resetMessages();
        },
    },
    clearCache: {
        type: "button",
        title: "Clear preview cache",
        description: "Forget cached previews and failed lookups so links are looked up again.",
        onPress() {
            linkCache.clear();
            channelMemo.clear();
            guildMemo.clear();
            userMemo.clear();
            resetMessages();
            phoenix.ui?.toast?.("Cleared message link preview cache");
        },
    },
});

let alive = true;

/** @type {(() => void)[]} */
const removers = [];
/** @type {(Function & { update?: (id?: string) => void }) | null} */
let accessory = null;

/** Linked message key -> `{ preview }` or `{ missing: true, expires }`, in LRU order. */
const linkCache = new Map();
/** Linked message key -> pending lookup. */
const inFlight = new Map();
/** Message id -> preview state of the message holding links. */
const messageStates = new Map();
/** Channel id -> guild id ("" for DMs), learned from gateway messages. */
const channelGuild = new Map();
const channelMemo = new Map();
const guildMemo = new Map();
const userMemo = new Map();

let activeFetches = 0;
/** @type {((ok: boolean) => void)[]} */
const fetchWaiters = [];

let idListRaw = null;
let idListSet = new Set();

// --- Helpers ---

function pad20(id) {
    const clean = String(id).trim();
    return clean.length >= 20 ? clean : "0".repeat(20 - clean.length) + clean;
}

function str(value) {
    return typeof value === "string" ? value : "";
}

function boundedSet(map, key, value, limit) {
    if (map.has(key)) map.delete(key);
    else if (map.size >= limit) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
}

function snowflakeToIso(id) {
    try {
        const ms = Number((BigInt(String(id)) >> 22n) + DISCORD_EPOCH);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    } catch {
        return null;
    }
}

function maxLinks() {
    const raw = Number(settings.maxLinksPerMessage);
    if (!Number.isFinite(raw)) return DEFAULT_MAX_LINKS;
    return Math.max(0, Math.min(HARD_MAX_LINKS, Math.floor(raw)));
}

function truncate(text, limit) {
    if (text.length <= limit) return text;
    return text.slice(0, limit - 1).trimEnd() + "…";
}

// --- Link parsing ---

/** Blanks out fenced and inline code so links inside it are ignored. Keeps offsets. */
function maskCode(text) {
    const blank = (m) => " ".repeat(m.length);
    return text.replace(/```[\s\S]*?```/g, blank).replace(/``[\s\S]*?``|`[^`]+`/g, blank);
}

/** True when the link at `start..end` is wrapped in `<...>` (embed suppressed). */
function isSuppressed(text, start, end) {
    if (start === 0 || text[start - 1] !== "<") return false;
    let i = end;
    while (i < text.length && text[i] !== ">" && !/\s/.test(text[i])) i++;
    return text[i] === ">";
}

/**
 * Message links in `content`, outside code and `<...>`, de-duplicated, at most `limit`.
 * @returns {{ url: string, guildId: string | null, channelId: string, messageId: string }[]}
 */
function extractLinks(content, limit = HARD_MAX_LINKS) {
    if (typeof content !== "string" || limit <= 0 || content.indexOf("/channels/") === -1) return [];
    const text = maskCode(content);
    const links = [];
    const seen = new Set();
    LINK_RE.lastIndex = 0;
    let m;
    while ((m = LINK_RE.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (isSuppressed(text, start, end)) continue;
        const key = `${m[2]}:${m[3]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({
            url: m[0],
            guildId: m[1] === "@me" ? null : m[1],
            channelId: m[2],
            messageId: m[3],
        });
        if (links.length >= limit) break;
    }
    return links;
}

// --- List filter ---

function listedIds() {
    const raw = str(settings.idList);
    if (raw !== idListRaw) {
        idListRaw = raw;
        idListSet = new Set(raw.match(ID_RE) || []);
    }
    return idListSet;
}

function isAllowed(host, link) {
    const ids = listedIds();
    const candidates = [host.guildId, host.channelId, host.authorId, link.guildId, link.channelId];
    const listed = candidates.some((id) => id && ids.has(String(id)));
    return settings.listMode === "whitelist" ? listed : !listed;
}

// --- cache.sqlite lookups ---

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

async function memoLookup(memo, key, load) {
    if (memo.has(key)) return memo.get(key);
    const value = await load();
    // Misses are not remembered: the row may show up in the cache later.
    if (value != null) boundedSet(memo, key, value, LOOKUP_MEMO_LIMIT);
    return value;
}

function lookupLocalMessage(channelId, messageId) {
    return sqlJson(
        "SELECT CAST(v AS TEXT) AS v FROM messages WHERE k = ? LIMIT 1",
        `${pad20(channelId)}:${pad20(messageId)}`
    );
}

function lookupChannel(guildId, channelId) {
    return memoLookup(channelMemo, channelId, async () => {
        const exact = await sqlJson(
            "SELECT CAST(v AS TEXT) AS v FROM channels WHERE k = ? LIMIT 1",
            `${pad20(guildId || "0")}:${pad20(channelId)}`
        );
        if (exact) return exact;
        return sqlJson(
            "SELECT CAST(v AS TEXT) AS v FROM channels WHERE k LIKE ? LIMIT 1",
            `%:${pad20(channelId)}`
        );
    });
}

function lookupGuild(guildId) {
    if (!guildId) return Promise.resolve(null);
    return memoLookup(guildMemo, guildId, () =>
        sqlJson("SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1", pad20(guildId))
    );
}

function lookupUser(userId) {
    if (!userId) return Promise.resolve(null);
    return memoLookup(userMemo, String(userId), () =>
        sqlJson("SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ? LIMIT 1", pad20(userId))
    );
}

// --- Preview building ---

function userName(user) {
    if (!user || typeof user !== "object") return null;
    return str(user.global_name).trim() || str(user.username).trim() || null;
}

function avatarUrl(user) {
    const id = str(user?.id);
    if (!/^\d+$/.test(id)) return undefined;
    const hash = str(user.avatar);
    if (/^(a_)?[a-f0-9]+$/i.test(hash)) {
        const ext = hash.startsWith("a_") ? "gif" : "png";
        return `https://cdn.discordapp.com/avatars/${id}/${hash}.${ext}?size=64`;
    }
    let index = 0;
    try {
        const disc = Number(user.discriminator);
        index = disc > 0 ? disc % 5 : Number((BigInt(id) >> 22n) % 6n);
    } catch {}
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function firstImage(msg) {
    const attachments = Array.isArray(msg?.attachments) ? msg.attachments : [];
    for (const a of attachments) {
        const url = str(a?.url);
        if (!url) continue;
        if (str(a.content_type).startsWith("image/") || IMAGE_EXT_RE.test(str(a.filename)) || IMAGE_EXT_RE.test(url)) {
            const image = { url };
            if (a.proxy_url) image.proxy_url = a.proxy_url;
            if (Number.isFinite(a.width)) image.width = a.width;
            if (Number.isFinite(a.height)) image.height = a.height;
            return image;
        }
    }
    const embeds = Array.isArray(msg?.embeds) ? msg.embeds : [];
    for (const e of embeds) {
        const media = e?.image || e?.thumbnail;
        if (media && str(media.url)) return { url: media.url, proxy_url: media.proxy_url };
    }
    return null;
}

/** Text standing in for the linked message's content. */
function messageText(msg) {
    let content = str(msg?.content);
    if (!content.trim()) {
        const snapshot = Array.isArray(msg?.message_snapshots) ? msg.message_snapshots[0]?.message : null;
        content = str(snapshot?.content);
    }
    if (content.trim()) return content.trim();
    const embed = Array.isArray(msg?.embeds) ? msg.embeds.find((e) => e && (e.title || e.description)) : null;
    if (embed) return str(embed.title || embed.description).trim();
    const attachments = Array.isArray(msg?.attachments) ? msg.attachments.length : 0;
    if (attachments) return attachments === 1 ? "[Attachment]" : `[${attachments} attachments]`;
    if (Array.isArray(msg?.sticker_items) && msg.sticker_items.length) return "[Sticker]";
    return "[No text]";
}

function channelLabel(channel, link) {
    if (!link.guildId) {
        const type = Number(channel?.type);
        if (type === 3) {
            const name = str(channel?.name).trim();
            if (name) return name;
            const recipients = Array.isArray(channel?.recipients) ? channel.recipients.map(userName).filter(Boolean) : [];
            return recipients.length ? recipients.join(", ") : "Group DM";
        }
        return "Direct Message";
    }
    const name = str(channel?.name).trim();
    return name ? `#${name}` : "#unknown-channel";
}

async function buildPreview(link, msg) {
    let author = msg.author && typeof msg.author === "object" ? msg.author : null;
    if (!userName(author)) {
        const cachedUser = await lookupUser(author?.id ?? msg.author_id);
        if (cachedUser) author = { ...cachedUser, ...(author || {}) };
    }
    const [channel, guild] = await Promise.all([lookupChannel(link.guildId, link.channelId), lookupGuild(link.guildId)]);
    const guildName = str(guild?.name ?? guild?.properties?.name).trim() || null;
    return {
        url: link.url,
        guildId: link.guildId,
        channelId: link.channelId,
        messageId: link.messageId,
        authorName: userName(author) || "Unknown user",
        avatarUrl: author ? avatarUrl(author) : undefined,
        text: messageText(msg),
        image: firstImage(msg),
        channelLabel: channelLabel(channel, link),
        guildName,
        timestamp: str(msg.timestamp) || snowflakeToIso(link.messageId),
    };
}

// --- Link cache & fetching ---

function cacheKey(link) {
    return `${link.channelId}:${link.messageId}`;
}

/** The cache entry for `key` if still valid, refreshing its LRU position. */
function cacheGet(key) {
    const entry = linkCache.get(key);
    if (!entry) return undefined;
    if (entry.missing && entry.expires <= Date.now()) {
        linkCache.delete(key);
        return undefined;
    }
    linkCache.delete(key);
    linkCache.set(key, entry);
    return entry;
}

function cacheSet(key, entry) {
    boundedSet(linkCache, key, entry, CACHE_LIMIT);
}

function acquireSlot() {
    if (!alive) return Promise.resolve(false);
    if (activeFetches < MAX_IN_FLIGHT) {
        activeFetches++;
        return Promise.resolve(true);
    }
    return new Promise((resolve) => fetchWaiters.push(resolve));
}

function releaseSlot() {
    const next = fetchWaiters.shift();
    if (next && alive) {
        next(true);
        return;
    }
    if (next) next(false);
    activeFetches = Math.max(0, activeFetches - 1);
}

async function fetchRemote(link) {
    if (!(await acquireSlot())) return null;
    let res;
    try {
        res = await phoenix.discord.get(
            `/channels/${link.channelId}/messages?around=${link.messageId}&limit=1`
        );
    } catch (err) {
        phoenix.log?.warn?.("Message link fetch failed:", err);
        return { error: true };
    } finally {
        releaseSlot();
    }
    if (!res) return { error: true };
    if (res.status === 403 || res.status === 404) return { missing: true };
    if (!res.ok) return { error: true };
    let data;
    try {
        data = await res.json();
    } catch {
        return { error: true };
    }
    const list = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
    const msg = list.find((m) => m && String(m.id) === link.messageId);
    return msg ? { message: msg } : { missing: true };
}

/** Resolves a link to a preview, or null when it is unavailable. */
function resolveLink(link) {
    const key = cacheKey(link);
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached.preview || null);
    const pending = inFlight.get(key);
    if (pending) return pending;

    const promise = (async () => {
        const local = await lookupLocalMessage(link.channelId, link.messageId);
        if (!alive) return null;
        if (local) {
            const preview = await buildPreview(link, local);
            if (alive) cacheSet(key, { preview });
            return preview;
        }
        if (!settings.fetchUncached || typeof phoenix.discord?.get !== "function") return null;

        const result = await fetchRemote(link);
        if (!alive || !result) return null;
        if (result.missing || result.error) {
            cacheSet(key, { missing: true, expires: Date.now() + (result.missing ? NEGATIVE_TTL_MS : ERROR_TTL_MS) });
            return null;
        }
        const preview = await buildPreview(link, result.message);
        if (alive) cacheSet(key, { preview });
        return preview;
    })().catch((err) => {
        phoenix.log?.warn?.("Message link lookup failed:", err);
        return null;
    });

    inFlight.set(key, promise);
    promise.then(() => inFlight.delete(key));
    return promise;
}

// --- Rendering ---

function footerText(p) {
    if (!p.guildId) return p.channelLabel;
    return p.guildName ? `${p.channelLabel} · ${p.guildName}` : p.channelLabel;
}

function accessoryLine(p) {
    const snippet = truncate(p.text.replace(/\s+/g, " "), ACCESSORY_SNIPPET);
    return `${PREFIX}${p.authorName} (${p.channelLabel}): "${snippet}"`;
}

function buildEmbed(p) {
    const author = { name: p.authorName, url: p.url };
    if (p.avatarUrl) author.icon_url = p.avatarUrl;
    const embed = {
        type: "rich",
        url: p.url,
        color: EMBED_COLOR,
        author,
        description: truncate(p.text, EMBED_SNIPPET),
        footer: { text: footerText(p) },
    };
    if (p.timestamp) embed.timestamp = p.timestamp;
    if (p.image) embed.thumbnail = { ...p.image };
    return embed;
}

function stripOurEmbeds(embeds, urls) {
    if (!Array.isArray(embeds)) return [];
    return embeds.filter((e) => !(e && e.type === "rich" && urls.has(e.url)));
}

function updateAccessory(messageId) {
    if (!accessory || typeof accessory.update !== "function") return;
    try {
        accessory.update(messageId);
    } catch {}
}

/** Adds the previews as embeds to the message locally. Returns whether one path accepted it. */
function applyEmbeds(state) {
    const message = state.message;
    if (!message || !state.previews.length) return false;
    const embeds = state.previews.map(buildEmbed);
    const urls = new Set(embeds.map((e) => e.url));
    const merged = stripOurEmbeds(message.embeds, urls).concat(embeds);
    state.embeds = embeds;
    state.embedUrls = urls;

    const update = phoenix.messages?.updateLocal;
    if (typeof update === "function") {
        try {
            if (update.call(phoenix.messages, { id: message.id, channel_id: message.channel_id, embeds: merged })) {
                state.embedded = "local";
                return true;
            }
        } catch (err) {
            phoenix.log?.debug?.("updateLocal rejected the embed:", err);
        }
    }
    const sig = phoenix.gateway?.messageUpdate;
    if (sig && typeof phoenix.enqueue === "function") {
        try {
            const payload = { ...message, embeds: merged };
            if (state.host.guildId && !payload.guild_id) payload.guild_id = state.host.guildId;
            phoenix.enqueue(sig, payload);
            state.embedded = "enqueue";
            return true;
        } catch (err) {
            phoenix.log?.debug?.("enqueue rejected the embed:", err);
        }
    }
    return false;
}

/** Restores the message's original embeds (best effort, used on unload). */
function removeEmbeds(state) {
    const message = state.message;
    if (!state.embedded || !message) return;
    const original = stripOurEmbeds(message.embeds, state.embedUrls || new Set());
    try {
        if (state.embedded === "local" && typeof phoenix.messages?.updateLocal === "function") {
            phoenix.messages.updateLocal({ id: message.id, channel_id: message.channel_id, embeds: original });
        } else if (phoenix.gateway?.messageUpdate && typeof phoenix.enqueue === "function") {
            const payload = { ...message, embeds: original };
            if (state.host.guildId && !payload.guild_id) payload.guild_id = state.host.guildId;
            phoenix.enqueue(phoenix.gateway.messageUpdate, payload);
        }
    } catch {}
}

// --- Message processing ---

function hostOf(message, guildId) {
    const channelId = message?.channel_id != null ? String(message.channel_id) : null;
    let gId = guildId ?? message?.guild_id ?? null;
    if (gId == null && channelId && channelGuild.has(channelId)) gId = channelGuild.get(channelId) || null;
    return {
        guildId: gId != null ? String(gId) : null,
        channelId,
        authorId: message?.author?.id != null ? String(message.author.id) : null,
    };
}

/** Links in `message` that pass the per-message cap, self-link and list filters. */
function linksFor(message, host) {
    return extractLinks(message.content, maxLinks()).filter(
        (link) => link.messageId !== String(message.id) && isAllowed(host, link)
    );
}

function newState(message, host, links) {
    const state = {
        content: message.content,
        message,
        host,
        links,
        previews: [],
        status: links.length ? "pending" : "done",
        embedded: null,
        embeds: null,
        embedUrls: null,
    };
    boundedSet(messageStates, String(message.id), state, MESSAGE_STATE_LIMIT);
    return state;
}

/** Looks up every link in `message` and draws the result. */
async function processMessage(message, guildId) {
    if (!alive || !message || message.id == null || typeof message.content !== "string") return;
    const id = String(message.id);
    const existing = messageStates.get(id);
    if (existing && existing.content === message.content) return;

    const host = hostOf(message, guildId);
    const links = linksFor(message, host);
    const state = newState(message, host, links);
    if (!links.length) return;

    const previews = await Promise.all(links.map(resolveLink));
    if (!alive || messageStates.get(id) !== state) return;
    state.previews = previews.filter(Boolean);
    state.status = "done";

    if (state.previews.length && settings.renderMode === "embed") applyEmbeds(state);
    updateAccessory(id);
}

/**
 * Synchronous embed injection on MESSAGE_CREATE when every link is already cached,
 * so the message arrives with its preview without a second update.
 */
function injectOnCreate(payload) {
    if (!alive || settings.renderMode !== "embed" || !payload || payload.id == null) return;
    if (typeof payload.content !== "string") return;
    const host = hostOf(payload);
    const links = linksFor(payload, host);
    if (!links.length) return;
    const entries = links.map((link) => cacheGet(cacheKey(link)));
    if (entries.some((e) => !e)) return;
    const previews = entries.map((e) => e.preview).filter(Boolean);
    if (!previews.length) return;

    const state = newState(payload, host, links);
    state.previews = previews;
    state.status = "done";
    state.embeds = previews.map(buildEmbed);
    state.embedUrls = new Set(state.embeds.map((e) => e.url));
    state.embedded = "rewrite";
    payload.embeds = stripOurEmbeds(payload.embeds, state.embedUrls).concat(state.embeds);
    state.message = { ...payload, embeds: payload.embeds };
    return payload;
}

/** Keeps synthetic embeds on a message when Discord sends a MESSAGE_UPDATE for it. */
function keepEmbedsOnUpdate(payload) {
    if (!alive || !payload || payload.id == null) return;
    const id = String(payload.id);
    const state = messageStates.get(id);
    if (!state || !state.embedded || !state.embeds) return;
    if (typeof payload.content === "string" && payload.content !== state.content) {
        messageStates.delete(id);
        return;
    }
    if (!Array.isArray(payload.embeds)) return;
    payload.embeds = stripOurEmbeds(payload.embeds, state.embedUrls).concat(state.embeds);
    state.message = { ...state.message, ...payload, embeds: stripOurEmbeds(payload.embeds, state.embedUrls) };
    return payload;
}

function render(ctx) {
    if (!alive) return null;
    const id = ctx?.messageId != null ? String(ctx.messageId) : null;
    const message = ctx?.message;
    if (!id || !message || typeof message.content !== "string") return null;
    if (message.content.indexOf("/channels/") === -1) return null;

    const state = messageStates.get(id);
    if (!state || state.content !== message.content) {
        processMessage({ ...message, id, channel_id: message.channel_id ?? ctx.channelId }).catch((err) =>
            phoenix.log?.warn?.("Message link preview failed:", err)
        );
        return null;
    }
    if (state.status !== "done" || !state.previews.length || state.embedded) return null;
    return { text: state.previews.map(accessoryLine).join("\n"), color: MUTED_COLOR };
}

function resetMessages() {
    if (!alive) return;
    for (const state of messageStates.values()) removeEmbeds(state);
    messageStates.clear();
    updateAccessory();
}

// --- Registration ---

function track(remove) {
    if (typeof remove === "function") removers.push(remove);
}

function listen(eventName, handler) {
    const sig = phoenix.gateway?.[eventName];
    if (!sig || typeof phoenix.on !== "function") return;
    track(
        phoenix.on(sig, (payload) => {
            if (!alive) return;
            try {
                handler(payload);
            } catch (err) {
                phoenix.log?.warn?.(`gateway ${eventName} handler failed:`, err);
            }
        })
    );
}

function hook(eventName, before) {
    const sig = phoenix.gateway?.[eventName];
    if (!sig || typeof phoenix.hook !== "function") return;
    track(
        phoenix.hook(sig, {
            before(payload) {
                if (!alive) return;
                try {
                    return before(payload);
                } catch (err) {
                    phoenix.log?.warn?.(`gateway ${eventName} hook failed:`, err);
                }
            },
        })
    );
}

function rememberChannel(payload) {
    if (payload?.channel_id == null) return;
    boundedSet(channelGuild, String(payload.channel_id), payload.guild_id != null ? String(payload.guild_id) : "", LOOKUP_MEMO_LIMIT);
}

hook("messageCreate", injectOnCreate);
hook("messageUpdate", keepEmbedsOnUpdate);

listen("messageCreate", (payload) => {
    rememberChannel(payload);
    if (typeof payload?.content === "string" && payload.content.indexOf("/channels/") !== -1) {
        processMessage(payload, payload.guild_id ?? null).catch((err) =>
            phoenix.log?.warn?.("Message link preview failed:", err)
        );
    }
});

listen("messageUpdate", (payload) => {
    rememberChannel(payload);
    if (typeof payload?.content !== "string") return;
    const state = messageStates.get(String(payload.id));
    if (state && state.content === payload.content) return;
    if (state) messageStates.delete(String(payload.id));
    if (payload.content.indexOf("/channels/") !== -1) {
        processMessage(payload, payload.guild_id ?? null).catch((err) =>
            phoenix.log?.warn?.("Message link preview failed:", err)
        );
    } else {
        updateAccessory(String(payload.id));
    }
});

listen("messageDelete", (payload) => {
    if (payload?.id != null) messageStates.delete(String(payload.id));
});

accessory = phoenix.ui.addMessageAccessory({ placement: "content", render });

phoenix.onUnload(() => {
    for (const state of messageStates.values()) removeEmbeds(state);
    alive = false;

    const remove = accessory;
    accessory = null;
    if (typeof remove === "function") {
        try {
            remove();
        } catch {}
    }
    for (const r of removers) {
        try {
            r();
        } catch {}
    }
    removers.length = 0;

    while (fetchWaiters.length) {
        try {
            fetchWaiters.shift()(false);
        } catch {}
    }
    activeFetches = 0;
    linkCache.clear();
    inFlight.clear();
    messageStates.clear();
    channelGuild.clear();
    channelMemo.clear();
    guildMemo.clear();
    userMemo.clear();
});
