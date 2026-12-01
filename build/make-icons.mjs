// Generates every icon file from build/icon.svg: build/icon.png, build/icon.icns (via macOS iconutil),
// build/icon.ico and resources/icon.png (window icon).
// Needs `sharp` (not a project dependency): run with NODE_PATH pointing at a folder that has it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const sharp = require('sharp')
const root = process.cwd()
const svg = join(root, 'build/icon.svg')
const render = (size) => sharp(svg, { density: 72 }).resize(size, size).png().toBuffer()

// ---- png
writeFileSync(join(root, 'build/icon.png'), await render(1024))
writeFileSync(join(root, 'resources/icon.png'), await render(512))

// ---- .icns
const iconset = join(root, 'build/icon.iconset')
rmSync(iconset, { recursive: true, force: true })
mkdirSync(iconset)
const icnsFiles = [
  ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32], ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256], ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
]
for (const [name, size] of icnsFiles) writeFileSync(join(iconset, name), await render(size))
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'build/icon.icns')])
rmSync(iconset, { recursive: true, force: true })

// ---- .ico (PNG-compressed entries)
const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = await Promise.all(sizes.map(render))
const header = Buffer.alloc(6)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = 6 + 16 * sizes.length
const entries = sizes.map((size, index) => {
  const entry = Buffer.alloc(16)
  entry.writeUInt8(size === 256 ? 0 : size, 0)
  entry.writeUInt8(size === 256 ? 0 : size, 1)
  entry.writeUInt16LE(1, 4)
  entry.writeUInt16LE(32, 6)
  entry.writeUInt32LE(images[index].length, 8)
  entry.writeUInt32LE(offset, 12)
  offset += images[index].length
  return entry
})
writeFileSync(join(root, 'build/icon.ico'), Buffer.concat([header, ...entries, ...images]))
console.log('wrote build/icon.{png,icns,ico} and resources/icon.png')
