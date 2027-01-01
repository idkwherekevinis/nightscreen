import { apiFetch, readApiError } from "@/lib/api"
import type { Lineup } from "@/lib/lineup-contract"
import type {
  HostedStatus,
  PlaybackStatus,
  PlaybackTarget,
  StreamCommand,
  StreamProbeRequest,
  StreamProbeResponse,
  StreamReportRequest,
  TvRequest,
} from "@/lib/local-api-contract"
import { goToUnlockIfLocked } from "@/lib/locked"
import type { PlaybackState } from "@/lib/mpv-ipc"

export class Locked extends Error {}
export class Unreachable extends Error {}
export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | undefined,
  ) {
    super(message)
  }
}

export async function request(path: string, body?: unknown): Promise<unknown> {
  let res: Response
  try {
    res = await apiFetch(
      path,
      body === undefined
        ? { cache: "no-store" }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    )
  } catch {
    throw new Unreachable()
  }
  if (goToUnlockIfLocked(res)) throw new Locked()
  const data: unknown = await res.json().catch(() => null)
  if (res.ok) return data
  const error = readApiError(data)
  // A proxy in front of a server that is down answers with its own page.
  if (!error && [502, 503, 504].includes(res.status)) throw new Unreachable()
  const code = (data as { code?: unknown } | null)?.code
  throw new ApiFailure(error?.message ?? "Request failed", res.status, typeof code === "string" ? code : undefined)
}

export const watchApi = {
  status: () => request("/api/status") as Promise<HostedStatus>,
  playback: () => request("/api/playback") as Promise<PlaybackStatus>,
  player: () => request("/api/player") as Promise<{ playback: PlaybackState | null }>,
  setTarget: (target: PlaybackTarget, device?: string) =>
    request("/api/playback", { target, device }) as Promise<PlaybackStatus>,
  probe: (body: StreamProbeRequest) => request("/api/stream/probe", body) as Promise<StreamProbeResponse>,
  audio: (launchId: string, audioTrack: string) =>
    request("/api/stream/audio", { launchId, audioTrack }) as Promise<StreamProbeResponse>,
  report: (body: StreamReportRequest) => request("/api/stream/report", body),
  commands: (launchId: string, after: number) =>
    request(`/api/stream/commands?launchId=${encodeURIComponent(launchId)}&after=${after}`) as Promise<{
      commands: StreamCommand[]
    }>,
  tv: (body: TvRequest) => request("/api/tv", body),
  lineup: (channelId: string | null) =>
    request(`/api/lineup${channelId ? `?channel=${encodeURIComponent(channelId)}` : ""}`) as Promise<Lineup>,
}

/** For pagehide, when an ordinary request would be dropped. */
export function reportClosed(body: Extract<StreamReportRequest, { action: "closed" }>): void {
  const json = JSON.stringify(body)
  if (navigator.sendBeacon?.("/api/stream/report", new Blob([json], { type: "application/json" }))) return
  void fetch("/api/stream/report", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: json,
    keepalive: true,
  }).catch(() => undefined)
}
