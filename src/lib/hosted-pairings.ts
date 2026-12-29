import { createHash, randomBytes } from "crypto"
import fs from "fs"
import { dataPath } from "@/lib/paths"
import { writePrivateFile } from "@/lib/setup"

type HostedPairing = { hash: string; origin: string; createdAt: string; revokedAt?: string }

const REVOKED_KEPT_MS = 30 * 24 * 60 * 60_000

const file = () => dataPath(".hosted-pairings.json")
const sha256 = (token: string) => createHash("sha256").update(token).digest("hex")

function read(): HostedPairing[] {
  try {
    const list = JSON.parse(fs.readFileSync(file(), "utf8")) as HostedPairing[]
    return list.filter((p) => !p.revokedAt || Date.now() - Date.parse(p.revokedAt) < REVOKED_KEPT_MS)
  } catch {
    return []
  }
}

function write(list: HostedPairing[]) {
  writePrivateFile(file(), JSON.stringify(list))
}

export function issueToken(origin: string): string {
  const token = randomBytes(32).toString("hex")
  write([...read(), { hash: sha256(token), origin, createdAt: new Date().toISOString() }])
  return token
}

export function checkToken(token: string, origin: string): "valid" | "revoked" | "unknown" {
  const hash = sha256(token)
  const found = read().find((p) => p.hash === hash && p.origin === origin)
  if (!found) return "unknown"
  return found.revokedAt ? "revoked" : "valid"
}

export function revokeToken(token: string, origin: string) {
  const hash = sha256(token)
  const now = new Date().toISOString()
  write(read().map((p) => (p.hash === hash && p.origin === origin ? { ...p, revokedAt: now } : p)))
}

export function revokeAll(): number {
  const list = read()
  const now = new Date().toISOString()
  write(list.map((p) => ({ ...p, revokedAt: p.revokedAt ?? now })))
  return list.filter((p) => !p.revokedAt).length
}

/** How many browsers are paired right now, so the local page can send people to the hosted site. */
export function activePairings(): number {
  return read().filter((p) => !p.revokedAt).length
}
