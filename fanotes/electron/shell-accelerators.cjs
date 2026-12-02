'use strict'

// The default Electron menu is hidden, but its accelerators still fire. The zoom roles bypass the persisted UI zoom
// and, in a packaged build, reload / force-reload / dev-tools would drop unsaved typing (Ctrl+R is also "align right"
// for Word users) or expose the inspector. They are disabled; every other accelerator stays as it was.
const ZOOM_ROLES = /^(?:resetzoom|zoomin|zoomout)$/iu
const PACKAGED_ONLY_ROLES = /^(?:reload|forcereload|toggledevtools)$/iu

function disableUnsafeAccelerators(items, { packaged = true } = {}) {
  let disabled = 0
  for (const item of items ?? []) {
    if (item.submenu) disabled += disableUnsafeAccelerators(item.submenu.items, { packaged })
    const role = item.role || ''
    if (ZOOM_ROLES.test(role) || (packaged && PACKAGED_ONLY_ROLES.test(role))) {
      item.enabled = false
      disabled += 1
    }
  }
  return disabled
}

module.exports = { disableUnsafeAccelerators }
