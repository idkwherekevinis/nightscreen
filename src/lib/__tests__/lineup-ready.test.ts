import { describe, expect, it } from "vitest"
import { hasLineupHours, isLineupBody, statusHasLineup } from "../lineup-ready"

describe("lineup capability", () => {
  it("accepts the hours a current install stores", () => {
    expect(hasLineupHours(4)).toBe(true)
    expect(statusHasLineup({ policy: { lineupHours: 4 } })).toBe(true)
  })

  it("treats a pre-lineup status as missing the capability", () => {
    expect(statusHasLineup({ policy: { bingeCount: 3 } })).toBe(false)
    expect(statusHasLineup({ policy: {} })).toBe(false)
    expect(statusHasLineup(null)).toBe(false)
  })

  it("recognizes a lineup response and rejects an old 404 body", () => {
    expect(isLineupBody({ entries: [], revision: 0 })).toBe(true)
    expect(isLineupBody({ error: "not found" })).toBe(false)
    expect(isLineupBody(null)).toBe(false)
  })
})
