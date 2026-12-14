import { createHash } from "crypto"
import { lookup } from "dns/promises"
import net from "net"
import { readStore } from "@/lib/store"
import type { AppStore, FolderSource, SourceRow, StreamSource } from "@/lib/types"

const MAX_SOURCES = 20
const MAX_URL_LENGTH = 600
/** Manifests and stream lists are small; a bigger answer isn't an addon. */
export const MAX_ADDON_JSON_BYTES = 1024 * 1024
const MAX_REDIRECTS = 3
/** One message for every failure, so the check can't be used to probe the network. */
export const NOT_AN_ADDON = "That doesn't look like a Stremio addon"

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
    // Set by whoever runs the server, so a local http addon is fine here.
    .map((s) => normalizeAddonUrl(s, { allowHttp: true }))
    .filter((s): s is string => s !== null)
}

/**
 * Addons the machine's owner configured through the environment. They skip
 * the public-address check: a self-hosted Torrentio on the LAN is a normal
 * setup, and nobody on the network can change these.
 */
export function trustedAddonUrls(): Set<string> {
  const torrentio = process.env.NIGHTSCREEN_TORRENTIO_URL?.replace(/\/$/, "")
  return new Set([...envSourceUrls(), ...(torrentio ? [torrentio] : [])])
}

/** NIGHTSCREEN_ALLOW_LOCAL_ADDONS=1 lets the panel add http and LAN addons. */
export function localAddonsAllowed(): boolean {
  return process.env.NIGHTSCREEN_ALLOW_LOCAL_ADDONS === "1"
}

export function sourcesFor(store: Pick<AppStore, "sources">): {
  sources: SourceRow[]
  usingDefaults: boolean
} {
  if (Array.isArray(store.sources)) {
    return { sources: store.sources, usingDefaults: false }
  }
  return { sources: builtInSources(), usingDefaults: true }
}

/** A row that names a folder of your own files (rows without a kind are addons). */
export function isFolderSource(source: SourceRow | null | undefined): source is FolderSource {
  return !!source && source.kind === "folder" && typeof source.path === "string"
}

/** A Stremio addon row. */
export function isAddonSource(source: SourceRow | null | undefined): source is StreamSource {
  return !!source && source.kind !== "folder" && typeof (source as StreamSource).url === "string"
}

export async function activeSourceUrls(): Promise<string[]> {
  const { sources } = sourcesFor(await readStore())
  const enabled = sources.filter((s) => isAddonSource(s) && s.enabled).map((s) => (s as StreamSource).url)
  return [...new Set([...envSourceUrls(), ...enabled])]
}

/** Folders of your own files that are turned on, in list order. */
export async function activeFolderPaths(): Promise<string[]> {
  const { sources } = sourcesFor(await readStore())
  const paths = sources.filter(isFolderSource).filter((s) => s.enabled).map((s) => s.path)
  return [...new Set(paths)]
}

/**
 * Accepts what people paste from Stremio: an addon page, a manifest link or a
 * stremio:// install link. Returns the base URL, or null when it isn't one.
 */
export function normalizeAddonUrl(
  input: string,
  options: { allowHttp?: boolean } = {},
): string | null {
  const allowHttp = options.allowHttp ?? localAddonsAllowed()
  let text = input.trim()
  if (!text || text.length > MAX_URL_LENGTH) return null
  if (/^stremio:\/\//i.test(text)) text = `https://${text.slice("stremio://".length)}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) return null
  if (url.username || url.password) return null
  url.hash = ""
  url.search = ""
  let pathname = url.pathname.replace(/\/manifest\.json$/i, "").replace(/\/+$/, "")
  // URL() percent-encodes characters Stremio addon configs use; keep them readable.
  pathname = pathname.replace(/%7C/gi, "|")
  return `${url.origin}${pathname}`
}

/** A short, stable id for a source, so the panel never needs its full URL. */
export function sourceId(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16)
}

/** The id of a folder row (kept apart from addon ids). */
export function folderSourceId(folder: string): string {
  return sourceId(`folder:${folder}`)
}

/** Any row's id. */
export function rowId(source: SourceRow): string {
  return isFolderSource(source) ? folderSourceId(source.path) : sourceId(source.url)
}

/**
 * Find the stored URL a panel row stands for. The panel only ever sees
 * redacted URLs, so it sends back the row's id (or, from an older page, the
 * redacted URL). A full URL is still accepted, for scripts and old panels.
 */
