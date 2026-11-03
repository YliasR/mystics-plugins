#!/usr/bin/env node
/*
 * Plugin collection installer (Windows, macOS, Linux)
 *
 *   node install.mjs                       pick plugins from a list
 *   node install.mjs --all                 install every plugin
 *   node install.mjs --plugins a,b         install these plugins (folder names)
 *   node install.mjs --skip-vencord        only (re)install Spicetify extensions
 *   node install.mjs --skip-spicetify      only (re)build and install Vencord
 *
 * Every Vencord rebuild only contains the plugins you pick. Your last choice
 * is remembered and offered as the default next time.
 *
 * Environment:
 *   VENCORD_USER_DATA_DIR   override the Vencord data folder (the one containing dist/)
 */

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PLUGINS_DIR = join(ROOT, "plugins");
const SELECTION_FILE = join(ROOT, ".selected-plugins.json");
const OS = platform();
const IS_WIN = OS === "win32";
const SHELL_CMDS = new Set(["npx", "spicetify"]);

const argv = process.argv.slice(2);
const args = new Set(argv);
const skipVencord = args.has("--skip-vencord");
const skipSpicetify = args.has("--skip-spicetify");
const pluginsArg = argv.find((a, i) => argv[i - 1] === "--plugins") ?? argv.find(a => a.startsWith("--plugins="))?.slice(10);

const step = msg => console.log(`\n\x1b[36m==> ${msg}\x1b[0m`);
const warn = msg => console.warn(`\x1b[33mWARNING: ${msg}\x1b[0m`);
const fail = msg => {
    console.error(`\x1b[31mERROR: ${msg}\x1b[0m`);
    process.exit(1);
};

/** Run a command, inheriting output. Throws on non-zero exit unless allowFail. */
function run(cmd, cmdArgs, { cwd, allowFail = false, capture = false } = {}) {
    const res = spawnSync(cmd, cmdArgs, {
        cwd,
        stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
        encoding: "utf8",
        // npx is a .cmd shim on Windows and needs a shell. Only used for commands
        // whose arguments never contain paths, so no quoting is needed.
        shell: IS_WIN && SHELL_CMDS.has(cmd)
    });
    if (res.error && !allowFail) fail(`could not run '${cmd}': ${res.error.message}`);
    if (res.status !== 0 && !allowFail) fail(`'${cmd} ${cmdArgs.join(" ")}' failed (exit ${res.status})`);
    return res;
}

/**
 * Every folder in plugins/ with a plugin.json. `dir` is the folder name,
 * `name` must match the plugin's definePlugin name (used in settings.json).
 */
function discoverPlugins() {
    return readdirSync(PLUGINS_DIR, { withFileTypes: true })
        .filter(d => d.isDirectory() && existsSync(join(PLUGINS_DIR, d.name, "plugin.json")))
        .map(d => {
            const manifest = JSON.parse(readFileSync(join(PLUGINS_DIR, d.name, "plugin.json"), "utf8"));
            return {
                dir: d.name,
                name: manifest.name,
                description: manifest.description ?? "",
                vencord: existsSync(join(PLUGINS_DIR, d.name, "vencord")),
                spicetify: manifest.spicetify ?? null
            };
        })
        .sort((a, b) => a.dir.localeCompare(b.dir));
}

function lastSelection(plugins) {
    try {
        const saved = JSON.parse(readFileSync(SELECTION_FILE, "utf8"));
        const known = plugins.filter(p => saved.includes(p.dir));
        return known.length ? known : null;
    } catch {
        return null;
    }
}

/** Resolve "1,3" or "listenAlongFix" style input to plugins; null if anything is unknown. */
function parseSelection(input, plugins) {
    const picked = new Set();
    for (const token of input.split(/[\s,]+/).filter(Boolean)) {
        const n = Number(token);
        const match = Number.isInteger(n) ? plugins[n - 1]
            : plugins.find(p => p.dir.toLowerCase() === token.toLowerCase() || p.name.toLowerCase() === token.toLowerCase());
        if (!match) return null;
        picked.add(match);
    }
    return plugins.filter(p => picked.has(p));
}

