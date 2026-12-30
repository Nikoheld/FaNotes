import { Download, LoaderCircle, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { readableError } from '../lib/fileErrors'
import type { FormulaRowModelState } from '../types'

const PROGRESS_MS = 500
/** Another window may install or remove the model too. */
const IDLE_MS = 2_000

/** Downloads and removes the optional model that reads the formula rows of a page conversion. */
export function FormulaRowModelCard() {
  const [state, setState] = useState<FormulaRowModelState | null>(null)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The download may have been started before the settings were opened.
  const loading = busy || state?.downloading === true

  useEffect(() => {
    let active = true
    const refresh = () => {
      window.fanotes.formulaRowModel?.({ action: 'state' }).then((next) => { if (active) setState(next) }).catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, loading ? PROGRESS_MS : IDLE_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [loading])

  const install = async () => {
    setBusy(true)
    setError(null)
    try {
      await window.fanotes.formulaRowModel?.({ action: 'install' })
    } catch (failure) {
      setError(readableError(failure, 'Das Formelmodell konnte nicht geladen werden.'))
    } finally {
      // The state is asked for again.
      setBusy(false)
    }
  }
  /** Also ends a running download. */
  const remove = async () => {
    setRemoving(true)
    setError(null)
    try {
      const next = await window.fanotes.formulaRowModel?.({ action: 'remove' })
      if (next) setState(next)
    } catch (failure) {
      setError(readableError(failure, 'Das Formelmodell konnte nicht entfernt werden.'))
    } finally {
      setRemoving(false)
    }
  }

  const share = state?.size ? Math.min(100, Math.floor((state.received / state.size) * 100)) : 0
  return (
    <>
      {removing || state?.removing ? (
        <button type="button" className="settings-inline-button" disabled>
          <LoaderCircle className="spin" size={15} />
          Wird entfernt …
        </button>
      ) : loading ? (
        <button type="button" className="settings-inline-button" onClick={() => void remove()}>
          <LoaderCircle className="spin" size={15} />
          <span>{share} %</span>
          <span>Abbrechen</span>
        </button>
      ) : state?.installed ? (
        <button type="button" className="settings-inline-button" onClick={() => void remove()}>
          <Trash2 size={15} />
          Modell entfernen
        </button>
      ) : (
        <button type="button" className="settings-inline-button" disabled={!state?.supported} onClick={() => void install()}>
          <Download size={15} />
          Modell laden (118 MB)
        </button>
      )}
      {error && <div className="settings-inline-error" role="alert">{error}</div>}
    </>
  )
}
