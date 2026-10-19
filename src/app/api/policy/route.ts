import { readStore, updateStore } from "@/lib/store"
import type { PlaybackPolicy } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const store = await readStore()
  return Response.json({ policy: store.policy })
}

export async function PUT(request: Request) {
  const body = (await request.json()) as Partial<PlaybackPolicy>
  const store = await updateStore((s) => {
    s.policy = {
      ...s.policy,
      ...body,
      bingeCount: clampInt(body.bingeCount ?? s.policy.bingeCount, 1, 12),
      advanceBufferMinutes: clampInt(
        body.advanceBufferMinutes ?? s.policy.advanceBufferMinutes,
        0,
        30,
      ),
    }
  })
  return Response.json({ policy: store.policy })
}

function clampInt(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(Number(value) || min)))
}
