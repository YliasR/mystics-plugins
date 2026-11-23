# Hideaway

Hides chosen servers and DMs behind a passcode. The way in looks like Discord's own **Discover** button (the compass at the bottom of the server list): a normal click still opens Discover, and only a right-click asks for the passcode.

## Using it

1. **Right-click the Discover button.** The first time, you're asked to set a passcode (at least 4 characters).
2. While unlocked, right-click any server, DM or group DM and pick **Move to Hideaway**. Pick **Remove from Hideaway** to put it back.
3. **Right-click Discover again to lock.** It also locks by itself after 5 minutes without activity, and every time Discord starts.

While unlocked, hidden servers sit in their own group right under the Discover button, and hidden DMs are back in the DM list where they were. Hidden servers that were in a folder leave that folder, and a folder with only hidden servers disappears. They return to their old spot when you remove them from Hideaway.

## What's hidden while locked

- Hidden servers in the server list and in folders
- Hidden DMs and group DMs in the DM list, and their unread bubbles above the server list
- Desktop notifications and sounds from hidden servers and DMs (can be turned off)
- Opening a hidden DM or server some other way, like from the friends list, a link or a mention, sends you back to the home screen
- Locking while you're looking at something hidden also takes you back to the home screen

The context menu items only show up while unlocked, so a locked Discord doesn't show any Hideaway options.

## Settings

| Setting | Default | |
|---|---|---|
| Passcode | | Set or change the passcode. Changing it asks for the current one |
| Shift + right-click only | Off | A plain right-click on Discover then does nothing, so the passcode prompt can't be found by accident |
| Lock after | 5 min | How long without mouse or keyboard activity before it locks. *Never* turns it off |
| Lock when switching windows | Off | Locks the moment Discord loses focus |
| Block notifications while locked | On | |

## What it doesn't protect against

This keeps hidden things out of sight from someone glancing at your screen or using Discord for a minute. It is **not** encryption. Anyone who knows what to look for can still get around it:

- **The plugin is listed in Vencord's settings.** Turning it off (or reinstalling Discord or Vencord) shows everything again.
- The list of hidden servers and DMs is stored on this computer in Discord's local storage, not encrypted. Only the passcode is stored as a salted hash. It is never synced by Vencord's cloud settings sync.
- Your Discord account doesn't change. Hidden servers and DMs still exist on every other device you're logged in on, like your phone, and in the browser.
- Still visible while locked: the Ctrl+K quick switcher, mutual servers and mutual friends on profiles, the friends list, the mentions inbox, search results, and the voice panel if you're in a call in a hidden server.
- The "new unreads" pill at the top or bottom of the server list can still react to a mention in a hidden server.

## Forgot the passcode

There's no recovery, on purpose. To start over, turn the plugin off in Vencord's settings: everything shows again, but the hidden list and passcode are kept and come back when you turn it on. To wipe them, open the Discord console (Ctrl/Cmd+Shift+I) and run:

```js
Vencord.Api.DataStore.del("Hideaway_data")
```

then restart Discord.

## Troubleshooting

- **Right-click on Discover does nothing**: check the *Shift + right-click only* setting. If Discord moved or renamed the Discover button, the plugin needs an update.
- **The server list or DM list is empty**: the hidden list failed to load, so everything stays hidden to be safe. Look for errors in the Discord console prefixed with `[Hideaway]`.
