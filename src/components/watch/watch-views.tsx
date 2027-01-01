"use client"

import { useEffect, useState, type ReactNode } from "react"
import Link from "next/link"
import {
  ArrowLeft,
  CircleAlert,
  Laptop,
  MonitorPlay,
  RotateCw,
  SkipForward,
  Smartphone,
  Tablet,
  WifiOff,
} from "lucide-react"
import { Logo } from "@/components/logo"
import { formatClock } from "@/components/player-bar"
import { PosterArt } from "@/components/poster-art"
import { Progress } from "@/components/watch/player-controls"
import { activeChannel, channelHasShow, channelLabel, enabledInChannel } from "@/lib/channels"
import type { HostedStatus } from "@/lib/local-api-contract"
import { SERVER, deviceName, failureLead, type FailureCode } from "@/lib/watch/state"
import type { UpNextRow } from "@/lib/watch/tracks"
import type { AllowlistedShow, NowPlaying } from "@/lib/types"

export function Header({ link }: { link: "connecting" | "ok" | "lost" }) {
  return (
    <header className="w-header">
      <Link href="/local" className="w-brand" aria-label="Back to dashboard">
        <Logo />
        <span className="ns-wordmark w-word">
          Night<i>screen</i>
        </span>
      </Link>
      <Link href="/local" className="ns-key w-back w-desktop-only" aria-label="Back to dashboard">
        <ArrowLeft aria-hidden />
      </Link>
      <span className="w-page-title w-desktop-only">Watch here</span>
      <span className="w-spacer" />
      {link === "connecting" ? null : (
        <span className={`w-status${link === "lost" ? " bad" : ""}`} role="status">
          <i aria-hidden />
          {link === "lost" ? `${SERVER} unreachable` : `${SERVER} connected`}
        </span>
      )}
    </header>
  )
}

const SLOW_SOURCE_MS = 15_000

/** Over the picture while it buffers. Mounted per stall, so each one counts from zero. */
export function Stall() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_SOURCE_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="w-stall" role="status">
      <div className="w-spinner" aria-hidden />
      {slow ? <p>peak’s waiting on this source — it may be slow or dead</p> : null}
    </div>
  )
}

export type Playing = {
  np: NowPlaying
  show: AllowlistedShow | undefined
}

function episodeCaption({ np }: Playing) {
  return `${np.showName} · ${np.label}`
}

/** The channel select from the phone remote, with its "Now" button. */
export function ChannelSelect({
  store,
  show,
  onChannel,
}: {
  store: HostedStatus
  show: AllowlistedShow | undefined
  onChannel: (channelId: string | null, now: boolean) => void
}) {
  const channels = store.channels ?? []
  if (channels.length === 0) return null
  const channel = activeChannel(store)
  const fromElsewhere = store.runtime.running && !!channel && !!show && !channelHasShow(channel, show)
  return (
    <div className="w-channel w-phone-only">
      <label htmlFor="watch-channel" className="ns-kicker">
        Channel
      </label>
      <select
        id="watch-channel"
        className="ns-select"
        value={channel?.id ?? ""}
        onChange={(e) => onChannel(e.target.value || null, false)}
      >
        <option value="">{channelLabel(null)}</option>
        {channels.map((c) => (
          <option key={c.id} value={c.id} disabled={enabledInChannel(store, c) === 0}>
            {c.name}
          </option>
        ))}
      </select>
      {fromElsewhere ? (
        <button
          type="button"
          className="ns-key w-btn"
          aria-label={`Start ${channelLabel(channel)} now`}
          onClick={() => onChannel(channel?.id ?? null, true)}
        >
          <SkipForward aria-hidden /> Now
        </button>
      ) : null}
    </div>
  )
}

