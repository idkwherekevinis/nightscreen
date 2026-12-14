import { rejectCrossSite } from "@/lib/request-guard"
import { readStore, updateStore } from "@/lib/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

export async function PATCH(request: Request, { params }: Params) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  const body = ((await request.json().catch(() => null)) ?? {}) as {
    enabled?: boolean
    weight?: number
  }

  try {
    const store = await updateStore((s) => {
      const show = s.shows.find((item) => item.id === id || item.imdbId === id)
      if (!show) throw new Error("Show not found")
      if (typeof body.enabled === "boolean") show.enabled = body.enabled
      if (typeof body.weight === "number" && body.weight >= 1) {
        show.weight = Math.min(10, Math.round(body.weight))
      }
    })
    return Response.json({ shows: store.shows })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Update failed"
    const status = message === "Show not found" ? 404 : 400
    return Response.json({ error: message }, { status })
  }
}

export async function DELETE(request: Request, { params }: Params) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  const before = await readStore()
  const exists = before.shows.some((s) => s.id === id || s.imdbId === id)
  if (!exists) {
    return Response.json({ error: "Show not found" }, { status: 404 })
  }

  const store = await updateStore((s) => {
    s.shows = s.shows.filter((item) => item.id !== id && item.imdbId !== id)
    delete s.progress[id]
  })

  return Response.json({ shows: store.shows })
}
