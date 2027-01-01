import { checkToken } from "@/lib/hosted-pairings"
import type { VersionResponse } from "@/lib/local-api-contract"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import {
  allowedSetupOrigin,
  CORS_HEADERS,
  hostedOrigin,
  isLoopbackHost,
  rejectNonLocal,
  setupError,
  setupOs,
  withCors,
} from "@/lib/setup"
import { SETUP_TOKEN_HEADER } from "@/lib/setup-contract"
import { version } from "../../package.json"

export const API_VERSION = 1

export function versionResponse(): VersionResponse {
  return {
    app: "nightscreen",
    version,
    apiVersion: API_VERSION,
    minApiVersion: API_VERSION,
    os: setupOs(),
    install: process.env.NIGHTSCREEN_DESKTOP === "1" ? "desktop" : "checkout",
  }
}

/** Everything the hosted site may call. The proxy skips the PIN for these, so match methods too. */
export const HOSTED_ENDPOINTS = [
  "GET /api/version",
  "DELETE /api/pairing",
  "POST /api/pairing/start",
  "POST /api/pairing/confirm",
  "GET /api/requests/:key",
  "GET /api/status",
  "GET /api/health",
  "GET /api/search",
  "GET /api/discover",
  "POST /api/shows",
  "PATCH /api/shows/:id",
  "DELETE /api/shows/:id",
  "GET /api/shelf",
  "POST /api/shelf",
  "POST /api/channels",
  "PATCH /api/channels/:id",
  "DELETE /api/channels/:id",
  "GET /api/policy",
  "GET /api/lineup",
  "PUT /api/lineup",
  "GET /api/upcoming",
  "GET /api/upcoming/match",
  "PUT /api/upcoming/match/:showId",
  "PUT /api/policy",
  "GET /api/sources",
  "POST /api/sources",
  "PUT /api/sources",
  "DELETE /api/sources",
  "GET /api/access",
  "PUT /api/access",
  "POST /api/tv",
  "GET /api/player",
  "POST /api/player",
  "GET /api/screen",
  "POST /api/screen",
  "GET /api/displays",
  "PUT /api/displays",
  "GET /api/setup/status",
  "PUT /api/setup/autostart",
  "POST /api/setup/stremio/:action",
  "POST /api/setup/tailscale/install",
  "POST /api/setup/update",
] as const

const ROUTES = HOSTED_ENDPOINTS.map((endpoint) => {
  const [method, path] = endpoint.split(" ")
  return { method, path: new RegExp(`^${path.replace(/:[a-z]+/gi, "[^/]+")}$`) }
})

/** The methods the hosted site may use on this path. Empty when it may not call it at all. */
export function hostedMethods(pathname: string): string[] {
  return ROUTES.filter((route) => route.path.test(pathname)).map((route) => route.method)
}

export function isLocalOnlyPath(pathname: string): boolean {
  return pathname === "/api/pairing/pending" || pathname === "/api/setup/token"
}

const sameOriginOnly = () => setupError("same_origin_only", "Only Nightscreen on this computer may call this.", 403)
const originNotAllowed = () => setupError("origin_not_allowed", "This site may not use Nightscreen.", 403)
const internalError = () => setupError("internal_error", "Something went wrong in Nightscreen.", 500)

function logInternalError(request: Request, error: unknown) {
  let route = request.method
  try {
    route = `${request.method} ${new URL(request.url).pathname}`
  } catch {
    // Keep the method if the URL cannot be parsed.
  }
  console.error(route, error)
}

/**
 * Next.js wraps `dynamic: 'auto'` handlers' request in a Proxy. Cloning that
 * object with `new Request(request)` throws, so strip the cross-site headers
 * on a Proxy that still forwards to the original request.
 */
