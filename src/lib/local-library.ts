import fs from "fs"
import { promises as fsp } from "fs"
import os from "os"
import path from "path"
import type { AllowlistedShow } from "@/lib/types"

/**
 * Your own video files as a stream source. A folder is scanned (cached,
 * rescanned in the background), file and folder names are parsed for a title
 * and an episode number, and files are matched to shows on the shelf by name.
 * Nothing here touches the network: the show's episode list, used to place
 * absolute numbers ("Show - 75") in the right season, is passed in.
 */

export const VIDEO_EXTENSIONS = new Set([
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".webm",
  ".mov",
  ".ts",
  ".m2ts",
])
/** Folders more than this many levels below the root aren't entered. */
export const MAX_SCAN_DEPTH = 6
/** A scan stops after this many videos (and says it was cut short). */
export const MAX_SCAN_FILES = 20_000
/** A folder is scanned again after this long, or sooner when its own mtime changes. */
export const RESCAN_AFTER_MS = 10 * 60_000
const MAX_PATH_LENGTH = 1024

export function isVideoFile(name: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())
}

// ---- Checking a folder before it is added --------------------------------------

export type FolderCheck = { ok: true; path: string } | { ok: false; error: string }

/**
 * A folder the panel may add: an absolute path to an existing, readable
 * directory that isn't a whole drive. Returns the real path (symlinks
 * resolved), which is what gets stored and scanned.
 */
export async function validateFolderPath(input: unknown): Promise<FolderCheck> {
  if (typeof input !== "string") return { ok: false, error: "Type the folder's full path" }
  let text = input.trim()
  if (!text) return { ok: false, error: "Type the folder's full path" }
  if (text.length > MAX_PATH_LENGTH || /[\0\r\n]/.test(text)) {
    return { ok: false, error: "That doesn't look like a folder path" }
  }
  if (text === "~" || text.startsWith("~/")) text = path.join(os.homedir(), text.slice(1))
  if (!path.isAbsolute(text)) {
    return { ok: false, error: "Use the folder's full path, such as /home/you/Anime or D:\\Anime" }
  }
  let real: string
  try {
    real = await fsp.realpath(text)
  } catch {
    return { ok: false, error: "That folder doesn't exist" }
  }
  let stat: fs.Stats
  try {
    stat = await fsp.stat(real)
  } catch {
    return { ok: false, error: "That folder doesn't exist" }
  }
  if (!stat.isDirectory()) return { ok: false, error: "That's a file, not a folder" }
  try {
    await fsp.access(real, fs.constants.R_OK | fs.constants.X_OK)
    await fsp.readdir(real)
  } catch {
    return { ok: false, error: "Nightscreen can't read that folder" }
  }
  if (path.parse(real).root === real) {
    return { ok: false, error: "Pick a folder, not a whole drive" }
  }
  return { ok: true, path: real }
}

// ---- Scanning ---------------------------------------------------------------------

export type LocalFile = {
  /** Absolute real path: what mpv plays. */
  path: string
  /** Path below the scanned folder, as it appears there (for parsing). */
  rel: string
  size: number
}

export type FolderScan = {
  root: string
  files: LocalFile[]
  /** True when the file or depth limit cut the scan short. */
  truncated: boolean
  scannedAt: number
  rootMtimeMs: number
  /** Set when the folder couldn't be read at all (gone, unplugged, no access). */
  error?: string
}

