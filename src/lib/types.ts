export type Episode = {
  id: string
  season: number
  episode: number
  name: string
  runtimeMinutes?: number
}

export type MediaKind = "series" | "movie"

export type AllowlistedShow = {
  id: string
  imdbId: string
  name: string
  /** Series episode, or a single film. Missing values are series. */
  kind?: MediaKind
  poster?: string
  background?: string
  year?: string
  runtimeMinutes: number
  enabled: boolean
  weight: number
  episodeCount: number
  addedAt: string
}

export type PlaybackPolicy = {
  /** Episodes to binge within one show before hopping to another. */
  bingeCount: number
  /** Prefer picking a random episode vs continuing from last. */
  mode: "random-episode" | "continue-then-hop"
  /** Skip season 0 / specials. */
  skipSpecials: boolean
  /** Extra minutes after runtime before auto-advancing. */
  advanceBufferMinutes: number
  /** Keep the laptop awake while TV mode is on. */
  stayAwake: boolean
  /** After opening Stremio, send Enter to pick the first stream (needs xdotool). */
  autoConfirmStream: boolean
  /** Log launches instead of opening Stremio (useful in cloud / headless). */
  mockLaunch: boolean
  /** "original" prefers the Japanese track with subtitles; "dub" prefers English audio. */
  audioPreference: "original" | "dub"
  /** Show subtitles at all. */
  subtitles: boolean
  /** Subtitle languages in order, as mpv language codes (comma-separated). */
  subtitleLanguages: string
}

export type NowPlaying = {
  showId: string
  showName: string
  imdbId: string
  episodeId: string
  season: number
  episode: number
  episodeName: string
  deepLink: string
  startedAt: string
  advanceAt: string
  poster?: string
  /** Seconds into the episode where playback started, when resuming. */
  resumedFromSec?: number
  /**
   * Tags the mpv started for this episode. mpv's exit report carries it back,
   * so a report from an older mpv (still open while Next resolves a stream)
   * can't stop or skip the episode that replaced it.
   */
  launchId?: string
  /** True once mpv has been started for this episode (its position is this episode's). */
  playerStarted?: boolean
}

export type LaunchLogEntry = {
  at: string
  deepLink: string
  showName: string
  episodeLabel: string
  mock: boolean
  ok: boolean
  detail?: string
}

export type TvRuntime = {
  running: boolean
  startedAt?: string
  nowPlaying: NowPlaying | null
  bingeRemaining: number
  lastError?: string
  /** A neutral note for the panel, such as why TV mode stopped. */
  notice?: string
  /** Sleep timer: stop at a time, or when the current episode ends. */
  sleep?: SleepTimer
  /** Where playback was stopped, so the next Start can pick up there. */
  resume?: ResumePoint
  recentLaunches: LaunchLogEntry[]
}

export type ResumePoint = {
  showId: string
  episodeId: string
  season: number
  episode: number
  episodeName: string
  /** Seconds into the episode. */
  positionSec: number
  savedAt: string
}

export type SleepTimer = {
  /** ISO time to stop at. */
  at?: string
  /** Stop when the episode that is playing finishes. */
  afterEpisode?: boolean
}

/** A Stremio addon that answers /stream requests. */
export type StreamSource = {
  /** Stable id for the row (hash of the full URL), sent by the API. */
  id?: string
  /** Addon base URL, without /manifest.json. The API sends it redacted. */
  url: string
  /** Name from the addon's manifest, when known. */
  name?: string
  enabled: boolean
}

export type AppStore = {
  shows: AllowlistedShow[]
  /**
   * Stream addons chosen in the panel. Missing means "use the built-in list",
   * so existing installs keep working exactly as before.
   */
  sources?: StreamSource[]
  policy: PlaybackPolicy
  runtime: TvRuntime
  /** Last episode id played per show, for continue mode. */
  progress: Record<string, string>
}

export const DEFAULT_POLICY: PlaybackPolicy = {
  bingeCount: 3,
  mode: "random-episode",
  skipSpecials: true,
  advanceBufferMinutes: 0,
  stayAwake: true,
  autoConfirmStream: true,
  mockLaunch: false,
  audioPreference: "original",
  subtitles: true,
  subtitleLanguages: "eng,en,enm,enUS,en-US,english",
}

export const DEFAULT_STORE: AppStore = {
  shows: [],
  policy: DEFAULT_POLICY,
  runtime: {
    running: false,
    nowPlaying: null,
    bingeRemaining: 0,
    recentLaunches: [],
  },
  progress: {},
}
