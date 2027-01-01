import { describe, expect, it } from "vitest"
import type { PlaybackStatus } from "@/lib/local-api-contract"
import {
  deviceName,
  failureLead,
  heartbeatFor,
  initialModel,
  ownDevice,
  reduce,
  viewOf,
  type Event,
  type Model,
} from "@/lib/watch/state"

const browser = (phase: "preparing" | "ready" | "failed", extra: object = {}) => ({
  phase,
  seekable: true,
  readyRanges: null,
  ...extra,
})

/** A takeover that is pending: Peak still holds playback. */
const pending = (launchId = "a"): PlaybackStatus => ({
  target: "mpv",
  launchId,
  startAtSec: 522,
  browser: browser("preparing"),
})
const ours = (phase: "preparing" | "ready" | "failed" = "ready", launchId = "a"): PlaybackStatus => ({
  target: "browser",
  device: "iphone",
  launchId,
  startAtSec: 522,
  browser: browser(phase),
})
const onPeak: PlaybackStatus = { target: "mpv" }

const status = (s: PlaybackStatus, extra: Partial<Extract<Event, { type: "status" }>> = {}): Event => ({
  type: "status",
  status: s,
  device: "iphone",
  running: true,
  sinceLastBeatMs: 1000,
  ...extra,
})

const run = (...events: Event[]): Model => events.reduce(reduce, initialModel)
const take: Event = { type: "take", launchId: "a" }
const acked = (s: PlaybackStatus = pending()): Event => ({ type: "acked", status: s })
const prepared: Event = { type: "prepared", launchId: "a", mode: "hls", startAtSec: 522 }
const playing: Event = { type: "playing" }

const takingOver = [status(onPeak), take, acked()]
const watching = [...takingOver, prepared, playing, status(ours())]
const heldStarting = [status(ours()), take, acked(ours())]

describe("takeover", () => {
  it("goes from taking to watching, and confirms once the server says ready", () => {
    expect(run(...takingOver).session).toMatchObject({ kind: "starting", held: false, acked: true, launchId: "a" })
    expect(run(...takingOver, prepared, playing).session).toEqual({ kind: "watching", launchId: "a", confirmed: false })
    expect(run(...watching).session).toEqual({ kind: "watching", launchId: "a", confirmed: true })
  })

  it("marks a take the server already attributes to us as held", () => {
    expect(run(...heldStarting).session).toMatchObject({ kind: "starting", held: true })
  })

  it("never cancels on status that arrives before the take was answered", () => {
    const other: PlaybackStatus = { ...ours(), device: "mac" }
    expect(run(status(onPeak), take, status(other), status(onPeak)).session.kind).toBe("starting")
  })

  it("says how Peak is preparing as soon as the server knows, before the probe answers", () => {
    const converting: PlaybackStatus = { ...pending(), browser: browser("preparing", { mode: "hls" }) }
    expect(run(...takingOver, status(converting)).session).toMatchObject({ kind: "starting", prepared: false, mode: "hls" })
  })

  it("ignores playing before the probe answered", () => {
    expect(run(...takingOver, playing).session.kind).toBe("starting")
  })
})

