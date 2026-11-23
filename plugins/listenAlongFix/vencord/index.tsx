/*
 * ListenAlongFix - Vencord plugin (renderer side)
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Discord's Listen Along tells Spotify's Web API to play the host's track on
 * your desktop client. The API reports success but the desktop app ignores it.
 * This plugin reads Discord's own Listen Along state and exposes it locally so
 * the companion Spicetify extension can play the track through the local player.
 *
 * One user can be set in settings. When they start playing, a small card
 * above the account panel asks before Listen Along starts, and their
 * reconnect window is longer.
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { createRoot, FluxDispatcher, IconUtils, PresenceStore, RelationshipStore, UserStore } from "@webpack/common";
import type { Root } from "react-dom/client";

import type { ListenAlongState } from "./native";

const Native = VencordNative.pluginHelpers.ListenAlongFix as PluginNative<typeof import("./native")>;

interface SyncingWith {
    userId: string;
    partyId: string;
    trackId: string;
    startTime: number;
}

const SpotifyStore = findStoreLazy("SpotifyStore") as {
    getSyncingWith(): SyncingWith | null | undefined;
    /** What Discord sees our Spotify playing; null while paused. */
    getTrack(): { id: string; } | null | undefined;
};

const settings = definePluginSettings({
    graceSeconds: {
        type: OptionType.SLIDER,
        description: "How long to keep waiting for the host after their Spotify activity disappears (seconds)",
        default: 20,
        markers: [0, 5, 10, 20, 30, 45, 60, 90, 120],
        stickToMarkers: true
    },
    autoUserId: {
        type: OptionType.STRING,
        description: "Discord user ID to offer Listen Along for. Turn on Developer Mode, right-click their profile, and choose Copy User ID. Leave empty to disable.",
        placeholder: "123456789012345678",
        default: "",
        isValid(value: string) {
            const v = value.trim();
            if (!v) return true;
            if (!/^\d{17,20}$/.test(v)) return "That doesn't look like a Discord user ID";
            return true;
        }
    },
    autoGraceSeconds: {
        type: OptionType.SLIDER,
        description: "How long to keep reconnecting to the person above after their Spotify activity drops",
        default: 300,
        markers: [60, 120, 180, 300, 600, 900, 1800],
        stickToMarkers: true,
        componentProps: {
            onValueRender: (v: number) => `${v / 60} min`
        }
    }
}, {
    autoGraceSeconds: {
        disabled() {
            return !pinnedUserId(this.store.autoUserId);
        }
    }
});

const POLL_MS = 1000;
// Discord stops Listen Along 5s after playback mismatches, so don't retry faster
const REJOIN_COOLDOWN_MS = 6000;
// Ignore a one-off presence blip before asking
const PROMPT_DELAY_MS = 3000;
// Hide the card if it's ignored this long; it won't come back until their next burst
const PROMPT_TIMEOUT_MS = 30_000;

/** The session we're following, kept alive after Discord drops it. */
interface Session {
    id: string;
    userId: string;
    trackId: string;
    startTime: number;
    /** epoch ms when the host's activity disappeared, null while visible */
    hostLostAt: number | null;
    /** Discord stopped syncing because the host vanished; we keep following */
    detached: boolean;
}

let interval: ReturnType<typeof setInterval> | null = null;
let tickQueued = false;
let session: Session | null = null;
/**
 * Set when Discord's Listen Along ends: true if our Spotify was still on the
 * host's track (the user clicked stop), false if it wasn't (Discord stopped it
 * on its own after ~5 s of mismatch). null when no stop has been seen.
 */
let stopWhileInSync: boolean | null = null;
/** Host we let go of because the user took over in Spotify. Ignored until Discord stops syncing with them too. */
let releasedUserId: string | null = null;
let lastPayload = "";
let running = false;
/** User id whose current Spotify presence we already asked about. */
let askedUserId: string | null = null;
let askedForBurst = false;
/** When the pinned user's Spotify activity first showed up this burst. */
let pinnedSeenAt = 0;

interface Prompt {
    userId: string;
    name: string;
    avatar: string | undefined;
    title: string;
    artist: string | undefined;
    art: string | undefined;
    shownAt: number;
}

/** Card currently on screen, null when hidden. */
let prompt: Prompt | null = null;
let promptHost: HTMLDivElement | null = null;
let promptRoot: Root | null = null;

