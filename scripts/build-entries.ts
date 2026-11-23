import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"

await Bun.build({
  entrypoints: ["src/server.ts", "src/tui.ts"],
  target: "bun",
  format: "esm",
  outdir: "dist",
  plugins: [createSolidTransformPlugin()],
  external: ["effect", "@opencode/plugin/effect", "@opencode/plugin/tui", "@opentui/solid", "solid-js"],
})
