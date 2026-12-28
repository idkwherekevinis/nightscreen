import { stremioAction } from "@/lib/setup"
import { handleSetup, OPTIONS as preflight } from "../../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function POST(request: Request, ctx: { params: Promise<{ action: string }> }) {
  return handleSetup(request, { mutate: true }, async () => {
    const { action } = await ctx.params
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return Response.json({ error: { code: "not_found", message: "Unknown Stremio action." } }, { status: 404 })
    }
    const result = await stremioAction(action)
    return Response.json(result, { status: result.state === "error" ? 500 : 200 })
  })
}