function pinnedUserId(raw?: string | null): string | null {
    const id = (raw !== undefined ? raw : settings.store.autoUserId)?.trim() ?? "";
    return /^\d{17,20}$/.test(id) ? id : null;
}

function graceMs(userId: string) {
    const seconds = userId === pinnedUserId() ? settings.store.autoGraceSeconds : settings.store.graceSeconds;
    return seconds * 1000;
}

function displayName(userId: string) {
    try {
        const nick = RelationshipStore?.getNickname(userId);
        const user = UserStore?.getUser(userId);
        return nick || user?.globalName || user?.username || "them";
    } catch {
        return "them";
    }
}

interface SpotifyActivity {
    details?: string;
    state?: string;
    assets?: { large_image?: string; };
}

/** Album art from the activity, which stores it as "spotify:<image id>". */
function albumArt(activity: SpotifyActivity) {
    const art = activity.assets?.large_image;
    return art?.startsWith("spotify:") ? `https://i.scdn.co/image/${art.slice("spotify:".length)}` : undefined;
}

function avatarUrl(userId: string) {
    try {
        const user = UserStore?.getUser(userId);
        return user ? IconUtils.getUserAvatarURL(user, false, 32) : undefined;
    } catch {
        return undefined;
    }
}

const INACTIVE = (): ListenAlongState => ({
    active: false,
    sessionId: null,
    trackId: null,
    startTime: null,
    hostPlaying: false,
    updatedAt: Date.now()
});

/** Whether Discord sees our Spotify playing this track. */
function playingTrack(trackId: string) {
    return SpotifyStore.getTrack?.()?.id === trackId;
}

function findHostActivity(userId: string) {
    return PresenceStore.getActivities(userId)
        ?.find(a => a.sync_id != null && a.party?.id?.startsWith("spotify:"));
}

let lastRejoinAt = -Infinity;

/**
 * Re-join Discord's Listen Along once the host is back, so Discord's own
 * "Listening along" UI returns. This is the same event the Listen Along
 * button dispatches. Discord also re-sends its (ignored) remote play command,
 * which is harmless.
 */
function rejoin(userId: string, activity: unknown) {
    const now = Date.now();
    if (now - lastRejoinAt < REJOIN_COOLDOWN_MS) return;
    lastRejoinAt = now;
    console.log("[ListenAlongFix] dispatching ACTIVITY_SYNC for", userId);
    FluxDispatcher.dispatch({ type: "ACTIVITY_SYNC", activity, userId });
}

/**
 * Start following right away instead of waiting for Discord. Discord ignores
 * Listen Along until Spotify is an active device, which an idle client isn't.
 * The detached session gets the track playing locally, and the rejoin loop in
 * buildState hands it to Discord once Spotify counts as active.
 */
function beginJoin(userId: string, activity: { sync_id?: string; timestamps?: { start?: number | string; }; }) {
    if (!activity.sync_id) return;
    console.log("[ListenAlongFix] joining", userId);
    session = {
        id: `${userId}:${Date.now()}`,
        userId,
        trackId: activity.sync_id,
        startTime: activity.timestamps?.start != null ? Number(activity.timestamps.start) : Date.now(),
        hostLostAt: null,
        detached: true
    };
    rejoin(userId, activity);
    tick();
}

function resetPrompt() {
    askedUserId = null;
    askedForBurst = false;
    pinnedSeenAt = 0;
}

/** The account panel at the bottom of the channel list (avatar, mic, settings). */
function findAccountPanel() {
    return document.querySelector<HTMLElement>('section[class*="panels_"]');
}

/** Pin the card just above the account panel, or bottom-left if it's not on screen. */
function positionPrompt() {
    if (!promptHost) return;
    const rect = findAccountPanel()?.getBoundingClientRect();
    const { style } = promptHost;
    if (rect && rect.width > 0) {
        style.left = `${rect.left + 8}px`;
        style.width = `${rect.width - 16}px`;
        style.bottom = `${window.innerHeight - rect.top + 8}px`;
    } else {
        style.left = "80px";
        style.width = "224px";
        style.bottom = "64px";
    }
}

function CloseIcon() {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path
                fill="currentColor"
                d="M17.3 18.7a1 1 0 0 0 1.4-1.4L13.42 12l5.3-5.3a1 1 0 0 0-1.42-1.4L12 10.58l-5.3-5.3a1 1 0 0 0-1.4 1.42L10.58 12l-5.3 5.3a1 1 0 1 0 1.42 1.4L12 13.42l5.3 5.3Z"
            />
        </svg>
    );
}

