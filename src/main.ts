import { shell } from "electron"
import { Effect, Schedule, Semaphore } from "effect"
import type { Plugin } from "@opencode/plugin/gui/main"
import { Tailscale } from "./contract"
import { control, login, pair, status } from "./control-client"
import { ControlError } from "./local-service"
import { safeLoginURL, type Command, type View } from "./protocol"

export const main: Plugin.MainSetup = (ctx) => {
  let view: typeof View.Type | null = null
  const lock = Semaphore.makeUnsafe(1)
  const local = (): Effect.Effect<string, ControlError> => Effect.suspend(() => {
    const endpoint = ctx.serverEndpoints.get("sidecar")
    return endpoint?.sameMachine
      ? Effect.succeed(endpoint.url)
      : Effect.fail(new ControlError({ message: "The local OpenCode background service is not running." }))
  })
  const publish = (next: typeof View.Type | null) => {
    if (JSON.stringify(next) === JSON.stringify(view)) return
    view = next
    provider.changed()
  }
  const change = (command: typeof Command.Type) => Effect.runPromise(
    lock.withPermit(local().pipe(
      Effect.flatMap((url) => control(command, url)),
      Effect.tap((reply) => Effect.sync(() => { if (reply._tag === "status") publish(reply.view) })),
      Effect.asVoid,
    )),
    { signal: ctx.signal },
  )
  const provider = ctx.provide(Tailscale, {
    state: () => view,
    signIn: () => change({ _tag: "signIn" }),
    cancelSignIn: () => change({ _tag: "cancelSignIn" }),
    openLogin: () => Effect.runPromise(local().pipe(Effect.flatMap(login), Effect.flatMap((value) => {
      const url = safeLoginURL(value)
      if (!url) return Effect.fail(new ControlError({ message: "The Tailscale sign-in link is unavailable." }))
      return Effect.tryPromise({
        try: () => shell.openExternal(url),
        catch: () => new ControlError({ message: "Could not open the Tailscale sign-in page." }),
      })
    })), { signal: ctx.signal }),
    signOut: () => change({ _tag: "signOut" }),
    setServe: (enabled) => change({ _tag: "serve", enabled }),
    setHostname: (hostname) => change({ _tag: "hostname", hostname }),
    pair: (address, caller) => Effect.runPromise(local().pipe(Effect.flatMap((url) => pair(address, url))), {
      signal: AbortSignal.any([caller.signal, ctx.signal]),
    }),
  })
  lock.withPermitsIfAvailable(1)(local().pipe(
    Effect.flatMap(status),
    Effect.match({ onSuccess: publish, onFailure: () => publish(null) }),
  )).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second") }),
    (poll) => Effect.runFork(poll, { signal: ctx.signal }),
  )
}