export function Info({
  kicker,
  playing,
  minutes,
  store,
  onChannel,
}: {
  kicker: string
  playing: Playing
  minutes: number | null
  store: HostedStatus
  onChannel: (channelId: string | null, now: boolean) => void
}) {
  const { np, show } = playing
  return (
    <div className="w-info">
      <div className="w-info-text">
        <p className="ns-kicker w-kicker">{kicker}</p>
        <h1>{np.showName}</h1>
        <p className="w-episode">
          {np.label} {minutes ? <span>· {minutes} min</span> : null}
        </p>
      </div>
      <div className="w-info-side">
        <ChannelSelect store={store} show={show} onChannel={onChannel} />
        <div className="w-channel-text w-desktop-only">
          <p className="ns-kicker">Channel</p>
          <p className="w-channel-name">{channelLabel(activeChannel(store))}</p>
          <p className="w-muted w-small">Change it in the sidebar</p>
        </div>
      </div>
    </div>
  )
}

export function UpNext({ rows }: { rows: UpNextRow[] }) {
  if (rows.length === 0) return null
  return (
    <section className="w-lineup" aria-labelledby="watch-up-next">
      <div className="w-lineup-head">
        <h2 id="watch-up-next">Up next</h2>
        <Link className="w-link" href="/local?view=lineup">
          Open lineup
        </Link>
      </div>
      <ul>
        {rows.map((row) => (
          <li key={row.key}>
            <div className="ns-poster w-thumb">
              <PosterArt src={row.poster} name={row.name} sizes="52px" textClass="text-sm" />
            </div>
            <div className="w-up-text">
              <p className="w-up-name">{row.name}</p>
              <p className="w-muted w-small">
                {row.label} · {row.minutes} min
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Peak is playing: one inline prompt, and nothing changes before the tap. */
export function Prompt({
  playing,
  position,
  duration,
  onTake,
}: {
  playing: Playing
  position: number | null
  duration: number | null
  onTake: () => void
}) {
  const { np } = playing
  return (
    <>
      <div className="w-video w-standby">
        <div className="ns-poster w-standby-poster">
          <PosterArt src={np.poster} name={np.showName} sizes="140px" textClass="text-4xl" />
        </div>
        <div>
          <p className="w-standby-title">{np.showName}</p>
          <p className="w-muted">
            {np.label}
            {position === null ? "" : ` · ${formatClock(position)}`}
            {position === null || !duration ? "" : ` of ${formatClock(duration)}`}
          </p>
        </div>
      </div>
      <div className="w-transfer">
        <span>Playing on {SERVER}</span>
        <span aria-hidden className="w-muted">
          ·
        </span>
        <button type="button" onClick={onTake}>
          Watch here instead
        </button>
      </div>
      <p className="w-transfer-note">
        Stops video on {SERVER} and continues here{position === null ? "." : ` from ${formatClock(position)}.`}
      </p>
    </>
  )
}

function Message({
  icon,
  warn,
  kicker,
  title,
  lead,
  children,
  alert,
}: {
  icon: ReactNode
  warn?: boolean
  kicker: string
  title: string
  lead?: string
  children: ReactNode
  alert?: boolean
}) {
  return (
    <section className="w-message ns-panel" role={alert ? "alert" : undefined}>
      <div className={`w-message-icon${warn ? " warn" : ""}`}>{icon}</div>
      <p className="ns-kicker">{kicker}</p>
      <h1>{title}</h1>
      {lead ? <p className="w-muted w-lead">{lead}</p> : null}
      {children}
    </section>
  )
}

export function Idle({ channel, canPlay, onPlay }: { channel: string; canPlay: boolean; onPlay: () => void }) {
  return (
    <Message icon={<MonitorPlay aria-hidden />} kicker="Channel" title={channel}>
      <div className="w-actions">
        <button type="button" className="ns-key ns-key-hl w-btn w-wide-phone" disabled={!canPlay} onClick={onPlay}>
          <MonitorPlay aria-hidden />
          <span>Play</span>
        </button>
      </div>
      {canPlay ? null : <p className="w-muted w-small w-saved">Turn on a title in the full panel to start.</p>}
    </Message>
  )
}

const DEVICE_ICONS: Record<string, typeof Smartphone> = { iphone: Smartphone, android: Smartphone, ipad: Tablet }

export function Elsewhere({
  playing,
  device,
  onTake,
}: {
  playing: Playing | null
  device: string | undefined
  onTake: () => void
}) {
  const name = deviceName(device)
  const Icon = DEVICE_ICONS[device ?? ""] ?? Laptop
  return (
    <Message
      icon={<Icon aria-hidden />}
      kicker={playing ? episodeCaption(playing) : "Now playing"}
      title={`Watching on ${name}`}
      lead="The channel moved to another device. Only one screen plays at a time."
    >
      <div className="w-actions">
        <button type="button" className="ns-key ns-key-hl w-btn w-wide-phone" onClick={onTake}>
          <MonitorPlay aria-hidden />
          <span>Take it back</span>
        </button>
      </div>
      <p className="w-muted w-small w-saved">
        Taking it back continues from the current position and stops the {device ? name : "other device"}.
      </p>
    </Message>
  )
}

export function Offline({ onRetry }: { onRetry: () => void }) {
  return (
    <Message
      icon={<WifiOff aria-hidden />}
      kicker="Connection lost"
      title={`Can’t reach ${SERVER}`}
      lead={`${SERVER} may be asleep, turned off, or disconnected.`}
    >
      <ul className="w-checks">
        <li>Check that {SERVER} is on.</li>
        <li>Check that Tailscale is connected on this device.</li>
      </ul>
      <div className="w-actions">
        <button type="button" className="ns-key ns-key-hl w-btn w-wide-phone" onClick={onRetry}>
          <RotateCw aria-hidden />
          <span>Try again</span>
        </button>
      </div>
      <p className="w-muted w-small w-saved">
        Your last saved position is kept. Playback resumes only after you press play.
      </p>
    </Message>
  )
}

export function Failed({
  playing,
  code,
  next,
  onSkip,
  onRetry,
}: {
  playing: Playing | null
  code: FailureCode
  next: UpNextRow | undefined
  onSkip: () => void
  onRetry: () => void
}) {
  return (
    <Message
      alert
      warn
      icon={<CircleAlert aria-hidden />}
      kicker={playing ? episodeCaption(playing) : "Now playing"}
      title="This episode can’t play here"
      lead={failureLead(code, next)}
    >
      <div className="w-actions">
        <button type="button" className="ns-key ns-key-hl w-btn w-wide-phone" onClick={onSkip}>
          <SkipForward aria-hidden />
          <span>Skip to next episode</span>
        </button>
        <button type="button" className="ns-key w-btn w-wide-phone" onClick={onRetry}>
          <RotateCw aria-hidden />
          <span>Try again</span>
        </button>
      </div>
      <p className="w-muted w-small w-saved">Skipping won’t mark this episode as watched.</p>
    </Message>
  )
}

export function StartDetail({
  position,
  duration,
  nextLabel,
  onCancel,
  onNext,
}: {
  position: number | null
  duration: number | null
  nextLabel: string
  onCancel: () => void
  onNext: () => void
}) {
  return (
    <div className="w-start-detail">
      <p className="w-muted">
        This can take a few seconds at the start of an episode. Playback starts when the first part is ready.
      </p>
      <div>
        <div className="w-timeline">
          <span>{formatClock(position)}</span>
          <Progress position={0} duration={duration} />
          <span>{formatClock(duration)}</span>
        </div>
        <p className="w-seek-note">Seeking isn’t available yet.</p>
      </div>
      <div className="w-start-actions">
        <button type="button" className="ns-key w-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ns-key w-btn" onClick={onNext}>
          <SkipForward aria-hidden />
          <span>{nextLabel}</span>
        </button>
      </div>
    </div>
  )
}
