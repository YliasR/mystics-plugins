// NAME: Listen Along Fix
// AUTHOR: mystic
// DESCRIPTION: Plays Discord Listen Along tracks through the local player. Requires the ListenAlongFix Vencord plugin.

(async function listenAlongFix() {
    // Keep in sync with PORT in vencord/native.ts
    const BRIDGE = "http://127.0.0.1:32145";
    // Fallback poll. Changes normally arrive through the event stream, which
    // keeps working when Spotify is in the background and its timers are throttled.
    const POLL_MS = 1000;
    const PLAYER_PLAYING_PUSH_MS = 2000;
    const PLAYER_PAUSED_PUSH_MS = 5000;
    // Allowed difference between our position and the host's before we seek
    const DRIFT_MS = 2500;
    // Minimum time between two seeks, so a slow seek doesn't cause a loop
    const SEEK_COOLDOWN_MS = 4000;
    // Grace period after we change track before we judge what the user did
    const SETTLE_MS = 5000;

    while (!Spicetify?.Player?.playUri || !Spicetify?.Platform) {
        await new Promise(r => setTimeout(r, 300));
    }

    const log = (...args) => console.log("[ListenAlongFix]", ...args);

    const session = {
        id: null,
        overridden: false,
        commandedUri: null,
        commandedAt: 0,
        lastSeekAt: 0,
        pausedByUs: false,
        knownDuration: 0
    };

    function resetSession(id) {
        session.id = id;
        session.overridden = false;
        session.commandedUri = null;
        session.commandedAt = 0;
        session.lastSeekAt = 0;
        session.pausedByUs = false;
        session.knownDuration = 0;
    }

    function currentUri() {
        const data = Spicetify.Player.data;
        return data?.item?.uri ?? data?.track?.uri ?? null;
    }

    function normalizeArtUrl(raw) {
        if (typeof raw !== "string" || !raw) return null;
        if (raw.startsWith("https://") || raw.startsWith("http://")) return raw;
        if (raw.startsWith("spotify:image:")) {
            return `https://i.scdn.co/image/${raw.slice("spotify:image:".length)}`;
        }
        return null;
    }

    function buildLocalPlayer() {
        const data = Spicetify.Player.data;
        const item = data?.item ?? data?.track;
        if (!item) return null;
        const uri = item.uri || "";
        const trackId = uri.startsWith("spotify:track:") ? uri.slice("spotify:track:".length) : null;
        const meta = item.metadata || {};
        const title = item.name || meta.title || null;
        const artist = Array.isArray(item.artists) && item.artists.length
            ? item.artists.map(a => a?.name).filter(Boolean).join(", ")
            : (meta.artist_name || null);
        const album = item.album?.name || meta.album_title || null;
        const rawArt = item.album?.images?.[0]?.url
            || item.images?.[0]?.url
            || meta.image_xlarge_url
            || meta.image_large_url
            || meta.image_url
            || null;
        const durationMs = Math.max(0, Math.round(Spicetify.Player.getDuration?.() || item.duration?.milliseconds || 0));
        const positionMs = Math.max(0, Math.round(Spicetify.Player.getProgress?.() || 0));
        return {
            playing: !!Spicetify.Player.isPlaying?.(),
            trackId,
            title,
            artist,
            album,
            art: normalizeArtUrl(rawArt),
            durationMs,
            positionMs,
            updatedAt: Date.now()
        };
    }

    let lastPlayerKey = "";
    let lastPlayerPushAt = 0;
    let playerEndpointSupported = true;

    async function pushLocalPlayer(force = false) {
        if (!playerEndpointSupported) return;
        const snapshot = buildLocalPlayer();
        const now = Date.now();
        const key = snapshot
            ? `${snapshot.playing}|${snapshot.trackId}|${snapshot.title}|${snapshot.artist}`
            : "null";
        const interval = snapshot?.playing ? PLAYER_PLAYING_PUSH_MS : PLAYER_PAUSED_PUSH_MS;
        if (!force && key === lastPlayerKey && now - lastPlayerPushAt < interval) return;

        lastPlayerKey = key;
        lastPlayerPushAt = now;
        try {
            const res = await fetch(`${BRIDGE}/player`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(snapshot),
                signal: AbortSignal.timeout(800)
            });
            // Vencord's native.ts doesn't implement /player; stop polling it silently.
            if (res.status === 404) playerEndpointSupported = false;
        } catch {
            // Relay offline; will retry on next push window.
        }
    }

    let lastCommandId = 0;

    function executeRemoteCommand(cmd) {
        if (!cmd || !cmd.command) return;
        if (cmd.id && cmd.id === lastCommandId) return;
        if (cmd.id) lastCommandId = cmd.id;
        try {
            switch (cmd.command) {
                case "toggle":
                    Spicetify.Player.togglePlay?.();
                    break;
                case "play":
                    Spicetify.Player.play?.();
                    break;
                case "pause":
                    Spicetify.Player.pause?.();
                    break;
                case "next":
                    Spicetify.Player.next?.();
                    break;
                case "prev":
                    Spicetify.Player.back?.();
                    break;
                case "seek":
                    if (typeof cmd.positionMs === "number" && Number.isFinite(cmd.positionMs)) {
                        Spicetify.Player.seek?.(Math.max(0, cmd.positionMs));
                    }
                    break;
            }
            setTimeout(() => pushLocalPlayer(true), 150);
        } catch (e) {
            console.error("[ListenAlongFix] command error", e);
        }
    }

    let sseConnected = false;

    async function pollPendingCommand() {
        if (sseConnected || !playerEndpointSupported) return;
        try {
            const res = await fetch(`${BRIDGE}/take-command`, {
                method: "POST",
                signal: AbortSignal.timeout(800)
            });
            if (res.status === 404) {
                playerEndpointSupported = false;
                return;
            }
            if (!res.ok) return;
            const cmd = await res.json();
            if (cmd?.command) executeRemoteCommand(cmd);
        } catch {}
    }

    function giveUp(reason) {
        session.overridden = true;
        log(`stopped following this session: ${reason}`);
        Spicetify.showNotification?.("Listen Along stopped: you took over playback");
        // Let Discord's side end the session too, so it stops re-joining
        fetch(`${BRIDGE}/release`, { method: "POST", body: session.id }).catch(() => { });
    }

    async function fetchState() {
        try {
            const res = await fetch(`${BRIDGE}/state`, { cache: "no-store", signal: AbortSignal.timeout(800) });
            if (!res.ok) return null;
            return await res.json();
        } catch {
            // Discord closed or plugin disabled
            return null;
        }
    }

    async function tick() {
        const state = await fetchState();

        if (!state?.active || !state.trackId || state.startTime == null) {
            if (session.id) log("listen along ended");
            if (session.id) resetSession(null);
            return;
        }

        if (state.sessionId !== session.id) {
            resetSession(state.sessionId);
            log("listen along started", state);
        }
        if (session.overridden) return;

        const expectedUri = `spotify:track:${state.trackId}`;
        const expectedPos = Math.max(0, Date.now() - state.startTime);
        const uri = currentUri();
        const settled = Date.now() - session.commandedAt > SETTLE_MS;

        // Host paused/stopped: their Spotify activity disappears from presence
        if (!state.hostPlaying) {
            if (uri === expectedUri && Spicetify.Player.isPlaying()) {
                Spicetify.Player.pause();
                session.pausedByUs = true;
                log("host paused");
            }
            return;
        }

        if (uri !== expectedUri) {
            const userSwitched =
                session.commandedUri === expectedUri &&
                uri != null &&
                settled &&
                // Our copy of the track may just have ended a bit before the host's presence updated
                !(session.knownDuration && expectedPos > session.knownDuration - 3000);

            if (userSwitched) return giveUp("track changed manually");

            if (session.commandedUri !== expectedUri || settled) {
                log("playing", expectedUri, "at", expectedPos);
                session.commandedUri = expectedUri;
                session.commandedAt = Date.now();
                session.pausedByUs = false;
                await Spicetify.Player.playUri(expectedUri);
            }
            return;
        }

        session.knownDuration = Spicetify.Player.getDuration?.() || session.knownDuration;

        if (!Spicetify.Player.isPlaying()) {
            if (session.pausedByUs || !settled) {
                session.pausedByUs = false;
                Spicetify.Player.play();
            } else {
                return giveUp("paused manually");
            }
        }

        const drift = Math.abs(Spicetify.Player.getProgress() - expectedPos);
        const inTrack = !session.knownDuration || expectedPos < session.knownDuration - 1000;
        if (drift > DRIFT_MS && inTrack && Date.now() - session.lastSeekAt > SEEK_COOLDOWN_MS) {
            session.lastSeekAt = Date.now();
            Spicetify.Player.seek(expectedPos);
            log(`resynced (${Math.round(drift)}ms off)`);
        }
    }

    let busy = false;
    let again = false;
    async function runTick() {
        if (busy) {
            again = true;
            return;
        }
        busy = true;
        try {
            do {
                again = false;
                await tick();
            } while (again);
        } catch (e) {
            console.error("[ListenAlongFix]", e);
        } finally {
            busy = false;
        }
    }

    function listen() {
        const events = new EventSource(`${BRIDGE}/events`);
        events.onopen = () => {
            sseConnected = true;
            playerEndpointSupported = true;
            pushLocalPlayer(true);
        };
        events.onmessage = () => runTick();
        events.addEventListener("command", (ev) => {
            try {
                executeRemoteCommand(JSON.parse(ev.data));
            } catch {}
        });
        events.onerror = () => {
            sseConnected = false;
            // EventSource retries on its own unless it gave up completely
            if (events.readyState === EventSource.CLOSED) setTimeout(listen, 5000);
        };
    }

    Spicetify.Player.addEventListener?.("songchange", () => pushLocalPlayer(true));
    Spicetify.Player.addEventListener?.("onplaypause", () => pushLocalPlayer(true));

    listen();
    pushLocalPlayer(true);
    setInterval(() => {
        runTick();
        pushLocalPlayer(false);
        pollPendingCommand();
    }, POLL_MS);

    log("loaded, waiting for Discord Listen Along / Sunbird controls");
})();
