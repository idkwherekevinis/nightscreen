/** True while the element can still scroll further to the right. */
export function hasMoreToScroll(el: HTMLElement): boolean {
  return el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}

/**
 * Keep `data-more` on `el` while there is more to scroll. Runs now, then on
 * scroll and resize. Observe extra nodes whose size can change the overflow.
 */
export function watchOverflowMore(el: HTMLElement, ...also: (HTMLElement | null)[]): () => void {
  const sync = () => {
    el.toggleAttribute("data-more", hasMoreToScroll(el))
  }
  sync()
  el.addEventListener("scroll", sync, { passive: true })
  const observer = new ResizeObserver(sync)
  observer.observe(el)
  for (const node of also) if (node) observer.observe(node)
  return () => {
    el.removeEventListener("scroll", sync)
    observer.disconnect()
  }
}
