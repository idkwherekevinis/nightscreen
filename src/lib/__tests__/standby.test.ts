import { describe, expect, it } from "vitest"
import { standby } from "@/lib/standby"

const ready = { setupFailures: 0, shelfSize: 15, enabledCount: 15, channelName: null }

describe("standby", () => {
  it("offers Start with the count of titles that can play", () => {
    expect(standby(ready)).toEqual({ cta: "start", line: "15 titles · Ready to play", warn: false })
    expect(standby({ ...ready, enabledCount: 1 }).line).toBe("1 title · Ready to play")
  })

  it("swaps Start for Finish setup while setup is broken", () => {
    expect(standby({ ...ready, setupFailures: 2 })).toEqual({
      cta: "finish-setup",
      line: "2 things need fixing before anything can play",
      warn: true,
    })
    expect(standby({ ...ready, setupFailures: 1 }).line).toBe("1 thing needs fixing before anything can play")
  })

  it("asks for titles when the shelf is empty", () => {
    expect(standby({ ...ready, shelfSize: 0, enabledCount: 0 }).cta).toBe("add-titles")
  })

  it("says when nothing in the channel is turned on", () => {
    expect(standby({ ...ready, enabledCount: 0, channelName: "Comfy" }).line).toBe(
      "Nothing in Comfy is turned on",
    )
    expect(standby({ ...ready, enabledCount: 0 }).line).toBe("No titles are turned on")
  })
})
