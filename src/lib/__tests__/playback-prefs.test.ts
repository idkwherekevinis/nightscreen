import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/store", () => ({ readStore: async () => ({ policy: {} }) }))
const { DEFAULT_PREFS, cleanLanguageList, mpvLanguageArgs } = await import("@/lib/playback-prefs")
const { rankStreams } = await import("@/lib/streams")

describe("mpvLanguageArgs", () => {
  it("keeps the original Japanese-with-English-subs setup by default", () => {
    const args = mpvLanguageArgs(DEFAULT_PREFS)
    expect(args).toEqual(
      expect.arrayContaining([
        "--alang=jpn,ja,japanese,eng,en,enm,english",
        "--slang=eng,en,enm,enUS,en-US,english",
        "--sid=auto",
        "--sub-visibility=yes",
        "--sub-auto=fuzzy",
        "--subs-with-matching-audio=yes",
        "--sub-forced-events-only=no",
      ]),
    )
  })

  it("prefers English audio for dub", () => {
    const args = mpvLanguageArgs({ ...DEFAULT_PREFS, audioPreference: "dub" })
    expect(args).toContain("--alang=eng,en,enm,english,jpn,ja,japanese")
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
  it("puts subbed releases first for original audio", () => {
    expect(rankStreams([dub, sub], "original")[0]).toBe(sub)
  })
  it("puts dual-audio releases first for dub", () => {
    expect(rankStreams([sub, dub], "dub")[0]).toBe(dub)
  })
})
