import type { ComponentProps } from "react"

type Props = ComponentProps<"img"> & { fill?: boolean; priority?: boolean; unoptimized?: boolean }

/** next/image as the dashboard uses it: unoptimized, filling its box. */
export default function Image({ fill, priority, unoptimized, style, alt, ...props }: Props) {
  void unoptimized
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt={alt}
      loading={priority ? undefined : "lazy"}
      decoding="async"
      style={{
        ...(fill ? { position: "absolute", width: "100%", height: "100%", inset: 0 } : {}),
        color: "transparent",
        ...style,
      }}
      {...props}
    />
  )
}
