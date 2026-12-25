import { Clock, Context, Data, Effect, Layer, Schedule, ScopedRef, Semaphore } from "effect"
import { safeLoginURL, type Settings, type View } from "./protocol"
import { checkAuth, type LocalTarget } from "./endpoint"
import { startNode, type NodeProcess, type NodeProcessError, type NodeStatus } from "./node-process"
import { hostnameHint, preferredHostname } from "./hostname"

const port = 41680
type Preferences = typeof Settings.Type
type Snapshot = typeof View.Type
type Failure = TsnetError | NodeProcessError

export class TsnetError extends Data.TaggedError("TsnetError")<{ readonly message: string }> {}

interface Options {
  readonly binary?: string
  readonly directory: string
  readonly settings: () => Preferences
  readonly save: (next: Preferences) => Effect.Effect<void>
  readonly target: LocalTarget
}

interface Service {
  readonly refresh: Effect.Effect<void>
  readonly snapshot: () => Snapshot
  readonly ping: (ip: string) => Effect.Effect<string, Failure>
  readonly watch: Effect.Effect<void>
  readonly signIn: Effect.Effect<void, Failure>
  readonly cancelSignIn: Effect.Effect<void>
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
  const processRef = yield* ScopedRef.make<NodeProcess | undefined>(() => undefined)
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
      peers: status?.peers,
      account: status?.account ?? "",
      tags: status?.tags ?? [],
      address,
      error,
    }
  }

  const save = (patch: Partial<Preferences>) => Effect.suspend(() => options.save({ ...options.settings(), ...patch }))

  const nodePathError = () => new TsnetError({ message: "Set nodePath to an absolute executable path, or omit it to use the bundled Tailscale node." })

  const getNode = Effect.gen(function* () {
    const current = yield* ScopedRef.get(processRef)
    if (current) return current
    const binary = options.binary
    if (!binary) return yield* nodePathError()
    yield* ScopedRef.set(processRef, startNode(binary, options.directory, options.settings().hostname))
    const started = yield* ScopedRef.get(processRef)
    if (!started) return yield* new TsnetError({ message: "The Tailscale node is not running." })
    return started
  })

  const stopNode = Effect.gen(function* () {
    yield* ScopedRef.set(processRef, Effect.succeed(undefined))
    status = undefined
    address = ""
  })

  const stopForward = Effect.gen(function* () {
    const node = yield* ScopedRef.get(processRef)
    if (address && node) {
      yield* node.serve("").pipe(Effect.timeout("1 second"), Effect.catch(() => stopNode))
    }
    address = ""
  })

  const reconcile = Effect.gen(function* () {
    const { active, serve } = options.settings()
    if (!active) return
    error = ""
    const node = yield* getNode
    status = yield* node.status
    if (!serve || status.state !== "Running") return yield* stopForward
    const readyAddress = tailnetAddress(status)
    if (!readyAddress) return yield* stopForward
    if (!(yield* checkAuth(options.target))) {
      yield* stopForward
      error = "Waiting for an authenticated local OpenCode server. Nothing is being shared."
      return
    }
    yield* node.serve(options.target.hostPort)
    address = readyAddress
  }).pipe(
    Effect.timeoutOrElse({ duration: "7 seconds", orElse: () => Effect.fail(new TsnetError({ message: "The Tailscale node did not become ready in time." })) }),
    Effect.catch((cause) => Effect.gen(function* () {
      yield* stopNode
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
    if (!options.binary) return yield* nodePathError()
    yield* save({ active: true })
    yield* reconcile
  })

  const loginURL = Effect.gen(function* () {
    const url = status?.state === "NeedsLogin" ? safeLoginURL(status.authUrl) : undefined
    if (!url) return yield* new TsnetError({ message: "The Tailscale sign-in link is not ready yet." })
    return url
  })

  const cancelSignIn = Effect.gen(function* () {
    yield* save({ active: false, serve: false })
    yield* stopNode
    error = ""
  })

  const signOut = Effect.gen(function* () {
    if (!options.settings().active) return
    yield* save({ active: false, serve: false })
    const node = yield* ScopedRef.get(processRef)
    const loggedOut = node ? yield* node.logout.pipe(Effect.timeout("2 seconds"), Effect.isSuccess) : false
    yield* stopNode
    error = loggedOut ? "" : "Tailscale was stopped locally, but sign-out could not be confirmed. Reconnect and retry, or remove this node in the Tailscale admin console."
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
    yield* stopNode
    yield* reconcile
  })

  return {
    snapshot,
    refresh: lock.withPermit(reconcile),
    ping: (ip) => lock.withPermit(Effect.gen(function* () {
      if (status?.state !== "Running") return yield* new TsnetError({ message: "Sign in to Tailscale first." })
      return yield* (yield* getNode).ping(ip)
    })),
    watch,
    signIn: lock.withPermit(signIn),
    cancelSignIn: lock.withPermit(cancelSignIn),
    loginURL: lock.withPermit(loginURL),
    signOut: lock.withPermit(signOut),
    setServe: (enabled) => lock.withPermit(setServe(enabled)),
    setHostname: (input) => lock.withPermit(setHostname(input)),
  } satisfies Service
})
