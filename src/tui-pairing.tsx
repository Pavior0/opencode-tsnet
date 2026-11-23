/** @jsxImportSource @opentui/solid */
import { usePlugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, onCleanup, Show } from "solid-js"
import { pairingLink, pairingQR } from "./pairing-code"
import type { Pairing } from "./protocol"

export function TuiPairing(props: { address: string; pairing: typeof Pairing.Type }) {
  const ctx = usePlugin()
  const theme = () => ctx.theme.surface("dialog")
  const dimensions = useTerminalDimensions()
  const remaining = props.pairing.expiresAt - Date.now()
  const [expired, setExpired] = createSignal(remaining <= 0)
  if (remaining > 0) {
    const timeout = setTimeout(() => setExpired(true), remaining)
    onCleanup(() => clearTimeout(timeout))
  }

  const matrix = pairingQR(props.pairing.code, props.address)
  const width = matrix.length
  const height = Math.ceil(width / 2)
  const blocks = [" ", "▀", "▄", "█"]
  const qr = matrix.flatMap((line, row) => row % 2 === 0 ? [line
    .map((top, col) => blocks[Number(top) + 2 * Number(matrix[row + 1]?.[col] ?? false)]).join("")] : []).join("\n")
  const link = pairingLink(props.pairing.code, props.address)
  const bodyWidth = () => Math.min(dimensions().width - 2, 88) - 6
  const horizontal = () => bodyWidth() >= width + 30
  const visible = () => bodyWidth() >= width && dimensions().height >= height + 6

  return (
    <box paddingX={3} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme().text.base}>Pair a device</text>
        <text fg={theme().text.muted} onMouseUp={() => ctx.ui.dialog.clear()}>esc</text>
      </box>
      <Show when={!expired()} fallback={<text fg={theme().text.muted}>Code expired. Reopen Pair a device for a new code.</text>}>
        <scrollbox maxHeight={Math.max(1, dimensions().height - 5)} scrollbarOptions={{ visible: false }}>
          <box flexDirection={horizontal() ? "row" : "column-reverse"} gap={1} alignItems={horizontal() ? "flex-start" : "center"}>
            <box width={horizontal() ? 29 : "100%"} flexShrink={0} gap={1}>
              <text fg={theme().text.muted} wrapMode="word">
                {visible() ? "Scan with OpenCode on a device connected to your tailnet." : "Enlarge the terminal to show the QR code, or copy the link below."}
              </text>
              <text fg={theme().text.base} wrapMode="char"><a href={link}>{link}</a></text>
              <text fg={theme().text.muted}>The code and link work once.</text>
            </box>
            <Show when={visible()}>
              <text fg="#000000" bg="#ffffff" width={width} height={height} flexShrink={0} wrapMode="none" selectable={false}>{qr}</text>
            </Show>
          </box>
        </scrollbox>
      </Show>
    </box>
  )
}
