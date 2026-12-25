import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { isAbsolute, join } from "node:path"
import { Plugin } from "@opencode/plugin/effect"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { serveControl } from "./control-server"
import { checkAuth, issuePairing, localTarget, PairingError } from "./endpoint"
import { nodeDirectory, registration } from "./local-service"
import { Settings, type Command, type Reply } from "./protocol"
import { Tsnet } from "./tsnet"

export default Plugin.define({
  id: "opencode-tsnet",
  effect: (ctx) => Effect.gen(function* () {
    if (process.platform !== "darwin" && process.platform !== "linux") return
    if (ctx.location.workspaceID || ctx.location.directory !== process.cwd()) return
    const service = yield* registration()
    if (!service || service.pid !== process.pid) return
    const target = localTarget(service.url, service.password, service.pid)
    if (!target) {
      yield* Effect.logWarning("opencode-tsnet requires an authenticated OpenCode service reachable over loopback")
      return
    }

    const { nodePath, stateDir } = ctx.options
    if (stateDir !== undefined && (typeof stateDir !== "string" || !isAbsolute(stateDir))) {
      yield* Effect.logWarning("opencode-tsnet stateDir must be an absolute path")
      return
    }
    let preferences = Option.getOrElse(
      Schema.decodeUnknownOption(Settings)(yield* ctx.storage.get("settings")),
      () => ({ hostname: "opencode", active: false, serve: false }),
    )
    const layer = Tsnet.layer({
      binary: nodePath === undefined ? join(import.meta.dirname, "opencode-tsnet-node")
        : typeof nodePath === "string" && isAbsolute(nodePath) ? nodePath : undefined,
      directory: stateDir ?? nodeDirectory(),
      target,
      settings: () => preferences,
      save: (next) => ctx.storage.set("settings", next).pipe(
        Effect.tap(() => Effect.sync(() => { preferences = next })),
      ),
    })
    const node = Context.get(yield* Layer.build(layer), Tsnet)
    const status = Effect.sync(() => ({ _tag: "status" as const, view: node.snapshot() }))
    const handle = Effect.fn("Tsnet.handle")(function* (command: typeof Command.Type) {
      switch (command._tag) {
        case "status": return yield* status
        case "refresh": return yield* node.refresh.pipe(Effect.andThen(status))
        case "ping": return { _tag: "ping", result: yield* node.ping(command.ip) } satisfies typeof Reply.Type
        case "openLogin": {
          const url = yield* node.loginURL
          yield* Effect.tryPromise({
            try: () => promisify(execFile)(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url], { timeout: 5000 }),
            catch: () => new PairingError({ message: "Could not open the Tailscale sign-in page." }),
          })
          return yield* status
        }
        case "signIn": return yield* node.signIn.pipe(Effect.andThen(status))
        case "cancelSignIn": return yield* node.cancelSignIn.pipe(Effect.andThen(status))
        case "signOut": return yield* node.signOut.pipe(Effect.andThen(status))
        case "serve": return yield* node.setServe(command.enabled).pipe(Effect.andThen(status))
        case "hostname": return yield* node.setHostname(command.hostname).pipe(Effect.andThen(status))
        case "loginURL": return { _tag: "loginURL", url: yield* node.loginURL } satisfies typeof Reply.Type
        case "pair": {
          const serving = () => command.address !== "" && node.snapshot().address === command.address
          if (!serving() || !(yield* checkAuth(target))) {
            return yield* new PairingError({ message: "The tailnet address is unavailable." })
          }
          const pairing = yield* issuePairing(target)
          if (!serving()) return yield* new PairingError({ message: "The tailnet address changed. Try again." })
          return { _tag: "pair", pairing } satisfies typeof Reply.Type
        }
      }
    })
    yield* serveControl(service.id, handle)
    yield* Effect.forkScoped(node.watch)
  }).pipe(Effect.catch((error) => Effect.logWarning("opencode-tsnet could not start local control", { message: error.message }))),
})
