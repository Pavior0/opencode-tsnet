import { Clock, Context, Data, Effect, Layer, Schedule, ScopedRef, Semaphore } from "effect"
import { safeLoginURL, type Settings, type View } from "./protocol"
import { checkAuth, type LocalTarget } from "./endpoint"
import { startHelper, type Helper, type HelperError, type NodeStatus } from "./helper"
import { hostnameHint, preferredHostname } from "./hostname"

const port = 41680
type Preferences = typeof Settings.Type
type Snapshot = typeof View.Type
type Failure = TsnetError | HelperError

export class TsnetError extends Data.TaggedError("TsnetError")<{ readonly message: string }> {}

interface Options {
  readonly binary?: string
  readonly directory: string
  readonly settings: () => Preferences
  readonly save: (next: Preferences) => Effect.Effect<void>
  readonly target: LocalTarget
}

interface Service {
  readonly snapshot: () => Snapshot
  readonly watch: Effect.Effect<void>
  readonly signIn: Effect.Effect<void, Failure>
  readonly loginURL: Effect.Effect<string, Failure>
  readonly signOut: Effect.Effect<void, Failure>
  readonly setServe: (enabled: boolean) => Effect.Effect<void, Failure>
  readonly setHostname: (input: string) => Effect.Effect<void, Failure>
}

export class Tsnet extends Context.Service<Tsnet, Service>()("opencode-tsnet/Tsnet") {
  static layer(options: Options) {
    return Layer.effect(Tsnet, make(options))
  }
}

function tailnetAddress(status: NodeStatus) {
  const host = status.dnsName || (status.ip?.includes(":") ? "[" + status.ip + "]" : status.ip)
  return host ? "http://" + host + ":" + port : undefined
}

const make = Effect.fn("Tsnet.make")(function* (options: Options) {
  const lock = yield* Semaphore.make(1)
  const helperRef = yield* ScopedRef.make<Helper | undefined>(() => undefined)
  let status: NodeStatus | undefined
  let address = ""
  let error = ""
  let retryAt = 0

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
      canOpenLogin: status?.state === "NeedsLogin" && !!safeLoginURL(status.authUrl),
      account: status?.account ?? "",
      tags: status?.tags ?? [],
      address,
      error,
    }
  }

  const save = (patch: Partial<Preferences>) => Effect.suspend(() => options.save({ ...options.settings(), ...patch }))

  const getHelper = Effect.gen(function* () {
    const current = yield* ScopedRef.get(helperRef)
    if (current) return current
    const binary = options.binary
    if (!binary) return yield* new TsnetError({ message: "Set an absolute helperPath in the plugin options." })
    yield* ScopedRef.set(helperRef, startHelper(binary, options.directory, options.settings().hostname))
    const started = yield* ScopedRef.get(helperRef)
    if (!started) return yield* new TsnetError({ message: "The Tailscale helper is not running." })
    return started
  })

  const stopHelper = Effect.gen(function* () {
    yield* ScopedRef.set(helperRef, Effect.succeed(undefined))
    status = undefined
    address = ""
  })

  const stopForward = Effect.gen(function* () {
    const helper = yield* ScopedRef.get(helperRef)
    if (address && helper) {
      yield* helper.serve("").pipe(Effect.tapError(() => stopHelper))
    }
    address = ""
  })

  const reconcile = Effect.gen(function* () {
    error = ""
    const { active, serve } = options.settings()
    if (!active) return
    const helper = yield* getHelper
    status = yield* helper.status
    if (!serve || status.state !== "Running") return yield* stopForward
    const readyAddress = tailnetAddress(status)
    if (!readyAddress) return yield* stopForward
    if (!(yield* checkAuth(options.target))) {
      yield* stopForward
      error = "Waiting for an authenticated local OpenCode server. Nothing is being shared."
      return
    }
    yield* helper.serve(options.target.hostPort)
    address = readyAddress
  }).pipe(
    Effect.catch((cause) => Effect.gen(function* () {
      yield* stopHelper
      retryAt = (yield* Clock.currentTimeMillis) + 8_000
      error = cause.message
    })),
  )

  const watch = lock.withPermitsIfAvailable(1)(Effect.gen(function* () {
    if (options.binary && (yield* Clock.currentTimeMillis) >= retryAt) {
      yield* reconcile
    }
  })).pipe(Effect.repeat({ schedule: Schedule.spaced("2 seconds") }), Effect.asVoid)

  const signIn = Effect.gen(function* () {
    if (!options.binary) return yield* new TsnetError({ message: "Set an absolute helperPath in the plugin options." })
    yield* save({ active: true })
    yield* reconcile
  })

  const loginURL = Effect.gen(function* () {
    const url = status?.state === "NeedsLogin" ? safeLoginURL(status.authUrl) : undefined
    if (!url) return yield* new TsnetError({ message: "The Tailscale sign-in link is not ready yet." })
    return url
  })

  const signOut = Effect.gen(function* () {
    if (!options.settings().active) return
    yield* save({ serve: false })
    yield* stopForward
    yield* (yield* getHelper).logout.pipe(Effect.ensuring(stopHelper))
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

  return {
    snapshot,
    watch,
    signIn: lock.withPermit(signIn),
    loginURL: lock.withPermit(loginURL),
    signOut: lock.withPermit(signOut),
    setServe: (enabled) => lock.withPermit(setServe(enabled)),
    setHostname: (input) => lock.withPermit(setHostname(input)),
  } satisfies Service
})
