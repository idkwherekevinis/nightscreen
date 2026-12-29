import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { DISCOVERY_MS, compatibility, discover } from "../local-server"
import { VERSION, fakeFetch, refused } from "./browser"

const LEGACY = { os: "linux", stremio: {}, autostart: {}, tailscale: {} }
const never = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
const signal = new AbortController().signal

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("finds Nightscreen at the usual address without trying the other ports", async () => {
  const calls = fakeFetch(() => Response.json(VERSION))
  expect((await discover(signal))?.base).toBe("http://localhost:3847")
  expect(calls).toHaveLength(1)
})

it("finds the desktop app on the port it moved to", async () => {
  fakeFetch(({ url }) => (url.port === "3852" ? Response.json(VERSION) : refused()))
  expect((await discover(signal))?.base).toBe("http://127.0.0.1:3852")
})

it("doesn't take another program on the port for Nightscreen", async () => {
  fakeFetch(({ url }) => (url.port === "3847" ? Response.json({ app: "other" }) : refused()))
  expect(await discover(signal)).toBeNull()
})

it("recognizes an install from before /api/version as too old", async () => {
  fakeFetch(({ url }) =>
    url.port === "3847" && url.pathname === "/api/setup/status" ? Response.json(LEGACY) : refused(),
  )
  const found = await discover(signal)
  expect(found).toMatchObject({ os: "linux", version: null })
  expect(compatibility(found!)).toBe("update-app")
})

it("gives up after 2.5 seconds when nothing answers", async () => {
  fakeFetch(({ init }) => never(init))
  let result: unknown = "pending"
  void discover(signal).then((found) => (result = found))
  await vi.advanceTimersByTimeAsync(DISCOVERY_MS - 1)
  expect(result).toBe("pending")
  await vi.advanceTimersByTimeAsync(1)
  expect(result).toBeNull()
})

it.each([
  [{ minApiVersion: 1, apiVersion: 3 }, "ok"],
  [{ minApiVersion: 2, apiVersion: 3 }, "reload-site"],
  [{ minApiVersion: 0, apiVersion: 0 }, "update-app"],
])("compares API versions %j as %s", (range, expected) => {
  const version = { ...VERSION, ...range } as never
  expect(compatibility({ base: "http://localhost:3847", os: "macos", version })).toBe(expected)
})
