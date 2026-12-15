"use client"

import { useState } from "react"
import Image from "next/image"

/** "Frieren: Beyond Journey's End" → "FB". */
export function initials(name: string | undefined): string {
  const words = (name ?? "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return "?"
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]
  return letters.toUpperCase()
}

/**
 * Poster art that fills its (relative, sized) parent. Falls back to the show's
 * initials in the display face when there's no image or the image fails to load.
 */
export function PosterArt({
  src,
  name,
  sizes,
  priority,
  textClass = "text-xl",
}: {
  src?: string
  name?: string
  sizes: string
  priority?: boolean
  /** Size of the initials, to suit the box. */
  textClass?: string
}) {
  // Remember which URL failed, so a new poster gets its own chance.
  const [failed, setFailed] = useState<string | null>(null)
  if (src && failed !== src) {
    return (
      <Image
        src={src}
        alt=""
        fill
        className="object-cover"
        sizes={sizes}
        unoptimized
        priority={priority}
        onError={() => setFailed(src)}
      />
    )
  }
  return (
    <span
      aria-hidden
      className={`absolute inset-0 flex select-none items-center justify-center bg-[var(--ns-panel-2)] font-display leading-none text-[var(--ns-muted)] ${textClass}`}
    >
      {initials(name)}
    </span>
  )
}
