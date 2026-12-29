/**
 * Shared contract for the local setup API (/api/setup/*).
 * The frontend imports these types; see docs/SETUP.md for the endpoints.
 */

export type SetupOs = "macos" | "linux" | "windows"

export type TailscaleState =
  | "not_installed"
  | "installed"
  | "needs_privilege"
  | "needs_login"
  | "logged_in"
  | "error"

export interface SetupStatus {
  os: SetupOs
  stremio: { running: boolean; url: string; cors: boolean }
  autostart: { enabled: boolean; supported: boolean }
  tailscale: {
    installed: boolean
    loggedIn: boolean
    state: TailscaleState
    hostname?: string
    url?: string
  }
}

export interface AutostartRequest {
  enabled: boolean
}

export interface AutostartResponse {
  autostart: { enabled: boolean; supported: boolean }
}

export interface TailscaleInstallResponse {
  state: "installed" | "needs_privilege" | "needs_login" | "logged_in" | "error"
  nextStep: string
  authUrl?: string
}

export type ActionState = "ok" | "running" | "error"

export interface ActionResponse {
  state: ActionState
  log: string
}

export interface SetupCommands {
  macos: { oneLiner: string; fromCheckout: string }
  linux: { oneLiner: string; fromCheckout: string }
  windows: { oneLiner: string; fromCheckout: string }
}

export interface PairingTokenResponse {
  token: string
}

export interface SetupError {
  error: { code: string; message: string }
}

/** Header carrying the pairing token on mutating /api/setup/* calls. */
export const SETUP_TOKEN_HEADER = "x-nightscreen-setup-token"

export function stopCommand(os: SetupOs): string {
  return {
    linux: "systemctl --user stop nightscreen.service",
    macos: "launchctl bootout gui/$(id -u)/is.wherekevin.nightscreen",
    windows: "Stop-Process -Id (Get-NetTCPConnection -LocalPort 3847 -State Listen).OwningProcess -Force",
  }[os]
}

export const SETUP_COMMANDS: SetupCommands = {
  macos: {
    oneLiner: "curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash",
    fromCheckout: "bash scripts/setup.sh",
  },
  linux: {
    oneLiner: "curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash",
    fromCheckout: "bash scripts/setup.sh",
  },
  windows: {
    oneLiner: "irm https://nightscreen.wherekevin.is/setup.ps1 | iex",
    fromCheckout: "powershell -ExecutionPolicy Bypass -File scripts\\setup.ps1",
  },
}
