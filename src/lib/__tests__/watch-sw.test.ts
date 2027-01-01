import { readFileSync } from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const source = readFileSync(path.join(process.cwd(), "public/watch-sw.js"), "utf8")
const ORIGIN = "https://peak.example.ts.net"
const SHELL = `<script src="/_next/static/chunks/app.js"></script><link href="/_next/static/chunks/app.css">`

/** The worker with an in-memory cache and a server we control. */
function worker(server: (path: string) => Response | Error) {
  const cache = new Map<string, Response>()
  const key = (k: string | { url: string }) => new URL(typeof k === "string" ? k : k.url, ORIGIN).pathname
  const caches = {
    open: async () => ({
      match: async (k: string) => cache.get(key(k))?.clone(),
      put: async (k: string, res: Response) => void cache.set(key(k), res),
      keys: async () => [...cache.keys()].map((p) => ({ url: ORIGIN + p })),
      delete: async (k: { url: string }) => cache.delete(key(k)),
    }),
  }
  const fetch = async (input: string | { url: string }) => {
    const answer = server(key(input))
    if (answer instanceof Error) throw answer
    return answer
  }
  const handlers: Record<string, (event: unknown) => void> = {}
  const self = {
    addEventListener: (type: string, handler: (event: unknown) => void) => (handlers[type] = handler),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
    location: { origin: ORIGIN },
  }
  new Function("self", "caches", "fetch", source)(self, caches, fetch)

  async function visit(pathname: string, mode = "navigate") {
    const waits: Promise<unknown>[] = []
    let answer: Promise<Response> | undefined
    handlers.fetch({
      request: { method: "GET", mode, url: ORIGIN + pathname },
      respondWith: (value: Promise<Response>) => (answer = value),
      waitUntil: (value: Promise<unknown>) => waits.push(value),
    })
    const response = await answer
    await Promise.all(waits)
    return response
  }
  return { cache, visit }
}

const ok = (body: string) => new Response(body)
const good = (p: string) => ok(p === "/watch" ? SHELL : p)

describe("watch-sw", () => {
  it("keeps the page and the files it names, and serves them when Peak is gone", async () => {
    let up = true
    const sw = worker((p) => (up ? good(p) : new Error("offline")))
    await sw.visit("/watch")
    expect([...sw.cache.keys()].sort()).toEqual([
      "/_next/static/chunks/app.css",
      "/_next/static/chunks/app.js",
      "/grain-dark.png",
      "/grain-light.png",
      "/watch",
    ])
    up = false
    expect(await (await sw.visit("/watch"))!.text()).toBe(SHELL)
  })

  it("serves the shell when a proxy says Peak is down", async () => {
    let up = true
    const sw = worker((p) => (up ? good(p) : new Response("bad gateway", { status: 502 })))
    await sw.visit("/watch")
    up = false
    expect(await (await sw.visit("/watch"))!.text()).toBe(SHELL)
  })

  it("never keeps a redirect or an error, and never touches the API", async () => {
    const pin = new Response("PIN page")
    Object.defineProperty(pin, "redirected", { value: true })
    const sw = worker(() => pin)
    await sw.visit("/watch")
    expect(sw.cache.size).toBe(0)
    expect(await sw.visit("/api/status", "cors")).toBeUndefined()
  })

  it("drops files a newer page no longer names", async () => {
    let shell = SHELL
    const sw = worker((p) => ok(p === "/watch" ? shell : p))
    await sw.visit("/watch")
    shell = `<script src="/_next/static/chunks/next.js"></script>`
    await sw.visit("/watch")
    expect(sw.cache.has("/_next/static/chunks/app.js")).toBe(false)
    expect(sw.cache.has("/_next/static/chunks/next.js")).toBe(true)
  })
})
