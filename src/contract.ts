import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { Pairing, View } from "./protocol"

export { View } from "./protocol"

export const Tailscale = Ipc.define({
  id: "opencode-tsnet.control.v4",
  state: Schema.NullOr(View),
  methods: {
    signIn: {},
    cancelSignIn: {},
    openLogin: {},
    signOut: {},
    setServe: { input: Schema.Boolean },
    setHostname: { input: Schema.String },
    pair: {
      input: Schema.String,
      output: Pairing,
    },
  },
})
