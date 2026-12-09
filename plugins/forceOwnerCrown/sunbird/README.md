# ForceOwnerCrown for Sunbird

Install `force-owner-crown.js` through Discord Phoenix → Settings → Sunbird → install from file.

Shows a gold owner crown in the member list and message headers. Both placements and group DM owners can be toggled in settings. Requires the gateway permission and Phoenix cache access.

The selected guild/channel is checked every 500 ms; crowns can take that long to follow navigation. Cache bootstrap failures are logged. No network requests are made. Unloading removes decorations and stops polling.

Inspired by Vencord ForceOwnerCrown, by the Vencord contributors. Licensed under GPL-3.0-or-later.