function PromptCard({ prompt, onAccept, onDismiss }: { prompt: Prompt; onAccept(): void; onDismiss(): void; }) {
    return (
        <div className="vc-laf-card" role="dialog" aria-label={`Listen along with ${prompt.name}`}>
            <div className="vc-laf-header">
                {prompt.avatar && <img className="vc-laf-avatar" src={prompt.avatar} alt="" />}
                <span className="vc-laf-heading">
                    <span className="vc-laf-name">{prompt.name}</span> is listening to Spotify
                </span>
                <button className="vc-laf-close" aria-label="Dismiss" onClick={onDismiss}>
                    <CloseIcon />
                </button>
            </div>
            <div className="vc-laf-activity">
                {prompt.art && <img className="vc-laf-art" src={prompt.art} alt="" />}
                <div className="vc-laf-text">
                    <div className="vc-laf-title" title={prompt.title}>{prompt.title}</div>
                    {prompt.artist && <div className="vc-laf-artist" title={prompt.artist}>by {prompt.artist}</div>}
                </div>
            </div>
            <Button className="vc-laf-join" size="small" variant="primary" onClick={onAccept}>
                Listen Along
            </Button>
        </div>
    );
}

function renderPrompt() {
    if (!prompt) {
        promptRoot?.render(null);
        return;
    }
    if (!promptHost || !promptRoot) {
        promptHost = document.createElement("div");
        promptHost.className = "vc-laf-host";
        // Inside #app-mount like Discord's own layers, so theme variables apply
        (document.getElementById("app-mount") ?? document.body).appendChild(promptHost);
        promptRoot = createRoot(promptHost);
    }
    positionPrompt();

    const { userId } = prompt;
    promptRoot.render(
        <ErrorBoundary noop>
            <PromptCard
                prompt={prompt}
                onAccept={() => {
                    dismissPrompt();
                    if (!running) return;
                    const current = findHostActivity(userId);
                    if (current) beginJoin(userId, current);
                    else console.log("[ListenAlongFix] host stopped playing before join", userId);
                }}
                onDismiss={dismissPrompt}
            />
        </ErrorBoundary>
    );
}

function dismissPrompt() {
    if (!prompt) return;
    prompt = null;
    renderPrompt();
}

function destroyPrompt() {
    prompt = null;
    promptRoot?.unmount();
    promptHost?.remove();
    promptRoot = null;
    promptHost = null;
}

/**
 * One prompt per Spotify presence burst. The button joins; dismissing leaves
 * them alone until their activity disappears and comes back.
 */
function considerPrompt(now: number) {
    const id = pinnedUserId();
    const me = UserStore?.getCurrentUser?.()?.id;
    if (!id || id === me) {
        dismissPrompt();
        resetPrompt();
        return;
    }

    if (askedUserId !== id) {
        askedUserId = id;
        askedForBurst = false;
        pinnedSeenAt = 0;
        dismissPrompt();
    }

    const sync = SpotifyStore.getSyncingWith?.();
    const withThem = session?.userId === id || sync?.userId === id;
    const host = findHostActivity(id);

    if (!host || withThem) {
        if (!host && !withThem) {
            askedForBurst = false;
            pinnedSeenAt = 0;
            dismissPrompt();
        } else if (withThem) {
            askedForBurst = true;
            dismissPrompt();
        }
        return;
    }

    // Don't ask over an ongoing Listen Along with somebody else
    if (session || sync) {
        dismissPrompt();
        return;
    }

    if (!pinnedSeenAt) pinnedSeenAt = now;
    if (prompt) {
        if (now - prompt.shownAt > PROMPT_TIMEOUT_MS) {
            console.log("[ListenAlongFix] prompt timed out for", id);
            dismissPrompt();
            return;
        }
        // Follow the account panel if the window or channel list resized
        positionPrompt();
        return;
    }
    if (askedForBurst || now - pinnedSeenAt < PROMPT_DELAY_MS) return;

    askedForBurst = true;
    console.log("[ListenAlongFix] asking about", id);
    prompt = {
        userId: id,
        name: displayName(id),
        avatar: avatarUrl(id),
        title: host.details || "Spotify",
        artist: host.state,
        art: albumArt(host),
        shownAt: now
    };
    renderPrompt();
}

