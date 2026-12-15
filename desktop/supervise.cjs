// When the desktop app starts its server again. A crash earns a restart after
// a growing pause, until too many pile up; a deliberate rebind (the Wi-Fi
// setting changed) is not a crash and never counts toward that limit.

/**
 * @param {{
 *   relaunch: () => Promise<boolean>,
 *   giveUp: (code: number) => void,
 *   quitting: () => boolean,
 *   sleep: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   limit: number,
 *   windowMs: number,
 * }} deps relaunch starts the server and says whether it came up.
 */
function createSupervisor({ relaunch, giveUp, quitting, sleep, now = Date.now, limit, windowMs }) {
  /** @type {number[]} */
  let crashes = []

  /**
   * Start a crashed server again, waiting 1, 2, then 4 s. Give up after
   * `limit` crashes in `windowMs`.
   * @param {number} code
   */
  async function recover(code) {
    const t = now()
    crashes = crashes.filter((c) => t - c < windowMs)
    if (crashes.length >= limit) {
      giveUp(code)
      return
    }
    crashes.push(t)
    await sleep(1000 * 2 ** (crashes.length - 1))
    if (quitting()) return
    if (!(await relaunch()) && !quitting()) await recover(code)
  }

  /** The Wi-Fi setting changed: start the server again at once, on the new address. */
  async function rebind() {
    if (quitting()) return
    // A server that won't start is a failure like any other.
    if (!(await relaunch()) && !quitting()) await recover(0)
  }

  return { recover, rebind }
}

module.exports = { createSupervisor }
