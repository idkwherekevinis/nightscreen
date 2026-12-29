import path from "path"
import { hostedRoute } from "@/lib/hosted-api"
import { clearFolderCache, summarizeFolders, validateFolderPath } from "@/lib/local-library"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import {
  SOURCE_LIMIT,
  builtInSources,
  checkAddon,
  envSourceUrls,
  isAddonSource,
  isFolderSource,
  newFolderPaths,
  normalizeAddonUrl,
  localAddonsAllowed,
  publicSource,
  redactAddonUrl,
  sanitizeSources,
  sourcesFor,
} from "@/lib/sources"
import { readStore, updateStore } from "@/lib/store"
import type { AppStore, FolderSource } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Addon URLs can hold debrid keys, so the panel gets each source's id and a
 * redacted URL. It sends the rows (with their ids) back to reorder, toggle
 * or remove them; sanitizeSources maps the ids to the stored URLs.
 * Folder rows keep their path (local information, not a secret; the PIN
 * covers it), and `folders` says what each enabled folder holds.
 */
async function payload(store: AppStore, opts: { rescan?: boolean } = {}) {
  const { sources, usingDefaults } = sourcesFor(store)
  const summaries = await summarizeFolders(
    sources.filter(isFolderSource).filter((row) => row.enabled).map((row) => row.path),
    store.shows ?? [],
    { force: opts.rescan, waitMs: opts.rescan ? Number.POSITIVE_INFINITY : 2000 },
  )
  return {
    sources: sources.map((source) => publicSource(source)),
    usingDefaults,
    fromEnv: envSourceUrls().map(redactAddonUrl),
    folders: summaries,
  }
}

export const GET = hostedRoute(async () => {
  return Response.json(await payload(await readStore()))
})

/**
 * Add one addon after checking its manifest (`{ url }`), add a folder of your
 * own files after checking it exists and can be read (`{ kind: "folder", path }`),
 * or scan the folders again (`{ rescan: true }`).
 */
export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body as { url?: unknown; path?: unknown; kind?: unknown; rescan?: unknown } | null

  if (body?.rescan === true) {
    return Response.json(await payload(await readStore(), { rescan: true }))
  }
  if (body?.kind === "folder" || (body?.path !== undefined && body?.url === undefined)) {
    return addFolder(body?.path)
  }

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
    if (sources.some((src) => isAddonSource(src) && src.url === url)) {
      error = "That addon is already in the list"
      return
    }
    if (sources.length >= SOURCE_LIMIT) {
      error = `You can keep up to ${SOURCE_LIMIT} sources`
      return
    }
    s.sources = [...sources, { url, name: check.name, enabled: true }]
  })
  if (error) return Response.json({ error, ...(await payload(store)) }, { status: 409 })
  return Response.json(await payload(store))
})

async function addFolder(input: unknown) {
  const check = await validateFolderPath(input)
  if (!check.ok) return Response.json({ error: check.error }, { status: 400 })
  const folder = check.path
  let error: string | null = null
  const store = await updateStore((s) => {
    const { sources } = sourcesFor(s)
    if (sources.some((src) => isFolderSource(src) && src.path === folder)) {
      error = "That folder is already in the list"
      return
    }
    if (sources.length >= SOURCE_LIMIT) {
      error = `You can keep up to ${SOURCE_LIMIT} sources`
      return
    }
    const row: FolderSource = {
      kind: "folder",
      path: folder,
      name: path.basename(folder) || folder,
      enabled: true,
    }
    // Folders are asked first, so they're listed first too.
    s.sources = [
      ...sources.filter(isFolderSource),
      row,
      ...sources.filter((src) => !isFolderSource(src)),
    ]
  })
  if (error) return Response.json({ error, ...(await payload(store)) }, { status: 409 })
  clearFolderCache(folder)
  return Response.json(await payload(store))
}

/** Replace the list (toggle, remove, reorder). New folder rows are checked first. */
export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const rows = (read.body as { sources?: unknown } | null)?.sources
  if (!Array.isArray(rows)) {
    return Response.json({ error: "Expected { sources: [...] }" }, { status: 400 })
  }
  const checked = new Map<string, string>()
  for (const raw of newFolderPaths(rows, sourcesFor(await readStore()).sources)) {
    const check = await validateFolderPath(raw)
    if (!check.ok) return Response.json({ error: `${raw}: ${check.error}` }, { status: 400 })
    checked.set(raw, check.path)
  }
  const store = await updateStore((s) => {
    // Resolved against the list as stored now, since rows name sources by id.
    s.sources = sanitizeSources(rows, sourcesFor(s).sources, checked) ?? []
  })
  return Response.json(await payload(store))
})

/** Go back to the built-in addon list. Your folders stay. */
export const DELETE = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const store = await updateStore((s) => {
    const folders = sourcesFor(s).sources.filter(isFolderSource)
    if (folders.length > 0) s.sources = [...folders, ...builtInSources()]
    else delete s.sources
  })
  return Response.json(await payload(store))
})
