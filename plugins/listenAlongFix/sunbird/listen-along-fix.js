// @description Spotify Listen Along, local Spotify playback controls, and optional synced lyrics via listen-along-relay + Spicetify
// @version 1.1.0
// @author mystic
// @platform desktop
// @permissions gateway http

/*
 * ListenAlongFix - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * 1. Reads Spotify listening presence from Discord's gateway and pushes active
 *    Listen Along sessions to listen-along-relay on 127.0.0.1:32145 so the
 *    companion Spicetify extension plays and syncs tracks locally.
 * 2. Shows local Spotify playback controls (Previous / Play-Pause / Next)
 *    above the account panel using the same relay.
 * 3. Optionally fetches synced lyrics from LRCLIB (toggleable via `showLyrics`).
 */

const POLL_MS = 1000;
const HEARTBEAT_MS = 5000;
const PROMPT_DELAY_MS = 3000;
const PROMPT_TIMEOUT_MS = 30_000;
const USER_CACHE_MAX = 2000;
const LYRICS_CACHE_MAX = 40;
const MAX_LINE_CHARS = 34;
const LRCLIB_URL = "https://lrclib.net/api/get";

const ICON_PREV = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M6 5a1 1 0 0 1 1 1v12a1 1 0 1 1-2 0V6a1 1 0 0 1 1-1Zm12.55 1.17A1 1 0 0 1 19 7v10a1 1 0 0 1-1.55.83l-7.5-5a1 1 0 0 1 0-1.66l7.5-5a1 1 0 0 1 1.1 0Z"/></svg>';
const ICON_PLAY = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.56-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z"/></svg>';
const ICON_PAUSE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M6 5a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5Zm7.5 0a1 1 0 0 1 1-1H17a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1V5Z"/></svg>';
const ICON_NEXT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M18 5a1 1 0 0 0-1 1v12a1 1 0 1 0 2 0V6a1 1 0 0 0-1-1ZM5.45 6.17A1 1 0 0 0 5 7v10a1 1 0 0 0 1.55.83l7.5-5a1 1 0 0 0 0-1.66l-7.5-5a1 1 0 0 0-1.1 0Z"/></svg>';
const ICON_LYRICS = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z"/></svg>';

const settings = phoenix.settings.define({
    relayUrl: {
        type: "text",
        title: "Relay URL",
        description: "Local address of listen-along-relay (default http://127.0.0.1:32145)",
        default: "http://127.0.0.1:32145",
    },
    relayToken: {
        type: "secret",
        title: "Relay token",
        description: "Token from %LOCALAPPDATA%\\ListenAlongRelay\\token.txt",
        default: "",
    },
    showSpotifyControls: {
        type: "switch",
        title: "Show Spotify playback controls",
        description: "Show album art, progress bar, and playback buttons above your account row when Spotify is running",
        default: true,
    },
    showLyrics: {
        type: "switch",
        title: "Show synced lyrics",
        description: "Fetch synced lyrics from LRCLIB to show the current line in the Spotify panel and enable the Lyrics button",
        default: true,
    },
    hideControlsWhenPaused: {
        type: "switch",
        title: "Hide controls while paused",
        description: "Hide the local Spotify playback panel when your music is paused",
        default: false,
    },
    previousRestartsTrack: {
        type: "switch",
        title: "Previous restarts current track",
        description: "Pressing Previous more than 3 seconds into a song restarts it instead of skipping back",
        default: true,
    },
    autoUserId: {
        type: "text",
        title: "Pinned user ID",
        description: "Discord user ID to offer Listen Along for when they start playing Spotify (leave empty to disable)",
        default: "",
    },
    graceSeconds: {
        type: "number",
        title: "Grace period (seconds)",
        description: "How long to wait after the host's Spotify activity drops before stopping",
        default: 20,
    },
    autoGraceSeconds: {
        type: "number",
        title: "Pinned user grace period (seconds)",
        description: "Longer reconnect window for the pinned user above",
        default: 300,
    },
});

/** @type {string | null} */
let currentUserId = null;

/**
 * Latest Spotify activity seen per user id.
 * @type {Map<string, {
 *   syncId: string,
 *   startTime: number,
 *   endTime: number | null,
 *   title: string,
 *   artist: string,
 *   album: string,
 *   art: string | undefined,
 *   seenAt: number
 * }>}
 */
const spotifyByUser = new Map();

/** @type {Map<string, string>} */
const userNames = new Map();

