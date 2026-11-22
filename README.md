# OpenCode Tailscale

A desktop plugin for reaching OpenCode from another device on your tailnet. It runs a separate Tailscale node using [tsnet](https://tailscale.com/kb/1244/tsnet), without installing a VPN, creating a TUN interface, or running as root.

## Install

Use an OpenCode V2 Desktop build compatible with the experimental [GUI plugin SDK](https://opencode.ai/docs/build/plugins/gui) from `@opencode/plugin` 2.3.0. Use an archive from GitHub Releases when available, or build from source with [Bun](https://bun.sh/) and Go 1.27.4+:

```sh
bun install --frozen-lockfile
bun run build
```

Add the absolute path to the extracted archive's directory or the source checkout to `plugins` in your [global OpenCode config](https://opencode.ai/docs/config) (usually `~/.config/opencode/opencode.jsonc`). Also set `helperPath`: the GUI host cannot resolve a native executable relative to the bundled GUI code.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-tsnet",
      "options": { "helperPath": "/absolute/path/to/opencode-tsnet/dist/opencode-tsnet" }
    }
  ]
}
```

Keep the rest of your existing config. Trust the checkout or archive before configuring it: the helper runs with your Desktop user's permissions. Remove the plugin from `plugins` to uninstall. Signing out and removing the plugin are separate operations; uninstalling does not revoke the node on the tailnet.

## Connect a device

1. Open **Settings → Tailscale**, click **Sign in**, and finish in your browser. If your tailnet requires device approval, ask its admin to approve the OpenCode node.
2. Turn on **Serve over Tailscale**. When the address appears, click **Copy pairing link**.
3. On a device connected to the same tailnet, paste the link into OpenCode's **Connect to a server** screen. The link is single-use and expires. Copy the address instead if the client already has OpenCode credentials.

Turning off **Serve over Tailscale** closes the listener without signing out. The preferred hostname may differ from the assigned address if the name is already taken. Tags are assigned by the tailnet; the plugin uses Tailscale's hosted control server.

## Network and authentication

- The listener is only on the embedded node's tailnet address, on TCP port **41680**. Use the assigned MagicDNS name or Tailscale IP; you do not need a subnet router. There is no Funnel or public Internet listener.
- Only Desktop's own authenticated loopback OpenCode server is eligible. The plugin probes that endpoint with and without credentials before enabling forwarding. Forwarding does not rewrite headers, inject credentials, or change existing OpenCode bindings. HTTP, event streams, and WebSocket traffic go through the same TCP stream, inside the encrypted Tailscale connection.
- Tailscale sign-in registers the node; peers still need OpenCode authentication. The OpenCode pairing link is single-use and should only be sent to the device you intend to pair. Use your tailnet policy to restrict access to the node.
- The node's keys are stored in the plugin's private directory under Electron's user data directory. The managed node stops when the plugin unloads or Desktop closes. Existing OpenCode LAN listeners, if any, are unaffected.

## Releases

Tagged builds stage draft GitHub releases with a prebuilt GUI bundle and Go helper for macOS and Linux, on Apple Silicon/ARM64 and x86-64, plus a SHA-256 checksum manifest. The archive needs neither Bun nor Go at runtime. No npm install hook downloads or runs native code.

To build an archive locally:

```sh
bun run build:gui
bun run release:asset darwin arm64
```

Check the release archive before publishing. For development, use `bun run check` to type-check and build both parts, or `bun run dev` to watch the GUI bundle. The GUI SDK calls into a local Effect service whose scope owns the Go helper and status polling; it does not require an Alchemy deployment or a headless server plugin. See [DESIGN.md](DESIGN.md) for the settings design.

## License

[MIT](LICENSE)
