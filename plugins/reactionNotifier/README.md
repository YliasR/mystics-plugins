# ReactionNotifier

When someone reacts to your message while Discord is in the background, the desktop app only flashes the taskbar. It doesn't say who reacted, with what, or where. This plugin shows an in-app toast instead:

- **Who** reacted (avatar and server nickname), with **which emoji**, including custom and animated ones
- **Where**: `#channel · Server`, a DM, or a group DM
- A preview of the message they reacted to

Click a toast to jump to the message, or use the close button to dismiss it.

## Making sure you see it

The toast is drawn inside Discord, so Windows Focus Assist / Do Not Disturb doesn't hide it, and neither does Discord's own DND status.

- While Discord is in the background, toasts **don't count down**. They wait until you come back, and the progress bar is grey while they wait.
- Once Discord is focused, the timer runs (default 10 s). Hovering a toast pauses it.
- Set the duration to *Until closed* to keep every toast until you dismiss it.
- More reactions on the same message merge into one toast ("Fox and 2 others reacted 🦊 👍") and restart its timer.
- If someone removes their reaction before you've seen it, it's taken off the toast.
- Up to 4 toasts are shown at a time; the rest are counted ("+3 more") and move up as you clear them. **Clear all** removes everything.

## Settings

| Setting | Default | |
|---|---|---|
| When to show a toast | Unless I'm looking at that channel | Or: only while Discord is in the background, or always |
| Duration | 10 s | How long a toast stays once you're back. *Until closed* keeps it until you dismiss it |
| Position | Bottom right | Top right, bottom left |
| Skip muted servers and channels | Off | |
| Only DMs | Off | Ignore reactions in servers |

Your own reactions and reactions from blocked users never trigger a toast.

## Limitations

- Discord only sends reaction events for channels your client is connected to, the same events that make the taskbar flash. Reactions that happened while Discord was closed don't show up.
- If Discord doesn't say who wrote the message and it isn't cached, the reaction is skipped, because the plugin can't tell that it's yours.
- Discord renders built-in emoji with its own artwork; the toast uses your system's emoji font.

## Troubleshooting

Errors appear in the Discord console (Ctrl/Cmd+Shift+I), prefixed with `[ReactionNotifier]`.
