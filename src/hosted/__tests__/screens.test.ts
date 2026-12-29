import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { DeniedScreen, PromptScreen } from "../screens"

const text = (html: string) => html.replace(/<[^>]+>/g, "")

it("asks quietly while the browser permission prompt is pending", () => {
  const html = renderToStaticMarkup(createElement(PromptScreen))
  expect(text(html)).toContain("allow nightscreen to reach this computer when your browser asks")
  expect(text(html)).not.toContain("isn't running")
  expect(html).toContain("ns-theme-toggle")
})

it("explains how to allow local network access after a denial", () => {
  const html = renderToStaticMarkup(createElement(DeniedScreen))
  const shown = text(html)
  expect(shown).toContain("your browser is blocking the connection")
  expect(shown).toContain("click the site settings icon left of the address bar, set local network access to allow, reload")
  expect(shown).not.toContain("isn't running")
  expect(html).toContain("ns-theme-toggle")
})
