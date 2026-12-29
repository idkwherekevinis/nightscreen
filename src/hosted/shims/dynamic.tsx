import { Suspense, lazy, type ComponentType, type ReactNode } from "react"

/** next/dynamic for the two arguments the dashboard passes. */
export default function dynamic<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { loading: Loading }: { loading: () => ReactNode },
) {
  const Loaded = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={<Loading />}>
        <Loaded {...props} />
      </Suspense>
    )
  }
}
