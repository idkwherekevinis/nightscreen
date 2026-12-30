export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  async function worker() {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
  return out
}

/** Take one from each list in turn, so no list drowns out the others. */
export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = []
  const longest = Math.max(0, ...lists.map((l) => l.length))
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]!)
  }
  return out
}

/**
 * Wait for every request. A failed one is left out as long as another worked;
 * when all fail, the first error is thrown.
 */
export async function settleLists<T>(requests: Promise<T[]>[]): Promise<T[][]> {
  const settled = await Promise.allSettled(requests)
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected")
  if (failed && settled.every((r) => r.status === "rejected")) throw failed.reason
  return settled.map((r) => (r.status === "fulfilled" ? r.value : []))
}
