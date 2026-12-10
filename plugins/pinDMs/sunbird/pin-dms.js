// @description Pin DMs and group DMs into collapsible categories, with a quick-access drawer, pin markers and /pins
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway

/*
 * PinDMs - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Vencord's PinDMs (Vencord contributors, GPL-3.0-or-later).
 *
 * Categories use Vencord PinDMs' shape ({ id, name, color, collapsed, channels })
 * and live in `phoenix.storage` per account, so lists can be imported from and
 * exported to Vencord/Equicord.
 *
 * On stock Sunbird the DM list itself cannot be regrouped from a plugin, so this
 * plugin offers a Pins drawer (`openPage`), a Home-rail button, an optional
 * account panel, a pin marker on pinned 1:1 DMs, message/context menu actions
 * and `/pins`. On a runtime exposing `phoenix.ui.setDmListSections`
 * (sunbird-tools/sunbird PR #491, Linux x86-64 only), categories are also drawn
 * as real collapsible sections at the top of the DM list.
 */

const SNOWFLAKE_RE = /^\d{15,21}$/;
const DM = 1;
const GROUP_DM = 3;
const MAX_NAME = 100;
const DEFAULT_NAME = "Pinned";
const DEFAULT_COLOR = 10070709;
const REFRESH_MS = 15000;
const PANEL_BUTTONS = 6;
const PIN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M16 3a1 1 0 0 1 .7 1.7L15.4 6l2.6 5.2 1.3-1.3a1 1 0 0 1 1.4 1.4l-3.5 3.5-1.4-1.4-3.1 3.1.4 3.8a1 1 0 0 1-1.7.8L3.7 13.4a1 1 0 0 1 .8-1.7l3.8.4 3.1-3.1-1.4-1.4 3.5-3.5A1 1 0 0 1 14.9 3Z"/></svg>';
const STATUS_DOTS = { online: "🟢", idle: "🌙", dnd: "⛔", offline: "⚫", invisible: "⚫" };
const PRESET_COLORS = [
    ["grey", DEFAULT_COLOR], ["teal", 1752220], ["green", 3066993], ["blue", 3447003],
    ["purple", 10181046], ["pink", 15277667], ["gold", 15844367], ["orange", 15105570],
    ["red", 15158332], ["slate", 6323595],
];

// Phoenix keys DM channels as "<20 zeros>:<20-digit channel id>"; the key range keeps the scan on DMs.
const DMS_SQL = `SELECT k, CAST(v AS TEXT) AS v FROM channels
WHERE k > '00000000000000000000:' AND k < '00000000000000000000;'
  AND json_valid(CAST(v AS TEXT)) AND json_extract(CAST(v AS TEXT), '$.type') IN (1, 3)`;
const READS_SQL = `SELECT k, json_extract(CAST(v AS TEXT), '$.last_message_id') AS readLast
FROM read_states WHERE k IN (SELECT substr(k, 22) FROM channels
WHERE k > '00000000000000000000:' AND k < '00000000000000000000;')`;
const DM_USERS_SQL = `SELECT k, CAST(v AS TEXT) AS v FROM users WHERE k IN (
SELECT printf('%020d', CAST(j.value AS INTEGER)) FROM channels c, json_each(CAST(c.v AS TEXT), '$.recipient_ids') j
WHERE c.k > '00000000000000000000:' AND c.k < '00000000000000000000;' AND json_valid(CAST(c.v AS TEXT)))`;
const ME_SQL = "SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = 'me'";

let alive = true;
let accountId = null;
let categories = [];
let page = null;
let serverButton = null;
let panel = null;
let nativeHandle = null;
let nativeKey = null;
let refreshing = null;
const actionRemovers = [];
const removers = [];
/** channelId -> { id, type, name, recipients: string[], lastMessageId } */
const dms = new Map();
/** userId -> { name } */
const users = new Map();
/** 1:1 recipient userId -> DM channelId */
const userToDm = new Map();
/** channelId -> last read message id */
const reads = new Map();
/** userId -> presence status */
const presence = new Map();

const HAS_NATIVE = typeof phoenix.ui?.setDmListSections === "function";

// --- helpers -----------------------------------------------------------------