/**
 * Active Listen Along session.
 * @type {{
 *   id: string,
 *   userId: string,
 *   trackId: string,
 *   startTime: number,
 *   endTime: number | null,
 *   title: string,
 *   artist: string,
 *   album: string,
 *   art: string | undefined,
 *   hostLostAt: number | null
 * } | null}
 */
let session = null;

/**
 * Latest local Spotify player snapshot from listen-along-relay (`GET /player`).
 * @type {{
 *   playing: boolean,
 *   trackId: string | null,
 *   title: string | null,
 *   artist: string | null,
 *   album: string | null,
 *   art: string | null,
 *   durationMs: number,
 *   positionMs: number,
 *   updatedAt: number,
 *   fetchedAt: number
 * } | null}
 */
let localPlayer = null;

/**
 * Bounded LRCLIB cache keyed by `trackId|title|artist`.
 * @type {Map<string, { synced: { timeMs: number, text: string }[] | null, plain: string | null }>}
 */
const lyricsCache = new Map();
/** @type {Set<string>} */
const lyricsInFlight = new Set();

/** @type {{ userId: string, shownAt: number } | null} */
let promptState = null;
let askedUserId = null;
let askedForBurst = false;
let pinnedSeenAt = 0;

/** @type {Phoenix.UserPanelHandle | null} */
let panelHandle = null;
let lastPanelKey = "";
let lastStatePayload = "";
let lastPushAt = 0;
let relayReachable = true;
let missingTokenWarned = false;
let alive = true;
let tickRunning = false;
let tickPending = false;

function pinnedUserId() {
    const raw = (settings.autoUserId || "").trim();
    return /^\d{17,20}$/.test(raw) ? raw : null;
}

function graceMs(userId) {
    const raw = userId === pinnedUserId() ? settings.autoGraceSeconds : settings.graceSeconds;
    const secs = Number.isFinite(raw) ? Math.max(0, raw) : 20;
    return secs * 1000;
}

function relayBaseUrl() {
    const raw = (settings.relayUrl || "http://127.0.0.1:32145").trim();
    return raw.replace(/\/+$/, "");
}

function relayToken() {
    return (settings.relayToken || "").trim();
}

function rememberUser(user, nick) {
    if (!user || !user.id) return;
    const id = String(user.id);
    const name = (nick && String(nick).trim())
        || (user.global_name && String(user.global_name).trim())
        || (user.username && String(user.username).trim());
    if (!name) return;
    if (userNames.size >= USER_CACHE_MAX && !userNames.has(id)) {
        const oldest = userNames.keys().next().value;
        if (oldest !== undefined) userNames.delete(oldest);
    }
    userNames.set(id, name);
}

function displayName(userId) {
    return userNames.get(userId) || `User ${userId.slice(-4)}`;
}

