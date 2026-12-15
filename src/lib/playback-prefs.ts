import { readStore } from "@/lib/store"
import { DEFAULT_POLICY, type PlaybackPolicy } from "@/lib/types"

export type PlaybackPrefs = Pick<
  PlaybackPolicy,
  "audioPreference" | "originalAudio" | "subtitles" | "subtitleLanguages"
>

export const DEFAULT_PREFS: PlaybackPrefs = {
  audioPreference: DEFAULT_POLICY.audioPreference,
  originalAudio: DEFAULT_POLICY.originalAudio,
  subtitles: DEFAULT_POLICY.subtitles,
  subtitleLanguages: DEFAULT_POLICY.subtitleLanguages,
}

const ENGLISH_AUDIO = "eng,en,enm,english"

export async function currentPrefs(): Promise<PlaybackPrefs> {
  try {
    const { policy } = await readStore()
    return {
      audioPreference: policy.audioPreference,
      originalAudio: policy.originalAudio,
      subtitles: policy.subtitles,
      subtitleLanguages: policy.subtitleLanguages,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

/** Clean a typed language list into mpv's format: letters, digits and dashes, comma-separated. */
export function cleanLanguageList(input: string, fallback = DEFAULT_PREFS.subtitleLanguages): string {
  const codes = input
    .split(/[\s,]+/)
    .map((c) => c.trim())
    .filter((c) => /^[A-Za-z][A-Za-z0-9-]{0,15}$/.test(c))
  const unique = [...new Set(codes)].slice(0, 12)
  return unique.length > 0 ? unique.join(",") : fallback
}

/** mpv options for the chosen audio and subtitle behavior. */
export function mpvLanguageArgs(prefs: PlaybackPrefs): string[] {
  const original = cleanLanguageList(prefs.originalAudio, "")
  // No original language set: leave the track to the file's own default.
  const alang =
    prefs.audioPreference === "dub"
      ? [ENGLISH_AUDIO, original].filter(Boolean).join(",")
      : original
  const slang = cleanLanguageList(prefs.subtitleLanguages)
  const args = [...(alang ? [`--alang=${alang}`] : []), `--slang=${slang}`]
  if (!prefs.subtitles) {
    // Subtitles stay loaded so they can be turned on in mpv (v), just hidden.
    args.push("--sid=auto", "--sub-visibility=no")
  } else {
    args.push(
      "--sid=auto",
      "--sub-visibility=yes",
      "--sub-auto=fuzzy",
      "--subs-with-matching-audio=" + (prefs.audioPreference === "dub" ? "no" : "yes"),
      "--sub-forced-events-only=no",
    )
  }
  // Read by scripts/mpv-prefer-dialogue-subs.lua.
  args.push(
    `--script-opts=nightscreen-subs=${prefs.subtitles ? "yes" : "no"},nightscreen-slang=${slang.replace(/,/g, "+")}`,
  )
  return args
}
