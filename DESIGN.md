# OpenCode Tailscale settings

## Product

An OpenCode Desktop plugin for reaching its local server from another tailnet device, without enabling a system VPN. The **Tailscale** settings page handles node sign-in and controls whether the node accepts OpenCode connections.

## Audience and voice

OpenCode users who already know their tailnet or are connecting a phone to their Mac. Use short, literal labels. Distinguish signing in to Tailscale from authenticating to OpenCode. Initial copy is English (assumed).

## Mood

Native, quiet, practical. The page should not look like a dashboard or a second application (assumed).

## Brand

Design system source: OpenCode Desktop's existing settings primitives in `packages/app/src/runtime/plugin/ui.tsx`. Use its settings layout, section, rows, switch, buttons, typography, light and dark themes. No standalone theme.

## References

- **Rex Tailscale settings** — take: account and sign-in action first, separate Serve switch, concise Tags and Control Server rows, then Preferred Hostname. Avoid recreating macOS System Settings styling inside OpenCode (assumed).
- **OpenCode Desktop → Pairing** — take: native settings hierarchy and visible device connection information. Avoid mixing Tailscale sign-in with OpenCode pairing or enabling OpenCode's built-in remote-access feature.

## Constraints

- Desktop GUI plugin only; no OpenCode source changes. The phone connects to the tailnet address from an existing Tailscale client.
- Keep sign-in and serving independent. Show an address to copy when serving is active; use the node's assigned MagicDNS name, with its IP as fallback.
- Cover disabled, waiting for browser sign-in, waiting for admin approval, signed in but not serving, serving, and recoverable errors. Never render or log OpenCode credentials or the raw sign-in link.
- Use the Tailscale coordination server in the first version. Tags show what the tailnet assigned; no tag editor. Use OpenCode authentication and tailnet policy instead of a second identity switch.

## Decisions log

- 2026-11-23 — Register **Settings → Tailscale** using the public experimental GUI SDK — a first-party patch is not needed.
- 2026-11-23 — Keep transport state in Desktop main; the renderer never gets the server credentials or the Tailscale login URL over IPC.
- 2026-11-23 — Use an Effect service and scoped layer for the local helper — Desktop owns a process, not a remote deployment. The GUI SDK is the IPC adapter. Do not install Alchemy or change tailnet policy.
- 2026-11-23 — Keep Tags and Control Server read-only, and use OpenCode authentication plus tailnet policy rather than a second identity switch.
- 2026-11-23 — Show a copyable address and a separate single-use OpenCode pairing link after the listener is up — Tailscale sign-in and OpenCode pairing are different steps.

## Open questions

- None for the first release.
