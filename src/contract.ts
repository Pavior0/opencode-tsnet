import { Ipc } from "@opencode/plugin/gui"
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

export const Tailscale = Ipc.define({
  id: "opencode-tsnet.control",
  state: View,
  methods: {
    signIn: {},
    openLogin: {},
    signOut: {},
    setServe: { input: Schema.Boolean },
    setHostname: { input: Schema.String },
    pairingLink: { output: Schema.String },
  },
})
