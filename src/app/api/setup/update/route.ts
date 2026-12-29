import { updateNightscreen } from "@/lib/setup"
import { handleSetup } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  return handleSetup(request, { mutate: true, anyVersion: true }, async () => {
    const result = await updateNightscreen()
    return Response.json(result, { status: result.state === "error" ? 500 : 200 })
  })
}