function buildState(): ListenAlongState {
    const now = Date.now();
    const discordSync = SpotifyStore.getSyncingWith?.();
    if (releasedUserId && discordSync?.userId !== releasedUserId) releasedUserId = null;
    const sync = discordSync?.userId === releasedUserId ? null : discordSync;

    const stoppedInSync = stopWhileInSync;
    stopWhileInSync = null;

    if (sync) {
        // New session whenever we start following someone else
        if (session?.userId !== sync.userId) {
            session = {
                id: `${sync.userId}:${Date.now()}`,
                userId: sync.userId,
                trackId: sync.trackId,
                startTime: sync.startTime,
                hostLostAt: null,
                detached: false
            };
        }
        session.detached = false;
    } else if (session && !session.detached) {
        // Discord ended Listen Along. It does that by itself ~5 s after our
        // playback stops matching the host: Spotify was slow to switch tracks,
        // or the host paused. Only a stop while we were still on the host's
        // track means the user clicked stop; otherwise keep following.
        const userStopped = stoppedInSync ?? playingTrack(session.trackId);
        if (userStopped && findHostActivity(session.userId)) session = null;
        else session.detached = true;
    }

    if (!session) return INACTIVE();

    // Presence is usually fresher than Discord's cached sync info
    const host = findHostActivity(session.userId);

    if (host?.sync_id) {
        session.hostLostAt = null;
        session.trackId = host.sync_id;
        session.startTime = host.timestamps?.start != null ? Number(host.timestamps.start) : session.startTime;
        // Hand the session back to Discord once it sees us on the host's track,
        // otherwise its mismatch check would end it again right away
        if (session.detached && !sync && playingTrack(host.sync_id)) rejoin(session.userId, host);
    } else if (sync) {
        session.trackId = sync.trackId;
        session.startTime = sync.startTime;
        session.hostLostAt ??= now;
    } else {
        session.hostLostAt ??= now;
        if (now - session.hostLostAt > graceMs(session.userId)) {
            session = null;
            return INACTIVE();
        }
    }

    return {
        active: true,
        sessionId: session.id,
        trackId: session.trackId,
        startTime: session.startTime,
        hostPlaying: session.hostLostAt == null,
        updatedAt: now
    };
}

/** The Spicetify extension reports when the user took over playback. */
function checkRelease() {
    Native.takeRelease().then(id => {
        if (!id || !session || session.id !== id) return;
        console.log("[ListenAlongFix] user took over in Spotify, stopping", session.userId);
        releasedUserId = session.userId;
        session = null;
        tick();
    }).catch(() => { });
}

/** Run a tick soon, outside the current Flux dispatch. */
function queueTick() {
    if (tickQueued || !running) return;
    tickQueued = true;
    setTimeout(() => {
        tickQueued = false;
        if (running) tick();
    }, 0);
}

function tick() {
    try {
        const state = buildState();
        // Only cross IPC when something meaningful changed
        const { updatedAt, ...comparable } = state;
        const payload = JSON.stringify(comparable);
        if (payload !== lastPayload) {
            lastPayload = payload;
            Native.setState(state);
        }
        considerPrompt(Date.now());
        if (session) checkRelease();
    } catch (e) {
        console.error("[ListenAlongFix]", e);
    }
}

export default definePlugin({
    name: "ListenAlongFix",
    description: "Makes Spotify Listen Along work with the desktop app (needs the ListenAlongFix Spicetify extension)",
    authors: [{ name: "mystic", id: 0n }],
    settings,

    flux: {
        ACTIVITY_SYNC_STOP() {
            // Discord pauses Spotify right after this, so check now
            if (session && !session.detached) stopWhileInSync = playingTrack(session.trackId);
            queueTick();
        },
        // React to the host changing tracks right away instead of on the next poll
        PRESENCE_UPDATES() {
            if (session) queueTick();
        }
    },

    start() {
        running = true;
        Native.startServer();
        session = null;
        stopWhileInSync = null;
        releasedUserId = null;
        lastPayload = "";
        resetPrompt();
        tick();
        interval = setInterval(tick, POLL_MS);
    },

    stop() {
        running = false;
        if (interval) clearInterval(interval);
        interval = null;
        session = null;
        releasedUserId = null;
        destroyPrompt();
        resetPrompt();
        Native.setState(INACTIVE());
        Native.stopServer();
    }
});
