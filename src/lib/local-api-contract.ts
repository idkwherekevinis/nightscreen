/**
 * Shared, type-only contract for the hosted frontend.
 * See docs/local-api-contract.md. Existing local routes keep their legacy behavior.
 */
import type {
  AllowlistedShow, AppStore, Channel, DisplaysResponse, PlaybackPolicy, SourceRow,
} from "./types"
import type { SettingsPatch } from "./show-settings"
import type { ChannelPatch } from "./channels"
import type { ShelfFile } from "./shelf-file"
import type { FolderSummary } from "./local-library"
import type { PublicSource } from "./sources"
import type { PlaybackState } from "./mpv-ipc"
import type { ScreenStatus } from "./screen"
import type { HealthReport } from "./health"
import type { DiscoverHit, DiscoverQuery } from "./discover"
import type { CinemetaSearchHit } from "./cinemeta"
import type {
  ActionResponse, AutostartRequest, AutostartResponse, PairingTokenResponse,
  SetupCommands, SetupOs, SetupStatus, TailscaleInstallResponse,
} from "./setup-contract"

import type {
  Lineup, LineupRequest, UpcomingMatchRequest, UpcomingMatchResponse, UpcomingMatchSaved, UpcomingResponse,
} from "./lineup-contract"

export type PublicPolicy = Omit<PlaybackPolicy, "tmdbKey"> & { tmdbKeySet: boolean }
export type ClientStore = Omit<AppStore, "history" | "sources" | "lineups" | "upcomingMatches" | "policy"> & {
  policy: PublicPolicy
  sources?: PublicSource[]
}
export type HostedStatus = ClientStore & {
  /** Phone-remote addresses, as rendered by the local dashboard. */
  remoteUrls: string[]
  /** Checkout folder for manual updates; null for the desktop app. */
  installDir: string | null
  playback: PlaybackStatus
}

/** Who holds the picture. Takeover only: one target at a time. */
export type PlaybackTarget = "mpv" | "browser"

export type ReadyRange = { start: number; end: number }

export type PlaybackStatus = {
  target: PlaybackTarget
  /** Short label the browser sent when it took over, e.g. "iphone". */
  device?: string
  launchId?: string
  startAtSec?: number
  browser?: {
    phase: "preparing" | "ready" | "failed"
    /** Present while preparing or after a successful probe. */
    mode?: "direct" | "hls"
    idle?: boolean
    seekable: boolean
    /** Seconds. Null when the server cannot know (typical for HLS). */
    readyRanges: ReadyRange[] | null
    error?: { code: BrowserErrorCode; message: string }
  }
}

export type BrowserErrorCode =
  | "probe_failed"
  | "hls_failed"
  | "stream_server_down"
  | "no_launch"
  | "stale_launch"
  | "unsupported"
  | "prepare_timeout"

export type PlaybackTargetRequest = {
  target: PlaybackTarget
  device?: string
}

export type StreamProbeRequest = {
  launchId: string
  formats: string[]
  videoCodecs: string[]
  audioCodecs: string[]
  maxAudioChannels: number
}

export type StreamSubtitle = {
  id: string
  lang?: string
  title?: string
  default: boolean
  /**
   * Same-origin URL. ASS/SSA is raw `.ass` at
   * `.../hls/source/subtitle/<id>.ass`, extracted by Nightscreen. Other text
   * tracks use the HLS VTT playlist (`.../hls/subtitle<id>.m3u8`) on hlsv2, or
   * extracted WebVTT (`.../hls/subtitle<id>.vtt`) on the legacy Stremio API.
   * A track is omitted when its body would be empty or an error. Image
   * subtitles (PGS) are omitted.
   */
  url: string
  format: "ass" | "srt" | "vtt" | "text"
}

export type StreamFont = {
  name?: string
  /** Same-origin proxied attachment bytes for JASSUB. */
  url: string
}

export type StreamAudioTrack = {
  id: string
  lang?: string
  title?: string
  channels?: number
  default: boolean
}

export type StreamProbeResponse = {
  mode: "direct" | "hls"
  /**
   * Same-origin URL. Direct: the file or torrent bytes. HLS: one master
   * playlist for Safari native HLS and hls.js. Audio is chosen from the
   * master's alternate audio renditions (hls.audioTrack / Safari audioTracks),
   * not from a query parameter. Legacy remux masters already include those
   * renditions; hlsv2 selects a track by restarting conversion.
   */
  url: string
  subtitles: StreamSubtitle[]
  fonts: StreamFont[]
  audioTracks: StreamAudioTrack[]
  seekable: boolean
  /** Seconds. Null when the server cannot know (typical for HLS). */
  readyRanges: ReadyRange[] | null
  /**
   * Where the browser should start, in seconds. Always present; 0 from the
   * beginning. Stremio HLS has no start offset, so the client must seek here
   * (and can place the scrubber during preparing).
   */
  startAtSec: number
}