function pad20(id) { return String(id).padStart(20, "0"); }
function idOf(value) {
    const raw = String(value ?? "").trim().replace(/^0+(?=\d)/, "");
    return SNOWFLAKE_RE.test(raw) ? raw : null;
}
function parse(text) {
    try { return typeof text === "string" ? JSON.parse(text) : null; } catch { return null; }
}
function newId() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 3) | 8).toString(16);
    });
}
function cleanName(name) {
    return String(name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
}
function argb(color) { return 0xff000000 + (Number(color) & 0xffffff); }
function hex(color) { return "#" + (Number(color) & 0xffffff).toString(16).padStart(6, "0"); }
/** Snowflake strings compared numerically. */
function newer(a, b) {
    if (!a) return false;
    if (!b) return true;
    return a.length !== b.length ? a.length > b.length : a > b;
}
function toast(text) { try { phoenix.ui.toast(text); } catch {} }
function say(ctx, text) {
    if (ctx && typeof ctx.reply === "function") { try { ctx.reply(text); return; } catch {} }
    toast(text);
}
class UserError extends Error {}

function parseColor(text) {
    const value = String(text ?? "").trim().toLowerCase();
    if (!value) return null;
    const preset = PRESET_COLORS.find(([name]) => name === value);
    if (preset) return preset[1];
    const h = value.replace(/^#/, "");
    if (/^[0-9a-f]{3}$/.test(h)) return parseInt(h.replace(/./g, (c) => c + c), 16);
    if (/^[0-9a-f]{6}$/.test(h)) return parseInt(h, 16);
    return null;
}

/** A channel or user id from a raw id, mention, or discord.com/channels link. */
function targetOf(text) {
    const value = String(text ?? "").trim();
    const link = /channels\/@me\/(\d{15,21})/.exec(value);
    if (link) return link[1];
    const mention = /^<[@#]!?(\d{15,21})>$/.exec(value);
    if (mention) return mention[1];
    return idOf(value);
}

// --- storage -------------------------------------------------------------------

function storageKey(id) { return "categories:" + (id || "default"); }

function normalizeCategory(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.name !== "string") return null;
    const name = cleanName(raw.name);
    if (!name) return null;
    const channels = [];
    for (const ch of Array.isArray(raw.channels) ? raw.channels : []) {
        const id = idOf(ch);
        if (id && !channels.includes(id)) channels.push(id);
    }
    const color = Number(raw.color);
    return {
        id: typeof raw.id === "string" && raw.id ? raw.id : newId(),
        name,
        color: Number.isInteger(color) && color >= 0 && color <= 0xffffff ? color : DEFAULT_COLOR,
        collapsed: raw.collapsed === true,
        channels,
    };
}

/** Drops invalid entries and keeps every DM in at most one category. */
function normalizeList(raw) {
    const seen = new Set();
    const out = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
        const cat = normalizeCategory(entry);
        if (!cat) continue;
        cat.channels = cat.channels.filter((id) => !seen.has(id) && seen.add(id));
        out.push(cat);
    }
    return out;
}

function load() {
    let raw = phoenix.storage.get(storageKey(accountId));
    if (raw === undefined && accountId) {
        // Adopt categories made before the account was known.
        const fallback = phoenix.storage.get(storageKey(null));
        if (fallback !== undefined) {
            raw = fallback;
            phoenix.storage.set(storageKey(accountId), normalizeList(fallback));
            phoenix.storage.delete(storageKey(null));
        }
    }
    categories = normalizeList(raw);
}

function save(next, previous) {
    categories = normalizeList(next);
    phoenix.storage.set(storageKey(accountId), categories);
    redraw(previous);
}

function setAccount(id) {
    const next = idOf(id);
    if (!next || next === accountId) return false;
    accountId = next;
    load();
    return true;
}

// --- category operations ---------------------------------------------------------

function categoryOf(channelId) {
    return categories.find((c) => c.channels.includes(channelId)) || null;
}

/** By 1-based position, exact name, or the only name starting with the query (case-insensitive). */
function findCategory(query) {
    const text = cleanName(query).toLowerCase();
    if (!text) return null;
    if (/^\d{1,3}$/.test(text)) return categories[Number(text) - 1] || null;
    const exact = categories.find((c) => c.name.toLowerCase() === text);
    if (exact) return exact;
    const byId = categories.find((c) => c.id === query);
    if (byId) return byId;
    const prefixed = categories.filter((c) => c.name.toLowerCase().startsWith(text));
    return prefixed.length === 1 ? prefixed[0] : null;
}
function requireCategory(query) {
    const cat = findCategory(query);
    if (!cat) throw new UserError(`No category matches "${cleanName(query)}".`);
    return cat;
}

function createCategory(name, color) {
    const clean = cleanName(name);
    if (!clean) throw new UserError("A category needs a name.");
    if (categories.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
        throw new UserError(`Category "${clean}" already exists.`);
    }
    const cat = { id: newId(), name: clean, color: color ?? DEFAULT_COLOR, collapsed: false, channels: [] };
    save([...categories, cat]);
    return cat;
}

function renameCategory(query, name) {
    const cat = requireCategory(query);
    const clean = cleanName(name);
    if (!clean) throw new UserError("A category needs a name.");
    save(categories.map((c) => (c.id === cat.id ? { ...c, name: clean } : c)));
    return clean;
}

function recolorCategory(query, color) {
    const cat = requireCategory(query);
    save(categories.map((c) => (c.id === cat.id ? { ...c, color } : c)), cat.channels);
}

function deleteCategory(query) {
    const cat = requireCategory(query);
    save(categories.filter((c) => c.id !== cat.id), cat.channels);
    return cat;
}

function toggleCollapsed(query, value) {
    const cat = requireCategory(query);
    const collapsed = typeof value === "boolean" ? value : !cat.collapsed;
    save(categories.map((c) => (c.id === cat.id ? { ...c, collapsed } : c)));
    return collapsed;
}

/** Moves a category to 1-based `position`, clamped. */
function moveCategory(query, position) {
    const cat = requireCategory(query);
    const rest = categories.filter((c) => c.id !== cat.id);
    const to = Math.max(0, Math.min(rest.length, Math.round(Number(position) || 1) - 1));
    rest.splice(to, 0, cat);
    save(rest);
    return to + 1;
}

/** Pins `channelId` into a category (creating the default one if needed), moving it out of any other. */
function pin(channelId, query) {
    const id = idOf(channelId);
    if (!id) throw new UserError("That is not a DM channel id.");
    let list = categories;
    let cat = query ? findCategory(query) : null;
    if (query && !cat) {
        cat = { id: newId(), name: cleanName(query) || DEFAULT_NAME, color: DEFAULT_COLOR, collapsed: false, channels: [] };
        list = [...list, cat];
    } else if (!cat) {
        cat = list[0] || null;
        if (!cat) {
            cat = { id: newId(), name: DEFAULT_NAME, color: DEFAULT_COLOR, collapsed: false, channels: [] };
            list = [...list, cat];
        }
    }
    const target = cat.id;
    save(list.map((c) => {
        const channels = c.channels.filter((ch) => ch !== id);
        if (c.id === target) channels.push(id);
        return { ...c, channels };
    }), [id]);
    return categories.find((c) => c.id === target);
}

function unpin(channelId) {
    const id = idOf(channelId);
    const cat = id ? categoryOf(id) : null;
    if (!cat) return null;
    save(categories.map((c) => ({ ...c, channels: c.channels.filter((ch) => ch !== id) })), [id]);
    return cat;
}

/**
 * Reads Vencord/Equicord PinDMs data: a category array, `{ categories: [...] }`,
 * an object keyed by account (`PinDMsCategories-<id>` or a bare id), or the old
 * comma-separated `pinnedDMs` id list.
 */
function parseImport(text) {
    const raw = String(text ?? "").trim();
    if (!raw) throw new UserError("Paste the PinDMs JSON to import.");
    const data = parse(raw);
    if (data === null) {
        const ids = raw.split(/[\s,]+/).map(idOf).filter(Boolean);
        if (!ids.length) throw new UserError("That is neither PinDMs JSON nor a list of DM ids.");
        return [{ name: DEFAULT_NAME, color: DEFAULT_COLOR, collapsed: false, channels: ids }];
    }
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object") {
        if (Array.isArray(data.categories)) return data.categories;
        if (Array.isArray(data.userCategories)) return data.userCategories;
        if (typeof data.pinnedDMs === "string") return parseImport(data.pinnedDMs);
        const keys = Object.keys(data).filter((k) => Array.isArray(data[k]));
        const mine = accountId && keys.find((k) => k.endsWith(accountId));
        if (mine || keys.length === 1) return data[mine || keys[0]];
        if (keys.length > 1) throw new UserError("That export holds several accounts; switch to the matching one or paste one list.");
    }
    throw new UserError("Unrecognized PinDMs data.");
}

