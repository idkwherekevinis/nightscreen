import { clientStore } from "@/lib/client-store"
import { resumeIfScreenWoke } from "@/lib/screen"
import { readStore } from "@/lib/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  // Playback Screen off paused resumes once the screen is back, even if input at the desk woke it.
  await resumeIfScreenWoke().catch(() => undefined)
  // Without the play history, and with addon URLs redacted (they can hold debrid keys).
  return Response.json(clientStore(await readStore()))
}
