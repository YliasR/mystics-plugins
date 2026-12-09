// @description Shows a user's join date and roles for every mutual server
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read

/*
 * BetterMutualServers - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Equicord's BetterMutualServers (Equicord contributors, GPL-3.0-or-later).
 * Adds a profile tab showing every mutual server shared with a user along with
 * their join date, server nickname (when set), and cached roles.
 */

const PROFILE_CACHE_LIMIT = 100;
const MEMBER_CACHE_LIMIT = 5000;
const DEFAULT_MAX_ROLES = 5;
const DEFAULT_CACHE_MINUTES = 5;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const settings = phoenix.settings.define({
    maxRolesShown: {
        type: "number",
        title: "Max roles shown per server",
        description: "Maximum number of roles listed per server before collapsing the rest into +N more.",
        default: DEFAULT_MAX_ROLES,
    },
    cacheMinutes: {
        type: "number",
        title: "Profile cache duration (minutes)",
        description: "How long to keep mutual server profile lookups in memory (0 disables caching).",
        default: DEFAULT_CACHE_MINUTES,
    },
    clearCache: {
        type: "button",
        title: "Clear profile cache",
        description: "Clear cached mutual server lookups so the next open fetches fresh data.",
        onPress() {
            profileCache.clear();
            phoenix.ui?.toast?.("Cleared mutual server profile cache");
        },
    },
});

let alive = true;

/** @type {(() => void)[]} */
const removers = [];

/** @type {Map<string, { id: string, name: string | null, icon: string | null, roles: Map<string, { id: string, name: string, position: number }> }>} */
const guildCache = new Map();

/** @type {Set<string>} */
const loadedGuildSql = new Set();

/** @type {Map<string, { guildId: string, userId: string, joinedAt: string | number | null, roles: string[] | null, nick: string | null }>} */
const memberCache = new Map();

/** @type {Map<string, { fetchedAt: number, mutualGuilds: { id: string, nick: string | null }[] }>} */
const profileCache = new Map();

/** @type {Map<string, Promise<{ ok: boolean, mutualGuilds?: { id: string, nick: string | null }[], error?: string }>>} */
const inFlightProfiles = new Map();

/** @type {Set<string>} */
const inFlightMemberDetails = new Set();

/** @type {any} */
let tabHandle = null;

function pad20(id) {
    const clean = String(id).trim();
    return clean.length >= 20 ? clean : "0".repeat(20 - clean.length) + clean;
}

function plainId(value) {
    if (value == null) return null;
    const tail = String(value).split(":").pop()?.trim() || "";
    if (!/^\d{1,20}$/.test(tail)) return null;
    return tail.replace(/^0+(?=\d)/, "");
}

function getMaxRolesShown() {
    const raw = Number(settings.maxRolesShown);
    if (!Number.isFinite(raw)) return DEFAULT_MAX_ROLES;
    return Math.max(0, Math.floor(raw));
}

function getCacheTtlMs() {
    const raw = Number(settings.cacheMinutes);
    if (!Number.isFinite(raw)) return DEFAULT_CACHE_MINUTES * 60 * 1000;
    return Math.max(0, raw) * 60 * 1000;
}

