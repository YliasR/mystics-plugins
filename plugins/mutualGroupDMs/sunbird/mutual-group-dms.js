// @description Shows shared group DMs on user profiles
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway

/*
 * MutualGroupDMs - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Port of Vencord's MutualGroupDMs (Vencord contributors, GPL-3.0-or-later).
 */

let alive = true;
function pad20(id) { return String(id).padStart(20, "0"); }
function idOf(value) {
    const id = String(value ?? "");
    return /^\d{1,20}$/.test(id) ? id.replace(/^0+(?=\d)/, "") : null;
}
function parse(row) {
    try { return JSON.parse(row?.v); } catch { return null; }
}
async function readUser(id) {
    try {
        return parse((await phoenix.stores.sql(
            "SELECT CAST(v AS TEXT) AS v FROM users WHERE k = ? LIMIT 1", pad20(id)
        ))?.[0]);
    } catch { return null; }
}
function nameOf(user) {
    return user?.global_name || user?.globalName || user?.username || null;
}
const removeTab = phoenix.ui.addProfileTab({
    title: "Mutual Group DMs",
    async render(ctx) {
        if (!alive) return [];
        const target = idOf(ctx?.userId);
        if (!target) return [{ type: "text", text: "No mutual group DMs." }];
        let rows;
        try {
            rows = await phoenix.stores.sql("SELECT k, CAST(v AS TEXT) AS v FROM channels WHERE json_valid(CAST(v AS TEXT)) AND json_extract(CAST(v AS TEXT), '$.type') = 3");
        } catch {
            return alive ? [{ type: "text", text: "Unable to read cached group DMs." }] : [];
        }
        let me = null;
        try { me = parse((await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "me"))?.[0]); } catch {}
        const blocks = [];
        const names = new Map();
        const seen = new Set();
        for (const row of rows || []) {
            const group = parse(row);
            if (!group || Number(group.type) !== 3) continue;
            const channelId = idOf(group.id) || idOf(String(row.k).split(":").pop());
            if (!channelId || seen.has(channelId)) continue;
            const members = new Map();
            for (const id of Array.isArray(group.recipient_ids) ? group.recipient_ids : []) {
                const key = idOf(id);
                if (key) members.set(key, null);
            }
            for (const user of Array.isArray(group.recipients) ? group.recipients : []) {
                const key = idOf(user?.id);
                if (key) members.set(key, user);
            }
            if (!members.has(target)) continue;
            seen.add(channelId);
            const recipientNames = [];
            for (const [id, user] of members) {
                let label = nameOf(user);
                if (!label) {
                    if (!names.has(id)) names.set(id, nameOf(await readUser(id)));
                    label = names.get(id);
                }
                recipientNames.push(label || `User ${id}`);
            }
            const memberNames = recipientNames.slice();
            const meId = idOf(me?.id);
            if (!meId || !members.has(meId)) memberNames.push(nameOf(me) || "You");
            const block = {
                type: "entry",
                title: typeof group.name === "string" && group.name.trim() ? group.name.trim() : recipientNames.join(", ") || "Group DM",
                subtitle: `${memberNames.length} members`,
                text: memberNames.join(", "),
                actions: [{ label: "Open Group DM", onPress() {
                    if (alive) phoenix.ui.openUrl("discord://-/channels/@me/" + channelId);
                } }],
            };
            if (typeof group.icon === "string" && /^[a-zA-Z0-9_]+$/.test(group.icon)) {
                block.avatar = `https://cdn.discordapp.com/channel-icons/${channelId}/${group.icon}.png?size=80`;
            }
            blocks.push(block);
        }
        return alive ? blocks.length ? blocks : [{ type: "text", text: "No mutual group DMs." }] : [];
    },
});
phoenix.onUnload(() => {
    alive = false;
    removeTab();
});
