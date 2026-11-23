# mystics-plugins

A small collection of [Vencord](https://vencord.dev) userplugins, with an installer that builds them into your Vencord.

| Plugin | What it does |
|---|---|
| [ListenAlongFix](plugins/listenAlongFix/README.md) | Makes Spotify Listen Along work with the Spotify desktop app (also needs Spicetify) |
| [ReactionNotifier](plugins/reactionNotifier/README.md) | In-app toast when someone reacts to your message: who, which emoji, and where |
| [Hideaway](plugins/hideaway/README.md) | Hide servers and DMs behind a passcode, unlocked by right-clicking the Discover button |

## Requirements

- Discord desktop with [Vencord](https://vencord.dev) installed (official installer)
- [git](https://git-scm.com) and [Node.js](https://nodejs.org) 22+
- Anything a plugin lists in its own README (ListenAlongFix needs Spotify with Spicetify)

Vesktop isn't supported, since it ships its own Vencord build.

## Install

```sh
git clone https://github.com/YliasR/mystics-plugins
cd mystics-plugins
node install.mjs
```

The installer lists the plugins and asks which ones you want. Type numbers or names separated by commas, `all`, or press Enter to keep the default: your previous choice, or everything on a first run. Don't use `sudo`.

Then it:

1. Clones Vencord into `.vencord-src` and builds it with the plugins you picked (Vencord userplugins must be built from source)
2. Closes Discord, backs up Vencord's `dist` folder to `dist.backup-<timestamp>`, and installs the new build
3. Enables the picked plugins in Vencord's `settings.json` (backup saved as `settings.json.bak`)
4. Installs Spicetify extensions for plugins that have one, then runs `spicetify backup apply`
5. Starts Discord again

Every build only contains the plugins you pick, so leaving one out removes it.

| Option | |
|---|---|
| `--all` | Install every plugin without asking |
| `--plugins listenAlongFix,reactionNotifier` | Install these without asking |
| `--skip-vencord` | Only redo the Spicetify side |
| `--skip-spicetify` | Only rebuild Vencord |

### Platform notes

| | Vencord folder | Notes |
|---|---|---|
| Windows | `%APPDATA%\Vencord` | |
| macOS | `~/Library/Application Support/Vencord` | |
| Linux | `~/.config/Vencord` | Flatpak Discord (`~/.var/app/com.discordapp.Discord/config/Vencord`) is detected too. Discord isn't restarted automatically if `discord` isn't on your PATH. |

If your Vencord lives somewhere else, point the script at it:

```sh
VENCORD_USER_DATA_DIR=/path/to/Vencord node install.mjs
```

### Re-run after updates

- **Vencord update**: the in-app updater installs the official build, which doesn't include these plugins. Re-run `node install.mjs` and press Enter to reinstall the same ones.
- Discord updates are fine, since Vencord re-patches itself.

## Uninstall

Click **Update** in Vencord's Updater tab, or reinstall Vencord with the official installer. You can also restore a `dist.backup-*` folder over `dist`. Some plugins have extra steps in their README.

## Adding a plugin

Each plugin lives in `plugins/<folder>/`:

```
plugins/myPlugin/
├── plugin.json      { "name": "MyPlugin", "description": "...", "spicetify": "spicetify/file.js" }
├── README.md
├── vencord/         copied to Vencord's src/userplugins/myPlugin
└── spicetify/       optional
```

`name` must match the `name` in `definePlugin`. `spicetify` is optional.

## License

GPL-3.0-or-later, same as Vencord.
