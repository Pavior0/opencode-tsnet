import { usePlugin, type TokenValue } from "@opencode/plugin/gui"
import { Clock, Effect } from "effect"
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { encode } from "uqr"
import type { Tailscale } from "./contract"

type Client = TokenValue<typeof Tailscale>
type Code = Awaited<ReturnType<Client["pair"]>>
type State =
  | { phase: "loading"; previous?: Code }
  | { phase: "ready"; code: Code }
  | { phase: "failed" }
  | { phase: "unavailable" }

export function PairingDialog(props: { client: Client; address: string; close: () => void }) {
  const { ui, system, toast } = usePlugin()
  const [state, setState] = createSignal<State>({ phase: "loading" })
  const [now, setNow] = createSignal(Date.now())
  const [copying, setCopying] = createSignal(false)
  const [copyError, setCopyError] = createSignal(false)
  let request: AbortController | undefined

  const connected = () => props.client.state()?.address === props.address
  const code = createMemo(() => {
    const current = state()
    return current.phase === "ready" ? current.code : current.phase === "loading" ? current.previous : undefined
  })
  const remaining = () => Math.max(0, Math.ceil(((code()?.expiresAt ?? 0) - now()) / 1_000))
  const qr = createMemo(() => {
    const value = code()
    if (!value) return
    const { data } = encode(JSON.stringify({ code: value.code, urls: [props.address] }), { border: 4, ecc: "M" })
    return {
      size: data.length,
      path: data.flatMap((row, y) => row.flatMap((dark, x) => dark ? ["M" + x + " " + y + "h1v1h-1z"] : [])).join(""),
    }
  })

  const refresh = () => {
    if (request || !connected() || state().phase === "unavailable") return
    const attempt = new AbortController()
    request = attempt
    setCopyError(false)
    setState({ phase: "loading", previous: code() })
    const load = Effect.gen(function* () {
      const next = yield* Effect.tryPromise((signal) => props.client.pair(props.address, { signal }))
      if (!connected()) return
      const time = yield* Clock.currentTimeMillis
      if (next.expiresAt <= time) {
        setState({ phase: "failed" })
        return
      }
      setNow(time)
      setState({ phase: "ready", code: next })
    }).pipe(
      Effect.catch(() => Effect.sync(() => { if (connected()) setState({ phase: "failed" }) })),
      Effect.ensuring(Effect.sync(() => { request = undefined })),
    )
    Effect.runFork(load, { signal: attempt.signal })
  }

  const copy = () => {
    const value = code()
    if (!connected() || !value || value.expiresAt <= Date.now() || copying()) return
    setCopying(true)
    setCopyError(false)
    Effect.tryPromise(() => system.copy(new URL("/auth/connect/" + encodeURIComponent(value.code), props.address).href)).pipe(
      Effect.match({
        onSuccess: () => toast.show({ title: "Pairing link copied" }),
        onFailure: () => setCopyError(true),
      }),
      Effect.ensuring(Effect.sync(() => { setCopying(false) })),
      Effect.runFork,
    )
  }

  createEffect(() => {
    if (connected()) return
    request?.abort()
    setCopyError(false)
    setState({ phase: "unavailable" })
  })

  onMount(() => {
    void refresh()
    const tick = setInterval(() => {
      setNow(Date.now())
      if (state().phase === "ready" && remaining() === 0) void refresh()
    }, 1_000)
    onCleanup(() => clearInterval(tick))
  })
  onCleanup(() => request?.abort())

  const visible = () => connected() && remaining() > 0 && qr()
  const message = () => state().phase === "unavailable"
    ? "The Tailscale address is no longer available. Close this dialog and check Serve over Tailscale."
    : state().phase === "failed"
      ? "Couldn’t generate a pairing code."
      : "Generating pairing code…"

  return (
    <ui.Dialog
      title="Pair a device"
      description="On a device connected to your tailnet, open OpenCode’s scanner and scan this code."
      footer={
        <Show when={state().phase !== "unavailable"} fallback={<ui.Button onClick={props.close}>Close</ui.Button>}>
          <ui.Button variant="ghost" busy={state().phase === "loading"} onClick={() => void refresh()}>
            {state().phase === "failed" ? "Try again" : "Refresh code"}
          </ui.Button>
          <ui.Button disabled={!visible()} busy={copying()} onClick={() => void copy()}>Copy link</ui.Button>
        </Show>
      }
    >
      <div
        class="mx-auto grid aspect-square place-items-center rounded-md bg-v2-background-bg-layer-01"
        style={{ "inline-size": "min(100%, 20rem)", "grid-template-columns": "minmax(0, 1fr)" }}
      >
        <Show when={visible()} fallback={
          <div class="flex flex-col items-center gap-2 p-4 text-center" role="status">
            <Show when={state().phase === "loading"}><ui.Loader size="large" /></Show>
            {message()}
          </div>
        }>
          {(symbol) => (
            <svg
              class="block w-full rounded-md"
              viewBox={"0 0 " + symbol().size + " " + symbol().size}
              role="img"
              aria-label="OpenCode pairing QR code"
              shape-rendering="crispEdges"
            >
              <rect width={symbol().size} height={symbol().size} fill="white" />
              <path d={symbol().path} fill="black" />
            </svg>
          )}
        </Show>
      </div>
      <p class="mt-3 text-center tabular-nums text-v2-text-text-muted" style={{ "min-block-size": "1lh" }} role="timer" aria-live="off">
        <Show when={visible()}>
          Expires in {Math.floor(remaining() / 60)}:{String(remaining() % 60).padStart(2, "0")}
        </Show>
      </p>
      <Show when={copyError()}><p role="alert" class="text-text-danger-base">Couldn’t copy the link. Try again.</p></Show>
    </ui.Dialog>
  )
}
