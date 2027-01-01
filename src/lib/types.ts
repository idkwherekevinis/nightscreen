import type { Lineup, LineupHours } from "./lineup-contract"

export type Episode = {
  id: string
  season: number
  episode: number
  name: string
  runtimeMinutes?: number
}

export type MediaKind = "series" | "movie"

/** Skipping openings, endings and recaps: off, a prompt in mpv, or on its own. */
export type SkipIntroMode = "off" | "button" | "auto"

/** An opening, ending or recap in the episode playing, in seconds. */
export type SkipRange = { kind: "op" | "ed" | "recap"; start: number; end: number }

/** How one show picks its episodes: shuffled, or one after another. */
export type EpisodeOrder = "random" | "inOrder"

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
  /**
   * Per-show settings. Each is optional; missing means "follow Behavior", so
   * shelves and stores from before these existed play exactly as they did.
   */
  /** Only these seasons. Wins over fromSeason/toSeason when both are set. */
  seasons?: number[]
  /** First season to pick from (inclusive). */
  fromSeason?: number
  /** Last season to pick from (inclusive). */
  toSeason?: number
  /** Overrides Behavior's episode picking for this show. */
  order?: EpisodeOrder
  /** Overrides Behavior's "episodes before hopping shows" for this show. */
  bingeCount?: number
  /** Episode ids never to pick again ("Not this one" → Never). */
  excludedEpisodes?: string[]
  /**
   * Other names the show goes by (romaji, English), used to match files in
   * your own folders. Missing: only `name` is used.
   */
  aliases?: string[]
}

export type PlaybackPolicy = {
  lineupHours: LineupHours
  tmdbKey?: string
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
  /** "original" prefers the original-language track with subtitles; "dub" prefers English audio. */
  audioPreference: "original" | "dub"
  /**
   * Language codes (mpv format) of the original audio, in order. Empty: the
   * file's own default track, which is the original language for most releases.
   */
  originalAudio: string
  /** Show subtitles at all. */
  subtitles: boolean
  /** Subtitle languages in order, as mpv language codes (comma-separated). */
  subtitleLanguages: string
  /** Show "Up next: …" in mpv about a minute before an episode ends. */
  upNext: boolean
  /**
   * Show what's playing as Discord Rich Presence (needs
   * NIGHTSCREEN_DISCORD_CLIENT_ID). Missing in older stores: off.
   */
  discordPresence?: boolean
  /**
   * Skip openings, endings and recaps with AniSkip's timestamps: "button"
   * shows a prompt in mpv, "auto" jumps past them. Missing in older stores:
   * "button".
   */
  skipIntros?: SkipIntroMode
  /** Leave out episodes MyAnimeList marks as filler (via Jikan). Missing in older stores: off. */
  skipFiller?: boolean
  /** Leave out episodes MyAnimeList marks as recaps (via Jikan). Missing in older stores: off. */
  skipRecaps?: boolean
  /**
   * Pick only episodes you have as files in a folder source, for shows that
   * have any. Missing in older stores: off. (With no addons turned on, only
   * local episodes can play anyway.)
   */
  localOnly?: boolean
  /**
   * Monitor mpv opens fullscreen on (`Display.id`). `null` or missing: automatic
   * (mpv picks). An id that is not currently connected is kept; playback then
   * falls back to automatic until that monitor is back.
   */
  openOn?: string | null
}

/** A connected monitor. `id` is the name mpv takes with `--screen-name`. */
export type Display = {
  /**
   * The name mpv takes (`DP-1` on Linux; on macOS the display name, or
   * `Name (serial)` when two displays share a name).
   */
  id: string
  /**
   * Human label, e.g. the monitor model from EDID; falls back to `id`.
   * When two connected displays would share a label, each gets ` · <id>`.
   */
  label: string
  primary: boolean
}

/** GET and PUT /api/displays. */
export type DisplaysResponse = {
  displays: Display[]
  /** Saved choice; `null` is automatic. */
  openOn: string | null
}

