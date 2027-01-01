/*
 * Offline shell for /watch: only the page's HTML and the static files it names,
 * so that it can say Peak is unreachable instead of the browser's error page.
 * Never /api, and never a redirect or an error (that would be the PIN page).
 */
const CACHE = "nightscreen-watch-v1"
const SHELL = "/watch"
const NAVIGATION_LIMIT_MS = 4000
const ALWAYS = ["/grain-light.png", "/grain-dark.png"]
const STATIC = /^\/(?:_next\/static\/|icon-|grain-|favicon\.ico$)/
const NAMED = /\/(?:_next\/static\/[^"'\\\s<>)?#]+|icon-\d+\.png|favicon\.ico)/g

const isGoodPage = (response) => response.status === 200 && !response.redirected && response.type !== "opaqueredirect"

async function store(response) {
  const cache = await caches.open(CACHE)
  const html = await response.clone().text()
  const named = new Set([...(html.match(NAMED) ?? []), ...ALWAYS])
  await Promise.all(
    [...named].map(async (path) => {
      if (await cache.match(path)) return
      const file = await fetch(path)
      if (file.status === 200 && !file.redirected) await cache.put(path, file)
    }),
  )
  await cache.put(SHELL, response)
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url)
    if (pathname !== SHELL && !named.has(pathname)) await cache.delete(request)
  }
}

async function page(event) {
  const network = fetch(event.request)
  event.waitUntil(
    network.then((response) => (isGoodPage(response) ? store(response.clone()) : undefined)).catch(() => undefined),
  )
  const answered = network.then((response) => {
    if ([502, 503, 504].includes(response.status)) throw new Error("unreachable")
    return response
  })
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("slow")), NAVIGATION_LIMIT_MS)
  })
  try {
    return await Promise.race([answered, limit])
  } catch {
    const cached = await (await caches.open(CACHE)).match(SHELL)
    return cached ?? network
  } finally {
    clearTimeout(timer)
  }
}

async function file(request) {
  const cached = await (await caches.open(CACHE)).match(request)
  return cached ?? fetch(request)
}

self.addEventListener("install", (event) => {
  self.skipWaiting()
  event.waitUntil(
    fetch(SHELL, { cache: "no-store" })
      .then((response) => (isGoodPage(response) ? store(response) : undefined))
      .catch(() => undefined),
  )
})

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === "navigate" && url.pathname === SHELL) event.respondWith(page(event))
  else if (STATIC.test(url.pathname)) event.respondWith(file(request))
})
