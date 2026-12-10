// @description Shows server and group DM owner crowns
// @version 1.0.1
// @author mystic
// @platform desktop
// @permissions gateway

/*
 * ForceOwnerCrown - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Inspired by Vencord's ForceOwnerCrown (Vencord contributors).
 */

const CROWN_COLOR = 0xfff0b232;
const CROWN_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 5l5 4 4-6 4 6 5-4-3 14H6L3 5zm3 16h12v-2H6v2z"/></svg>';

const settings = phoenix.settings.define({
    showInMemberList: { type: "switch", title: "Show in member list", default: true, onChange: () => refresh() },
    showInChat: { type: "switch", title: "Show in chat", default: true, onChange: () => refresh() },
    includeGroupDMs: { type: "switch", title: "Include group DMs", default: true, onChange: () => refresh() },
});

const guilds = new Map();
const groups = new Map();
const channelToGuild = new Map();
const handles = [];
const removers = [];

let alive = true;
let guild = null;
let channel = null;

function pad20(value) {
    const clean = String(value).trim();
    return clean.length >= 20 ? clean : "0".repeat(20 - clean.length) + clean;
}

function id(value) {
    if (value == null) return null;
    const tail = String(value).split(":").pop();
    if (!/^\d+$/.test(tail)) return null;
    const stripped = tail.replace(/^0+/, "");
    return stripped || null;
}

function refresh() {
    if (!alive) return;
    for (const handle of handles) {
        if (typeof handle?.update === "function") {
            try {
                handle.update();
            } catch {}
        }
    }
}

function rememberChannel(channelObj, fallbackKey, fallbackGuildId) {
    const chId = id(channelObj?.id ?? fallbackKey);
    if (!chId) return;
    const keyParts = typeof fallbackKey === "string" && fallbackKey.includes(":") ? fallbackKey.split(":") : null;
    const gId = id(channelObj?.guild_id ?? channelObj?.guildId ?? fallbackGuildId ?? keyParts?.[0]);
    if (gId) {
        channelToGuild.set(chId, gId);
    } else if (Number(channelObj?.type) === 1 || Number(channelObj?.type) === 3) {
        channelToGuild.set(chId, "");
    }
}

function ingestOwner(map, rawId, event, shouldRefresh = true) {
    const key = id(rawId ?? event?.id ?? event?.properties?.id);
    const owner = event?.properties?.owner_id ?? event?.owner_id;
    if (!key || owner === undefined) return;
    const ownerId = id(owner);
    if (ownerId) map.set(key, ownerId);
    else map.delete(key);
    if (shouldRefresh) refresh();
}

function ingestGuild(event, shouldRefresh = true) {
    const gId = id(event?.id ?? event?.properties?.id);
    if (!gId) return;
    ingestOwner(guilds, gId, event, false);
    const channels = event?.channels ?? event?.properties?.channels;
    if (Array.isArray(channels)) {
        for (const ch of channels) rememberChannel(ch, ch?.id, gId);
    }
    if (shouldRefresh) refresh();
}

function ingestChannel(event, fallbackKey, shouldRefresh = true) {
    const chId = id(event?.id ?? fallbackKey);
    if (!chId) return;
    rememberChannel(event, fallbackKey);
    if (Number(event?.type) === 3 || (event?.type == null && groups.has(chId))) {
        ingestOwner(groups, chId, event, shouldRefresh);
    } else if (event?.type != null && groups.delete(chId) && shouldRefresh) {
        refresh();
    }
}

function listen(name, callback) {
    const sig = phoenix.gateway?.[name];
    if (!sig || typeof phoenix.on !== "function") return;
    const remove = phoenix.on(sig, (e) => {
        if (alive) callback(e);
    });
    if (typeof remove === "function") removers.push(remove);
}

listen("ready", (payload) => {
    if (Array.isArray(payload?.guilds)) {
        for (const g of payload.guilds) ingestGuild(g, false);
    }
    if (Array.isArray(payload?.private_channels)) {
        for (const ch of payload.private_channels) ingestChannel(ch, ch?.id, false);
    }
    refresh();
});

for (const name of ["guildCreate", "guildUpdate"]) {
    listen(name, (e) => ingestGuild(e, true));
}

