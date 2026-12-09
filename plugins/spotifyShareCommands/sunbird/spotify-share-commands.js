// @description Share Spotify tracks, albums, artists, and cover art
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway http
/* SPDX-License-Identifier: GPL-3.0-or-later
 * SpotifyShareCommands: Sunbird adaptation of Vencord's SpotifyShareCommands.
 * Original project: https://github.com/Vendicated/Vencord
 */
const settings = phoenix.settings.define({
    relayFallback: { type: "switch", title: "Use local relay fallback", default: false },
    relayUrl: { type: "text", title: "Relay base URL", default: "http://127.0.0.1:32145" },
    relayToken: { type: "secret", title: "Relay bridge token", default: "" },
});
let alive = true;
let currentUserId = null;
let track = null;
const pendingByUser = new Map();
const removers = [];
const bootstrap = (async () => {
    try {
        const rows = await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "me");
        if (alive && !currentUserId && rows?.[0]?.v) {
            currentUserId = String(JSON.parse(rows[0].v).id || "") || null;
            if (currentUserId && track == null && pendingByUser.has(currentUserId)) {
                track = pendingByUser.get(currentUserId);
            }
        }
        pendingByUser.clear();
    } catch {}
})();
function extractActivity(p) {
    if (!p || !Array.isArray(p.activities)) return undefined;
    const a = p.activities.find(a => a && typeof a.sync_id === "string" && a.sync_id && (a.party?.id?.startsWith("spotify:") || a.id === "spotify:1" || (a.name === "Spotify" && Number(a.type) === 2)));
    const artist = typeof a?.state === "string" ? a.state.replace(/;\s*/g, ", ") : null;
    return a ? { trackId: a.sync_id, album: a.assets?.large_text, artist, art: a.assets?.large_image } : null;
}
function ingest(p) {
    const uid = String(p?.user?.id ?? p?.user_id ?? "");
    if (!uid) return;
    const extracted = extractActivity(p);
    if (extracted === undefined) return;
    if (!currentUserId) {
        if (pendingByUser.size >= 500 && !pendingByUser.has(uid)) pendingByUser.delete(pendingByUser.keys().next().value);
        pendingByUser.set(uid, extracted);
        return;
    }
    if (uid !== currentUserId) return;
    track = extracted;
}
function scan(value) {
    if (Array.isArray(value)) { for (const p of value) scan(p); }
    else if (value && typeof value === "object") {
        ingest(value);
        for (const key of ["presences", "merged_presences", "friends", "guilds"]) if (value[key]) scan(value[key]);
    }
}
function listen(name, callback) {
    if (!phoenix.gateway[name]) return;
    const remove = phoenix.on(phoenix.gateway[name], p => { if (alive) callback(p); });
    if (typeof remove === "function") removers.push(remove);
}
listen("ready", p => {
    currentUserId = p?.user?.id ? String(p.user.id) : currentUserId;
    track = null;
    scan(p);
});
listen("readySupplemental", scan);
listen("presenceUpdate", ingest);
function cover(raw) {
    if (typeof raw !== "string") return null;
    if (/^spotify:[a-zA-Z0-9]+$/.test(raw)) return "https://i.scdn.co/image/" + raw.slice(8);
    return /^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/.test(raw) ? raw : null;
}
async function share(kind) {
    await bootstrap;
    if (!alive) return;
    let data = track;
    if (!data && settings.relayFallback && typeof phoenix.fetch === "function") {
        try {
            const base = String(settings.relayUrl || "").replace(/\/+$/, "");
            // Never send the bridge token outside the local machine.
            if (/^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(base) && settings.relayToken) {
                const res = await phoenix.fetch(base + "/player", { headers: { "X-Bridge-Token": settings.relayToken } });
                if (res.ok) {
                    const body = res.json();
                    const p = body && typeof body === "object" && "player" in body ? body.player : body;
                    if (p && (p.trackId || p.title || p.album || p.artist || p.art)) data = p;
                }
            }
        } catch {}
    }
    if (!alive) return;
    let result;
    if (data) {
        if (kind === "track" && /^[a-zA-Z0-9]+$/.test(data.trackId || "")) result = "https://open.spotify.com/track/" + data.trackId;
        if (kind === "album") result = data.album;
        if (kind === "artist") result = data.artist;
        if (kind === "cover") result = cover(data.art);
    }
    if (typeof result === "string" && result.trim()) return result;
    phoenix.ui.toast(data ? "Spotify details unavailable" : "Nothing playing on Spotify");
}
for (const name of ["track", "album", "artist", "cover"]) {
    removers.push(phoenix.commands.register({ name, description: "Share Spotify " + name, execute: () => share(name) }));
}
phoenix.onUnload(() => {
    alive = false;
    track = null;
    pendingByUser.clear();
    for (const remove of removers.splice(0)) { try { remove(); } catch {} }
});
