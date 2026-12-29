import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { DeniedScreen, PromptScreen } from "../screens"

const text = (html: string) => html.replace(/<[^>]+>/g, "")

it("asks to allow access while the browser permission prompt is pending", () => {
  const html = renderToStaticMarkup(createElement(PromptScreen))
  const shown = text(html)
  expect(shown).toContain("Allow access to this computer")
  expect(shown).toContain(
    "Your browser will ask to let nightscreen.wherekevin.is reach apps on this device. Choose Allow and this page connects by itself.",
  )
  expect(shown).not.toContain("isn't running")
  expect(html).toContain("ns-theme-toggle")
  expect(html).toContain("<h1")
})

it("explains how to allow local network access after a denial", () => {
  const html = renderToStaticMarkup(createElement(DeniedScreen))
  const shown = text(html)
  expect(shown).toContain("your browser is blocking the connection")
  expect(shown).toContain("click the site settings icon left of the address bar, set local network access to allow, reload")
  expect(shown).not.toContain("isn't running")
  expect(html).toContain("ns-theme-toggle")
})
