import {
  corsHeaders,
  preflight,
  rejectMissingToken,
  rejectNonLocal,
  setupError,
  withCors,
} from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function OPTIONS(request: Request) {
  return preflight(request)
}

export async function handleSetup(
  request: Request,
  opts: { mutate: boolean },
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  const local = rejectNonLocal(request)
  if (local) return withCors(request, local)
  if (opts.mutate) {
    const token = rejectMissingToken(request)
    if (token) return withCors(request, token)
  }
  try {
    const res = await fn()
    return withCors(request, res)
  } catch (err) {
    return withCors(
      request,
      setupError("setup_failed", err instanceof Error ? err.message : String(err), 500),
    )
  }
}

export { corsHeaders }