listen("guildDelete", (e) => {
    const gId = id(e?.id);
    if (!gId || e?.unavailable) return;
    guilds.delete(gId);
    refresh();
});

for (const name of ["channelCreate", "channelUpdate"]) {
    listen(name, (e) => ingestChannel(e, e?.id, true));
}

listen("channelDelete", (e) => {
    const chId = id(e?.id);
    if (!chId) return;
    channelToGuild.delete(chId);
    if (groups.delete(chId)) refresh();
});

listen("messageCreate", (msg) => {
    const chId = id(msg?.channel_id);
    const gId = id(msg?.guild_id);
    if (chId && gId) channelToGuild.set(chId, gId);
});

function render(ctx, enabled) {
    if (!alive || !enabled) return null;
    const owner = guild ? guilds.get(guild) : settings.includeGroupDMs ? groups.get(channel) : null;
    if (!owner || owner !== id(ctx?.userId)) return null;
    return {
        text: "👑",
        color: CROWN_COLOR,
        icons: [{ svg: CROWN_SVG, color: CROWN_COLOR }],
    };
}

if (typeof phoenix.ui?.addMemberDecoration === "function") {
    handles.push(phoenix.ui.addMemberDecoration({ render: (ctx) => render(ctx, settings.showInMemberList) }));
}
if (typeof phoenix.ui?.addMessageHeaderDecoration === "function") {
    handles.push(phoenix.ui.addMessageHeaderDecoration({ render: (ctx) => render(ctx, settings.showInChat) }));
}

async function resolveGuildForChannel(channelId) {
    if (!channelId) return null;
    if (channelToGuild.has(channelId)) {
        const cached = channelToGuild.get(channelId);
        return cached || null;
    }
    if (typeof phoenix.stores?.sql !== "function") return null;
    try {
        const rows = await phoenix.stores.sql(
            "SELECT k, CAST(v AS TEXT) AS v FROM channels WHERE k LIKE ? LIMIT 1",
            `%:${pad20(channelId)}`
        );
        const row = rows?.[0];
        if (!row) return null;
        const parsed = row.v ? JSON.parse(row.v) : null;
        rememberChannel(parsed, row.k);
        if (parsed && Number(parsed.type) === 3) {
            ingestOwner(groups, channelId, parsed, false);
        }
        const resolved = channelToGuild.get(channelId);
        return resolved || null;
    } catch {
        return null;
    }
}

async function sync() {
    if (typeof phoenix.stores?.sql !== "function") return;
    const rows = await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "selected");
    const selected = rows?.[0]?.v ? JSON.parse(rows[0].v) : {};
    if (!alive) return;
    const nextChannel = id(selected.channel_id ?? selected.channelId ?? selected.channel);
    let nextGuild = id(selected.guild_id ?? selected.guildId ?? selected.guild);
    if (!nextGuild && nextChannel) {
        nextGuild = await resolveGuildForChannel(nextChannel);
        if (!alive) return;
    }
    if (nextGuild !== guild || nextChannel !== channel) {
        guild = nextGuild;
        channel = nextChannel;
        refresh();
    }
}

phoenix.onUnload(() => {
    alive = false;
    for (const remove of removers.splice(0)) {
        try {
            remove();
        } catch {}
    }
    for (const handle of handles.splice(0)) {
        try {
            if (typeof handle === "function") handle();
            else handle?.remove?.();
        } catch {}
    }
    guilds.clear();
    groups.clear();
    channelToGuild.clear();
});

(async () => {
    if (typeof phoenix.stores?.sql === "function") {
        try {
            const guildRows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM guilds");
            if (!alive) return;
            for (const row of guildRows || []) {
                const value = JSON.parse(row.v);
                ingestGuild({ ...value, id: value.id ?? id(row.k) }, false);
            }
            const channelRows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM channels");
            if (!alive) return;
            for (const row of channelRows || []) {
                const value = JSON.parse(row.v);
                ingestChannel(value, row.k, false);
            }
            refresh();
        } catch (error) {
            phoenix.log?.warn?.("Owner cache bootstrap failed", error);
        }
    }
    while (alive) {
        try {
            await sync();
        } catch {
            if (guild !== null || channel !== null) {
                guild = null;
                channel = null;
                refresh();
            }
        }
        await phoenix.sleep(500);
    }
})();
