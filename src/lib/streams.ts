export type AddonStream = {
  name?: string
  title?: string
  description?: string
  url?: string
  infoHash?: string
  fileIdx?: number
  externalUrl?: string
  behaviorHints?: {
    filename?: string
    bingeGroup?: string
  }
}

const SERVER =
  process.env.NIGHTSCREEN_STREAM_SERVER?.replace(/\/$/, "") ||
  "http://127.0.0.1:11470"

/** Public Stremio stream addon bases (Torrentio + anime-leaning provider sets). */
function streamAddonBases(): string[] {
  const fromEnv = (process.env.NIGHTSCREEN_STREAM_ADDONS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean)

  const defaults = [
    process.env.NIGHTSCREEN_TORRENTIO_URL?.replace(/\/$/, "") ||
      "https://torrentio.strem.fun",
    // Anime trackers first — better for Tokyo Ghoul / dual-audio packs
    "https://torrentio.strem.fun/providers=nyaasi,tokyotosho,anidex,nyaapantsu,magnetdl,1337x,thepiratebay,torrentgalaxy,eztv",
    "https://torrentio.strem.fun/providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,magnetdl,horriblesubs,nyaasi,tokyotosho,anidex",
  ]

  return [...new Set([...fromEnv, ...defaults])]
}

function isPlayableStream(stream: AddonStream): boolean {
  if (!stream.infoHash && !stream.url) return false
  const blob = `${stream.name ?? ""} ${stream.title ?? ""} ${stream.description ?? ""}`.toLowerCase()
  if (blob.includes("configure") || blob.includes("reconfigure")) return false
  if (blob.includes("[❌]")) return false
  return true
}

function streamDedupeKey(stream: AddonStream): string {
  if (stream.infoHash) {
    return `ih:${stream.infoHash.toLowerCase()}:${stream.fileIdx ?? 0}`
  }
  return `url:${stream.url}`
}

async function fetchFromAddon(
  base: string,
  imdbId: string,
  season: number,
  episode: number,
): Promise<AddonStream[]> {
  const id = `${imdbId}:${season}:${episode}`
  const url = `${base}/stream/series/${encodeURIComponent(id)}.json`
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) return []
    const data = (await res.json()) as { streams?: AddonStream[] }
    return (data.streams ?? []).filter(isPlayableStream)
  } catch {
    return []
  }
}

/** Query several addons in parallel; first playable wins ordering (addon order + their sort). */
export async function fetchSeriesStreams(
  imdbId: string,
  season: number,
  episode: number,
): Promise<AddonStream[]> {
  const bases = streamAddonBases()
  const batches = await Promise.all(
    bases.map((base) => fetchFromAddon(base, imdbId, season, episode)),
  )

  const seen = new Set<string>()
  const merged: AddonStream[] = []
  for (const batch of batches) {
    for (const stream of batch) {
      const key = streamDedupeKey(stream)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(stream)
    }
  }
  return merged
}

/** First stream in the merged list = "top". */
export function pickTopStream(streams: AddonStream[]): AddonStream | null {
  return streams[0] ?? null
}

export async function resolvePlayableUrl(stream: AddonStream): Promise<string> {
  if (stream.url && !stream.infoHash) return stream.url

  const infoHash = stream.infoHash?.toLowerCase()
  if (!infoHash) {
    if (stream.url) return stream.url
    throw new Error("Top stream has neither url nor infoHash")
  }

  const fileIdx = stream.fileIdx ?? 0

  const createRes = await fetch(`${SERVER}/${infoHash}/create`, {
    method: "GET",
    cache: "no-store",
  })
  if (!createRes.ok) {
    const body = await createRes.text().catch(() => "")
    throw new Error(
      `Streaming server create failed (${createRes.status})${body ? `: ${body.slice(0, 120)}` : ""}`,
    )
  }

  return `${SERVER}/${infoHash}/${fileIdx}`
}

/** Try top N streams until one creates successfully. */
export async function resolveFirstPlayable(
  streams: AddonStream[],
  maxAttempts = 5,
): Promise<{ stream: AddonStream; playUrl: string } | null> {
  for (const stream of streams.slice(0, maxAttempts)) {
    try {
      const playUrl = await resolvePlayableUrl(stream)
      return { stream, playUrl }
    } catch {
      // try next
    }
  }
  return null
}

export function streamLabel(stream: AddonStream): string {
  return (
    stream.title?.split("\n")[0]?.trim() ||
    stream.name ||
    stream.behaviorHints?.filename ||
    stream.infoHash ||
    "stream"
  )
}
