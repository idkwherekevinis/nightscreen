// nightscreen.wherekevin.is: hands the browser to the Nightscreen running on
// this machine. The local server trusts this origin for CORS (src/lib/setup.ts).
const LOCAL = "http://localhost:3847"
// The install scripts, served from main so the one-liners never go stale.
const SCRIPTS = {
  "/setup.sh": "https://raw.githubusercontent.com/idkwherekevinis/nightscreen/main/scripts/setup.sh",
  "/setup.ps1": "https://raw.githubusercontent.com/idkwherekevinis/nightscreen/main/scripts/setup.ps1",
}
const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

const page = (path) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Nightscreen</title>
<style>
body{font:16px/1.5 "Avenir Next",system-ui,sans-serif;max-width:36rem;margin:18vh auto;padding:0 1.5rem}
code,pre{font:13px ui-monospace,monospace}pre{padding:.75rem;border:1px solid #8884;border-radius:8px;overflow:auto}
#off{display:none}a{color:inherit}
</style></head><body>
<h1>Nightscreen</h1>
<p id="on">Looking for Nightscreen on this computer…</p>
<div id="off">
<p>Nightscreen isn't running on this computer. Start it, or install it with one command.</p>
<p>macOS or Arch / CachyOS:</p>
<pre>curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash</pre>
<p>Windows (PowerShell):</p>
<pre>irm https://nightscreen.wherekevin.is/setup.ps1 | iex</pre>
<p><a href="${LOCAL}${path}">Try ${LOCAL.replace("http://", "")} anyway</a> · <a href="https://github.com/idkwherekevinis/nightscreen">GitHub</a></p>
</div>
<script>
const go = () => location.replace(${JSON.stringify(LOCAL + path)})
const off = () => { document.getElementById("on").style.display = "none"; document.getElementById("off").style.display = "block" }
const t = setTimeout(off, 2500)
fetch(${JSON.stringify(LOCAL + "/api/setup/status")}, { mode: "cors", targetAddressSpace: "local" })
  .then((r) => { clearTimeout(t); r.ok ? go() : off() })
  .catch(() => { clearTimeout(t); off() })
</script>
</body></html>`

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
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname in SCRIPTS) return script(SCRIPTS[url.pathname])
    const isRemote = url.pathname === "/remote" || url.pathname.startsWith("/remote/")
    if (url.pathname !== "/" && !isRemote) {
      return new Response("Not found\n", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", ...SECURITY },
      })
    }
    return new Response(page(isRemote ? "/remote" : "/"), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'",
        ...SECURITY,
      },
    })
  },
}
