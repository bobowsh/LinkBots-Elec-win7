// Build src/tray.ico — the tray icon — out of the application icon.
//
// The shell ships icons by copying src/ into resources\app (scripts/build.ps1), so the tray
// icon lives in src/ and needs no packaging change. The notification area only ever asks for
// 16, 24 and 32 pixel images, so those three are lifted out of assets/LinkBots.ico instead of
// carrying the 48–256 pixel frames around.
//
// Usage: node scripts/make-tray-icon.mjs   (writes src/tray.ico)
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const WANTED = [16, 24, 32]

const source = readFileSync(join(root, 'assets', 'LinkBots.ico'))

function readDirectory(buffer) {
  const reserved = buffer.readUInt16LE(0)
  const type = buffer.readUInt16LE(2)
  const count = buffer.readUInt16LE(4)
  if (reserved !== 0 || type !== 1 || count === 0) throw new Error('assets/LinkBots.ico is not an icon file')
  const entries = []
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 16
    const size = buffer[at] === 0 ? 256 : buffer[at]
    const height = buffer[at + 1] === 0 ? 256 : buffer[at + 1]
    const bytes = buffer.readUInt32LE(at + 8)
    const offset = buffer.readUInt32LE(at + 12)
    entries.push({ size, height, bytes, offset })
  }
  return entries
}

const entries = readDirectory(source)
const picked = WANTED.map((size) => {
  const entry = entries.find((candidate) => candidate.size === size && candidate.height === size)
  if (entry === undefined) throw new Error(`assets/LinkBots.ico has no ${size}x${size} frame`)
  return entry
})

const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(picked.length, 4)
const directory = Buffer.alloc(16 * picked.length)
const images = []
let offset = header.length + directory.length
picked.forEach((entry, index) => {
  const at = index * 16
  directory[at] = entry.size === 256 ? 0 : entry.size
  directory[at + 1] = entry.height === 256 ? 0 : entry.height
  directory[at + 2] = 0
  directory[at + 3] = 0
  directory.writeUInt16LE(1, at + 4)
  directory.writeUInt16LE(32, at + 6)
  directory.writeUInt32LE(entry.bytes, at + 8)
  directory.writeUInt32LE(offset, at + 12)
  images.push(source.subarray(entry.offset, entry.offset + entry.bytes))
  offset += entry.bytes
})

const out = join(root, 'src', 'tray.ico')
writeFileSync(out, Buffer.concat([header, directory, ...images]))
console.log(`make-tray-icon: ${out} (${picked.map((entry) => `${entry.size}x${entry.height}`).join(', ')})`)
