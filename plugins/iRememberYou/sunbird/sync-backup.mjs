import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const help = `Sunbird IRememberYou backup (Node.js 22+)
Usage: node sync-backup.mjs [--source FILE] [--dest FILE] [--keep-snapshots N] [--dry-run]
--source FILE       Explicit storage JSON; otherwise discover Phoenix storage.
--dest FILE         Backup file in any synced or local folder.
--keep-snapshots N  Retain N daily snapshots (default 0).
--dry-run           Validate and print actions without changing files.
--help             Show this help.
Scheduling: see README.md for Task Scheduler, launchd, systemd and cron instructions.
Cloud folders supported: iCloud Drive, Google Drive, OneDrive, Dropbox, Nextcloud,
or any custom folder. Multiple detected drives require an explicit --dest.`;
const exists = async p => !!p && await fs.stat(p).then(s => s.isDirectory(), () => false);
async function children(p) { return fs.readdir(p, { withFileTypes: true }).catch(e => { if (['ENOENT', 'EACCES', 'EPERM'].includes(e.code)) return []; throw e; }); }
async function walk(root, depth = 0) {
    if (depth > 12) return [];
    const result = [];
    for (const e of await children(root)) {
        const p = path.join(root, e.name);
        if (e.isDirectory()) result.push(...await walk(p, depth + 1));
        else if (e.isFile() && /\.json$/i.test(p) && /i[-_]?remember[-_]?you/i.test(p)) {
            try {
                const data = JSON.parse(await fs.readFile(p, 'utf8'));
                const archive = data.archive ?? data;
                if (archive.users && archive.servers) result.push({ p, time: (await fs.stat(p)).mtimeMs });
            } catch { /* Ignore incomplete JSON and unrelated plugin files. */ }
        }
    }
    return result;
}
async function atomicWrite(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600 }); await fs.rename(temp, file); }
    finally { await fs.rm(temp, { force: true }); }
}
async function main() {
    const args = process.argv.slice(2), opts = {};
    for (let i = 0; i < args.length; i++) {
        const key = args[i];
        if (['--help', '--dry-run'].includes(key)) opts[key] = true;
        else if (['--source', '--dest', '--keep-snapshots'].includes(key)) {
            if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${key}`);
            opts[key] = args[++i];
        } else throw new Error(`Unknown option ${key}. Use --help.`);
    }
    if (opts['--help']) { console.log(help); return; }
    const keep = Number(opts['--keep-snapshots'] ?? 0);
    if (!Number.isSafeInteger(keep) || keep < 0) throw new Error('--keep-snapshots must be a nonnegative integer');
    const home = os.homedir();
    const expand = p => path.resolve(p.replace(/^~(?=[/\\]|$)/, home));
    let source = opts['--source'] && expand(opts['--source']);
    if (!source) {
        const roots = [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean).map(p => path.join(p, 'DiscordPhoenix', 'sunbird'));
        roots.push(path.join(home, 'Library/Application Support/DiscordPhoenix/sunbird'), path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'DiscordPhoenix/sunbird'), path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'DiscordPhoenix/sunbird'));
        for (const app of await children(path.join(home, '.var/app'))) if (app.isDirectory()) for (const base of ['config', 'data']) roots.push(path.join(home, '.var/app', app.name, base, 'DiscordPhoenix/sunbird'));
        const found = (await Promise.all(roots.map(p => walk(p)))).flat().sort((a, b) => b.time - a.time);
        source = found[0]?.p;
        if (!source) throw new Error('No archive found. Save the archive in Phoenix, then use --source FILE.');
    }
    let dest = opts['--dest'] && expand(opts['--dest']);
    if (!dest) {
        const candidates = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial, ...['OneDrive', 'Dropbox', 'Nextcloud', 'Google Drive', 'My Drive', 'Library/Mobile Documents/com~apple~CloudDocs'].map(p => path.join(home, p))];
        for (const e of await children(path.join(home, 'Library/CloudStorage'))) if (e.isDirectory()) candidates.push(path.join(home, 'Library/CloudStorage', e.name));
        const drives = [...new Set((await Promise.all(candidates.filter(Boolean).map(async p => await exists(p) ? path.resolve(p) : null))).filter(Boolean))];
        if (drives.length !== 1) throw new Error(`Specify --dest FILE. Detected cloud folders: ${drives.join(', ') || 'none'}`);
        dest = path.join(drives[0], 'Backups/Discord/i-remember-you.json');
    }
    if (source === dest || await fs.realpath(dest).catch(() => dest) === await fs.realpath(source)) throw new Error('Source and destination must differ');
    const data = await fs.readFile(source);
    JSON.parse(data.toString('utf8'));
    console.log(`${opts['--dry-run'] ? 'Would copy' : 'Copy'} ${source} -> ${dest}`);
    if (!opts['--dry-run']) await atomicWrite(dest, data);
    if (keep) {
        const dir = path.join(path.dirname(dest), 'snapshots');
        const today = `i-remember-you-${new Date().toISOString().slice(0, 10)}.json`;
        const names = new Set((await children(dir)).filter(e => e.isFile() && /^i-remember-you-\d{4}-\d{2}-\d{2}\.json$/.test(e.name)).map(e => e.name));
        names.add(today);
        const prune = [...names].sort().reverse().slice(keep);
        console.log(`Daily snapshot ${today}; retain ${keep}; prune ${prune.length}`);
        if (!opts['--dry-run']) { await atomicWrite(path.join(dir, today), data); for (const name of prune) await fs.unlink(path.join(dir, name)); }
    }
}
main().catch(e => { console.error(`Backup failed: ${e.message}`); process.exitCode = 1; });
