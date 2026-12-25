const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { traffic } = require("./traffic.js")

const control = `case "$XDG_STATE_HOME" in
  /*) root="$XDG_STATE_HOME" ;;
  *) root="$HOME/.local/state" ;;
esac
cd "$root/opencode-tsnet" || exit 1
exec /usr/bin/curl -q -fsS --noproxy '*' --unix-socket desktop.sock -H 'content-type: application/json' --data-binary @- http://localhost/control`

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process")
  const System = ctx.GetService("System")
  const Dialog = ctx.GetService("Dialog")
  const Qr = ctx.GetService("Qr")
  const editor = ctx.CreateEditor("")
  const changed = ctx.CreateSignal()
  let state = null
  let pending = ""
  let reading = false
  let timer = null
  let error = ""
  let unavailable = ""
  let pairing = null
  let sample = null
  let testing = ""
  let revision = 0

  async function send(command) {
    const poll = command._tag === "status"
    if (pending || (poll && reading)) return
    if (poll) reading = true
    else {
      revision++
      pending = command._tag
      error = ""
      if (pending === "ping") {
        testing = command.ip
        sample = null
      }
      changed.Fire()
    }
    const current = revision
    try {
      const out = await Process.RunAsync({
        program: "/bin/sh", args: ["-c", control], stdin: JSON.stringify(command), timeout: 13,
      })
      if (current !== revision) return
      if (!out.ok) throw new Error()
      const reply = JSON.parse(out.stdout)
      unavailable = ""
      if (reply._tag === "status") {
        if (!state || state.hostname !== reply.view.hostname) editor.SetText(reply.view.hostname)
        if (!state || state.address !== reply.view.address) pairing = null
        state = reply.view
        if (state.phase !== "signed-in") sample = null
      } else if (reply._tag === "pair") {
        pairing = reply.pairing
      } else if (reply._tag === "ping") {
        sample = { ip: command.ip, result: reply.result, time: System.Now() }
      } else if (reply._tag === "error") error = reply.message
    } catch {
      if (current !== revision) return
      unavailable = "Could not reach the local Tailscale plugin. Check the OpenCode service and curl."
      state = pairing = sample = null
    } finally {
      if (poll) reading = false
      else {
        pending = ""
        testing = ""
      }
      changed.Fire()
    }
  }

  function run(_tag, fields) {
    task.spawn(() => send({ _tag, ...fields }))
  }

  function button(key, text, onPress, disabled = false) {
    return ui.button({ key, text, onPress, variant: "neutral", disabled: !!pending || disabled })
  }

  function account() {
    if (state.phase === "signed-in") {
      return ui.settingsRow({ id: "tailscale", title: "Signed in", description: state.account },
        button("logout", "Sign out", () => task.spawn(async () => {
          if (await Dialog.ConfirmAsync({ title: "Sign out of Tailscale?", body: "This stops tailnet access to OpenCode.", confirmLabel: "Sign out", destructive: true })) run("signOut")
        })))
    }
    if (state.phase === "signed-out") {
      return ui.settingsRow({ id: "tailscale", title: "Tailscale account" },
        button("login", "Sign in", () => run("signIn"), !state.configured))
    }
    const actions = [button("cancel", "Cancel", () => run("cancelSignIn"))]
    if (state.canOpenLogin) actions.push(button("open", "Open browser", () => run("openLogin")))
    const title = state.phase === "approval" ? "Waiting for admin approval" :
      state.phase === "sign-in" ? "Waiting for sign-in" : "Connecting to Tailscale…"
    return ui.settingsRow({ id: "tailscale", title }, ui.row({ gap: 8 }, actions))
  }

  function schedule() {
    if (!timer && !reading && !pending) {
      timer = task.delay(state ? 2 : unavailable ? 5 : 0, () => {
        timer = null
        run("status")
      })
    }
  }

  function render() {
    if (!state) return ui.text(unavailable || "Reading Tailscale status…", { wrap: true })
    const rows = [account()]
    const ready = state.phase === "signed-in"
    if (ready || state.serve) {
      rows.push(ui.settingsRow({ id: "tailscale-serve", title: "Serve over Tailscale" },
        ui.switch({ key: "serve", label: "Serve over Tailscale", checked: state.serve,
          disabled: !!pending, onChange: (e) => run("serve", { enabled: e.checked }) })))
    }
    const address = state.address
    if (address) {
      rows.push(ui.settingsRow({ id: "address", title: "Tailnet address", description: address },
        button("copy", "Copy address", () => System.CopyText(address))))
      rows.push(ui.settingsRow({ id: "pair", title: "Pair a device" },
        button("pair", pairing ? "Refresh code" : "Show QR code", () => run("pair", { address }))))
    }
    const parts = [ui.settingsList({ key: "access" }, rows)]
    const message = error || state.error || (!state.configured && "Check the configured Tailscale node path.")
    if (message) parts.push(ui.text(message, { wrap: true, color: "status-danger", role: "alert" }))
    if (pairing && address) {
      const { code, expiresAt } = pairing
      const seconds = Math.ceil((expiresAt - System.Now()) / 1000)
      if (seconds > 0) {
        const qr = Qr.Encode(JSON.stringify({ code, urls: [address] }))
        parts.push(ui.box({ w: 240, h: 240, fill: ui.hex("#ffffff"), role: "img", label: "OpenCode pairing code" },
          [ui.icon(qr.icon, { size: 240, color: ui.hex("#000000") })]))
        parts.push(ui.row({ gap: 8, align: "center", wrap: true }, [
          ui.text("Expires in " + seconds + "s", { tabular: true }),
          button("link", "Copy link", () => {
            if (System.Now() < expiresAt) System.CopyText(address + "/auth/connect/" + ctx.GetService("Server").EncodeUri(code))
          }),
          button("hide", "Hide", () => { pairing = null; changed.Fire() }),
        ]))
      } else parts.push(ui.text("Code expired. Refresh to pair."))
    }
    const settings = [ui.settingsRow({ id: "hostname", title: "Preferred hostname" },
      ui.row({ gap: 8, align: "center", wrap: true }, [
        ui.field({ key: "hostname", editor, w: 180, label: "Preferred hostname" }),
        button("save", "Save", () => run("hostname", { hostname: editor.Text() })),
      ]))]
    if (state.tags.length) settings.push(ui.settingsRow({ id: "tags", title: "Tags", description: state.tags.join(", ") }))
    settings.push(ui.settingsRow({ id: "control", title: "Control server", description: "https://controlplane.tailscale.com" }))
    parts.push(ui.settingsList({ key: "node" }, settings))
    if (ready && state.peers) {
      parts.push(ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.text("Tailnet devices", { weight: "medium" }),
        ui.spacer(),
        button("refresh-devices", pending === "refresh" ? "Refreshing…" : "Refresh", () => run("refresh")),
      ]))
      if (!state.peers.length) parts.push(ui.text("No other devices are visible on this tailnet."))
      else parts.push(ui.settingsList({ key: "devices" }, state.peers.map((p) => {
        const ping = sample && sample.ip === p.ip && System.Now() - sample.time < 30000 ? " · Last ping: " + sample.result : ""
        return ui.settingsRow({ id: p.ip, title: p.name + " · " + p.path, description: p.ip + " · " + traffic(p) + ping },
          button("ping-" + p.ip, testing === p.ip ? "Pinging…" : "Ping", () => run("ping", { ip: p.ip })))
      })))
    }
    return ui.col({ w: "full", gap: 16 }, parts)
  }

  ctx.AddSettingsPage({
    id: "tailscale", title: "Tailscale", icon: "server",
    entries: [{ id: "tailscale", title: "Tailscale", keywords: "tailnet tsnet remote access ping devices DERP" }],
    render: (v) => {
      schedule()
      return v.Memo("tailscale", changed.Version(), render)
    },
  })
  ctx.Disposing.Connect(() => { if (timer) task.cancel(timer) })
})
