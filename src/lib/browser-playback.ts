import { randomBytes, randomUUID } from "crypto"
import fs from "fs"
import { promises as fsp } from "fs"
import path from "path"
import { Readable } from "stream"
import { isPlayableLocalFile } from "@/lib/local-library"
import { logEvent } from "@/lib/log"
import type { PlaybackState } from "@/lib/mpv-ipc"
import { browserHlsSource, HlsSourceError, resetStremioHlsDetection, stremioHlsApi, type HlsProbeBody } from "@/lib/hls-source"
import {
  cachedAssText,
  cachedFontBytes,
  cachedVttText,
  prepareEmbeddedMedia,
  resetEmbeddedMedia,
} from "@/lib/embedded-media"
import { pinPlaying } from "@/lib/stream-engines"
import { STREAM_SERVER } from "@/lib/streams"

/** Who holds the picture: mpv on this computer, or a browser that took over. */
export type PlaybackTarget = "mpv" | "browser"

export type BrowserPhase = "preparing" | "ready" | "failed"

export type BrowserErrorCode =
  | "probe_failed"
  | "hls_failed"
  | "stream_server_down"
  | "no_launch"
  | "stale_launch"
  | "unsupported"
  | "prepare_timeout"

export type BrowserSubtitle = {
  id: string
  lang?: string
  title?: string
  default: boolean
  /** Same-origin proxied subtitle. ASS is raw `.ass`. Other text tracks use a VTT playlist, or WebVTT on legacy. */
  url: string
  format: "ass" | "srt" | "vtt" | "text"
}

export type BrowserFont = {
  name?: string
  url: string
}

export type BrowserAudioTrack = {
  id: string
  lang?: string
  title?: string
  channels?: number
  default: boolean
}

export type ProbeCapabilities = {
  formats: string[]
  videoCodecs: string[]
  audioCodecs: string[]
  maxAudioChannels: number
}

export type ReadyRange = { start: number; end: number }

export type ProbeResult = {
  mode: "direct" | "hls"
  url: string
  subtitles: BrowserSubtitle[]
  fonts: BrowserFont[]
  audioTracks: BrowserAudioTrack[]
  seekable: boolean
  /** Seconds. Null when the server cannot know (typical for HLS). */
  readyRanges: ReadyRange[] | null
  /** Where the browser should start. 0 from the beginning. Always present. */
  startAtSec: number
}

export type BrowserCommand = {
  seq: number
  action: "pause" | "play" | "seek" | "volume" | "skip"
  value?: number
}

export type PlaybackHolder = {
  target: PlaybackTarget
  device?: string
}

type LaunchMedia = {
  launchId: string
  playUrl: string
  local: boolean
  fileKey: string
  recordedAt: number
  hlsId?: string
  probeCaps?: ProbeCapabilities
  startAtSec: number
  audioTrack?: string
  duration?: number | null
  /** Subtitle and font ids whose extracted bodies are cached for this launch. */
  embeddedAss?: string[]
  embeddedVtt?: string[]
  embeddedFonts?: string[]
}

type Heartbeat = {
  launchId: string
  position: number
  duration: number | null
  paused: boolean
  buffering: boolean
  volume: number | null
  at: number
}

type Session = {
  target: PlaybackTarget
  device?: string
  pendingDevice?: string
  pending: boolean
  current: LaunchMedia | null
  previous: LaunchMedia | null
  heartbeat: Heartbeat | null
  phase: BrowserPhase
  mode?: "direct" | "hls"
  seekable: boolean
  readyRanges: ReadyRange[] | null
  idle: boolean
  error?: { code: BrowserErrorCode; message: string }
  commands: BrowserCommand[]
  nextSeq: number
  volume: number
  prepareTimer: ReturnType<typeof setTimeout> | null
  quietTimer: ReturnType<typeof setTimeout> | null
}

const KEEP_PREVIOUS_MS = 2 * 60_000
/** No heartbeat this long: phone locked or tab closed. */
export const QUIET_AFTER_MS = 30_000
/** Preparing (probe, HLS start, first playable data) gives up after this. */
export const PREPARING_TIMEOUT_MS = 60_000
const DEVICE_MAX = 32
const DEVICE_OK = /^[A-Za-z0-9._ -]{1,32}$/
const LAUNCH_OK = /^[A-Za-z0-9-]{1,64}$/
const HLS_ID_OK = /^[A-Za-z0-9_-]{1,128}$/
const HLS_FILE_OK =
  /^(?:master\.m3u8|(?:video|audio|subtitle)\d+\.m3u8|(?:video|audio)\d+\/(?:init\.mp4|segment\d+\.(?:m4s|ts|mp4|aac))|subtitle\d+\/segment\d+\.vtt|subtitle\d+\.vtt|source\/subtitle\/\d+\.(?:ass|srt|vtt)|source\/attachment\/\d+|stream(?:-q-(?:o|\d+)|-\d+)(?:\.m3u8|\/\d+\.ts))$/

const globalForBrowser = globalThis as typeof globalThis & {
  __nightscreenBrowser?: Session
  __nightscreenPlaybackListeners?: Set<(payload: ReturnType<typeof playbackStatusPayload>) => void>
  __nightscreenQuietHook?: (position: number, duration: number | null) => void
  __nightscreenCommitHook?: () => void | Promise<void>
}

