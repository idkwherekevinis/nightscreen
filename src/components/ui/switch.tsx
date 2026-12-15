"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

/**
 * Round switch. Off: paper track with a visible border and a muted thumb.
 * On: highlighter track with an ink thumb. ToggleRow draws the same shape.
 */
export const switchTrackClass =
  "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2"
export const switchTrackOn = "border-[var(--ns-hl)] bg-[var(--ns-hl)]"
export const switchTrackOff = "border-[var(--input)] bg-[var(--ns-panel-2)]"
export const switchThumbClass = "block size-3 rounded-full transition-transform duration-200 motion-reduce:transition-none"
export const switchThumbOn = "translate-x-[18px] bg-[var(--ns-on-hl)]"
export const switchThumbOff = "translate-x-[2px] bg-[var(--ns-muted)]"

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer group/switch after:absolute after:-inset-x-3 after:-inset-y-2 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        switchTrackClass,
        "data-checked:border-[var(--ns-hl)] data-checked:bg-[var(--ns-hl)] data-unchecked:border-[var(--input)] data-unchecked:bg-[var(--ns-panel-2)]",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none",
          switchThumbClass,
          "group-data-checked/switch:translate-x-[18px] group-data-checked/switch:bg-[var(--ns-on-hl)]",
          "group-data-unchecked/switch:translate-x-[2px] group-data-unchecked/switch:bg-[var(--ns-muted)]",
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
