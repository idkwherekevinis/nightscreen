#!/usr/bin/env node
/**
 * Drive two Nightscreen tabs in one browser context against a production server.
 *
 *   PORT=3850 NIGHTSCREEN_MOCK=1 npm start
 *   node scripts/single-tab-e2e.mjs
 *
 * BASE_URL defaults to http://127.0.0.1:3850. Screenshots go to OUT_DIR
 * (default /opt/cursor/artifacts).
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"

const BASE = process.env.BASE_URL || "http://127.0.0.1:3850"
const APP = `${BASE}/local`
const OUT = process.env.OUT_DIR || "/opt/cursor/artifacts"
const DEBUG_PORT = Number(process.env.CHROME_DEBUG_PORT || 9233)
const VIEWPORTS = [
  [1440, 900],
  [390, 844],
]

const results = []

function record(viewport, step, ok, detail) {
  results.push({ viewport, step, ok, detail })
  const mark = ok ? "PASS" : "FAIL"
  console.log(`${mark} ${viewport} ${step}${detail ? ` — ${detail}` : ""}`)
}

async function json(url, opts) {
  const res = await fetch(url, opts)
  if (!res.ok) throw new Error(`${url} ${res.status}`)
  return res.json()
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = []
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
        return
      }
      for (const listener of this.listeners) listener(msg)
    })
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    this.ws.send(JSON.stringify(payload))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  on(listener) {
    this.listeners.push(listener)
  }
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve)
    ws.addEventListener("error", reject)
  })
  return new Cdp(ws)
}

async function evaluate(page, expression) {
  const result = await page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  }
  return result.result.value
}

async function waitFor(page, expression, timeout = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try {
      if (await evaluate(page, expression)) return
    } catch {
      // The document can be empty while a navigation is in flight.
    }
    await sleep(100)
  }
  throw new Error(`timeout: ${expression}`)
}

const NOTICE_WATCH = `(() => {
  window.__nsNotice = false
  const scan = () => {
    const text = document.body ? document.body.innerText : ""
    if (
      text.includes("nightscreen is open in another tab.") ||
      text.includes("moved to another tab") ||
      text.includes("only one tab can run it at a time.")
    ) {
      window.__nsNotice = true
    }
  }
  const start = () => {
    scan()
    new MutationObserver(scan).observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  }
  if (document.documentElement) start()
  else document.addEventListener("DOMContentLoaded", start)
})()`

async function openPage(browser, browserContextId, width, height) {
  const { targetId } = await browser.send("Target.createTarget", {
    url: "about:blank",
    browserContextId,
  })
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true })
  const page = {
    sessionId,
    targetId,
    polls: [],
    send(method, params = {}) {
      return browser.send(method, params, sessionId)
    },
  }
  browser.on((msg) => {
    if (msg.sessionId !== sessionId) return
    if (msg.method === "Network.requestWillBeSent") {
      const url = msg.params?.request?.url || ""
      if (url.includes("/api/status") || url.includes("/api/player")) page.polls.push(url)
    }
  })
  await page.send("Page.enable")
  await page.send("Runtime.enable")
  await page.send("Network.enable")
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTICE_WATCH })
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 800,
  })
  return page
}

async function goto(page, url) {
  await page.send("Page.navigate", { url })
  await waitFor(page, "document.readyState === 'complete'")
}

async function front(browser, page) {
  await browser.send("Target.activateTarget", { targetId: page.targetId })
  await page.send("Page.bringToFront")
  await sleep(150)
}

async function pressTab(page) {
  await page.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    nativeVirtualKeyCode: 9,
  })
  await page.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    nativeVirtualKeyCode: 9,
  })
}

async function focusUseThisTab(page) {
  await evaluate(page, "document.body.focus()")
  for (let i = 0; i < 20; i++) {
    await pressTab(page)
    const focused = await evaluate(
      page,
      `(() => {
        const el = document.activeElement
        if (!el || el.textContent !== "use this tab") return null
        const style = getComputedStyle(el)
        return {
          text: el.textContent,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
          matchesFocusVisible: el.matches(":focus-visible"),
        }
      })()`,
    )
    if (!focused) continue
    const width = Number.parseFloat(focused.outlineWidth)
    const ok =
      focused.matchesFocusVisible &&
      focused.outlineStyle === "solid" &&
      width >= 2 &&
      focused.outlineColor !== "rgba(0, 0, 0, 0)"
    return {
      ok,
      detail: ok
        ? `outline ${focused.outlineWidth} ${focused.outlineStyle} ${focused.outlineColor}`
        : JSON.stringify(focused),
    }
  }
  return { ok: false, detail: "Tab never reached use this tab" }
}

async function shot(page, name) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" })
  const path = `${OUT}/${name}`
  fs.writeFileSync(path, Buffer.from(data, "base64"))
  return path
}

async function state(page) {
  return evaluate(
    page,
    `({
      dash: !!document.querySelector(".ns-shell"),
      moved: document.body.innerText.includes("moved to another tab"),
      blocked: document.body.innerText.includes("nightscreen is open in another tab."),
      notice: !!window.__nsNotice,
      onAir: /on air/i.test(document.body.innerText),
      id: sessionStorage.getItem("nightscreen.tab-id"),
      owner: sessionStorage.getItem("nightscreen.tab-owner"),
    })`,
  )
}

async function pollCount(page, ms) {
  await front(globalThis.__browser, page)
  const before = page.polls.length
  await sleep(ms)
  return page.polls.length - before
}

async function runViewport(browser, width, height) {
  const label = `${width}x${height}`
  const { browserContextId } = await browser.send("Target.createBrowserContext")
  const stopped = await fetch(`${BASE}/api/tv`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "stop" }),
  })
  if (!stopped.ok) throw new Error(`could not stop TV mode: ${stopped.status}`)
  const a = await openPage(browser, browserContextId, width, height)
  await goto(a, APP)
  await waitFor(a, "!!document.querySelector('.ns-shell')")
  const a1 = await state(a)
  record(label, "1 open tab A", a1.dash && !a1.moved && !a1.blocked, a1.dash ? "dashboard" : "no dashboard")

  const b = await openPage(browser, browserContextId, width, height)
  await goto(b, APP)
  await waitFor(b, "!!document.querySelector('.ns-shell') || document.body.innerText.includes('moved to another tab')")
  await sleep(300)
  const b2 = await state(b)
  const a2 = await state(a)
  const bClean = b2.dash && !b2.moved && !b2.blocked && !b2.notice
  record(
    label,
    "2 tab B dashboard, no notice",
    bClean,
    bClean ? "dashboard, notice never rendered" : JSON.stringify(b2),
  )
  record(label, "2 tab A moved", a2.moved && !a2.dash, a2.moved ? "moved to another tab" : JSON.stringify(a2))

  await front(browser, a)
  const movedShot = await shot(a, `moved-${label}.png`)
  const focused = await focusUseThisTab(a)
  const focusShot = await shot(a, `use-this-tab-focus-${label}.png`)
  record(
    label,
    "2 use this tab keyboard focus ring",
    focused.ok,
    focused.ok ? `${focused.detail}; shot ${focusShot}` : focused.detail,
  )
  await front(browser, b)
  const dashShot = await shot(b, `new-tab-dashboard-${label}.png`)

  const aPolls = await pollCount(a, 9000)
  record(label, "2 tab A stops polling", aPolls === 0, `${aPolls} poll requests in 9s; shot ${movedShot}`)
  record(label, "2 tab B screenshot", b2.dash, dashShot)

  await front(browser, a)
  await evaluate(
    a,
    `([...document.querySelectorAll("button")].find((el) => el.textContent === "use this tab") || {}).click?.()`,
  )
  await waitFor(a, "!!document.querySelector('.ns-shell')")
  await sleep(300)
  const a3 = await state(a)
  const b3 = await state(b)
  record(label, "3 A takes dashboard back", a3.dash && !a3.moved, a3.dash ? "dashboard" : JSON.stringify(a3))
  record(label, "3 B moves aside", b3.moved && !b3.dash, b3.moved ? "moved to another tab" : JSON.stringify(b3))

  await front(browser, a)
  await a.send("Page.reload")
  await waitFor(a, "document.readyState === 'complete' && !!document.querySelector('.ns-shell')")
  const a4 = await state(a)
  const b4 = await state(b)
  record(
    label,
    "4 reload owner keeps dashboard",
    a4.dash && !a4.moved && b4.moved,
    a4.dash ? "A still owner, B still moved" : JSON.stringify({ a4, b4 }),
  )

  await evaluate(b, `fetch("/api/tv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "stop" }) })`)
  await front(browser, a)
  await waitFor(a, `[...document.querySelectorAll("button")].some((el) => el.textContent.includes("Start TV mode"))`)
  await evaluate(
    a,
    `([...document.querySelectorAll("button")].find((el) => el.textContent.includes("Start TV mode")) || {}).click?.()`,
  )
  await waitFor(a, "/on air/i.test(document.body.innerText)", 60000)
  const aOnAir = await state(a)
  record(label, "5 start TV mode in A", aOnAir.onAir && aOnAir.dash, aOnAir.onAir ? "On air" : JSON.stringify(aOnAir))

  const bTv = await openPage(browser, browserContextId, width, height)
  await goto(bTv, APP)
  await waitFor(bTv, "!!document.querySelector('.ns-shell')")
  await sleep(300)
  const a5 = await state(a)
  const b5 = await state(bTv)
  record(label, "5 B lands on dashboard", b5.dash && !b5.notice, b5.dash ? "dashboard" : JSON.stringify(b5))
  record(
    label,
    "5 A TV stops and A shows moved",
    a5.moved && !a5.dash && !a5.onAir,
    a5.moved ? "moved, TV UI gone" : JSON.stringify(a5),
  )
  await front(browser, a)
  const tvShot = await shot(a, `tv-moved-${label}.png`)
  const aTvPolls = await pollCount(a, 9000)
  record(label, "5 A stops polling after TV takeover", aTvPolls === 0, `${aTvPolls} poll requests in 9s; shot ${tvShot}`)

  await evaluate(
    bTv,
    `fetch("/api/tv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "stop" }) })`,
  )

  // Fresh owner for the duplicate case.
  const owner = await openPage(browser, browserContextId, width, height)
  await goto(owner, APP)
  await waitFor(owner, "!!document.querySelector('.ns-shell') && !!sessionStorage.getItem('nightscreen.tab-id')")
  const ownerBefore = await state(owner)
  const copied = await evaluate(
    owner,
    `({
      id: sessionStorage.getItem("nightscreen.tab-id"),
      owner: sessionStorage.getItem("nightscreen.tab-owner"),
    })`,
  )
  const dup = await openPage(browser, browserContextId, width, height)
  await dup.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      sessionStorage.setItem("nightscreen.tab-id", ${JSON.stringify(copied.id)});
      sessionStorage.setItem("nightscreen.tab-owner", ${JSON.stringify(copied.owner)});
    })()`,
  })
  await goto(dup, APP)
  await waitFor(dup, "!!document.querySelector('.ns-shell') || document.body.innerText.includes('moved to another tab')")
  await waitFor(dup, "!!sessionStorage.getItem('nightscreen.tab-id') && sessionStorage.getItem('nightscreen.tab-id') !== 'null'")
  await sleep(400)
  const dupState = await state(dup)
  const ownerAfter = await state(owner)
  const dupOk =
    dupState.dash &&
    !dupState.notice &&
    ownerAfter.moved &&
    typeof dupState.id === "string" &&
    dupState.id.length > 10 &&
    dupState.id !== ownerBefore.id &&
    dupState.id !== copied.id
  record(
    label,
    "6 duplicate takes over, original moves",
    dupOk,
    dupOk
      ? `duplicate minted ${dupState.id}, original ${ownerBefore.id} moved`
      : JSON.stringify({ dupState, ownerAfter, ownerBefore, copied }),
  )

  const left = await openPage(browser, browserContextId, width, height)
  await goto(left, APP)
  await waitFor(left, "!!document.querySelector('.ns-shell')")
  const live = await openPage(browser, browserContextId, width, height)
  await goto(live, APP)
  await waitFor(live, "!!document.querySelector('.ns-shell')")
  await sleep(300)
  await front(browser, left)
  await evaluate(left, "window.dispatchEvent(new Event('focus'))")
  await sleep(500)
  const leftHeld = await state(left)
  const liveHeld = await state(live)
  record(
    label,
    "7 focus does not steal from a live owner",
    leftHeld.moved && liveHeld.dash,
    leftHeld.moved && liveHeld.dash ? "left tab stayed moved" : JSON.stringify({ leftHeld, liveHeld }),
  )

  const extra = await openPage(browser, browserContextId, width, height)
  await goto(extra, APP)
  await waitFor(extra, "!!document.querySelector('.ns-shell')")
  await sleep(300)
  await front(browser, live)
  await browser.send("Target.closeTarget", { targetId: extra.targetId })
  await sleep(500)
  const leftHidden = await state(left)
  const liveAfterClose = await state(live)
  record(
    label,
    "7 hidden tab stays moved after owner close",
    leftHidden.moved && !leftHidden.dash,
    leftHidden.moved ? "left stayed moved while hidden" : JSON.stringify({ leftHidden, liveAfterClose }),
  )
  await front(browser, left)
  await waitFor(left, "!!document.querySelector('.ns-shell')")
  const leftResumed = await state(left)
  record(
    label,
    "7 remaining tab takes over when focused",
    leftResumed.dash && !leftResumed.moved,
    leftResumed.dash ? "dashboard without a click" : JSON.stringify(leftResumed),
  )

  await browser.send("Target.disposeBrowserContext", { browserContextId })
}

async function waitForServer() {
  const start = Date.now()
  while (Date.now() - start < 30000) {
    try {
      const res = await fetch(APP)
      if (res.ok) return
    } catch {
      // Server is still starting.
    }
    await sleep(250)
  }
  throw new Error(`server not reachable at ${APP}`)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  await waitForServer()

  const profile = fs.mkdtempSync("/tmp/ns-single-tab-e2e-")
  const chrome = spawn(
    "google-chrome",
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  )

  try {
    const start = Date.now()
    let version
    while (Date.now() - start < 15000) {
      try {
        version = await json(`http://127.0.0.1:${DEBUG_PORT}/json/version`)
        break
      } catch {
        await sleep(150)
      }
    }
    if (!version) throw new Error("Chrome debugging port did not open")
    const browser = await connect(version.webSocketDebuggerUrl)
    globalThis.__browser = browser
    await browser.send("Target.setDiscoverTargets", { discover: true })

    for (const [width, height] of VIEWPORTS) {
      await runViewport(browser, width, height)
    }
  } finally {
    chrome.kill("SIGTERM")
  }

  const failed = results.filter((row) => !row.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
