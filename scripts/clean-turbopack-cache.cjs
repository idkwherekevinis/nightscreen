// A failed production build can cache a missing @tailwindcss/turbopack resolve.
// The next `npm run build` keeps failing until this cache is removed, even after
// npm ci installs the package. Safe to drop: next start does not read it.
const fs = require("fs")
const path = require("path")

fs.rmSync(path.join(__dirname, "..", ".next", "cache", "turbopack"), {
  recursive: true,
  force: true,
})
