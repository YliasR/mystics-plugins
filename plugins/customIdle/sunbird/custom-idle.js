// @description Prevents Discord's 10-minute automatic idle status, or delays auto-idle beyond 10 minutes
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions hooks

/*
 * CustomIdle - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Intercepts outgoing gateway op 3 (PRESENCE_UPDATE) frames so Phoenix's
 * built-in 10-minute AFK timer does not flip your status to Idle.
 */

const BUILTIN_IDLE_MINUTES = 10;

const settings = phoenix.settings.define({
    idleTimeoutMinutes: {
        type: "number",
        title: "Idle timeout (minutes)",
        description: "0 = never go auto-idle. Values above 10 delay auto-idle past Discord's built-in 10-minute timer (values 1–10 use Discord's default 10 min).",
        default: 0,
    },
    remainInIdle: {
        type: "switch",
        title: "Keep manual Idle",
        description: "Do not interfere when you manually pick Idle from your status menu",
        default: true,
    },
});

let lastActiveStatus = "online";
let lastActivitiesJson = "";
/** @type {number | null} */
let autoIdleBlockedSince = null;
let manuallyIdle = false;

function serializeActivities(activities) {
    try {
        return JSON.stringify(Array.isArray(activities) ? activities : []);
    } catch {
        return "";
    }
}

function noteUserActivity() {
    autoIdleBlockedSince = null;
}

function isAutoIdleFrame(payload) {
    if (!payload || payload.status !== "idle") return false;
    if (payload.afk === true) return true;
    if (typeof payload.since === "number" && payload.since > 0) return true;
    return false;
}

const removers = [];

if (typeof phoenix.gateway?.onSend === "function") {
    removers.push(
        phoenix.gateway.onSend(3, (payload) => {
            if (!payload || typeof payload !== "object") return;

            const activitiesJson = serializeActivities(payload.activities);
            const timeout = Number.isFinite(settings.idleTimeoutMinutes)
                ? Math.max(0, settings.idleTimeoutMinutes)
                : 0;

            if (payload.status && payload.status !== "idle") {
                lastActiveStatus = String(payload.status);
                manuallyIdle = false;
                autoIdleBlockedSince = null;
                lastActivitiesJson = activitiesJson;
                return;
            }

            if (payload.status !== "idle") {
                lastActivitiesJson = activitiesJson;
                return;
            }

            const autoIdle = isAutoIdleFrame(payload);

            // Manual Idle (afk: false, since: 0/null)
            if (!autoIdle) {
                if (settings.remainInIdle) {
                    manuallyIdle = true;
                    autoIdleBlockedSince = null;
                    lastActivitiesJson = activitiesJson;
                    return;
                }
            }

            if (manuallyIdle && settings.remainInIdle) {
                lastActivitiesJson = activitiesJson;
                return;
            }

            // 1..10 minutes cannot fire sooner than Phoenix's native 10-minute timer.
            if (timeout > 0 && timeout <= BUILTIN_IDLE_MINUTES) {
                lastActivitiesJson = activitiesJson;
                return;
            }

            // Delay mode (> 10 min): let idle through once the extra delay has elapsed.
            if (timeout > BUILTIN_IDLE_MINUTES) {
                const now = Date.now();
                if (autoIdleBlockedSince == null) autoIdleBlockedSince = now;
                const extraMs = (timeout - BUILTIN_IDLE_MINUTES) * 60_000;
                if (now - autoIdleBlockedSince >= extraMs) {
                    lastActivitiesJson = activitiesJson;
                    return;
                }
            }

            // Never auto-idle (0) or still inside the extra delay window:
            // Drop pure idle flips; rewrite activity-carrying frames so Spotify/game presence still updates.
            if (activitiesJson === lastActivitiesJson) {
                return false;
            }

            lastActivitiesJson = activitiesJson;
            return {
                ...payload,
                status: lastActiveStatus,
                afk: false,
                since: 0,
            };
        })
    );

    // Voice join/mute/deafen counts as activity for delay mode.
    removers.push(
        phoenix.gateway.onSend(4, () => {
            noteUserActivity();
        })
    );
} else {
    phoenix.log.warn("phoenix.gateway.onSend is unavailable on this platform/build");
}

// Outgoing messages and typing reset the delay-mode timer.
if (phoenix.discord?.onRequest) {
    removers.push(
        phoenix.discord.onRequest({ method: "POST", pathSuffix: "/messages" }, () => {
            noteUserActivity();
        })
    );
    removers.push(
        phoenix.discord.onRequest({ method: "POST", pathSuffix: "/typing" }, () => {
            noteUserActivity();
        })
    );
}

phoenix.onUnload(() => {
    for (const remove of removers) {
        try {
            remove();
        } catch {}
    }
    removers.length = 0;
    autoIdleBlockedSince = null;
    manuallyIdle = false;
});
