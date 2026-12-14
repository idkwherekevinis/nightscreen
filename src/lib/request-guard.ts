/**
 * The control panel listens on the local network and its API can start
 * processes (mpv, Stremio). Browsers let any web page send a "simple" POST to
 * http://127.0.0.1:3847, so without these checks a page you visit could start,
 * stop or reconfigure TV mode behind your back.
 *
 * Allowed: the panel itself (same origin), and tools that send no Origin
 * header at all, such as curl from scripts/anime and scripts/mpv-play.sh.
 */
export function rejectCrossSite(request: Request): Response | null {
  const fetchSite = request.headers.get("sec-fetch-site")
  if (fetchSite === "cross-site" || fetchSite === "same-site") {
    return forbidden("Cross-site requests are not allowed")
  }

  const origin = request.headers.get("origin")
  if (origin && origin !== "null") {
    // Only Host: X-Forwarded-Host is whatever the client chose to send. The
    // proxy has already checked that Host names this machine.
    const host = request.headers.get("host")
    let originHost: string | null = null
    try {
      originHost = new URL(origin).host
    } catch {
      originHost = null
    }
    if (!host || originHost !== host) {
      return forbidden("Cross-site requests are not allowed")
    }
  } else if (origin === "null") {
    return forbidden("Cross-site requests are not allowed")
  }

  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "DELETE") {
    const contentType = request.headers.get("content-type") ?? ""
    // A JSON content type can't be sent cross-site without a CORS preflight,
    // which this server never approves.
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return Response.json(
        { error: "Send JSON with Content-Type: application/json" },
        { status: 415 },
      )
    }
  }

  return null
}

function forbidden(message: string): Response {
  return Response.json({ error: message }, { status: 403 })
}

/** JSON bodies this server accepts are tiny; anything bigger is refused. */
export const MAX_JSON_BYTES = 64 * 1024

type JsonBody = { ok: true; body: unknown } | { ok: false; response: Response }

/**
 * Read a JSON body of at most `limit` bytes without buffering more than that.
 * A body that isn't JSON reads as null, as request.json().catch() did.
 */
export async function readJsonBody(request: Request, limit = MAX_JSON_BYTES): Promise<JsonBody> {
  const tooLarge = (): JsonBody => ({
    ok: false,
    response: Response.json({ error: "Request body is too large" }, { status: 413 }),
  })
  const declared = Number(request.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > limit) return tooLarge()
  if (!request.body) return { ok: true, body: null }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => undefined)
      return tooLarge()
    }
    chunks.push(value)
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks))
  try {
    return { ok: true, body: JSON.parse(text) as unknown }
  } catch {
    return { ok: true, body: null }
  }
}
