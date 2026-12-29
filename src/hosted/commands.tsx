import { Command, browserOs } from "@/components/install-guide"
import { SETUP_COMMANDS, type SetupOs } from "@/lib/setup-contract"
import { Disclosure } from "./screen"

const UNIX = "macOS and Linux (Arch / CachyOS)"
const WINDOWS = "Windows (PowerShell)"

/** The visitor's own system first. */
function ownFirst<T>(unix: T, windows: T): T[] {
  return browserOs() === "windows" ? [windows, unix] : [unix, windows]
}

/** The install commands. Part of the site, so they show with nothing running. */
export function InstallCommands() {
  return (
    <>
      <div className="space-y-3">
        {ownFirst(
          <Command
            key="unix"
            label={UNIX}
            command={SETUP_COMMANDS.macos.oneLiner}
            copyName="Copy macOS and Linux install command"
          />,
          <Command
            key="windows"
            label={WINDOWS}
            command={SETUP_COMMANDS.windows.oneLiner}
            copyName="Copy Windows install command"
          />,
        )}
      </div>
      <p className="text-sm text-[var(--ns-muted)]">
        Run the command in Terminal on macOS or Linux, or PowerShell on Windows. It also starts Nightscreen if it&apos;s
        already installed. macOS needs{" "}
        <a className="text-[var(--ns-link)] underline underline-offset-4" href="https://brew.sh">
          Homebrew
        </a>
        .
      </p>
      <Disclosure label="From a checkout">
        {ownFirst(
          <Command
            key="unix"
            label="macOS and Linux, in the project folder"
            command={SETUP_COMMANDS.macos.fromCheckout}
            copyName="Copy macOS and Linux checkout command"
          />,
          <Command
            key="windows"
            label="Windows, in the project folder"
            command={SETUP_COMMANDS.windows.fromCheckout}
            copyName="Copy Windows checkout command"
          />,
        )}
        <p className="text-xs text-[var(--ns-muted)]">
          Then open <code className="font-mono">localhost:3847</code>.
        </p>
      </Disclosure>
    </>
  )
}

const UNIX_STEPS = "git pull --ff-only && npm ci && npm run build"
const WINDOWS_STEPS =
  "if ($?) { git pull --ff-only; if ($LASTEXITCODE -eq 0) { npm ci; if ($LASTEXITCODE -eq 0) { npm run build } } }"

/** The update command, for the folder it is really in when that's known. */
export function updateCommand(os: SetupOs, installDir: string | null): string {
  if (os === "windows") {
    const folder = installDir ? `'${installDir.replaceAll("'", "''")}'` : '"$HOME\\code\\personal\\stremio-anime-tv"'
    return `cd ${folder}; ${WINDOWS_STEPS}`
  }
  const folder = installDir
    ? `'${installDir.replaceAll("'", `'\\''`)}'`
    : '"$HOME/code/personal/stremio-anime-tv"'
  return `cd ${folder} && ${UNIX_STEPS}`
}

export function UpdateCommands({ os, installDir }: { os: SetupOs; installDir: string | null }) {
  const windows = os === "windows"
  const other: SetupOs = windows ? "macos" : "windows"
  const block = (system: SetupOs, dir: string | null) => (
    <Command
      label={system === "windows" ? WINDOWS : UNIX}
      command={updateCommand(system, dir)}
      copyName={`Copy ${system === "windows" ? "Windows" : "macOS and Linux"} update command`}
    />
  )
  return (
    <>
      {block(os, installDir)}
      <p className="text-sm text-[var(--ns-muted)]">
        {os === "linux"
          ? "Then restart Nightscreen. If it runs as a service: systemctl --user restart nightscreen.service."
          : "Then restart Nightscreen."}
      </p>
      {installDir ? null : (
        <Disclosure label="Installed in a different folder">
          <p className="text-sm text-[var(--ns-muted)]">
            Replace the first folder in the command with your Nightscreen folder.
          </p>
        </Disclosure>
      )}
      <Disclosure label="Commands for other systems">{block(other, null)}</Disclosure>
    </>
  )
}
