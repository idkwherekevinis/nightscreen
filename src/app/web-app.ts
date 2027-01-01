import type { Metadata, Viewport } from "next"

/** An app added to the home screen from any of these pages looks the same. */
export const appMetadata: Metadata = {
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Nightscreen" },
  // Next writes only mobile-web-app-capable, which iOS ignores for the status bar style.
  other: { "apple-mobile-web-app-capable": "yes" },
}

/** Pages pad themselves with env(safe-area-inset-*). */
export const appViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3ead6" },
    { media: "(prefers-color-scheme: dark)", color: "#15161f" },
  ],
}
