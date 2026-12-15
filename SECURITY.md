# Security

## Reporting a problem

Please report security problems privately through GitHub: **Security → Report a vulnerability** on the repository ([direct link](https://github.com/idkwherekevinis/stremio-anime-tv/security/advisories/new)). Don't open a public issue.

Say what you found, how to reproduce it and which version or commit you used. You should hear back within a week. Fixes go into the next release, and you'll be credited unless you'd rather not be.

## What Nightscreen is built for

Nightscreen runs on your computer and listens on your **home network** (port 3847) so a phone can act as a remote. The threat model is:

- **People on the same network.** By default Nightscreen listens on this computer only. With Phone remote turned on in the settings (which needs a PIN), every page and API asks for the PIN once per device, and repeated wrong guesses are slowed down.
- **Web pages you visit.** A site in your browser must not be able to control Nightscreen. Cross-site requests and unknown host names (DNS rebinding) are refused.
- **Addons you add.** Addon URLs are checked: no private or cloud metadata addresses unless you allow local addons, and addon keys are kept out of the API and logs.

Not in scope:

- Exposing Nightscreen to the internet. It isn't designed for that; use a VPN such as Tailscale.
- Anyone who already has access to your user account or the data folder.
- The content or behaviour of third-party Stremio addons, Stremio itself or mpv.
- Missing code signing on the desktop builds (known, see the README).

## In scope

- Getting past the PIN, the cross-site checks or the host check.
- Making the server start programs, read or write files, or reach addresses it shouldn't.
- Leaking the PIN, the internal token or addon keys.
- Problems in the desktop app's window, tray or the way it runs the server.
