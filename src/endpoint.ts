import type { ServerEndpoint } from "@opencode/plugin/gui/main"

export function localTarget(endpoint?: ServerEndpoint) {
  if (!endpoint?.sameMachine || !endpoint.headers.authorization) return
  const url = URL.parse(endpoint.url)
  if (!url || url.protocol !== "http:" || !url.port || url.pathname !== "/" || url.search || url.hash) return
  const host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname
  if (host !== "127.0.0.1" && host !== "[::1]") return
  const target = host + ":" + url.port
  return { target, authorization: endpoint.headers.authorization }
}

export async function checkAuth(target: NonNullable<ReturnType<typeof localTarget>>, signal: AbortSignal) {
  const url = "http://" + target.target + "/api/info"
  const request = async (headers?: Record<string, string>) => {
    const response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
    })
    await response.body?.cancel()
    return response.status
  }
  try {
    return (await request()) === 401 && (await request({ authorization: target.authorization })) === 200
  } catch {
    return false
  }
}