describe("handovers", () => {
  it("lets go when another device holds playback, and not when we do", () => {
    const mac: PlaybackStatus = { ...ours(), device: "mac" }
    expect(run(...watching, status(mac)).session.kind).toBe("none")
    expect(run(...takingOver, status(mac)).session.kind).toBe("none")
    expect(run(...watching, status(ours())).session.kind).toBe("watching")
  })

  it("lets go when Peak takes it back", () => {
    expect(run(...watching, status(onPeak)).session.kind).toBe("none")
    expect(run(...heldStarting, status(onPeak)).session.kind).toBe("none")
  })

  it("keeps an unconfirmed player while the commit is still in flight", () => {
    const unconfirmed = [...takingOver, prepared, playing]
    expect(run(...unconfirmed, status(pending())).session.kind).toBe("watching")
    expect(run(...unconfirmed, status(onPeak)).session.kind).toBe("none")
  })

  it("treats a vanished pending takeover as cancelled, but only once the probe has answered", () => {
    // A failed probe looks the same until its own response arrives.
    expect(run(...takingOver, status(onPeak)).session.kind).toBe("starting")
    expect(run(...takingOver, prepared, status(onPeak)).session.kind).toBe("none")
    expect(run(...takingOver, prepared, status(pending())).session.kind).toBe("starting")
  })

  it("fails on the server's failure for our launch, not on one left over from before", () => {
    const failed: PlaybackStatus = {
      ...ours("failed"),
      browser: browser("failed", { error: { code: "prepare_timeout", message: "" } }),
    }
    expect(run(...heldStarting, status(failed)).session.kind).toBe("starting")
    expect(run(...heldStarting, prepared, status(failed)).session).toEqual({
      kind: "failed",
      held: true,
      launchId: "a",
      code: "prepare_timeout",
    })
  })

  it("starts over on a new launch: next episode, end of episode, channel Now", () => {
    expect(run(...watching, status(ours("preparing", "b"))).session).toMatchObject({
      kind: "starting",
      held: true,
      launchId: "b",
      prepared: false,
    })
    expect(run(...takingOver, status(pending("b"))).session).toMatchObject({ held: false, launchId: "b" })
  })

  it("starts over from a failure only while holding", () => {
    const heldFailed = [...watching, { type: "failed", code: "media_error" } as Event]
    expect(run(...heldFailed, status(ours("preparing", "b"))).session).toMatchObject({ kind: "starting", launchId: "b" })
    const pendingFailed = [...takingOver, { type: "failed", code: "probe_failed" } as Event]
    expect(run(...pendingFailed, status(pending("b"))).session.kind).toBe("failed")
    // Our own cancel leaves Peak playing; the message stays.
    expect(run(...pendingFailed, status(onPeak)).session.kind).toBe("failed")
  })

  it("ignores the episode being moved past while waiting for the next", () => {
    const waiting = [...watching, { type: "waiting_for_launch" } as Event]
    expect(run(...waiting).session).toMatchObject({ kind: "starting", held: true, launchId: null, after: "a" })
    expect(run(...waiting, status(ours())).session).toMatchObject({ launchId: null })
    expect(run(...waiting, status(ours("preparing", "b"))).session).toMatchObject({ launchId: "b" })
  })

  it("takes a second preparing of the same launch as another device with our label", () => {
    expect(run(...watching, status(ours("preparing"))).session.kind).toBe("none")
    // Not before the server ever said ready.
    expect(run(...takingOver, prepared, playing, status(pending())).session.kind).toBe("watching")
  })

  it("keeps watching through an audio restart, which we asked for", () => {
    const restarted = [...watching, { type: "restarting", startAtSec: 600 } as Event, status(ours("preparing"))]
    expect(run(...restarted).session).toMatchObject({ kind: "starting", held: true, startAtSec: 600 })
  })

  it("lets go after sleeping while somebody else heartbeats", () => {
    const late = { sinceLastBeatMs: 36_000 }
    expect(run(...watching, status(ours(), late)).session.kind).toBe("none")
    expect(run(...watching, status(ours(), { sinceLastBeatMs: 34_000 })).session.kind).toBe("watching")
    const idle: PlaybackStatus = { ...ours(), browser: browser("ready", { idle: true }) }
    expect(run(...watching, status(idle, late)).session.kind).toBe("watching")
  })

  it("lets go when TV mode stopped, but not while waiting for it to start", () => {
    const stopped: PlaybackStatus = { target: "browser", device: "iphone", browser: browser("preparing") }
    expect(run(...heldStarting, status(stopped, { running: false })).session.kind).toBe("none")
    expect(run(...watching, status(stopped, { running: false })).session.kind).toBe("none")
    expect(run(...heldStarting, status(stopped, { running: true })).session.kind).toBe("starting")
    // Idle Play: we hold playback before TV mode has started anything.
    const idlePlay = run(status(stopped), { type: "take", launchId: null }, acked(stopped), status(stopped, { running: false }))
    expect(idlePlay.session.kind).toBe("starting")
  })
})