/** True when `child` is `root` itself or somewhere below it. */
export function isInside(root: string, child: string): boolean {
  const rel = path.relative(root, child)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

const SKIP_DIRS = new Set(["@eadir", "$recycle.bin", "system volume information", "lost+found"])

/**
 * Every video below `root`, at most `maxDepth` folders down and `maxFiles`
 * files in all. Symlinks are followed only when they point inside the folder,
 * so a link can't pull in (or reveal) anything outside it; hidden entries and
 * NAS bookkeeping folders are skipped. Never throws.
 */
export async function scanFolder(
  root: string,
  limits: { maxDepth?: number; maxFiles?: number } = {},
): Promise<FolderScan> {
  const maxDepth = limits.maxDepth ?? MAX_SCAN_DEPTH
  const maxFiles = limits.maxFiles ?? MAX_SCAN_FILES
  const scannedAt = Date.now()
  let realRoot: string
  let rootMtimeMs = 0
  try {
    realRoot = await fsp.realpath(root)
    const stat = await fsp.stat(realRoot)
    if (!stat.isDirectory()) throw new Error("not a directory")
    rootMtimeMs = stat.mtimeMs
  } catch {
    return { root, files: [], truncated: false, scannedAt, rootMtimeMs, error: "Folder not found" }
  }

  const files: LocalFile[] = []
  const visited = new Set<string>([realRoot])
  let truncated = false
  let full = false
  // [real directory, path relative to the root as seen, depth]
  const stack: Array<[string, string, number]> = [[realRoot, "", 0]]

  while (stack.length > 0 && !full) {
    const [dir, relDir, depth] = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const subdirs: Array<[string, string, number]> = []
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name.toLowerCase())) continue
      const entryPath = path.join(dir, entry.name)
      const rel = relDir ? path.join(relDir, entry.name) : entry.name
      let real = entryPath
      let isDir = entry.isDirectory()
      let isFile = entry.isFile()
      if (entry.isSymbolicLink()) {
        try {
          real = await fsp.realpath(entryPath)
        } catch {
          continue // dangling link
        }
        if (!isInside(realRoot, real)) continue
        try {
          const stat = await fsp.stat(real)
          isDir = stat.isDirectory()
          isFile = stat.isFile()
        } catch {
          continue
        }
      }
      if (isDir) {
        if (depth + 1 > maxDepth) {
          truncated = true
          continue
        }
        if (visited.has(real)) continue
        visited.add(real)
        subdirs.push([real, rel, depth + 1])
      } else if (isFile && isVideoFile(entry.name)) {
        let size = 0
        try {
          size = (await fsp.stat(real)).size
        } catch {
          continue
        }
        files.push({ path: real, rel, size })
        if (files.length >= maxFiles) {
          truncated = true
          full = true
          break
        }
      }
    }
    // Reversed so folders are walked in name order.
    for (let i = subdirs.length - 1; i >= 0; i--) stack.push(subdirs[i]!)
  }
  return { root, files, truncated, scannedAt, rootMtimeMs }
}

// ---- Cache --------------------------------------------------------------------------

type CacheEntry = { scan?: FolderScan; pending?: Promise<FolderScan> }
const globalForLibrary = globalThis as typeof globalThis & {
  __nightscreenLibrary?: Map<string, CacheEntry>
}
function cache(): Map<string, CacheEntry> {
  globalForLibrary.__nightscreenLibrary ??= new Map()
  return globalForLibrary.__nightscreenLibrary
}

function startScan(root: string): Promise<FolderScan> {
  const entry = cache().get(root) ?? {}
  if (entry.pending) return entry.pending
  const pending = scanFolder(root)
    .then((scan) => {
      cache().set(root, { scan })
      return scan
    })
    .finally(() => {
      const now = cache().get(root)
      if (now?.pending === pending) cache().set(root, { scan: now.scan })
    })
  cache().set(root, { ...entry, pending })
  return pending
}

async function rootChanged(scan: FolderScan): Promise<boolean> {
  try {
    const stat = await fsp.stat(scan.root)
    return stat.mtimeMs !== scan.rootMtimeMs
  } catch {
    return !scan.error
  }
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  if (!Number.isFinite(ms)) return promise
  if (ms <= 0) return Promise.race([promise, Promise.resolve(null)])
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms))
  })
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer))
}

/**
 * A folder's files, from the cache when it is fresh. A stale cache (older
 * than RESCAN_AFTER_MS, or the folder's mtime changed) starts a scan in the
 * background; the caller waits for it up to `waitMs`, then makes do with the
 * older list. With nothing cached yet, resolves to null after `waitMs`
 * (the scan carries on). `force` always rescans and waits.
 */
export async function getFolderScan(
  root: string,
  opts: { force?: boolean; waitMs?: number } = {},
): Promise<FolderScan | null> {
  if (opts.force) {
    const pending = cache().get(root)?.pending
    if (pending) await pending.catch(() => undefined)
    return startScan(root)
  }
  const waitMs = opts.waitMs ?? Number.POSITIVE_INFINITY
  const entry = cache().get(root)
  if (entry?.scan) {
    const stale =
      Date.now() - entry.scan.scannedAt > RESCAN_AFTER_MS || (await rootChanged(entry.scan))
    if (!stale) return entry.scan
    const fresh = await within(startScan(root), waitMs)
    return fresh ?? entry.scan
  }
  return within(startScan(root), waitMs)
}