function importCategories(text, mode) {
    const incoming = normalizeList(parseImport(text));
    if (!incoming.length) throw new UserError("Nothing to import.");
    if (mode === "replace") {
        save(incoming);
        return incoming.length;
    }
    // Merge: same-named categories absorb the incoming DMs, others are appended.
    let list = categories.map((c) => ({ ...c, channels: c.channels.slice() }));
    for (const inc of incoming) {
        list = list.map((c) => ({ ...c, channels: c.channels.filter((ch) => !inc.channels.includes(ch)) }));
        const same = list.find((c) => c.name.toLowerCase() === inc.name.toLowerCase());
        if (same) same.channels.push(...inc.channels);
        else list.push({ ...inc, id: list.some((c) => c.id === inc.id) ? newId() : inc.id });
    }
    save(list);
    return incoming.length;
}

function exportJson() {
    return JSON.stringify(categories, null, 2);
}

// --- cache index -----------------------------------------------------------------

function nameOfUser(user) {
    return user?.global_name || user?.globalName || user?.username || null;
}

function ingestDm(row) {
    const ch = parse(row?.v);
    if (!ch) return null;
    const type = Number(ch.type);
    if (type !== DM && type !== GROUP_DM) return null;
    const id = idOf(ch.id) || idOf(String(row.k || "").split(":").pop());
    if (!id) return null;
    const recipients = [];
    for (const r of Array.isArray(ch.recipient_ids) ? ch.recipient_ids : []) {
        const rid = idOf(r);
        if (rid && !recipients.includes(rid)) recipients.push(rid);
    }
    for (const u of Array.isArray(ch.recipients) ? ch.recipients : []) {
        const rid = idOf(u?.id);
        if (!rid) continue;
        if (!recipients.includes(rid)) recipients.push(rid);
        if (!users.has(rid)) users.set(rid, { name: nameOfUser(u) });
    }
    const dm = {
        id,
        type,
        name: typeof ch.name === "string" && ch.name.trim() ? ch.name.trim() : null,
        recipients,
        lastMessageId: idOf(ch.last_message_id),
    };
    dms.set(id, dm);
    if (type === DM && recipients[0]) userToDm.set(recipients[0], id);
    return dm;
}