async function choosePlugins(plugins) {
    if (args.has("--all")) return plugins;
    if (pluginsArg) {
        const picked = parseSelection(pluginsArg, plugins);
        if (!picked?.length) fail(`unknown plugin in --plugins. Available: ${plugins.map(p => p.dir).join(", ")}`);
        return picked;
    }

    const fallback = lastSelection(plugins) ?? plugins;
    if (!process.stdin.isTTY) return fallback;

    console.log("\nAvailable plugins:");
    plugins.forEach((p, i) => {
        const mark = fallback.includes(p) ? "\x1b[32m*\x1b[0m" : " ";
        console.log(` ${mark} ${i + 1}) ${p.name}  \x1b[2m${p.description}\x1b[0m`);
    });
    const defaultLabel = fallback.length === plugins.length ? "all" : fallback.map(p => p.name).join(", ");

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        for (;;) {
            const answer = (await rl.question(`\nWhich ones? Numbers or names, comma separated, "all" [${defaultLabel}]: `)).trim();
            if (!answer) return fallback;
            if (answer.toLowerCase() === "all") return plugins;
            const picked = parseSelection(answer, plugins);
            if (picked?.length) return picked;
            warn(`didn't understand "${answer}"`);
        }
    } finally {
        rl.close();
    }
}

function has(cmd) {
    const res = spawnSync(IS_WIN ? "where" : "which", [cmd], { stdio: "ignore" });
    return res.status === 0;
}

/** Same base folder the official Vencord installer uses (os.UserConfigDir()/Vencord). */
function vencordDataDirs() {
    if (process.env.VENCORD_USER_DATA_DIR) return [process.env.VENCORD_USER_DATA_DIR];

    const home = homedir();
    switch (OS) {
        case "win32":
            return [join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Vencord")];
        case "darwin":
            return [join(home, "Library", "Application Support", "Vencord")];
        default:
            return [
                join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "Vencord"),
                // Flatpak Discord keeps its config inside the sandbox
                join(home, ".var", "app", "com.discordapp.Discord", "config", "Vencord")
            ];
    }
}

function closeDiscord() {
    if (IS_WIN) run("taskkill", ["/F", "/IM", "Discord.exe"], { allowFail: true, capture: true });
    else for (const name of ["Discord", "discord", ".Discord-wrapped"])
        run("pkill", ["-x", name], { allowFail: true, capture: true });
    // Give Discord a moment to release its files
    spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 2000)"]);
}

function startDiscord() {
    const detach = (cmd, cmdArgs) => spawn(cmd, cmdArgs, { detached: true, stdio: "ignore" }).unref();

    if (IS_WIN) {
        const update = join(process.env.LOCALAPPDATA ?? "", "Discord", "Update.exe");
        if (existsSync(update)) return detach(update, ["--processStart", "Discord.exe"]);
    } else if (OS === "darwin") {
        return detach("open", ["-a", "Discord"]);
    } else if (has("discord")) {
        return detach("discord", []);
    }
    console.log("Start Discord again yourself to load the plugin.");
}

