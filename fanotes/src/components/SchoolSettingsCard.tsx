import { useSyncExternalStore } from 'react'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import type { AppSettings } from '../types'

type Props = { settings: AppSettings, onChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void }

const Toggle = ({ on, label, onClick }: { on: boolean, label: string, onClick: () => void }) => (
  <div className="setting-control"><button type="button" className={`toggle ${on ? 'is-on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={onClick}><span /></button></div>
)

/** Notification settings for Kanti+ (a sub-page of Konto & Sync, which shows the title). Only while the account is linked with Kanti+. */
export function SchoolSettingsCard({ settings, onChange }: Props) {
  const { linked } = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  if (!linked) return null
  const master = settings.schoolNotify !== false
  const row = (key: 'schoolNotifyGrades' | 'schoolNotifyTimetable' | 'schoolNotifyExams' | 'schoolNotifyShowGrade', label: string, detail = '', defaultOn = true) => {
    const on = defaultOn ? settings[key] !== false : settings[key] === true
    return (
      <div className="setting-row" aria-disabled={!master}>
        <div className="setting-copy"><span>{label}</span>{detail && <small>{detail}</small>}</div>
        <Toggle on={on} label={label} onClick={() => onChange(key, !on)} />
      </div>
    )
  }
  return (
    <div id="settings-school" className="setting-card">
      <div className="setting-row">
        <div className="setting-copy"><span>Benachrichtigungen von Kanti+</span><small>FaNotes meldet Neues auf dem Desktop; der Stundenplan erscheint im Kalender.</small></div>
        <Toggle on={master} label="Benachrichtigungen von Kanti+" onClick={() => onChange('schoolNotify', !master)} />
      </div>
      {master && (
        <>
          {row('schoolNotifyGrades', 'Neue Noten')}
          {row('schoolNotifyTimetable', 'Stundenplanänderungen', 'Ausfall, Zimmerwechsel, Vertretung und Verschiebung in den nächsten zwei Wochen.')}
          {row('schoolNotifyExams', 'Prüfungen', 'Neue, verschobene oder abgesagte Prüfungen.')}
          {row('schoolNotifyShowGrade', 'Note im Text zeigen', 'Ein: der Wert steht auch auf dem gesperrten Bildschirm.', false)}
        </>
      )}
    </div>
  )
}
