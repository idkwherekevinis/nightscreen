import type { StreamFont, StreamSubtitle } from "@/lib/local-api-contract"
import { request } from "@/lib/watch/api"

export type Segment = { url: string; start: number; end: number }
export type Cue = { start: number; end: number; text: string }

export function parseVttPlaylist(playlist: string, playlistUrl: string): Segment[] {
  const segments: Segment[] = []
  let at = 0
  let duration: number | null = null
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith("#EXTINF:")) duration = Number.parseFloat(line.slice("#EXTINF:".length))
    else if (line && !line.startsWith("#") && duration !== null && Number.isFinite(duration)) {
      const url = new URL(line, new URL(playlistUrl, "http://nightscreen.invalid"))
      segments.push({ url: url.pathname + url.search, start: at, end: at + duration })
      at += duration
      duration = null
    }
  }
  return segments
}

function seconds(stamp: string): number {
  return stamp.split(":").reduce((total, part) => total * 60 + Number.parseFloat(part.replace(",", ".")), 0)
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", lrm: "", rlm: "" }

export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = []
  for (const block of text.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n")
    const timing = lines.findIndex((line) => line.includes("-->"))
    if (timing < 0) continue
    const match = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[timing])
    if (!match) continue
    const body = lines
      .slice(timing + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_all, name: string) => ENTITIES[name])
      .trim()
    if (body) cues.push({ start: seconds(match[1]), end: seconds(match[2]), text: body })
  }
  return cues
}

export function cueText(cues: Cue[], time: number): string {
  return cues
    .filter((cue) => time >= cue.start && time < cue.end)
    .map((cue) => cue.text)
    .join("\n")
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-store" })
  if (!res.ok) {
    // A locked server answers 401: let the shared client send us to the PIN.
    if (res.status === 401) await request("/api/playback")
    throw new Error(`Subtitle request failed (${res.status})`)
  }
  return res.text()
}

export type SubtitleOptions = {
  /** A styled track can draw. Plain tracks draw as their text arrives and don't say. */
  onReady?: () => void
  onError: (message: string) => void
}

const FAILED = "Subtitles couldn’t be loaded. The video keeps playing."
/** A renderer whose worker never starts doesn't report an error either. */
const ASS_LIMIT_MS = 20_000

const LATE_REPAINTS_MS = [500, 1500, 4000]

function showAss(video: HTMLVideoElement, url: string, fonts: StreamFont[], options: SubtitleOptions): () => void {
  let disposed = false
  let destroy = () => {}
  const fail = () => {
    clearTimeout(limit)
    if (disposed) return
    disposed = true
    destroy()
    options.onError(FAILED)
  }
  const limit = setTimeout(fail, ASS_LIMIT_MS)
  void (async () => {
    const [content, { default: JASSUB }] = await Promise.all([fetchText(url), import("jassub")])
    if (disposed) return
    const renderer = new JASSUB({ video, subContent: content, fonts: fonts.map((f) => f.url), queryFonts: false })
    // Nothing redraws while paused, and a line drawn before its font arrived
    // stays blank until it changes, so repaint a few times at the start.
    const redraw = () => void renderer.resize(true).catch(() => undefined)
    video.addEventListener("pause", redraw)
    video.addEventListener("seeked", redraw)
    let late: ReturnType<typeof setTimeout>[] = []
    destroy = () => {
      late.forEach(clearTimeout)
      video.removeEventListener("pause", redraw)
      video.removeEventListener("seeked", redraw)
      void renderer.destroy().catch(() => undefined)
    }
    await renderer.ready
    if (disposed) return
    clearTimeout(limit)
    redraw()
    options.onReady?.()
    late = LATE_REPAINTS_MS.map((ms) => setTimeout(redraw, ms))
  })().catch(fail)
  return () => {
    if (disposed) return
    disposed = true
    clearTimeout(limit)
    destroy()
  }
}

/** A single file is read as one segment that covers everything. */
export function vttSegments(text: string, url: string): Segment[] {
  return text.startsWith("WEBVTT") || text.startsWith("\uFEFFWEBVTT")
    ? [{ url, start: 0, end: Infinity }]
    : parseVttPlaylist(text, url)
}

/** Only the segments around the playhead are fetched: the conversion may still be running. */
function showVtt(video: HTMLVideoElement, url: string, options: SubtitleOptions): () => void {
  let disposed = false
  let segments: Segment[] = []
  const loaded = new Map<string, Cue[]>()
  const pending = new Set<string>()
  const line = document.createElement("p")
  line.className = "w-subtitle"
  video.insertAdjacentElement("afterend", line)

  function fail() {
    if (!disposed) options.onError(FAILED)
  }

  function render() {
    const time = video.currentTime
    for (const segment of segments) {
      if (segment.end < time || segment.start > time + 30) continue
      if (loaded.has(segment.url) || pending.has(segment.url)) continue
      pending.add(segment.url)
      void fetchText(segment.url)
        .then((text) => {
          loaded.set(segment.url, parseVtt(text))
          if (!disposed) render()
        })
        .catch(fail)
        .finally(() => pending.delete(segment.url))
    }
    // A cue that crosses a segment border is listed in both segments.
    const cues = new Map<string, Cue>()
    for (const list of loaded.values()) for (const cue of list) cues.set(`${cue.start} ${cue.text}`, cue)
    line.textContent = cueText([...cues.values()], time)
  }

  video.addEventListener("timeupdate", render)
  video.addEventListener("seeked", render)
  void fetchText(url)
    .then((text) => {
      segments = vttSegments(text, url)
      // Already here, no need to ask for it twice.
      if (segments[0]?.url === url) loaded.set(url, parseVtt(text))
      if (!disposed) render()
    })
    .catch(fail)

  return () => {
    disposed = true
    video.removeEventListener("timeupdate", render)
    video.removeEventListener("seeked", render)
    line.remove()
  }
}

/** The same track as text, which the server's HLS conversion lists next to the styled file. */
export function plainVersion(track: StreamSubtitle): StreamSubtitle | null {
  const url = track.url.replace(/\/source\/subtitle\/(\d+)\.ass$/, "/subtitle$1.m3u8")
  return url === track.url ? null : { ...track, url, format: "vtt" }
}

/** Draw a subtitle track over the video. Returns what removes it. A failure never stops the video. */
export function showSubtitles(
  video: HTMLVideoElement,
  track: StreamSubtitle,
  fonts: StreamFont[],
  options: SubtitleOptions,
): () => void {
  return track.format === "ass" ? showAss(video, track.url, fonts, options) : showVtt(video, track.url, options)
}
