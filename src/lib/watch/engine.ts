import type Hls from "hls.js"
import type { StreamProbeRequest, StreamProbeResponse } from "@/lib/local-api-contract"

type CapabilityEnv = {
  video: Pick<HTMLVideoElement, "canPlayType">
  mediaSource: { isTypeSupported(type: string): boolean } | undefined
  vendor: string
}

const VIDEO_CODECS: [string, string][] = [
  ["h264", 'video/mp4; codecs="avc1.640028"'],
  ["hevc", 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
  ["vp9", 'video/webm; codecs="vp9"'],
  ["av1", 'video/mp4; codecs="av01.0.05M.08"'],
  ["vp8", 'video/webm; codecs="vp8"'],
]

const AUDIO_CODECS: [string, string][] = [
  ["aac", 'audio/mp4; codecs="mp4a.40.2"'],
  ["mp3", "audio/mpeg"],
  ["opus", 'audio/webm; codecs="opus"'],
  ["vorbis", 'audio/webm; codecs="vorbis"'],
  ["flac", "audio/flac"],
  ["ac3", 'audio/mp4; codecs="ac-3"'],
  ["eac3", 'audio/mp4; codecs="ec-3"'],
]

export function capabilities(env: CapabilityEnv): Omit<StreamProbeRequest, "launchId"> {
  const plays = (type: string) => env.video.canPlayType(type) !== "" || !!env.mediaSource?.isTypeSupported(type)
  const supported = (table: [string, string][]) => table.filter(([, type]) => plays(type)).map(([name]) => name)
  const apple = env.vendor.startsWith("Apple")
  const videoCodecs = supported(VIDEO_CODECS)
  return {
    formats: [
      "mp4",
      ...(!apple && plays("video/x-matroska") ? ["matroska"] : []),
      ...(!apple && plays("video/webm") ? ["webm"] : []),
    ],
    videoCodecs: videoCodecs.includes("hevc") ? [...videoCodecs, "h265"] : videoCodecs,
    audioCodecs: supported(AUDIO_CODECS),
    maxAudioChannels: 2,
  }
}

/** Safari only: not in TypeScript's DOM types. */
type AudioTrackList = { length: number; [index: number]: { enabled: boolean } }

export type Attach = {
  probe: StreamProbeResponse
  startAt: number
  audioId: string | null
  /** The wanted audio track can't be chosen in this browser. */
  onAudioUnavailable: () => void
  onFatal: () => void
  /** The start seek has landed, so what plays now is the right place. */
  onSettled: () => void
}

export function createEngine(video: HTMLVideoElement) {
  let generation = 0
  let hls: Hls | null = null
  let attached: Attach | null = null
  let settled = false
  let cleanup: (() => void)[] = []

  function listen(type: string, listener: () => void) {
    video.addEventListener(type, listener, { once: true })
    cleanup.push(() => video.removeEventListener(type, listener))
  }

  function selectAudio(id: string): boolean {
    if (!attached) return false
    const ids = attached.probe.audioTracks.map((t) => t.id)
    const index = ids.indexOf(id)
    if (index < 0) return false
    if (ids.length === 1) return true
    if (hls) {
      if (hls.audioTracks.length !== ids.length) return false
      hls.audioTrack = index
      return true
    }
    const list = (video as HTMLVideoElement & { audioTracks?: AudioTrackList }).audioTracks
    if (list?.length !== ids.length) return false
    for (let i = 0; i < list.length; i++) list[i].enabled = i === index
    return true
  }

  function applyAudio() {
    if (attached?.audioId && !selectAudio(attached.audioId)) attached.onAudioUnavailable()
  }

  function seekThenSettle(startAt: number) {
    const settle = () => {
      settled = true
      attached?.onSettled()
    }
    if (startAt <= 0) return settle()
    listen("seeked", settle)
    video.currentTime = startAt
  }

  function detach() {
    generation++
    cleanup.forEach((undo) => undo())
    cleanup = []
    settled = false
    const had = attached !== null
    attached = null
    hls?.destroy()
    hls = null
    if (!had) return
    video.removeAttribute("src")
    video.load()
  }

  async function attach(options: Attach): Promise<void> {
    // No load() on the way in: play() may already be pending on this element.
    generation++
    cleanup.forEach((undo) => undo())
    cleanup = []
    settled = false
    hls?.destroy()
    hls = null
    attached = options
    const mine = generation
    const { probe, startAt } = options
    // New Chrome also claims to play HLS, so ask who made the browser too.
    const native =
      probe.mode === "direct" ||
      (navigator.vendor.startsWith("Apple") && video.canPlayType("application/vnd.apple.mpegurl") !== "")

    if (native) {
      listen("loadedmetadata", () => {
        seekThenSettle(startAt)
        applyAudio()
      })
      listen("error", () => options.onFatal())
      video.src = probe.url
      return
    }

    const { default: HlsJs } = await import("hls.js")
    if (mine !== generation) return
    if (!HlsJs.isSupported()) return options.onFatal()
    const player = new HlsJs({ startPosition: startAt > 0 ? startAt : -1 })
    hls = player
    settled = true
    let recovered = false
    player.on(HlsJs.Events.MANIFEST_PARSED, () => {
      if (player.audioTracks.length > 0) applyAudio()
      else player.once(HlsJs.Events.AUDIO_TRACKS_UPDATED, applyAudio)
    })
    player.on(HlsJs.Events.ERROR, (_event, data) => {
      if (!data.fatal) return
      if (data.type === HlsJs.ErrorTypes.MEDIA_ERROR && !recovered) {
        recovered = true
        player.recoverMediaError()
        return
      }
      options.onFatal()
    })
    player.loadSource(probe.url)
    player.attachMedia(video)
  }

  return { attach, selectAudio, detach, settled: () => settled }
}

export type Engine = ReturnType<typeof createEngine>
