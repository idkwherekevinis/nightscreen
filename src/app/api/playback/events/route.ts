import { onPlaybackStatus, playbackStatusPayload } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Status push so dashboards and other watch pages learn of a handover within about a second. */
export const GET = hostedRoute(async (request) => {
  const encoder = new TextEncoder()
  let stop = () => undefined
  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: ReturnType<typeof playbackStatusPayload>) => {
        controller.enqueue(encoder.encode(`event: playback\ndata: ${JSON.stringify(payload)}\n\n`))
      }
      send(playbackStatusPayload())
      const off = onPlaybackStatus(send)
      const ping = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"))
        } catch {
          stop()
        }
      }, 15_000)
      stop = () => {
        off()
        clearInterval(ping)
      }
      request.signal.addEventListener("abort", () => {
        stop()
        try {
          controller.close()
        } catch {
          // Already closed.
        }
      })
    },
    cancel() {
      stop()
    },
  })
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    },
  })
})
