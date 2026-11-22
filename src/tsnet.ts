import { constants } from "node:fs"
import { access } from "node:fs/promises"
import { Clock, Context, Data, Effect, Layer, Schedule, ScopedRef, Semaphore } from "effect"
import type { ServerEndpoint } from "@opencode/plugin/gui/main"
import type { Settings, View } from "./contract"
import { checkAuth, localTarget } from "./endpoint"
import { startHelper, type NodeStatus } from "./helper"
import { hostnameHint, preferredHostname } from "./hostname"

const port = 41680
type Preferences = typeof Settings.Type
type Snapshot = typeof View.Type
type Helper = ReturnType<typeof startHelper>
type Command = Parameters<Helper["send"]>[0]

export class TsnetError extends Data.TaggedError("TsnetError")<{ readonly message: string }> {}

interface Options {
  readonly binary?: string
  readonly directory: string
  readonly settings: () => Preferences
  readonly save: (next: Preferences) => void
  readonly endpoint: () => ServerEndpoint | undefined
  readonly openExternal: (url: string) => Promise<void>
  readonly publish: () => void
}

interface Service {
  readonly snapshot: () => Snapshot
  readonly watch: Effect.Effect<void>
  readonly signIn: Effect.Effect<void, TsnetError>
  readonly openLogin: Effect.Effect<void, TsnetError>
  readonly signOut: Effect.Effect<void, TsnetError>
  readonly setServe: (enabled: boolean) => Effect.Effect<void, TsnetError>
  readonly setHostname: (input: string) => Effect.Effect<void, TsnetError>
}

export class Tsnet extends Context.Service<Tsnet, Service>()("opencode-tsnet/Tsnet") {
  static layer(options: Options) {
    return Layer.effect(Tsnet, make(options))
  }
}

function loginUrl(status?: NodeStatus) {
  const url = URL.parse(status?.authUrl ?? "")
  if (url?.origin === "https://login.tailscale.com" && !url.username && !url.password) return url.href
}

function tailnetAddress(status: NodeStatus) {
  const host = status.dnsName || (status.ip?.includes(":") ? "[" + status.ip + "]" : status.ip)
  return host ? "http://" + host + ":" + port : undefined
}

const command = (helper: Helper, input: Command) => Effect.tryPromise({
  try: () => helper.send(input),
  catch: (cause) => new TsnetError({ message: cause instanceof Error ? cause.message : "The Tailscale helper failed." }),
})

