import {
  episodesFromMeta,
  getMovieMeta,
  getSeriesMeta,
  movieAsEpisode,
  parseRuntimeMinutes,
  seriesRuntimeMinutes,
} from "@/lib/cinemeta"
import { hostedRoute } from "@/lib/hosted-api"
import { logEvent } from "@/lib/log"
import { rejectCrossSite } from "@/lib/request-guard"
import { readStore, updateStore } from "@/lib/store"
import type { AllowlistedShow, MediaKind } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const store = await readStore()
  return Response.json({ shows: store.shows })
}

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = ((await request.json().catch(() => null)) ?? {}) as { imdbId?: unknown }
  const imdbId = typeof body.imdbId === "string" ? body.imdbId.trim() : ""
  if (!imdbId) {
    return Response.json({ error: "imdbId is required" }, { status: 400 })
  }
  // Usually an IMDb id (tt1234567); allow other catalog ids but only safe characters.
  if (!/^[a-z0-9][a-z0-9:_-]{2,39}$/i.test(imdbId)) {
    return Response.json({ error: "That id doesn't look like a catalog id (e.g. tt1234567)" }, { status: 400 })
  }

  try {
    const resolved = await resolveShow(imdbId)
    const { meta, kind, episodes } = resolved
    const show: AllowlistedShow = {
      id: meta.id || imdbId,
      imdbId: meta.imdb_id || imdbId,
      kind,
      name: meta.name,
      poster: meta.poster,
      background: meta.background,
      year: meta.year,
      runtimeMinutes: kind === "movie" ? parseRuntimeMinutes(meta.runtime) : seriesRuntimeMinutes(meta.runtime),
      enabled: true,
      weight: 1,
      episodeCount: episodes.length || (kind === "movie" ? 1 : 0),
      addedAt: new Date().toISOString(),
    }

    const store = await updateStore((s) => {
      if (s.shows.some((existing) => existing.imdbId === show.imdbId)) {
        throw new Error(`${show.name} is already on your shelf`)
      }
      s.shows = [show, ...s.shows]
    })

    logEvent("shelf", "added", { name: show.name, imdbId: show.imdbId, kind: show.kind })
    return Response.json({ show, shows: store.shows })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to add show"
    logEvent("shelf", "add failed", { imdbId, error: message })
    return Response.json({ error: message }, { status: 400 })
  }
})

async function resolveShow(imdbId: string): Promise<{
  meta: Awaited<ReturnType<typeof getSeriesMeta>>
  kind: MediaKind
  episodes: ReturnType<typeof episodesFromMeta>
}> {
  try {
    const series = await getSeriesMeta(imdbId)
    const episodes = episodesFromMeta(series, { skipSpecials: true })
    if (series.name && episodes.length > 0) {
      return { meta: series, kind: "series", episodes }
    }
  } catch {
    // Fall through to the movie catalog.
  }
  const movie = await getMovieMeta(imdbId)
  const episode = movieAsEpisode(movie)
  return { meta: movie, kind: "movie", episodes: [episode] }
}
