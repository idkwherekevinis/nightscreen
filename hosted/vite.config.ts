/**
 * Builds nightscreen.wherekevin.is: the local dashboard's own components as
 * static files. Not a Next export, because Next puts inline scripts in its
 * pages and the site allows none (script-src 'self').
 */
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, type Plugin } from "vite"
import manifest from "../src/app/manifest"
import { THEME_SCRIPT } from "../src/lib/theme"

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/** Files Next makes from src/app for the local site. */
function appFiles(): Plugin {
  const files: Record<string, () => string | Buffer> = {
    "theme.js": () => THEME_SCRIPT,
    "manifest.webmanifest": () => JSON.stringify(manifest()),
    "favicon.ico": () => fs.readFileSync(from("../src/app/favicon.ico")),
  }
  return {
    name: "nightscreen-app-files",
    generateBundle() {
      for (const [fileName, source] of Object.entries(files)) this.emitFile({ type: "asset", fileName, source: source() })
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files[req.url?.slice(1) ?? ""]
        if (!file) return next()
        if (req.url === "/theme.js") res.setHeader("Content-Type", "text/javascript")
        res.end(file())
      })
    },
  }
}

export default defineConfig({
  root: from("."),
  publicDir: from("../public"),
  plugins: [tailwindcss(), appFiles()],
  resolve: {
    alias: [
      { find: "next/image", replacement: from("../src/hosted/shims/image.tsx") },
      { find: "next/link", replacement: from("../src/hosted/shims/link.tsx") },
      { find: "next/dynamic", replacement: from("../src/hosted/shims/dynamic.tsx") },
      { find: /^@\//, replacement: from("../src/") },
    ],
  },
  // The local API accepts a development page from this port only.
  server: { port: 3000, strictPort: true },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      // One script: a part loaded later can be gone after a deploy.
      output: { inlineDynamicImports: true },
      onwarn(warning, warn) {
        // "use client" means nothing outside Next.
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning)
      },
    },
  },
})