function parseTimestamp(value) {
    if (value == null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    let ts = Date.parse(trimmed);
    if (Number.isNaN(ts)) {
        const normalized = trimmed
            .replace(/\.(\d{3})\d+/, ".$1")
            .replace(/\+00:00$/, "Z");
        ts = Date.parse(normalized);
    }
    return Number.isFinite(ts) ? ts : null;
}

function formatJoinDate(joinedAt) {
    const ts = parseTimestamp(joinedAt);
    if (ts == null) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

function guildIconUrl(guildId, icon) {
    if (!guildId || typeof icon !== "string") return undefined;
    const hash = icon.trim();
    if (!hash || !/^[a-zA-Z0-9_-]+$/.test(hash)) return undefined;
    return `https://cdn.discordapp.com/icons/${guildId}/${hash}.png?size=80`;
}

// --- Guild & member caches ---

function ensureGuildEntry(guildId) {
    let entry = guildCache.get(guildId);
    if (!entry) {
        entry = { id: guildId, name: null, icon: null, roles: new Map() };
        guildCache.set(guildId, entry);
    }
    return entry;
}

function upsertRole(guildEntry, role) {
    if (!guildEntry || !role || typeof role !== "object") return;
    const roleId = plainId(role.id);
    if (!roleId) return;
    const prev = guildEntry.roles.get(roleId);
    const name = typeof role.name === "string" ? role.name : (prev?.name ?? "");
    const pos = Number(role.position);
    const position = Number.isFinite(pos) ? pos : (prev?.position ?? 0);
    guildEntry.roles.set(roleId, { id: roleId, name, position });
}

function ingestRoles(guildEntry, roles, replaceRoles = false) {
    if (!guildEntry || !roles) return;
    const isArr = Array.isArray(roles);
    const hasEntries = isArr
        ? roles.length > 0
        : typeof roles === "object" && Object.keys(roles).length > 0;
    if (replaceRoles && hasEntries) {
        guildEntry.roles.clear();
    }
    if (isArr) {
        for (const role of roles) upsertRole(guildEntry, role);
    } else if (typeof roles === "object") {
        for (const [k, role] of Object.entries(roles)) {
            if (!role || typeof role !== "object") continue;
            upsertRole(guildEntry, role.id != null ? role : { ...role, id: k });
        }
    }
}

function ingestMember(guildId, member, fallbackUserId) {
    const gId = plainId(guildId);
    if (!gId || !member || typeof member !== "object") return null;
    const uId = plainId(member.user?.id ?? member.user_id ?? member.userId ?? fallbackUserId);
    if (!uId) return null;

    const key = `${gId}:${uId}`;
    const prev = memberCache.get(key);
    if (prev) {
        memberCache.delete(key);
    } else if (memberCache.size >= MEMBER_CACHE_LIMIT) {
        const oldest = memberCache.keys().next().value;
        if (oldest !== undefined) memberCache.delete(oldest);
    }

    const joinedAt = member.joined_at !== undefined
        ? member.joined_at
        : member.joinedAt !== undefined
            ? member.joinedAt
            : (prev?.joinedAt ?? null);

    let roles = prev?.roles ?? null;
    if (Array.isArray(member.roles)) {
        const normalized = [];
        for (const r of member.roles) {
            const rid = plainId(typeof r === "object" && r !== null ? r.id : r);
            if (rid && !normalized.includes(rid)) normalized.push(rid);
        }
        roles = normalized;
    }

    let nick = prev?.nick ?? null;
    if ("nick" in member) {
        nick = typeof member.nick === "string" && member.nick.trim() ? member.nick.trim() : null;
    }

    const next = { guildId: gId, userId: uId, joinedAt, roles, nick };
    memberCache.set(key, next);

    if ("nick" in member) {
        const cachedProfile = profileCache.get(uId);
        if (cachedProfile) {
            const target = cachedProfile.mutualGuilds.find((g) => g.id === gId);
            if (target) target.nick = next.nick;
        }
    }

    return next;
}

function ingestGuild(rawGuild, fallbackGuildId = null, replaceRoles = false) {
    if (!rawGuild || typeof rawGuild !== "object") return null;
    const gId = plainId(rawGuild.id ?? rawGuild.properties?.id ?? fallbackGuildId);
    if (!gId) return null;

    const entry = ensureGuildEntry(gId);
    const props = rawGuild.properties && typeof rawGuild.properties === "object" ? rawGuild.properties : rawGuild;
    const name = props.name ?? rawGuild.name;
    if (typeof name === "string" && name.trim()) {
        entry.name = name.trim();
    }
    if ("icon" in props) {
        entry.icon = typeof props.icon === "string" ? props.icon : null;
    } else if ("icon" in rawGuild) {
        entry.icon = typeof rawGuild.icon === "string" ? rawGuild.icon : null;
    }

    const roles = rawGuild.roles ?? props.roles;
    if (roles) {
        ingestRoles(entry, roles, replaceRoles);
    }

    const members = rawGuild.members ?? props.members;
    if (Array.isArray(members)) {
        for (const m of members) ingestMember(gId, m);
    } else if (members && typeof members === "object") {
        for (const [uid, m] of Object.entries(members)) ingestMember(gId, m, uid);
    }

    return entry;
}

function removeGuild(guildId) {
    const gId = plainId(guildId);
    if (!gId) return;
    guildCache.delete(gId);
    loadedGuildSql.delete(gId);
    const prefix = `${gId}:`;
    for (const key of Array.from(memberCache.keys())) {
        if (key.startsWith(prefix)) memberCache.delete(key);
    }
    profileCache.clear();
}

// --- Phoenix cache.sqlite lookups ---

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

async function resolveGuild(guildId) {
    let entry = guildCache.get(guildId);
    if (!entry || !entry.name || entry.roles.size === 0 || !loadedGuildSql.has(guildId)) {
        const raw = await sqlJson(
            "SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1",
            pad20(guildId)
        );
        if (!alive) return entry || null;
        if (raw) {
            loadedGuildSql.add(guildId);
            entry = ingestGuild(raw, guildId, false);
        }
    }
    return entry || null;
}

async function resolveMember(guildId, userId) {
    const key = `${guildId}:${userId}`;
    const cached = memberCache.get(key);
    if (cached) return cached;

    const raw = await sqlJson(
        "SELECT CAST(v AS TEXT) AS v FROM members WHERE k = ? LIMIT 1",
        `${pad20(guildId)}:${pad20(userId)}`
    );
    if (!alive || !raw) return null;
    return ingestMember(guildId, raw, userId);
}

// --- Discord API lookups ---

async function fetchMutualGuilds(userId) {
    const ttlMs = getCacheTtlMs();
    const cached = profileCache.get(userId);
    if (cached) {
        if (ttlMs > 0 && Date.now() - cached.fetchedAt < ttlMs) {
            return { ok: true, mutualGuilds: cached.mutualGuilds };
        }
        profileCache.delete(userId);
    }

    const pending = inFlightProfiles.get(userId);
    if (pending) return pending;

    const promise = (async () => {
        if (!phoenix.discord?.get) {
            return { ok: false, error: "Discord API access is unavailable." };
        }
        let res;
        try {
            res = await phoenix.discord.get(`/users/${userId}/profile?with_mutual_guilds=true`);
        } catch (err) {
            phoenix.log?.warn?.("Profile fetch failed:", err);
            return { ok: false, error: "Could not load mutual servers." };
        }
        if (!alive) return { ok: false, error: "" };
        if (!res || !res.ok) {
            const status = res?.status != null ? ` (HTTP ${res.status})` : "";
            return { ok: false, error: `Could not load mutual servers${status}.` };
        }

        let data;
        try {
            data = await res.json();
        } catch {
            return { ok: false, error: "Received invalid profile data." };
        }
        if (!alive) return { ok: false, error: "" };

        const rawGuilds = Array.isArray(data?.mutual_guilds) ? data.mutual_guilds : [];
        const mutualGuilds = [];
        const seen = new Set();
        for (const item of rawGuilds) {
            const id = plainId(item?.id ?? item);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const nick = typeof item?.nick === "string" && item.nick.trim() ? item.nick.trim() : null;
            mutualGuilds.push({ id, nick });
        }

        const saveTtlMs = getCacheTtlMs();
        if (saveTtlMs > 0) {
            if (profileCache.size >= PROFILE_CACHE_LIMIT && !profileCache.has(userId)) {
                const oldest = profileCache.keys().next().value;
                if (oldest !== undefined) profileCache.delete(oldest);
            }
            profileCache.set(userId, { fetchedAt: Date.now(), mutualGuilds });
        }

        return { ok: true, mutualGuilds };
    })();

    inFlightProfiles.set(userId, promise);
    try {
        return await promise;
    } finally {
        inFlightProfiles.delete(userId);
    }
}

async function loadMemberDetails(guildId, userId, serverName) {
    if (!alive || !phoenix.discord?.get) return;
    const key = `${guildId}:${userId}`;
    if (inFlightMemberDetails.has(key)) return;
    inFlightMemberDetails.add(key);
    try {
        const res = await phoenix.discord.get(
            `/users/${userId}/profile?with_mutual_guilds=false&guild_id=${guildId}`
        );
        if (!alive) return;
        if (!res || !res.ok) {
            phoenix.ui?.toast?.(`Could not load details for ${serverName} (HTTP ${res?.status ?? "?"})`);
            return;
        }
        let data;
        try {
            data = await res.json();
        } catch {
            phoenix.ui?.toast?.(`Could not parse details for ${serverName}`);
            return;
        }
        if (!alive) return;
        const gm = data?.guild_member ?? data?.member;
        if (!gm || typeof gm !== "object") {
            phoenix.ui?.toast?.(`No member details available for ${serverName}`);
            return;
        }
        ingestMember(guildId, gm, userId);
        if (typeof tabHandle?.update === "function") {
            try {
                tabHandle.update();
            } catch {}
        }
        phoenix.ui?.toast?.(`Loaded details for ${serverName}`);
    } catch (err) {
        phoenix.log?.warn?.("Member detail fetch failed:", err);
        if (alive) phoenix.ui?.toast?.(`Could not load details for ${serverName}`);
    } finally {
        inFlightMemberDetails.delete(key);
    }
}

// --- Formatting & rendering ---

function formatRolesText(member, guildEntry) {
    if (!member || !Array.isArray(member.roles)) {
        return "No roles cached";
    }
    const roleIds = member.roles.filter((rid) => rid && rid !== guildEntry?.id);
    if (roleIds.length === 0) {
        return "No roles";
    }

    const resolved = [];
    for (const rid of roleIds) {
        const role = guildEntry?.roles?.get(rid);
        if (!role) continue;
        const name = typeof role.name === "string" ? role.name.trim() : "";
        if (!name || name === "@everyone") continue;
        resolved.push({ id: rid, name, position: role.position ?? 0 });
    }

    if (resolved.length === 0) {
        return `${roleIds.length} role${roleIds.length === 1 ? "" : "s"}`;
    }

    resolved.sort((a, b) => {
        if (b.position !== a.position) return b.position - a.position;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    const maxRoles = getMaxRolesShown();
    if (maxRoles === 0) {
        return `${resolved.length} role${resolved.length === 1 ? "" : "s"}`;
    }
    if (resolved.length <= maxRoles) {
        return resolved.map((r) => r.name).join(" · ");
    }
    const shown = resolved.slice(0, maxRoles).map((r) => r.name);
    const remaining = resolved.length - maxRoles;
    return `${shown.join(" · ")} · +${remaining} more`;
}

async function renderProfileTab(ctx) {
    if (!alive) return [];
    const userId = plainId(ctx?.userId ?? ctx?.user?.id ?? ctx?.id);
    if (!userId) {
        return [{ type: "text", text: "No mutual servers." }];
    }

    const result = await fetchMutualGuilds(userId);
    if (!alive) return [];
    if (!result.ok) {
        return [{ type: "text", text: result.error || "Could not load mutual servers." }];
    }

    const mutualGuilds = result.mutualGuilds || [];
    if (mutualGuilds.length === 0) {
        return [{ type: "text", text: "No mutual servers." }];
    }

    const blocks = [];
    for (const mg of mutualGuilds) {
        const guildEntry = await resolveGuild(mg.id);
        if (!alive) return [];
        const member = await resolveMember(mg.id, userId);
        if (!alive) return [];

        const title = guildEntry?.name || `Server ${mg.id}`;
        const avatar = guildIconUrl(mg.id, guildEntry?.icon);
        const joinedLabel = formatJoinDate(member?.joinedAt);
        const nick = member?.nick ?? mg.nick ?? null;

        const subtitleParts = [];
        if (joinedLabel) subtitleParts.push(`Joined ${joinedLabel}`);
        if (nick) subtitleParts.push(`Nick: ${nick}`);

        const text = formatRolesText(member, guildEntry);
        const hasDetails = !!(member && (member.joinedAt != null || Array.isArray(member.roles)));

        const actions = [];
        if (!hasDetails && phoenix.discord?.get) {
            actions.push({
                label: "Load details",
                onPress() {
                    if (!alive) return;
                    loadMemberDetails(mg.id, userId, title).catch((err) => {
                        phoenix.log?.error?.("loadMemberDetails:", err);
                    });
                },
            });
        }
        if (phoenix.ui?.openUrl) {
            actions.push({
                label: "Open Server",
                onPress() {
                    if (!alive) return;
                    phoenix.ui.openUrl(`discord://-/channels/${mg.id}`);
                },
            });
        }

        const block = { type: "entry", title, text };
        if (avatar) block.avatar = avatar;
        if (subtitleParts.length > 0) block.subtitle = subtitleParts.join(" · ");
        if (actions.length > 0) block.actions = actions;
        blocks.push(block);
    }

    return alive ? blocks : [];
}

// --- Gateway listeners ---

function listen(eventName, handler) {
    const signal = phoenix.gateway?.[eventName];
    if (!signal) return;
    const remove = phoenix.on(signal, (payload) => {
        if (!alive) return;
        try {
            handler(payload);
        } catch (err) {
            phoenix.log?.warn?.(`gateway ${eventName} handler failed:`, err);
        }
    });
    if (typeof remove === "function") {
        removers.push(remove);
    }
}

listen("ready", (payload) => {
    if (!Array.isArray(payload?.guilds)) return;
    const merged = Array.isArray(payload?.merged_members) ? payload.merged_members : null;
    for (let i = 0; i < payload.guilds.length; i++) {
        const entry = ingestGuild(payload.guilds[i], null, true);
        if (entry && merged && Array.isArray(merged[i])) {
            for (const m of merged[i]) ingestMember(entry.id, m);
        }
    }
});

listen("guildCreate", (payload) => {
    ingestGuild(payload, null, true);
});

listen("guildUpdate", (payload) => {
    ingestGuild(payload, null, true);
});

listen("guildDelete", (payload) => {
    if (!payload?.unavailable) removeGuild(payload?.id);
});

listen("guildRoleCreate", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (gId && payload?.role) upsertRole(ensureGuildEntry(gId), payload.role);
});

listen("guildRoleUpdate", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (gId && payload?.role) upsertRole(ensureGuildEntry(gId), payload.role);
});

listen("guildRoleDelete", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    const rId = plainId(payload?.role_id ?? payload?.roleId);
    if (gId && rId) guildCache.get(gId)?.roles?.delete(rId);
});

listen("guildMemberAdd", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (gId) ingestMember(gId, payload);
});

