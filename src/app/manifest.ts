import type { MetadataRoute } from "next"

/** Lets phones add the remote to the home screen as its own app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Nightscreen",
    short_name: "Nightscreen",
    description: "Remote for your Nightscreen anime TV",
    start_url: "/remote",
    display: "standalone",
    background_color: "#0a1412",
    theme_color: "#0a1412",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/favicon.ico", sizes: "48x48", type: "image/x-icon" },
    ],
  }
}