function session(): Session {
  if (!globalForBrowser.__nightscreenBrowser) {
    globalForBrowser.__nightscreenBrowser = {
      target: "mpv",
      pending: false,
      current: null,
      previous: null,
      heartbeat: null,
      phase: "preparing",
      seekable: false,
      readyRanges: null,
      idle: false,
      commands: [],
      nextSeq: 1,
      volume: 100,
      prepareTimer: null,
      quietTimer: null,
    }
  }
  return globalForBrowser.__nightscreenBrowser
}

function listeners() {
  return (globalForBrowser.__nightscreenPlaybackListeners ??= new Set())
}

export function onPlaybackStatus(listener: (payload: ReturnType<typeof playbackStatusPayload>) => void): () => void {
  listeners().add(listener)
  return () => listeners().delete(listener)
}

export function setBrowserQuietHook(hook: (position: number, duration: number | null) => void): void {
  globalForBrowser.__nightscreenQuietHook = hook
}

export function setTakeoverCommitHook(hook: () => void | Promise<void>): void {
  globalForBrowser.__nightscreenCommitHook = hook
}

function emitStatus() {
  const payload = playbackStatusPayload()
  for (const listener of listeners()) listener(payload)
}

function clearTimer(key: "prepareTimer" | "quietTimer") {
  const s = session()
  if (s[key]) clearTimeout(s[key]!)
  s[key] = null
}

function armPreparingTimeout() {
  const s = session()
  clearTimer("prepareTimer")
  s.prepareTimer = setTimeout(() => {
    s.prepareTimer = null
    if (s.phase !== "preparing") return
    s.phase = "failed"
    s.error = { code: "prepare_timeout", message: "The browser did not become playable in time" }
    if (s.pending) {
      s.pending = false
      delete s.pendingDevice
    }
    emitStatus()
  }, PREPARING_TIMEOUT_MS)
}

function armQuietWatch() {
  const s = session()
  clearTimer("quietTimer")
  if (s.target !== "browser") return
  s.quietTimer = setTimeout(() => {
    s.quietTimer = null
    if (s.target !== "browser" || !s.heartbeat) return
    if (Date.now() - s.heartbeat.at < QUIET_AFTER_MS) {
      armQuietWatch()
      return
    }
    s.idle = true
    s.heartbeat = { ...s.heartbeat, paused: true, buffering: false }
    globalForBrowser.__nightscreenQuietHook?.(s.heartbeat.position, s.heartbeat.duration)
    emitStatus()
  }, QUIET_AFTER_MS)
}

export function resetBrowserPlayback(): void {
  const s = globalForBrowser.__nightscreenBrowser
  if (s) {
    if (s.prepareTimer) clearTimeout(s.prepareTimer)
    if (s.quietTimer) clearTimeout(s.quietTimer)
  }
  globalForBrowser.__nightscreenBrowser = undefined
  resetStremioHlsDetection()
  resetEmbeddedMedia()
}

export function playbackHolder(): PlaybackHolder {
  const s = session()
  return s.device ? { target: s.target, device: s.device } : { target: s.target }
}

export function playbackTarget(): PlaybackTarget {
  return session().target
}

export function cleanDevice(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim().slice(0, DEVICE_MAX)
  return DEVICE_OK.test(trimmed) ? trimmed : undefined
}

/** Short label from a User-Agent when the client did not send `device`. */
export function deviceFromUserAgent(ua: string | null | undefined): string | undefined {
  if (!ua) return undefined
  const lower = ua.toLowerCase()
  if (lower.includes("iphone")) return "iphone"
  if (lower.includes("ipad")) return "ipad"
  if (lower.includes("android")) return "android"
  if (lower.includes("mac os") || lower.includes("macintosh")) return "mac"
  if (lower.includes("windows")) return "windows"
  if (lower.includes("linux")) return "linux"
  return undefined
}

export function setPlaybackHolder(target: PlaybackTarget, device?: string): PlaybackHolder {
  const s = session()
  s.target = target
  s.pending = false
  delete s.pendingDevice
  if (target === "browser") {
    const label = cleanDevice(device)
    if (label) s.device = label
    s.idle = false
    armQuietWatch()
  } else {
    delete s.device
    s.commands = []
    s.idle = false
    clearTimer("quietTimer")
  }
  emitStatus()
  return playbackHolder()
}

/** Start a takeover without giving the browser ownership yet. mpv keeps playing. */
export function beginTakeover(device?: string): void {
  const s = session()
  s.pending = true
  const label = cleanDevice(device)
  if (label) s.pendingDevice = label
  s.phase = "preparing"
  delete s.mode
  delete s.error
  s.idle = false
  armPreparingTimeout()
  emitStatus()
}

export function cancelTakeover(): void {
  const s = session()
  if (!s.pending) return
  s.pending = false
  delete s.pendingDevice
  clearTimer("prepareTimer")
  s.phase = "preparing"
  delete s.mode
  delete s.error
  emitStatus()
}

export function takeoverPending(): boolean {
  return session().pending
}

export function browserReportsAllowed(): boolean {
  const s = session()
  return s.target === "browser" || s.pending
}

