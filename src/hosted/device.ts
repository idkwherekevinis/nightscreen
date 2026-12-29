type Device = Pick<Navigator, "userAgent" | "maxTouchPoints"> & { userAgentData?: { mobile?: boolean } }

/** Phones and tablets have no Nightscreen of their own to look for. */
export function isPhoneOrTablet(device: Device): boolean {
  if (device.userAgentData?.mobile) return true
  if (/Android|iPhone|iPad|iPod|Windows Phone|Mobile/i.test(device.userAgent)) return true
  // An iPad asking for desktop sites calls itself a Mac, but Macs have no touch screen.
  return /Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1
}
