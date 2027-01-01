import { describe, expect, it } from "vitest"
import type { LineupEntry } from "@/lib/lineup-contract"
import type { StreamAudioTrack, StreamSubtitle } from "@/lib/local-api-contract"
import type { AllowlistedShow } from "@/lib/types"
import { capabilities } from "@/lib/watch/engine"
import { canSeek, clampSeek, trackGradient } from "@/lib/watch/seek"
import { cueText, parseVtt, vttSegments } from "@/lib/watch/subtitles"
import { audioLabel, pickAudio, pickSubtitle, subtitleLabel, upNextRows, type TrackPolicy } from "@/lib/watch/tracks"

const policy: TrackPolicy = {
  subtitles: true,
  subtitleLanguages: "eng,en,enm",
  audioPreference: "original",
  originalAudio: "jpn",
}

const sub = (id: string, extra: Partial<StreamSubtitle> = {}): StreamSubtitle => ({
  id,
  url: `/s/${id}`,
  format: "ass",
  default: false,
  ...extra,
})
const audio = (id: string, extra: Partial<StreamAudioTrack> = {}): StreamAudioTrack => ({
  id,
  default: false,
  ...extra,
})

describe("track picks", () => {
  const subs = [
    sub("1", { lang: "fre" }),
    sub("2", { lang: "en-US", title: "Signs & Songs", default: true }),
    sub("3", { lang: "eng", title: "Full subtitles" }),
  ]

  it("prefers the full track of the wanted language, and signs for a dub", () => {
    expect(pickSubtitle(subs, policy)?.id).toBe("3")
    expect(pickSubtitle(subs, { ...policy, audioPreference: "dub" })?.id).toBe("2")
    expect(pickSubtitle(subs, { ...policy, subtitleLanguages: "fr" })?.id).toBe("1")
  })

  it("picks nothing when subtitles are off or the language isn't there", () => {
    expect(pickSubtitle(subs, { ...policy, subtitles: false })).toBeNull()
    expect(pickSubtitle(subs, { ...policy, subtitleLanguages: "de" })).toBeNull()
    expect(pickSubtitle([sub("9")], policy)?.id).toBe("9")
  })

  it("takes the original audio, or English for a dub, else the file's default", () => {
    const tracks = [audio("0", { lang: "eng", default: true }), audio("1", { lang: "ja" })]
    expect(pickAudio(tracks, policy)?.id).toBe("1")
    expect(pickAudio(tracks, { ...policy, audioPreference: "dub" })?.id).toBe("0")
    expect(pickAudio(tracks, { ...policy, originalAudio: "" })?.id).toBe("0")
    expect(pickAudio([], policy)).toBeNull()
  })

  it("labels from what the file says", () => {
    expect(subtitleLabel(sub("1", { lang: "eng", title: "Signs and songs" }), 0)).toEqual({
      name: "English",
      detail: "Signs and songs · ASS",
    })
    expect(subtitleLabel(sub("1", { title: "Commentary", format: "vtt" }), 0)).toEqual({
      name: "Commentary",
      detail: "Text",
    })
    expect(audioLabel(audio("1", { lang: "jpn", channels: 2 }), 0)).toEqual({ name: "Japanese", detail: "Stereo" })
    expect(audioLabel(audio("1"), 1).name).toBe("Track 2")
  })
})

describe("upNextRows", () => {
  const show = (id: string, name: string): AllowlistedShow => ({
    id,
    imdbId: id,
    name,
    runtimeMinutes: 26,
    enabled: true,
    weight: 1,
    episodeCount: 24,
    addedAt: "2026-01-01T00:00:00.000Z",
  })
  const entry = (extra: Partial<LineupEntry>): LineupEntry => ({
    id: "e",
    showId: "a",
    episodeIds: [],
    kind: "series",
    season: 2,
    startEpisode: 3,
    endEpisode: 3,
    durationMinutes: 26,
    source: "generated",
    status: "queued",
    ...extra,
  })

  it("lists the rest of the playing batch, then the queue", () => {
    const rows = upNextRows(
      {
        entries: [
          entry({ id: "p", status: "playing", episodeIds: ["a:2:3", "a:2:4"], endEpisode: 4 }),
          entry({ id: "q", showId: "b", season: 1, startEpisode: 5, endEpisode: 7, durationMinutes: 72 }),
          entry({ id: "f", showId: "c", kind: "movie", season: null, startEpisode: null, endEpisode: null }),
        ],
      },
      { showId: "a", episodeId: "a:2:3" },
      [show("a", "Vinland Saga"), show("b", "Erased"), show("c", "Your Name")],
    )
    expect(rows.map((r) => `${r.name} ${r.label} ${r.minutes}`)).toEqual([
      "Vinland Saga S2E4 26",
      "Erased S1E5–7 72",
      "Your Name Film 26",
    ])
  })
})

