import { promises as fs } from "fs"
import path from "path"
import {
  DEFAULT_POLICY,
  DEFAULT_STORE,
  type AppStore,
  type PlaybackPolicy,
} from "@/lib/types"

const DATA_DIR = path.join(process.cwd(), "data")
const STORE_PATH = path.join(DATA_DIR, "store.json")
const DEFAULT_SHELF_PATH = path.join(DATA_DIR, "default-shelf.json")

let writeChain: Promise<void> = Promise.resolve()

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
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT") {
      const seeded = await readShelfDefaults()
      const store = withDefaults({
        ...DEFAULT_STORE,
        shows: seeded.shows ?? [],
        policy: seeded.policy,
      })
      await writeStore(store)
      return store
    }
    throw err
  }
}

export async function writeStore(store: AppStore): Promise<void> {
  writeChain = writeChain.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true })
    const tmp = `${STORE_PATH}.tmp`
    await fs.writeFile(tmp, JSON.stringify(store, null, 2), "utf8")
    await fs.rename(tmp, STORE_PATH)
  })
  await writeChain
}

export async function updateStore(
  mutator: (store: AppStore) => AppStore | void,
): Promise<AppStore> {
  const current = await readStore()
  const next = mutator(current) ?? current
  await writeStore(next)
  return next
}