async function refreshIndex() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
        if (typeof phoenix.stores?.sql !== "function") return;
        try {
            const me = parse((await phoenix.stores.sql(ME_SQL))?.[0]?.v);
            if (alive && me?.id && setAccount(me.id)) redraw();
        } catch {}
        let rows = [];
        try { rows = await phoenix.stores.sql(DMS_SQL); } catch { return; }
        if (!alive) return;
        for (const row of rows || []) ingestDm(row);
        try {
            const readRows = await phoenix.stores.sql(READS_SQL);
            for (const row of readRows || []) {
                const id = idOf(row?.k);
                if (id) reads.set(id, idOf(row.readLast));
            }
        } catch {}
        try {
            const userRows = await phoenix.stores.sql(DM_USERS_SQL);
            for (const row of userRows || []) {
                const uid = idOf(row?.k);
                const user = parse(row?.v);
                if (uid && user) users.set(uid, { name: nameOfUser(user) });
            }
        } catch {}
    })();
    try { await refreshing; } finally { refreshing = null; }
}

async function lookupDm(channelId) {
    const id = idOf(channelId);
    if (!id) return null;
    if (dms.has(id)) return dms.get(id);
    try {
        const rows = await phoenix.stores.sql(
            "SELECT k, CAST(v AS TEXT) AS v FROM channels WHERE k = ? LIMIT 1",
            pad20(0) + ":" + pad20(id),
        );
        return rows?.[0] ? ingestDm(rows[0]) : null;
    } catch { return null; }
}

/** A DM channel id from a channel id, a 1:1 recipient's user id, or a mention/link. */
async function resolveDm(value) {
    const id = targetOf(value);
    if (!id) return null;
    if (userToDm.has(id)) return userToDm.get(id);
    if (await lookupDm(id)) return id;
    await refreshIndex();
    if (userToDm.has(id)) return userToDm.get(id);
    return dms.has(id) ? id : null;
}

function dmName(channelId) {
    const dm = dms.get(channelId);
    if (!dm) return `Unknown DM (${channelId})`;
    if (dm.name) return dm.name;
    const names = dm.recipients.map((uid) => users.get(uid)?.name || `User ${uid}`);
    if (dm.type === DM) return names[0] || `DM ${channelId}`;
    return names.join(", ") || "Group DM";
}

function dmStatus(channelId) {
    const dm = dms.get(channelId);
    if (!dm || dm.type !== DM) return dm?.type === GROUP_DM ? "👥" : "";
    const status = presence.get(dm.recipients[0]);
    return STATUS_DOTS[status] || "";
}

function isUnread(channelId) {
    const dm = dms.get(channelId);
    return !!dm && reads.has(channelId) && newer(dm.lastMessageId, reads.get(channelId));
}

function pinnedUserIds(channelIds) {
    const out = [];
    for (const chId of channelIds) {
        const dm = dms.get(chId);
        if (dm?.type === DM && dm.recipients[0]) out.push(dm.recipients[0]);
    }
    return out;
}

// --- settings ----------------------------------------------------------------------

const settings = phoenix.settings.define({
    serverListButton: {
        type: "switch",
        title: "Pinned DMs button under Home",
        description: "A button in the server list, under Home, that opens the Pins drawer.",
        default: true,
        onChange: () => mountServerButton(),
    },
    accountPanel: {
        type: "switch",
        title: "Pins panel above your account",
        description: "A small panel with one button per category for quick access.",
        default: false,
        onChange: () => drawPanel(),
    },
    decorate: {
        type: "switch",
        title: "Pin marker on pinned DMs",
        description: "Draws a pin after pinned 1:1 DM users. Phoenix keys these by person, so it also shows in server member lists.",
        default: true,
        onChange: () => updateDecorations(),
    },
    nativeSections: {
        type: "switch",
        title: "Native DM list sections",
        description: HAS_NATIVE
            ? "This runtime has setDmListSections: draw categories as collapsible sections in the DM list. Don't enable dm-folders at the same time; only one plugin's sections show."
            : "Needs a Sunbird build with setDmListSections (PR #491, Linux x86-64). Absent on this runtime, so this does nothing.",
        default: true,
        onChange: () => syncNative(),
    },
    openDrawer: {
        type: "button",
        title: "Open pinned DMs",
        onPress: () => run(null, () => openDrawer()),
    },
});

// --- UI ------------------------------------------------------------------------------

function run(ctx, fn) {
    if (!alive) return;
    Promise.resolve()
        .then(fn)
        .catch((e) => {
            if (!alive) return;
            if (e instanceof UserError) say(ctx, e.message);
            else { phoenix.log.error("PinDMs:", e?.message || String(e)); say(ctx, "PinDMs: " + (e?.message || String(e))); }
        });
}

function openDm(channelId) {
    if (typeof phoenix.ui.openUrl !== "function") { toast("Opening links is not supported on this runtime."); return; }
    try { phoenix.ui.openUrl("discord://-/channels/@me/" + channelId); } catch (e) { toast(e?.message || String(e)); }
}

function closePage() {
    if (!page) return;
    try { page.close(); } catch {}
    page = null;
}

