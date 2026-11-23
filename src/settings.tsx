import { usePlugin, type TokenValue } from "@opencode/plugin/gui"
import { Effect } from "effect"
import { createEffect, createSignal, createUniqueId, Show } from "solid-js"
import type { Tailscale, View } from "./contract"
import { hostnameHint, preferredHostname } from "./hostname"
import { PairingDialog } from "./pairing"

type Action = "sign-in" | "open" | "sign-out" | "serve" | "hostname" | "address"

function accountCopy(state: typeof View.Type) {
  switch (state.phase) {
    case "signed-out":
      return { title: "Tailscale is disconnected", detail: "Connect this OpenCode node to your tailnet." }
    case "starting":
      return state.error
        ? { title: "Couldn’t start Tailscale", detail: "Check the message below or try again." }
        : { title: "Connecting to Tailscale…", detail: "Waiting for the node to connect." }
    case "sign-in":
      return {
        title: "Waiting for sign-in",
        detail: state.canOpenLogin ? "Finish signing in to Tailscale in your browser." : "Waiting for a sign-in link…",
      }
    case "approval":
      return { title: "Waiting for approval", detail: "A tailnet admin must approve this node before it can serve." }
    case "signed-in":
      return { title: "Signed in to Tailscale", detail: state.account || "This node is connected to your tailnet." }
  }
}

