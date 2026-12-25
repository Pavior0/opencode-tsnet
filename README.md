# OpenCode Tailscale

<a href="https://opencode.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://opencode.ai/brand/badges/opencode-works-with-a-dark-20.svg">
    <img alt="Works with OpenCode" src="https://opencode.ai/brand/badges/opencode-works-with-a-light-20.svg" height="20">
  </picture>
</a>

Reach OpenCode from your tailnet without installing Tailscale on the host or running as root. The plugin embeds a [tsnet](https://tailscale.com/kb/1244/tsnet) node in the OpenCode background service. Inspired by [Rex Server](https://www.superlogical.com/rex/docs/linux/remote-access#built-in-tailscale).

## Install

Requires OpenCode V2 with the server and TUI APIs from `@opencode/plugin` 2.3.0, on macOS or Linux (ARM64 or x86-64). Use a [release archive](https://github.com/Pavior0/opencode-tsnet/releases) if available, or build with [Bun](https://bun.sh/) and Go 1.27.4+:

```sh
git clone https://github.com/Pavior0/opencode-tsnet.git
cd opencode-tsnet
bun install --frozen-lockfile
bun run build
```

Add the absolute path to the checkout or extracted archive (not `dist/`) to `plugins` in your [global OpenCode config](https://opencode.ai/docs/config), usually `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-tsnet"]
}
```

## Connect

1. Open **Settings → Tailscale** in Desktop, or run **/tailscale** in the host's TUI.
2. Sign in to Tailscale, then turn on **Serve over Tailscale**.
3. Choose **Pair a device**. On a device connected to the same tailnet, scan the QR code in OpenCode or open the one-time link.

A remote TUI needs no plugin. Set `OPENCODE_PASSWORD` to the host's OpenCode password or a redeemed pairing token, then pass the address shown in settings:

```sh
opencode --server 'http://opencode.example.ts.net:41680'
```

If you have only a pairing link, request it once with `Accept: application/json` and use the returned `token`.

Desktop requires Psychoscript contract 1.20+ and `/usr/bin/curl`. Approve the plugin's **process** capability to let it run curl over the local Unix socket. Management stays on the host.

### Check a connection

In **Settings → Tailscale → Tailnet devices**, the list refreshes every two seconds while open. Choose **Refresh** to read the current paths and traffic immediately. In **/tailscale → Tailnet devices**, reopen the list for a fresh snapshot. Traffic totals are received (↓) and sent (↑) by this embedded node, including non-OpenCode traffic. Idle and offline devices have no confirmed active path.

Choose **Ping** or select a device in the TUI to measure round-trip latency. A probe may start through DERP before switching to a direct path. The result shows the last successful probe (up to three attempts); it does not test OpenCode authentication. A DERP code identifies the relay region. A peer relay uses another tailnet device.

## Run headless

Use the managed OpenCode service, not `opencode serve` or `--standalone`. After each unattended start or restart, make a local request to activate the plugin:

```sh
opencode service start
opencode api get /api/plugin >/dev/null
```

Closing Desktop or the TUI leaves the node running. `opencode service stop` stops it.

## Access and removal

- The plugin adds a tailnet-only listener on port `41680`. OpenCode still requires authentication. The plugin doesn't change existing OpenCode bindings or enable Funnel.
- Turning off serving disconnects devices but doesn't revoke their OpenCode credentials. Remove a lost device from the tailnet and rotate the OpenCode password if its credentials may have leaked.
- To uninstall, sign out and remove the plugin from `plugins`. If sign-out can't be confirmed, remove the node in the Tailscale admin console.

Node state defaults to `~/.local/state/opencode-tsnet/node` (or the equivalent under `XDG_STATE_HOME`). The bundled binary runs as the OpenCode service user; `options.nodePath` can override it with an absolute path.

## Development

Run `bun run check` to type-check and build. See [DESIGN.md](DESIGN.md) for design decisions.

[MIT](LICENSE)
