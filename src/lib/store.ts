import { promises as fs } from "fs"
import path from "path"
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
 */
let queue: Promise<unknown> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

async function writeFileAtomic(store: AppStore): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true })
  // A unique temp name, so two writers can never rename each other's file.
  const tmp = `${STORE_PATH}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf8")
  await fs.rename(tmp, STORE_PATH)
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
  return {
    shows: raw?.shows ?? [],
    ...(Array.isArray(raw?.sources) ? { sources: raw.sources } : {}),
    policy,
    runtime: {
      ...DEFAULT_STORE.runtime,
      ...(raw?.runtime ?? {}),
      recentLaunches: raw?.runtime?.recentLaunches ?? [],
    },
    progress: raw?.progress ?? {},
  }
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

export async function readStore(): Promise<AppStore> {
  try {
    const text = await fs.readFile(STORE_PATH, "utf8")
    return withDefaults(JSON.parse(text) as Partial<AppStore>)
  } catch (err) {
    // First run: seed through the queue so parallel readers create the file once.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return enqueue(readStoreUnlocked)
    throw err
  }
}

async function readStoreUnlocked(): Promise<AppStore> {
  try {
    const text = await fs.readFile(STORE_PATH, "utf8")
    return withDefaults(JSON.parse(text) as Partial<AppStore>)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT") {
      const seeded = await readShelfDefaults()
      const store = withDefaults({
        ...DEFAULT_STORE,
        shows: seeded.shows ?? [],
        sources: seeded.sources,
        policy: seeded.policy,
      })
      await writeFileAtomic(store)
      return store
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
