import { describe, expect, it } from "vitest"
import { THEME_KEY, THEME_SCRIPT, parseTheme, toggleTheme } from "@/lib/theme"

/** Run the head script against a fake page, as a browser would. */
function firstLoad(saved: string | null, systemDark: boolean) {
  const root = { dataset: {} as Record<string, string> }
  const localStorage = { getItem: (k: string) => (k === THEME_KEY ? saved : null) }
  const matchMedia = () => ({ matches: systemDark })
  new Function("document", "localStorage", "matchMedia", THEME_SCRIPT)(
    { documentElement: root },
    localStorage,
    matchMedia,
  )
  return root.dataset.theme
}

describe("theme on first load", () => {
  it("follows the system setting when nothing is saved", () => {
    expect(firstLoad(null, true)).toBe("dark")
    expect(firstLoad(null, false)).toBe("light")
  })

  it("prefers a saved choice over the system setting", () => {
    expect(firstLoad("light", true)).toBe("light")
    expect(firstLoad("dark", false)).toBe("dark")
  })

  it("ignores a saved value it does not know", () => {
    expect(firstLoad("sepia", true)).toBe("dark")
  })
})

describe("toggleTheme", () => {
  it("flips the page theme and saves it for the next load", () => {
    const saved: Record<string, string> = {}
    const root = { dataset: { theme: "light" } } as unknown as HTMLElement
    const storage = { setItem: (k: string, v: string) => void (saved[k] = v) }

    expect(toggleTheme(root, storage)).toBe("dark")
    expect(root.dataset.theme).toBe("dark")
    expect(saved[THEME_KEY]).toBe("dark")
    // What was saved is what the next load reads back.
    expect(firstLoad(saved[THEME_KEY], false)).toBe("dark")

    expect(toggleTheme(root, storage)).toBe("light")
    expect(saved[THEME_KEY]).toBe("light")
  })

  it("still flips when storage is blocked", () => {
    const root = { dataset: { theme: "dark" } } as unknown as HTMLElement
    const storage = {
      setItem: () => {
        throw new Error("blocked")
      },
    }
    expect(toggleTheme(root, storage)).toBe("light")
    expect(root.dataset.theme).toBe("light")
  })

  it("parseTheme only accepts the two themes", () => {
    expect(parseTheme("dark")).toBe("dark")
    expect(parseTheme("x")).toBeNull()
  })
})