export function browserPhase(): {
  phase: BrowserPhase
  mode?: "direct" | "hls"
  idle?: boolean
  seekable: boolean
  readyRanges: ReadyRange[] | null
  error?: { code: BrowserErrorCode; message: string }
} {
  const s = session()
  return {
    phase: s.phase,
    ...(s.mode ? { mode: s.mode } : {}),
    ...(s.idle ? { idle: true } : {}),
    seekable: s.seekable,
    readyRanges: s.readyRanges,
    ...(s.error ? { error: s.error } : {}),
  }
}

function appPort(): string {
  return process.env.NIGHTSCREEN_PORT || process.env.PORT || "3847"
}

function launchOf(launchId: string): LaunchMedia | null {
  const s = session()
  if (s.current?.launchId === launchId) return s.current
  if (s.previous?.launchId === launchId && Date.now() - s.previous.recordedAt < KEEP_PREVIOUS_MS) {
    return s.previous
  }
  return null
}

/** Remember the play URL for this launch so the proxy never takes a client URL. */
export function recordBrowserLaunch(input: {
  launchId: string
  playUrl: string
  local?: boolean
  startAtSec?: number
}): void {
  if (!LAUNCH_OK.test(input.launchId)) return
  const s = session()
  if (s.current && s.current.launchId !== input.launchId) {
    s.previous = { ...s.current, recordedAt: Date.now() }
  }
  s.current = {
    launchId: input.launchId,
    playUrl: input.playUrl,
    local: !!input.local,
    fileKey: randomBytes(16).toString("hex"),
    recordedAt: Date.now(),
    startAtSec: input.startAtSec && input.startAtSec > 0 ? input.startAtSec : 0,
  }
  s.heartbeat = null
  s.idle = false
  if (s.target === "browser" || s.pending) {
    s.phase = "preparing"
    delete s.mode
    armPreparingTimeout()
  }
  delete s.error
  s.commands = []
  pinPlaying(STREAM_SERVER, input.local ? null : input.playUrl)
  emitStatus()
}

export function clearBrowserLaunch(): void {
  const s = session()
  if (s.current) s.previous = { ...s.current, recordedAt: Date.now() }
  s.current = null
  s.heartbeat = null
  s.phase = "preparing"
  s.pending = false
  delete s.pendingDevice
  delete s.mode
  delete s.error
  s.commands = []
  s.idle = false
  clearTimer("prepareTimer")
  clearTimer("quietTimer")
  pinPlaying(STREAM_SERVER, null)
  emitStatus()
}

export function currentBrowserLaunch(): LaunchMedia | null {
  return session().current
}

export function noteBrowserStartAt(position: number): void {
  const s = session()
  if (!s.current || !Number.isFinite(position)) return
  s.current.startAtSec = Math.max(0, Math.floor(position))
}

export function browserSessionLive(): boolean {
  const s = session()
  if (s.target !== "browser" || !s.current) return false
  if (s.phase === "failed") return false
  return s.phase === "preparing" || s.phase === "ready" || s.idle
}

export function browserPlaybackState(): PlaybackState | null {
  const s = session()
  if (s.target !== "browser" || !s.current) return null
  const beat = s.heartbeat
  if (!beat || beat.launchId !== s.current.launchId) {
    return { paused: s.idle, position: s.current.startAtSec || null, duration: null, volume: s.volume }
  }
  return {
    paused: s.idle || beat.paused,
    position: beat.position,
    duration: beat.duration,
    volume: beat.volume ?? s.volume,
  }
}

export function browserStreamHealth(): { pausedForCache: boolean; path: string | null } | null {
  const s = session()
  if (s.target !== "browser" || !s.current) return null
  const beat = s.heartbeat
  return {
    pausedForCache: !!beat && beat.launchId === s.current.launchId && beat.buffering && !beat.paused,
    path: s.current.local ? s.current.playUrl : s.current.playUrl,
  }
}

export function noteBrowserHeartbeat(input: {
  launchId: string
  position: number
  duration: number | null
  paused: boolean
  buffering: boolean
  volume?: number | null
}): boolean {
  const s = session()
  if (!s.current || s.current.launchId !== input.launchId) return false
  s.heartbeat = {
    launchId: input.launchId,
    position: input.position,
    duration: input.duration,
    paused: input.paused,
    buffering: input.buffering,
    volume: input.volume ?? s.volume,
    at: Date.now(),
  }
  if (typeof input.volume === "number" && Number.isFinite(input.volume)) {
    s.volume = Math.max(0, Math.min(100, input.volume))
  }
  s.idle = false
  const playable = !input.buffering
  if (s.phase === "preparing" && playable && s.mode) {
    s.phase = "ready"
    clearTimer("prepareTimer")
    if (s.pending) {
      s.pending = false
      s.target = "browser"
      if (s.pendingDevice) s.device = s.pendingDevice
      delete s.pendingDevice
      stopMpvAfterCommit = true
      void Promise.resolve(globalForBrowser.__nightscreenCommitHook?.()).catch(() => undefined)
    }
  }
  armQuietWatch()
  emitStatus()
  return true
}

