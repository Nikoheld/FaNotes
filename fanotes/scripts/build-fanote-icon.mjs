// Generates build/fanote.ico (the document icon of .fanote files on Windows) from build/icon.png: a white page with a
// folded corner and the app icon on it. Needs ImageMagick (`magick` or `convert`); the result is committed.
// Run: node scripts/build-fanote-icon.mjs
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-icon-'))
const page = path.join(scratch, 'page.png')
const tool = spawnSync('magick', ['-version']).status === 0 ? ['magick'] : ['convert']
const run = (args) => {
  const result = spawnSync(tool[0], args, { stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`ImageMagick failed: ${args.slice(0, 3).join(' ')}`)
}
try {
  // 512x512 canvas: page 40..448 x 16..496 with the top-right corner cut for the fold.
  run([
    '-size', '512x512', 'xc:none',
    '-fill', '#FFFFFF', '-stroke', '#B8BEC6', '-strokewidth', '8',
    '-draw', 'polygon 56,24 340,24 456,140 456,488 56,488',
    '-fill', '#E4E8ED', '-draw', 'polygon 340,24 340,140 456,140',
    '(', path.join(root, 'build', 'icon.png'), '-resize', '288x288', ')', '-gravity', 'center', '-geometry', '+0+36', '-composite',
    page,
  ])
  run([page, '-define', 'icon:auto-resize=256,128,64,48,32,24,16', path.join(root, 'build', 'fanote.ico')])
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
