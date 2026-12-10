// @description Save and switch custom status presets
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read discord-write
/* SPDX-License-Identifier: GPL-3.0-or-later
 * StatusPresets for Sunbird. Inspired by Equicord StatusPresets (Equicord contributors).
 */
const PRESET_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v12H9l-5 4Z"/></svg>';
const CLEAR_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 1 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4Z"/></svg>';

let alive = true, panel = null, button = null, current = null, me = null, busy = false;
const cleanup = [];
const settings = phoenix.settings.define({
    placement: {
        type: "select",
        title: "Placement",
        description: "Where to show the status preset controls",
        options: [
            { value: "accountRow", label: "Inside account bar (next to Mute)" },
            { value: "userPanel", label: "Above account bar (stacked row)" },
            { value: "composerBar", label: "In message composer bar (next to Emoji)" },
            { value: "hidden", label: "Hidden (use /status or settings)" },
        ],
        default: "accountRow",
        onChange: v => mount(v),
    },
    manager: { type: "button", title: "Manage presets", onPress: () => safe(picker) },
});
function presets() { const v = phoenix.storage.get("presets"); return Array.isArray(v) ? v.filter(p => p && typeof p.label === "string" && typeof p.text === "string") : []; }
function expiry(v, now = Date.now()) {
    if (v == null || v === "NEVER") return 0;
    if (v === "TODAY") { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.getTime(); }
    const n = ({ "30m": 1800000, "1h": 3600000, "4h": 14400000 })[v] || Number(v);
    if (!Number.isSafeInteger(n) || n <= 0 || !Number.isSafeInteger(now + n)) throw Error("Invalid expiry duration");
    return now + n;
}
function save(label, text, emoji = "", clearAfter = "NEVER") {
    label = label.trim(); if (!label || (!text && !emoji)) throw Error("A name and status text or emoji are required");
    expiry(clearAfter);
    const custom = /^<a?:([^:]+):(\d+)>$/.exec(emoji);
    const list = presets(), old = list.find(p => p.label.toLowerCase() === label.toLowerCase());
    const p = { id: old?.id || `preset_${Date.now()}_${Math.random().toString(36).slice(2)}`, label, text, emojiName: custom ? custom[1] : emoji || null, emojiId: custom ? custom[2] : null, clearAfter };
    phoenix.storage.set("presets", [...list.filter(x => x !== old), p]); return p;
}
function varint(n) { n = BigInt(n); const a = []; do { let b = Number(n & 127n); n >>= 7n; a.push(b | (n ? 128 : 0)); } while (n); return a; }
function field(n, bytes) { return [...varint(n * 8 + 2), ...varint(bytes.length), ...bytes]; }
function fixed64(n) {
    let v = BigInt(n);
    const a = [];
    for (let i = 0; i < 8; i++) {
        a.push(Number(v & 255n));
        v >>= 8n;
    }
    return a;
}
function utf8(s) { const a = []; for (const c of s) { const n = c.codePointAt(0); if (n < 128) a.push(n); else if (n < 2048) a.push(192 | n >> 6, 128 | n & 63); else if (n < 65536) a.push(224 | n >> 12, 128 | n >> 6 & 63, 128 | n & 63); else a.push(240 | n >> 18, 128 | n >> 12 & 63, 128 | n >> 6 & 63, 128 | n & 63); } return a; }
function base64(a) { const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"; let s = ""; for (let i = 0; i < a.length; i += 3) { const n = (a[i] << 16) | ((a[i + 1] || 0) << 8) | (a[i + 2] || 0); s += abc[n >>> 18] + abc[n >>> 12 & 63] + (i + 1 < a.length ? abc[n >>> 6 & 63] : "=") + (i + 2 < a.length ? abc[n & 63] : "="); } return s; }
function encode(s) {
    let b = [];
    if (s) {
        if (s.text) b.push(...field(1, utf8(s.text)));
        if (s.emoji_id) b.push(17, ...fixed64(s.emoji_id));
        if (s.emoji_name) b.push(...field(3, utf8(s.emoji_name)));
        if (s.expires_at_ms) b.push(33, ...fixed64(s.expires_at_ms));
    }
    return base64(field(11, field(2, b)));
}
function parsed(v) { return typeof v === "string" ? JSON.parse(v) : v; }
async function apply(p) {
    if (!alive || busy) return; busy = true;
    try {
        const s = p ? { text: p.text, emoji_id: p.emojiId, emoji_name: p.emojiName, expires_at_ms: expiry(p.clearAfter) } : null;
        let done = false;
        try { const h = JSON.stringify(await phoenix.discord.command("hello")); if (alive && h.includes("set_setting")) { const r = parsed(await phoenix.discord.command("set_setting", { key: "status.custom_status", value: s })); if (r?.error || r?.ok === false) throw Error("Unsupported setting"); done = true; } } catch (_) {}
        if (!alive) return;
        if (!done) { const r = await phoenix.discord.patch("/users/@me/settings-proto/1", { settings: encode(s) }); if (!r.ok) throw Error(`Status update failed (${r.status})`); }
        if (alive) { current = s; redraw(); }
    } finally { busy = false; }
}
async function readCurrent() {
    try {
        const r = parsed(await phoenix.discord.command("get_settings"));
        if (!alive) return current;
        if (r?.status && "custom_status" in r.status) current = r.status.custom_status;
        else if (r && "custom_status" in r) current = r.custom_status;
        redraw();
    } catch (_) {}
    return current;
}
async function picker() {
    const list = presets(); const i = await phoenix.ui.choose({ title: "Status presets", options: [...list.map(p => p.label), "Save current status as preset", "Clear status", "Delete preset"] });
    if (!alive || i == null || i < 0) return;
    if (i < list.length) return apply(list[i]);
    if (i === list.length) { const s = await readCurrent(); if (!alive) return; if (!s || (!s.text && !s.emoji_name)) throw Error("No current custom status available"); save(s.text || s.emoji_name, s.text || "", s.emoji_id ? `<:${s.emoji_name}:${s.emoji_id}>` : s.emoji_name || ""); }
    else if (i === list.length + 1) await apply(null);
    else if (i === list.length + 2) { const j = await phoenix.ui.choose({ title: "Delete preset", options: list.map(p => p.label) }); if (alive && list[j]) phoenix.storage.set("presets", presets().filter(p => p.id !== list[j].id)); }
}
async function safe(fn) { try { if (alive) await fn(); } catch (e) { if (alive) phoenix.ui.toast(e.message || String(e)); } }
function hasCustomStatus(s) {
    if (!s) return false;
    return (typeof s.text === "string" && s.text.trim().length > 0) || Boolean(s.emoji_name) || Boolean(s.emoji_id);
}
function formatStatus(s) {
    if (!hasCustomStatus(s)) return "No custom status";
    const emoji = s.emoji_id ? `:${s.emoji_name || "emoji"}:` : (s.emoji_name || "");
    const text = typeof s.text === "string" ? s.text.trim() : "";
    const combined = [emoji, text].filter(Boolean).join(" ").trim();
    if (!combined) return "No custom status";
    return combined.length > 48 ? `${combined.slice(0, 47)}…` : combined;
}
function panelSpec() {
    return {
        title: "Status presets",
        subtitle: formatStatus(current),
        buttons: [
            { label: "Choose preset", icon: PRESET_ICON, active: hasCustomStatus(current), onPress: () => safe(picker) },
            { label: "Clear status", icon: CLEAR_ICON, onPress: () => safe(() => apply(null)) },
        ],
    };
}
function buttonLabel() {
    return hasCustomStatus(current) ? `Status presets — ${formatStatus(current)}` : "Status presets";
}
function redraw() {
    if (!alive) return;
    if (panel) {
        if (typeof panel.update === "function") {
            try { panel.update(panelSpec()); } catch (err) { phoenix.log?.warn?.("panel update failed:", err); }
        }
        return;
    }
    if (button && typeof button.update === "function") {
        try { button.update({ label: buttonLabel() }); } catch (err) { phoenix.log?.warn?.("button update failed:", err); }
    }
}
function unmount() {
    if (panel) { const h = panel; panel = null; try { h(); } catch {} }
    if (button) { const h = button; button = null; try { h(); } catch {} }
}
function tryAddButton(name) {
    const fn = phoenix.ui?.[name];
    if (typeof fn !== "function") return null;
    try {
        const h = fn({ label: buttonLabel(), icon: PRESET_ICON, onPress: () => safe(picker) });
        return typeof h === "function" ? h : null;
    } catch (err) {
        phoenix.log?.warn?.(`${name} failed:`, err);
        return null;
    }
}
function mount(v) {
    unmount();
    if (!alive) return;
    const placement = v || settings.placement || "accountRow";
    if (placement === "hidden") return;
    if (placement === "userPanel" && typeof phoenix.ui?.addUserPanel === "function") {
        try {
            const h = phoenix.ui.addUserPanel(panelSpec());
            if (typeof h === "function") { panel = h; return; }
        } catch (err) {
            phoenix.log?.warn?.("addUserPanel failed, falling back to account bar:", err);
        }
    }
    if (placement === "composerBar") {
        button = tryAddButton("addComposerButton");
        if (button) return;
    }
    button = tryAddButton("addAccountButton");
}
cleanup.push(phoenix.commands.register({ name: "status", description: "Manage custom status presets", options: [{ name: "args", description: "save name | text | emoji | expiry, use name, delete name, clear, list", type: "text", required: false }], execute: (args, ctx) => safe(async () => {
    const rawArg = ctx?.options?.args ?? args;
    const raw = (Array.isArray(rawArg) ? rawArg.join(" ") : String(rawArg || "")).trim(); const m = /^(\S+)\s*(.*)$/.exec(raw);
    if (!m) return picker(); const op = m[1].toLowerCase(), rest = m[2];
    if (op === "save") { const [name, text, emoji, duration] = rest.split("|").map(s => s.trim()); save(name || "", text || "", emoji, duration || "NEVER"); }
    else if (op === "clear") await apply(null);
    else if (op === "list") { const out = presets().map(p => p.label).join("\n") || "No presets saved"; if (typeof ctx?.reply === "function") ctx.reply(out); else phoenix.ui.toast(out); }
    else if (op === "use" || op === "delete") { const p = presets().find(p => p.label.toLowerCase() === rest.toLowerCase()); if (!p) throw Error("Preset not found"); if (op === "use") await apply(p); else phoenix.storage.set("presets", presets().filter(x => x.id !== p.id)); }
    else throw Error("Use /status [save name | text | emoji | expiry, use name, delete name, clear, list]");
}) }));
const gw = phoenix.gateway || {};
for (const name of ["ready", "presenceUpdate"]) if (gw[name]) {
    const off = phoenix.on(gw[name], e => {
        if (!alive) return;
        if (name === "ready") {
            me = e.user?.id;
            if (e.user_settings && "custom_status" in e.user_settings) { current = e.user_settings.custom_status; redraw(); }
            else readCurrent();
        }
        else if (me && e.user?.id === me) {
            const a = (e.activities || []).find(a => a.type === 4);
            current = a ? { text: a.state || "", emoji_name: a.emoji?.name, emoji_id: a.emoji?.id } : null;
            redraw();
        }
    }); if (typeof off === "function") cleanup.push(off);
}
mount(settings.placement);
readCurrent();
phoenix.onUnload(() => { alive = false; unmount(); for (const off of cleanup) if (typeof off === "function") off(); current = null; });