function withoutCrossSiteHeaders(request: Request): Request {
  const headers = new Headers(request.headers)
  headers.delete("origin")
  headers.delete("sec-fetch-site")
  return new Proxy(request, {
    get(target, prop) {
      if (prop === "headers") return headers
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

function finish(response: Response): Response {
  response.headers.set("Cache-Control", "no-store")
  return response
}

export function hostedPreflight(request: Request, pathname: string): Response {
  if (isLocalOnlyPath(pathname)) return finish(sameOriginOnly())
  const blocked = rejectNonLocal(request)
  if (blocked) return finish(withCors(request, blocked))
  if (!allowedSetupOrigin(request.headers.get("origin"))) return finish(originNotAllowed())

  const method = request.headers.get("access-control-request-method")
  const methods = hostedMethods(pathname)
  const allowedHeaders = CORS_HEADERS.map((name) => name.toLowerCase())
  const asked = (request.headers.get("access-control-request-headers") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  if ((method && !methods.includes(method)) || asked.some((name) => !allowedHeaders.includes(name))) {
    return finish(withCors(request, setupError("forbidden", "That method or header isn't allowed.", 403)))
  }
  const response = withCors(request, new Response(null, { status: 204 }))
  response.headers.set("Access-Control-Max-Age", "600")
  return finish(response)
}

type Caller = { origin: string; token: string }

type Access = {
  access: "public" | "pair" | "token"
  /** An old install has to stay updatable from a newer site. */
  anyVersion?: boolean
}

export async function handleHosted(
  request: Request,
  { access, anyVersion }: Access,
  fn: (caller: Caller) => Promise<Response> | Response,
): Promise<Response> {
  const respond = async (): Promise<Response> => {
    const blocked = rejectNonLocal(request)
    if (blocked) return blocked
    const origin = hostedOrigin(request)
    if (!origin) {
      if (rejectCrossSite(request)?.status === 403) return sameOriginOnly()
      if (access !== "public") return originNotAllowed()
    }
    if (access !== "public" && !anyVersion && request.headers.get("x-nightscreen-api-version") !== String(API_VERSION)) {
      return setupError("api_incompatible", "This site and Nightscreen are different versions.", 426, {
        details: versionResponse(),
      })
    }
    if (access === "pair" && !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return setupError("unsupported_media_type", "Send JSON with Content-Type: application/json.", 415)
    }
    const token = request.headers.get(SETUP_TOKEN_HEADER)?.trim() ?? ""
    if (access === "token") {
      if (!token) return setupError("pairing_required", "Pair this browser with Nightscreen first.", 401)
      const found = checkToken(token, origin!)
      if (found === "unknown") return setupError("pairing_invalid", "This pairing isn't valid.", 401)
      if (found === "revoked") return setupError("pairing_revoked", "This pairing was disconnected.", 401)
    }
    return fn({ origin: origin ?? "", token })
  }
  const response = withCors(
    request,
    await respond().catch((error) => {
      logInternalError(request, error)
      return internalError()
    }),
  )
  response.headers.set("X-Nightscreen-API-Version", String(API_VERSION))
  return finish(response)
}

/**
 * A route the local UI and a paired hosted site share. The handler's own
 * rejectCrossSite would refuse the hosted site, so a verified hosted request
 * reaches it without the headers that mark it cross-origin.
 */
export function hostedRoute<Context = unknown>(
  handler: (request: Request, context: Context, hosted: boolean) => Promise<Response> | Response,
) {
  // Only routes with path parameters read the context.
  return async (request: Request, context?: Context): Promise<Response> => {
    if (hostedOrigin(request)) {
      return handleHosted(request, { access: "token" }, () => {
        return handler(withoutCrossSiteHeaders(request), context as Context, true)
      })
    }
    // Only the origin checks: a GET passes them without a content type, and
    // the handlers that write check that themselves.
    const blocked = rejectCrossSite(request)
    if (blocked?.status === 403) return blocked
    return handler(request, context as Context, false)
  }
}

export async function handleLocal(
  request: Request,
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  const respond = async (): Promise<Response> => {
    if (!isLoopbackHost(request.headers.get("host"))) {
      return setupError("localhost_only", "This is only available on this computer.", 403)
    }
    if (rejectCrossSite(request)) return sameOriginOnly()
    return fn()
  }
  return finish(
    await respond().catch((error) => {
      logInternalError(request, error)
      return internalError()
    }),
  )
}

export async function readObjectBody(request: Request): Promise<Record<string, unknown> | Response> {
  const read = await readJsonBody(request)
  if (!read.ok) return setupError("payload_too_large", "Request body is too large.", 413)
  if (!read.body || typeof read.body !== "object" || Array.isArray(read.body)) {
    return setupError("bad_request", "Send a JSON object.", 400)
  }
  return read.body as Record<string, unknown>
}

export function rateLimited(retryAfterSeconds: number): Response {
  return setupError("rate_limited", "Too many attempts.", 429, { retryAfterSeconds })
}