export type NowPlaying = {
  showId: string
  showName: string
  imdbId: string
  episodeId: string
  season: number
  episode: number
  episodeName: string
  /** "S2E5" for an episode, "Film · 1999" for a film (see labels.ts). */
  label: string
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
  /**
   * When this episode last played before this launch (epoch ms; null: never),
   * set when the launch is recorded in the play history. "Skip" puts it back,
   * so a skipped episode doesn't count as watched.
   */
  playedBefore?: number | null
  /**
   * Openings, endings and recaps found for this episode (AniSkip), when
   * skipping is on. The remote shows a Skip key while mpv is inside one.
   */
  skips?: SkipRange[]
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
  /**
   * The channel picks come from (see channels.ts). null or missing: the
   * implicit "Everything" channel, every show that is on, as before channels.
   */
  activeChannelId?: string | null
}

export type ResumePoint = {
  showId: string
  episodeId: string
  season: number
  episode: number
  episodeName: string
  label: string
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

/** A Stremio addon that answers /stream requests. Rows without `kind` are addons. */
export type StreamSource = {
  kind?: "addon"
  /** Stable id for the row (hash of the full URL), sent by the API. */
  id?: string
  /** Addon base URL, without /manifest.json. The API sends it redacted. */
  url: string
  /** Name from the addon's manifest, when known. */
  name?: string
  enabled: boolean
}

/** A folder of your own video files on this computer. Asked before any addon. */
export type FolderSource = {
  kind: "folder"
  /** Stable id for the row (hash of the path), sent by the API. */
  id?: string
  /** Absolute path of the folder, as resolved when it was added. */
  path: string
  name?: string
  enabled: boolean
}

/** One row of the Stream sources list: an addon or a folder. */
export type SourceRow = StreamSource | FolderSource

/**
 * A named selection of shows from the shelf, with optional overrides of
 * Behavior. A show's own settings still win over these (show > channel >
 * Behavior). Missing overrides follow Behavior.
 */
export type Channel = {
  /** Stable id, made when the channel is created. */
  id: string
  /** 1 to 40 characters, unique (case ignored). */
  name: string
  /** IMDb ids of shows on the shelf. A show still has to be on to play. */
  showIds: string[]
  /** Episodes in a row before hopping shows, for shows without their own. */
  bingeCount?: number
  /** Random or in order, for shows without their own. */
  order?: EpisodeOrder
  /** Skip season 0 in this channel. */
  skipSpecials?: boolean
}

export type AppStore = {
  lineups?: Lineup[]
  upcomingMatches?: Record<string, string>
  shows: AllowlistedShow[]
  /**
   * Channels made in the panel. Missing (stores from before channels): only
   * the implicit "Everything" channel exists.
   */
  channels?: Channel[]
  /**
   * Stream addons and folders chosen in the panel. Missing means "use the
   * built-in list", so existing installs keep working exactly as before.
   */
  sources?: SourceRow[]
  policy: PlaybackPolicy
  runtime: TvRuntime
  /** Last episode id played per show, for continue mode. */
  progress: Record<string, string>
  /**
   * When each episode last played, per show (show id → episode id → epoch ms),
   * newest PLAY_HISTORY_LIMIT per show. Smart shuffle uses it to favour
   * episodes you haven't seen lately. Missing in stores from older versions.
   */
  history?: PlayHistory
}

export type PlayHistory = Record<string, Record<string, number>>

export const DEFAULT_POLICY: PlaybackPolicy = {
  lineupHours: 4,
  bingeCount: 3,
  mode: "random-episode",
  skipSpecials: true,
  advanceBufferMinutes: 0,
  stayAwake: true,
  autoConfirmStream: true,
  mockLaunch: false,
  audioPreference: "original",
  originalAudio: "",
  subtitles: true,
  subtitleLanguages: "eng,en,enm,enUS,en-US,english",
  upNext: true,
  discordPresence: false,
  skipIntros: "button",
  openOn: null,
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
  history: {},
}
