import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { Schema } from "effect"

const NodeStatus = Schema.Struct({
  state: Schema.String,
  account: Schema.optionalKey(Schema.String),
  dnsName: Schema.optionalKey(Schema.String),
  ip: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  authUrl: Schema.optionalKey(Schema.String),
})

const Response = Schema.Struct({
  status: Schema.optionalKey(NodeStatus),
  error: Schema.optionalKey(Schema.String),
})

export type NodeStatus = typeof NodeStatus.Type

export function startHelper(binary: string, dir: string, hostname: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TS_|TSNET_)/.test(name)))
  const child = spawn(binary, ["--state-dir", dir, "--hostname", hostname], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
  })
  const lines = createInterface({ input: child.stdout })
  let pending: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined
  let usable = true

  const fail = (message: string) => {
    usable = false
    pending?.reject(new Error(message))
  }

  const closed = new Promise<void>((resolve) => {
    child.once("close", () => {
      fail("The Tailscale helper stopped.")
      lines.close()
      resolve()
    })
  })
  child.on("error", () => fail("Could not launch the Tailscale helper. Check the executable path and permissions."))
  child.stdin.on("error", () => fail("Could not write to the Tailscale helper."))
  lines.on("line", (line) => pending?.resolve(line))

  const close = async () => {
    usable = false
    child.stdin.end()
    const kill = setTimeout(() => child.kill("SIGKILL"), 1_500)
    try {
      await closed
    } finally {
      clearTimeout(kill)
    }
  }

  const decode = Schema.decodeUnknownSync(Response)
  async function send(command: { method: "status" | "logout" } | { method: "serve"; target: string }) {
    if (!usable) throw new Error("The Tailscale helper is not running.")
    if (pending) throw new Error("A Tailscale helper command is already running.")
    const timeout = setTimeout(() => {
      fail("The Tailscale helper did not respond.")
      child.kill("SIGKILL")
    }, 7_000)
    let line: string
    try {
      line = await new Promise<string>((resolve, reject) => {
        pending = { resolve, reject }
        child.stdin.write(JSON.stringify(command) + "\n")
      })
    } finally {
      clearTimeout(timeout)
      pending = undefined
    }
    let response: typeof Response.Type
    try {
      response = decode(JSON.parse(line))
    } catch {
      throw new Error("The Tailscale helper returned an invalid response.")
    }
    if (response.error) throw new Error(response.error)
    return response.status
  }

  return { send, close }
}