function installVencord(plugins) {
    if (!has("git")) fail("git not found. Install git first.");
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    if (nodeMajor < 22) fail(`Node.js 22+ required to build Vencord (you have ${process.versions.node}).`);

    const dataDir = vencordDataDirs().find(d => existsSync(join(d, "dist")));
    if (!dataDir) {
        fail(
            "Vencord doesn't seem to be installed. Looked for a dist/ folder in:\n  " +
            vencordDataDirs().join("\n  ") +
            "\nInstall Vencord first, or set VENCORD_USER_DATA_DIR."
        );
    }
    const liveDist = join(dataDir, "dist");
    console.log(`Vencord folder: ${dataDir}`);

    const src = join(ROOT, ".vencord-src");
    step("Fetching Vencord source");
    if (existsSync(join(src, ".git"))) run("git", ["-C", src, "pull", "--ff-only"]);
    else run("git", ["clone", "--depth", "1", "https://github.com/Vendicated/Vencord", src]);

    step(`Copying plugins into userplugins: ${plugins.map(p => p.name).join(", ")}`);
    const userplugins = join(src, "src", "userplugins");
    // Start clean so unpicked plugins and renamed or deleted files don't linger in the build
    rmSync(userplugins, { recursive: true, force: true });
    for (const p of plugins) {
        const dest = join(userplugins, p.dir);
        mkdirSync(dest, { recursive: true });
        cpSync(join(PLUGINS_DIR, p.dir, "vencord"), dest, { recursive: true });
    }

    step("Building Vencord (this takes a minute)");
    // Use the pnpm version Vencord pins, no global install needed
    const pm = JSON.parse(readFileSync(join(src, "package.json"), "utf8")).packageManager;
    // Passed through a shell on Windows, so only accept a plain pnpm version
    if (!/^pnpm@\d+\.\d+\.\d+$/.test(pm ?? "")) fail(`unexpected packageManager in Vencord's package.json: ${pm}`);
    run("npx", ["-y", pm, "install", "--frozen-lockfile"], { cwd: src });
    // --standalone matches the official installer: the in-app updater uses
    // GitHub releases instead of expecting a git checkout next to dist
    run("npx", ["-y", pm, "build", "--standalone"], { cwd: src });

    step("Closing Discord");
    closeDiscord();

    step("Backing up current Vencord build");
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const backup = join(dataDir, `dist.backup-${stamp}`);
    cpSync(liveDist, backup, { recursive: true });
    console.log(`Backup: ${backup}`);

    step("Installing new build");
    const built = join(src, "dist");
    for (const base of ["patcher.js", "preload.js", "renderer.js", "renderer.css"]) {
        for (const suffix of ["", ".map", ".LEGAL.txt"]) {
            const file = join(built, base + suffix);
            if (existsSync(file)) cpSync(file, join(liveDist, base + suffix));
        }
    }

    const names = plugins.map(p => p.name);
    step(`Enabling ${names.join(", ")} in Vencord settings`);
    const settingsFile = join(dataDir, "settings", "settings.json");
    if (existsSync(settingsFile)) {
        const raw = readFileSync(settingsFile, "utf8");
        writeFileSync(settingsFile + ".bak", raw);
        const settings = JSON.parse(raw);
        settings.plugins ??= {};
        for (const name of names) settings.plugins[name] = { ...settings.plugins[name], enabled: true };
        writeFileSync(settingsFile, JSON.stringify(settings, null, 4));
    } else {
        warn(`settings.json not found, enable ${names.join(", ")} manually in Vencord > Plugins.`);
    }

    step("Starting Discord");
    startDiscord();
}

function installSpicetify(plugins) {
    if (!has("spicetify")) {
        fail(`spicetify not found, but ${plugins.map(p => p.name).join(", ")} needs it. Install Spicetify first: https://spicetify.app`);
    }

    const userData = run("spicetify", ["path", "userdata"], { capture: true }).stdout.trim().split(/\r?\n/).pop();
    const extDir = join(userData, "Extensions");
    mkdirSync(extDir, { recursive: true });

    for (const p of plugins) {
        const file = p.spicetify.split("/").pop();
        step(`Installing Spicetify extension ${file}`);
        cpSync(join(PLUGINS_DIR, p.dir, p.spicetify), join(extDir, file));
        const enabled = run("spicetify", ["config", "extensions"], { capture: true }).stdout;
        if (!enabled.includes(file)) run("spicetify", ["config", "extensions", file]);
    }

    // `backup apply` also re-patches Spotify if an update removed Spicetify
    const res = run("spicetify", ["backup", "apply"], { allowFail: true });
    if (res.status !== 0) run("spicetify", ["apply"]);
}

if (process.getuid?.() === 0) {
    fail("Don't run this with sudo: Vencord and Spicetify live in your user's config folder.");
}

const available = discoverPlugins();
if (!available.length) fail(`no plugins found in ${PLUGINS_DIR}`);
const selected = await choosePlugins(available);
writeFileSync(SELECTION_FILE, JSON.stringify(selected.map(p => p.dir), null, 4) + "\n");

const vencordPlugins = selected.filter(p => p.vencord);
const spicetifyPlugins = selected.filter(p => p.spicetify);

if (!skipVencord && vencordPlugins.length) installVencord(vencordPlugins);
if (!skipSpicetify && spicetifyPlugins.length) installSpicetify(spicetifyPlugins);

console.log(`\n\x1b[32mDone. Installed: ${selected.map(p => p.name).join(", ")}\x1b[0m`);
