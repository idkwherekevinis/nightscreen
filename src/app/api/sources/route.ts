import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import {
  SOURCE_LIMIT,
  checkAddon,
  envSourceUrls,
  normalizeAddonUrl,
  localAddonsAllowed,
  publicSource,
  redactAddonUrl,
  sanitizeSources,
  sourcesFor,
} from "@/lib/sources"
import { readStore, updateStore } from "@/lib/store"
import type { AppStore } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Addon URLs can hold debrid keys, so the panel gets each source's id and a
 * redacted URL. It sends the rows (with their ids) back to reorder, toggle
 * or remove them; sanitizeSources maps the ids to the stored URLs.
 */
function payload(store: AppStore) {
  const { sources, usingDefaults } = sourcesFor(store)
  return {
    sources: sources.map(publicSource),
    usingDefaults,
    fromEnv: envSourceUrls().map(redactAddonUrl),
  }
}

export async function GET() {
  return Response.json(payload(await readStore()))
}

/** Add one addon after checking its manifest. */
export async function POST(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body as { url?: unknown } | null
  const url = typeof body?.url === "string" ? normalizeAddonUrl(body.url) : null
  if (!url) {
    return Response.json(
      {
        error: localAddonsAllowed()
          ? "Paste an addon link that starts with https://, http:// or stremio://"
          : "Paste an addon link that starts with https:// or stremio://",
      },
      { status: 400 },
    )
  }
  const check = await checkAddon(url)
  if (!check.ok) return Response.json({ error: check.error }, { status: 422 })

  let error: string | null = null
  const store = await updateStore((s) => {
    const { sources } = sourcesFor(s)
    if (sources.some((src) => src.url === url)) {
      error = "That addon is already in the list"
      return
    }
    if (sources.length >= SOURCE_LIMIT) {
      error = `You can keep up to ${SOURCE_LIMIT} sources`
      return
    }
    s.sources = [...sources, { url, name: check.name, enabled: true }]
  })
  if (error) return Response.json({ error, ...payload(store) }, { status: 409 })
  return Response.json(payload(store))
}

/** Replace the list (toggle, remove, reorder). */
export async function PUT(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const rows = (read.body as { sources?: unknown } | null)?.sources
  if (!Array.isArray(rows)) {
    return Response.json({ error: "Expected { sources: [...] }" }, { status: 400 })
  }
  const store = await updateStore((s) => {
    // Resolved against the list as stored now, since rows name sources by id.
    s.sources = sanitizeSources(rows, sourcesFor(s).sources) ?? []
  })
  return Response.json(payload(store))
}

/** Go back to the built-in list. */
export async function DELETE(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const store = await updateStore((s) => {
    delete s.sources
  })
  return Response.json(payload(store))
}