export function enqueueBrowserCommand(action: BrowserCommand["action"], value?: number): void {
  const s = session()
  if (s.target !== "browser") return
  if (action === "volume" && typeof value === "number") {
    s.volume = Math.max(0, Math.min(100, s.volume + value))
  }
  s.commands.push({ seq: s.nextSeq++, action, ...(value !== undefined ? { value } : {}) })
  if (s.commands.length > 50) s.commands.splice(0, s.commands.length - 50)
}

export function takeBrowserCommands(afterSeq = 0): BrowserCommand[] {
  return session().commands.filter((c) => c.seq > afterSeq)
}

export function browserFileKeyMatches(launchId: string, key: string | null): boolean {
  if (!key || !/^[a-f0-9]{32}$/.test(key)) return false
  const launch = launchOf(launchId)
  return !!launch?.local && launch.fileKey === key
}

export function failBrowserSession(code: BrowserErrorCode, message: string): void {
  const s = session()
  s.phase = "failed"
  s.error = { code, message }
  clearTimer("prepareTimer")
  if (s.pending) {
    s.pending = false
    delete s.pendingDevice
  }
  emitStatus()
}

function fail(code: BrowserErrorCode, message: string): never {
  failBrowserSession(code, message)
  throw Object.assign(new Error(message), { code, status: code === "stale_launch" || code === "no_launch" ? 409 : 502 })
}

function mediaUrlForProbe(launch: LaunchMedia): string {
  if (!launch.local) return launch.playUrl
  return `http://127.0.0.1:${appPort()}/api/stream/${launch.launchId}/file?k=${launch.fileKey}`
}

function originPath(launchId: string, rest: string): string {
  return `/api/stream/${launchId}/${rest}`
}

type ProbeStream = {
  id?: unknown
  index?: unknown
  track?: unknown
  codec?: unknown
  channels?: unknown
  language?: unknown
  lang?: unknown
  title?: unknown
  default?: unknown
  disposition?: { default?: unknown }
}

type ProbeBody = HlsProbeBody

let stopMpvAfterCommit = false

export function consumeMpvStopAfterTakeover(): boolean {
  const stop = stopMpvAfterCommit
  stopMpvAfterCommit = false
  return stop
}

function streamId(stream: ProbeStream, fallback: number): string {
  if (typeof stream.id === "number" && Number.isInteger(stream.id) && stream.id >= 0) return String(stream.id)
  if (typeof stream.id === "string" && /^\d+$/.test(stream.id)) return stream.id
  if (typeof stream.index === "number" && Number.isInteger(stream.index) && stream.index >= 0) {
    return String(stream.index)
  }
  return String(fallback)
}

function textField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : undefined
}

function isDefault(stream: ProbeStream): boolean {
  if (stream.default === true || stream.default === 1) return true
  const d = stream.disposition?.default
  return d === true || d === 1
}

function formatSupported(name: string, formats: string[]): boolean {
  const lower = name.toLowerCase()
  return formats.some((format) => lower.includes(format.toLowerCase()))
}

/** Same direct-play rule as Stremio's withStreamingServer canPlayProbe. */
export function canPlayDirect(probe: ProbeBody, caps: ProbeCapabilities): boolean {
  const format = typeof probe.format?.name === "string" ? probe.format.name : ""
  if (!format || !formatSupported(format, caps.formats)) return false
  const streams = Array.isArray(probe.streams) ? (probe.streams as ProbeStream[]) : []
  if (streams.some((s) => s.track === "subtitle")) return false
  const audio = streams.filter((s) => s.track === "audio")
  const supportedAudio = audio.filter(
    (s) => typeof s.codec === "string" && caps.audioCodecs.includes(s.codec),
  )
  if (supportedAudio.length >= 2) return false
  return streams.every((s) => {
    if (s.track === "audio") {
      const channels = typeof s.channels === "number" ? s.channels : 0
      return channels <= caps.maxAudioChannels && typeof s.codec === "string" && caps.audioCodecs.includes(s.codec)
    }
    if (s.track === "video") {
      return typeof s.codec === "string" && caps.videoCodecs.includes(s.codec)
    }
    return true
  })
}

