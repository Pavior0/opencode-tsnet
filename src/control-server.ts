import { symlink, rename } from "node:fs/promises"
import { join } from "node:path"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { Effect, FiberSet, Schema } from "effect"
import { ControlError, privateDirectory, socketLocation, stateRoot } from "./local-service"
import { Command, type Reply } from "./protocol"

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Command))
const badRequest = () => new ControlError({ message: "Invalid Tailscale control request." })

const read = (request: IncomingMessage) => Effect.callback<string, ControlError>((resume) => {
  let body = ""
  const data = (chunk: string) => {
    body += chunk
    if (body.length <= 2_048) return
    request.pause()
    resume(Effect.fail(badRequest()))
  }
  const end = () => resume(Effect.succeed(body))
  const error = () => resume(Effect.fail(badRequest()))
  request.setEncoding("utf8").on("data", data).once("end", end).once("error", error)
  return Effect.sync(() => {
    request.off("data", data).off("end", end).off("error", error)
  })
}).pipe(Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail(badRequest()) }))

const disconnected = (response: ServerResponse) => Effect.callback<never>((resume) => {
  const close = () => resume(Effect.interrupt)
  if (response.destroyed) return close()
  response.once("close", close)
  return Effect.sync(() => { response.off("close", close) })
})

export const serveControl = Effect.fn("Tsnet.serveControl")(function* (
  id: string,
  handle: (command: typeof Command.Type) => Effect.Effect<typeof Reply.Type, { readonly message: string }>,
) {
  const { directory, path } = socketLocation(id)
  yield* privateDirectory(directory)
  const run = yield* FiberSet.makeRuntime()
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => createServer({ headersTimeout: 5_000, requestTimeout: 5_000 }, (request, response) => {
      response.setHeader("connection", "close")
      response.setHeader("content-type", "application/json")
      if (request.method !== "POST" || request.url !== "/control" || request.headers["content-type"] !== "application/json") {
        response.writeHead(404).end()
        return
      }
      const operation = read(request).pipe(
        Effect.flatMap((raw) => decode(raw).pipe(Effect.mapError(badRequest))),
        Effect.flatMap((command) => command._tag === "pair"
          ? Effect.raceFirst(handle(command), disconnected(response))
          : handle(command)),
        Effect.catch((cause) => Effect.succeed({ _tag: "error" as const, message: cause.message })),
        Effect.tap((reply) => Effect.sync(() => { response.end(JSON.stringify(reply)) })),
      )
      run(operation)
    })),
    (server) => Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void))
      server.closeAllConnections()
    }),
  )
  yield* Effect.callback<void, ControlError>((resume) => {
    server.once("error", () => resume(Effect.fail(new ControlError({ message: "Could not listen on the local Tailscale control socket." }))))
    server.listen(path, () => resume(Effect.void))
  })
  const desktop = join(stateRoot(), "opencode-tsnet")
  yield* privateDirectory(desktop)
  const link = join(desktop, "desktop.sock")
  yield* Effect.tryPromise(async () => {
    const temp = link + "." + crypto.randomUUID()
    await symlink(path, temp)
    await rename(temp, link)
  }).pipe(Effect.catch(() => Effect.logWarning("Could not publish the local Tailscale desktop socket.")))
})
