import { Bell } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import type { AppSettings } from '../types'

type Props = { settings: AppSettings, onChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void }

const Toggle = ({ on, label, onClick }: { on: boolean, label: string, onClick: () => void }) => (
  <div className="setting-control"><button type="button" className={`toggle ${on ? 'is-on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={onClick}><span /></button></div>
)

/** Notification settings for Kanti+. Only shown while the FaNotes account is linked with Kanti+. */
export function SchoolSettingsCard({ settings, onChange }: Props) {
  const { linked } = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  if (!linked) return null
  const master = settings.schoolNotify !== false
  const row = (key: 'schoolNotifyGrades' | 'schoolNotifyTimetable' | 'schoolNotifyExams' | 'schoolNotifyShowGrade', label: string, detail: string, defaultOn = true) => {
    const on = defaultOn ? settings[key] !== false : settings[key] === true
    return (
      <div className="setting-row" aria-disabled={!master}>
        <div className="setting-copy"><span>{label}</span><small>{detail}</small></div>
        <Toggle on={on} label={label} onClick={() => onChange(key, !on)} />
      </div>
    )
  }
  return (
    <div id="settings-school" className="setting-card">
      <div className="setting-card-title"><Bell size={16} /><span>Kanti+ Benachrichtigungen</span></div>
      <div className="setting-row">
        <div className="setting-copy"><span>Benachrichtigungen von Kanti+</span><small>Dein FaNotes-Konto ist mit Kanti+ verknüpft. FaNotes meldet Neues auf dem Desktop; der Stundenplan erscheint im Kalender.</small></div>
        <Toggle on={master} label="Benachrichtigungen von Kanti+" onClick={() => onChange('schoolNotify', !master)} />
      </div>
      {master && (
        <>
          {row('schoolNotifyGrades', 'Neue Noten', 'Meldet eine neue oder geänderte Note.')}
          {row('schoolNotifyTimetable', 'Stundenplanänderungen', 'Ausfall, Zimmerwechsel, Vertretung und Verschiebung in den nächsten zwei Wochen.')}
          {row('schoolNotifyExams', 'Prüfungen', 'Neue, verschobene oder abgesagte Prüfungen.')}
          {row('schoolNotifyShowGrade', 'Note im Text zeigen', 'Aus: „Neue Note in Mathe“, ohne den Wert. Ein: der Wert steht auch auf dem gesperrten Bildschirm.', false)}
        </>
      )}
    </div>
  )
}
