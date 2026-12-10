// @description Toggle sharing your Game Activity and Spotify Activity (Desktop)
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions gateway discord-read discord-write

/*
 * ActivityToggles - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Port of Vencord's GameActivityToggle (Vencord contributors, GPL-3.0-or-later),
 * extended with a "Share Spotify Activity" toggle.
 *
 * - Game Activity:    `status.show_current_game`, read through libdiscord's
 *                     `get_settings` command and written with `set_setting`.
 * - Spotify Activity: `show_activity` on the Spotify connection, read from
 *                     `GET /users/@me/connections` and written with
 *                     `PATCH /users/@me/connections/spotify/<id>`.
 */

const DANGER_TINT = 0xfff23f43;
const BOOT_ATTEMPTS = 10;
const BOOT_RETRY_MS = 3000;

// Gamepad path matches Sunbird's bundled game-activity-toggle (from Vencord's icon).
const GAMEPAD_PATH =
    "M3.06 20.4q-1.53 0-2.37-1.065T.06 16.74l1.26-9q.27-1.8 1.605-2.97T6.06 3.6h11.88q1.8 0 3.135 1.17t1.605 2.97l1.26 9q.21 1.53-.63 2.595T20.94 20.4q-.63 0-1.17-.225T18.78 19.5l-2.7-2.7H7.92l-2.7 2.7q-.45.45-.99.675t-1.17.225Zm14.94-7.2q.51 0 .855-.345T19.2 12q0-.51-.345-.855T18 10.8q-.51 0-.855.345T16.8 12q0 .51.345 .855T18 13.2Zm-2.4-3.6q.51 0 .855-.345T16.8 8.4q0-.51-.345-.855T15.6 7.2q-.51 0-.855.345T14.4 8.4q0 .51.345 .855T15.6 9.6ZM6.9 13.2h1.8v-2.1h2.1v-1.8h-2.1v-2.1h-1.8v2.1h-2.1v1.8h2.1v2.1Z";
const SPOTIFY_ARCS =
    "M6.6 9.3c3.7-1.15 7.75-.85 11 1M7.25 12.65c2.95-.85 6.2-.55 8.75.9M7.9 15.85c2.25-.6 4.6-.4 6.6.7";
// Gap cut out of the icon and the slash drawn over it (same geometry as the bundled toggle).
const GAP_PATH = "M23.27 4.73 19.27 .73 -.27 20.27 3.73 24.27Z";
const SLASH_PATH = "M22.7 2.7a1 1 0 0 0-1.4-1.4l-20 20a1 1 0 1 0 1.4 1.4Z";

function gamepadIcon(shown) {
    if (shown) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${GAMEPAD_PATH}"/></svg>`;
    }
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
        `<mask id="gap"><rect fill="#fff" width="24" height="24"/><path d="${GAP_PATH}"/></mask>` +
        `<path d="${SLASH_PATH}"/><path mask="url(#gap)" d="${GAMEPAD_PATH}"/></svg>`
    );
}

function spotifyIcon(shown) {
    const gap = shown ? "" : `<path d="${GAP_PATH}"/>`;
    const slash = shown ? "" : `<path d="${SLASH_PATH}"/>`;
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
        '<mask id="cut"><rect fill="#fff" width="24" height="24"/>' +
        `<path fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" d="${SPOTIFY_ARCS}"/>${gap}</mask>` +
        `${slash}<circle cx="12" cy="12" r="10" mask="url(#cut)"/></svg>`
    );
}

const settings = phoenix.settings.define({
    placement: {
        type: "select",
        title: "Placement",
        description: "Where to show the activity controls",
        options: [
            { value: "accountRow", label: "Inside account bar (next to Mute)" },
            { value: "userPanel", label: "Above account bar (stacked row)" },
            { value: "composerBar", label: "In message composer bar (next to Emoji)" },
        ],
        default: "accountRow",
        onChange(value) {
            mountUI(value, activeMode);
        },
    },
    mode: {
        type: "select",
        title: "Buttons",
        description: "Which activity controls to display",
        options: [
            { value: "twoButtons", label: "Game + Spotify buttons" },
            { value: "spotifyOnly", label: "Spotify button only (keep the bundled game toggle)" },
            { value: "picker", label: "One button with a picker" },
        ],
        default: "twoButtons",
        onChange(value) {
            mountUI(activePlacement, value);
        },
    },
    showToasts: {
        type: "switch",
        title: "Confirmation toasts",
        description: "Show a short toast after a toggle succeeds",
        default: true,
    },
    openPicker: {
        type: "button",
        title: "Toggle activities now",
        description: "Open the activity sharing picker directly",
        onPress() {
            openPicker().catch((err) => phoenix.log?.error?.("picker:", err));
        },
    },
});