function truncate(text, max) {
    if (!text) return "";
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatTime(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function albumArt(activity) {
    const raw = activity?.assets?.large_image;
    if (typeof raw !== "string") return undefined;
    if (raw.startsWith("spotify:")) {
        return `https://i.scdn.co/image/${raw.slice("spotify:".length)}`;
    }
    return undefined;
}

function extractSpotifyActivity(activities) {
    if (!Array.isArray(activities)) return null;
    const found = activities.find(
        (a) =>
            a &&
            typeof a.sync_id === "string" &&
            a.sync_id.length > 0 &&
            (a.party?.id?.startsWith("spotify:") || a.id === "spotify:1" || a.type === 2)
    );
    if (!found) return null;
    const now = Date.now();
    const startRaw = found.timestamps?.start;
    const endRaw = found.timestamps?.end;
    const startTime = startRaw != null && Number.isFinite(Number(startRaw)) ? Number(startRaw) : now;
    const endTime = endRaw != null && Number.isFinite(Number(endRaw)) ? Number(endRaw) : null;
    return {
        syncId: found.sync_id,
        startTime,
        endTime,
        title: typeof found.details === "string" && found.details ? found.details : "Spotify",
        artist: typeof found.state === "string" ? found.state.replace(/;\s*/g, ", ") : "",
        album: typeof found.assets?.large_text === "string" ? found.assets.large_text : "",
        art: albumArt(found),
        seenAt: now,
    };
}

function ingestPresence(entry) {
    if (!entry) return;
    const userId = entry.user?.id != null
        ? String(entry.user.id)
        : entry.user_id != null
            ? String(entry.user_id)
            : null;
    if (!userId) return;
    if (entry.user) rememberUser(entry.user);

    const spotify = extractSpotifyActivity(entry.activities);
    if (spotify) {
        spotifyByUser.set(userId, spotify);
    } else {
        spotifyByUser.delete(userId);
    }

    if ((session && session.userId === userId) || userId === pinnedUserId()) {
        scheduleTick();
    }
}

function ingestMergedPresences(merged) {
    if (!merged || typeof merged !== "object") return;
    if (Array.isArray(merged.friends)) {
        for (const p of merged.friends) ingestPresence(p);
    }
    if (Array.isArray(merged.guilds)) {
        for (const guildPresences of merged.guilds) {
            if (!Array.isArray(guildPresences)) continue;
            for (const p of guildPresences) ingestPresence(p);
        }
    }
}

function inactiveState(now) {
    return {
        active: false,
        sessionId: null,
        trackId: null,
        startTime: null,
        hostPlaying: false,
        updatedAt: now,
    };
}

function effectiveCurrentUserId(ctx) {
    if (currentUserId) return currentUserId;
    if (ctx?.currentUserId) {
        currentUserId = String(ctx.currentUserId);
        return currentUserId;
    }
    return null;
}

async function bootstrapCurrentUser() {
    if (currentUserId || !phoenix.stores?.sql) return;
    try {
        const rows = await phoenix.stores.sql("SELECT CAST(v AS TEXT) AS v FROM meta WHERE k = ?", "me");
        const raw = rows?.[0]?.v;
        if (typeof raw === "string") {
            const parsed = JSON.parse(raw);
            if (parsed?.id) currentUserId = String(parsed.id);
        }
    } catch {
        // READY and UiContext cover it if the store isn't ready yet.
    }
}

// --- LRCLIB synced lyrics (skipped completely when settings.showLyrics === false) ---

function lyricsKey(trackId, title, artist) {
    return `${trackId || ""}|${(title || "").trim().toLowerCase()}|${(artist || "").trim().toLowerCase()}`;
}

function parseLrc(lrcText) {
    if (typeof lrcText !== "string" || !lrcText.trim()) return null;
    const lines = [];
    const tagRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    for (const rawLine of lrcText.split(/\r?\n/)) {
        const timestamps = [];
        tagRe.lastIndex = 0;
        let match;
        let lastIndex = 0;
        while ((match = tagRe.exec(rawLine)) !== null) {
            const mins = Number(match[1]);
            const secs = Number(match[2]);
            const fracRaw = match[3] || "0";
            const ms = fracRaw.length === 1
                ? Number(fracRaw) * 100
                : fracRaw.length === 2
                    ? Number(fracRaw) * 10
                    : Number(fracRaw.slice(0, 3));
            timestamps.push((mins * 60 + secs) * 1000 + ms);
            lastIndex = tagRe.lastIndex;
        }
        if (!timestamps.length) continue;
        const text = rawLine.slice(lastIndex).trim();
        for (const timeMs of timestamps) {
            lines.push({ timeMs, text });
        }
    }
    if (!lines.length) return null;
    lines.sort((a, b) => a.timeMs - b.timeMs);
    return lines;
}

function findActiveLyric(synced, positionMs) {
    if (!synced || !synced.length) return null;
    const target = positionMs + 250;
    let active = null;
    for (let i = 0; i < synced.length; i++) {
        if (synced[i].timeMs <= target) active = synced[i];
        else break;
    }
    if (!active) return null;
    return active.text || "♪";
}

function setLyricsCache(key, value) {
    if (lyricsCache.size >= LYRICS_CACHE_MAX && !lyricsCache.has(key)) {
        const oldest = lyricsCache.keys().next().value;
        if (oldest !== undefined) lyricsCache.delete(oldest);
    }
    lyricsCache.set(key, value);
}

function requestLyrics(trackId, title, artist, album, durationMs) {
    if (!settings.showLyrics) return;
    if (!title || !artist) return;
    const key = lyricsKey(trackId, title, artist);
    if (lyricsCache.has(key) || lyricsInFlight.has(key)) return;

    lyricsInFlight.add(key);
    const primaryArtist = artist.split(",")[0].trim();
    const parts = [
        `track_name=${encodeURIComponent(title)}`,
        `artist_name=${encodeURIComponent(primaryArtist)}`,
    ];
    if (album) parts.push(`album_name=${encodeURIComponent(album)}`);
    if (durationMs && durationMs > 0) {
        parts.push(`duration=${encodeURIComponent(String(Math.round(durationMs / 1000)))}`);
    }

    (async () => {
        try {
            const res = await phoenix.fetch(`${LRCLIB_URL}?${parts.join("&")}`, {
                method: "GET",
                headers: { "User-Agent": "ListenAlongFix-Sunbird/1.1" },
            });
            if (!alive) return;
            if (!res.ok) {
                setLyricsCache(key, { synced: null, plain: null });
                return;
            }
            const data = res.json();
            const synced = parseLrc(data?.syncedLyrics);
            const plain = typeof data?.plainLyrics === "string" && data.plainLyrics.trim()
                ? data.plainLyrics.trim()
                : null;
            setLyricsCache(key, { synced, plain });
            if (synced || plain) renderPanel(Date.now());
        } catch {
            // Network hiccup; don't cache permanently so a later track retry works.
        } finally {
            lyricsInFlight.delete(key);
        }
    })();
}

function currentTrackForLyrics(now) {
    if (session && session.hostLostAt == null) {
        const durationMs = session.endTime && session.endTime > session.startTime
            ? session.endTime - session.startTime
            : 0;
        const positionMs = Math.max(0, now - session.startTime);
        return {
            trackId: session.trackId,
            title: session.title,
            artist: session.artist,
            album: session.album,
            durationMs,
            positionMs,
        };
    }
    if (localPlayer && localPlayer.title) {
        const positionMs = estimateLocalPosition(localPlayer, now);
        return {
            trackId: localPlayer.trackId,
            title: localPlayer.title,
            artist: localPlayer.artist || "",
            album: localPlayer.album || "",
            durationMs: localPlayer.durationMs || 0,
            positionMs,
        };
    }
    return null;
}

async function openLyricsSheet() {
    if (!settings.showLyrics) {
        phoenix.ui.toast("Lyrics are turned off in ListenAlongFix settings");
        return;
    }
    const track = currentTrackForLyrics(Date.now());
    if (!track) {
        phoenix.ui.toast("Nothing playing on Spotify");
        return;
    }
    const key = lyricsKey(track.trackId, track.title, track.artist);
    requestLyrics(track.trackId, track.title, track.artist, track.album, track.durationMs);
    const entry = lyricsCache.get(key);
    let body;
    if (!entry) {
        body = "Fetching lyrics from LRCLIB… press Lyrics again in a second.";
    } else if (entry.synced && entry.synced.length) {
        const activeLine = findActiveLyric(entry.synced, track.positionMs);
        body = entry.synced
            .map((l) => {
                const text = l.text || "♪";
                return activeLine && text === activeLine ? `▸ ${text}` : `  ${text}`;
            })
            .join("\n");
    } else if (entry.plain) {
        body = entry.plain;
    } else {
        body = "No lyrics found on LRCLIB for this track.";
    }

    const picked = await phoenix.ui.showSheet({
        title: `${track.title}${track.artist ? ` — ${track.artist}` : ""}`,
        text: body,
        options: ["Copy Lyrics", "Close"],
    });
    if (picked === 0 && (entry?.synced || entry?.plain)) {
        const plainOut = entry.plain || entry.synced.map((l) => l.text).filter(Boolean).join("\n");
        phoenix.ui.copy(plainOut);
        phoenix.ui.toast("Lyrics copied");
    }
}

// --- Listen Along session logic ---

function startFollowing(userId, ctx) {
    const id = String(userId).trim();
    const me = effectiveCurrentUserId(ctx);
    if (!id || (me && id === me)) return false;
    const host = spotifyByUser.get(id);
    if (!host) {
        phoenix.ui.toast(`${displayName(id)} isn't listening to Spotify right now`);
        return false;
    }
    const now = Date.now();
    promptState = null;
    if (id === pinnedUserId()) askedForBurst = true;
    session = {
        id: `${id}:${now}`,
        userId: id,
        trackId: host.syncId,
        startTime: host.startTime,
        endTime: host.endTime,
        title: host.title,
        artist: host.artist,
        album: host.album,
        art: host.art,
        hostLostAt: null,
    };
    phoenix.log.info(`Started Listen Along with ${displayName(id)} (${id})`);
    scheduleTick();
    return true;
}

function stopFollowing(reason) {
    if (!session) return;
    phoenix.log.info(`Stopped Listen Along with ${displayName(session.userId)}${reason ? `: ${reason}` : ""}`);
    session = null;
    scheduleTick();
}

function dismissPrompt() {
    if (!promptState) return;
    promptState = null;
    renderPanel(Date.now());
}

function resetPrompt() {
    askedUserId = null;
    askedForBurst = false;
    pinnedSeenAt = 0;
    promptState = null;
}

function considerPrompt(now) {
    const id = pinnedUserId();
    if (!id || id === currentUserId) {
        resetPrompt();
        return;
    }

    if (askedUserId !== id) {
        askedUserId = id;
        askedForBurst = false;
        pinnedSeenAt = 0;
        promptState = null;
    }

    const withThem = session && session.userId === id;
    const host = spotifyByUser.get(id);

    if (!host || withThem) {
        if (!host && !withThem) {
            askedForBurst = false;
            pinnedSeenAt = 0;
            promptState = null;
        } else if (withThem) {
            askedForBurst = true;
            promptState = null;
        }
        return;
    }

    if (session) {
        promptState = null;
        return;
    }

    if (!pinnedSeenAt) pinnedSeenAt = now;
    if (promptState) {
        if (now - promptState.shownAt > PROMPT_TIMEOUT_MS) {
            promptState = null;
        }
        return;
    }
    if (askedForBurst || now - pinnedSeenAt < PROMPT_DELAY_MS) return;

    askedForBurst = true;
    promptState = { userId: id, shownAt: now };
}

function buildState(now) {
    if (!session) return inactiveState(now);

    const host = spotifyByUser.get(session.userId);
    if (host) {
        session.hostLostAt = null;
        session.trackId = host.syncId;
        session.startTime = host.startTime;
        session.endTime = host.endTime;
        session.title = host.title;
        session.artist = host.artist;
        session.album = host.album;
        session.art = host.art;
    } else {
        if (session.hostLostAt == null) session.hostLostAt = now;
        if (now - session.hostLostAt > graceMs(session.userId)) {
            phoenix.log.info(`Grace period expired for ${displayName(session.userId)}`);
            session = null;
            return inactiveState(now);
        }
    }

    return {
        active: true,
        sessionId: session.id,
        trackId: session.trackId,
        startTime: session.startTime,
        hostPlaying: session.hostLostAt == null,
        updatedAt: now,
    };
}

// --- Local Spotify player helpers ---

function estimateLocalPosition(player, now) {
    if (!player) return 0;
    const base = Math.max(0, player.positionMs || 0);
    if (!player.playing) return base;
    const elapsed = Math.max(0, now - (player.fetchedAt || now));
    const estimated = base + elapsed;
    return player.durationMs > 0 ? Math.min(player.durationMs, estimated) : estimated;
}

async function fetchLocalPlayer() {
    if (!settings.showSpotifyControls) {
        localPlayer = null;
        return;
    }
    const token = relayToken();
    if (!token) return;
    try {
        const res = await phoenix.fetch(`${relayBaseUrl()}/player`, {
            method: "GET",
            headers: { "X-Bridge-Token": token },
        });
        if (!res.ok) return;
        const data = res.json();
        const p = data?.player;
        if (p && (p.title || p.trackId)) {
            localPlayer = {
                playing: !!p.playing,
                trackId: p.trackId || null,
                title: p.title || null,
                artist: p.artist || null,
                album: p.album || null,
                art: p.art || null,
                durationMs: Number(p.durationMs) || 0,
                positionMs: Number(p.positionMs) || 0,
                updatedAt: Number(p.updatedAt) || Date.now(),
                fetchedAt: Date.now(),
            };
        } else {
            localPlayer = null;
        }
    } catch {
        // Relay reachability is logged by pushState.
    }
}

async function sendPlayerCommand(command, positionMs) {
    const token = relayToken();
    if (!token) {
        phoenix.ui.toast("ListenAlongFix: set Relay token in plugin settings");
        return;
    }
    const body = positionMs != null ? { command, positionMs } : { command };
    try {
        const res = await phoenix.fetch(`${relayBaseUrl()}/command`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Bridge-Token": token,
            },
            body,
        });
        if (res.ok) {
            // Optimistically update play/pause state for snappy UI feedback.
            if (localPlayer) {
                if (command === "toggle") localPlayer.playing = !localPlayer.playing;
                else if (command === "play") localPlayer.playing = true;
                else if (command === "pause") localPlayer.playing = false;
                else if (command === "seek" && positionMs != null) {
                    localPlayer.positionMs = positionMs;
                    localPlayer.fetchedAt = Date.now();
                }
                renderPanel(Date.now());
            }
            await phoenix.sleep(250);
            if (alive) {
                await fetchLocalPlayer();
                renderPanel(Date.now());
            }
        } else if (res.status === 403) {
            phoenix.ui.toast("Relay rejected command (check Relay token)");
        }
    } catch {
        phoenix.ui.toast("Could not reach listen-along-relay");
    }
}