function resolveRowUrl(row: Record<string, unknown>, existing: StreamSource[]): string | null {
  if (typeof row.id === "string") {
    const match = existing.find((src) => sourceId(src.url) === row.id)
    if (match) return match.url
  }
  if (typeof row.url !== "string") return null
  if (row.url.includes(REDACTED)) {
    const matches = existing.filter((src) => redactAddonUrl(src.url) === row.url)
    return matches.length === 1 ? matches[0]!.url : null
  }
  const exact = existing.find((src) => src.url === row.url)
  return exact ? exact.url : normalizeAddonUrl(row.url)
}

/**
 * The stored path a folder row stands for: an existing row (by id or path),
 * or a new path the route has already checked (`checked`: as typed → real
 * path). Anything else is dropped, so an unchecked path never gets stored.
 */
function resolveRowFolder(
  row: Record<string, unknown>,
  existing: FolderSource[],
  checked: Map<string, string>,
): string | null {
  if (typeof row.id === "string") {
    const match = existing.find((src) => folderSourceId(src.path) === row.id)
    if (match) return match.path
  }
  if (typeof row.path !== "string") return null
  const exact = existing.find((src) => src.path === row.path)
  if (exact) return exact.path
  return checked.get(row.path) ?? null
}

/** Folder paths in a panel list that aren't stored yet (to be checked before saving). */
export function newFolderPaths(raw: unknown, existing: SourceRow[]): string[] {
  if (!Array.isArray(raw)) return []
  const known = new Set(existing.filter(isFolderSource).map((src) => src.path))
  const ids = new Set(existing.filter(isFolderSource).map((src) => folderSourceId(src.path)))
  const out: string[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    if (row.kind !== "folder" || typeof row.path !== "string") continue
    if (typeof row.id === "string" && ids.has(row.id)) continue
    if (!known.has(row.path)) out.push(row.path)
  }
  return [...new Set(out)].slice(0, MAX_SOURCES)
}

/**
 * Clean a list sent by the panel: known or valid URLs and folders only, no
 * duplicates, capped length. `existing` is the list the rows were read from;
 * `checkedFolders` maps new folder paths (as sent) to their checked real path.
 */
export function sanitizeSources(
  raw: unknown,
  existing: SourceRow[] = [],
  checkedFolders: Map<string, string> = new Map(),
): SourceRow[] | null {
  if (!Array.isArray(raw)) return null
  const addons = existing.filter(isAddonSource)
  const folders = existing.filter(isFolderSource)
  const out: SourceRow[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const name =
      typeof row.name === "string" && row.name.trim()
        ? row.name.trim().slice(0, 80)
        : undefined
    if (row.kind === "folder") {
      const folder = resolveRowFolder(row, folders, checkedFolders)
      if (!folder || seen.has(`folder:${folder}`)) continue
      seen.add(`folder:${folder}`)
      out.push({ kind: "folder", path: folder, enabled: row.enabled !== false, ...(name ? { name } : {}) })
    } else {
      const url = resolveRowUrl(row, addons)
      if (!url || seen.has(url)) continue
      seen.add(url)
      out.push({ url, enabled: row.enabled !== false, ...(name ? { name } : {}) })
    }
    if (out.length >= MAX_SOURCES) break
  }
  return out
}

// ---- Keeping addon keys out of sight ----------------------------------------
//
// Debrid addons put the user's API key in the URL path (for example
// ".../realdebrid=KEY/..." or a long base64 config). The API and the log show
// a redacted URL; the full one stays in the store and is only used to fetch.

const REDACTED = "…"
/** Torrentio options that describe the setup rather than hold a secret. */
const SAFE_CONFIG_KEYS = new Set([
  "providers",
  "sort",
  "qualityfilter",
  "sizefilter",
  "language",
  "limit",
  "debridoptions",
])

function looksLikeToken(text: string): boolean {
  if (text.length >= 24) return true
  return text.length >= 16 && /\d/.test(text) && /[a-z]/i.test(text)
}

function redactSegment(segment: string): string {
  if (!segment) return segment
  let text = segment
  try {
    text = decodeURIComponent(segment)
  } catch {
    // Keep the raw segment.
  }
  if (!text.includes("=")) return looksLikeToken(text) ? REDACTED : segment
  return text
    .split("|")
    .map((pair) => {
      const eq = pair.indexOf("=")
      if (eq < 0) return looksLikeToken(pair) ? REDACTED : pair
      const key = pair.slice(0, eq)
      return SAFE_CONFIG_KEYS.has(key.toLowerCase()) ? pair : `${key}=${REDACTED}`
    })
    .join("|")
}

