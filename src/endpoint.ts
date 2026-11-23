import { Clock, Data, Effect, Schema } from "effect"

export interface LocalTarget {
  readonly hostPort: string
  readonly authorization: string
  readonly pid: number
}

export function loopbackHostPort(value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== "http:" || !url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return
  switch (url.hostname) {
    case "0.0.0.0":
    case "localhost":
    case "127.0.0.1":
      return "127.0.0.1:" + url.port
    case "[::]":
    case "[::1]":
      return "[::1]:" + url.port
  }
}

export function localTarget(url: string, password: string, pid: number): LocalTarget | undefined {
  const hostPort = loopbackHostPort(url)
  if (!hostPort || !password) return
  return { hostPort, authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64"), pid }
}

const info = Schema.decodeUnknownEffect(Schema.Struct({ pid: Schema.Int }))
const pairing = Schema.decodeUnknownEffect(Schema.Struct({ code: Schema.String, expires_in: Schema.Int }))

const request = (target: LocalTarget, path: string, authenticated: boolean, method = "GET") =>
  Effect.tryPromise((signal) => {
    const init = {
      method, signal, redirect: "error",
      proxy: "",
      headers: authenticated ? { authorization: target.authorization } : undefined,
    } satisfies RequestInit & { proxy: string }
    return fetch("http://" + target.hostPort + path, init)
  })

export const checkAuth = Effect.fn("Tsnet.checkAuth")(function* (target: LocalTarget) {
  const anonymous = yield* request(target, "/api/info", false)
  yield* Effect.tryPromise(() => Promise.resolve(anonymous.body?.cancel()))
  if (anonymous.status !== 401) return false
  const authenticated = yield* request(target, "/api/info", true)
  if (!authenticated.ok) {
    yield* Effect.tryPromise(() => Promise.resolve(authenticated.body?.cancel()))
    return false
  }
  const identity = yield* Effect.flatMap(Effect.tryPromise(() => authenticated.json()), info)
  return identity.pid === target.pid
}, Effect.timeout("3 seconds"), Effect.orElseSucceed(() => false))

export const activateLocalPlugin = Effect.fn("Tsnet.activateLocalPlugin")(function* (target: LocalTarget) {
  if (!(yield* checkAuth(target))) return
  const response = yield* request(target, "/api/plugin", true)
  yield* Effect.tryPromise(() => Promise.resolve(response.body?.cancel()))
}, Effect.timeout("4 seconds"), (effect) => Effect.ignore(effect))

export class PairingError extends Data.TaggedError("PairingError")<{ readonly message: string }> {}

export const issuePairing = Effect.fn("Tsnet.issuePairing")(function* (target: LocalTarget) {
  const start = yield* Clock.currentTimeMillis
  const response = yield* request(target, "/api/pair", true, "POST")
  if (!response.ok) {
    yield* Effect.tryPromise(() => Promise.resolve(response.body?.cancel()))
    return yield* new PairingError({ message: "Could not create a pairing code." })
  }
  const result = yield* Effect.flatMap(Effect.tryPromise(() => response.json()), pairing)
  return { code: result.code, expiresAt: start + result.expires_in * 1_000 }
}, Effect.timeout("5 seconds"), Effect.mapError(() => new PairingError({ message: "Could not create a pairing code." })))
