import { expect, it } from "vitest"
import { apiErrorMessage, readApiError } from "../api"

it("reads the contract's error shape, with its extra fields", () => {
  const error = { code: "rate_limited", message: "Too many attempts.", retryAfterSeconds: 42 }
  expect(readApiError({ error })).toEqual(error)
})

it("reads the plain string local routes send", () => {
  expect(apiErrorMessage({ error: "Show not found" }, "Failed")).toBe("Show not found")
})

it.each([null, undefined, {}, { error: null }, { error: {} }, "nope"])("falls back for %j", (data) => {
  expect(apiErrorMessage(data, "Failed")).toBe("Failed")
})
