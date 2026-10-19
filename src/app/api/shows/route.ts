import {
  episodesFromMeta,
  getSeriesMeta,
  parseRuntimeMinutes,
} from "@/lib/cinemeta"
import { readStore, updateStore } from "@/lib/store"
import type { AllowlistedShow } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const store = await readStore()
  return Response.json({ shows: store.shows })
}

export async function POST(request: Request) {
  const body = (await request.json()) as { imdbId?: string }
  const imdbId = body.imdbId?.trim()
  if (!imdbId) {
    return Response.json({ error: "imdbId is required" }, { status: 400 })
  }

  try {
    const meta = await getSeriesMeta(imdbId)
    const episodes = episodesFromMeta(meta, { skipSpecials: true })
    const show: AllowlistedShow = {
      id: meta.id || imdbId,
      imdbId: meta.imdb_id || imdbId,
      name: meta.name,
      poster: meta.poster,
      background: meta.background,
      year: meta.year,
      runtimeMinutes: parseRuntimeMinutes(meta.runtime),
      enabled: true,
      weight: 1,
      episodeCount: episodes.length,
      addedAt: new Date().toISOString(),
    }

    const store = await updateStore((s) => {
      if (s.shows.some((existing) => existing.imdbId === show.imdbId)) {
        throw new Error(`${show.name} is already on your shelf`)
      }
      s.shows = [show, ...s.shows]
    })

    return Response.json({ show, shows: store.shows })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to add show"
    return Response.json({ error: message }, { status: 400 })
  }
}
