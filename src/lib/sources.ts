import { readStore } from "@/lib/store"
import type { AppStore, StreamSource } from "@/lib/types"

const MAX_SOURCES = 20
const MAX_URL_LENGTH = 600

/**
 * The list Nightscreen has always used. It stays the default so an install
 * that never opens the sources panel behaves the same as before.
 */
export function builtInSources(): StreamSource[] {
  const torrentio =
    process.env.NIGHTSCREEN_TORRENTIO_URL?.replace(/\/$/, "") ||
    "https://torrentio.strem.fun"
  const rows: StreamSource[] = [
    { url: torrentio, name: "Torrentio", enabled: true },
    // Anime trackers first, which suits dual-audio and fansub releases.
    {
      url: "https://torrentio.strem.fun/providers=nyaasi,tokyotosho,anidex,nyaapantsu,magnetdl,1337x,thepiratebay,torrentgalaxy,eztv",
      name: "Torrentio (anime trackers)",
      enabled: true,
    },
    {
      url: "https://torrentio.strem.fun/providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,magnetdl,horriblesubs,nyaasi,tokyotosho,anidex",
      name: "Torrentio (general trackers)",
      enabled: true,
    },
  ]
  const seen = new Set<string>()
  return rows.filter((row) => !seen.has(row.url) && seen.add(row.url))
}

/** Addons listed in NIGHTSCREEN_STREAM_ADDONS are always asked first. */
export function envSourceUrls(): string[] {
  return (process.env.NIGHTSCREEN_STREAM_ADDONS || "")
    .split(",")
    .map((s) => normalizeAddonUrl(s))
    .filter((s): s is string => s !== null)
}

export function sourcesFor(store: Pick<AppStore, "sources">): {
  sources: StreamSource[]
  usingDefaults: boolean
} {
  if (Array.isArray(store.sources)) {
    return { sources: store.sources, usingDefaults: false }
  }
  return { sources: builtInSources(), usingDefaults: true }
}

export async function activeSourceUrls(): Promise<string[]> {
  const { sources } = sourcesFor(await readStore())
  const enabled = sources.filter((s) => s.enabled).map((s) => s.url)
  return [...new Set([...envSourceUrls(), ...enabled])]
}

/**
 * Accepts what people paste from Stremio: an addon page, a manifest link or a
 * stremio:// install link. Returns the base URL, or null when it isn't one.
 */
export function normalizeAddonUrl(input: string): string | null {
  let text = input.trim()
  if (!text || text.length > MAX_URL_LENGTH) return null
  if (/^stremio:\/\//i.test(text)) text = `https://${text.slice("stremio://".length)}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username || url.password) return null
  url.hash = ""
  url.search = ""
  let pathname = url.pathname.replace(/\/manifest\.json$/i, "").replace(/\/+$/, "")
  // URL() percent-encodes characters Stremio addon configs use; keep them readable.
  pathname = pathname.replace(/%7C/gi, "|")
  return `${url.origin}${pathname}`
}

/** Clean a list sent by the panel: valid URLs only, no duplicates, capped length. */
export function sanitizeSources(raw: unknown): StreamSource[] | null {
  if (!Array.isArray(raw)) return null
  const out: StreamSource[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const url = typeof row.url === "string" ? normalizeAddonUrl(row.url) : null
    if (!url || seen.has(url)) continue
    seen.add(url)
    const name =
      typeof row.name === "string" && row.name.trim()
        ? row.name.trim().slice(0, 80)
        : undefined
    out.push({ url, enabled: row.enabled !== false, ...(name ? { name } : {}) })
    if (out.length >= MAX_SOURCES) break
  }
  return out
}

type ManifestCheck =
  | { ok: true; name: string }
  | { ok: false; error: string }

/** Confirm an addon exists and serves streams before it is added. */
export async function checkAddon(base: string): Promise<ManifestCheck> {
  let res: Response
  try {
    res = await fetch(`${base}/manifest.json`, {
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(8_000),
    })
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Couldn't reach that addon (${reason})` }
  }
  if (!res.ok) return { ok: false, error: `That addon answered ${res.status}` }
  const manifest = (await res.json().catch(() => null)) as {
    name?: unknown
    resources?: unknown
  } | null
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, error: "That link isn't a Stremio addon manifest" }
  }
  const resources = Array.isArray(manifest.resources) ? manifest.resources : []
  const servesStreams = resources.some((r) =>
    typeof r === "string" ? r === "stream" : (r as { name?: unknown })?.name === "stream",
  )
  if (!servesStreams) {
    return { ok: false, error: "That addon doesn't provide streams" }
  }
  const name =
    typeof manifest.name === "string" && manifest.name.trim()
      ? manifest.name.trim().slice(0, 80)
      : new URL(base).hostname
  return { ok: true, name }
}

export const SOURCE_LIMIT = MAX_SOURCES
