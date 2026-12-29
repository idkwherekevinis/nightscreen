import os from "os"

/** Addresses other devices on the network can use to reach this machine. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === "IPv4" && !addr.internal) out.push(addr.address)
    }
  }
  return out
}

/** Where a phone on the same network opens the remote. */
export function remoteUrls(): string[] {
  const port = process.env.PORT || "3847"
  return lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
}

// ---- Host header check (DNS rebinding) --------------------------------------
//
// A web page can point its own domain at 127.0.0.1 or this machine's LAN
// address ("DNS rebinding"). The browser then treats Nightscreen as part of
// that site, so Origin matches Host and the CSRF guard can't tell. What the
// attacker can't change is the Host header, which still names their domain,
// so only names this machine actually answers to are let through.

/** Re-read interfaces this often, so a new DHCP lease is picked up. */
const CACHE_MS = 10_000
let cached: { at: number; hosts: Set<string> } | null = null

/** The hostname part of a Host header: lower-case, no port, no brackets. */
export function hostnameFromHeader(header: string | null | undefined): string | null {
  const value = header?.trim().toLowerCase()
  if (!value) return null
  let host: string
  if (value.startsWith("[")) {
    const end = value.indexOf("]")
    if (end < 0) return null
    host = value.slice(1, end)
  } else {
    // A bare IPv6 address has several colons; a name or IPv4 has at most one.
    const colons = value.split(":").length - 1
    host = colons === 1 ? value.slice(0, value.indexOf(":")) : value
  }
  host = host.replace(/\.$/, "")
  return host || null
}

/** Extra names from NIGHTSCREEN_ALLOWED_HOSTS (Tailscale names, a reverse proxy). */
export function extraAllowedHosts(): string[] {
  return (process.env.NIGHTSCREEN_ALLOWED_HOSTS || "")
    .split(",")
    .map((entry) =>
      // People paste URLs as often as names; keep only the host.
      hostnameFromHeader(entry.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/.*$/, "")),
    )
    .filter((h): h is string => !!h)
}

function machineHosts(): Set<string> {
  const hosts = new Set(["localhost", "127.0.0.1", "::1"])
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) hosts.add(addr.address.toLowerCase().replace(/%.*$/, ""))
  }
  const name = os.hostname().toLowerCase().replace(/\.$/, "")
  if (name) {
    const short = name.split(".")[0]!
    // Home routers hand out names under these suffixes; an attacker's domain
    // can't use them, so they're safe to accept for DNS-rebinding purposes.
    for (const suffix of ["", ".local", ".lan", ".home", ".home.arpa", ".localdomain"]) {
      hosts.add(`${short}${suffix}`)
    }
    hosts.add(name)
  }
  return hosts
}

/** True when the Host header names this machine or an allowed extra host. */
export function isAllowedHost(header: string | null | undefined, now = Date.now()): boolean {
  const host = hostnameFromHeader(header)
  if (!host) return false
  if (!cached || now - cached.at > CACHE_MS) cached = { at: now, hosts: machineHosts() }
  if (cached.hosts.has(host)) return true
  return extraAllowedHosts().some((allowed) =>
    // "*.tailnet.ts.net" allows any name under that domain.
    allowed.startsWith("*.") ? host.endsWith(allowed.slice(1)) : host === allowed,
  )
}

/** For tests: forget the cached interface list. */
export function resetHostCache() {
  cached = null
}