export function TailscaleSettings(props: { client: TokenValue<typeof Tailscale> }) {
  const { ui, dialogs, system, toast } = usePlugin()
  const client = props.client
  const [pending, setPending] = createSignal<Action>()
  const [error, setError] = createSignal("")
  const [draft, setDraft] = createSignal<string>()
  const [hostnameInvalid, setHostnameInvalid] = createSignal(false)
  const hostnameErrorId = createUniqueId()
  let hostnameForm: HTMLFormElement | undefined

  const run = (kind: Action, action: () => Promise<void>) => {
    if (pending()) return
    setPending(kind)
    setError("")
    Effect.tryPromise(action).pipe(
      Effect.catch(({ cause }) => Effect.sync(() => {
        setError(cause instanceof Error && cause.message ? cause.message : "Couldn’t update Tailscale. Try again.")
      })),
      Effect.ensuring(Effect.sync(() => { setPending(undefined) })),
      Effect.runFork,
    )
  }

  const beginSignIn = () => run("sign-in", async () => {
    await client.signIn()
    const next = client.state()
    if (next?.phase === "sign-in" && next.canOpenLogin) await client.openLogin()
  })

  const signOut = (confirmedNode: boolean) => run("sign-out", async () => {
    if (!confirmedNode) return client.cancelSignIn()
    if (!(await dialogs.confirm({
      title: "Sign out of Tailscale?",
      description: "This stops tailnet access. OpenCode will keep running on this computer.",
      confirm: "Sign out",
      danger: true,
    }))) return
    await client.signOut()
  })

  const saveHostname = () => {
    const input = draft()
    if (input === undefined || pending()) return
    const value = preferredHostname(input)
    if (!value) {
      setHostnameInvalid(true)
      hostnameForm?.querySelector("input")?.focus()
      return
    }
    run("hostname", async () => {
      await client.setHostname(value)
      setDraft(undefined)
      toast.show({ title: "Hostname saved" })
    })
  }

  const describeHostname = (form: HTMLFormElement) => {
    hostnameForm = form
    createEffect(() => {
      const field = form.querySelector("input")
      if (hostnameInvalid()) field?.setAttribute("aria-describedby", hostnameErrorId)
      else field?.removeAttribute("aria-describedby")
    })
  }

  return (
    <ui.SettingsLayout title="Tailscale">
      <Show when={client.state()} fallback={
        <ui.SettingsSection>
          <ui.SettingsRow title={<span role="status">Local Tailscale control unavailable</span>} description="Start the local OpenCode background service with the Tailscale plugin enabled." />
        </ui.SettingsSection>
      }>
        {(current) => {
          const account = () => accountCopy(current())
          const signedIn = () => current().phase === "signed-in"
          const signedOut = () => current().phase === "signed-out"
          const canOpenLogin = () => current().phase === "sign-in" && current().canOpenLogin
          const serveDescription = () => current().address
            ? current().address
            : current().error && current().serve
              ? "Not serving over Tailscale."
              : current().serve
                ? "Waiting for OpenCode and Tailscale to connect…"
                : "Let devices on your tailnet connect to this OpenCode server."

          return (
            <ui.SettingsSection footer={<p role="status" class="text-text-danger-base">{error() || current().error}</p>}>
              <ui.SettingsRow
                title={<span role="status">{account().title}</span>}
                description={<span style={{ "overflow-wrap": "anywhere" }}>{account().detail}</span>}
              >
                <div class="flex max-w-full flex-wrap items-center justify-end gap-2">
                  <Show when={signedOut() || (current().phase === "starting" && current().error)}>
                    <ui.Button variant="contrast" disabled={!current().configured || !!pending()} busy={pending() === "sign-in"} onClick={beginSignIn}>
                      {signedOut() ? "Sign in" : "Try again"}
                    </ui.Button>
                  </Show>
                  <Show when={canOpenLogin()}>
                    <ui.Button variant="contrast" disabled={!!pending()} busy={pending() === "open"} onClick={() => run("open", () => client.openLogin())}>
                      Continue in browser
                    </ui.Button>
                  </Show>
                  <Show when={!signedOut()}>
                    <ui.Button disabled={!!pending()} busy={pending() === "sign-out"} onClick={() => signOut(signedIn())}>
                      {signedIn() ? "Sign out…" : "Cancel sign-in"}
                    </ui.Button>
                  </Show>
                </div>
              </ui.SettingsRow>
              <Show when={!current().configured}>
                <ui.SettingsRow title="Invalid Tailscale node path" description="Use the bundled node or set nodePath to an absolute executable path." />
              </Show>
              <ui.SettingsRow
                id="tailscale-serve"
                title="Serve over Tailscale"
                description={<span style={{ "overflow-wrap": "anywhere" }} role="status">{serveDescription()}</span>}
              >
                <ui.Switch
                  label="Serve over Tailscale"
                  hideLabel
                  checked={current().serve}
                  disabled={!!pending() || (!signedIn() && !current().serve)}
                  onChange={(value) => run("serve", () => client.setServe(value))}
                />
              </ui.SettingsRow>
              <Show when={current().address}>
                <ui.SettingsRow title="Connect another device" description="Pair OpenCode on a device connected to your tailnet.">
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    <ui.Button variant="ghost" disabled={!!pending()} busy={pending() === "address"} onClick={() => run("address", async () => {
                      await system.copy(current().address)
                      toast.show({ title: "Tailnet address copied" })
                    })}>Copy address</ui.Button>
                    <ui.Button disabled={!!pending()} onClick={() => {
                      const address = current().address
                      if (address) dialogs.open((dialog) => <PairingDialog client={client} address={address} close={() => dialog.close()} />)
                    }}>Pair device…</ui.Button>
                  </div>
                </ui.SettingsRow>
              </Show>
              <ui.SettingsRow title="Tags" description="Assigned by your tailnet.">
                <span class="max-w-48 text-right text-v2-text-text-muted" style={{ "overflow-wrap": "anywhere" }}>{current().tags.join(", ") || "None"}</span>
              </ui.SettingsRow>
              <ui.SettingsRow title="Control server">
                <span class="text-v2-text-text-muted">Tailscale</span>
              </ui.SettingsRow>
              <ui.SettingsRow
                id="tailscale-hostname"
                title="Preferred hostname"
                description={
                  <>
                    Suggested name for this node’s Tailscale address.
                    <p id={hostnameErrorId} role="status" class="text-text-danger-base">{hostnameInvalid() ? hostnameHint : ""}</p>
                  </>
                }
              >
                <form
                  ref={describeHostname}
                  class="grid items-center gap-2"
                  style={{
                    "inline-size": "15rem",
                    "max-inline-size": "100%",
                    "grid-template-columns": "minmax(0, 1fr) auto",
                  }}
                  onSubmit={(event) => {
                    event.preventDefault()
                    saveHostname()
                  }}
                >
                  <ui.TextInput label="Preferred hostname" class="min-w-0" value={draft() ?? current().hostname} invalid={hostnameInvalid()} disabled={!!pending()} onInput={(value) => {
                    setDraft(value === current().hostname ? undefined : value)
                    if (hostnameInvalid() && preferredHostname(value)) setHostnameInvalid(false)
                  }} />
                  <ui.Button type="submit" disabled={draft() === undefined || !!pending()} busy={pending() === "hostname"}>Save</ui.Button>
                </form>
              </ui.SettingsRow>
            </ui.SettingsSection>
          )
        }}
      </Show>
    </ui.SettingsLayout>
  )
}