export type StreamAudioRequest = {
  launchId: string
  audioTrack: string
}

export type StreamReportRequest =
  | {
      action: "heartbeat"
      launchId: string
      position: number
      duration?: number
      paused: boolean
      buffering: boolean
      volume?: number
    }
  | { action: "ended" | "failed"; launchId: string }
  | { action: "closed"; launchId: string; position?: number; duration?: number }

export type StreamCommand = {
  seq: number
  action: "pause" | "play" | "seek" | "volume" | "skip"
  value?: number
}

export type LocalApiErrorCode =
  | "bad_request"
  | "pairing_required"
  | "pairing_invalid"
  | "pairing_revoked"
  | "code_mismatch"
  | "code_expired"
  | "origin_not_allowed"
  | "localhost_only"
  | "same_origin_only"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "conflict"
  | "idempotency_conflict"
  | "request_in_progress"
  | "request_cancelled"
  | "payload_too_large"
  | "unsupported_media_type"
  | "unprocessable"
  | "host_not_allowed"
  | "api_incompatible"
  | "rate_limited"
  | "internal_error"
  | "setup_failed"
  | "upstream_failed"

export interface LocalApiError {
  error: {
    code: LocalApiErrorCode
    message: string
    retryAfterSeconds?: number
    details?: unknown
  }
}

export interface VersionResponse {
  app: "nightscreen"
  version: string
  apiVersion: number
  minApiVersion: number
  os: SetupOs
  install: "checkout" | "desktop"
}

export interface PairingStartResponse {
  id: string
  /** ISO time, 120 seconds after start. */
  expiresAt: string
}
/**
 * Optional. Six characters from the code alphabet, picked by the hosted site and shown
 * there; the local approve card shows it too so the user can check they match.
 * It is not the secret pairing code, which never leaves this computer.
 */
export interface PairingStartRequest {
  match?: string
}
export interface PairingConfirmRequest {
  id: string
  /**
   * Six characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ; case-insensitive.
   * Omit it to wait (up to 25 seconds) for the click on the local approve card:
   * 200 with the token, 202 { state: "waiting" } to call again, 410 when gone.
   */
  code?: string
}
/** Local approve card only. version comes from GET /api/pairing/pending. */
export interface PairingApproveRequest {
  version: string
}
export type PairingError =
  | { error: LocalApiError["error"] & { code: "code_mismatch" | "code_expired" } }
  | { error: LocalApiError["error"] & { code: "rate_limited"; retryAfterSeconds: number } }

/** Local dashboard only. Never expose this response to the hosted origin. */
export interface PendingPairingQuery {
  since?: string
  /** Seconds, 0–25; default 25. */
  wait?: number
}
export type PendingPairingResponse =
  | {
      version: string
      state: "pending"
      code: string
      match: string | null
      expiresAt: string
      origin: string
      pairedBrowsers: number
    }
  | { version: string; state: "idle" | "paired" | "cancelled" | "expired"; pairedBrowsers: number }

export interface HostedPairingResponse {
  token: string
  expiresAt: null
}
export interface RevokePairingResponse {
  revoked: number
}

export type SourcesResponse = {
  sources: PublicSource[]
  usingDefaults: boolean
  fromEnv: string[]
  folders: FolderSummary[]
}
export type AddSourceRequest =
  | { url: string }
  | { kind?: "folder"; path: string }
  | { rescan: true }

export type TvRequest =
  | { action: "start" | "stop" | "next" | "skip-show" | "replay" }
  | {
      action: "skip" | "never" | "drop-show"
      episodeId?: string
      launchId?: string
    }
  | { action: "sleep"; value: number | "episode" | null }
  | { action: "channel"; channelId: string | null; now?: boolean }

export type PlayerRequest =
  | { action: "pause" | "skip" }
  | { action: "seek" | "volume"; value?: number }

export interface AccessResponse {
  lan: boolean
  pinSet: boolean
  canChange: boolean
  addresses: string[]
}

export interface UpdateStatus {
  state: "idle" | "running" | "restarting" | "error"
  step: "pull" | "install" | "build" | "restart" | null
  log: string
  startedAt: string | null
}

export type WriteReceipt =
  | { state: "pending" }
  | { state: "completed"; status: number; body: unknown }
  | { state: "unknown" }
  | { state: "not_received" }

type None = undefined

/** Key: "METHOD /path". Paths are relative to http://localhost:3847. */
export interface LocalApi {
  "GET /api/version": { request: None; response: VersionResponse }
  "POST /api/pairing/start": { request: PairingStartRequest; response: PairingStartResponse }
  "POST /api/pairing/confirm": { request: PairingConfirmRequest; response: HostedPairingResponse }
  "POST /api/pairing/approve": { request: PairingApproveRequest; response: { approved: true } }
  "GET /api/pairing/pending": { request: PendingPairingQuery; response: PendingPairingResponse }
  "DELETE /api/pairing/pending": { request: None; response: PendingPairingResponse }
  "DELETE /api/pairing": { request: None; response: RevokePairingResponse }
  "GET /api/requests/:key": { request: None; response: WriteReceipt }

