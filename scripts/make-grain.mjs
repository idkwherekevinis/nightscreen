// Draws the paper-grain tiles in public/. Run: node scripts/make-grain.mjs
// Deterministic: a seeded generator picks each speck, so reruns write the same
// bytes. Each tile is a 2-bit indexed PNG: clear, plus three strengths of one
// colour (warm ink on paper, cool bone on the dark base).
import { deflateSync } from "node:zlib"
import { writeFileSync } from "node:fs"

const SIZE = 128
const TILES = [
  { file: "public/grain-light.png", rgb: [92, 70, 38], alphas: [14, 28, 46] },
  { file: "public/grain-dark.png", rgb: [242, 238, 230], alphas: [9, 17, 28] },
]

function crc32(buf) {
  let c = ~0
  for (const byte of buf) {
    c ^= byte
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function tile({ rgb, alphas }) {
  const rand = seeded(1948)
  const rowBytes = SIZE / 4
  const raw = Buffer.alloc((rowBytes + 1) * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const r = rand()
      // Mostly clear paper, with fine specks of three strengths.
      const level = r < 0.82 ? 0 : r < 0.93 ? 1 : r < 0.985 ? 2 : 3
      raw[y * (rowBytes + 1) + 1 + (x >> 2)] |= level << (6 - 2 * (x & 3))
    }
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(SIZE, 0)
  head.writeUInt32BE(SIZE, 4)
  head.set([2, 3, 0, 0, 0], 8)
  const palette = Buffer.concat([rgb, rgb, rgb, rgb].map((c) => Buffer.from(c)))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("PLTE", palette),
    chunk("tRNS", Buffer.from([0, ...alphas])),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

for (const t of TILES) {
  const png = tile(t)
  writeFileSync(t.file, png)
  console.log(`${t.file} ${png.length} bytes`)
}