function tracksFromProbe(probe: ProbeBody, launch: LaunchMedia, hlsId: string): {
  subtitles: BrowserSubtitle[]
  fonts: BrowserFont[]
  audioTracks: BrowserAudioTrack[]
} {
  const streams = Array.isArray(probe.streams) ? (probe.streams as ProbeStream[]) : []
  const legacy = stremioHlsApi() === "legacy"
  const fonts: BrowserFont[] = []
  const subtitles: BrowserSubtitle[] = []
  let sawDefaultSub = false
  streams.forEach((stream, i) => {
    if (stream.track !== "subtitle") return
    const codec = String(stream.codec ?? "").toLowerCase()
    if (/pgs|dvd_sub|dvdsub|xsub|hdmv/.test(codec)) return
    const format: BrowserSubtitle["format"] | null =
      codec === "ass" || codec === "ssa"
        ? "ass"
        : codec === "srt" || codec === "subrip"
          ? "srt"
          : codec === "webvtt" || codec === "vtt"
            ? "vtt"
            : codec === "mov_text" || codec === "text"
              ? "text"
              : null
    if (!format) return
    const id = streamId(stream, i)
    const def = isDefault(stream)
    if (def) sawDefaultSub = true
    subtitles.push({
      id,
      ...(textField(stream.language) || textField(stream.lang)
        ? { lang: textField(stream.language) ?? textField(stream.lang) }
        : {}),
      ...(textField(stream.title) ? { title: textField(stream.title) } : {}),
      default: def,
      url:
        format === "ass"
          ? originPath(launch.launchId, `hls/source/subtitle/${id}.ass`)
          : legacy
            ? originPath(launch.launchId, `hls/subtitle${id}.vtt`)
            : originPath(launch.launchId, `hls/subtitle${id}.m3u8`),
      format: format === "ass" ? "ass" : legacy ? "vtt" : format,
    })
  })
  if (!sawDefaultSub && subtitles[0]) subtitles[0].default = true

  const audioTracks: BrowserAudioTrack[] = []
  let sawDefaultAudio = false
  streams.forEach((stream, i) => {
    if (stream.track !== "audio") return
    const id = streamId(stream, i)
    const def = isDefault(stream)
    if (def) sawDefaultAudio = true
    audioTracks.push({
      id,
      ...(textField(stream.language) || textField(stream.lang)
        ? { lang: textField(stream.language) ?? textField(stream.lang) }
        : {}),
      ...(textField(stream.title) ? { title: textField(stream.title) } : {}),
      ...(typeof stream.channels === "number" ? { channels: stream.channels } : {}),
      default: def,
    })
  })
  if (!sawDefaultAudio && audioTracks[0]) audioTracks[0].default = true
  void hlsId
  return { subtitles, fonts, audioTracks }
}

function failSource(err: unknown): never {
  if (err instanceof HlsSourceError) fail(err.code, err.message)
  const message = err instanceof Error ? err.message : String(err)
  fail("hls_failed", message)
}

async function fetchProbe(mediaURL: string): Promise<ProbeBody> {
  try {
    return await browserHlsSource().probe(mediaURL)
  } catch (err) {
    failSource(err)
  }
}

async function startHls(
  hlsId: string,
  mediaURL: string,
  caps: ProbeCapabilities,
  audioTrack?: string,
  startAtSec?: number,
): Promise<string> {
  try {
    return await browserHlsSource().start(hlsId, mediaURL, caps, audioTrack, startAtSec)
  } catch (err) {
    failSource(err)
  }
}

function probeDuration(probe: ProbeBody): number | null {
  const raw = probe.format?.duration
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

async function directSeekable(url: string): Promise<boolean> {
  try {
    const head = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8_000) })
    if (head.headers.get("accept-ranges")?.toLowerCase().includes("bytes")) return true
    if (head.status === 206) return true
  } catch {
    // Fall through to a one-byte Range request.
  }
  try {
    const ranged = await fetch(url, {
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    })
    return ranged.status === 206 || ranged.headers.get("accept-ranges")?.toLowerCase().includes("bytes") === true
  } catch {
    return false
  }
}

async function hlsSeekable(master: string, hlsId: string, mediaURL: string, caps: ProbeCapabilities, audioTrack?: string): Promise<boolean> {
  if (master.includes("#EXT-X-ENDLIST")) return true
  const media = master
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#") && /\.m3u8(?:$|\?)/.test(line))
  if (!media) return false
  const file = media.includes("/") ? media.slice(media.lastIndexOf("/") + 1).split("?")[0]! : media.split("?")[0]!
  if (!allowedHlsPath(file)) return false
  try {
    const res = await browserHlsSource().fetchFile(
      hlsId,
      file,
      mediaURL,
      caps,
      audioTrack,
      new Request("http://127.0.0.1/hls-seekable"),
    )
    if (!res.ok) return false
    const text = await res.text()
    return text.includes("#EXT-X-ENDLIST")
  } catch {
    return false
  }
}

function rememberPrepared(mode: "direct" | "hls", seekable: boolean, readyRanges: ReadyRange[] | null, duration: number | null) {
  const s = session()
  s.mode = mode
  s.seekable = seekable
  s.readyRanges = readyRanges
  if (s.current) s.current.duration = duration
  s.phase = "preparing"
  emitStatus()
}

export function parseCapabilities(body: Record<string, unknown>): ProbeCapabilities | null {
  const list = (value: unknown): string[] | null => {
    if (!Array.isArray(value) || value.length > 16) return null
    const out: string[] = []
    for (const item of value) {
      if (typeof item !== "string" || !/^[A-Za-z0-9._+-]{1,32}$/.test(item)) return null
      out.push(item.toLowerCase())
    }
    return out
  }
  const formats = list(body.formats)
  const videoCodecs = list(body.videoCodecs)
  const audioCodecs = list(body.audioCodecs)
  const max = body.maxAudioChannels
  if (!formats || !videoCodecs || !audioCodecs) return null
  if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 32) return null
  return { formats, videoCodecs, audioCodecs, maxAudioChannels: max }
}

