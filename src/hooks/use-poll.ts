"use client"

import { useEffect, useRef } from "react"

export type PollOptions = {
  /** Poll only while true. Defaults to true. */
  enabled?: boolean
  /** Run once straight away instead of waiting `ms` first. Defaults to true. */
  immediate?: boolean
}

/**
 * Calls `fn` every `ms` milliseconds while the page is visible.
 *
 * - Waits for each call to finish before scheduling the next, so a slow
 *   server never has requests piling up.
 * - Pauses while the tab is hidden (or the phone is locked) and polls once
 *   as soon as it's visible again.
 * - Errors thrown by `fn` are swallowed; count them inside `fn` if they matter.
 */
export function usePoll(
  fn: () => unknown | Promise<unknown>,
  ms: number,
  { enabled = true, immediate = true }: PollOptions = {},
) {
  const fnRef = useRef(fn)
  useEffect(() => {
    fnRef.current = fn
  })

  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let running = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(run, delay)
    }

    async function run() {
      timer = undefined
      if (stopped || running || document.hidden) return
      running = true
      try {
        await fnRef.current()
      } catch {
        // The next poll tries again.
      } finally {
        running = false
      }
      if (!stopped && !document.hidden) schedule(ms)
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer)
        timer = undefined
      } else if (!running && timer === undefined) {
        schedule(0)
      }
    }

    document.addEventListener("visibilitychange", onVisibility)
    schedule(immediate ? 0 : ms)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [enabled, immediate, ms])
}
