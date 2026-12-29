import { promises as fs } from "fs"
import path from "path"
import { parseChannels } from "@/lib/channels"
import { playLabel } from "@/lib/labels"
import { logEvent } from "@/lib/log"
import { dataDir, defaultShelfPath } from "@/lib/paths"
import {
  DEFAULT_POLICY,
  DEFAULT_STORE,
  type AppStore,
  type PlaybackPolicy,
} from "@/lib/types"

const DATA_DIR = dataDir()
const STORE_PATH = path.join(DATA_DIR, "store.json")
const DEFAULT_SHELF_PATH = defaultShelfPath()

/**
 * One queue for every write and read-modify-write, so two API calls or a timer
 * and an API call can't overwrite each other's changes. A failed step never
 * blocks the steps queued after it.
 *
 * It lives on globalThis: the production build bundles this module more than
 * once (server-rendered pages and API routes), and two queues would let their
 * writes interleave again.
 */
const globalForStore = globalThis as typeof globalThis & { __nightscreenStoreQueue?: Promise<unknown> }

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = (globalForStore.__nightscreenStoreQueue ?? Promise.resolve()).then(task, task)
  globalForStore.__nightscreenStoreQueue = run.catch(() => undefined)
  return run
}

async function writeFileAtomic(store: AppStore): Promise<void> {
  // The store holds the shelf, history and settings: keep it to this user.
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 })
  // A unique temp name, so two writers can never rename each other's file.
  const tmp = `${STORE_PATH}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  const handle = await fs.open(tmp, "w", 0o600)
  try {
    await handle.writeFile(JSON.stringify(store, null, 2), "utf8")
    // On disk before the rename, so a power cut can't leave an empty store.json.
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await fs.rename(tmp, STORE_PATH)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

function withDefaults(raw: Partial<AppStore> | null | undefined): AppStore {
  const policy: PlaybackPolicy = {
    ...DEFAULT_POLICY,
    ...(raw?.policy ?? {}),
  }
  // Prefer explicit env override for cloud / headless boxes.
  if (process.env.NIGHTSCREEN_MOCK === "1") {
    policy.mockLaunch = true
  }
  const shows = raw?.shows ?? []
  return {
    shows,
    ...(Array.isArray(raw?.lineups) ? { lineups: raw.lineups } : {}),
    ...(raw?.upcomingMatches ? { upcomingMatches: raw.upcomingMatches } : {}),
    // Stores from before channels have none: only "Everything" exists.
    ...(Array.isArray(raw?.channels) ? { channels: parseChannels(raw.channels, shows) } : {}),
    ...(Array.isArray(raw?.sources) ? { sources: raw.sources } : {}),
    policy,
    runtime: withLabels(
      {
        ...DEFAULT_STORE.runtime,
        ...(raw?.runtime ?? {}),
        recentLaunches: raw?.runtime?.recentLaunches ?? [],
      },
      shows,
    ),
    progress: raw?.progress ?? {},
    // Stores from before smart shuffle have none: every episode counts as unplayed.
    history: cleanHistory(raw?.history),
  }
}

/** Now playing and resume points saved before labels existed get theirs. */
function withLabels(runtime: AppStore["runtime"], shows: AppStore["shows"]): AppStore["runtime"] {
  const labelled = <T extends { showId: string; season: number; episode: number; label?: string }>(
    point: T | null | undefined,
  ) => (point && !point.label ? { ...point, label: playLabel(shows.find((s) => s.id === point.showId) ?? {}, point) } : point)
  return { ...runtime, nowPlaying: labelled(runtime.nowPlaying) ?? null, resume: labelled(runtime.resume) ?? undefined }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * The play history with anything but finite play times dropped: one bad
 * entry (a string, null, a hand edit) would otherwise sort as NaN and upset
 * the smart shuffle.
 */
function cleanHistory(value: unknown): Record<string, Record<string, number>> {
  if (!isRecord(value)) return {}
  const out: Record<string, Record<string, number>> = {}
  for (const [showId, plays] of Object.entries(value)) {
    if (!isRecord(plays)) continue
    const kept: Record<string, number> = {}
    for (const [episodeId, at] of Object.entries(plays)) {
      if (typeof at === "number" && Number.isFinite(at)) kept[episodeId] = at
    }
    out[showId] = kept
  }
  return out
}

async function readShelfDefaults(): Promise<Partial<AppStore>> {
  try {
    const text = await fs.readFile(DEFAULT_SHELF_PATH, "utf8")
    return JSON.parse(text) as Partial<AppStore>
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT") return {}
    throw err
  }
}

/** Thrown when store.json is there but isn't valid JSON. */
class CorruptStoreError extends Error {}

function parseStore(text: string): AppStore {
  let raw: Partial<AppStore>
  try {
    raw = JSON.parse(text) as Partial<AppStore>
  } catch (err) {
    throw new CorruptStoreError(err instanceof Error ? err.message : String(err))
  }
  return withDefaults(raw)
}

export async function readStore(): Promise<AppStore> {
  try {
    return parseStore(await fs.readFile(STORE_PATH, "utf8"))
  } catch (err) {
    // First run, or a broken file: sort it out through the queue so parallel
    // readers create (or set aside) the file only once.
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || err instanceof CorruptStoreError) {
      return enqueue(readStoreUnlocked)
    }
    throw err
  }
}

/**
 * Keep a store.json that can't be read as store.json.corrupt-<time> and start
 * again from the defaults, so one bad write doesn't stop the app from opening.
 */
async function setAsideCorruptStore(reason: string): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const target = `${STORE_PATH}.corrupt-${stamp}`
  await fs.rename(STORE_PATH, target)
  logEvent("store", "store.json was unreadable; kept a copy and started from defaults", {
    reason,
    copy: target,
  })
}

async function seedStore(): Promise<AppStore> {
  const seeded = await readShelfDefaults()
  const store = withDefaults({
    ...DEFAULT_STORE,
    shows: seeded.shows ?? [],
    sources: seeded.sources,
    channels: seeded.channels,
    policy: seeded.policy,
  })
  await writeFileAtomic(store)
  return store
}

async function readStoreUnlocked(): Promise<AppStore> {
  try {
    return parseStore(await fs.readFile(STORE_PATH, "utf8"))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return seedStore()
    if (err instanceof CorruptStoreError) {
      await setAsideCorruptStore(err.message)
      return seedStore()
    }
    throw err
  }
}

export async function writeStore(store: AppStore): Promise<void> {
  await enqueue(() => writeFileAtomic(store))
}

export async function updateStore(
  mutator: (store: AppStore) => AppStore | void,
): Promise<AppStore> {
  return enqueue(async () => {
    const current = await readStoreUnlocked()
    const next = mutator(current) ?? current
    await writeFileAtomic(next)
    return next
  })
}
