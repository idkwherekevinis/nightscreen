import { useEffect } from "react"
import { Dashboard } from "@/components/dashboard"
import { Remote } from "@/components/remote"
import { SessionContext } from "@/components/session"
import { banner } from "./banner"
import type { Connection, ConnectionController } from "./connection"
import { PairScreen } from "./pair-screen"
import { HOSTED_HOST } from "./screen"
import {
  BlockedScreen,
  DeniedScreen,
  DisconnectedScreen,
  LookingScreen,
  OfflineScreen,
  PromptScreen,
  PhoneScreen,
  ReloadScreen,
  UpdateScreen,
  forgetReload,
} from "./screens"
import { useStore } from "./store"

export function App({ connection, page }: { connection: ConnectionController; page: "dashboard" | "remote" }) {
  const state = useStore(connection.store)
  const writes = useStore(connection.writes.store)
  const { initial, view, link } = state

  useEffect(() => {
    if (view === "dashboard" && link === "ok") forgetReload()
  }, [view, link])

  return (
    <>
      {view === "dashboard" ? null : <Screen state={state} connection={connection} />}
      {/* Stays mounted behind the other screens, so nothing typed is lost. */}
      {initial ? (
        <div className={view === "dashboard" ? "contents" : "hidden"}>
          <SessionContext
            value={{
              paused: view !== "dashboard" || (link !== "ok" && link !== "restored"),
              epoch: state.epoch,
              address: HOSTED_HOST,
              banner:
                banner(state, writes, connection) ??
                (state.forgetful ? <Forgetful /> : null),
              updateNightscreen: () => connection.runUpdate(),
            }}
          >
            {page === "remote" ? (
              <Remote initial={initial} />
            ) : (
              <Dashboard initial={initial} remoteUrls={initial.remoteUrls} lockTabs={view === "dashboard"} />
            )}
          </SessionContext>
        </div>
      ) : null}
    </>
  )
}

function Forgetful() {
  return (
    <p role="status" className="mt-4 text-sm text-[var(--ns-muted)]">
      Your browser won&apos;t remember this connection. You&apos;ll need to connect again next time.
    </p>
  )
}

function Screen({ state, connection }: { state: Connection; connection: ConnectionController }) {
  switch (state.view) {
    case "phone":
      return <PhoneScreen />
    case "looking":
      return <LookingScreen prompting={state.prompting} />
    case "prompt":
      return <PromptScreen />
    case "denied":
      return <DeniedScreen />
    case "offline":
      return <OfflineScreen state={state} connection={connection} />
    case "pair":
    case "pair-again":
      return state.found ? (
        <PairScreen key={state.found.base} state={state} base={state.found.base} connection={connection} />
      ) : null
    case "update":
      return <UpdateScreen state={state} connection={connection} />
    case "reload":
      return <ReloadScreen state={state} />
    case "blocked":
    case "browser-help":
      return <BlockedScreen key={state.view} state={state} connection={connection} />
    case "disconnected":
      return <DisconnectedScreen />
    case "dashboard":
      return null
  }
}
