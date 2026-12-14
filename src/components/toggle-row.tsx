"use client"

export function ToggleRow(props: {
  id: string
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <button
      type="button"
      id={props.id}
      role="switch"
      aria-checked={props.checked}
      className="flex w-full items-center justify-between gap-4 rounded-md py-1.5 text-left transition-colors hover:bg-white/5"
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="text-sm font-medium text-[var(--ns-ink)]">{props.label}</span>
      <span
        aria-hidden
        className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors ${
          props.checked ? "bg-[var(--ns-mint)]" : "bg-white/20"
        }`}
      >
        <span
          className={`block size-3.5 rounded-full bg-[#062016] transition-transform ${
            props.checked ? "translate-x-[16px]" : "translate-x-[2px]"
          }`}
        />
      </span>
    </button>
  )
}
