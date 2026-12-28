import { SETUP_COMMANDS } from "@/lib/setup-contract"
import { handleSetup, OPTIONS as preflight } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function GET(request: Request) {
  return handleSetup(request, { mutate: false }, () => Response.json(SETUP_COMMANDS))
}
