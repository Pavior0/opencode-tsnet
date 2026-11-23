import { Schema } from "effect"

export const Settings = Schema.Struct({
  hostname: Schema.String,
  active: Schema.Boolean,
  serve: Schema.Boolean,
})

export const View = Schema.Struct({
  hostname: Schema.String,
  serve: Schema.Boolean,
  configured: Schema.Boolean,
  phase: Schema.Literals(["signed-out", "starting", "sign-in", "approval", "signed-in"]),
  canOpenLogin: Schema.Boolean,
  account: Schema.String,
  tags: Schema.Array(Schema.String),
  address: Schema.String,
  error: Schema.String,
})

export const Pairing = Schema.Struct({ code: Schema.String, expiresAt: Schema.Number })

export const Command = Schema.TaggedUnion({
  status: {},
  signIn: {},
  cancelSignIn: {},
  loginURL: {},
  signOut: {},
  serve: { enabled: Schema.Boolean },
  hostname: { hostname: Schema.String },
  pair: { address: Schema.String },
})

export const Reply = Schema.TaggedUnion({
  status: { view: View },
  loginURL: { url: Schema.String },
  pair: { pairing: Pairing },
  error: { message: Schema.String },
})

export function safeLoginURL(value?: string) {
  const url = URL.parse(value ?? "")
  if (url?.origin === "https://login.tailscale.com" && !url.username && !url.password) return url.href
}
