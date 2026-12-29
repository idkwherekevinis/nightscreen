import { installTailscale } from "@/lib/setup"
import { handleSetup } from "../../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  return handleSetup(request, { mutate: true }, async () => Response.json(await installTailscale()))
}
