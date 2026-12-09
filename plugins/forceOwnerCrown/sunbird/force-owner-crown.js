// @description Shows server and group DM owner crowns
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway

/*
 * ForceOwnerCrown - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Inspired by Vencord's ForceOwnerCrown (Vencord contributors).
 */
const settings = phoenix.settings.define(Object.fromEntries([
    ["showInMemberList", "Show in member list"], ["showInChat", "Show in chat"],
    ["includeGroupDMs", "Include group DMs"],
].map(([key, title]) => [key, { type: "switch", title, default: true, onChange: () => refresh() }])));
const guilds = new Map(), groups = new Map();
const handles = [], removers = [];
let alive = true, guild = null, channel = null;
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M3 5l5 4 4-6 4 6 5-4-3 14H6L3 5zm3 16h12v-2H6v2z"/></svg>';
function id(value) {
    if (value == null) return null;
    const tail = String(value).split(":").pop();
    return /^\d+$/.test(tail) ? tail.replace(/^0+/, "") || null : null;
}
function refresh() {
    if (!alive) return;
    for (const handle of handles) {
        if (typeof handle?.update === "function") handle.update();
    }
}
function ingest(map, event, shouldRefresh = true) {
    const key = id(event?.id);
    const owner = event?.properties?.owner_id ?? event?.owner_id;
    if (key && owner !== undefined) {
        if (id(owner)) map.set(key, id(owner)); else map.delete(key);
        if (shouldRefresh) refresh();
    }
}
function listen(name, callback) {
    if (phoenix.gateway[name]) {
        const remove = phoenix.on(phoenix.gateway[name], e => { if (alive) callback(e); });
        if (typeof remove === "function") removers.push(remove);
    }
}
for (const name of ["guildCreate", "guildUpdate"]) listen(name, e => ingest(guilds, e));
listen("guildDelete", e => { guilds.delete(id(e?.id)); refresh(); });
for (const name of ["channelCreate", "channelUpdate"]) listen(name, e => {
    if (Number(e?.type) === 3 || (e?.type == null && groups.has(id(e?.id)))) ingest(groups, e);
    else if (e?.type != null) { groups.delete(id(e?.id)); refresh(); }
});
listen("channelDelete", e => { groups.delete(id(e?.id)); refresh(); });
function render(ctx, enabled) {
    const owner = guild ? guilds.get(guild) : settings.includeGroupDMs ? groups.get(channel) : null;
    return alive && enabled && owner && owner === id(ctx?.userId) ? { icon, color: 0xFFF0B232, tooltip: "Owner" } : null;
}
handles.push(phoenix.ui.addMemberDecoration({ render: ctx => render(ctx, settings.showInMemberList) }));
handles.push(phoenix.ui.addMessageHeaderDecoration({ render: ctx => render(ctx, settings.showInChat) }));
async function sync() {
    const rows = await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "selected");
    const selected = rows?.[0]?.v ? JSON.parse(rows[0].v) : {};
    if (!alive) return;
    const nextGuild = id(selected.guild_id ?? selected.guildId ?? selected.guild);
    const nextChannel = id(selected.channel_id ?? selected.channelId ?? selected.channel);
    if (nextGuild !== guild || nextChannel !== channel) {
        guild = nextGuild;
        channel = nextChannel;
        refresh();
    }
}
phoenix.onUnload(() => {
    alive = false;
    for (const remove of removers) { try { remove(); } catch {} }
    for (const handle of handles) { try { if (typeof handle === "function") handle(); else handle?.remove?.(); } catch {} }
    guilds.clear(); groups.clear();
});
(async () => {
    try {
        for (const [table, map] of [["guilds", guilds], ["channels", groups]]) {
            const rows = await phoenix.stores.sql(`SELECT k, CAST(v AS TEXT) AS v FROM ${table}`);
            if (!alive) return;
            for (const row of rows || []) {
                const value = JSON.parse(row.v);
                if (table === "guilds" || Number(value.type) === 3) ingest(map, { ...value, id: value.id ?? id(row.k) }, false);
            }
        }
        refresh();
    } catch (error) { phoenix.log.warn("Owner cache bootstrap failed", error); }
    while (alive) {
        try { await sync(); } catch { if (guild !== null || channel !== null) { guild = null; channel = null; refresh(); } }
        await phoenix.sleep(500);
    }
})();
