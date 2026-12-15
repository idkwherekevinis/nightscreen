export type Theme = "light" | "dark"

export const THEME_KEY = "ns-theme"

export function parseTheme(value: unknown): Theme | null {
  return value === "light" || value === "dark" ? value : null
}

/**
 * Runs inline in <head>, before first paint, so the page never flashes the
 * wrong theme. A saved choice wins; otherwise the system setting decides.
 */
export const THEME_SCRIPT = `(function(){var t;try{t=localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light";document.documentElement.dataset.theme=t})()`

/** Flip the theme on the page and remember it. Returns the new theme. */
export function toggleTheme(root: HTMLElement, storage: Pick<Storage, "setItem">): Theme {
  const next: Theme = root.dataset.theme === "dark" ? "light" : "dark"
  root.dataset.theme = next
  try {
    storage.setItem(THEME_KEY, next)
  } catch {
    // Storage can be blocked; the choice then lasts until the page closes.
  }
  return next
}