describe("seeking", () => {
  const ranges = [
    { start: 0, end: 750 },
    { start: 900, end: 1000 },
  ]

  it("keeps a seek inside what is ready and moves the rest to the nearest point", () => {
    expect(clampSeek(100, ranges)).toEqual({ time: 100, clamped: false })
    expect(clampSeek(800, ranges)).toEqual({ time: 750, clamped: true })
    expect(clampSeek(880, ranges)).toEqual({ time: 900, clamped: true })
    expect(clampSeek(1500, ranges)).toEqual({ time: 1000, clamped: true })
  })

  it("seeks only a seekable stream with known ranges", () => {
    expect(canSeek(true, ranges)).toBe(true)
    expect(canSeek(true, null)).toBe(false)
    expect(canSeek(true, [])).toBe(false)
    expect(canSeek(false, ranges)).toBe(false)
  })

  it("paints played, ready and not ready", () => {
    expect(trackGradient(250, 1000, ranges)).toBe(
      "linear-gradient(to right, var(--ns-hl) 0.00% 25.00%, var(--ns-muted) 25.00% 75.00%, " +
        "var(--ns-panel-2) 75.00% 90.00%, var(--ns-muted) 90.00% 100.00%)",
    )
  })
})

describe("WebVTT", () => {
  it("places playlist segments on the media timeline", () => {
    const playlist = "#EXTM3U\n#EXTINF:10.0,\nsubtitle3/segment0.vtt\n#EXTINF:8,\nsubtitle3/segment1.vtt\n"
    expect(vttSegments(playlist, "/api/stream/a/hls/subtitle3.m3u8")).toEqual([
      { url: "/api/stream/a/hls/subtitle3/segment0.vtt", start: 0, end: 10 },
      { url: "/api/stream/a/hls/subtitle3/segment1.vtt", start: 10, end: 18 },
    ])
  })

  it("reads a single .vtt file as it is", () => {
    expect(vttSegments("WEBVTT\n", "/api/stream/a/hls/subtitle3.vtt")).toEqual([
      { url: "/api/stream/a/hls/subtitle3.vtt", start: 0, end: Infinity },
    ])
  })

  it("parses cues and strips markup", () => {
    const cues = parseVtt(
      "WEBVTT\r\n\r\n1\r\n00:00:01.500 --> 00:00:04.000 align:start\r\n<i>Hello</i> &amp; goodbye\r\n\r\n01:02.000 --> 01:03.000\r\nTwo\nlines\r\n",
    )
    expect(cues).toEqual([
      { start: 1.5, end: 4, text: "Hello & goodbye" },
      { start: 62, end: 63, text: "Two\nlines" },
    ])
    expect(cueText(cues, 2)).toBe("Hello & goodbye")
    expect(cueText(cues, 4)).toBe("")
  })
})

describe("capabilities", () => {
  const plays = (types: RegExp) => ({
    video: { canPlayType: (t: string): CanPlayTypeResult => (types.test(t) ? "probably" : "") },
    mediaSource: undefined,
  })
  // The server rejects anything else.
  const ACCEPTED = /^[A-Za-z0-9._+-]{1,32}$/

  it("never offers an Apple browser matroska or webm files", () => {
    const apple = capabilities({ ...plays(/avc1|hvc1|mp4a|matroska|webm/), vendor: "Apple Computer, Inc." })
    expect(apple.formats).toEqual(["mp4"])
    expect(apple.videoCodecs).toEqual(expect.arrayContaining(["h264", "hevc", "h265"]))
    const chrome = capabilities({ ...plays(/avc1|mp4a|matroska|webm/), vendor: "Google Inc." })
    expect(chrome.formats).toEqual(["mp4", "matroska", "webm"])
    for (const list of [chrome.formats, chrome.videoCodecs, chrome.audioCodecs, apple.videoCodecs]) {
      expect(list.length).toBeLessThanOrEqual(16)
      list.forEach((item) => expect(item).toMatch(ACCEPTED))
    }
    expect(chrome.maxAudioChannels).toBe(2)
  })
})
