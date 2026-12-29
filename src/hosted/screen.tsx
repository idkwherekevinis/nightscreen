import { useEffect, useRef, type ReactNode } from "react"
import { Logo } from "@/components/logo"
import { ThemeToggle } from "@/components/theme-toggle"

export const HOSTED_URL = "https://nightscreen.wherekevin.is"
export const HOSTED_HOST = "nightscreen.wherekevin.is"

export const linkClass =
  "text-sm text-[var(--ns-link)] underline underline-offset-4 max-sm:flex max-sm:min-h-11 max-sm:items-center"
export const keyClass = "ns-key px-4 py-1.5 text-sm max-sm:min-h-11 max-sm:w-full"
export const mainButtonClass = "max-sm:h-11 max-sm:w-full"

/** The single column every screen before the dashboard uses. */
export function Column({
  children,
  compact = false,
  themeToggle = true,
}: {
  children?: ReactNode
  compact?: boolean
  themeToggle?: boolean
}) {
  return (
    <main
      className={`mx-auto w-full max-w-[36rem] px-5 sm:my-auto sm:space-y-6 sm:px-0 sm:pb-26 sm:pt-16 ${
        compact ? "space-y-3 pb-4 pt-4" : "space-y-6 pb-16 pt-8"
      }`}
    >
      <div className="flex items-center gap-3">
        <Logo />
        <span className="ns-wordmark text-[1.6rem]">
          Night<i>screen</i>
        </span>
      </div>
      <div aria-live="polite">
        {children ? (
          <div className={`ns-panel text-sm sm:space-y-4 sm:p-6 ${compact ? "space-y-2.5 p-3" : "space-y-4 p-4"}`}>
            {children}
          </div>
        ) : null}
      </div>
      {children && themeToggle ? <ThemeToggle className="sm:absolute sm:right-6 sm:top-6" /> : null}
    </main>
  )
}

/** The screen's title. Takes focus only when the visitor's own click led here. */
export function Heading({ focus, children }: { focus: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const moveFocus = useRef(focus)
  useEffect(() => {
    if (moveFocus.current) heading.current?.focus()
  }, [])
  return (
    <h1 ref={heading} tabIndex={-1} className="font-display text-3xl leading-tight outline-none">
      {children}
    </h1>
  )
}

export function Body({ children }: { children: ReactNode }) {
  return <p className="text-sm text-[var(--ns-muted)]">{children}</p>
}

/** The match code, shown by both the site and the approve card for the user to compare. */
export function MatchCode({ code }: { code: string }) {
  return (
    <p
      className="flex justify-center gap-[0.35em] tabular-nums text-[clamp(2.75rem,13vw,4.5rem)] leading-none tracking-[0.08em]"
      aria-label={[...code].join(" ")}
    >
      <span>{code.slice(0, 3)}</span>
      <span>{code.slice(3)}</span>
    </p>
  )
}

export function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:items-center">{children}</div>
}

export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details>
      <summary className="cursor-pointer py-1 text-sm text-[var(--ns-muted)]">{label}</summary>
      <div className="space-y-3 pt-2">{children}</div>
    </details>
  )
}