export async function probeLaunch(launchId: string, caps: ProbeCapabilities): Promise<ProbeResult> {
  const s = session()
  if (!LAUNCH_OK.test(launchId)) fail("stale_launch", "That launch id isn't valid")
  if (!s.current) fail("no_launch", "Nothing is prepared for the browser")
  if (s.current.launchId !== launchId) fail("stale_launch", "That launch is no longer the one playing")
  const launch = s.current
  s.phase = "preparing"
  delete s.error
  launch.probeCaps = caps

  if (launch.local && !isPlayableLocalFile(launch.playUrl)) {
    fail("unsupported", "That file is gone or isn't a video")
  }
  if (!launch.local && !/^https?:\/\//i.test(launch.playUrl)) {
    fail("unsupported", "The prepared stream isn't an http(s) URL")
  }

  const mediaURL = mediaUrlForProbe(launch)
  const probe = await fetchProbe(mediaURL)
  const duration = probeDuration(probe)
  const hlsId = launch.hlsId ?? randomUUID().replace(/-/g, "").slice(0, 16)
  launch.hlsId = hlsId
  const tracks = tracksFromProbe(probe, launch, hlsId)
  await applyEmbeddedMedia(launch, tracks, probe)

  if (canPlayDirect(probe, caps) && !launch.local) {
    const seekable = await directSeekable(launch.playUrl)
    rememberPrepared("direct", seekable, null, duration)
    return {
      mode: "direct",
      url: originPath(launch.launchId, "direct"),
      ...tracks,
      seekable,
      readyRanges: null,
      startAtSec: launch.startAtSec,
    }
  }
  if (canPlayDirect(probe, caps) && launch.local) {
    const readyRanges = duration != null ? [{ start: 0, end: duration }] : null
    rememberPrepared("direct", true, readyRanges, duration)
    return {
      mode: "direct",
      url: originPath(launch.launchId, "file"),
      ...tracks,
      seekable: true,
      readyRanges,
      startAtSec: launch.startAtSec,
    }
  }

  const master = await startHls(hlsId, mediaURL, caps, launch.audioTrack, launch.startAtSec)
  const seekable = stremioHlsApi() === "legacy" ? true : await hlsSeekable(master, hlsId, mediaURL, caps, launch.audioTrack)
  rememberPrepared("hls", seekable, null, duration)
  return {
    mode: "hls",
    url: originPath(launch.launchId, "hls/master.m3u8"),
    ...tracks,
    seekable,
    readyRanges: null,
    startAtSec: launch.startAtSec,
  }
}

/** HLS audio change: restart conversion at the current position and go back to preparing. */
export async function restartHlsAudio(launchId: string, audioTrack: string): Promise<ProbeResult> {
  const s = session()
  if (!LAUNCH_OK.test(launchId)) fail("stale_launch", "That launch id isn't valid")
  if (!s.current) fail("no_launch", "Nothing is prepared for the browser")
  if (s.current.launchId !== launchId) fail("stale_launch", "That launch is no longer the one playing")
  if (s.mode !== "hls") fail("unsupported", "Audio restart is only for HLS playback")
  if (!/^\d+$/.test(audioTrack)) fail("unsupported", "audioTrack must be a track id")
  const launch = s.current
  if (!launch.probeCaps) fail("unsupported", "Probe this launch before changing audio")
  const position = s.heartbeat?.launchId === launchId ? s.heartbeat.position : launch.startAtSec
  launch.startAtSec = Math.max(0, Math.floor(position))
  launch.audioTrack = audioTrack
  const renditions = browserHlsSource().audioChange === "renditions"
  if (!renditions) {
    launch.hlsId = randomUUID().replace(/-/g, "").slice(0, 16)
    s.phase = "preparing"
    s.mode = "hls"
    delete s.error
    armPreparingTimeout()
    emitStatus()
  }

  const mediaURL = mediaUrlForProbe(launch)
  const probe = await fetchProbe(mediaURL)
  const tracks = tracksFromProbe(probe, launch, launch.hlsId!)
  await applyEmbeddedMedia(launch, tracks, probe)
  if (renditions) {
    return {
      mode: "hls",
      url: originPath(launch.launchId, "hls/master.m3u8"),
      ...tracks,
      seekable: true,
      readyRanges: null,
      startAtSec: launch.startAtSec,
    }
  }
  const master = await startHls(launch.hlsId!, mediaURL, launch.probeCaps, audioTrack, launch.startAtSec)
  const seekable = await hlsSeekable(master, launch.hlsId!, mediaURL, launch.probeCaps, audioTrack)
  rememberPrepared("hls", seekable, null, probeDuration(probe))
  return {
    mode: "hls",
    url: originPath(launch.launchId, "hls/master.m3u8"),
    ...tracks,
    seekable,
    readyRanges: null,
    startAtSec: launch.startAtSec,
  }
}

const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
])

function copyHeaders(from: Headers, extra?: Record<string, string>): Headers {
  const out = new Headers()
  from.forEach((value, key) => {
    if (!HOP.has(key.toLowerCase())) out.set(key, value)
  })
  if (extra) for (const [k, v] of Object.entries(extra)) out.set(k, v)
  out.set("Cache-Control", "no-store")
  return out
}

function passRange(request: Request, headers: Headers) {
  const range = request.headers.get("range")
  if (range) headers.set("Range", range)
  const ifRange = request.headers.get("if-range")
  if (ifRange) headers.set("If-Range", ifRange)
}