/** Forget cached scans (tests, or a folder removed from the list). */
export function clearFolderCache(root?: string): void {
  if (root) cache().delete(root)
  else cache().clear()
}

/** A local path Nightscreen itself found and may hand to mpv. */
export function isPlayableLocalFile(file: string): boolean {
  if (typeof file !== "string" || !path.isAbsolute(file) || /[\0\r\n]/.test(file)) return false
  if (!isVideoFile(file)) return false
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

// ---- Parsing names --------------------------------------------------------------------

/** Words that describe a release, not the show. */
const RELEASE_WORDS =
  /\b(?:\d{3,4}p|4k|uhd|hdr(?:10)?|sdr|x26[45]|h ?26[45]|hevc|avc|av1|xvid|divx|10 ?bit|8 ?bit|hi10p?|aac(?: ?2 ?0)?|flac|ac3|e ?ac3|dts(?: ?hd)?|truehd|opus|mp3|dd ?p? ?[257] ?[01]|web(?: ?dl| ?rip)?|amzn|nf|cr|hidive|blu ?ray|bd ?rip|bd|br ?rip|hdtv|dvd(?: ?rip)?|remux|proper|repack|dual ?audio|multi ?(?:audio|subs?)?|multi|subbed|dubbed|uncensored|batch|complete|eng(?:lish)?|jpn)\b/gi

const EXTRA_WORDS = /\b(?:nc ?op|nc ?ed|creditless|sample|trailer|teaser|preview|menu|extras?|bonus|featurettes?|pv ?\d*)\b/i

/** Lowercase letters and digits only, words split by single spaces. */
export function normalizeTitle(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^the /, "")
}

function compact(text: string): string {
  return normalizeTitle(text).replace(/ /g, "")
}

export type ParsedName = {
  /** Normalized title (no group tags, quality, season or episode words). */
  title: string
  season?: number
  /** Episode within `season`, from S01E04, 1x04 or "Season 1 Episode 4". */
  episode?: number
  /**
   * A number with no season of its own ("Show - 75", "Ep 04"): the episode
   * within `season` when that is known and fits, otherwise counted across
   * the whole show.
   */
  number?: number
  year?: number
  /** Openings, endings, trailers, samples: never played as an episode. */
  extra: boolean
}

function stripTags(name: string): { text: string; year?: number } {
  let text = name.replace(/\[[^\]]*\]/g, " ").replace(/\{[^}]*\}/g, " ")
  let year: number | undefined
  const paren = text.match(/\((19\d\d|20\d\d)\)/)
  if (paren) year = Number(paren[1])
  text = text.replace(/\([^)]*\)/g, " ")
  // Dots and underscores separate words in scene names; keep " - ".
  text = text.replace(/[._]+/g, " ")
  text = text.replace(RELEASE_WORDS, " ")
  if (year === undefined) {
    const bare = text.match(/^(.+?\S)\s+(19\d\d|20\d\d)(?=\s|$)/)
    if (bare && /[a-z]/i.test(bare[1]!)) {
      year = Number(bare[2])
      text = `${bare[1]} ${text.slice(bare[0].length)}`
    }
  }
  return { text: text.replace(/\s+/g, " ").trim(), year }
}

/** "2nd Season", "Season 2", "S2" in a title: the season, and the title without it. */
function takeSeasonHint(text: string): { text: string; season?: number } {
  const patterns = [
    /\b(\d{1,2})(?:st|nd|rd|th) season\b/i,
    /\bseason ?(\d{1,2})\b/i,
    /\bs(\d{1,2})\b/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m) {
      return { text: (text.slice(0, m.index) + " " + text.slice(m.index! + m[0].length)).trim(), season: Number(m[1]) }
    }
  }
  return { text }
}

