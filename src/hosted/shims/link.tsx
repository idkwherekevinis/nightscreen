import type { ComponentProps } from "react"

/** next/link as a plain link: the hosted site has no client router. */
export default function Link(props: ComponentProps<"a">) {
  return <a {...props} />
}
