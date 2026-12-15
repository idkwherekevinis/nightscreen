import { Fragment } from "react"

const TOKEN = /(`[^`]+`|https?:\/\/[^\s<>"'`)]+[^\s<>"'`).,;:!?])/g

/**
 * Plain text with `code` spans shown as <code> and http(s) URLs as links.
 * Everything else stays text, so nothing in it can inject markup.
 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(TOKEN)
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>
        if (part.startsWith("`")) {
          return (
            <code
              key={i}
              className="bg-[var(--ns-panel-2)] px-1 [overflow-wrap:anywhere] font-mono text-[0.95em] text-[var(--ns-ink)]"
            >
              {part.slice(1, -1)}
            </code>
          )
        }
        return (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--ns-ink)] underline [overflow-wrap:anywhere] underline-offset-2 hover:text-[var(--ns-link)]"
          >
            {part}
          </a>
        )
      })}
    </>
  )
}