/** Direct torrent/addon bytes for this launch, with Range passed through. */
export async function proxyDirect(request: Request, launchId: string): Promise<Response> {
  const launch = launchOf(launchId)
  if (!launch) return Response.json({ error: "That launch isn't available" }, { status: 404 })
  if (launch.local) return Response.json({ error: "This launch is a local file" }, { status: 400 })
  if (!/^https?:\/\//i.test(launch.playUrl)) {
    return Response.json({ error: "The prepared stream isn't an http(s) URL" }, { status: 400 })
  }
  const headers = new Headers()
  passRange(request, headers)
  let upstream: Response
  try {
    upstream = await fetch(launch.playUrl, { headers, cache: "no-store", redirect: "follow" })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return Response.json({ error: `Couldn't fetch the stream (${message})` }, { status: 502 })
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: copyHeaders(upstream.headers),
  })
}

function parseByteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return "unsatisfiable"
  const [, startText, endText] = match
  if (startText === "" && endText === "") return "unsatisfiable"
  if (startText === "") {
    const suffix = Number(endText)
    if (!Number.isFinite(suffix) || suffix <= 0) return "unsatisfiable"
    const start = Math.max(0, size - suffix)
    return { start, end: size - 1 }
  }
  const start = Number(startText)
  const end = endText === "" ? size - 1 : Number(endText)
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
    return "unsatisfiable"
  }
  return { start, end: Math.min(end, size - 1) }
}

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mov": "video/quicktime",
  ".ts": "video/mp2t",
  ".m2ts": "video/mp2t",
}

