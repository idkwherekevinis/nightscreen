import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createPairing } from "../pairing"
import { apiError, fakeBrowser, fakeFetch, refused } from "./browser"

const BASE = "http://localhost:3847"
const onPaired = vi.fn()
const onUnreachable = vi.fn()

beforeEach(() => void fakeBrowser())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** Pairing with a code on screen, and `confirm` as the next answer. */
async function withCode(confirm: (body: { id: string; code: string }) => Response) {
  const expiresAt = new Date(Date.now() + 120_000).toISOString()
  const calls = fakeFetch(({ url, init }) =>
    url.pathname.endsWith("/start")
      ? Response.json({ id: "first", expiresAt })
      : confirm(JSON.parse(String(init.body))),
  )
  const pairing = createPairing({ base: BASE, onPaired, onUnreachable })
  await pairing.start()
  return { pairing, calls }
}

it("trades a code typed any which way for a token", async () => {
  const seen: string[] = []
  const { pairing } = await withCode(({ code }) => {
    seen.push(code)
    return Response.json({ token: "abc", expiresAt: null })
  })
  await pairing.confirm(" h7k-m4p ")
  expect(seen).toEqual(["H7KM4P"])
  expect(onPaired).toHaveBeenCalledWith("abc")
})

it.each([
  ["code_mismatch", 400, {}, { step: "code", id: "first", note: "mismatch" }],
  ["code_expired", 410, {}, { step: "expired", early: true }],
  ["origin_not_allowed", 403, {}, { step: "refused" }],
  ["internal_error", 500, {}, { step: "refused" }],
])("shows %s as its own state", async (code, status, extra, expected) => {
  const { pairing } = await withCode(() => apiError(status, code, extra))
  await pairing.confirm("ABC234")
  expect(pairing.store.get()).toMatchObject(expected)
  expect(onPaired).not.toHaveBeenCalled()
})

it("waits as long as the server says when there were too many tries", async () => {
  const { pairing } = await withCode(() => apiError(429, "rate_limited", { retryAfterSeconds: 42 }))
  const before = Date.now()
  await pairing.confirm("ABC234")
  const now = pairing.store.get()
  expect(now.step === "limited" && now.until - before).toBeGreaterThanOrEqual(42_000)
})

it("switches to the code another tab asked for", async () => {
  const { pairing } = await withCode(({ id }) =>
    id === "second" ? Response.json({ token: "abc" }) : apiError(410, "code_expired"),
  )
  const stop = pairing.listen()
  const newValue = JSON.stringify({ base: BASE, id: "second", expiresAt: Date.now() + 120_000 })
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "nightscreen.hosted-pairing-attempt", newValue }))
  expect(pairing.store.get()).toMatchObject({ step: "code", id: "second", note: "replaced" })
  await pairing.confirm("ABC234")
  expect(onPaired).toHaveBeenCalledWith("abc")
  stop()
})

it("looks for Nightscreen again when nobody answers, and never asks for a code by itself", async () => {
  const calls = fakeFetch(refused)
  const pairing = createPairing({ base: BASE, onPaired, onUnreachable })
  expect(calls).toHaveLength(0)
  await pairing.start()
  expect(onUnreachable).toHaveBeenCalledOnce()
  expect(calls).toHaveLength(1)
})
