// The other side of hold-note-write.cjs: `const held = holdNoteWrite(profile)` before the app is started, then
// `held.arm('X.famd', 'gap')`, `await held.reached()`, `held.release()`.
import fs from 'node:fs'
import path from 'node:path'
import { root, until } from './desktop-flow.mjs'

export const holdNoteWrite = (profile) => {
  const directory = path.join(profile.temporary, 'hold-write')
  fs.mkdirSync(directory, { recursive: true })
  process.env.FANOTES_TEST_HOLD_WRITE = directory
  const hook = `--require=${path.join(root, 'scripts', 'lib', 'hold-note-write.cjs')}`
  if (!(process.env.NODE_OPTIONS ?? '').includes(hook)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${hook}`.trim()
  const at = (name) => path.join(directory, name)
  return {
    arm(file, where) {
      for (const name of ['held', 'release']) fs.rmSync(at(name), { force: true })
      fs.writeFileSync(at('arm.new'), JSON.stringify({ file, at: where }))
      fs.renameSync(at('arm.new'), at('arm.json'))
    },
    reached: (timeout = 15_000) => until(() => fs.existsSync(at('held')), 'the write of the app is held', timeout, 5),
    release: () => fs.writeFileSync(at('release'), ''),
  }
}