/** Scheme and host, with any part of the path that may be a key replaced by "…". */
export function redactAddonUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return REDACTED
  }
  const path = url.pathname.split("/").map(redactSegment).join("/")
  return `${url.protocol}//${url.host}${path === "/" ? "" : path}`
}

export type PublicAddonSource = StreamSource & { id: string }
export type PublicFolderSource = FolderSource & { id: string }
export type PublicSource = PublicAddonSource | PublicFolderSource

/**
 * What the API shows for a source: its id and, for an addon, a redacted URL.
 * A folder's path is local information but not a secret (the PIN covers it).
 */
export function publicSource(source: SourceRow): PublicSource
// Last, so `addons.map(publicSource)` keeps the addon type.
export function publicSource(source: StreamSource): PublicAddonSource
export function publicSource(source: SourceRow): PublicSource {
  if (isFolderSource(source)) return { ...source, id: folderSourceId(source.path) }
  return { ...source, id: sourceId(source.url), url: redactAddonUrl(source.url) }
}

// ---- Fetching from addons safely ---------------------------------------------
//
// An addon URL is typed by whoever opens the panel. Without these checks the
// server could be pointed at the router, a NAS admin page or a cloud metadata
// address, and the error messages would tell which ports are open.

const blocked = new net.BlockList()
for (const [net4, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(net4, prefix, "ipv4")
}
for (const [net6, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net6, prefix, "ipv6")
}
// No rule is needed for IPv4-mapped IPv6 (::ffff:127.0.0.1): BlockList checks
// those against the IPv4 ranges above. A ::ffff:0:0/96 rule would instead
// match every IPv4 address.

/** True for loopback, private, link-local, CGNAT and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address)
  if (family === 4) return blocked.check(address, "ipv4")
  if (family === 6) return blocked.check(address, "ipv6")
  return true
}

class AddonFetchError extends Error {}

/** Refuse a URL whose scheme or address isn't allowed for an addon. */
export async function assertAddonHostAllowed(raw: string, trusted = false): Promise<void> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new AddonFetchError("bad url")
  }
  const local = trusted || localAddonsAllowed()
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new AddonFetchError("scheme not allowed")
  }
  if (url.username || url.password) throw new AddonFetchError("credentials in url")
  if (local) return
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const addresses = net.isIP(host)
    ? [host]
    : (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new AddonFetchError("address not allowed")
  }
}

/** Read at most `limit` bytes of a response as text. */
async function readCapped(res: Response, limit: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => undefined)
    throw new AddonFetchError("response too large")
  }
  if (!res.body) return ""
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => undefined)
      throw new AddonFetchError("response too large")
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/**
 * GET an addon's JSON. Every hop of a redirect is checked like the first
 * (fetch's own redirect handling would follow one to a private address), and
 * the whole thing has one timeout and a size cap.
 * Throws on any failure; the message is for the log, never for the panel.
 */
export async function fetchAddonJson(
  raw: string,
  options: { timeoutMs: number; trusted?: boolean },
): Promise<unknown> {
  const signal = AbortSignal.timeout(options.timeoutMs)
  let current = raw
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertAddonHostAllowed(current, options.trusted)
    const res = await fetch(current, { cache: "no-store", redirect: "manual", signal })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")
      await res.body?.cancel().catch(() => undefined)
      if (!location) throw new AddonFetchError(`redirect ${res.status} without location`)
      current = new URL(location, current).toString()
      continue
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      throw new AddonFetchError(`status ${res.status}`)
    }
    const text = await readCapped(res, MAX_ADDON_JSON_BYTES)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new AddonFetchError("not json")
    }
  }
  throw new AddonFetchError("too many redirects")
}

type ManifestCheck =
  | { ok: true; name: string }
  | { ok: false; error: string }

/** Confirm an addon exists and serves streams before it is added. */
export async function checkAddon(base: string): Promise<ManifestCheck> {
  let manifest: { name?: unknown; resources?: unknown } | null
  try {
    manifest = (await fetchAddonJson(`${base}/manifest.json`, {
      timeoutMs: 8_000,
      trusted: trustedAddonUrls().has(base),
    })) as typeof manifest
  } catch {
    return { ok: false, error: NOT_AN_ADDON }
  }
  if (!manifest || typeof manifest !== "object") return { ok: false, error: NOT_AN_ADDON }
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
