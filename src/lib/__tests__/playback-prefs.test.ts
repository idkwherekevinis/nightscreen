import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/store", () => ({ readStore: async () => ({ policy: {} }) }))
const { DEFAULT_PREFS, cleanLanguageList, mpvLanguageArgs } = await import("@/lib/playback-prefs")
const { rankStreams, scoreStream } = await import("@/lib/streams")

describe("mpvLanguageArgs", () => {
  it("doesn't pick Japanese by default and leaves the track to the file", () => {
    const args = mpvLanguageArgs(DEFAULT_PREFS)
    expect(args.join(" ")).not.toMatch(/jpn|japanese/)
    expect(args.some((a) => a.startsWith("--alang"))).toBe(false)
    expect(args).toEqual(
      expect.arrayContaining([
        "--slang=eng,en,enm,enUS,en-US,english",
        "--sid=auto",
        "--sub-visibility=yes",
        "--sub-auto=fuzzy",
        "--subs-with-matching-audio=yes",
        "--sub-forced-events-only=no",
      ]),
    )
  })

  it("uses the original audio language setting", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, originalAudio: "fra, fr" })
    expect(args).toContain("--alang=fra,fr")
  })

  it("never lets the audio setting become another option", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, originalAudio: "ko,--script=/tmp/x.lua" })
    expect(args.join(" ")).not.toContain("/tmp/x.lua")
    expect(args).toContain("--alang=ko")
  })

  it("prefers English audio for dub, then the original", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, audioPreference: "dub", originalAudio: "jpn,ja" })
    expect(args).toContain("--alang=eng,en,enm,english,jpn,ja")
    expect(mpvLanguageArgs({ ...DEFAULT_PREFS, audioPreference: "dub" })).toContain("--alang=eng,en,enm,english")
    expect(args).toContain("--subs-with-matching-audio=no")
  })

  it("hides subtitles when they're off and tells the script", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, subtitles: false })
    expect(args).toContain("--sub-visibility=no")
    expect(args.find((a) => a.startsWith("--script-opts="))).toContain("nightscreen-subs=no")
  })

  it("never lets a language setting become another option", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, subtitleLanguages: "eng,--script=/tmp/x.lua" })
    expect(args.join(" ")).not.toContain("/tmp/x.lua")
    expect(args).toContain("--slang=eng")
  })
})

describe("cleanLanguageList", () => {
  it("falls back when nothing usable is left", () => {
    expect(cleanLanguageList("!!!")).toBe(DEFAULT_PREFS.subtitleLanguages)
  })
})

describe("stream ranking by audio choice", () => {
  const sub = { title: "[SubsPlease] Show - 01 (1080p).mkv" , infoHash: "a" }
  const dub = { title: "Show S01E01 1080p Dual Audio", infoHash: "b" }
  it("puts subbed anime releases first for original audio", () => {
    expect(rankStreams([dub, sub], "original", true)[0]).toBe(sub)
  })
  it("doesn't let fansub tags skew a release of anything else", () => {
    const film = { title: "Some.Movie.2019.1080p.BluRay.x264", infoHash: "c" }
    const tagged = { title: "[SubsPlease] Some.Movie.2019.1080p.BluRay.x264 subs", infoHash: "d" }
    expect(scoreStream(tagged, "original")).toBe(scoreStream(film, "original"))
    expect(scoreStream(tagged, "original", true)).toBeGreaterThan(scoreStream(film, "original", true))
  })
  it("puts dual-audio releases first for dub", () => {
    expect(rankStreams([sub, dub], "dub")[0]).toBe(dub)
  })
})
