import type { ReadyRange } from "@/lib/local-api-contract"

export function clampSeek(target: number, ranges: ReadyRange[]): { time: number; clamped: boolean } {
  if (ranges.length === 0 || ranges.some((r) => target >= r.start && target <= r.end)) {
    return { time: target, clamped: false }
  }
  const edges = ranges.flatMap((r) => [r.start, r.end])
  const time = edges.reduce((best, edge) => (Math.abs(edge - target) < Math.abs(best - target) ? edge : best))
  return { time, clamped: true }
}

export function canSeek(seekable: boolean, ranges: ReadyRange[] | null): ranges is ReadyRange[] {
  return seekable && ranges !== null && ranges.length > 0
}

/** The scrubber's track: played, then ready in a lighter shade, then the rest. */
export function trackGradient(position: number, duration: number, ranges: ReadyRange[]): string {
  const percent = (seconds: number) => (duration > 0 ? Math.min(100, Math.max(0, (seconds / duration) * 100)) : 0)
  const played = percent(position)
  const stops: string[] = []
  let at = 0
  const paint = (colour: string, to: number) => {
    if (to <= at) return
    stops.push(`${colour} ${at.toFixed(2)}% ${to.toFixed(2)}%`)
    at = to
  }
  paint("var(--ns-hl)", played)
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    paint("var(--ns-panel-2)", percent(range.start))
    paint("var(--ns-muted)", percent(range.end))
  }
  paint("var(--ns-panel-2)", 100)
  return `linear-gradient(to right, ${stops.join(", ")})`
}
