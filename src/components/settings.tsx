"use client"

import { useId, useState } from "react"
import dynamic from "next/dynamic"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Drawer } from "@/components/drawer"
import { SystemCheck } from "@/components/system-check"
import { usePaused } from "@/components/session"
import { OpenOnField } from "@/components/open-on-field"
import { ToggleRow } from "@/components/toggle-row"
import { TmdbKeyField } from "@/components/tmdb-key-field"
import type { HealthReport } from "@/lib/health"
import { lineupHoursOf } from "@/lib/lineup-ui"
import type { LineupHours } from "@/lib/lineup-contract"
import type { AllowlistedShow, AppStore, Channel, PlaybackPolicy } from "@/lib/types"

const StreamSources = dynamic(
  () => import("@/components/stream-sources").then((m) => m.StreamSources),
  {
    loading: () => (
      <div className="ns-panel p-5 md:p-6" aria-hidden>
        <p className="ns-title">Stream sources</p>
        <p className="mt-2 text-sm text-[var(--ns-muted)]">Loading sources…</p>
      </div>
    ),
  },
)
const ShelfTransfer = dynamic(
  () => import("@/components/shelf-transfer").then((m) => m.ShelfTransfer),
  { loading: () => <div className="h-8" aria-hidden /> },
)

type SavePolicy = (patch: Partial<PlaybackPolicy> & { lineupHours?: LineupHours }) => void

/**
 * Everything that isn't the everyday canvas: setup, behavior, sources,
 * import/export, recent plays and developer switches. Stays mounted while
 * closed so the setup check can flag problems on the dashboard.
 */
export function SettingsDrawer({
  open,
  onClose,
  store,
  savePolicy,
  unsaved,
  onDiscard,
  onShows,
  onSetupReport,
}: {
  open: boolean
  onClose: () => void
  store: AppStore
  savePolicy: SavePolicy
  /** Changes that didn't save, kept until they do or are discarded. */
  unsaved: Partial<PlaybackPolicy>
  onDiscard: (key: keyof PlaybackPolicy) => void
  onShows: (shows: AllowlistedShow[], channels?: Channel[]) => void
  onSetupReport: (report: HealthReport) => void
}) {
  const recent = store.runtime.recentLaunches
  const notSaved: NotSaved = (key, describe = String) =>
    unsaved[key] === undefined || unsaved[key] === store.policy[key] ? null : (
      <UnsavedNote
        value={describe(unsaved[key])}
        onSave={() => savePolicy({ [key]: unsaved[key] })}
        onDiscard={() => onDiscard(key)}
      />
    )
  return (
    <Drawer open={open} onClose={onClose} kicker="Nightscreen" title="Settings">
      <div className="space-y-6">
        <SystemCheck onReport={onSetupReport} />
        <Behavior open={open} policy={store.policy} savePolicy={savePolicy} notSaved={notSaved} />
        {open ? <StreamSources /> : null}
        <div className="ns-panel space-y-4 p-5 md:p-6">
          <div>
            <h3 className="ns-title">Import / Export</h3>
            <p className="text-sm text-[var(--ns-muted)]">Save your shelf to a file, or add titles from someone else&apos;s.</p>
          </div>
          {open ? <ShelfTransfer onShows={onShows} /> : null}
        </div>
        {recent.length > 0 ? <Recent launches={recent} /> : null}
        <Developer mock={store.policy.mockLaunch} savePolicy={savePolicy} notSaved={notSaved} />
      </div>
    </Drawer>
  )
}

/** The "Not saved" line for one setting, or null when it is saved. */
type NotSaved = (key: keyof PlaybackPolicy, describe?: (value: unknown) => string) => React.ReactNode

const onOff = (value: unknown) => (value ? "on" : "off")
const MODES = { "continue-then-hop": "Continue each show, then hop", "random-episode": "Fully random episodes" }
const AUDIO = { original: "Original language", dub: "English dub when there is one" }
const SKIP_INTROS = { off: "Off", button: "Show a skip prompt", auto: "Skip automatically" }
const named = (names: Record<string, string>) => (value: unknown) => names[String(value)] ?? String(value)

function options(names: Record<string, string>) {
  return Object.entries(names).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ))
}

function UnsavedNote(props: { value: string; onSave: () => void; onDiscard: () => void }) {
  const paused = usePaused()
  const link = "text-[var(--ns-link)] underline underline-offset-4 disabled:opacity-50"
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--ns-muted)]">
      <span className="break-words [overflow-wrap:anywhere]">Not saved: {props.value || "blank"}.</span>
      <button type="button" className={link} disabled={paused} onClick={props.onSave}>
        Save again
      </button>
      <button type="button" className={link} onClick={props.onDiscard}>
        Discard
      </button>
    </p>
  )
}