function drawerSections() {
    const sections = [];
    const total = categories.reduce((n, c) => n + c.channels.length, 0);
    sections.push({
        type: "text",
        text: categories.length
            ? `${categories.length} categor${categories.length === 1 ? "y" : "ies"} · ${total} pinned DM${total === 1 ? "" : "s"}`
            : "No pinned DMs yet. Right-click a DM or use a message's \"Pin DM\" action, or /pins pin.",
    });
    for (const cat of categories) {
        const unread = cat.channels.filter(isUnread).length;
        const buttons = [{
            label: cat.collapsed ? "Expand" : "Collapse",
            onPress: () => run(null, () => { toggleCollapsed(cat.id); openDrawer(); }),
        }];
        if (!cat.collapsed) {
            for (const chId of cat.channels) {
                const dot = dmStatus(chId);
                buttons.push({
                    label: `${dot ? dot + " " : ""}${dmName(chId)}${isUnread(chId) ? "  •" : ""}`,
                    onPress: () => { closePage(); openDm(chId); },
                });
            }
        }
        sections.push({
            type: "buttons",
            title: `${cat.collapsed ? "▸" : "▾"} ${cat.name} (${cat.channels.length}${unread ? ` · ${unread} unread` : ""})`,
            buttons,
        });
    }
    sections.push({
        type: "buttons",
        title: "Manage",
        buttons: [
            { label: "Unpin a DM…", onPress: () => run(null, pickUnpin) },
            { label: "Move a DM to another category…", onPress: () => run(null, pickMove) },
            { label: "Reorder categories…", onPress: () => run(null, pickReorder) },
            { label: "Delete a category…", danger: true, onPress: () => run(null, pickDelete) },
            { label: "Copy PinDMs JSON", onPress: () => { phoenix.ui.copy(exportJson()); toast("Copied categories JSON"); } },
            { label: "Refresh names", onPress: () => run(null, async () => { users.clear(); await refreshIndex(); openDrawer(); }) },
        ],
    });
    sections.push({
        type: "text",
        title: "Commands",
        text: "/pins open · pin · unpin · create · rename · color · delete · collapse · move · list · import · export",
    });
    return sections;
}

function openDrawer() {
    if (!alive) return;
    closePage();
    page = phoenix.ui.openPage({ title: "Pinned DMs", sections: drawerSections() });
}

async function chooseFrom(title, labels) {
    if (!labels.length) return -1;
    return phoenix.ui.choose({ title, options: labels });
}

function pinnedEntries() {
    return categories.flatMap((c) => c.channels.map((ch) => ({ ch, cat: c })));
}

async function pickUnpin() {
    const entries = pinnedEntries();
    if (!entries.length) throw new UserError("Nothing is pinned.");
    const i = await chooseFrom("Unpin which DM?", entries.map((e) => `${dmName(e.ch)} — ${e.cat.name}`));
    if (i < 0 || !alive) return;
    unpin(entries[i].ch);
    toast(`Unpinned ${dmName(entries[i].ch)}`);
    if (page) openDrawer();
}

async function pickMove() {
    const entries = pinnedEntries();
    if (!entries.length) throw new UserError("Nothing is pinned.");
    const i = await chooseFrom("Move which DM?", entries.map((e) => `${dmName(e.ch)} — ${e.cat.name}`));
    if (i < 0 || !alive) return;
    const j = await chooseFrom("Move to which category?", categories.map((c) => c.name));
    if (j < 0 || !alive) return;
    const cat = pin(entries[i].ch, categories[j].id);
    toast(`Moved to ${cat.name}`);
    if (page) openDrawer();
}

async function pickReorder() {
    if (categories.length < 2) throw new UserError("Need at least two categories to reorder.");
    const i = await chooseFrom("Move which category?", categories.map((c) => c.name));
    if (i < 0 || !alive) return;
    const cat = categories[i];
    const j = await chooseFrom(`Put "${cat.name}" at position…`, categories.map((_, n) => String(n + 1)));
    if (j < 0 || !alive) return;
    moveCategory(cat.id, j + 1);
    if (page) openDrawer();
}

async function pickDelete() {
    if (!categories.length) throw new UserError("There are no categories.");
    const i = await chooseFrom("Delete which category? (its DMs are unpinned)", categories.map((c) => `${c.name} (${c.channels.length})`));
    if (i < 0 || !alive) return;
    const cat = deleteCategory(categories[i].id);
    toast(`Deleted ${cat.name}`);
    if (page) openDrawer();
}

function mountServerButton() {
    if (serverButton) { try { serverButton(); } catch {} serverButton = null; }
    if (!alive || !settings.serverListButton || typeof phoenix.ui.addServerListButton !== "function") return;
    serverButton = phoenix.ui.addServerListButton({ label: "Pinned DMs", onPress: () => run(null, openDrawer) });
}

function drawPanel() {
    const wanted = alive && settings.accountPanel && typeof phoenix.ui.addUserPanel === "function";
    if (!wanted) {
        if (panel) { try { panel(); } catch {} panel = null; }
        return;
    }
    const content = {
        title: "📌 Pinned DMs",
        subtitle: categories.length
            ? categories.map((c) => `${c.name} ${c.channels.length}`).join(" · ").slice(0, 60)
            : "No categories yet",
        buttons: [
            { label: "All", onPress: () => run(null, openDrawer) },
            ...categories.slice(0, PANEL_BUTTONS - 1).map((cat) => ({
                label: cat.name.slice(0, 12),
                onPress: () => run(null, async () => {
                    const current = categories.find((c) => c.id === cat.id);
                    if (!current?.channels.length) throw new UserError(`"${cat.name}" is empty.`);
                    const i = await chooseFrom(current.name, current.channels.map((ch) => `${dmStatus(ch) ? dmStatus(ch) + " " : ""}${dmName(ch)}`));
                    if (i >= 0 && alive) openDm(current.channels[i]);
                }),
            })),
        ],
    };
    if (panel) panel.update(content);
    else panel = phoenix.ui.addUserPanel(content);
}