const make = Effect.fnUntraced(function* (options: Options) {
  const lock = yield* Semaphore.make(1)
  const process = yield* ScopedRef.make<Helper | undefined>(() => undefined)
  let status: NodeStatus | undefined
  let forwarding: { target: string; address: string } | undefined
  let error = ""
  let retryAt = 0
  let lastSnapshot = ""

  const snapshot = (): Snapshot => {
    const { active, hostname, serve } = options.settings()
    return {
      hostname, serve,
      configured: !!options.binary,
      phase: !active ? "signed-out"
        : status?.state === "Running" ? "signed-in"
        : status?.state === "NeedsMachineAuth" ? "approval"
        : status?.state === "NeedsLogin" ? "sign-in"
        : "starting",
      canOpenLogin: status?.state === "NeedsLogin" && !!loginUrl(status),
      account: status?.account ?? "",
      tags: status?.tags ?? [],
      address: forwarding?.address ?? "",
      error,
    }
  }

  const publish = Effect.sync(() => {
    const serialized = JSON.stringify(snapshot())
    if (serialized === lastSnapshot) return
    lastSnapshot = serialized
    options.publish()
  })

  const save = (patch: Partial<Preferences>) => Effect.try({
    try: () => options.save({ ...options.settings(), ...patch }),
    catch: () => new TsnetError({ message: "Could not save Tailscale settings." }),
  })

  const acquireHelper = Effect.gen(function* () {
    const binary = options.binary
    if (!binary) return yield* new TsnetError({ message: "Set an absolute helperPath in the plugin options." })
    yield* Effect.tryPromise({
      try: () => access(binary, constants.X_OK),
      catch: () => new TsnetError({ message: "The Tailscale helper is missing or is not executable. Check helperPath." }),
    })
    return yield* Effect.acquireRelease(
      Effect.try({
        try: () => startHelper(binary, options.directory, options.settings().hostname),
        catch: () => new TsnetError({ message: "Could not launch the Tailscale helper." }),
      }),
      (helper) => Effect.promise(() => helper.close()),
    )
  })

  const getHelper = Effect.gen(function* () {
    const current = yield* ScopedRef.get(process)
    if (current) return current
    yield* ScopedRef.set(process, acquireHelper)
    const started = yield* ScopedRef.get(process)
    if (!started) return yield* new TsnetError({ message: "The Tailscale helper is not running." })
    return started
  })

  const stopHelper = Effect.gen(function* () {
    yield* ScopedRef.set(process, Effect.succeed(undefined))
    status = undefined
    forwarding = undefined
  })

  const stopForward = Effect.gen(function* () {
    const helper = yield* ScopedRef.get(process)
    if (forwarding && helper) {
      yield* command(helper, { method: "serve", target: "" }).pipe(Effect.tapError(() => stopHelper))
    }
    forwarding = undefined
  })

  const reconcile = Effect.gen(function* () {
    error = ""
    const { active, serve } = options.settings()
    if (!active) return
    const target = serve ? localTarget(options.endpoint()) : undefined
    if (forwarding && forwarding.target !== target?.target) yield* stopForward
    const helper = yield* getHelper
    status = yield* command(helper, { method: "status" })
    if (!status) return yield* new TsnetError({ message: "The Tailscale helper did not return a status." })
    if (!serve || status.state !== "Running") return yield* stopForward
    const address = tailnetAddress(status)
    if (!address) return yield* stopForward
    if (!target || !(yield* Effect.promise((signal) => checkAuth(target, signal)))) {
      yield* stopForward
      error = "Waiting for an authenticated local OpenCode server. Nothing is being shared."
      return
    }
    const current = localTarget(options.endpoint())
    if (target.target !== current?.target || target.authorization !== current.authorization) return yield* stopForward
    yield* command(helper, { method: "serve", target: target.target })
    forwarding = { target: target.target, address }
  }).pipe(
    Effect.catch((cause) => Effect.gen(function* () {
      yield* stopHelper
      retryAt = (yield* Clock.currentTimeMillis) + 8_000
      error = cause.message
    })),
  )

  const watch = lock.withPermitsIfAvailable(1)(Effect.gen(function* () {
    if (options.binary && (yield* Clock.currentTimeMillis) >= retryAt) {
      yield* reconcile.pipe(Effect.ensuring(publish))
    }
  })).pipe(Effect.repeat({ schedule: Schedule.spaced("2 seconds") }), Effect.asVoid)

  const signIn = Effect.gen(function* () {
    if (!options.binary) return yield* new TsnetError({ message: "Set an absolute helperPath in the plugin options." })
    yield* save({ active: true })
    yield* reconcile
  })

  const openLogin = Effect.gen(function* () {
    const url = status?.state === "NeedsLogin" ? loginUrl(status) : undefined
    if (!url) return yield* new TsnetError({ message: "The Tailscale sign-in link is not ready yet." })
    yield* Effect.tryPromise({
      try: () => options.openExternal(url),
      catch: () => new TsnetError({ message: "Could not open the Tailscale sign-in page." }),
    })
  })

  const signOut = Effect.gen(function* () {
    if (!options.settings().active) return
    yield* save({ serve: false })
    yield* stopForward
    yield* command(yield* getHelper, { method: "logout" }).pipe(Effect.ensuring(stopHelper))
    yield* save({ active: false })
    error = ""
  })

  const setServe = Effect.fnUntraced(function* (enabled: boolean) {
    if (enabled && status?.state !== "Running") return yield* new TsnetError({ message: "Sign in to Tailscale first." })
    yield* save({ serve: enabled })
    if (enabled) yield* reconcile
    else {
      yield* stopForward
      error = ""
    }
  })

  const setHostname = Effect.fnUntraced(function* (input: string) {
    const hostname = preferredHostname(input)
    if (!hostname) return yield* new TsnetError({ message: hostnameHint })
    if (hostname === options.settings().hostname) return
    yield* save({ hostname })
    yield* stopHelper
    yield* reconcile
  })

  const serialized = <A>(effect: Effect.Effect<A, TsnetError>) => lock.withPermit(effect.pipe(Effect.ensuring(publish)))

  return {
    snapshot,
    watch,
    signIn: serialized(signIn),
    openLogin: serialized(openLogin),
    signOut: serialized(signOut),
    setServe: (enabled) => serialized(setServe(enabled)),
    setHostname: (input) => serialized(setHostname(input)),
  } satisfies Service
})
