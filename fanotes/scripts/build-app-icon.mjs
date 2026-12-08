// Renders the desktop app icon from its single source, build/icon.svg (slate gradient background, light mark):
//   build/icon.png, build/icons/<n>x<n>.png (Linux), build/icon.ico (Windows), packaging/fanotes.svg and
//   public/fanotes-app.svg (copies of the SVG). Then run `node scripts/build-fanote-icon.mjs` for the .fanote document icon.
// Needs sharp (SVG -> PNG) and ImageMagick (PNGs -> ICO). Run: node scripts/build-app-icon.mjs
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(path.join(root, 'build', 'icon.svg'))
// Below 32 px the soft white highlight only muddies the edges, so the small sizes get the plain slate gradient.
const svgFlat = Buffer.from(svg.toString('utf8').replace(/<rect[^>]*fill="url\(#h\)"\/>/u, ''))
const render = (size) => sharp(size < 32 ? svgFlat : svg, { density: Math.ceil(72 * size / 72 * 4) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()

mkdirSync(path.join(root, 'build', 'icons'), { recursive: true })
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) writeFileSync(path.join(root, 'build', 'icons', `${size}x${size}.png`), await render(size))
copyFileSync(path.join(root, 'build', 'icons', '512x512.png'), path.join(root, 'build', 'icon.png'))
copyFileSync(path.join(root, 'build', 'icon.svg'), path.join(root, 'packaging', 'fanotes.svg'))
copyFileSync(path.join(root, 'build', 'icon.svg'), path.join(root, 'public', 'fanotes-app.svg'))

const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'app-icon-'))
try {
  const sizes = [256, 128, 64, 48, 40, 32, 24, 20, 16]
  const files = []
  for (const size of sizes) { const file = path.join(scratch, `${size}.png`); writeFileSync(file, await render(size)); files.push(file) }
  const tool = spawnSync('magick', ['-version']).status === 0 ? 'magick' : 'convert'
  const result = spawnSync(tool, [...files, path.join(root, 'build', 'icon.ico')], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error('ImageMagick failed to write icon.ico')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
