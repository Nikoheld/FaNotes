// Loaded into the app's main process by a check (`-r`): after a move the list of notes is only handed out once the file
// FANOTES_TEST_TREE_HELD is gone, like the list of a big vault or on a busy disk.
const fs = require('node:fs')
const { ipcMain } = require('electron')

const held = process.env.FANOTES_TEST_TREE_HELD
const handle = ipcMain.handle.bind(ipcMain)
if (held) ipcMain.handle = (channel, run) => handle(channel, async (...args) => {
  const out = await run(...args)
  if (/tree$/u.test(channel)) while (fs.existsSync(held)) await new Promise((resolve) => setTimeout(resolve, 20))
  return out
})
