import { NextResponse, type NextRequest } from "next/server"
import { ACCESS_COOKIE, TOKEN_HEADER, hasAccess } from "@/lib/access"

/**
 * With NIGHTSCREEN_PIN set, every page and API needs the PIN cookie (or the
 * internal token the mpv wrapper sends). Without it, nothing changes.
 */
export function proxy(request: NextRequest) {
  const ok = hasAccess({
    cookie: request.cookies.get(ACCESS_COOKIE)?.value,
    token: request.headers.get(TOKEN_HEADER),
  })
  if (ok) return NextResponse.next()

  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Enter the Nightscreen PIN first" }, { status: 401 })
  }
  const unlock = new URL("/unlock", request.url)
  const next = request.nextUrl.pathname + request.nextUrl.search
  if (next !== "/") unlock.searchParams.set("next", next)
  return NextResponse.redirect(unlock)
}

export const config = {
  matcher: [
    "/((?!unlock|api/unlock|_next/static|_next/image|favicon\\.ico|icon-[0-9]+\\.png|manifest\\.webmanifest).*)",
  ],
}