// --- Unified user panel rendering ---

function setPanel(spec) {
    if (!spec) {
        if (lastPanelKey !== "") {
            lastPanelKey = "";
            if (panelHandle) panelHandle.update(null);
        }
        return;
    }

    const key = JSON.stringify({
        image: spec.image || null,
        title: spec.title,
        subtitle: spec.subtitle || "",
        progress: spec.progress || null,
        buttons: (spec.buttons || []).map((b) => `${b.label}:${!!b.active}:${!!b.icon}`),
    });
    if (key === lastPanelKey) return;
    lastPanelKey = key;

    try {
        if (!panelHandle) {
            panelHandle = phoenix.ui.addUserPanel(spec);
        } else {
            panelHandle.update(spec);
        }
    } catch (err) {
        phoenix.log.warn("addUserPanel failed:", err);
    }
}

function lyricSubtitleLine(trackId, title, artist, album, durationMs, positionMs) {
    if (!settings.showLyrics || !title || !artist) return null;
    requestLyrics(trackId, title, artist, album, durationMs);
    const entry = lyricsCache.get(lyricsKey(trackId, title, artist));
    if (!entry?.synced) return null;
    const active = findActiveLyric(entry.synced, positionMs);
    return active ? truncate(`♪ ${active}`, MAX_LINE_CHARS) : null;
}

