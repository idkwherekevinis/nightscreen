import { handleHosted } from "@/lib/hosted-api"
import {
  hostedOrigin,
  isLegacySetupRead,
  rejectMissingToken,
  rejectNonLocal,
  setupError,
  withCors,
} from "@/lib/setup"

export async function handleSetup(
  request: Request,
  opts: { mutate: boolean; anyVersion?: boolean },
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  const run = async () => {
    try {
      return await fn()
    } catch (err) {
      return setupError("setup_failed", err instanceof Error ? err.message : String(err), 500)
    }
  }
  // The hosted site has its own pairing token and never uses .setup-token.
  if (hostedOrigin(request) && !isLegacySetupRead(request)) {
    return handleHosted(request, { access: "token", anyVersion: opts.anyVersion }, run)
  }
  const local = rejectNonLocal(request)
  if (local) return withCors(request, local)
  if (opts.mutate) {
    const token = rejectMissingToken(request)
    if (token) return withCors(request, token)
  }
  return withCors(request, await run())
}
