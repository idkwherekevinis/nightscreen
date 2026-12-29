// nightscreen.wherekevin.is: the static site in ./dist, which talks to the
// Nightscreen running on the visitor's computer (src/lib/setup.ts trusts this
// origin for CORS).

// The install scripts, served from main so the one-liners never go stale.
const SCRIPTS = {
  "/setup.sh": "https://raw.githubusercontent.com/idkwherekevinis/nightscreen/main/scripts/setup.sh",
  "/setup.ps1": "https://raw.githubusercontent.com/idkwherekevinis/nightscreen/main/scripts/setup.ps1",
}
const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

// Poster art comes from whatever https host the catalogs name.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https: data:",
  "manifest-src 'self'",
  "connect-src 'self' http://localhost:* http://127.0.0.1:*",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

const notFound = () =>
  new Response("Not found\n", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", ...SECURITY },
  })

async function asset(req, env) {
  const url = new URL(req.url)
  // One page serves both; it reads location.pathname.
  const isRemote = url.pathname === "/remote" || url.pathname === "/remote/"
  const found = await env.ASSETS.fetch(isRemote ? new Request(new URL("/", url), req) : req)
  if (found.status === 404) return notFound()
  const response = new Response(found.body, found)
  for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value)
  response.headers.set("x-frame-options", "DENY")
  response.headers.set("content-security-policy", CSP)
  return response
}

async function script(source) {
  const upstream = await fetch(source, { cf: { cacheTtl: 300, cacheEverything: true } })
  if (!upstream.ok) {
    return new Response("Couldn't fetch the install script. Try again in a minute.\n", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY },
    })
  }
  return new Response(upstream.body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300", ...SECURITY },
  })
}

export default {
  fetch(req, env) {
    const { pathname } = new URL(req.url)
    if (pathname in SCRIPTS) return script(SCRIPTS[pathname])
    return asset(req, env)
  },
}
