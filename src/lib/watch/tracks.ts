import type { Lineup, LineupEntry } from "@/lib/lineup-contract"
import type { StreamAudioTrack, StreamSubtitle } from "@/lib/local-api-contract"
import type { AllowlistedShow, NowPlaying, PlaybackPolicy } from "@/lib/types"

export type TrackPolicy = Pick<PlaybackPolicy, "subtitles" | "subtitleLanguages" | "audioPreference" | "originalAudio">

const ALIASES: Record<string, string> = { english: "en", enm: "en", enus: "en", japanese: "ja" }

/** "eng", "en-US" and "English" are all "en". Empty when the file doesn't say. */
export function language(code: string | undefined): string {
  const head = code?.trim().toLowerCase().split(/[-_]/)[0] ?? ""
  if (!head || head === "und") return ""
  if (ALIASES[head]) return ALIASES[head]
  try {
    return new Intl.Locale(head).language
  } catch {
    return head
  }
}

function languageList(list: string): string[] {
  return [...new Set(list.split(/[\s,]+/).map(language).filter(Boolean))]
}

const PARTIAL = /sign|song|forced/i

type Track = { lang?: string; title?: string; default: boolean }

function best<T extends Track>(tracks: T[], rank: (track: T) => number): T | null {
  return tracks.reduce<T | null>((pick, track) => (pick === null || rank(track) > rank(pick) ? track : pick), null)
}

export function pickSubtitle(tracks: StreamSubtitle[], policy: TrackPolicy): StreamSubtitle | null {
  if (!policy.subtitles) return null
  const dub = policy.audioPreference === "dub"
  const rank = (t: StreamSubtitle) => (PARTIAL.test(t.title ?? "") === dub ? 2 : 0) + (t.default ? 1 : 0)
  for (const wanted of languageList(policy.subtitleLanguages)) {
    const found = best(tracks.filter((t) => language(t.lang) === wanted), rank)
    if (found) return found
  }
  return best(tracks.filter((t) => !language(t.lang)), rank)
}

export function pickAudio(tracks: StreamAudioTrack[], policy: TrackPolicy): StreamAudioTrack | null {
  const original = languageList(policy.originalAudio)
  const wanted = policy.audioPreference === "dub" ? ["en", ...original] : original
  const rank = (t: StreamAudioTrack) => (/commentary/i.test(t.title ?? "") ? 0 : 2) + (t.default ? 1 : 0)
  for (const lang of wanted) {
    const found = best(tracks.filter((t) => language(t.lang) === lang), rank)
    if (found) return found
  }
  return tracks.find((t) => t.default) ?? tracks[0] ?? null
}

export type TrackLabel = { name: string; detail: string }

function label(track: { lang?: string; title?: string }, index: number, extra: string[]): TrackLabel {
  const code = language(track.lang)
  let named: string | undefined
  try {
    named = code ? new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(code) : undefined
  } catch {
    named = undefined
  }
  const title = track.title && track.title !== named ? track.title : undefined
  return {
    name: named ?? track.title ?? `Track ${index + 1}`,
    detail: [named ? title : undefined, ...extra].filter(Boolean).join(" · "),
  }
}

export function subtitleLabel(track: StreamSubtitle, index: number): TrackLabel {
  return label(track, index, [track.format === "ass" ? "ASS" : "Text"])
}

const CHANNELS: Record<number, string> = { 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" }

export function audioLabel(track: StreamAudioTrack, index: number): TrackLabel {
  const channels = track.channels ? [CHANNELS[track.channels] ?? `${track.channels} channels`] : []
  return label(track, index, channels)
}

export type UpNextRow = {
  key: string
  showId: string
  name: string
  poster?: string
  label: string
  minutes: number
}

function episodeLabel(season: number | null, episodes: number[]): string {
  const prefix = season === null ? "E" : `S${season}E`
  if (episodes.length === 0) return ""
  if (episodes.length === 1) return `${prefix}${episodes[0]}`
  return `${prefix}${episodes[0]}–${episodes[episodes.length - 1]}`
}

function numbers(entry: LineupEntry): number[] {
  if (entry.episodeNumbers?.length) return entry.episodeNumbers
  const { startEpisode, endEpisode } = entry
  if (startEpisode === null) return []
  const end = endEpisode ?? startEpisode
  return Array.from({ length: Math.max(1, end - startEpisode + 1) }, (_, i) => startEpisode + i)
}

/** The rest of the batch that is playing, one row per episode, then the queued batches. */
export function upNextRows(
  lineup: Pick<Lineup, "entries"> | null,
  np: Pick<NowPlaying, "showId" | "episodeId"> | null,
  shows: AllowlistedShow[],
): UpNextRow[] {
  const rows: UpNextRow[] = []
  for (const entry of lineup?.entries ?? []) {
    const show = shows.find((s) => s.id === entry.showId)
    const base = { showId: entry.showId, name: show?.name ?? "", poster: show?.poster }
    const film = entry.kind === "movie"
    if (entry.status === "playing") {
      const at = np ? entry.episodeIds.indexOf(np.episodeId) : -1
      const episodes = numbers(entry)
      for (let i = at + 1; at >= 0 && i < entry.episodeIds.length; i++) {
        rows.push({
          ...base,
          key: `${entry.id}:${entry.episodeIds[i]}`,
          label: episodeLabel(entry.season, episodes.slice(i, i + 1)),
          minutes: show?.runtimeMinutes ?? Math.round(entry.durationMinutes / entry.episodeIds.length),
        })
      }
      continue
    }
    rows.push({
      ...base,
      key: entry.id,
      label: film ? "Film" : episodeLabel(entry.season, numbers(entry)),
      minutes: entry.durationMinutes,
    })
  }
  return rows
}