/** Parse one file name (with or without its extension). */
export function parseFileName(fileName: string): ParsedName {
  const base = isVideoFile(fileName) ? fileName.slice(0, -path.extname(fileName).length) : fileName
  const extra = EXTRA_WORDS.test(base.replace(/[._]+/g, " "))
  const { text, year } = stripTags(base)
  const out: ParsedName = { title: "", extra, ...(year ? { year } : {}) }

  const finish = (before: string) => {
    const hint = takeSeasonHint(before)
    if (hint.season !== undefined && out.season === undefined) out.season = hint.season
    // A trailing " -" left from "Show - 03".
    out.title = normalizeTitle(hint.text.replace(/\s-\s*$/, ""))
    return out
  }

  let m = text.match(/\bS(\d{1,2}) ?E(\d{1,4})(?:v\d)?\b/i)
  if (m) {
    out.season = Number(m[1])
    out.episode = Number(m[2])
    return finish(text.slice(0, m.index))
  }
  m = text.match(/(?:^|\s)(\d{1,2})x(\d{2,4})\b/i)
  if (m) {
    out.season = Number(m[1])
    out.episode = Number(m[2])
    return finish(text.slice(0, m.index))
  }
  m = text.match(/\bseason ?(\d{1,2})\b.*?\bep(?:isode)?\.? ?(\d{1,4})\b/i)
  if (m) {
    out.season = Number(m[1])
    out.episode = Number(m[2])
    return finish(text.slice(0, m.index))
  }
  // Anime fansub style: "Show - 12", "Show - 12v2", "Show - 012 END".
  m = text.match(/\s-\s(\d{1,4})(?:v\d)?(?=\s|$)/)
  if (m) {
    out.number = Number(m[1])
    return finish(text.slice(0, m.index))
  }
  m = text.match(/(?:^|\s)ep(?:isode)?\.? ?(\d{1,4})\b/i) ?? text.match(/(?:^|\s)E(\d{2,4})\b/i)
  if (m) {
    out.number = Number(m[1])
    return finish(text.slice(0, m.index))
  }
  // "03" alone, or "Show 03" with a zero-padded number ("Mob Psycho 100" stays a title).
  m = text.match(/^(\d{1,4})$/) ?? text.match(/^(.*\S)\s(0\d{1,3})(?:v\d)?$/)
  if (m) {
    const num = m.length === 2 ? m[1]! : m[2]!
    out.number = Number(num)
    return finish(m.length === 2 ? "" : m[1]!)
  }
  return finish(text)
}

export type ParsedVideo = ParsedName & {
  /** Normalized parent folder titles, nearest first (season folders left out). */
  folders: string[]
}

const SEASON_FOLDER = /^(?:season|series|s) ?(\d{1,2})$/i
const SPECIALS_FOLDER = /^(?:specials?|sp|ova|ovas|season 0+)$/i

/**
 * Parse a path below a scanned folder: the file name first, then its folders
 * for a season ("Season 2", "Show S2") and for the show's title.
 */
export function parseVideoPath(rel: string): ParsedVideo {
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  const fileName = parts.pop() ?? ""
  const parsed = parseFileName(fileName)
  const folders: string[] = []
  let folderSeason: number | undefined
  let extra = parsed.extra
  for (const dir of parts.reverse()) {
    const plain = dir.replace(/[._]+/g, " ").trim()
    const seasonOnly = plain.match(SEASON_FOLDER)
    if (seasonOnly) {
      folderSeason ??= Number(seasonOnly[1])
      continue
    }
    if (SPECIALS_FOLDER.test(plain)) {
      folderSeason ??= 0
      continue
    }
    if (EXTRA_WORDS.test(plain) && normalizeTitle(plain).split(" ").length <= 2) {
      extra = true
      continue
    }
    const { text } = stripTags(dir)
    const hint = takeSeasonHint(text)
    if (hint.season !== undefined) folderSeason ??= hint.season
    const title = normalizeTitle(hint.text)
    if (title) folders.push(title)
  }
  return {
    ...parsed,
    extra,
    ...(parsed.season === undefined && folderSeason !== undefined ? { season: folderSeason } : {}),
    folders,
  }
}

// ---- Matching files to the shelf ----------------------------------------------------

/**
 * Names a show can go by in a file name, compacted for comparison, with how
 * sure a match on each is: 2 for a full name, 1 for the part before a colon
 * ("Frieren" for "Frieren: Beyond Journey's End").
 */
