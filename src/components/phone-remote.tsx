"use client"

import { useEffect, useState } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { Check, Copy, Smartphone } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { Button } from "@/components/ui/button"
import { Drawer } from "@/components/drawer"
import { useSession } from "@/components/session"
import { apiFetch } from "@/lib/api"
import type { SetupStatus } from "@/lib/setup-contract"

const LanAccess = dynamic(() => import("@/components/lan-access").then((m) => m.LanAccess), {
  loading: () => <div className="h-8" aria-hidden />,
})

/** The sidebar's Phone remote row, and the card with where to point a phone. */
export function PhoneRemote({ urls }: { urls: string[] }) {
  const [open, setOpen] = useState(false)
  const session = useSession()
  const watchUrl = useWatchUrl(open && !session)

  // /watch's sidebar links here to open the card.
  useEffect(() => {
    if (!session && new URLSearchParams(window.location.search).get("panel") === "remote") {
      queueMicrotask(() => setOpen(true))
    }
  }, [session])

  return (
    <>
      <button type="button" className="ns-side-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Smartphone aria-hidden />
        Phone remote
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} variant="card" kicker="Same Wi-Fi" title="Phone remote">
        <Addresses urls={urls} />
        {open ? <LanAccess /> : null}
        {watchUrl ? (
          <section aria-label="Watch here" className="space-y-3">
            <p className="ns-kicker">Watch here</p>
            <Addresses urls={[watchUrl]} />
          </section>
        ) : null}
        <Link href="/remote" className="text-sm text-[var(--ns-muted)] underline underline-offset-4 hover:text-[var(--ns-link)]">
          Open the remote in this browser
        </Link>
      </Drawer>
    </>
  )
}

/** /watch over Tailscale: PIN-protected, and https so it can play anywhere. */
function useWatchUrl(wanted: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!wanted) return
    let gone = false
    const find = async () => {
      if (window.location.hostname.endsWith(".ts.net")) return `${window.location.origin}/watch`
      const res = await apiFetch("/api/setup/status", { cache: "no-store" })
      if (!res.ok) return null
      const { tailscale } = (await res.json()) as SetupStatus
      const host = tailscale.hostname?.replace(/\.$/, "")
      return tailscale.loggedIn && host ? `https://${host}/watch` : null
    }
    void find()
      .then((found) => {
        if (!gone) setUrl(found)
      })
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [wanted])
  return wanted ? url : null
}

function Addresses({ urls }: { urls: string[] }) {
  const [copied, setCopied] = useState<string | null>(null)

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Not a secure context (plain http on the LAN): fall back to a selection.
      const area = document.createElement("textarea")
      area.value = url
      area.setAttribute("readonly", "")
      area.style.position = "fixed"
      area.style.opacity = "0"
      document.body.appendChild(area)
      area.select()
      document.execCommand("copy")
      area.remove()
    }
    setCopied(url)
    setTimeout(() => setCopied((c) => (c === url ? null : c)), 2000)
  }

  if (urls.length === 0) {
    return (
      <p className="text-sm text-[var(--ns-muted)]">
        No network address found. Connect this computer to Wi-Fi to use a phone.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
      {/* Dark on light in both themes: phone cameras read that most reliably. */}
      <div className="shrink-0 self-start rounded-xl border border-[var(--ns-line)] bg-[#fffaf0] p-3">
        <QRCodeSVG value={urls[0]} size={136} bgColor="#fffaf0" fgColor="#1d1a16" title={`QR code for ${urls[0]}`} />
      </div>
      <div className="min-w-0 space-y-2 text-sm">
        <p className="text-[var(--ns-muted)]">Scan with your phone&apos;s camera, or open:</p>
        <ul className="space-y-1">
          {urls.map((url) => (
            <li key={url} className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 truncate font-mono text-[var(--ns-ink)]" title={url}>
                {url.replace(/^https?:\/\//, "")}
              </code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={copied === url ? `Copied ${url}` : `Copy ${url}`}
                title="Copy"
                onClick={() => void copy(url)}
              >
                {copied === url ? <Check className="text-[var(--ns-link)]" /> : <Copy />}
              </Button>
            </li>
          ))}
        </ul>
        <p className="sr-only" aria-live="polite">
          {copied ? "Copied" : ""}
        </p>
      </div>
    </div>
  )
}