listen("guildMemberUpdate", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (gId) ingestMember(gId, payload);
});

listen("guildMemberRemove", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    const uId = plainId(payload?.user?.id ?? payload?.user_id ?? payload?.userId);
    if (gId && uId) {
        memberCache.delete(`${gId}:${uId}`);
        profileCache.delete(uId);
    }
});

listen("guildMembersChunk", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (gId && Array.isArray(payload?.members)) {
        for (const m of payload.members) ingestMember(gId, m);
    }
});

listen("guildMemberListUpdate", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    if (!gId || !Array.isArray(payload?.ops)) return;
    for (const op of payload.ops) {
        if (op?.item?.member) ingestMember(gId, op.item.member);
        if (Array.isArray(op?.items)) {
            for (const item of op.items) {
                if (item?.member) ingestMember(gId, item.member);
            }
        }
    }
});

listen("messageCreate", (payload) => {
    const gId = plainId(payload?.guild_id ?? payload?.guildId);
    const uId = plainId(payload?.author?.id);
    if (gId && uId && payload?.member) {
        ingestMember(gId, payload.member, uId);
    }
});

tabHandle = phoenix.ui.addProfileTab({
    title: "Mutual Servers",
    render: renderProfileTab,
});

phoenix.onUnload(() => {
    alive = false;
    for (const remove of removers) {
        try {
            remove();
        } catch {}
    }
    removers.length = 0;

    const tab = tabHandle;
    tabHandle = null;
    if (tab) {
        try {
            if (typeof tab === "function") tab();
            else if (typeof tab.remove === "function") tab.remove();
        } catch {}
    }

    profileCache.clear();
    inFlightProfiles.clear();
    inFlightMemberDetails.clear();
    guildCache.clear();
    memberCache.clear();
    loadedGuildSql.clear();
});
