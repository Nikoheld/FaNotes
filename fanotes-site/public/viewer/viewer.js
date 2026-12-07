// Page script of the note viewer: file picker and drag and drop. The viewer itself (viewer-core.js, built from the
// app's own code) loads on the first file. Nothing here or there sends the file anywhere.
(() => {
  'use strict'

  const fileInput = document.querySelector('#file')
  const zone = document.querySelector('[data-zone]')
  const errorBox = document.querySelector('[data-error]')
  let core = null

  const fail = (message) => {
    if (!errorBox) return
    errorBox.textContent = window.fanotesTranslate ? window.fanotesTranslate(message) : message
    errorBox.hidden = false
  }

  const openFile = async (file) => {
    if (!file) return
    document.body.dataset.viewerState = 'loading'
    try {
      core ||= await import('./viewer-core.js?v=20261207.2')
    } catch {
      fail('Der Viewer konnte nicht geladen werden.')
      document.body.dataset.viewerState = 'error'
      return
    }
    await core.openViewerFile(file)
  }

  for (const button of document.querySelectorAll('[data-open]')) button.addEventListener('click', () => fileInput?.click())
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    void openFile(file)
  })

  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files')
  document.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    zone?.classList.add('is-over')
    document.body.classList.add('is-dragging')
  })
  document.addEventListener('dragleave', (event) => {
    if (event.relatedTarget) return
    zone?.classList.remove('is-over')
    document.body.classList.remove('is-dragging')
  })
  document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    zone?.classList.remove('is-over')
    document.body.classList.remove('is-dragging')
    void openFile(event.dataTransfer.files[0])
  })

  // An installed web app can be the default handler of .fanote files (File Handling API): open what it was launched with.
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      const handle = params.files?.[0]
      if (handle) void openFile(await handle.getFile())
    })
  }
})()