function renderPanel(now) {
    // 1. Pinned-user Listen Along prompt
    if (!session && promptState) {
        const host = spotifyByUser.get(promptState.userId);
        if (host) {
            const targetId = promptState.userId;
            const name = displayName(targetId);
            setPanel({
                image: host.art,
                title: truncate(`${name} is on Spotify`, MAX_LINE_CHARS),
                subtitle: truncate(host.artist ? `${host.title} — ${host.artist}` : host.title, MAX_LINE_CHARS),
                buttons: [
                    {
                        label: "Listen Along",
                        active: true,
                        onPress() {
                            dismissPrompt();
                            startFollowing(targetId);
                        },
                    },
                    {
                        label: "Dismiss",
                        onPress() {
                            dismissPrompt();
                        },
                    },
                ],
            });
            return;
        }
    }

    // 2. Active Listen Along session
    if (session) {
        const name = displayName(session.userId);
        const hostPlaying = session.hostLostAt == null;
        let progress;
        let durationMs = 0;
        let elapsedMs = 0;
        if (hostPlaying && session.endTime && session.endTime > session.startTime) {
            durationMs = session.endTime - session.startTime;
            elapsedMs = Math.min(durationMs, Math.max(0, now - session.startTime));
            progress = {
                value: durationMs > 0 ? elapsedMs / durationMs : 0,
                start: formatTime(elapsedMs),
                end: formatTime(durationMs),
            };
        }
        const trackLine = hostPlaying
            ? truncate(session.artist ? `${session.title} — ${session.artist}` : session.title, MAX_LINE_CHARS)
            : truncate(`Waiting for ${name}…`, MAX_LINE_CHARS);
        const lyricLine = hostPlaying
            ? lyricSubtitleLine(session.trackId, session.title, session.artist, session.album, durationMs, elapsedMs)
            : null;
        const subtitle = lyricLine ? `${trackLine}\n${lyricLine}` : trackLine;

        const buttons = [
            {
                label: "Stop",
                onPress() {
                    stopFollowing("stopped from panel");
                },
            },
        ];
        if (settings.showLyrics) {
            buttons.push({
                label: "Lyrics",
                icon: ICON_LYRICS,
                onPress() {
                    openLyricsSheet();
                },
            });
        }

        setPanel({
            image: session.art,
            title: truncate(`Listening with ${name}`, MAX_LINE_CHARS),
            subtitle,
            progress,
            buttons,
        });
        return;
    }

    // 3. Local Spotify playback controls
    if (settings.showSpotifyControls && localPlayer && localPlayer.title) {
        if (settings.hideControlsWhenPaused && !localPlayer.playing) {
            setPanel(null);
            return;
        }
        const positionMs = estimateLocalPosition(localPlayer, now);
        const durationMs = localPlayer.durationMs || 0;
        const progress = durationMs > 0
            ? {
                value: Math.min(1, Math.max(0, positionMs / durationMs)),
                start: formatTime(positionMs),
                end: formatTime(durationMs),
            }
            : undefined;

        const artistLine = truncate(localPlayer.artist || "Spotify", MAX_LINE_CHARS);
        const lyricLine = lyricSubtitleLine(
            localPlayer.trackId,
            localPlayer.title,
            localPlayer.artist || "",
            localPlayer.album || "",
            durationMs,
            positionMs
        );
        const subtitle = lyricLine ? `${artistLine}\n${lyricLine}` : artistLine;

        const buttons = [
            {
                label: "Previous",
                icon: ICON_PREV,
                onPress() {
                    const pos = estimateLocalPosition(localPlayer, Date.now());
                    if (settings.previousRestartsTrack && pos > 3000) {
                        sendPlayerCommand("seek", 0);
                    } else {
                        sendPlayerCommand("prev");
                    }
                },
            },
            {
                label: localPlayer.playing ? "Pause" : "Play",
                icon: localPlayer.playing ? ICON_PAUSE : ICON_PLAY,
                active: localPlayer.playing,
                onPress() {
                    sendPlayerCommand("toggle");
                },
            },
            {
                label: "Next",
                icon: ICON_NEXT,
                onPress() {
                    sendPlayerCommand("next");
                },
            },
        ];
        if (settings.showLyrics) {
            buttons.push({
                label: "Lyrics",
                icon: ICON_LYRICS,
                onPress() {
                    openLyricsSheet();
                },
            });
        }

        setPanel({
            image: localPlayer.art || undefined,
            title: truncate(localPlayer.title, MAX_LINE_CHARS),
            subtitle,
            progress,
            buttons,
        });
        return;
    }

    setPanel(null);
}

