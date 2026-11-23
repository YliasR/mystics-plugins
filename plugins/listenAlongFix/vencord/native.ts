/*
 * ListenAlongFix - Vencord plugin (main process side)
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Serves the current Listen Along state on a localhost-only HTTP endpoint
 * so the companion Spicetify extension can pick it up:
 *
 *   GET  /state    current state as JSON
 *   GET  /events   the same, pushed as server-sent events on every change
 *   POST /release  body = session id; the user took over playback in Spotify
 */

import { createServer, IncomingMessage, Server, ServerResponse } from "http";

// Keep in sync with BRIDGE_URL in ../spicetify/listenAlongFix.js
const PORT = 32145;
const ALLOWED_ORIGIN = "https://xpui.app.spotify.com";
// Keeps idle event streams from being dropped
const HEARTBEAT_MS = 15_000;

export interface ListenAlongState {
    /** true while Discord says we're listening along with someone */
    active: boolean;
    /** changes every time a new Listen Along session starts */
    sessionId: string | null;
    /** Spotify track id (no "spotify:track:" prefix) */
    trackId: string | null;
    /** epoch ms when the host started the current track */
    startTime: number | null;
    /** whether the host currently shows a Spotify activity for that track */
    hostPlaying: boolean;
    /** epoch ms when this state was produced */
    updatedAt: number;
}

let state: ListenAlongState = {
    active: false,
    sessionId: null,
    trackId: null,
    startTime: null,
    hostPlaying: false,
    updatedAt: Date.now()
};

let server: Server | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
const streams = new Set<ServerResponse>();
/** Session id the Spicetify extension let go of, until the renderer reads it. */
let released: string | null = null;

// Report "now" so the client can correct for clock skew
const snapshot = () => JSON.stringify({ ...state, now: Date.now() });

function handle(req: IncomingMessage, res: ServerResponse) {
    const { origin } = req.headers;
    if (origin === ALLOWED_ORIGIN) {
        res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        res.setHeader("Vary", "Origin");
    }

    if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST");
        res.writeHead(204).end();
        return;
    }

    if (req.method === "GET" && req.url === "/state") {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.writeHead(200).end(snapshot());
        return;
    }

    if (req.method === "GET" && req.url === "/events") {
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive"
        });
        res.write(`retry: 2000\ndata: ${snapshot()}\n\n`);
        streams.add(res);
        req.on("close", () => streams.delete(res));
        return;
    }

    if (req.method === "POST" && req.url === "/release") {
        if (origin !== ALLOWED_ORIGIN) {
            res.writeHead(403).end();
            return;
        }
        let body = "";
        req.setEncoding("utf8");
        req.on("data", chunk => {
            body += chunk;
            if (body.length > 256) req.destroy();
        });
        req.on("end", () => {
            released = body.trim() || null;
            res.writeHead(204).end();
        });
        return;
    }

    res.writeHead(404).end();
}

export function startServer() {
    if (server) return;
    server = createServer(handle);
    server.on("error", err => console.error("[ListenAlongFix] server error:", err));
    server.listen(PORT, "127.0.0.1");
    heartbeat = setInterval(() => {
        for (const res of streams) res.write(": ping\n\n");
    }, HEARTBEAT_MS);
}

export function stopServer() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    for (const res of streams) res.end();
    streams.clear();
    server?.close();
    server = null;
    released = null;
}

export function setState(_: unknown, next: ListenAlongState) {
    state = next;
    const message = `data: ${snapshot()}\n\n`;
    for (const res of streams) res.write(message);
}

/** Returns the session id the user took over from Spotify, once. */
export function takeRelease(): string | null {
    const id = released;
    released = null;
    return id;
}
