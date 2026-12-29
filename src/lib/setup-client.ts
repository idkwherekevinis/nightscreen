import { apiErrorMessage, apiFetch, readApiError } from "./api"
import {
  SETUP_COMMANDS,
  SETUP_TOKEN_HEADER,
  type ActionResponse,
  type AutostartRequest,
  type AutostartResponse,
  type PairingTokenResponse,
  type SetupStatus,
  type TailscaleInstallResponse,
} from "./setup-contract"

export class SetupAuthError extends Error {
  constructor(message = "Nightscreen PIN required to unlock setup.") {
    super(message)
    this.name = "SetupAuthError"
  }
}

export type SetupAction = "stremio/start" | "stremio/restart" | "stremio/stop" | "update"

export function setupClient(hostname: string) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
  const base = local ? "/api/setup" : "http://localhost:3847/api/setup"

  async function request<T extends object>(path: string, init: RequestInit): Promise<T> {
    const response = await apiFetch(`${base}/${path}`, { cache: "no-store", redirect: "error", ...init })
    if (response.status === 401) {
      const body = await response.json().catch(() => null)
      throw new SetupAuthError(apiErrorMessage(body, "") || undefined)
    }
    const body: T = await response.json()
    const error = readApiError(body)
    if (error) {
      // To the hosted site, a failed action comes with its log in details.
      const { details } = error
      if (details && typeof details === "object" && "log" in details) return details as T
      throw new Error(error.message)
    }
    const failedAction = "log" in body && "state" in body && body.state === "error"
    if (!response.ok && !failedAction) {
      throw new Error(`Setup request failed (${response.status}).`)
    }
    return body
  }

  function post<T extends object>(path: string, token: string) {
    return request<T>(path, { method: "POST", headers: { [SETUP_TOKEN_HEADER]: token } })
  }

  return {
    async status(signal: AbortSignal) {
      const data = await request<SetupStatus>("status", { signal })
      if (
        !Object.hasOwn(SETUP_COMMANDS, data.os) ||
        !data.stremio ||
        !data.autostart ||
        typeof data.tailscale?.state !== "string"
      ) {
        throw new Error("Unexpected setup status.")
      }
      return data
    },
    async token(signal: AbortSignal) {
      if (!local) return null
      const result = await request<PairingTokenResponse>("token", { signal })
      return result.token || null
    },
    autostart: (body: AutostartRequest, token: string) =>
      request<AutostartResponse>("autostart", {
        method: "PUT",
        headers: { [SETUP_TOKEN_HEADER]: token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    tailscale: (token: string) => post<TailscaleInstallResponse>("tailscale/install", token),
    action: (path: SetupAction, token: string) => post<ActionResponse>(path, token),
  }
}