function Behavior({
  open,
  policy,
  savePolicy,
  notSaved,
}: {
  open: boolean
  policy: PlaybackPolicy
  savePolicy: SavePolicy
  notSaved: NotSaved
}) {
  const paused = usePaused()
  return (
    <div className="ns-panel space-y-5 p-5 md:p-6">
      <div>
        <h3 className="ns-title">Behavior</h3>
        <p className="text-sm text-[var(--ns-muted)]">
          How Nightscreen picks episodes and moves between shows. The next show loads while you watch, so hops stay
          quick.
        </p>
      </div>

      <PolicyField
        label="Episodes before hopping shows"
        value={policy.bingeCount}
        min={1}
        max={12}
        onSave={(bingeCount) => savePolicy({ bingeCount })}
      />
      {notSaved("bingeCount")}

      <PolicyField
        label="Extra minutes before moving on"
        value={policy.advanceBufferMinutes}
        min={0}
        max={30}
        onSave={(advanceBufferMinutes) => savePolicy({ advanceBufferMinutes })}
      />
      {notSaved("advanceBufferMinutes")}

      <div className="space-y-2">
        <Label htmlFor="mode">Episode picking</Label>
        <select
          id="mode"
          className="ns-select"
          value={policy.mode}
          disabled={paused}
          onChange={(e) => savePolicy({ mode: e.target.value as PlaybackPolicy["mode"] })}
        >
          {options(MODES)}
        </select>
        {notSaved("mode", named(MODES))}
      </div>

      <div className="space-y-2">
        <Label htmlFor="audio">Audio</Label>
        <select
          id="audio"
          className="ns-select"
          value={policy.audioPreference}
          disabled={paused}
          onChange={(e) =>
            savePolicy({ audioPreference: e.target.value as PlaybackPolicy["audioPreference"] })
          }
        >
          {options(AUDIO)}
        </select>
        {notSaved("audioPreference", named(AUDIO))}
      </div>

      <div className="space-y-2">
        <Label htmlFor="original-audio">Original audio language</Label>
        <Input
          id="original-audio"
          key={policy.originalAudio}
          defaultValue={policy.originalAudio}
          placeholder="Each file's default, or e.g. jpn,ja"
          onBlur={(e) => {
            const originalAudio = e.target.value
            if (originalAudio !== policy.originalAudio) savePolicy({ originalAudio })
          }}
        />
        {notSaved("originalAudio")}
      </div>

      <ToggleRow
        id="subtitles"
        label="Show subtitles"
        checked={policy.subtitles}
        onChange={(subtitles) => savePolicy({ subtitles })}
      />
      {notSaved("subtitles", onOff)}

      <div className="space-y-2">
        <Label htmlFor="sub-langs">Subtitle languages, in order</Label>
        <Input
          id="sub-langs"
          key={policy.subtitleLanguages}
          defaultValue={policy.subtitleLanguages}
          placeholder="eng,en"
          aria-describedby="sub-langs-hint"
          onBlur={(e) => {
            const subtitleLanguages = e.target.value
            if (subtitleLanguages !== policy.subtitleLanguages) savePolicy({ subtitleLanguages })
          }}
        />
        {notSaved("subtitleLanguages")}
        <p id="sub-langs-hint" className="text-xs text-[var(--ns-muted)]">
          Language codes such as eng, spa, por, fre or ger. Applies from the next episode.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="lineup-length">Lineup length</Label>
        <select
          id="lineup-length"
          className="ns-select"
          aria-describedby="lineup-length-help"
          value={lineupHoursOf((policy as { lineupHours?: unknown }).lineupHours)}
          disabled={paused}
          onChange={(e) => savePolicy({ lineupHours: Number(e.target.value) as LineupHours })}
        >
          <option value={2}>2 hours</option>
          <option value={3}>3 hours</option>
          <option value={4}>4 hours (default)</option>
          <option value={6}>6 hours</option>
        </select>
        <p id="lineup-length-help" className="text-xs text-[var(--ns-muted)]">
          How far ahead Nightscreen keeps your lineup planned.
        </p>
      </div>
      <TmdbKeyField />

      <ToggleRow
        id="up-next"
        label="Show “Up next” in mpv near the end"
        checked={policy.upNext}
        onChange={(upNext) => savePolicy({ upNext })}
      />
      {notSaved("upNext", onOff)}
      <div className="space-y-2">
        <Label htmlFor="skip-intros">Skip openings and endings</Label>
        <select
          id="skip-intros"
          className="ns-select"
          aria-describedby="skip-intros-hint"
          value={policy.skipIntros ?? "button"}
          disabled={paused}
          onChange={(e) =>
            savePolicy({ skipIntros: e.target.value as NonNullable<PlaybackPolicy["skipIntros"]> })
          }
        >
          {options(SKIP_INTROS)}
        </select>
        {notSaved("skipIntros", named(SKIP_INTROS))}
        <p id="skip-intros-hint" className="text-xs text-[var(--ns-muted)]">
          Uses AniSkip&apos;s community timestamps; auto can be wrong for some releases.
        </p>
      </div>
      <div className="space-y-1">
        <ToggleRow
          id="discord-presence"
          label="Show what's playing on Discord"
          checked={!!policy.discordPresence}
          onChange={(discordPresence) => savePolicy({ discordPresence })}
        />
        {notSaved("discordPresence", onOff)}
        <p className="text-xs text-[var(--ns-muted)]">Needs NIGHTSCREEN_DISCORD_CLIENT_ID; see README.</p>
      </div>
      <ToggleRow
        id="skip-specials"
        label="Skip specials (season 0)"
        checked={policy.skipSpecials}
        onChange={(skipSpecials) => savePolicy({ skipSpecials })}
      />
      {notSaved("skipSpecials", onOff)}
      <div className="space-y-1">
        <ToggleRow
          id="skip-filler"
          label="Skip filler episodes"
          checked={!!policy.skipFiller}
          onChange={(skipFiller) => savePolicy({ skipFiller })}
        />
        {notSaved("skipFiller", onOff)}
        <ToggleRow
          id="skip-recaps"
          label="Skip recap episodes"
          checked={!!policy.skipRecaps}
          onChange={(skipRecaps) => savePolicy({ skipRecaps })}
        />
        {notSaved("skipRecaps", onOff)}
        <p className="text-xs text-[var(--ns-muted)]">
          Uses MyAnimeList&apos;s episode list through Jikan. Unknown episodes still play.
        </p>
      </div>
      <ToggleRow
        id="stay-awake"
        label="Keep computer awake"
        checked={policy.stayAwake}
        onChange={(stayAwake) => savePolicy({ stayAwake })}
      />
      {notSaved("stayAwake", onOff)}
      {open ? <OpenOnField /> : null}
    </div>
  )
}

