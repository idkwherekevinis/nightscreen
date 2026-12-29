"use client"

import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { MAX_CHANNEL_NAME } from "@/lib/channels"

/**
 * A channel's name: click or Enter turns it into a field. Enter or blur
 * saves; Esc restores the old name. Empty names never leave the page.
 */
export function ChannelName({
  name,
  disabled,
  renameOnClick = true,
  onSave,
}: {
  name: string
  disabled?: boolean
  /**
   * When false, the name is plain text and a click is left for the parent
   * (the sidebar uses that to switch to an inactive channel).
   */
  renameOnClick?: boolean
  /** Persist the trimmed name. Throw to put the old name back. */
  onSave: (name: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [shown, setShown] = useState(name)
  const [seenName, setSeenName] = useState(name)
  const button = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const skipBlur = useRef(false)
  const restoreFocus = useRef(false)
  const saving = useRef(false)

  if (name !== seenName) {
    setSeenName(name)
    setShown(name)
    if (!editing) setDraft(name)
  }

  useEffect(() => {
    if (!editing) return
    const field = input.current
    if (!field) return
    field.focus()
    field.select()
  }, [editing])

  useEffect(() => {
    if (editing || !restoreFocus.current) return
    restoreFocus.current = false
    button.current?.focus()
  }, [editing, shown])

  function start() {
    if (disabled || saving.current) return
    setDraft(shown)
    setEditing(true)
  }

  function finish(nextShown: string) {
    restoreFocus.current = true
    setShown(nextShown)
    setDraft(nextShown)
    setEditing(false)
  }

  async function commit() {
    if (!editing || saving.current) return
    const next = draft.trim()
    if (!next || next === shown) {
      skipBlur.current = true
      finish(shown)
      return
    }
    skipBlur.current = true
    saving.current = true
    finish(next)
    try {
      await onSave(next)
    } catch {
      restoreFocus.current = true
      setShown(name)
      setDraft(name)
    } finally {
      saving.current = false
    }
  }

  function cancel() {
    skipBlur.current = true
    finish(shown)
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault()
      void commit()
    }
    if (e.key === "Escape") {
      e.preventDefault()
      cancel()
    }
  }

  if (!renameOnClick && !editing) {
    return <span className="ns-channel-name">{shown}</span>
  }

  if (editing) {
    return (
      <input
        ref={input}
        className="ns-channel-name ns-channel-name-input"
        value={draft}
        maxLength={MAX_CHANNEL_NAME}
        aria-label={`Rename ${shown}`}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => {
          if (skipBlur.current) {
            skipBlur.current = false
            return
          }
          void commit()
        }}
      />
    )
  }

  return (
    <button
      ref={button}
      type="button"
      className="ns-channel-name"
      disabled={disabled}
      aria-label={`Rename ${shown}`}
      title="Rename"
      onClick={(e) => {
        e.stopPropagation()
        start()
      }}
    >
      {shown}
    </button>
  )
}
