import {
  TOKEN_HEADER,
  hasInternalToken,
  hashPin,
  pinRequired,
  pinProblem,
  readAccess,
  writeAccess,
} from "@/lib/access"
import { hostedRoute } from "@/lib/hosted-api"
import { lanAddresses } from "@/lib/lan"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Never includes the PIN or its hash. */
function view(canChange: boolean) {
  const { lan, pin } = readAccess()
  return { lan, pinSet: !!pin, canChange, addresses: lan ? lanAddresses() : [] }
}

/**
 * While this process is bound to loopback and the Host is a loopback name,
 * the request is from this computer, even if Wi-Fi access was just turned on.
 * A Tailscale Host, or a process bound beyond loopback, may change the
 * setting only with the internal token (the desktop window, the anime
 * command); a phone that has the PIN may not.
 */
function mayChange(request: Request): boolean {
  return !pinRequired(request.headers.get("host")) || hasInternalToken(request.headers.get(TOKEN_HEADER))
}

export const GET = hostedRoute(async (request) => {
  return Response.json(view(mayChange(request)))
})

export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  if (!mayChange(request)) {
    return Response.json(
      { error: "Change this from the Nightscreen window on the computer it runs on" },
      { status: 403 },
    )
  }
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body as { lan?: unknown; pin?: unknown } | null
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 })
  }

  const current = readAccess()
  let pin = current.pin
  if (body.pin !== undefined) {
    const next = typeof body.pin === "string" ? body.pin.trim() : ""
    const problem = pinProblem(next)
    if (problem) return Response.json({ error: problem }, { status: 400 })
    pin = hashPin(next)
  }
  const lan = typeof body.lan === "boolean" ? body.lan : current.lan
  if (lan && !pin) {
    return Response.json({ error: "Set a PIN before turning on Wi-Fi access" }, { status: 400 })
  }
  writeAccess({ lan, pin })
  return Response.json(view(true))
})
