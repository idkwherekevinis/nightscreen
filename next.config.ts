import path from "node:path"
import type { NextConfig } from "next"

const desktop = process.env.NIGHTSCREEN_STANDALONE === "1"

/**
 * No other site may frame the panel (clickjacking a Start or Delete button).
 * Only frame-ancestors goes in the CSP: a script policy could break Next's
 * inline bootstrap scripts.
 */
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
]

const nextConfig: NextConfig = {
  // The desktop app ships a self-contained server (npm run desktop:prepare).
  ...(desktop ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  // Old desktop build output must not be traced into a new server bundle.
  // scripts/ and data/ are read from NIGHTSCREEN_APP_ROOT or the working
  // folder at runtime (lib/paths.ts), so they don't depend on tracing.
  outputFileTracingExcludes: { "*": ["dist-desktop/**"] },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }]
  },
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
      "**/jassub/dist/worker/worker.js": {
        loaders: [path.join(__dirname, "scripts/jassub-loader.cjs")],
      },
    },
  },
}

export default nextConfig