function Recent({ launches }: { launches: AppStore["runtime"]["recentLaunches"] }) {
  return (
    <div className="ns-panel space-y-4 p-5 md:p-6">
      <h3 className="ns-title">Recent</h3>
      <ul className="space-y-3">
        {launches.slice(0, 8).map((entry, idx) => (
          <li key={`${entry.at}-${idx}`} className="min-w-0 text-sm">
            <p className="break-words text-[var(--ns-ink)]">
              {entry.showName}
              <span className="text-[var(--ns-muted)]"> · {entry.episodeLabel}</span>
            </p>
            <p
              className={`break-words text-xs [overflow-wrap:anywhere] ${
                entry.ok ? "text-[var(--ns-muted)]" : "text-[var(--ns-warn)]"
              }`}
              suppressHydrationWarning
            >
              {entry.mock ? "Mock · " : ""}
              {entry.ok
                ? `Played ${formatTime(entry.at)}${entry.detail ? ` · ${entry.detail}` : ""}`
                : `Failed: ${entry.detail || "unknown error"}`}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Developer({ mock, savePolicy, notSaved }: { mock: boolean; savePolicy: SavePolicy; notSaved: NotSaved }) {
  return (
    <div className="ns-panel space-y-3 p-5 md:p-6">
      <h3 className="ns-title">Developer</h3>
      <ToggleRow
        id="mock-launch"
        label="Mock launches (no Stremio)"
        checked={mock}
        onChange={(mockLaunch) => savePolicy({ mockLaunch })}
      />
      {notSaved("mockLaunch", onOff)}
      <p className="text-xs text-[var(--ns-muted)]">
        Mock launches log each pick instead of opening it. From a terminal:{" "}
        <code className="font-mono text-[var(--ns-ink)]">anime</code> or{" "}
        <code className="font-mono text-[var(--ns-ink)]">anime --setup</code>. Then open{" "}
        <code className="font-mono text-[var(--ns-ink)]">localhost:3847</code>.
      </p>
    </div>
  )
}

/** A number setting that saves on blur or Enter, never on each keystroke. */
function PolicyField(props: {
  label: string
  value: number
  onSave: (value: number) => void
  min: number
  max: number
}) {
  const id = useId()
  const hintId = `${id}-hint`
  // null while not editing, so outside changes show straight away.
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)

  function commit() {
    if (draft == null) return
    const value = Number(draft)
    const ok = draft.trim() !== "" && Number.isInteger(value) && value >= props.min && value <= props.max
    setDraft(null)
    setInvalid(!ok && draft.trim() !== "")
    if (ok && value !== props.value) props.onSave(value)
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{props.label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={draft ?? String(props.value)}
        min={props.min}
        max={props.max}
        aria-describedby={hintId}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setDraft(e.target.value)
          setInvalid(false)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
          if (e.key === "Escape") {
            setDraft(null)
            setInvalid(false)
          }
        }}
      />
      <p id={hintId} className={`text-xs ${invalid ? "text-[var(--ns-warn)]" : "text-[var(--ns-muted)]"}`}>
        {invalid ? `Use a whole number from ${props.min} to ${props.max}. Kept ${props.value}.` : `${props.min} to ${props.max}.`}
      </p>
    </div>
  )
}

function formatTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}