// --- Relay communication ---

async function pushState(state, force) {
    const token = relayToken();
    if (!token) {
        if (!missingTokenWarned && (state.active || settings.showSpotifyControls)) {
            missingTokenWarned = true;
            phoenix.log.warn("Relay token is empty — paste token.txt into ListenAlongFix settings");
            if (state.active) phoenix.ui.toast("ListenAlongFix: set Relay token in plugin settings");
        }
        return;
    }
    missingTokenWarned = false;

    const { updatedAt, ...comparable } = state;
    const payloadKey = JSON.stringify(comparable);
    const now = Date.now();
    const needsHeartbeat = state.active && now - lastPushAt >= HEARTBEAT_MS;
    if (!force && payloadKey === lastStatePayload && !needsHeartbeat) return;

    try {
        const res = await phoenix.fetch(`${relayBaseUrl()}/state`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Bridge-Token": token,
            },
            body: state,
        });
        if (res.ok) {
            lastStatePayload = payloadKey;
            lastPushAt = now;
            if (!relayReachable) {
                relayReachable = true;
                phoenix.log.info("Reconnected to listen-along-relay");
            }
        } else if (res.status === 403) {
            if (relayReachable) {
                relayReachable = false;
                phoenix.log.warn("Relay rejected request (403) — check Relay token setting");
            }
        }
    } catch (err) {
        if (relayReachable) {
            relayReachable = false;
            phoenix.log.warn("Could not reach listen-along-relay:", err);
        }
    }
}

