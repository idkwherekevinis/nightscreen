import { updateNightscreen } from "@/lib/setup"
import { handleSetup, OPTIONS as preflight } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function POST(request: Request) {
  return handleSetup(request, { mutate: true }, async () => {
    const result = await updateNightscreen()
    return Response.json(result, { status: result.state === "error" ? 500 : 200 })
  })
}
