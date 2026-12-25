import { traffic } from "../gui/traffic.js"
import { Plugin } from "@opencode/plugin/tui"
import { Effect } from "effect"
import { control, login, pair, status } from "./control-client"
import { TuiPairing } from "./tui-pairing"

const phase = {
  "signed-out": "Tailscale is disconnected",
  "starting": "Connecting to Tailscale",
  "sign-in": "Waiting for Tailscale sign-in",
  "approval": "Waiting for tailnet admin approval",
  "signed-in": "Signed in to Tailscale",
} as const

type Action = "peers" | "signIn" | "cancelSignIn" | "loginURL" | "serve" | "pair" | "hostname" | "signOut"

export default Plugin.define({
  id: "opencode-tsnet",
  setup(ctx) {
    const dialog = ctx.ui.dialog
    const show = (message: string) => Effect.promise(() => dialog.alert({ title: "Local Tailscale", message }))
    const showLogin = login().pipe(Effect.flatMap((url) => show("Open this link to sign in to Tailscale:\n\n" + url)))

    const manage = Effect.gen(function* () {
      const view = yield* status()
      const options: { title: string; value: Action; description?: string; disabled?: boolean }[] = []
      if (view.phase === "signed-out" || view.error && view.phase === "starting") {
        options.push({ title: "Sign in", value: "signIn", disabled: !view.configured })
      }
      if (view.canOpenLogin) options.push({ title: "Show Tailscale sign-in link", value: "loginURL" })
      if (view.phase === "signed-in" || view.serve) {
        options.push({ title: view.serve ? "Stop serving" : "Serve over Tailscale", value: "serve", description: view.address || undefined })
      }
      if (view.peers && view.phase === "signed-in") options.push({ title: "Tailnet devices", value: "peers", description: "Check paths, traffic and latency" })
      if (view.address) options.push({ title: "Pair a device", value: "pair" })
      options.push({ title: "Change preferred hostname", value: "hostname", description: view.hostname })
      if (view.phase === "signed-in") options.push({ title: "Sign out", value: "signOut" })
      else if (view.phase !== "signed-out") options.push({ title: "Cancel sign-in", value: "cancelSignIn" })

      const detail = view.error || (!view.configured ? "Set nodePath to an absolute executable path, or use the bundled node." : undefined)
      const action = yield* Effect.promise(() => dialog.select({ title: phase[view.phase], placeholder: detail, options }))
      switch (action) {
        case "signIn": {
          const reply = yield* control({ _tag: "signIn" })
          if (reply._tag !== "status") return
          if (reply.view.canOpenLogin) yield* showLogin
          else yield* show(reply.view.error || phase[reply.view.phase] + ". Run /tailscale to check again.")
          break
        }
        case "cancelSignIn": yield* control({ _tag: "cancelSignIn" }); break
        case "loginURL": yield* showLogin; break
        case "serve": {
          const reply = yield* control({ _tag: "serve", enabled: !view.serve })
          if (reply._tag === "status") yield* show(reply.view.address || reply.view.error || (reply.view.serve ? "Waiting for the tailnet address." : "Not serving over Tailscale."))
          break
        }
        case "peers": {
          if (!view.peers?.length) return yield* show("No other tailnet devices are visible.")
          const options = view.peers.map((p) => ({
            title: p.name + " · " + p.path,
            description: p.ip + " · " + traffic(p),
            value: p.ip,
          }))
          const ip = yield* Effect.promise(() => dialog.select({ title: "Select a device to ping", options }))
          if (ip) {
            const reply = yield* control({ _tag: "ping", ip })
            if (reply._tag === "ping") yield* show(ip + " · " + reply.result)
          }
          break
        }
        case "pair": {
          const pairing = yield* pair(view.address)
          yield* Effect.sync(() => {
            dialog.show(() => TuiPairing({ address: view.address, pairing }))
            dialog.set({ size: "large", centered: true })
          })
          break
        }
        case "hostname": {
          const hostname = yield* Effect.promise(() => dialog.prompt({ title: "Preferred hostname", value: view.hostname }))
          if (hostname !== undefined) yield* control({ _tag: "hostname", hostname })
          break
        }
        case "signOut": {
          const confirmed = yield* Effect.promise(() => dialog.confirm({
            title: "Sign out of Tailscale?",
            message: "This stops tailnet access. OpenCode will keep running on this computer.",
            label: { confirm: "Sign out" },
          }))
          if (confirmed) {
            const reply = yield* control({ _tag: "signOut" })
            if (reply._tag === "status" && reply.view.error) yield* show(reply.view.error)
          }
          break
        }
      }
    }).pipe(Effect.catch((error) => show(error.message)))

    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "opencode-tsnet.manage",
        title: "Manage local Tailscale",
        group: "Tailscale",
        palette: true,
        slash: { name: "tailscale" },
        run: () => Effect.runPromise(manage),
      }],
      bindings: ["opencode-tsnet.manage"],
    }))
  },
})