export function showNameKeys(show: Pick<AllowlistedShow, "name" | "aliases">): Map<string, number> {
  const keys = new Map<string, number>()
  const add = (variant: string, strength: number) => {
    const key = compact(variant)
    if (key.length >= 2 && (keys.get(key) ?? 0) < strength) keys.set(key, strength)
  }
  for (const name of [show.name, ...(show.aliases ?? [])]) {
    if (!name) continue
    const noYear = name.replace(/\((19|20)\d\d\)/g, " ")
    add(name, 2)
    add(noYear, 2)
    add(noYear.split(/:| - /)[0] ?? "", 1)
  }
  return keys
}

export type MatchedFile = { file: LocalFile; parsed: ParsedVideo }

type ShelfShow = Pick<AllowlistedShow, "id" | "name" | "aliases" | "kind" | "year">

/**
 * Give each file to at most one show: the one named by the file's own title,
 * else by its nearest folder, preferring a full-name match and a show of the
 * right kind (numbered files go to series, the rest to films). Extras are
 * left out. `rootName` (the scanned folder's own name) counts as the
 * outermost folder, so a folder added for one show needs no subfolder.
 */
export function assignFiles(
  files: LocalFile[],
  shows: ShelfShow[],
  rootName?: string,
): Map<string, MatchedFile[]> {
  const byKey = new Map<string, Array<{ show: ShelfShow; strength: number }>>()
  for (const show of shows) {
    for (const [key, strength] of showNameKeys(show)) {
      const list = byKey.get(key) ?? []
      list.push({ show, strength })
      byKey.set(key, list)
    }
  }
  const out = new Map<string, MatchedFile[]>()
  for (const file of files) {
    const parsed = parseVideoPath(rootName ? `${rootName}/${file.rel}` : file.rel)
    if (parsed.extra) continue
    const candidates = [parsed.title, ...parsed.folders].filter(Boolean)
    let show: ShelfShow | undefined
    for (const candidate of candidates) {
      const options = (byKey.get(candidate.replace(/ /g, "")) ?? []).filter((o) =>
        fitsKind(o.show, parsed),
      )
      if (options.length === 0) continue
      show = options.reduce((best, o) => (o.strength > best.strength ? o : best)).show
      break
    }
    if (!show) continue
    const list = out.get(show.id) ?? []
    list.push({ file, parsed })
    out.set(show.id, list)
  }
  return out
}

function fitsKind(show: ShelfShow, parsed: ParsedVideo): boolean {
  const numbered =
    parsed.episode !== undefined || parsed.number !== undefined
  if (show.kind === "movie") {
    if (numbered) return false
    const showYear = Number(show.year?.match(/\d{4}/)?.[0])
    return !(parsed.year && showYear && parsed.year !== showYear)
  }
  return numbered
}

/**
 * assignFiles for a scan, remembered until the scan or the shelf's names
 * change (a scan can hold 20 000 names; parsing them on every pick is waste).
 */
const assignCache = new WeakMap<FolderScan, { signature: string; result: Map<string, MatchedFile[]> }>()

export function assignScan(scan: FolderScan, shows: ShelfShow[]): Map<string, MatchedFile[]> {
  const signature = JSON.stringify(
    shows.map((s) => [s.id, s.name, s.aliases ?? [], s.kind ?? "series", s.year ?? ""]),
  )
  const hit = assignCache.get(scan)
  if (hit && hit.signature === signature) return hit.result
  const result = assignFiles(scan.files, shows, path.basename(scan.root))
  assignCache.set(scan, { signature, result })
  return result
}

export type FolderSummary = {
  path: string
  /** Videos found (0 while the first scan runs). */
  videos: number
  /** Videos matched to a show on the shelf. */
  matched: number
  /** Shows with files here, most files first. */
  shows: Array<{ id: string; name: string; files: number }>
  truncated: boolean
  /** True while the first scan is still running. */
  scanning: boolean
  scannedAt?: string
  error?: string
}

