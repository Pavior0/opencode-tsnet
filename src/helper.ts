import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { Data, Deferred, Effect, Schema } from "effect"

const NodeStatus = Schema.Struct({
  state: Schema.String,
  account: Schema.optionalKey(Schema.String),
  dnsName: Schema.optionalKey(Schema.String),
  ip: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  authUrl: Schema.optionalKey(Schema.String),
})

const decodeResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  status: Schema.optionalKey(NodeStatus),
  error: Schema.optionalKey(Schema.String),
})))

export type NodeStatus = typeof NodeStatus.Type
export class HelperError extends Data.TaggedError("HelperError")<{ readonly message: string }> {}

export interface Helper {
  readonly status: Effect.Effect<NodeStatus, HelperError>
  readonly serve: (target: string) => Effect.Effect<void, HelperError>
  readonly logout: Effect.Effect<void, HelperError>
}

type Command = { method: "status" | "logout" } | { method: "serve"; target: string }

export const startHelper = Effect.fn("TsnetHelper.start")(function* (binary: string, directory: string, hostname: string) {
  const closed = yield* Deferred.make<void>()
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () => spawn(binary, ["--state-dir", directory, "--hostname", hostname], {
        env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TS_|TSNET_)/.test(name))),
        stdio: ["pipe", "pipe", "ignore"],
      }),
      catch: () => new HelperError({ message: "Could not launch the Tailscale helper." }),
    }),
    (child) => Effect.sync(() => { child.stdin.end() }).pipe(
      Effect.andThen(Deferred.await(closed)),
      Effect.timeoutOrElse({
        duration: "1500 millis",
        orElse: () => Effect.sync(() => { child.kill("SIGKILL") }).pipe(
          Effect.andThen(Deferred.await(closed)),
          Effect.timeoutOption("500 millis"),
          Effect.asVoid,
        ),
      }),
    ),
  )

  const lines = createInterface({ input: child.stdout })
  let pending: ((reply: Effect.Effect<string, HelperError>) => void) | undefined
  let unavailable: HelperError | undefined

  const complete = (reply: Effect.Effect<string, HelperError>) => {
    const resume = pending
    pending = undefined
    resume?.(reply)
  }
  const fail = (message: string) => {
    unavailable ??= new HelperError({ message })
    complete(Effect.fail(unavailable))
  }

  child.once("close", () => {
    fail("The Tailscale helper stopped.")
    lines.close()
    Deferred.doneUnsafe(closed, Effect.void)
  })
  child.on("error", () => fail("Could not launch the Tailscale helper. Check the executable path and permissions."))
  child.stdin.on("error", () => fail("Could not write to the Tailscale helper."))
  lines.on("error", () => fail("Could not read from the Tailscale helper."))
  lines.on("line", (line) => complete(Effect.succeed(line)))

  const send = Effect.fn("TsnetHelper.send")(function* (command: Command) {
    const line = yield* Effect.callback<string, HelperError>((resume) => {
      if (unavailable) return resume(Effect.fail(unavailable))
      if (pending) return resume(Effect.fail(new HelperError({ message: "A Tailscale helper command is already running." })))
      pending = resume
      child.stdin.write(JSON.stringify(command) + "\n")

      // Responses have no IDs; a cancelled request makes this pipe unsafe to reuse.
      return Effect.sync(() => {
        pending = undefined
        fail("The Tailscale helper request was cancelled.")
        child.kill("SIGKILL")
      })
    }).pipe(Effect.timeoutOrElse({
      duration: "7 seconds",
      orElse: () => Effect.fail(new HelperError({ message: "The Tailscale helper did not respond." })),
    }))
    const response = yield* decodeResponse(line).pipe(
      Effect.mapError(() => new HelperError({ message: "The Tailscale helper returned an invalid response." })),
    )
    if (response.error) return yield* new HelperError({ message: response.error })
    return response
  })

  return {
    status: Effect.gen(function* () {
      const { status } = yield* send({ method: "status" })
      if (!status) return yield* new HelperError({ message: "The Tailscale helper did not return a status." })
      return status
    }),
    serve: (target) => send({ method: "serve", target }).pipe(Effect.asVoid),
    logout: send({ method: "logout" }).pipe(Effect.asVoid),
  } satisfies Helper
}, Effect.uninterruptible)
