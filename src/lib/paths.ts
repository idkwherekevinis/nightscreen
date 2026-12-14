import path from "path"

/**
 * Where Nightscreen keeps things. Running from a checkout, both are the repo
 * folder (as before). The desktop app sets them so the code can live in a
 * read-only bundle while your shelf and settings go in your user folder.
 */

/** Folder holding scripts/ and data/default-shelf.json (NIGHTSCREEN_APP_ROOT). */
export function appRoot(): string {
  return process.env.NIGHTSCREEN_APP_ROOT || /*turbopackIgnore: true*/ process.cwd()
}

/** Folder for store.json, the log, caches and the internal token (NIGHTSCREEN_DATA_DIR). */
export function dataDir(): string {
  return process.env.NIGHTSCREEN_DATA_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
}

export function dataPath(name: string): string {
  return path.join(dataDir(), name)
}

export function scriptPath(name: string): string {
  return path.join(appRoot(), "scripts", name)
}

/** The shelf and settings a fresh install starts with. */
export function defaultShelfPath(): string {
  return path.join(appRoot(), "data", "default-shelf.json")
}