let decoration = null;
function renderDecoration(ctx) {
    if (!alive || !settings.decorate) return null;
    const chId = userToDm.get(idOf(ctx?.userId));
    const cat = chId ? categoryOf(chId) : null;
    if (!cat) return null;
    const color = argb(cat.color);
    return { text: "📌", color, icons: [{ svg: PIN_SVG, color }] };
}
function updateDecorations(channelIds) {
    if (!decoration || typeof decoration.update !== "function") return;
    try {
        if (!channelIds) decoration.update();
        else for (const uid of pinnedUserIds(channelIds)) decoration.update(uid);
    } catch {}
}

function nativeSections() {
    return categories.map((c) => ({
        id: c.id,
        title: c.name,
        color: argb(c.color),
        collapsed: c.collapsed,
        badge: String(c.channels.length),
        channelIds: c.channels.slice(),
        shownIds: c.collapsed ? c.channels.filter(isUnread) : c.channels.slice(),
    }));
}
function syncNative() {
    const wanted = alive && HAS_NATIVE && settings.nativeSections && categories.length > 0;
    if (!wanted) {
        if (nativeHandle) { try { nativeHandle(); } catch {} nativeHandle = null; }
        nativeKey = null;
        return;
    }
    const sections = nativeSections();
    const key = JSON.stringify(sections);
    if (nativeHandle && key === nativeKey) return;
    nativeKey = key;
    if (nativeHandle) { nativeHandle.update(sections); return; }
    nativeHandle = phoenix.ui.setDmListSections({
        sections,
        onToggle: (id) => run(null, () => { toggleCollapsed(id); }),
    }) || null;
}

/** Message and context-menu actions carry one row per category, so they are rebuilt on change. */
function mountActions() {
    while (actionRemovers.length) { try { actionRemovers.pop()(); } catch {} }
    if (!alive) return;
    const children = (resolve) => [
        ...(categories.length ? categories : [{ id: null, name: DEFAULT_NAME }]).map((cat) => ({
            label: `Pin to ${cat.name}`,
            onPress: (ctx) => run(null, async () => {
                const chId = await resolve(ctx);
                if (!chId) throw new UserError("Could not find that DM in Phoenix's cache.");
                const done = pin(chId, cat.id || undefined);
                toast(`Pinned ${dmName(chId)} to ${done.name}`);
            }),
        })),
        {
            label: "Unpin",
            danger: true,
            onPress: (ctx) => run(null, async () => {
                const chId = await resolve(ctx);
                const was = chId ? unpin(chId) : null;
                toast(was ? `Unpinned from ${was.name}` : "This DM is not pinned.");
            }),
        },
    ];
    const fromMessage = async (ctx) => {
        const id = idOf(ctx?.channelId);
        return id && (await lookupDm(id)) ? id : null;
    };
    actionRemovers.push(phoenix.ui.addMessageAction({
        label: "Pin DM",
        priority: -10,
        visible: (ctx) => {
            const id = idOf(ctx?.channelId);
            if (!id) return false;
            if (dms.has(id)) return true;
            return lookupDm(id).then((dm) => !!dm);
        },
        children: children(fromMessage),
    }));
    if (typeof phoenix.ui.addMenuAction !== "function") return;
    const fromMenu = async (ctx) => {
        const ch = idOf(ctx?.channelId);
        if (ch && (dms.has(ch) || (await lookupDm(ch)))) return ch;
        const uid = idOf(ctx?.userId);
        return uid ? resolveDm(uid) : null;
    };
    const relabel = (ctx) => {
        const chId = (idOf(ctx?.channelId) && dms.has(idOf(ctx.channelId))) ? idOf(ctx.channelId) : userToDm.get(idOf(ctx?.userId));
        const current = chId ? categoryOf(chId) : null;
        const rows = (categories.length ? categories : [{ id: null, name: DEFAULT_NAME }])
            .map((cat) => (current && current.id === cat.id ? `✓ ${cat.name}` : `Pin to ${cat.name}`));
        rows.push({ label: current ? `Unpin from ${current.name}` : "Unpin", danger: true });
        return rows;
    };
    for (const target of ["user", "channel"]) {
        actionRemovers.push(phoenix.ui.addMenuAction({
            target,
            label: "Pin DM",
            priority: -10,
            visible: (ctx) => target === "user"
                ? userToDm.has(idOf(ctx?.userId))
                : dms.has(idOf(ctx?.channelId)),
            children: children(fromMenu),
            relabel,
        }));
    }
}

