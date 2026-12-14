"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

/**
 * Square switch. Off: dark track with a visible border and a grey thumb.
 * On: pink track with a near-black thumb. ToggleRow draws the same shape.
 */
export const switchTrackClass =
  "relative inline-flex h-5 w-9 shrink-0 items-center border-2 transition-colors motion-reduce:transition-none"
export const switchTrackOn = "border-[var(--ns-hot)] bg-[var(--ns-hot)]"
export const switchTrackOff = "border-[var(--input)] bg-[var(--ns-panel-2)]"
export const switchThumbClass = "block size-3 transition-transform motion-reduce:transition-none"
export const switchThumbOn = "translate-x-[18px] bg-[var(--ns-on-hot)]"
export const switchThumbOff = "translate-x-[2px] bg-[var(--ns-muted)]"

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer group/switch after:absolute after:-inset-x-3 after:-inset-y-2 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        switchTrackClass,
        "data-checked:border-[var(--ns-hot)] data-checked:bg-[var(--ns-hot)] data-unchecked:border-[var(--input)] data-unchecked:bg-[var(--ns-panel-2)]",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none",
          switchThumbClass,
          "group-data-checked/switch:translate-x-[18px] group-data-checked/switch:bg-[var(--ns-on-hot)]",
          "group-data-unchecked/switch:translate-x-[2px] group-data-unchecked/switch:bg-[var(--ns-muted)]",
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
