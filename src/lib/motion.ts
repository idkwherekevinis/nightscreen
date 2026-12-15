import { useEffect, useRef } from "react"

const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)"

export type Enter = {
  /** Where the element starts, in px from where it ends up. */
  x?: number
  y?: number
  /** Wait before starting, so a group can follow one after another. */
  delay?: number
  duration?: number
}

/**
 * Fade an element in from an offset. Web Animations, so it ends by itself and
 * only touches opacity and transform. With reduced motion it is a short
 * fade in place, with no movement.
 */
export function enter(el: Element | null | undefined, { x = 0, y = 0, delay = 0, duration = 420 }: Enter = {}) {
  if (!el || typeof el.animate !== "function") return
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  el.animate(
    reduce
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: "none" }],
    { duration: reduce ? 200 : duration, delay: reduce ? 0 : delay, easing: EASE, fill: "backwards" },
  )
}

/**
 * Slide a row by `delta` px back to its place (a FLIP). Used after a scroll
 * jump, so the row appears to glide: the glide is a transform, not a scroll.
 */
export function glide(el: Element | null | undefined, delta: number, duration = 420) {
  if (!el || delta === 0 || typeof el.animate !== "function") return
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
  el.animate([{ transform: `translateX(${delta}px)` }, { transform: "none" }], { duration, easing: EASE })
}

/**
 * Run `play` whenever `key` changes, but not on the first render. Nothing
 * runs while the key stays put, so an idle page has no animations.
 */
export function useOnChange(key: string, play: () => void) {
  const last = useRef(key)
  const playRef = useRef(play)
  useEffect(() => {
    playRef.current = play
  })
  useEffect(() => {
    if (last.current === key) return
    last.current = key
    playRef.current()
  }, [key])
}