let actionsKey = null;
function redraw(changedChannels) {
    if (!alive) return;
    const key = JSON.stringify([accountId, categories.map((c) => [c.id, c.name])]);
    if (key !== actionsKey) { actionsKey = key; mountActions(); }
    updateDecorations(changedChannels);
    drawPanel();
    syncNative();
}

// --- /pins ---------------------------------------------------------------------------

function categoryOption(required) {
    return {
        name: "category",
        description: "Category name or position",
        type: "text",
        required,
        autocomplete: (typed) => {
            const t = String(typed || "").toLowerCase();
            return categories
                .filter((c) => c.name.toLowerCase().includes(t))
                .slice(0, 25)
                .map((c) => ({ name: `${c.name} (${c.channels.length})`, value: c.name }));
        },
    };
}
const dmOption = {
    name: "dm",
    description: "DM/group DM channel id, user id or mention (defaults to the open DM)",
    type: "text",
    required: false,
    autocomplete: (typed) => {
        const t = String(typed || "").toLowerCase();
        const out = [];
        for (const [id] of dms) {
            const name = dmName(id);
            if (!t || name.toLowerCase().includes(t)) out.push({ name: `${name}${categoryOf(id) ? " 📌" : ""}`.slice(0, 100), value: id });
            if (out.length >= 25) break;
        }
        return out;
    },
};

const SUBCOMMANDS = [
    { name: "open", description: "Open the Pinned DMs drawer" },
    { name: "list", description: "List categories and their DMs (only you see it)" },
    { name: "pin", description: "Pin a DM into a category (creates it if missing)", options: [{ ...categoryOption(false), description: "Category (default: first, or \"Pinned\")" }, dmOption] },
    { name: "unpin", description: "Unpin a DM", options: [dmOption] },
    { name: "create", description: "Create a category", options: [
        { name: "name", description: "Category name", type: "text", required: true, maxLength: MAX_NAME },
        { name: "color", description: "#rrggbb or a preset (grey, teal, green, blue, purple, pink, gold, orange, red, slate)", type: "text", required: false },
    ] },
    { name: "rename", description: "Rename a category", options: [categoryOption(true), { name: "name", description: "New name", type: "text", required: true, maxLength: MAX_NAME }] },
    { name: "color", description: "Recolor a category", options: [categoryOption(true), { name: "color", description: "#rrggbb or a preset name", type: "text", required: true }] },
    { name: "delete", description: "Delete a category (its DMs are unpinned)", options: [categoryOption(true)] },
    { name: "collapse", description: "Collapse or expand a category", options: [categoryOption(true), { name: "collapsed", description: "Leave out to toggle", type: "boolean", required: false }] },
    { name: "move", description: "Move a category to a position", options: [categoryOption(true), { name: "position", description: "1 = top", type: "integer", required: true, minValue: 1, maxValue: 100 }] },
    { name: "import", description: "Import Vencord/Equicord PinDMs JSON (or a comma-separated id list)", options: [
        { name: "json", description: "Categories JSON", type: "text", required: true },
        { name: "mode", description: "Merge into or replace your categories", type: "text", required: false, choices: [{ name: "merge", value: "merge" }, { name: "replace", value: "replace" }] },
    ] },
    { name: "export", description: "Copy your categories as PinDMs JSON" },
];

/** Fallback for runtimes that pass only `args`: "<sub> word word ...", last option takes the rest. */
function parseArgs(args) {
    const raw = (Array.isArray(args) ? args.join(" ") : String(args || "")).trim();
    const words = raw.match(/"[^"]*"|\S+/g) || [];
    const sub = (words.shift() || "open").toLowerCase();
    const spec = SUBCOMMANDS.find((s) => s.name === sub);
    const options = {};
    (spec?.options || []).forEach((opt, i, all) => {
        const value = i === all.length - 1 ? words.slice(i).join(" ") : words[i];
        if (value) options[opt.name] = value.replace(/^"|"$/g, "");
    });
    return { sub: spec ? sub : "open", options };
}

