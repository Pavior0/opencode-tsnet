import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { Data, Deferred, Effect, Schema } from "effect"

import { Peers } from "./protocol"

const NodeStatus = Schema.Struct({
  peers: Schema.optionalKey(Peers),
  state: Schema.String,
  account: Schema.optionalKey(Schema.String),
  dnsName: Schema.optionalKey(Schema.String),
  ip: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  authUrl: Schema.optionalKey(Schema.String),
})

const decodeResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  ping: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(NodeStatus),
  error: Schema.optionalKey(Schema.String),
})))

export type NodeStatus = typeof NodeStatus.Type
export class NodeProcessError extends Data.TaggedError("NodeProcessError")<{ readonly message: string }> {}

export interface NodeProcess {
  readonly status: Effect.Effect<NodeStatus, NodeProcessError>
  readonly ping: (ip: string) => Effect.Effect<string, NodeProcessError>
  readonly serve: (target: string) => Effect.Effect<void, NodeProcessError>
  readonly logout: Effect.Effect<void, NodeProcessError>
}

type Command = { method: "status" | "logout" } | { method: "serve" | "ping"; target: string }

export const startNode = Effect.fn("TsnetNode.start")(function* (binary: string, directory: string, hostname: string) {
  const closed = yield* Deferred.make<void>()
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () => spawn(binary, ["--state-dir", directory, "--hostname", hostname], {
        env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TS_|TSNET_)/.test(name))),
        stdio: ["pipe", "pipe", "ignore"],
      }),
      catch: () => new NodeProcessError({ message: "Could not launch the Tailscale node." }),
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
  let pending: ((reply: Effect.Effect<string, NodeProcessError>) => void) | undefined
  let unavailable: NodeProcessError | undefined

  const complete = (reply: Effect.Effect<string, NodeProcessError>) => {
    const resume = pending
    pending = undefined
    resume?.(reply)
  }
  const fail = (message: string) => {
    unavailable ??= new NodeProcessError({ message })
    complete(Effect.fail(unavailable))
  }

  child.once("close", () => {
    fail("The Tailscale node stopped.")
    lines.close()
    Deferred.doneUnsafe(closed, Effect.void)
  })
  child.on("error", () => fail("Could not launch the Tailscale node. Check the executable path and permissions."))
  child.stdin.on("error", () => fail("Could not write to the Tailscale node."))
  lines.on("error", () => fail("Could not read from the Tailscale node."))
  lines.on("line", (line) => complete(Effect.succeed(line)))

  const send = Effect.fn("TsnetNode.send")(function* (command: Command) {
    const line = yield* Effect.callback<string, NodeProcessError>((resume) => {
      if (unavailable) return resume(Effect.fail(unavailable))
      if (pending) return resume(Effect.fail(new NodeProcessError({ message: "A Tailscale node command is already running." })))
      pending = resume
      child.stdin.write(JSON.stringify(command) + "\n")

      // Responses have no IDs; a cancelled request makes this pipe unsafe to reuse.
      return Effect.sync(() => {
        pending = undefined
        fail("The Tailscale node request was cancelled.")
        child.kill("SIGKILL")
      })
    }).pipe(Effect.timeoutOrElse({
      duration: "7 seconds",
      orElse: () => Effect.fail(new NodeProcessError({ message: "The Tailscale node did not respond." })),
    }))
    const response = yield* decodeResponse(line).pipe(
      Effect.mapError(() => new NodeProcessError({ message: "The Tailscale node returned an invalid response." })),
    )
    if (response.error) return yield* new NodeProcessError({ message: response.error })
    return response
  })

  return {
    status: Effect.gen(function* () {
      const { status } = yield* send({ method: "status" })
      if (!status) return yield* new NodeProcessError({ message: "The Tailscale node did not return a status." })
      return status
    }),
    ping: (target) => send({ method: "ping", target }).pipe(Effect.flatMap(({ ping }) =>
      ping ? Effect.succeed(ping) : Effect.fail(new NodeProcessError({ message: "No ping result." })),
    )),
    serve: (target) => send({ method: "serve", target }).pipe(Effect.asVoid),
    logout: send({ method: "logout" }).pipe(Effect.asVoid),
  } satisfies NodeProcess
}, Effect.uninterruptible)
