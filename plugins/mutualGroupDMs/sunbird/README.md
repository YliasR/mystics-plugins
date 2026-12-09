# MutualGroupDMs for Sunbird

Shows a **Mutual Group DMs** profile tab with shared groups, icons, member counts, member names, and an **Open Group DM** button.

Install `mutual-group-dms.js` through **Settings → Sunbird** on desktop Discord Phoenix. Requires `gateway` permission. No settings or external services are needed.

Groups and users are read from Phoenix's local `cache.sqlite` on each render. Both recipient ID lists and embedded recipient objects are supported. Unnamed groups use recipient display names; missing users appear as `User {id}`. Counts include the current user, displayed as `You` when their cached profile is unavailable. Only locally cached groups can be shown. Navigation uses Discord's `discord://` protocol handler.

Disabling the plugin unregisters its profile tab and disables existing actions.

Licensed under **GPL-3.0-or-later**. Port of Vencord's MutualGroupDMs; attribution to Vencord contributors.
