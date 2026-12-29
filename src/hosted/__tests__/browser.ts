import { vi } from "vitest"

function storage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  }
}

/** A PermissionStatus the tests can change, including the change event. */
export function fakePermission(state: PermissionState) {
  return Object.assign(new EventTarget(), { state, name: "local-network-access" })
}

/** The bits of a browser the connection code touches. */
export function fakeBrowser(permission: PermissionState | "unsupported" = "unsupported") {
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = new EventTarget()
  const status = permission === "unsupported" ? null : fakePermission(permission)
  vi.stubGlobal("document", document)
  vi.stubGlobal("window", window)
  vi.stubGlobal("localStorage", storage())
  vi.stubGlobal("sessionStorage", storage())
  vi.stubGlobal("navigator", {
    permissions: {
      query: ({ name }: { name: string }) => {
        if (!status || name !== "local-network-access") return Promise.reject(new TypeError("unknown name"))
        return Promise.resolve(status)
      },
    },
  })
  return { document, window, permission: status }
}

type Handler = (request: { url: URL; init: RequestInit; headers: Headers }) => Response | Promise<Response>

/** Stubs fetch. A handler that throws stands for a connection that failed. */
export function fakeFetch(handler: Handler) {
  const calls: { method: string; url: string; headers: Headers }[] = []
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    calls.push({ method: init.method ?? "GET", url: input, headers })
    return handler({ url: new URL(input), init, headers })
  })
  return calls
}

export const refused = () => {
  throw new TypeError("Failed to fetch")
}

export const VERSION = {
  app: "nightscreen",
  version: "0.1.0",
  apiVersion: 1,
  minApiVersion: 1,
  os: "macos",
  install: "checkout",
}

export const apiError = (status: number, code: string, extra: object = {}) =>
  Response.json({ error: { code, message: code, ...extra } }, { status })
