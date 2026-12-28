import { afterEach, expect, it, vi } from "vitest"
import { SetupAuthError, setupClient } from "../setup-client"

const send = vi.fn<typeof fetch>()
const signal = new AbortController().signal

afterEach(() => {
  vi.unstubAllGlobals()
  send.mockReset()
})

it.each(["localhost", "127.0.0.1", "[::1]"])("pairs on the current origin for %s", async (host) => {
  vi.stubGlobal("fetch", send.mockResolvedValue(Response.json({ token: "local" })))
  expect(await setupClient(host).token(signal)).toBe("local")
  expect(send).toHaveBeenCalledWith("/api/setup/token", expect.objectContaining({ signal }))
})

it("never requests a token remotely and targets the local server for reads and writes", async () => {
  vi.stubGlobal("fetch", send)
  const client = setupClient("nightscreen.wherekevin.is")
  expect(await client.token(signal)).toBeNull()
  expect(send).not.toHaveBeenCalled()

  send.mockResolvedValueOnce(Response.json({ state: "needs_login", nextStep: "Sign in" }))
  await client.tailscale("manual")
  expect(send).toHaveBeenCalledWith("http://localhost:3847/api/setup/tailscale/install", expect.objectContaining({
    method: "POST",
    headers: { "x-nightscreen-setup-token": "manual" },
  }))

  const status = {
    os: "linux",
    stremio: { running: true, cors: true, url: "http://localhost:11470" },
    autostart: { enabled: false, supported: true },
    tailscale: { installed: false, loggedIn: false, state: "not_installed" },
  }
  send.mockResolvedValueOnce(Response.json(status))
  expect(await client.status(signal)).toEqual(status)
  expect(send).toHaveBeenCalledWith("http://localhost:3847/api/setup/status", expect.objectContaining({ signal }))
})

it("sends the requested autostart setting and surfaces pairing errors", async () => {
  vi.stubGlobal("fetch", send.mockResolvedValue(Response.json({
    error: { message: "Pair again", code: "forbidden" },
  }, { status: 403 })))
  await expect(setupClient("localhost").autostart({ enabled: false }, "bad")).rejects.toThrow("Pair again")
  expect(send).toHaveBeenCalledWith("/api/setup/autostart", expect.objectContaining({
    method: "PUT",
    headers: { "Content-Type": "application/json", "x-nightscreen-setup-token": "bad" },
    body: '{"enabled":false}',
  }))
})

it.each(["update", "stremio/start", "stremio/restart", "stremio/stop"] as const)(
  "pairs the %s request and preserves the action log on HTTP 500",
  async (path) => {
    const failure = { state: "error", log: "Command failed" }
    vi.stubGlobal("fetch", send.mockResolvedValue(Response.json(failure, { status: 500 })))
    expect(await setupClient("localhost").action(path, "abc")).toEqual(failure)
    expect(send).toHaveBeenCalledWith(`/api/setup/${path}`, expect.objectContaining({
      method: "POST",
      headers: { "x-nightscreen-setup-token": "abc" },
    }))
  },
)

it("throws SetupAuthError on HTTP 401 when PIN lock is active", async () => {
  vi.stubGlobal("fetch", send.mockResolvedValue(Response.json({ error: "PIN required" }, { status: 401 })))
  await expect(setupClient("localhost").status(signal)).rejects.toBeInstanceOf(SetupAuthError)
})
