import type { NextConfig } from "next"

const desktop = process.env.NIGHTSCREEN_STANDALONE === "1"

const nextConfig: NextConfig = {
  // The desktop app ships a self-contained server (npm run desktop:prepare).
  ...(desktop ? { output: "standalone" as const } : {}),
  experimental: {
    agentUpgrade: "security",
  },
  // Local control panel reads/writes a JSON store on each request.
  cacheComponents: false,
  // Browser opens http://127.0.0.1:3847 — without this, HMR/WS is blocked and
  // client interactivity (toggles, fetches) can look dead.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  images: {
    // The desktop app loads posters straight from their sites; resizing them
    // locally would mean shipping sharp (about 45 MB) for no real gain.
    unoptimized: desktop,
    remotePatterns: [
      { protocol: "https", hostname: "images.metahub.space" },
      { protocol: "https", hostname: "episodes.metahub.space" },
      { protocol: "https", hostname: "m.media-amazon.com" },
      { protocol: "https", hostname: "s4.anilist.co" },
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
}

export default nextConfig