  "GET /api/status": { request: None; response: HostedStatus }
  "GET /api/playback": { request: None; response: PlaybackStatus }
  "GET /api/playback/events": { request: None; response: PlaybackStatus }
  "POST /api/playback": { request: PlaybackTargetRequest; response: PlaybackStatus }
  "POST /api/stream/probe": { request: StreamProbeRequest; response: StreamProbeResponse }
  "POST /api/stream/audio": { request: StreamAudioRequest; response: StreamProbeResponse }
  "POST /api/stream/report": { request: StreamReportRequest; response: { ok: true } }
  "GET /api/stream/commands": { request: { launchId: string; after?: number }; response: { commands: StreamCommand[] } }
  "GET /api/stream/:launchId/direct": { request: None; response: unknown }
  "GET /api/stream/:launchId/file": { request: None; response: unknown }
  "GET /api/stream/:launchId/hls/:path": { request: None; response: unknown }
  "GET /api/health": { request: None; response: HealthReport }
  "GET /api/search": { request: { q: string }; response: { results: CinemetaSearchHit[] } }
  "GET /api/discover": { request: DiscoverQuery; response: { results: DiscoverHit[] } }

  "GET /api/shows": { request: None; response: { shows: AllowlistedShow[] } }
  "POST /api/shows": { request: { imdbId: string }; response: { show: AllowlistedShow; shows: AllowlistedShow[] } }
  "PATCH /api/shows/:id": {
    request: SettingsPatch & { enabled?: boolean; weight?: number }
    response: { shows: AllowlistedShow[] }
  }
  "DELETE /api/shows/:id": { request: None; response: { shows: AllowlistedShow[] } }
  "GET /api/shelf": { request: None; response: ShelfFile }
  "POST /api/shelf": {
    request: { shelf: ShelfFile | { shows: AllowlistedShow[] }; mode?: "merge" | "replace" }
    response: { shows: AllowlistedShow[]; channels: Channel[]; added: number; channelsAdded: number; skipped: number; mode: "merge" | "replace" }
  }
  "GET /api/channels": { request: None; response: { channels: Channel[]; activeChannelId: string | null } }
  "POST /api/channels": {
    request: ChannelPatch & { name: string }
    response: ClientStore & { channel: Channel }
  }
  "PATCH /api/channels/:id": { request: ChannelPatch; response: ClientStore & { channel: Channel } }
  "DELETE /api/channels/:id": { request: None; response: ClientStore }

  "GET /api/lineup": { request: { channel?: string }; response: Lineup }
  "PUT /api/lineup": { request: LineupRequest; response: Lineup }
  "GET /api/upcoming": { request: None; response: UpcomingResponse }
  "GET /api/upcoming/match": { request: { q: string }; response: UpcomingMatchResponse }
  "PUT /api/upcoming/match/:showId": { request: UpcomingMatchRequest; response: UpcomingMatchSaved }
  "GET /api/policy": { request: None; response: { policy: PublicPolicy } }
  "PUT /api/policy": { request: Partial<PlaybackPolicy>; response: { policy: PublicPolicy } }
  "GET /api/sources": { request: None; response: SourcesResponse }
  "POST /api/sources": { request: AddSourceRequest; response: SourcesResponse }
  "PUT /api/sources": { request: { sources: SourceRow[] }; response: SourcesResponse }
  "DELETE /api/sources": { request: None; response: SourcesResponse }

  "POST /api/tv": { request: TvRequest; response: ClientStore }
  "GET /api/player": { request: None; response: { playback: PlaybackState | null } }
  "POST /api/player": { request: PlayerRequest; response: { playback: PlaybackState | null } }
  "GET /api/screen": { request: None; response: ScreenStatus }
  "POST /api/screen": { request: { action: "on" | "off" }; response: ScreenStatus }
  "GET /api/displays": { request: None; response: DisplaysResponse }
  "PUT /api/displays": { request: { openOn: string | null }; response: DisplaysResponse }

  "GET /api/access": { request: None; response: AccessResponse }
  "PUT /api/access": { request: { lan?: boolean; pin?: string }; response: AccessResponse }

  "GET /api/setup/status": { request: None; response: SetupStatus }
  "GET /api/setup/commands": { request: None; response: SetupCommands }
  "GET /api/setup/token": { request: None; response: PairingTokenResponse }
  "PUT /api/setup/autostart": { request: AutostartRequest; response: AutostartResponse }
  "POST /api/setup/stremio/:action": { request: Record<string, never>; response: ActionResponse }
  "POST /api/setup/tailscale/install": { request: Record<string, never>; response: TailscaleInstallResponse }
  "POST /api/setup/update": { request: Record<string, never>; response: UpdateStatus }
  "GET /api/setup/update": { request: None; response: UpdateStatus }
}

