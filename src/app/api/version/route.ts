import { handleHosted, versionResponse } from "@/lib/hosted-api"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function GET(request: Request) {
  return handleHosted(request, { access: "public" }, () => Response.json(versionResponse()))
}
