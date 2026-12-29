import { mergeChannels, parseChannels, pruneChannels } from "@/lib/channels"
import { hostedRoute } from "@/lib/hosted-api"
import { rejectCrossSite } from "@/lib/request-guard"
import { exportShelf, mergeShelf, parseShelf } from "@/lib/shelf-file"
import { pruneHistory } from "@/lib/shuffle"
import { readStore, updateStore } from "@/lib/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Download the shelf as a file others can import. */
export const GET = hostedRoute(async () => {
  const store = await readStore()
  const date = new Date().toISOString().slice(0, 10)
  return new Response(JSON.stringify(exportShelf(store), null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="nightscreen-shelf-${date}.json"`,
    },
  })
})

/** Import a shelf: { shelf, mode: "merge" | "replace" }. */
export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = (await request.json().catch(() => null)) as {
    shelf?: unknown
    mode?: unknown
  } | null
  const parsed = parseShelf(body?.shelf)
  if (!parsed) {
    return Response.json({ error: "That file isn't a Nightscreen shelf" }, { status: 400 })
  }
  if (parsed.shows.length === 0) {
    return Response.json({ error: "No usable shows in that file" }, { status: 400 })
  }
  const mode = body?.mode === "replace" ? "replace" : "merge"
  let added = 0
  let channelsAdded = 0
  const store = await updateStore((s) => {
    if (mode === "replace") {
      s.shows = parsed.shows
      added = parsed.shows.length
      // Progress for shows that are gone no longer means anything.
      const ids = new Set(parsed.shows.map((show) => show.id))
      s.progress = Object.fromEntries(Object.entries(s.progress).filter(([id]) => ids.has(id)))
      pruneHistory(s)
    } else {
      const merged = mergeShelf(s.shows, parsed.shows)
      s.shows = merged.shows
      added = merged.added
    }
    if (mode === "replace") delete s.upcomingMatches
    if (parsed.upcomingMatches) {
      const byImdb = new Map(s.shows.map((show) => [show.imdbId, show.id]))
      const matches = s.upcomingMatches ??= {}
      for (const show of parsed.shows) {
        const id = byImdb.get(show.imdbId)
        const match = parsed.upcomingMatches[show.id]
        if (id && typeof match === "string" && !Object.hasOwn(matches, id)) matches[id] = match
      }
    }
    // Channels in the file: shows they name that aren't on the shelf now are dropped.
    const incoming = parseChannels(parsed.channels, s.shows)
    if (mode === "replace" && incoming.length > 0) {
      s.channels = incoming
      channelsAdded = incoming.length
    } else if (incoming.length > 0) {
      const merged = mergeChannels(s.channels ?? [], incoming)
      s.channels = merged.channels
      channelsAdded = merged.added
    }
    pruneChannels(s)
  })
  return Response.json({
    shows: store.shows,
    channels: store.channels ?? [],
    added,
    channelsAdded,
    skipped: parsed.skipped,
    mode,
  })
})
