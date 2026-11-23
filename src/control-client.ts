import { request } from "node:http"
import { lstat } from "node:fs/promises"
import { Effect, Schedule, Schema } from "effect"
import { activateLocalPlugin, localTarget } from "./endpoint"
import { ControlError, registration, socketLocation, type Registration } from "./local-service"
import { Command, Reply } from "./protocol"

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Reply))
const unavailable = () => new ControlError({ message: "Local Tailscale control is unavailable. Start the managed OpenCode service with opencode-tsnet installed." })

const localService = Effect.fn("Tsnet.localService")(function* (expectedURL?: string) {
  const service = yield* registration()
  if (!service || expectedURL !== undefined && !sameOrigin(expectedURL, service.url)) {
    return yield* unavailable()
  }
  return service
})

function sameOrigin(a: string, b: string) {
  const origin = URL.parse(a)?.origin
  return origin !== undefined && origin === URL.parse(b)?.origin
}

const send = Effect.fn("Tsnet.sendControl")(function* (service: Registration, command: typeof Command.Type) {
  const { directory, path } = socketLocation(service.id)
  const stat = yield* Effect.tryPromise(() => lstat(directory)).pipe(Effect.mapError(unavailable))
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return yield* unavailable()
  const text = yield* Effect.callback<string, ControlError>((resume) => {
    const call = request({ socketPath: path, method: "POST", path: "/control", headers: { "content-type": "application/json" } }, (response) => {
      response.setEncoding("utf8")
      let body = ""
      response.on("data", (chunk: string) => {
        if (body.length + chunk.length > 16_384) {
          call.destroy(unavailable())
          return
        }
        body += chunk
      })
      response.on("end", () => resume(Effect.succeed(body)))
      response.on("error", () => resume(Effect.fail(unavailable())))
      response.on("aborted", () => resume(Effect.fail(unavailable())))
    })
    call.on("error", () => resume(Effect.fail(unavailable())))
    call.end(JSON.stringify(command))
    return Effect.sync(() => { call.destroy() })
  }).pipe(Effect.timeoutOrElse({ duration: "12 seconds", orElse: () => Effect.fail(unavailable()) }))
  const reply = yield* decode(text).pipe(Effect.mapError(unavailable))
  if (reply._tag === "error") return yield* new ControlError({ message: reply.message })
  return reply
})

export const control = (command: typeof Command.Type, expectedURL?: string) =>
  localService(expectedURL).pipe(Effect.flatMap((service) => send(service, command)))

export const status = Effect.fn("Tsnet.status")(function* (expectedURL?: string) {
  const service = yield* localService(expectedURL)
  const get = send(service, { _tag: "status" })
  const reply = yield* get.pipe(Effect.catch((error) => Effect.gen(function* () {
    const url = URL.parse(service.url)
    const target = url && localTarget(url, service.password, service.pid)
    if (!target) return yield* error
    yield* activateLocalPlugin(target)
    return yield* get.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
  })))
  if (reply._tag !== "status") return yield* unavailable()
  return reply.view
})

export const login = (expectedURL?: string) => control({ _tag: "loginURL" }, expectedURL).pipe(Effect.flatMap((reply) =>
  reply._tag === "loginURL" ? Effect.succeed(reply.url) : Effect.fail(unavailable()),
))

export const pair = (address: string, expectedURL?: string) => control({ _tag: "pair", address }, expectedURL).pipe(Effect.flatMap((reply) =>
  reply._tag === "pair" ? Effect.succeed(reply.pairing) : Effect.fail(unavailable()),
))
