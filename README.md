# OpenCode Tailscale

An OpenCode V2 plugin for reaching your OpenCode background service from another device on your tailnet. The service runs a separate Tailscale node using [tsnet](https://tailscale.com/kb/1244/tsnet), without installing a VPN, creating a TUN interface, or running as root. Manage it from Desktop or the terminal UI. Inspired by [Rex Server's built-in Tailscale remote access](https://www.superlogical.com/rex/docs/linux/remote-access#built-in-tailscale).

## Install

Use an OpenCode V2 build compatible with `@opencode/plugin` 2.3.0. Desktop controls use the experimental [GUI plugin SDK](https://opencode.ai/docs/build/plugins/gui). Use an archive from GitHub Releases when available, or build from source with [Bun](https://bun.sh/) and Go 1.27.4+:

```sh
bun install --frozen-lockfile
bun run build
```

Add the absolute path to the extracted archive's directory or the source checkout to `plugins` in your [global OpenCode config](https://opencode.ai/docs/config) (usually `~/.config/opencode/opencode.jsonc`). Set `helperPath` to the absolute path to the bundled native executable. Use global config, not a project's config: only the service's default location owns the node.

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

Keep the rest of your existing config. Trust the checkout or archive before configuring it: the helper runs with the OpenCode service user's permissions. Remove the plugin from `plugins` to uninstall. Sign out first if you also want to disconnect the node from Tailscale; uninstalling does not revoke it on the tailnet. If you used the earlier Desktop-only build, sign out there before upgrading, then sign in again. The service does not reuse the Desktop node's keys.

## Connect a device

1. Open **Settings → Tailscale**, click **Sign in**, and finish in your browser. If your tailnet requires device approval, ask its admin to approve the OpenCode node.
2. Turn on **Serve over Tailscale**. When the address appears, click **Pair device…**.
3. On a device connected to the same tailnet, open **Connect to a server** in OpenCode and scan the QR code there. If you can't scan, use **Copy link** in the dialog and paste the link into OpenCode instead. The code and link share the same single-use credential. Use **Refresh code** to pair another device.

Turning off **Serve over Tailscale** closes the listener without signing out. The preferred hostname may differ from the assigned address if the name is already taken. Tags are assigned by the tailnet; the plugin uses Tailscale's hosted control server.

## Run without Desktop

On the host, start the managed background service with its default loopback bind. OpenCode loads server plugins on the first request for a location. Call the plugin inventory once after each unattended start or restart to load the plugin and restore the saved serving setting:

```sh
opencode service start
opencode api get /api/plugin > /dev/null
```

For initial setup, open the local TUI and run **/tailscale** (or **Manage local Tailscale** from the command palette). Sign in, open the Tailscale sign-in link in a browser, then use **/tailscale** again to enable serving and get a device pairing link. Closing the terminal or Desktop does not stop the node. Run `opencode service stop` to stop both OpenCode and the embedded node. An unmanaged `opencode serve` or `--standalone` server is not supported.

## Connect from a remote terminal

The remote OpenCode V2 client does not need this plugin or Desktop. Connect the client machine to the same tailnet, set the host's OpenCode password as `OPENCODE_PASSWORD`, and run:

```sh
opencode --server 'http://opencode.example.ts.net:41680'
```

Use the address shown in Tailscale settings. If you have a one-time pairing link instead of the password, redeem it once as JSON and use the returned session token as the password. With `curl` and `jq` installed:

```sh
(
  printf 'Paste the OpenCode pairing link: '
  IFS= read -r link || exit 1
  token=$(curl -fsS --noproxy '*' -H 'Accept: application/json' -- "$link" | jq -er '.token') || exit 1
  OPENCODE_PASSWORD="$token" opencode --server "${link%/auth/connect/*}"
)
```

On the host, `opencode pair --url '<tailnet URL>'` also prints a pairing link and terminal QR code without enabling OpenCode's internet tunnel.

## Network and authentication

- The listener is only on the embedded node's tailnet address, on TCP port **41680**. Use the assigned MagicDNS name or Tailscale IP; you do not need a subnet router. There is no Funnel or public Internet listener.
- Only the same user's authenticated, managed loopback service is eligible. The plugin verifies authentication and the service PID before enabling forwarding. Forwarding does not rewrite headers or inject credentials. HTTP, event streams, and WebSocket traffic go through the same TCP stream, inside the encrypted Tailscale connection.
- Tailscale sign-in registers the node; peers still need OpenCode authentication. The OpenCode pairing link is single-use and should only be sent to the device you intend to pair. Use your tailnet policy to restrict access to the node.
- Management uses a user-private Unix socket, not a tailnet HTTP route. The node's keys are stored in `${XDG_STATE_HOME:-$HOME/.local/state}/opencode-tsnet/node` by default. The node stops if the server plugin unloads or the managed service stops. Builds that use a nonstandard OpenCode service registration path are not supported.

## Releases

Tagged builds stage draft GitHub releases with prebuilt server, GUI and TUI entries and a Go helper for macOS and Linux on ARM64 and x86-64, plus a SHA-256 checksum manifest. The archive needs neither a separate Bun install nor Go at runtime. No npm install hook downloads or runs native code.

Maintainers can run the **Release** workflow manually to build all four archives without creating a tag or release.

To build an archive locally:

```sh
bun run build:plugins
bun run release:asset darwin arm64
```

Check the release archive before publishing. Use `bun run check` to type-check and build all entries and the helper, or `bun run dev` to watch the GUI bundle. See [DESIGN.md](DESIGN.md) for the settings design.

## License

[MIT](LICENSE)
