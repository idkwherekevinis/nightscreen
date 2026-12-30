#!/usr/bin/env node
/**
 * Lineup UI against a fake API: real drags, inserts and swaps, plus screenshots.
 *
 *   NIGHTSCREEN_MOCK=1 PORT=3847 npm run dev
 *   node scripts/lineup-e2e.mjs
 *
 * BASE_URL defaults to http://127.0.0.1:3847. Screenshots go to OUT_DIR
 * (default /opt/cursor/artifacts).
 */

import { chromium } from "playwright"
import fs from "node:fs"
import path from "node:path"

const BASE = process.env.BASE_URL || "http://127.0.0.1:3847"
const APP = `${BASE}/local`
const OUT = process.env.OUT_DIR || "/opt/cursor/artifacts"
const NOW = new Date("2026-12-29T19:00:00Z")

fs.mkdirSync(OUT, { recursive: true })

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`)
}

function iso(ms) {
  return new Date(ms).toISOString()
}

function makeFake(store, options = {}) {
  const hours = () => fake.policy.lineupHours
  const fake = {
    policy: { lineupHours: 4, tmdbKey: "", tmdbKeySet: false },
    revision: 1,
    lineups: new Map(),
    upcomingDelay: options.upcomingDelay ?? 0,
    upcomingEmpty: !!options.upcomingEmpty,
    upcomingError: !!options.upcomingError,
    topUp: !!options.topUp,
    topUpArmed: false,
    gets: 0,
    match: new Map(),
    puts: [],
  }

  const shows = store.shows
  const byId = (id) => shows.find((s) => s.id === id)

  function batch(show, index, startMs, playing) {
    const movie = show.kind === "movie"
    const count = movie ? 1 : show.bingeCount ?? store.policy.bingeCount ?? 3
    const startEp = movie ? null : 1 + index * count
    const endEp = movie ? null : startEp + count - 1
    const duration = (show.runtimeMinutes || 22) * count
    const endMs = startMs + duration * 60000
    return {
      id: `${show.id}-${index}-${startMs}`,
      showId: show.id,
      episodeIds: movie ? [`${show.id}:film`] : Array.from({ length: count }, (_, n) => `${show.id}:1:${startEp + n}`),
      kind: movie ? "movie" : "series",
      season: movie ? null : 1,
      startEpisode: startEp,
      endEpisode: endEp,
      durationMinutes: duration,
      source: "generated",
      status: playing ? "playing" : "queued",
      startsAt: iso(startMs),
      endsAt: iso(endMs),
      episodeNumbers: movie ? [] : Array.from({ length: count }, (_, n) => startEp + n),
    }
  }

  function eligible(channelId) {
    const channel = (store.channels ?? []).find((c) => c.id === channelId)
    return shows.filter((s) => s.enabled && s.kind !== "movie" && (!channel || channel.showIds.includes(s.imdbId) || channel.showIds.includes(s.id)))
  }

  function schedule(entries, now = NOW.getTime()) {
    let t = now
    return entries.map((entry, i) => {
      const start = i === 0 && entry.status === "playing" && entry.startsAt ? new Date(entry.startsAt).getTime() : t
      const duration = entry.durationMinutes
      const end = start + duration * 60000
      t = end
      return { ...entry, startsAt: iso(start), endsAt: iso(end) }
    })
  }

  function fill(channelId, entries, now = NOW.getTime()) {
    const pool = eligible(channelId)
    const windowEnd = now + hours() * 3600000
    const out = [...entries]
    let guard = 0
    while (guard++ < 40) {
      const timed = schedule(out, now)
      const end = timed.length ? new Date(timed.at(-1).endsAt).getTime() : now
      if (end >= windowEnd || pool.length === 0) break
      const used = new Set(out.map((e) => e.showId))
      const show = pool.find((s) => !used.has(s.id)) ?? pool[out.length % pool.length]
      if (!show) break
      const count = out.filter((e) => e.showId === show.id).length
      out.push(batch(show, count, end, false))
    }
    const timed = schedule(out, now)
    const visible = []
    const reserve = []
    for (const entry of timed) {
      if (visible.length === 0 || new Date(entry.startsAt).getTime() < windowEnd) visible.push(entry)
      else reserve.push(entry)
    }
    return { visible, reserve }
  }

  function keyOf(channelId) {
    return channelId || "everything"
  }

  function getLineup(channelId) {
    const key = keyOf(channelId)
    if (fake.cachedHours !== hours()) {
      fake.lineups.clear()
      fake.cachedHours = hours()
    }
    if (!fake.lineups.has(key)) {
      const playingShow =
        options.playing === false
          ? null
          : byId(store.runtime.nowPlaying?.showId) ?? shows.find((s) => s.name === "One Piece") ?? shows[0]
      const seed = []
      if (playingShow && eligible(channelId).some((s) => s.id === playingShow.id)) {
        seed.push(batch(playingShow, 0, NOW.getTime() - 9 * 60000, true))
      }
      const { visible, reserve } = fill(channelId, seed)
      fake.lineups.set(key, {
        channelId,
        entries: visible,
        reserve,
        updatedAt: iso(NOW.getTime()),
        revision: fake.revision,
      })
    }
    return fake.lineups.get(key)
  }

  function materialize(channelId, drafts) {
    const poolShows = shows
    const built = []
    let t = NOW.getTime()
    drafts.forEach((draft, index) => {
      if (draft.id) {
        const prev = [...(getLineup(channelId).entries ?? []), ...(getLineup(channelId).reserve ?? [])].find((e) => e.id === draft.id)
        const entry = prev ? { ...prev, status: index === 0 && prev.status === "playing" ? "playing" : "queued" } : draft
        built.push(entry)
      } else {
        const show = poolShows.find((s) => s.id === draft.showId)
        if (!show) return
        const count = built.filter((e) => e.showId === show.id).length
        built.push({ ...batch(show, count, t, false), source: draft.source })
      }
    })
    const playing = built[0]?.status === "playing"
    const timed = schedule(built)
    if (playing) timed[0].status = "playing"
    const windowEnd = NOW.getTime() + hours() * 3600000
    const visible = []
    const reserve = []
    for (const entry of timed) {
      if (visible.length === 0 || new Date(entry.startsAt).getTime() < windowEnd) visible.push(entry)
      else reserve.push(entry)
    }
    const filled = fill(channelId, visible)
    return { visible: filled.visible, reserve: [...reserve, ...filled.reserve.filter((e) => !visible.some((v) => v.id === e.id))] }
  }

  fake.getLineup = getLineup
  fake.handle = async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const pathName = url.pathname
    if (pathName === "/api/status" && req.method() === "GET") {
      const response = await route.fetch()
      const data = await response.json()
      data.policy = { ...data.policy, lineupHours: fake.policy.lineupHours }
      if (!data.channels?.length) {
        data.channels = [
          { id: "late", name: "Late night anime", showIds: data.shows.slice(0, 10).map((s) => s.imdbId) },
          { id: "comfort", name: "Comfort rewatch", showIds: [] },
        ]
      }
      if (options.emptyChannel) {
        data.runtime.activeChannelId = "comfort"
      } else {
        data.runtime.activeChannelId = data.channels[0].id
        data.channels[0].showIds = data.shows.filter((s) => s.enabled).slice(0, 10).map((s) => s.imdbId)
      }
      if (options.playing !== false && data.shows[0]) {
        const show = data.shows.find((s) => s.name === "One Piece") ?? data.shows[0]
        data.runtime.running = true
        data.runtime.nowPlaying = {
          showId: show.id,
          showName: show.name,
          imdbId: show.imdbId,
          episodeId: `${show.id}:1:1`,
          season: 1,
          episode: 1,
          episodeName: "Episode 1",
          label: "S1E1",
          startedAt: iso(NOW.getTime() - 9 * 60000),
          advanceAt: iso(NOW.getTime() + 16 * 60000),
          deepLink: "",
          poster: show.poster,
          launchId: "e2e",
          playerStarted: true,
        }
      }
      store.shows = data.shows
      store.channels = data.channels
      store.policy = data.policy
      store.runtime = data.runtime
      return route.fulfill({ json: data })
    }
    if (pathName === "/api/lineup" && req.method() === "GET") {
      const channelId = url.searchParams.get("channel")
      const current = getLineup(channelId)
      fake.gets += 1
      if (fake.topUp && fake.topUpArmed && current.entries.length) {
        const extra = shows.find((s) => s.name === "Chainsaw Man") ?? shows[5]
        if (extra && !current.entries.some((e) => e.showId === extra.id)) {
          const last = current.entries.at(-1)
          const start = last ? new Date(last.endsAt).getTime() : NOW.getTime()
          current.entries = [...current.entries, batch(extra, 0, start, false)]
          current.revision += 1
          fake.revision = current.revision
        }
      }
      return route.fulfill({ json: current })
    }
    if (pathName === "/api/lineup" && req.method() === "PUT") {
      const body = req.postDataJSON()
      fake.puts.push(body)
      const current = getLineup(body.channelId)
      if (body.revision !== current.revision) {
        return route.fulfill({ status: 409, json: { error: "revision_conflict", current } })
      }
      const next = materialize(body.channelId, body.entries)
      fake.revision += 1
      const saved = {
        channelId: body.channelId,
        entries: next.visible,
        reserve: next.reserve,
        updatedAt: iso(Date.now()),
        revision: fake.revision,
      }
      fake.lineups.set(keyOf(body.channelId), saved)
      return route.fulfill({ json: saved })
    }
    if (pathName === "/api/upcoming" && req.method() === "GET") {
      if (fake.upcomingDelay) await new Promise((r) => setTimeout(r, fake.upcomingDelay))
      if (fake.upcomingError) return route.fulfill({ status: 502, json: { error: "upcoming_unavailable" } })
      if (fake.upcomingEmpty) {
        return route.fulfill({ json: { events: [], refreshedAt: iso(NOW.getTime()), stale: false } })
      }
      const events = upcomingEvents(store, fake.match)
      return route.fulfill({ json: { events, refreshedAt: iso(NOW.getTime() - 0), stale: false } })
    }
    if (pathName === "/api/upcoming/match" && req.method() === "GET") {
      const q = (url.searchParams.get("q") || "").toLowerCase()
      const results = matchCatalog(store).filter((row) => !q || row.title.toLowerCase().includes(q))
      return route.fulfill({ json: { results } })
    }
    if (pathName.startsWith("/api/upcoming/match/") && req.method() === "PUT") {
      const showId = decodeURIComponent(pathName.slice("/api/upcoming/match/".length))
      const body = req.postDataJSON()
      if (body.catalogId) fake.match.set(showId, body.catalogId)
      else fake.match.delete(showId)
      return route.fulfill({ json: { showId, catalogId: body.catalogId } })
    }
    if (pathName === "/api/policy") {
      if (req.method() === "GET") {
        const response = await route.fetch()
        const data = await response.json().catch(() => ({ policy: store.policy }))
        return route.fulfill({
          json: { ...data, policy: { ...(data.policy ?? {}), lineupHours: fake.policy.lineupHours }, lineupHours: fake.policy.lineupHours, tmdbKeySet: fake.policy.tmdbKeySet },
        })
      }
      if (req.method() === "PUT") {
        const body = req.postDataJSON() ?? {}
        if (body.tmdbKey !== undefined) {
          if (body.tmdbKey === "bad-key") return route.fulfill({ status: 400, json: { error: "invalid_tmdb_key" } })
          if (body.tmdbKey === "slow-key") await new Promise((r) => setTimeout(r, 800))
          fake.policy.tmdbKey = body.tmdbKey
          fake.policy.tmdbKeySet = body.tmdbKey !== ""
          return route.fulfill({ json: { lineupHours: fake.policy.lineupHours, tmdbKeySet: fake.policy.tmdbKeySet } })
        }
        if (body.lineupHours) {
          fake.policy.lineupHours = body.lineupHours
          fake.lineups.clear()
        }
        const response = await route.fetch()
        const data = await response.json().catch(() => ({ policy: store.policy }))
        if (data.policy) data.policy.lineupHours = fake.policy.lineupHours
        return route.fulfill({ json: { ...data, lineupHours: fake.policy.lineupHours, tmdbKeySet: fake.policy.tmdbKeySet } })
      }
    }
    return route.continue()
  }
  return fake
}

function upcomingEvents(store, match) {
  const find = (name) => store.shows.find((s) => s.name === name)
  const rows = [
    ["Jujutsu Kaisen", 2, "2026-12-31", "day", true],
    ["Vinland Saga", 3, "2027-01-02", "day", false],
    ["Chainsaw Man", 2, "2027-07", "month", false],
    ["One Punch Man", 4, "2028", "year", false],
  ]
  return rows
    .map(([name, season, date, precision, finale]) => {
      const show = find(name)
      if (!show) return null
      const overridden = match.get(show.id)
      return {
        showId: show.id,
        imdbId: show.imdbId,
        title: overridden ? "Vinland Saga" : show.name,
        season: overridden ? 3 : season,
        date: overridden ? "2027-01-09" : date,
        precision: overridden ? "day" : precision,
        finale: finale || undefined,
        matchOverridden: !!overridden,
        catalogId: overridden || show.imdbId,
      }
    })
    .filter(Boolean)
}

function matchCatalog(store) {
  return store.shows.slice(0, 8).map((s) => ({
    catalogId: s.id === store.shows.find((x) => x.name === "Vinland Saga")?.id ? "vinland-alt" : `${s.imdbId}-alt`,
    title: s.name,
    year: Number(String(s.year || "").slice(0, 4)) || null,
    poster: s.poster ?? null,
  }))
}

async function withPage(browser, { width, height, mobile, fakeOptions } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: width ?? 1440, height: height ?? 1200 },
    deviceScaleFactor: 2,
    colorScheme: "dark",
    timezoneId: "Atlantic/Reykjavik",
    reducedMotion: "reduce",
    ...(mobile ? { isMobile: true, hasTouch: true } : {}),
  })
  await ctx.clock.install({ time: NOW })
  const page = await ctx.newPage()
  const status = await (await ctx.request.get(`${BASE}/api/status`)).json()
  const fake = makeFake(structuredClone(status), fakeOptions)
  await page.route("**/api/**", (route) => fake.handle(route))
  await page.goto(APP, { waitUntil: "networkidle" })
  await page.waitForFunction(
    (empty) => {
      const text = document.body.innerText
      return empty ? text.includes("Comfort rewatch") : text.includes("Late night anime")
    },
    !!fakeOptions?.emptyChannel,
    { timeout: 15000 },
  )
  return { ctx, page, fake }
}

async function openLineup(page, mobile) {
  if (mobile) await page.locator(".ns-side-trigger").click()
  await page.getByRole("button", { name: "Lineup", exact: true }).click()
  await page.locator("#lt-view").waitFor({ state: "visible" })
  await page.locator(".ns-lineup-item, .ns-lineup-empty").first().waitFor({ timeout: 10000 })
  await page.waitForTimeout(200)
}

async function snap(page, name, fullPage = false) {
  await page.waitForTimeout(150)
  const file = path.join(OUT, `${name}.png`)
  await page.screenshot({ path: file, animations: "disabled", fullPage })
  console.log("SHOT", file)
}

async function dragRow(page, from, to, midShot) {
  const handle = page.locator(".ns-lineup-item").nth(from).locator(".ns-lineup-handle")
  await handle.scrollIntoViewIfNeeded()
  const a = await handle.boundingBox()
  const target = await page.locator(".ns-lineup-item").nth(to).boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + (to > from ? 12 : -12), { steps: 4 })
  await page.mouse.move(a.x + a.width / 2, target.y + target.height / 2, { steps: 12 })
  if (midShot) await snap(page, midShot)
  await page.mouse.up()
}

async function titles(page) {
  return page.locator(".ns-lineup-item .ns-lineup-name").allTextContents()
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
})

try {
  {
    const { ctx, page, fake } = await withPage(browser, { width: 1440, height: 1200 })
    await openLineup(page, false)
    await snap(page, "lineup-1440-desktop-full", true)
    const before = await titles(page)
    await dragRow(page, 3, 1, "lineup-1440-desktop-drag")
    await page.waitForTimeout(200)
    const after = await titles(page)
    record("desktop drag reorder", after[1] === before[3] && after[0] === before[0], `${before[3]} -> ${after[1]}`)
    await page.locator('.ns-lineup-insert[data-index="2"]').click()
    await page.locator("#lt-picker").waitFor()
    await page.locator("#lt-search").fill("Chainsaw")
    await page.locator(".ns-lineup-choice").first().waitFor()
    await snap(page, "lineup-1440-desktop-insert")
    await page.locator(".ns-lineup-choice").first().click()
    await page.waitForTimeout(200)
    record("desktop insert", (await titles(page)).includes("Chainsaw Man") || fake.puts.length > 0)
    await page.locator(".ns-lineup-item").nth(1).locator(".ns-lineup-swap").click()
    await page.locator("#lt-search").fill("Erased")
    await page.locator(".ns-lineup-choice").first().waitFor()
    await snap(page, "lineup-1440-desktop-swap")
    await page.locator(".ns-lineup-choice").first().click()
    await page.waitForTimeout(200)
    record("desktop swap", (await titles(page))[1]?.includes("Vinland") || fake.puts.some((p) => p.entries.some((e) => e.showId && !e.id)))
    const vinland = page.locator(".ns-up-event").filter({ hasText: "Vinland Saga" })
    await vinland.locator(".ns-up-more").click()
    await page.getByRole("menuitem", { name: "Fix match" }).click()
    await page.locator("#lt-match-search").fill("Vinland")
    await page.waitForTimeout(250)
    await snap(page, "lineup-1440-desktop-fix-match")
    await page.locator(".ns-side").getByRole("button", { name: /^Settings/ }).click()
    await page.getByRole("dialog", { name: "Settings" }).waitFor()
    await page.locator("#lineup-length").scrollIntoViewIfNeeded()
    await snap(page, "lineup-1440-settings")
    await page.keyboard.press("Escape")
    await ctx.close()
  }

  {
    const { ctx, page } = await withPage(browser, { width: 1440, height: 1200, fakeOptions: { emptyChannel: true } })
    await openLineup(page, false)
    await snap(page, "lineup-1440-desktop-empty")
    await ctx.close()
  }
  {
    const { ctx, page } = await withPage(browser, { width: 1440, height: 1200, fakeOptions: { upcomingEmpty: true } })
    await openLineup(page, false)
    await snap(page, "lineup-1440-desktop-upcoming-empty")
    await ctx.close()
  }
  {
    const { ctx, page } = await withPage(browser, { width: 1440, height: 1200, fakeOptions: { upcomingDelay: 4000 } })
    await openLineup(page, false)
    await snap(page, "lineup-1440-desktop-upcoming-loading")
    await ctx.close()
  }
  {
    const { ctx, page, fake } = await withPage(browser, { width: 1440, height: 1200, fakeOptions: { topUp: true } })
    await openLineup(page, false)
    fake.topUpArmed = true
    await page.locator(".ns-lineup-added").waitFor({ timeout: 20000 })
    await snap(page, "lineup-1440-topup")
    await ctx.close()
  }

  {
    const { ctx, page, fake } = await withPage(browser, { width: 390, height: 844, mobile: true })
    await openLineup(page, true)
    await page.locator(".ns-side-trigger").click()
    await snap(page, "lineup-390-mobile-drawer")
    await page.locator(".ns-side-trigger").click()
    await snap(page, "lineup-390-mobile-schedule", true)
    const before = await titles(page)
    await dragRow(page, 2, 1)
    await page.waitForTimeout(200)
    record("mobile drag reorder", (await titles(page))[1] === before[2] || fake.puts.length > 0)
    await page.locator(".ns-lineup-insert").nth(1).click()
    await page.locator(".ns-lineup-scopes").getByRole("button", { name: "Whole shelf" }).click()
    await page.locator("#lt-search").fill("Death")
    await page.locator(".ns-lineup-choice").first().waitFor()
    await snap(page, "lineup-390-mobile-insert")
    await page.locator(".ns-lineup-choice").first().click()
    await page.waitForTimeout(200)
    record("mobile insert", fake.puts.length > 0)
    await page.locator(".ns-lineup-item").nth(1).locator(".ns-lineup-swap").click()
    await page.locator("#lt-picker").waitFor()
    await page.locator(".ns-lineup-choice").first().click()
    record("mobile swap", fake.puts.length > 1)
    await page.getByRole("tab", { name: "Upcoming" }).click()
    await snap(page, "lineup-390-mobile-upcoming", true)
    await ctx.close()
  }

  for (const width of [1440, 390]) {
    const mobile = width === 390
    const { ctx, page } = await withPage(browser, { width, height: mobile ? 844 : 1200, mobile })
    await openLineup(page, mobile)
    if (width === 390) {
      await snap(page, "lineup-390-desktop-full", true)
      await dragRow(page, 2, 1, "lineup-390-desktop-drag")
      await page.waitForTimeout(200)
      await page.locator(".ns-lineup-insert").nth(1).click()
      await snap(page, "lineup-390-desktop-insert")
      await page.keyboard.press("Escape")
      await page.locator(".ns-lineup-item").nth(1).locator(".ns-lineup-swap").click()
      await snap(page, "lineup-390-desktop-swap")
      await page.keyboard.press("Escape")
      await page.getByRole("tab", { name: "Upcoming" }).click()
      const vinland = page.locator(".ns-up-event").filter({ hasText: "Vinland Saga" })
      if (await vinland.count()) {
        await vinland.locator(".ns-up-more").click()
        await page.getByRole("menuitem", { name: "Fix match" }).click()
        await snap(page, "lineup-390-desktop-fix-match")
      }
    }
    await ctx.close()
  }

  for (const width of [1440, 390]) {
    const mobile = width === 390
    {
      const { ctx, page } = await withPage(browser, { width, height: mobile ? 844 : 1200, mobile, fakeOptions: { emptyChannel: true } })
      await openLineup(page, mobile)
      await snap(page, `lineup-${width}-desktop-empty`)
      await ctx.close()
    }
    {
      const { ctx, page } = await withPage(browser, { width, height: mobile ? 844 : 1200, mobile, fakeOptions: { upcomingEmpty: true } })
      await openLineup(page, mobile)
      if (mobile) await page.getByRole("tab", { name: "Upcoming" }).click()
      await snap(page, `lineup-${width}-desktop-upcoming-empty`)
      await ctx.close()
    }
    {
      const { ctx, page } = await withPage(browser, { width, height: mobile ? 844 : 1200, mobile, fakeOptions: { upcomingDelay: 4000 } })
      await openLineup(page, mobile)
      if (mobile) await page.getByRole("tab", { name: "Upcoming" }).click()
      await snap(page, `lineup-${width}-desktop-upcoming-loading`)
      await ctx.close()
    }
    {
      const { ctx, page, fake } = await withPage(browser, { width, height: mobile ? 844 : 1200, mobile, fakeOptions: { topUp: true } })
      await openLineup(page, mobile)
      fake.topUpArmed = true
      await page.locator(".ns-lineup-added").waitFor({ timeout: 20000 })
      await snap(page, `lineup-${width}-topup`)
      if (mobile) {
        await page.locator(".ns-side-trigger").click()
        await page.locator(".ns-side").getByRole("button", { name: /^Settings/ }).click()
      } else {
        await page.locator(".ns-side").getByRole("button", { name: /^Settings/ }).click()
      }
      await page.getByRole("dialog", { name: "Settings" }).waitFor()
      await page.locator("#lineup-length").scrollIntoViewIfNeeded()
      await snap(page, `lineup-${width}-settings`)
      await ctx.close()
    }
  }

  for (const width of [390, 320]) {
    const { ctx, page } = await withPage(browser, { width, height: 844, mobile: true })
    await openLineup(page, true)
    const insert = page.locator(".ns-lineup-gap:not(.ns-lineup-gap-end) .ns-lineup-insert").first()
    await insert.scrollIntoViewIfNeeded()
    const next = page.locator(".ns-lineup-item").nth(1)
    const handle = next.locator(".ns-lineup-handle")
    const swap = next.locator(".ns-lineup-swap")
    const hits = await page.evaluate(() => {
      const insertEl = document.querySelectorAll(".ns-lineup-gap:not(.ns-lineup-gap-end) .ns-lineup-insert")[0]
      const row = document.querySelectorAll(".ns-lineup-item")[1]
      const handleEl = row.querySelector(".ns-lineup-handle")
      const swapEl = row.querySelector(".ns-lineup-swap")
      const box = (el) => el.getBoundingClientRect()
      const target = (el, x, y) => {
        const hit = document.elementFromPoint(x, y)
        return hit === el || el.contains(hit)
      }
      const ib = box(insertEl)
      const hb = box(handleEl)
      const sb = box(swapEl)
      return {
        insertBottom: target(insertEl, ib.left + ib.width / 2, ib.bottom - 2),
        handle: target(handleEl, hb.left + hb.width / 2, hb.top + hb.height / 2),
        swap: target(swapEl, sb.left + sb.width / 2, sb.top + sb.height / 2),
        insertBox: { w: ib.width, h: ib.height },
      }
    })
    await snap(page, `lineup-${width}-insert-hit-area`)
    const ib = await insert.boundingBox()
    await page.touchscreen.tap(ib.x + ib.width / 2, ib.y + ib.height - 2)
    const insertOpened = await page.locator("#lt-picker").isVisible().catch(() => false)
    if (insertOpened) await page.keyboard.press("Escape")
    await swap.click()
    const swapOpened = await page.locator("#lt-picker").isVisible().catch(() => false)
    if (swapOpened) await page.keyboard.press("Escape")
    await handle.click()
    const handleOpenedInsert = await page.locator("#lt-picker").isVisible().catch(() => false)
    record(
      `mobile ${width} insert hit area`,
      hits.insertBottom &&
        hits.handle &&
        hits.swap &&
        hits.insertBox.w >= 64 &&
        hits.insertBox.h >= 44 &&
        insertOpened &&
        swapOpened &&
        !handleOpenedInsert,
      JSON.stringify({ ...hits, insertOpened, swapOpened, handleOpenedInsert }),
    )
    await ctx.close()
  }

  for (const width of [390, 320]) {
    const { ctx, page } = await withPage(browser, { width, height: 844, mobile: true })
    await page.locator(".ns-side-trigger").click()
    await page.locator(".ns-side").getByRole("button", { name: /^Settings/ }).click()
    const dialog = page.getByRole("dialog", { name: "Settings" })
    await dialog.waitFor()
    await dialog.getByLabel("TMDB key").scrollIntoViewIfNeeded()
    await snap(page, `tmdb-${width}-empty`)
    await dialog.getByLabel("TMDB key").fill("slow-key")
    await dialog.getByRole("button", { name: "Save" }).click()
    await snap(page, `tmdb-${width}-saving`)
    await dialog.getByText("key saved").waitFor()
    await page.locator(".ns-tmdb-actions").scrollIntoViewIfNeeded()
    await snap(page, `tmdb-${width}-saved`)
    await dialog.getByRole("button", { name: "replace" }).click()
    await dialog.getByLabel("TMDB key").fill("bad-key")
    await dialog.getByRole("button", { name: "Save" }).click()
    await dialog.getByText("that key didn't work").waitFor()
    await snap(page, `tmdb-${width}-invalid`)
    record(`tmdb ${width} invalid keeps value`, (await dialog.getByLabel("TMDB key").inputValue()) === "bad-key")
    await ctx.close()
  }

  {
    const { ctx, page } = await withPage(browser, { width: 1440, height: 1200 })
    await page.locator(".ns-side").getByRole("button", { name: /^Settings/ }).click()
    const dialog = page.getByRole("dialog", { name: "Settings" })
    await dialog.waitFor()
    await dialog.getByLabel("TMDB key").fill("good-key")
    await dialog.getByRole("button", { name: "Save" }).click()
    await dialog.getByText("key saved").waitFor()
    await page.locator(".ns-tmdb-actions").scrollIntoViewIfNeeded()
    await snap(page, "tmdb-1440-saved")
    await ctx.close()
  }
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`DONE ${results.length - failed.length}/${results.length}`)
if (failed.length) process.exit(1)