/** What the panel shows for each folder: videos found and matched to the shelf. */
export async function summarizeFolders(
  paths: string[],
  shows: ShelfShow[],
  opts: { waitMs?: number; force?: boolean } = {},
): Promise<FolderSummary[]> {
  return Promise.all(
    paths.map(async (root): Promise<FolderSummary> => {
      const scan = await getFolderScan(root, { waitMs: opts.waitMs ?? 2000, force: opts.force })
      if (!scan) {
        return { path: root, videos: 0, matched: 0, shows: [], truncated: false, scanning: true }
      }
      const assigned = assignScan(scan, shows)
      const perShow = shows
        .map((show) => ({ id: show.id, name: show.name, files: assigned.get(show.id)?.length ?? 0 }))
        .filter((row) => row.files > 0)
        .sort((a, b) => b.files - a.files)
      return {
        path: root,
        videos: scan.files.length,
        matched: perShow.reduce((sum, row) => sum + row.files, 0),
        shows: perShow,
        truncated: scan.truncated,
        scanning: false,
        scannedAt: new Date(scan.scannedAt).toISOString(),
        ...(scan.error ? { error: scan.error } : {}),
      }
    }),
  )
}

export type EpisodeRef = { season: number; episode: number }

/** Regular (non-special) episodes in order, so absolute N is the Nth of them. */
function regularEpisodes(episodes: EpisodeRef[]): EpisodeRef[] {
  return episodes
    .filter((e) => e.season > 0)
    .slice()
    .sort((a, b) => a.season - b.season || a.episode - b.episode)
}

/**
 * The Cinemeta season and episode a parsed file stands for. `episodes` is the
 * show's episode list in Cinemeta numbering; without it, a number with no
 * season is taken as season 1.
 */
export function episodeForFile(
  parsed: ParsedName,
  episodes?: EpisodeRef[],
): EpisodeRef | null {
  if (parsed.episode !== undefined) {
    return { season: parsed.season ?? 1, episode: parsed.episode }
  }
  if (parsed.number === undefined) return null
  const n = parsed.number
  const regular = episodes ? regularEpisodes(episodes) : null
  if (parsed.season !== undefined) {
    // "2nd Season - 03": within the season, unless that season is shorter
    // than the number (some groups keep counting from season 1).
    if (!regular) return { season: parsed.season, episode: n }
    const inSeason = regular.filter((e) => e.season === parsed.season).length
    if (parsed.season === 0 || n <= inSeason || inSeason === 0) {
      return { season: parsed.season, episode: n }
    }
  }
  if (!regular || regular.length === 0) return n > 0 ? { season: 1, episode: n } : null
  const hit = regular[n - 1]
  return hit ? { season: hit.season, episode: hit.episode } : null
}

/** True when the file's number can't be placed without the show's episode list. */
export function needsEpisodeList(parsed: ParsedName, season: number): boolean {
  if (parsed.episode !== undefined || parsed.number === undefined) return false
  if (parsed.season !== undefined) return parsed.season !== season
  return season !== 1
}

/**
 * Files of one show that are the given episode. A film is any of its files.
 * `episodes` is loaded only when a number has to be placed across seasons.
 */
export async function filesForEpisode(
  show: ShelfShow,
  matched: MatchedFile[],
  season: number,
  episode: number,
  loadEpisodes?: () => Promise<EpisodeRef[] | null>,
): Promise<MatchedFile[]> {
  if (show.kind === "movie") return matched
  let list: EpisodeRef[] | null | undefined
  const out: MatchedFile[] = []
  for (const item of matched) {
    if (list === undefined && needsEpisodeList(item.parsed, season) && loadEpisodes) {
      list = await loadEpisodes().catch(() => null)
    }
    const ref = episodeForFile(item.parsed, list ?? undefined)
    if (ref && ref.season === season && ref.episode === episode) out.push(item)
  }
  return out
}

/** "S:E" keys of the episodes a show has as files (a film: "1:1"). */
export function localEpisodeKeys(
  show: ShelfShow,
  matched: MatchedFile[],
  episodes?: EpisodeRef[],
): Set<string> {
  if (show.kind === "movie") return new Set(matched.length > 0 ? ["1:1"] : [])
  const keys = new Set<string>()
  for (const item of matched) {
    const ref = episodeForFile(item.parsed, episodes)
    if (ref) keys.add(`${ref.season}:${ref.episode}`)
  }
  return keys
}
