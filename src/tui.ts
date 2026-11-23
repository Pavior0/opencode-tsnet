import { Plugin } from "@opencode/plugin/tui"
import { Effect } from "effect"
import { control, login, pair, status } from "./control-client"

const phase = {
  "signed-out": "Signed out",
  "starting": "Connecting to Tailscale",
  "sign-in": "Waiting for Tailscale sign-in",
  "approval": "Waiting for tailnet admin approval",
  "signed-in": "Signed in to Tailscale",
} as const

type Action = "signIn" | "loginURL" | "serve" | "pair" | "hostname" | "signOut"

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
      if (view.address) options.push({ title: "Pair a device", value: "pair" })
      options.push({ title: "Change preferred hostname", value: "hostname", description: view.hostname })
      if (view.phase !== "signed-out") options.push({ title: "Sign out", value: "signOut" })

      const detail = view.error || (!view.configured ? "Set helperPath in the plugin options." : undefined)
      const action = yield* Effect.promise(() => dialog.select({ title: phase[view.phase], placeholder: detail, options }))
      switch (action) {
        case "signIn": {
          const reply = yield* control({ _tag: "signIn" })
          if (reply._tag !== "status") return
          if (reply.view.canOpenLogin) yield* showLogin
          else yield* show(reply.view.error || phase[reply.view.phase] + ". Run /tailscale to check again.")
          break
        }
        case "loginURL": yield* showLogin; break
        case "serve": {
          const reply = yield* control({ _tag: "serve", enabled: !view.serve })
          if (reply._tag === "status") yield* show(reply.view.address || reply.view.error || (reply.view.serve ? "Waiting for the tailnet address." : "Not serving over Tailscale."))
          break
        }
        case "pair": {
          const code = yield* pair(view.address)
          yield* show("Open this single-use link on a device connected to your tailnet:\n\n" +
            new URL("/auth/connect/" + encodeURIComponent(code.code), view.address).href)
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
          if (confirmed) yield* control({ _tag: "signOut" })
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
