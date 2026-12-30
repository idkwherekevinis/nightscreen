import type { LineupHours } from "@/lib/lineup-contract"

/** True when a status or policy payload includes the lineup v2 hours field. */
export function hasLineupHours(value: unknown): value is LineupHours {
  return value === 2 || value === 3 || value === 4 || value === 6
}

/** True when GET /api/status came from an install that can plan a lineup. */
export function statusHasLineup(status: { policy?: object } | null | undefined): boolean {
  const hours = status?.policy && "lineupHours" in status.policy ? status.policy.lineupHours : undefined
  return hasLineupHours(hours)
}

/** True when GET /api/lineup returned a lineup the current site can show. */
export function isLineupBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return false
  const row = body as { entries?: unknown; revision?: unknown }
  return Array.isArray(row.entries) && typeof row.revision === "number"
}