async function checkRelease() {
    if (!session) return;
    const token = relayToken();
    if (!token) return;
    try {
        const res = await phoenix.fetch(`${relayBaseUrl()}/take-release`, {
            method: "POST",
            headers: { "X-Bridge-Token": token },
        });
        if (!res.ok) return;
        const data = res.json();
        const releasedId = data && typeof data.released === "string" ? data.released : null;
        if (releasedId && session && session.id === releasedId) {
            stopFollowing("user took over playback in Spotify");
        }
    } catch {}
}

let playerPollCounter = 0;

async function tick() {
    if (!alive) return;
    if (tickRunning) {
        tickPending = true;
        return;
    }
    tickRunning = true;
    try {
        do {
            tickPending = false;
            const now = Date.now();
            const state = buildState(now);
            considerPrompt(now);
            await pushState(state, false);
            if (session) {
                await checkRelease();
            } else if (settings.showSpotifyControls) {
                // Poll relay every 2s (progress interpolates smoothly in between).
                if (playerPollCounter % 2 === 0 || !localPlayer) {
                    await fetchLocalPlayer();
                }
                playerPollCounter += 1;
            } else {
                localPlayer = null;
            }
            renderPanel(Date.now());
        } while (tickPending && alive);
    } catch (err) {
        phoenix.log.error("tick error:", err);
    } finally {
        tickRunning = false;
    }
}

function scheduleTick() {
    if (!alive) return;
    if (tickRunning) {
        tickPending = true;
    } else {
        tick();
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
            for (const r of payload.relationships) {
                if (r?.user) rememberUser(r.user, r.nickname);
            }
        }
        if (Array.isArray(payload?.presences)) {
            for (const p of payload.presences) ingestPresence(p);
        }
        ingestMergedPresences(payload?.merged_presences);
    });
}

