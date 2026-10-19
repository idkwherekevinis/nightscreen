import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // Local control panel reads/writes a JSON store on each request.
  cacheComponents: false,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.metahub.space" },
      { protocol: "https", hostname: "episodes.metahub.space" },
      { protocol: "https", hostname: "m.media-amazon.com" },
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
