import { isAbsolute, join } from "node:path"
import { app, shell } from "electron"
import { Effect, ManagedRuntime } from "effect"
import type { Plugin } from "@opencode/plugin/gui/main"
import { Settings, Tailscale } from "./contract"
import { Tsnet } from "./tsnet"

export const main: Plugin.MainSetup = async (ctx) => {
  const { helperPath } = ctx.options
  const settings = ctx.storage.store("settings", {
    schema: Settings,
    initial: { hostname: "opencode", active: false, serve: false },
  })
  let publish = () => {}
  const runtime = ManagedRuntime.make(Tsnet.layer({
    binary: typeof helperPath === "string" && isAbsolute(helperPath) ? helperPath : undefined,
    directory: join(app.getPath("userData"), "opencode-tsnet"),
    settings: () => settings.value,
    save: (next) => settings.set(next),
    endpoint: () => ctx.serverEndpoints.get("sidecar"),
    openExternal: (url) => shell.openExternal(url),
    publish: () => publish(),
  }))
  ctx.onCleanup(() => {
    publish = () => {}
    return runtime.dispose()
  })
  const node = await runtime.runPromise(Tsnet, { signal: ctx.signal })
  const provider = ctx.provide(Tailscale, {
    state: node.snapshot,
    signIn: () => runtime.runPromise(node.signIn),
    openLogin: () => runtime.runPromise(node.openLogin),
    signOut: () => runtime.runPromise(node.signOut),
    setServe: (enabled) => runtime.runPromise(node.setServe(enabled)),
    setHostname: (hostname) => runtime.runPromise(node.setHostname(hostname)),
    pairingLink: () => runtime.runPromise(Effect.tryPromise({
      try: async (signal) => {
        const { address } = node.snapshot()
        if (!address) throw new Error("Start serving over Tailscale first.")
        const pairing = await ctx.client.server.pair({ signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) })
        if (node.snapshot().address !== address) throw new Error("The tailnet address changed. Try again.")
        return new URL("/auth/connect/" + encodeURIComponent(pairing.code), address).href
      },
      catch: () => new Error("Could not create an OpenCode pairing link. Check that Tailscale is serving and try again."),
    })),
  })
  publish = () => provider.changed()
  runtime.runFork(node.watch)
}
