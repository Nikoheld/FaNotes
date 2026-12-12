// Loaded into the Electron main process with `electron -r scripts/electron-test-stub.cjs` by the desktop
// flow checks only. It stands in for the native dialogs: the open/save dialogs answer with the paths in the
// JSON file named by FANOTES_TEST_DIALOGS ({ open: [paths], save: path }). Downloads started by the
// renderer are captured by playwright-core (page 'download' event), so nothing is stubbed for them.
// With FANOTES_TEST_EXTERNAL=<file> web addresses are written to that file instead of opening a browser.
const fs = require('node:fs')
const { dialog, shell } = require('electron')

if (process.env.FANOTES_TEST_EXTERNAL) {
  shell.openExternal = async (url) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `${url}\n`) }
  // Files handed to another program or shown in the file manager: `open <path>` and `show <path>`.
  shell.openPath = async (target) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `open ${target}\n`); return '' }
  shell.showItemInFolder = (target) => { fs.appendFileSync(process.env.FANOTES_TEST_EXTERNAL, `show ${target}\n`) }
}

const answers = () => {
  try { return JSON.parse(fs.readFileSync(process.env.FANOTES_TEST_DIALOGS, 'utf8')) } catch { return {} }
}
dialog.showOpenDialog = async () => {
  const open = answers().open
  return open?.length ? { canceled: false, filePaths: open } : { canceled: true, filePaths: [] }
}
dialog.showSaveDialog = async () => {
  const save = answers().save
  return save ? { canceled: false, filePath: save } : { canceled: true }
}
// Message boxes are only answered when the answers file has a `message` list (responses in order); every question
// asked is appended to `<FANOTES_TEST_DIALOGS>.messages`. Without the list the real dialog stays in place.
const showMessageBox = dialog.showMessageBox.bind(dialog)
dialog.showMessageBox = async (...args) => {
  const options = args.find((value) => value && typeof value === 'object' && 'message' in value) ?? {}
  const queue = answers().message
  if (!Array.isArray(queue) || !process.env.FANOTES_TEST_DIALOGS) return showMessageBox(...args)
  const log = `${process.env.FANOTES_TEST_DIALOGS}.messages`
  let asked = 0
  try { asked = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length } catch { /* first question */ }
  fs.appendFileSync(log, `${JSON.stringify({ title: options.title, message: options.message, detail: options.detail })}\n`)
  return { response: Number(queue[asked] ?? options.cancelId ?? 0), checkboxChecked: false }
}
