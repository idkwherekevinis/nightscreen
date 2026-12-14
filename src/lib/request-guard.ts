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
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host")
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