/** The prepared local file only: no path from the client, Range supported. */
export async function serveLocalFile(request: Request, launchId: string): Promise<Response> {
  const launch = launchOf(launchId)
  if (!launch) return Response.json({ error: "That launch isn't available" }, { status: 404 })
  if (!launch.local) return Response.json({ error: "This launch isn't a local file" }, { status: 400 })
  const file = launch.playUrl
  if (!path.isAbsolute(file) || file.includes("\0") || !isPlayableLocalFile(file)) {
    return Response.json({ error: "That file is gone or isn't a video" }, { status: 404 })
  }
  let real: string
  try {
    real = await fsp.realpath(file)
  } catch {
    return Response.json({ error: "That file is gone or isn't a video" }, { status: 404 })
  }
  if (real !== file && path.resolve(file) !== real) {
    // Stay on the prepared path; a swapped symlink is refused.
    if (!isPlayableLocalFile(real)) {
      return Response.json({ error: "That file is gone or isn't a video" }, { status: 404 })
    }
  }
  const stat = await fsp.stat(real)
  if (!stat.isFile()) return Response.json({ error: "That file is gone or isn't a video" }, { status: 404 })
  const size = stat.size
  const range = parseByteRange(request.headers.get("range"), size)
  const type = MIME[path.extname(real).toLowerCase()] ?? "application/octet-stream"
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" },
    })
  }
  const start = range?.start ?? 0
  const end = range?.end ?? size - 1
  const stream = fs.createReadStream(real, { start, end })
  const headers = new Headers({
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
    "Cache-Control": "no-store",
  })
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${size}`)
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: range ? 206 : 200,
    headers,
  })
}

export function allowedHlsPath(file: string): boolean {
  if (!file || file.includes("..") || file.includes("\\") || file.startsWith("/") || file.includes("\0")) {
    return false
  }
  return HLS_FILE_OK.test(file)
}

/**
 * Rewrite playlist URLs so every media line and URI= attribute stays on this
 * origin under the launch's HLS prefix. Absolute URLs that aren't the
 * streaming server are dropped rather than proxied.
 */
export function rewritePlaylist(body: string, launchId: string, playlistPath: string): string {
  const prefix = `/api/stream/${launchId}/hls/`

  const rewriteRef = (raw: string): string | null => {
    const file = browserHlsSource().pathFromPlaylistRef(raw, playlistPath)
    if (!file || !allowedHlsPath(file)) return null
    return prefix + file
  }

  return body
    .split(/\r?\n/)
    .map((line) => {
      if (!line) return line
      if (line.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (all, uri: string) => {
          const next = rewriteRef(uri)
          return next ? `URI="${next}"` : all
        })
      }
      const next = rewriteRef(line)
      return next ?? ""
    })
    .join("\n")
}

function embeddedInput(launch: LaunchMedia): string {
  return launch.playUrl
}

function globalStreamIndex(stream: ProbeStream): number | undefined {
  if (typeof stream.index === "number" && Number.isInteger(stream.index) && stream.index >= 0) {
    return stream.index
  }
  return undefined
}

/** Ordinal among every subtitle stream, which is what `ffmpeg -map 0:s:<n>` uses. */
function subtitleExtractKeys(probe: ProbeBody): Map<string, { index?: number; ordinal: number }> {
  const streams = Array.isArray(probe.streams) ? (probe.streams as ProbeStream[]) : []
  const out = new Map<string, { index?: number; ordinal: number }>()
  let ordinal = 0
  streams.forEach((stream, i) => {
    if (stream.track !== "subtitle") return
    const index = globalStreamIndex(stream)
    out.set(streamId(stream, i), { ...(index !== undefined ? { index } : {}), ordinal })
    ordinal += 1
  })
  return out
}

async function applyEmbeddedMedia(
  launch: LaunchMedia,
  tracks: { subtitles: BrowserSubtitle[]; fonts: BrowserFont[] },
  probe: ProbeBody,
): Promise<void> {
  const keys = subtitleExtractKeys(probe)
  const prepared = await prepareEmbeddedMedia(
    launch.launchId,
    embeddedInput(launch),
    tracks.subtitles.map((sub) => {
      const key = keys.get(sub.id)
      return {
        id: sub.id,
        format: sub.format,
        ordinal: key?.ordinal ?? 0,
        ...(key?.index !== undefined ? { index: key.index } : {}),
      }
    }),
    stremioHlsApi() === "legacy",
  )
  tracks.subtitles = tracks.subtitles.filter((sub) => prepared.keepSubtitleIds.has(sub.id))
  if (tracks.subtitles[0] && !tracks.subtitles.some((sub) => sub.default)) tracks.subtitles[0].default = true
  tracks.fonts = prepared.fonts.map((font) => ({
    ...(font.name ? { name: font.name } : {}),
    url: originPath(launch.launchId, `hls/source/attachment/${font.id}`),
  }))
  launch.embeddedAss = tracks.subtitles.filter((sub) => sub.format === "ass").map((sub) => sub.id)
  launch.embeddedVtt = tracks.subtitles.filter((sub) => sub.url.endsWith(".vtt")).map((sub) => sub.id)
  launch.embeddedFonts = prepared.fonts.map((font) => font.id)
}

async function serveEmbedded(launch: LaunchMedia, file: string): Promise<Response | null> {
  const ass = /^source\/subtitle\/(\d+)\.ass$/.exec(file)
  if (ass) {
    if (!launch.embeddedAss?.includes(ass[1]!)) {
      return Response.json({ error: "That subtitle isn't available" }, { status: 404 })
    }
    const text = cachedAssText(launch.launchId, ass[1]!)
    if (!text) return Response.json({ error: "That subtitle is empty" }, { status: 502 })
    return new Response(text, {
      status: 200,
      headers: { "Content-Type": "text/x-ssa; charset=utf-8", "Cache-Control": "no-store" },
    })
  }
  const font = /^source\/attachment\/(\d+)$/.exec(file)
  if (font) {
    if (!launch.embeddedFonts?.includes(font[1]!)) {
      return Response.json({ error: "That font isn't available" }, { status: 404 })
    }
    const row = cachedFontBytes(launch.launchId, font[1]!)
    if (!row?.bytes.length) return Response.json({ error: "That font is empty" }, { status: 502 })
    return new Response(new Uint8Array(row.bytes), {
      status: 200,
      headers: { "Content-Type": row.mime, "Cache-Control": "no-store" },
    })
  }
  const vtt = /^subtitle(\d+)\.vtt$/.exec(file)
  if (!vtt || stremioHlsApi() !== "legacy") return null
  if (!launch.embeddedVtt?.includes(vtt[1]!)) {
    return Response.json({ error: "That subtitle isn't available" }, { status: 404 })
  }
  const text = cachedVttText(launch.launchId, vtt[1]!)
  if (!text) return Response.json({ error: "That subtitle is empty" }, { status: 502 })
  return new Response(text, {
    status: 200,
    headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "no-store" },
  })
}

export async function proxyHls(request: Request, launchId: string, file: string): Promise<Response> {
  const launch = launchOf(launchId)
  if (!launch) return Response.json({ error: "That launch isn't available" }, { status: 404 })
  if (!allowedHlsPath(file)) {
    return Response.json({ error: "That HLS path isn't allowed" }, { status: 400 })
  }
  if (!launch.hlsId || !HLS_ID_OK.test(launch.hlsId) || !launch.probeCaps) {
    return Response.json({ error: "Probe this launch before opening HLS" }, { status: 409 })
  }
  const embedded = await serveEmbedded(launch, file)
  if (embedded) return embedded
  const mediaURL = mediaUrlForProbe(launch)
  let upstream: Response
  try {
    upstream = await browserHlsSource().fetchFile(
      launch.hlsId,
      file,
      mediaURL,
      launch.probeCaps,
      launch.audioTrack,
      request,
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logEvent("play", "hls proxy failed", { error: message, file })
    return Response.json({ error: `HLS fetch failed (${message})` }, { status: 502 })
  }
  if (!upstream.ok) {
    const body = await upstream.text().catch(() => "")
    return Response.json(
      { error: `HLS fetch failed (${upstream.status})${body ? `: ${body.slice(0, 160)}` : ""}` },
      { status: 502 },
    )
  }
  const playlist = file.endsWith(".m3u8")
  if (playlist) {
    const text = await upstream.text()
    const rewritten = rewritePlaylist(text, launchId, file)
    return new Response(rewritten, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": "no-store",
      },
    })
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: copyHeaders(upstream.headers),
  })
}

export function playbackStatusPayload(): PlaybackHolder & {
  launchId?: string
  startAtSec?: number
  browser?: ReturnType<typeof browserPhase>
} {
  const s = session()
  const holder = playbackHolder()
  if (s.target !== "browser" && !s.pending) return holder
  return {
    ...holder,
    ...(s.current ? { launchId: s.current.launchId, startAtSec: s.current.startAtSec } : {}),
    browser: browserPhase(),
  }
}
