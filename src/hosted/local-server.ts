/** Finding Nightscreen on this computer, and the plain requests to it. */
import type { VersionResponse } from "@/lib/local-api-contract"
import type { SetupOs } from "@/lib/setup-contract"

export const CLIENT_API_VERSION = 1
export const DEFAULT_PORT = 3847
/** The desktop app takes the next free port of these when 3847 is busy. */
const PORT_COUNT = 20

export const API_VERSION_HEADER = "X-Nightscreen-API-Version"
export const DISCOVERY_MS = 2500
const LEGACY_AFTER_MS = 1000
const OTHER_PORTS_AFTER_MS = 600

export type Found = {
  base: string
  /** Null for installs from before /api/version. */
  version: VersionResponse | null
  os: SetupOs
}

export type Compatibility = "ok" | "update-app" | "reload-site"

export function compatibility(found: Found): Compatibility {
  if (!found.version) return "update-app"
  if (CLIENT_API_VERSION < found.version.minApiVersion) return "reload-site"
  if (CLIENT_API_VERSION > found.version.apiVersion) return "update-app"
  return "ok"
}

/** Every request to this computer. No cookies, no cache, no redirects. */
export function fetchLocal(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { mode: "cors", credentials: "omit", cache: "no-store", redirect: "error", ...init })
}

const isOs = (value: unknown): value is SetupOs => value === "macos" || value === "linux" || value === "windows"

async function readJson(url: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const res = await fetchLocal(url, { signal })
  const data: unknown = res.ok ? await res.json() : null
  return data && typeof data === "object" ? (data as Record<string, unknown>) : null
}

async function askVersion(base: string, signal: AbortSignal): Promise<Found> {
  const data = await readJson(`${base}/api/version`, signal)
  if (
    data?.app !== "nightscreen" ||
    typeof data.apiVersion !== "number" ||
    typeof data.minApiVersion !== "number" ||
    !isOs(data.os)
  ) {
    throw new Error("Not Nightscreen")
  }
  return { base, version: data as unknown as VersionResponse, os: data.os }
}

/** Installs from before /api/version are recognized by their setup status. */
async function askLegacy(base: string, signal: AbortSignal): Promise<Found> {
  const data = await readJson(`${base}/api/setup/status`, signal)
  const known = [data?.stremio, data?.autostart, data?.tailscale].every((part) => part && typeof part === "object")
  if (!known || !isOs(data?.os)) throw new Error("Not Nightscreen")
  return { base, version: null, os: data.os }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function askEither(base: string, signal: AbortSignal): Promise<Found> {
  const version = askVersion(base, signal)
  const failed = version.then(
    () => new Promise<never>(() => {}),
    () => undefined,
  )
  const legacy = Promise.race([failed, wait(LEGACY_AFTER_MS, signal)]).then(() => askLegacy(base, signal))
  legacy.catch(() => undefined)
  // The version answer is the better one, so an old-style answer waits for it.
  return version.catch(() => legacy)
}

export function portOf(base: string): number {
  return Number(new URL(base).port)
}

/**
 * Looks for Nightscreen: the usual address first, then the ports the desktop
 * app moves to. Null when nothing answers in time.
 */
export async function discover(outer: AbortSignal, lastBase: string | null = null): Promise<Found | null> {
  const controller = new AbortController()
  const signal = AbortSignal.any([outer, controller.signal])
  const timer = setTimeout(() => controller.abort(), DISCOVERY_MS)
  const usual = `http://localhost:${DEFAULT_PORT}`
  const first = [...new Set([usual, lastBase ?? usual])]
  const others = Array.from({ length: PORT_COUNT }, (_, i) => `http://127.0.0.1:${DEFAULT_PORT + i}`).filter(
    (base) => !first.includes(base),
  )
  try {
    const likely = first.map((base) => askEither(base, signal))
    const failed = Promise.any(likely).then(
      () => new Promise<never>(() => {}),
      () => undefined,
    )
    const rest = Promise.race([failed, wait(OTHER_PORTS_AFTER_MS, signal)]).then(() => {
      signal.throwIfAborted()
      return Promise.any(others.map((base) => askVersion(base, signal)))
    })
    const stopped = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("Stopped looking"))),
    )
    return await Promise.race([Promise.any([...likely, rest]), stopped])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/** Whether the browser lets this page reach this computer, where it says so. */
export async function localPermission(): Promise<PermissionState | null> {
  const states = await Promise.all(permissionNames.map((name) => queryPermission(name)))
  const known = states.flatMap((status) => (status ? [status.state] : []))
  return known.find((state) => state === "denied") ?? known.find((state) => state === "prompt") ?? known[0] ?? null
}

/** Calls back when the visitor changes that permission. */
export function onPermissionChange(callback: () => void) {
  for (const name of permissionNames) {
    void queryPermission(name).then((status) => status?.addEventListener("change", callback))
  }
}

const permissionNames = ["loopback-network", "local-network-access"]

async function queryPermission(name: string): Promise<PermissionStatus | null> {
  try {
    return await navigator.permissions.query({ name: name as PermissionName })
  } catch {
    return null // This browser doesn't know the name.
  }
}
