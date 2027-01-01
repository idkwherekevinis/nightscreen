import { NextResponse, type NextRequest } from "next/server"
import { ACCESS_COOKIE, TOKEN_HEADER, hasAccess, isLoopbackHostHeader } from "@/lib/access"
import { browserFileKeyMatches } from "@/lib/browser-playback"
import { hostedMethods, hostedPreflight, isLocalOnlyPath } from "@/lib/hosted-api"
import { isAllowedHost } from "@/lib/lan"
import { hostedOrigin, isLegacySetupRead, rejectNonLocal } from "@/lib/setup"

/** Reachable without the PIN: the PIN page itself and the files it needs.
 * Setup routes are not on this list: their localhost check reads the Host
 * header, which a device on the network can fake, so they need the PIN like
 * everything else whenever a PIN is required. A loopback Host on a loopback
 * bind still skips the PIN. */
const PUBLIC_PATH =
  /^\/(?:unlock(?:\/|$)|api\/unlock(?:\/|$)|_next\/static\/|_next\/image(?:\/|$)|favicon\.ico$|icon-[0-9]+\.png$|grain-(?:light|dark)\.png$|manifest\.webmanifest$)/

/**
 * Every request must name a host this machine answers to (stops DNS
 * rebinding, see lib/lan.ts). While this process listens beyond loopback,
 * every page and API also needs the PIN cookie (or the internal token the
 * mpv wrapper and the desktop app send). Bound to loopback, a loopback Host
 * is enough; a PIN still applies when the Host is a Tailscale or LAN name,
 * because `tailscale serve` can proxy those to 127.0.0.1.
 */
export function proxy(request: NextRequest) {
  if (!isAllowedHost(request.headers.get("host"))) {
    return new NextResponse(
      "Nightscreen doesn't answer to this host name. Add it to NIGHTSCREEN_ALLOWED_HOSTS if you trust it.\n",
      { status: 421, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    )
  }
  const { pathname } = request.nextUrl
  const methods = hostedMethods(pathname)
  if (request.method === "OPTIONS" && (methods.length > 0 || isLocalOnlyPath(pathname))) {
    return hostedPreflight(request, pathname)
  }
  // The hosted site can't send the PIN cookie.
  const hosted = methods.includes(request.method) && hostedOrigin(request) && !rejectNonLocal(request)
  if (hosted && !isLegacySetupRead(request)) return NextResponse.next()
  if (PUBLIC_PATH.test(pathname)) return NextResponse.next()
  // Stremio's streaming server probes a local file on loopback with a launch key.
  const localFile = pathname.match(/^\/api\/stream\/([A-Za-z0-9-]{1,64})\/file$/)
  if (
    localFile &&
    isLoopbackHostHeader(request.headers.get("host")) &&
    browserFileKeyMatches(localFile[1]!, request.nextUrl.searchParams.get("k"))
  ) {
    return NextResponse.next()
  }

  const ok = hasAccess({
    cookie: request.cookies.get(ACCESS_COOKIE)?.value,
    token: request.headers.get(TOKEN_HEADER),
    host: request.headers.get("host"),
  })
  if (ok) return NextResponse.next()

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Enter the Nightscreen PIN first" }, { status: 401 })
  }
  const unlock = new URL("/unlock", request.url)
  const next = pathname + request.nextUrl.search
  if (next !== "/") unlock.searchParams.set("next", next)
  return NextResponse.redirect(unlock)
}

export const config = {
  // Everything, static files included: the host check has to cover every
  // route, and the PIN exemptions live in PUBLIC_PATH above.
  matcher: ["/(.*)"],
}