async function executePins(args, ctx) {
    if (!alive) return;
    if (ctx?.currentUserId && setAccount(ctx.currentUserId)) redraw();
    const fromCtx = Array.isArray(ctx?.subcommand) && ctx.subcommand.length;
    const { sub, options } = fromCtx
        ? { sub: String(ctx.subcommand[ctx.subcommand.length - 1]).toLowerCase(), options: ctx.options || {} }
        : parseArgs(args);
    const dmArg = async () => {
        const value = options.dm ?? ctx?.channelId;
        const chId = value ? await resolveDm(value) : null;
        if (!chId) throw new UserError(options.dm ? "Could not find that DM in Phoenix's cache." : "Open a DM or pass the dm option.");
        return chId;
    };
    switch (sub) {
        case "open": openDrawer(); return;
        case "list": {
            if (!categories.length) { say(ctx, "No categories yet. Try /pins create or /pins pin."); return; }
            const lines = categories.map((c, i) => `${i + 1}. ${c.collapsed ? "▸" : "▾"} ${c.name} (${hex(c.color)})\n` +
                (c.channels.length ? c.channels.map((ch) => `   • ${dmName(ch)}`).join("\n") : "   (empty)"));
            say(ctx, lines.join("\n"));
            return;
        }
        case "pin": {
            const chId = await dmArg();
            const cat = pin(chId, options.category ? String(options.category) : undefined);
            say(ctx, `📌 Pinned ${dmName(chId)} to ${cat.name}.`);
            return;
        }
        case "unpin": {
            const chId = await dmArg();
            const was = unpin(chId);
            say(ctx, was ? `Unpinned ${dmName(chId)} from ${was.name}.` : `${dmName(chId)} is not pinned.`);
            return;
        }
        case "create": {
            const color = options.color ? parseColor(options.color) : DEFAULT_COLOR;
            if (color === null) throw new UserError("Color must be #rrggbb or a preset name.");
            const cat = createCategory(options.name, color);
            say(ctx, `Created category ${cat.name}.`);
            return;
        }
        case "rename": {
            const name = renameCategory(options.category, options.name);
            say(ctx, `Renamed to ${name}.`);
            return;
        }
        case "color": {
            const color = parseColor(options.color);
            if (color === null) throw new UserError("Color must be #rrggbb or a preset name.");
            recolorCategory(options.category, color);
            say(ctx, `Recolored to ${hex(color)}.`);
            return;
        }
        case "delete": {
            const cat = deleteCategory(options.category);
            say(ctx, `Deleted ${cat.name} (${cat.channels.length} DM${cat.channels.length === 1 ? "" : "s"} unpinned).`);
            return;
        }
        case "collapse": {
            const value = typeof options.collapsed === "boolean" ? options.collapsed
                : options.collapsed === "true" ? true : options.collapsed === "false" ? false : undefined;
            const collapsed = toggleCollapsed(options.category, value);
            say(ctx, collapsed ? "Collapsed." : "Expanded.");
            return;
        }
        case "move": {
            const position = moveCategory(options.category, options.position);
            say(ctx, `Moved to position ${position}.`);
            return;
        }
        case "import": {
            const mode = String(options.mode || "merge").toLowerCase() === "replace" ? "replace" : "merge";
            const count = importCategories(options.json, mode);
            await refreshIndex();
            say(ctx, `Imported ${count} categor${count === 1 ? "y" : "ies"} (${mode}).`);
            return;
        }
        case "export": {
            phoenix.ui.copy(exportJson());
            say(ctx, `Copied ${categories.length} categor${categories.length === 1 ? "y" : "ies"} as PinDMs JSON.`);
            return;
        }
        default:
            openDrawer();
    }
}

removers.push(phoenix.commands.register({
    name: "pins",
    description: "Pinned DM categories",
    subcommands: SUBCOMMANDS,
    execute(args, ctx) {
        run(ctx, () => executePins(args, ctx));
    },
}));

// --- events & lifecycle ------------------------------------------------------------------

function listen(name, callback) {
    const sig = phoenix.gateway?.[name];
    if (!sig || typeof phoenix.on !== "function") return;
    const remove = phoenix.on(sig, (e) => { if (alive) callback(e); });
    if (typeof remove === "function") removers.push(remove);
}

listen("presenceUpdate", (e) => {
    const uid = idOf(e?.user?.id);
    if (uid && typeof e?.status === "string") presence.set(uid, e.status);
});
listen("messageCreate", (msg) => {
    const chId = idOf(msg?.channel_id);
    if (!chId || msg?.guild_id) return;
    const dm = dms.get(chId);
    if (dm) {
        dm.lastMessageId = idOf(msg.id) || dm.lastMessageId;
        if (idOf(msg?.author?.id) === accountId) reads.set(chId, dm.lastMessageId);
        if (categoryOf(chId)) syncNative();
    } else {
        lookupDm(chId);
    }
});

if (typeof phoenix.onAccountSwitch === "function") {
    phoenix.onAccountSwitch((userId) => {
        if (!alive) return;
        if (setAccount(userId)) {
            dms.clear(); userToDm.clear(); reads.clear();
            if (page) closePage();
            redraw();
            refreshIndex().then(() => { if (alive) { updateDecorations(); syncNative(); } });
        }
    });
}

if (typeof phoenix.ui.addMemberDecoration === "function") {
    decoration = phoenix.ui.addMemberDecoration({ priority: 5, render: renderDecoration });
}

load();
redraw();
mountServerButton();

(async () => {
    await refreshIndex();
    if (!alive) return;
    updateDecorations();
    syncNative();
    drawPanel();
    // Catches reads and DMs the gateway listeners miss.
    while (alive) {
        await phoenix.sleep(REFRESH_MS);
        if (!alive) break;
        await refreshIndex();
        if (alive) syncNative();
    }
})().catch((e) => phoenix.log.warn("PinDMs refresh stopped:", e?.message || String(e)));

phoenix.onUnload(() => {
    alive = false;
    closePage();
    while (actionRemovers.length) { try { actionRemovers.pop()(); } catch {} }
    while (removers.length) { try { removers.pop()(); } catch {} }
    if (decoration) { try { decoration(); } catch {} decoration = null; }
    if (serverButton) { try { serverButton(); } catch {} serverButton = null; }
    if (panel) { try { panel(); } catch {} panel = null; }
    if (nativeHandle) { try { nativeHandle(); } catch {} nativeHandle = null; }
});
