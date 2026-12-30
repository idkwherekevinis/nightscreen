import type { LineupHours } from "@/lib/lineup-contract"

/** True when a status or policy payload includes the lineup v2 hours field. */
export function hasLineupHours(value: unknown): value is LineupHours {
  return value === 2 || value === 3 || value === 4 || value === 6
}

/** True when GET /api/status came from an install that can plan a lineup. */
export function statusHasLineup(status: unknown): boolean {
  if (!status || typeof status !== "object") return false
  const policy = "policy" in status ? status.policy : undefined
  if (!policy || typeof policy !== "object") return false
  const hours = "lineupHours" in policy ? policy.lineupHours : undefined
  return hasLineupHours(hours)
}

