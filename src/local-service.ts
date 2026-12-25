import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { Data, Effect, Option, Schema } from "effect"

export class ControlError extends Data.TaggedError("ControlError")<{ readonly message: string }> {}

const Registration = Schema.Struct({ id: Schema.String, pid: Schema.Int, url: Schema.String, password: Schema.String })
export type Registration = typeof Registration.Type
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Registration))

export function stateRoot() {
  const xdg = process.env.XDG_STATE_HOME
  return xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state")
}

export function nodeDirectory() {
  return join(stateRoot(), "opencode-tsnet", "node")
}

export function registrationPath() {
  return join(stateRoot(), "opencode", "service.json")
}

export const registration = Effect.fn("Tsnet.registration")(function* () {
  const path = registrationPath()
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise(() => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)),
    (file) => Effect.gen(function* () {
      const stat = yield* Effect.tryPromise(() => file.stat())
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 16_384) return
      const text = yield* Effect.tryPromise(() => file.readFile("utf8"))
      return yield* decode(text)
    }),
    (file) => Effect.tryPromise(() => file.close()).pipe(Effect.ignore),
  ).pipe(Effect.option, Effect.map((result) => Option.getOrUndefined(result)))
})

export function socketLocation(id: string) {
  const name = createHash("sha256").update(registrationPath()).update("\0").update(id).digest("hex").slice(0, 24) + ".sock"
  const directory = join(stateRoot(), "opencode-tsnet")
  const fallback = "/tmp/opencode-tsnet-" + process.getuid?.()
  const root = Buffer.byteLength(join(directory, name)) < 104 ? directory : fallback
  return { directory: root, path: join(root, name) }
}

export const privateDirectory = Effect.fn("Tsnet.privateDirectory")(function* (directory: string) {
  yield* Effect.tryPromise(() => mkdir(directory, { recursive: true, mode: 0o700 }))
  const stat = yield* Effect.tryPromise(() => lstat(directory))
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    return yield* new ControlError({ message: "Tailscale control directory must be private to this user." })
  }
}, Effect.mapError(() => new ControlError({ message: "Could not open a private Tailscale control directory." })))
