/**
 * What the dashboard hero offers while nothing is on air: one primary action
 * and one line under the channel name. Setup problems come first, because a
 * Start button that can't play anything contradicts them.
 */
export type StandbyCta = "finish-setup" | "add-titles" | "start"

export type Standby = { cta: StandbyCta; line: string; warn: boolean }

export function standby(input: {
  setupFailures: number
  shelfSize: number
  enabledCount: number
  channelName: string | null
}): Standby {
  const { setupFailures, shelfSize, enabledCount, channelName } = input
  if (setupFailures > 0) {
    const things = setupFailures === 1 ? "1 thing needs" : `${setupFailures} things need`
    return { cta: "finish-setup", line: `${things} fixing before anything can play`, warn: true }
  }
  if (shelfSize === 0) return { cta: "add-titles", line: "Your shelf is empty", warn: false }
  if (enabledCount === 0) {
    const line = channelName ? `Nothing in ${channelName} is turned on` : "No titles are turned on"
    return { cta: "start", line, warn: false }
  }
  return {
    cta: "start",
    line: `${enabledCount} ${enabledCount === 1 ? "title" : "titles"} · Ready to play`,
    warn: false,
  }
}
