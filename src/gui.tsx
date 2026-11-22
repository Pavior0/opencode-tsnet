import { Plugin, SettingsPage } from "@opencode/plugin/gui"
import { Tailscale } from "./contract"
import { main } from "./main"
import { TailscaleSettings } from "./settings"

export default Plugin.define({
  os: ["macos", "linux"],
  main,
  setup(ctx) {
    if (!ctx.desktop) return
    const client = ctx.main(Tailscale)
    ctx.add(SettingsPage, {
      id: "tailscale",
      title: "Tailscale",
      icon: "server",
      entries: [
        { id: "tailscale", title: "Tailscale", keywords: "tailnet tsnet remote access" },
        { id: "tailscale-serve", title: "Serve over Tailscale", keywords: "MagicDNS address connect phone" },
        { id: "tailscale-hostname", title: "Preferred hostname", keywords: "node name" },
      ],
      render: () => <TailscaleSettings client={client} />,
    })
  },
})
