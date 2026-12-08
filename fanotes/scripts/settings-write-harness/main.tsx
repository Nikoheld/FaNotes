// Test-only page: the real SettingsModal on a desktop platform with a slow model download. Used by check-settings-write-browser.mjs.
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { SettingsModal } from '../../src/components/SettingsModal'
import { defaultSettingsForPlatform } from '../../src/defaults'
import type { AppSettings } from '../../src/types'

const w = window as unknown as { fanotes?: Record<string, unknown>; __settings: AppSettings; __finishInstall: () => void }
const modelState = { installed: false, supported: true, homepage: 'https://example.invalid/model' }
w.fanotes = {
  platform: 'linux',
  getEnhancedMathRecognitionState: async () => modelState,
  installEnhancedMathRecognitionModel: () => new Promise((resolve) => { w.__finishInstall = () => resolve({ ...modelState, installed: true }) }),
  openExternal: async () => undefined,
}
const noop = () => undefined
const asyncNoop = async () => undefined

function Host() {
  const [settings, setSettings] = useState<AppSettings>(() => defaultSettingsForPlatform('linux'))
  const latest = useRef(settings)
  latest.current = settings
  w.__settings = settings
  return (
    <SettingsModal
      platform="linux"
      settings={settings}
      vaultPath="/vault"
      initialSection="drawing"
      initialTarget="settings-enhanced-math"
      updateState={{ status: 'idle', supported: false, currentVersion: '1.0.0', latestVersion: null, publishedAt: null, releaseNotes: [], downloadedBytes: 0, totalBytes: 0, progress: 0, error: null }}
      onChange={(next) => setSettings(next)}
      onClose={noop}
      onSelectVault={noop}
      onCheckUpdate={asyncNoop}
      onDownloadUpdate={asyncNoop}
      onInstallUpdate={asyncNoop}
      onResetSettings={noop}
      onResetAppData={asyncNoop}
    />
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>)