describe("viewOf", () => {
  const now = { running: true, hasEpisode: true }

  it("loses the link after two misses in a row, and offline covers everything", () => {
    expect(viewOf(run(status(onPeak), { type: "poll_failed" }), now).kind).toBe("prompt")
    const lost = [...watching, { type: "poll_failed" } as Event, { type: "poll_failed" } as Event]
    expect(viewOf(run(...lost), now).kind).toBe("offline")
    // The session survives: coming back shows the player again.
    expect(viewOf(run(...lost, status(ours())), now).kind).toBe("watching")
  })

  it("shows what a fresh page should", () => {
    expect(viewOf(initialModel, now).kind).toBe("connecting")
    expect(viewOf(run(status(ours())), now)).toEqual({ kind: "elsewhere", device: "iphone" })
    expect(viewOf(run(status(onPeak)), now).kind).toBe("prompt")
    expect(viewOf(run(status(onPeak)), { running: false, hasEpisode: true }).kind).toBe("idle")
    // Playback left pointing at a browser that is gone, with TV mode off.
    expect(viewOf(run(status({ target: "browser" })), { running: false, hasEpisode: false }).kind).toBe("idle")
  })
})

describe("heartbeatFor", () => {
  const video = { position: 0, duration: null, paused: true, waiting: true, volume: 64.6 }

  it("reports where playback will start while starting, never the element's 0", () => {
    expect(heartbeatFor(run(...takingOver, prepared).session, video)).toEqual({
      action: "heartbeat",
      launchId: "a",
      position: 522,
      paused: false,
      buffering: true,
      volume: 65,
    })
  })

  it("says nothing until it knows where that is", () => {
    const noStart: PlaybackStatus = { target: "mpv", launchId: "a", browser: browser("preparing") }
    expect(heartbeatFor(run(status(onPeak), take, acked(noStart)).session, video)).toBeNull()
    expect(heartbeatFor(run(status(onPeak)).session, video)).toBeNull()
  })

  it("reports the element while watching; paused is not buffering", () => {
    const session = run(...watching).session
    const at = { position: 530, duration: 1560, paused: false, waiting: false, volume: 100 }
    expect(heartbeatFor(session, at)).toMatchObject({ position: 530, duration: 1560, buffering: false })
    expect(heartbeatFor(session, { ...at, paused: true, waiting: true })).toMatchObject({ buffering: false })
  })
})

describe("device names and failure copy", () => {
  it("names the holder", () => {
    expect(["iphone", "ipad", "mac", "android", "windows", "linux"].map(deviceName)).toEqual([
      "iPhone",
      "iPad",
      "Mac",
      "Android",
      "Windows PC",
      "Linux",
    ])
    expect(deviceName("Kitchen tv")).toBe("Kitchen tv")
    expect(deviceName(undefined)).toBe("another device")
  })

  it("labels this browser, telling an iPad from a Mac by touch", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15"
    expect(ownDevice(mac, 0)).toBe("mac")
    expect(ownDevice(mac, 5)).toBe("ipad")
    expect(ownDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5)).toBe("iphone")
    expect(ownDevice("Mozilla/5.0 (Linux; Android 15)", 5)).toBe("android")
  })

  it("names the next episode when it is known", () => {
    expect(failureLead("stale_launch", { name: "Vinland Saga", label: "S2E4" })).toBe(
      "The episode changed before it could start here. The next episode in your lineup is Vinland Saga, S2E4.",
    )
    expect(failureLead("stream_server_down", undefined)).toBe("Peak’s streaming server isn’t answering.")
  })
})