let alive = true;
let activePlacement = settings.placement || "accountRow";
let activeMode = settings.mode || "twoButtons";

/**
 * Per-toggle state. `shown` is null until Discord's value has been read.
 * `busy` blocks overlapping writes; `writes` drops reads that started before a write.
 */
const game = { shown: null, busy: false, writes: 0 };
const spotify = { shown: null, busy: false, writes: 0, id: null, linked: null };

/** @type {any} */
let panel = null;
/** @type {{ game: any, spotify: any, picker: any }} */
const buttons = { game: null, spotify: null, picker: null };
const cleanup = [];

function notify(text) {
    if (settings.showToasts) phoenix.ui.toast(text);
}

function parseMaybeJson(value) {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function errText(err) {
    if (err == null) return "unknown error";
    if (typeof err === "string") return err;
    return err.message || String(err);
}

// --- UI rendering ---

function spotifyStatusLabel() {
    return spotify.linked === false ? "Not connected" : onOff(spotify.shown);
}

function gameButtonSpec() {
    const hidden = game.shown === false;
    return {
        icon: gamepadIcon(!hidden),
        label: hidden ? "Show game activity" : "Hide game activity",
        tint: hidden ? DANGER_TINT : null,
    };
}

function spotifyButtonSpec() {
    if (spotify.linked === false) {
        return { icon: spotifyIcon(false), label: "No Spotify account connected", tint: null };
    }
    const hidden = spotify.shown === false;
    return {
        icon: spotifyIcon(!hidden),
        label: hidden ? "Show Spotify activity" : "Hide Spotify activity",
        tint: hidden ? DANGER_TINT : null,
    };
}

function pickerButtonSpec() {
    const spotifyHidden = spotify.linked === false || spotify.shown === false;
    const allHidden = game.shown === false && spotifyHidden;
    return {
        icon: gamepadIcon(!allHidden),
        label: "Activity sharing",
        tint: allHidden ? DANGER_TINT : null,
    };
}

function panelGameButton() {
    const hidden = game.shown === false;
    return {
        label: "Game activity",
        icon: gamepadIcon(!hidden),
        active: game.shown === true,
        onPress() {
            toggleGame().catch((err) => phoenix.log.error("toggleGame:", err));
        },
    };
}

function panelSpotifyButton() {
    const unavailable = spotify.linked === false;
    const hidden = unavailable || spotify.shown === false;
    return {
        label: "Spotify activity",
        icon: spotifyIcon(!hidden),
        active: !unavailable && spotify.shown === true,
        onPress() {
            toggleSpotify().catch((err) => phoenix.log.error("toggleSpotify:", err));
        },
    };
}

function panelPickerButton() {
    const spotifyHidden = spotify.linked === false || spotify.shown === false;
    const allHidden = game.shown === false && spotifyHidden;
    const anyShown = game.shown === true || (spotify.linked !== false && spotify.shown === true);
    return {
        label: "Activity sharing",
        icon: gamepadIcon(!allHidden),
        active: anyShown,
        onPress() {
            openPicker().catch((err) => phoenix.log.error("picker:", err));
        },
    };
}

function panelSpec(mode) {
    if (mode === "spotifyOnly") {
        return {
            title: "Spotify activity",
            subtitle: `Sharing: ${spotifyStatusLabel()}`,
            buttons: [panelSpotifyButton()],
        };
    }
    const subtitle = `Game: ${onOff(game.shown)} · Spotify: ${spotifyStatusLabel()}`;
    if (mode === "picker") {
        return {
            title: "Activity sharing",
            subtitle,
            buttons: [panelPickerButton()],
        };
    }
    return {
        title: "Activity sharing",
        subtitle,
        buttons: [panelGameButton(), panelSpotifyButton()],
    };
}

function redraw() {
    if (!alive) return;
    if (panel) {
        if (typeof panel.update === "function") {
            try {
                panel.update(panelSpec(activeMode));
            } catch (err) {
                phoenix.log?.warn?.("panel update failed:", err);
            }
        }
        return;
    }
    const pairs = [
        [buttons.game, gameButtonSpec],
        [buttons.spotify, spotifyButtonSpec],
        [buttons.picker, pickerButtonSpec],
    ];
    for (const [handle, spec] of pairs) {
        if (!handle || typeof handle.update !== "function") continue;
        try {
            handle.update(spec());
        } catch (err) {
            phoenix.log?.warn?.("button update failed:", err);
        }
    }
}

function tryAddUserPanel(spec) {
    if (typeof phoenix.ui?.addUserPanel !== "function") return null;
    try {
        const handle = phoenix.ui.addUserPanel(spec);
        return typeof handle === "function" ? handle : null;
    } catch (err) {
        phoenix.log?.warn?.("addUserPanel failed, falling back to account bar:", err);
        return null;
    }
}

function addButton(surface, spec, priority, onPress) {
    const useComposer = surface === "composerBar";
    const primaryName = useComposer ? "addComposerButton" : "addAccountButton";
    const primaryFn = phoenix.ui?.[primaryName];
    const fallbackFn = useComposer ? phoenix.ui?.addAccountButton : null;

    const { tint, ...rest } = spec;
    const options = { ...rest, priority, onPress };
    if (tint != null) options.tint = tint;

    if (typeof primaryFn === "function") {
        try {
            const handle = primaryFn(options);
            if (typeof handle === "function") return handle;
        } catch (err) {
            phoenix.log?.warn?.(`${primaryName} failed:`, err);
        }
    }
    if (typeof fallbackFn === "function") {
        try {
            const handle = fallbackFn(options);
            if (typeof handle === "function") return handle;
        } catch (err) {
            phoenix.log?.warn?.("addAccountButton fallback failed:", err);
        }
    }
    return null;
}

function unmountUI() {
    if (panel) {
        const handle = panel;
        panel = null;
        try {
            handle();
        } catch {}
    }
    for (const key of Object.keys(buttons)) {
        const handle = buttons[key];
        buttons[key] = null;
        if (!handle) continue;
        try {
            handle();
        } catch {}
    }
}

function mountUI(placement, mode) {
    unmountUI();
    if (!alive) return;
    activePlacement = placement || settings.placement || "accountRow";
    activeMode = mode || settings.mode || "twoButtons";

    if (activePlacement === "userPanel") {
        panel = tryAddUserPanel(panelSpec(activeMode));
        if (panel) return;
    }

    const surface = activePlacement === "composerBar" ? "composerBar" : "accountRow";

    if (activeMode === "picker") {
        buttons.picker = addButton(surface, pickerButtonSpec(), 0, () => {
            openPicker().catch((err) => phoenix.log?.error?.("picker:", err));
        });
        return;
    }
    if (activeMode !== "spotifyOnly") {
        buttons.game = addButton(surface, gameButtonSpec(), 1, () => {
            toggleGame().catch((err) => phoenix.log?.error?.("toggleGame:", err));
        });
    }
    buttons.spotify = addButton(surface, spotifyButtonSpec(), 0, () => {
        toggleSpotify().catch((err) => phoenix.log?.error?.("toggleSpotify:", err));
    });
}

// --- Reading Discord's state ---

/** `locked` is passed by a toggle that already holds `busy`. */
async function refreshGame(locked = false) {
    const writes = game.writes;
    let raw;
    try {
        raw = await phoenix.discord.command("get_settings", {});
    } catch (err) {
        phoenix.log.debug("get_settings failed:", err);
        return false;
    }
    // Commands run off-thread; a read that overlapped a write is stale.
    if (!alive || game.writes !== writes || (game.busy && !locked)) return false;
    const parsed = parseMaybeJson(raw);
    if (!parsed || typeof parsed.show_current_game !== "boolean") return false;
    game.shown = parsed.show_current_game;
    redraw();
    return true;
}

async function refreshSpotify(locked = false) {
    const writes = spotify.writes;
    let res;
    try {
        res = await phoenix.discord.get("/users/@me/connections");
    } catch (err) {
        phoenix.log.debug("connections request failed:", err);
        return false;
    }
    if (!alive || spotify.writes !== writes || (spotify.busy && !locked)) return false;
    if (!res || !res.ok) return false;
    let list;
    try {
        list = res.json();
    } catch {
        return false;
    }
    if (!Array.isArray(list)) return false;
    const conn = list.find((c) => c && c.type === "spotify" && c.id != null);
    if (!conn) {
        spotify.linked = false;
        spotify.id = null;
        spotify.shown = null;
    } else {
        spotify.linked = true;
        spotify.id = String(conn.id);
        spotify.shown = conn.show_activity !== false;
    }
    redraw();
    return true;
}

// --- Toggles ---

async function toggleGame() {
    if (game.busy) return;
    game.busy = true;
    try {
        if (game.shown == null) await refreshGame(true);
        if (game.shown == null) {
            phoenix.ui.toast("Game activity setting is not available yet");
            return;
        }
        game.writes++;
        const next = !game.shown;
        try {
            await phoenix.discord.command("set_setting", { key: "status.show_current_game", value: next });
        } catch (err) {
            phoenix.ui.toast(`Could not change game activity (${errText(err)})`);
            return;
        }
        game.shown = next;
        redraw();
        notify(next ? "Game activity shown" : "Game activity hidden");
        // Re-read Discord's own copy so the button matches what was stored.
        await refreshGame(true);
    } finally {
        game.busy = false;
    }
}

async function toggleSpotify() {
    if (spotify.busy) return;
    spotify.busy = true;
    try {
        if (spotify.linked !== true || spotify.shown == null) await refreshSpotify(true);
        if (spotify.linked === false) {
            phoenix.ui.toast("No Spotify account connected to Discord");
            return;
        }
        if (spotify.shown == null || !spotify.id) {
            phoenix.ui.toast("Spotify connection is not available yet");
            return;
        }
        spotify.writes++;
        const next = !spotify.shown;
        let res;
        try {
            res = await phoenix.discord.patch(
                `/users/@me/connections/spotify/${encodeURIComponent(spotify.id)}`,
                { show_activity: next }
            );
        } catch (err) {
            phoenix.ui.toast(`Could not change Spotify activity (${errText(err)})`);
            return;
        }
        if (!res || !res.ok) {
            phoenix.ui.toast(`Could not change Spotify activity (HTTP ${res ? res.status : "?"})`);
            return;
        }
        let shown = next;
        try {
            const body = res.json();
            if (body && typeof body.show_activity === "boolean") shown = body.show_activity;
        } catch {}
        spotify.shown = shown;
        redraw();
        notify(shown ? "Spotify activity shown" : "Spotify activity hidden");
    } finally {
        spotify.busy = false;
    }
}

function onOff(value) {
    if (value === true) return "ON";
    if (value === false) return "OFF";
    return "…";
}

async function openPicker() {
    await Promise.all([game.shown == null ? refreshGame() : null, spotify.linked !== true ? refreshSpotify() : null]);
    if (!alive) return;
    const spotifyLabel = spotify.linked === false
        ? "Spotify Activity: not connected"
        : `Spotify Activity: ${onOff(spotify.shown)}`;
    const picked = await phoenix.ui.choose({
        title: "Activity sharing",
        options: [`Game Activity: ${onOff(game.shown)}`, spotifyLabel],
    });
    if (!alive) return;
    if (picked === 0) await toggleGame();
    else if (picked === 1) await toggleSpotify();
}

// --- Sync with outside changes ---

const gw = phoenix.gateway || {};
for (const name of ["ready", "userSettingsProtoUpdate", "userConnectionsUpdate"]) {
    const sig = gw[name];
    if (!sig) continue;
    const off = phoenix.on(sig, () => {
        if (!alive) return;
        if (name !== "userConnectionsUpdate") refreshGame().catch(() => {});
        if (name !== "userSettingsProtoUpdate") refreshSpotify().catch(() => {});
    });
    if (typeof off === "function") cleanup.push(off);
}

mountUI(activePlacement, activeMode);

// phoenix.discord.* rejects until the app has made a request of its own, so retry briefly.
(async () => {
    for (let i = 0; i < BOOT_ATTEMPTS && alive; i++) {
        const [g, s] = await Promise.all([
            game.shown == null ? refreshGame() : true,
            spotify.linked == null ? refreshSpotify() : true,
        ]);
        if (g && s) return;
        await phoenix.sleep(BOOT_RETRY_MS);
    }
})();

phoenix.onUnload(() => {
    alive = false;
    unmountUI();
    for (const off of cleanup) {
        try {
            off();
        } catch {}
    }
});
