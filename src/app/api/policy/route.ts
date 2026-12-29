import { activeChannel, channelPolicy } from "@/lib/channels"
import { stopPresence } from "@/lib/discord"
import { hostedRoute } from "@/lib/hosted-api"
import { logEvent } from "@/lib/log"
import { clearEpisodeCache, refreshPresence } from "@/lib/orchestrator"
import { cleanLanguageList } from "@/lib/playback-prefs"
import { rejectCrossSite } from "@/lib/request-guard"
import { effectiveBinge } from "@/lib/show-settings"
import { readStore, updateStore } from "@/lib/store"
import { setStayAwake } from "@/lib/stremio"
import type { PlaybackPolicy } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = hostedRoute(async () => {
  const store = await readStore()
  return Response.json({ policy: store.policy })
})

export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 })
  }
  const body = pickPolicy(raw)
  let prevPresence = false
  const store = await updateStore((s) => {
    const prevSkip = s.policy.skipSpecials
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
  return Response.json({ policy: store.policy })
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
