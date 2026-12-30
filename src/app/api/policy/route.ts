import { activeChannel, channelPolicy } from "@/lib/channels"
import { publicPolicy } from "@/lib/client-store"
import { stopPresence } from "@/lib/discord"
import { hostedRoute } from "@/lib/hosted-api"
import { logEvent } from "@/lib/log"
import { clearEpisodeCache, refreshPresence } from "@/lib/orchestrator"
import { cleanLanguageList } from "@/lib/playback-prefs"
import { rejectCrossSite } from "@/lib/request-guard"
import { effectiveBinge } from "@/lib/show-settings"
import { readStore, updateStore } from "@/lib/store"
import { setStayAwake } from "@/lib/stremio"
import { tmdbCredentials } from "@/lib/tmdb-api"
import type { PlaybackPolicy } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = hostedRoute(async () => {
  const store = await readStore()
  return Response.json({ policy: publicPolicy(store.policy) })
})

async function validToken(key: string) {
  const credentials = tmdbCredentials(key)
  const url = new URL("https://api.themoviedb.org/3/configuration")
  const headers: Record<string, string> = {}
  if ("apiKey" in credentials) url.searchParams.set("api_key", credentials.apiKey)
  else headers.Authorization = `Bearer ${credentials.token}`
  const response = await fetch(url.href, {
    headers,
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
    redirect: "error",
  }).catch(() => null)
  return response?.ok
}

export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 })
  }
  const body = pickPolicy(raw)
  if ("tmdbKey" in raw) {
    const key = typeof raw.tmdbKey === "string" ? raw.tmdbKey.trim() : null
    if (key === null || (key && !(await validToken(key)))) {
      return Response.json({ error: "invalid_tmdb_key" }, { status: 400 })
    }
    body.tmdbKey = key || undefined
  }
  let resized = false
  let prevPresence = false
  const store = await updateStore((s) => {
    const prevSkip = s.policy.skipSpecials
    resized = body.lineupHours !== undefined && body.lineupHours !== s.policy.lineupHours
    prevPresence = !!s.policy.discordPresence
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
    // A lower binge count applies to the binge under way, too, unless that
    // show (or the active channel) has its own count.
    const playing = s.shows.find((show) => show.id === s.runtime.nowPlaying?.showId)
    s.runtime.bingeRemaining = Math.min(
      s.runtime.bingeRemaining,
      effectiveBinge(playing, channelPolicy(s.policy, activeChannel(s))) - 1,
    )
    if (body.skipSpecials !== undefined && body.skipSpecials !== prevSkip) {
      clearEpisodeCache()
    }
  })
  // Stay-awake changed while TV mode runs: hold or release sleep now, not at
  // the next Start or Stop.
  if (body.stayAwake !== undefined && store.runtime.running) {
    void setStayAwake(store.policy.stayAwake).catch((err: unknown) =>
      logEvent("policy", "stay-awake change failed", {
        error: err instanceof Error ? err.message : String(err),
      }),
    )
  }
  // Discord presence turned on or off: show or clear it now, not at the next episode.
  const presence = !!store.policy.discordPresence
  if (body.discordPresence !== undefined && presence !== prevPresence) {
    try {
      if (presence) refreshPresence(store)
      else stopPresence()
    } catch (err) {
      logEvent("policy", "discord presence change failed", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (resized && store.lineups?.length) {
    const { ensureLineup } = await import("@/lib/lineup")
    await Promise.allSettled(store.lineups.map(({ channelId }) => ensureLineup(channelId)))
  }
  return Response.json({ policy: publicPolicy(store.policy) })
})

const BOOLEAN_KEYS = [
  "skipSpecials",
  "stayAwake",
  "autoConfirmStream",
  "mockLaunch",
  "subtitles",
  "upNext",
  "discordPresence",
  "localOnly",
  "skipFiller",
  "skipRecaps",
] as const satisfies readonly (keyof PlaybackPolicy)[]

/** Keep only known settings with the right types, so a bad request can't corrupt the store. */
function pickPolicy(raw: Record<string, unknown>): Partial<PlaybackPolicy> {
  const out: Partial<PlaybackPolicy> = {}
  const hours = raw.lineupHours
  if (hours === 2 || hours === 3 || hours === 4 || hours === 6) out.lineupHours = hours
  for (const key of BOOLEAN_KEYS) {
    if (typeof raw[key] === "boolean") out[key] = raw[key]
  }
  if (raw.mode === "random-episode" || raw.mode === "continue-then-hop") out.mode = raw.mode
  if (raw.audioPreference === "original" || raw.audioPreference === "dub") {
    out.audioPreference = raw.audioPreference
  }
  if (raw.skipIntros === "off" || raw.skipIntros === "button" || raw.skipIntros === "auto") {
    out.skipIntros = raw.skipIntros
  }
  if (typeof raw.originalAudio === "string") {
    out.originalAudio = cleanLanguageList(raw.originalAudio, "")
  }
  if (typeof raw.subtitleLanguages === "string") {
    out.subtitleLanguages = cleanLanguageList(raw.subtitleLanguages)
  }
  if (typeof raw.bingeCount === "number") out.bingeCount = raw.bingeCount
  if (typeof raw.advanceBufferMinutes === "number") {
    out.advanceBufferMinutes = raw.advanceBufferMinutes
  }
  return out
}

function clampInt(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(Number(value) || min)))
}
