"use client"

import { useEffect, useId, useRef, type ReactNode } from "react"
import { useSession } from "@/components/session"

/**
 * A native modal dialog, opened and closed by `open`. It stays mounted while
 * closed so what's inside (the setup check, for one) keeps running.
 * "sheet" slides in from the right edge; "card" sits in the middle.
 */
export function Drawer({
  open,
  onClose,
  kicker,
  title,
  variant = "sheet",
  children,
}: {
  open: boolean
  onClose: () => void
  kicker?: string
  title: string
  variant?: "sheet" | "card"
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const session = useSession()

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={`ns-drawer ns-drawer-${variant}`}
      onClose={onClose}
      // The dialog box itself is only hit outside the content: the backdrop.
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close()
      }}
    >
      <div className="ns-drawer-body">
        <header className="flex items-start justify-between gap-4 border-b border-[var(--ns-line)] pb-5">
          <div className="min-w-0">
            {kicker ? <p className="ns-kicker">{kicker}</p> : null}
            <h2 id={titleId} className="font-display mt-3 text-4xl leading-none">
              {title}
            </h2>
          </div>
          <button type="button" className="ns-key px-4 py-1.5 text-sm" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        {/* The page behind a modal can't be read, so the message shows here too. */}
        {open ? session?.banner : null}
        {children}
      </div>
    </dialog>
  )
}