if (phoenix.gateway.readySupplemental) {
    phoenix.on(phoenix.gateway.readySupplemental, (payload) => {
        ingestMergedPresences(payload?.merged_presences);
    });
}

if (phoenix.gateway.guildCreate) {
    phoenix.on(phoenix.gateway.guildCreate, (payload) => {
        if (Array.isArray(payload?.members)) {
            for (const m of payload.members) {
                if (m?.user) rememberUser(m.user, m.nick);
            }
        }
        if (Array.isArray(payload?.presences)) {
            for (const p of payload.presences) ingestPresence(p);
        }
    });
}

if (phoenix.gateway.presenceUpdate) {
    phoenix.on(phoenix.gateway.presenceUpdate, (payload) => {
        ingestPresence(payload);
    });
}

if (phoenix.gateway.presencesReplace) {
    phoenix.on(phoenix.gateway.presencesReplace, (payload) => {
        if (Array.isArray(payload)) {
            for (const p of payload) ingestPresence(p);
        }
    });
}

if (phoenix.gateway.messageCreate) {
    phoenix.on(phoenix.gateway.messageCreate, (msg) => {
        if (msg?.author) rememberUser(msg.author, msg.member?.nick);
    });
}

// --- Message context menu & slash commands ---

const removeMessageAction = phoenix.ui.addMessageAction({
    label: "Listen Along (Spotify)",
    visible(ctx) {
        const authorId = ctx.message?.author?.id ? String(ctx.message.author.id) : null;
        const me = effectiveCurrentUserId(ctx);
        if (!authorId || (me && authorId === me)) return false;
        return spotifyByUser.has(authorId) || (session && session.userId === authorId);
    },
    onPress(ctx) {
        const author = ctx.message?.author;
        if (!author?.id) return;
        rememberUser(author);
        const id = String(author.id);
        if (session && session.userId === id) {
            stopFollowing("toggled off from message menu");
        } else {
            startFollowing(id, ctx);
        }
    },
});

const removeListenCommand = phoenix.commands.register({
    name: "listenalong",
    description: "Start or stop Spotify Listen Along (usage: /listenalong [userId | stop])",
    options: [
        { name: "target", description: "User ID to follow, or 'stop' (omit to list)", type: "text", required: false },
    ],
    execute(args, ctx) {
        const me = effectiveCurrentUserId(ctx);
        const rawArg = ctx?.options?.target ?? args;
        const arg = (typeof rawArg === "string" ? rawArg : "").trim();
        if (arg.toLowerCase() === "stop") {
            if (!session) {
                phoenix.ui.toast("Not currently listening along");
            } else {
                stopFollowing("stopped via /listenalong");
                phoenix.ui.toast("Listen Along stopped");
            }
            return;
        }
        if (/^\d{17,20}$/.test(arg)) {
            startFollowing(arg, ctx);
            return;
        }

        const lines = [];
        if (session) {
            const status = session.hostLostAt == null ? "playing" : "waiting for host";
            lines.push(`Active: ${displayName(session.userId)} — ${session.title} (${status})`);
        } else {
            lines.push("Active: none");
        }
        const listeners = [];
        for (const [uid, act] of spotifyByUser.entries()) {
            if (me && uid === me) continue;
            listeners.push(`• ${displayName(uid)} (${uid}): ${act.title}${act.artist ? ` — ${act.artist}` : ""}`);
            if (listeners.length >= 10) break;
        }
        if (listeners.length) {
            lines.push("", "Currently on Spotify:", ...listeners);
        } else {
            lines.push("", "No cached Spotify listeners yet (updates arrive as friends change tracks).");
        }
        ctx.reply(lines.join("\n"));
    },
});

const removeLyricsCommand = phoenix.commands.register({
    name: "lyrics",
    description: "Show full lyrics for the currently playing Spotify track",
    execute() {
        openLyricsSheet();
    },
});

// --- Main poll loop & cleanup ---

(async () => {
    await bootstrapCurrentUser();
    while (alive) {
        await tick();
        await phoenix.sleep(POLL_MS);
    }
})();

phoenix.onUnload(() => {
    alive = false;
    session = null;
    localPlayer = null;
    resetPrompt();
    if (panelHandle) {
        try {
            panelHandle();
        } catch {}
        panelHandle = null;
    }
    try {
        removeMessageAction();
    } catch {}
    try {
        removeListenCommand();
    } catch {}
    try {
        removeLyricsCommand();
    } catch {}
    pushState(inactiveState(Date.now()), true);
});
