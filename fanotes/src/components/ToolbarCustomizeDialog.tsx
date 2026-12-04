import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, Copy, EyeOff, GripVertical, MoreHorizontal, PanelTop, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { DialogFrame } from './DialogFrame'
import { translateUiText, uiText } from '../i18n'
import { TOOLBAR_SURFACES, toolbarItemAllowed, toolbarSurface, type ToolbarPlacement, type ToolbarSurfaceId } from '../lib/toolbar/registry'
import {
  DEFAULT_PROFILE_ID, assignFolder, autoSubjectsEnabled, createProfile, deleteProfile, diffFromLayout, foldersOfProfile, moveLayoutItem, nudgeLayoutItem,
  profileDisplayName, profileForPath, renameProfile, resetProfile, resolveProfile, resolveSurface, setAutoSubjects, setProfileSurface, stateOf,
  type ActiveProfile, type ToolbarDoc,
} from '../lib/toolbar/profiles'
import { BUILTIN_PROFILES, builtinProfileInfo, isBuiltinProfileId } from '../lib/toolbar/subjects'
import './toolbarCustomize.css'

type Change = (edit: (doc: ToolbarDoc) => ToolbarDoc) => void

const profileOf = resolveProfile
const profileName = profileDisplayName
/** The user's own profiles; the built-in subject profiles (and their overrides) are listed separately. */
const namedProfiles = (doc: ToolbarDoc) => Object.entries(doc.profiles ?? {}).filter(([id]) => !isBuiltinProfileId(id)).sort(([, a], [, b]) => (a.name ?? '').localeCompare(b.name ?? '', 'de'))

const GROUPS: Array<{ place: ToolbarPlacement; title: string; empty: string; Icon: typeof PanelTop }> = [
  { place: 'bar', title: 'In der Leiste', empty: 'Nichts in der Leiste. Zieh Einträge hierher.', Icon: PanelTop },
  { place: 'more', title: 'Im Menü „Mehr“', empty: 'Nichts im Menü.', Icon: MoreHorizontal },
  { place: 'hidden', title: 'Ausgeblendet', empty: 'Nichts ausgeblendet. Tastenkürzel funktionieren trotzdem.', Icon: EyeOff },
]

/** Name field that creates a profile from the current layout. */
function NewProfileForm({ onCreate, onCancel, initial = '' }: { onCreate: (name: string) => void; onCancel: () => void; initial?: string }) {
  const [name, setName] = useState(initial)
  const id = useId()
  return (
    <form className="tbd-new" onSubmit={(event) => { event.preventDefault(); if (name.trim()) onCreate(name.trim()) }}>
      <label htmlFor={id}>Name des neuen Profils</label>
      <input id={id} autoFocus value={name} maxLength={60} placeholder="z. B. Mathe" onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel() } }} />
      <button type="submit" className="primary-button" disabled={!name.trim()}>Erstellen</button>
      <button type="button" className="secondary-button" onClick={onCancel}>Abbrechen</button>
    </form>
  )
}

function whereLabel(active: ActiveProfile, doc: ToolbarDoc) {
  const name = profileName(doc, active.id)
  if (active.source === 'auto') return uiText(`Automatisch: ${name}`, `Automatic: ${translateUiText(name)}`)
  return active.folder ? uiText(`${name} (Ordner ${active.folder})`, `${translateUiText(name)} (folder ${active.folder})`) : translateUiText(name)
}

type DialogProps = {
  doc: ToolbarDoc
  active: ActiveProfile
  activePath: string | null
  onChange: Change
  onClose: () => void
}

/** "Werkzeugleiste anpassen": the items of every note toolbar, per profile. Every edit is saved at once. */
export function ToolbarCustomizeDialog({ doc, active, activePath, onChange, onClose }: DialogProps) {
  const titleId = useId()
  const [editId, setEditId] = useState(active.id)
  const [surfaceId, setSurfaceId] = useState<ToolbarSurfaceId>('format')
  const [naming, setNaming] = useState<'new' | 'rename' | 'duplicate' | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [announce, setAnnounce] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<string | null>(null)

  const editing = profileOf(doc, editId) ?? (editId === DEFAULT_PROFILE_ID ? {} : undefined)
  const builtin = builtinProfileInfo(editId)
  const overridden = Boolean(builtin && doc.profiles?.[editId])
  const effectiveId = editing ? editId : DEFAULT_PROFILE_ID
  const surface = toolbarSurface(surfaceId)
  const diff = editing?.surfaces?.[surfaceId]
  const resolved = useMemo(() => resolveSurface(surfaceId, diff), [surfaceId, diff])
  const itemById = useMemo(() => new Map(surface.items.map((item) => [item.id, item])), [surface])
  const folders = foldersOfProfile(doc, effectiveId)

  // A profile deleted elsewhere (sync) while the dialog is open: back to the default.
  useEffect(() => { if (!editing) setEditId(DEFAULT_PROFILE_ID) }, [editing])

  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    const [id, control] = target.split(':')
    bodyRef.current?.querySelector<HTMLElement>(`[data-item="${id}"] [data-ctl="${control}"]:not(:disabled)`)?.focus()
    ?? bodyRef.current?.querySelector<HTMLElement>(`[data-item="${id}"] [data-ctl]:not(:disabled)`)?.focus()
  })

  const commit = useCallback((next: ReturnType<typeof stateOf>, focus?: string) => {
    if (focus) pendingFocus.current = focus
    onChange((current) => setProfileSurface(current, effectiveId, surfaceId, diffFromLayout(surfaceId, next, profileOf(current, effectiveId)?.surfaces?.[surfaceId])))
  }, [effectiveId, onChange, surfaceId])

  const place = (id: string, target: ToolbarPlacement, beforeId: string | null = null, control = target === 'bar' ? 'bar' : target === 'more' ? 'more' : 'hide', keepOrder = false) => {
    const state = stateOf(resolved)
    const next = moveLayoutItem(surfaceId, state, id, target, beforeId, keepOrder)
    if (next === state) return
    const item = itemById.get(id)
    setAnnounce(`${translateUiText(item?.label ?? id)}: ${translateUiText(GROUPS.find((group) => group.place === target)?.title ?? '')}`)
    commit(next, `${id}:${control}`)
  }
  const nudge = (id: string, direction: -1 | 1) => {
    const state = stateOf(resolved)
    const next = nudgeLayoutItem(state, id, direction)
    if (next !== state) commit(next, `${id}:${direction < 0 ? 'up' : 'down'}`)
  }

  const onRowKey = (event: KeyboardEvent, id: string) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    nudge(id, event.key === 'ArrowUp' ? -1 : 1)
  }

  const onDrop = (event: DragEvent, target: ToolbarPlacement, beforeId: string | null) => {
    event.preventDefault()
    event.stopPropagation()
    const id = event.dataTransfer.getData('text/plain') || dragging
    setDragging(null)
    setDropTarget(null)
    if (id) place(id, target, beforeId, 'grip')
  }

  const createFromCurrent = (name: string) => {
    const base = profileOf(doc, effectiveId)
    const made = createProfile(doc, name, base)
    onChange((current) => createProfile(current, name, profileOf(current, effectiveId), made.id).doc)
    setEditId(made.id)
    setNaming(null)
  }

  const removeProfile = () => {
    if (effectiveId === DEFAULT_PROFILE_ID) return
    const id = effectiveId
    // A built-in stays in the list: dropping its override restores the shipped layout.
    if (!isBuiltinProfileId(id)) setEditId(DEFAULT_PROFILE_ID)
    onChange((current) => deleteProfile(current, id))
  }

  const rowFor = (id: string, group: ToolbarPlacement) => {
    const item = itemById.get(id)
    if (!item) return null
    const allowed = toolbarItemAllowed(item)
    const members = resolved.order.filter((candidate) => resolved.placement[candidate] === group)
    const index = members.indexOf(id)
    const label = uiText(item.label, translateUiText(item.label))
    return (
      <li
        key={id}
        data-item={id}
        className={`tbd-row${dragging === id ? ' is-dragging' : ''}${dropTarget === id ? ' is-drop' : ''}`}
        draggable
        onDragStart={(event) => { event.dataTransfer.setData('text/plain', id); event.dataTransfer.effectAllowed = 'move'; setDragging(id) }}
        onDragEnd={() => { setDragging(null); setDropTarget(null) }}
        onDragOver={(event) => { if (dragging) { event.preventDefault(); event.stopPropagation(); setDropTarget(id) } }}
        onDrop={(event) => onDrop(event, group, id)}
        onKeyDown={(event) => onRowKey(event, id)}
      >
        <span className="tbd-grip" data-ctl="grip" tabIndex={-1} aria-hidden="true"><GripVertical size={14} /></span>
        <span className="tbd-label">{label}</span>
        <span className="tbd-ctls" role="group" aria-label={label}>
          <button type="button" data-ctl="up" className="tbd-icon" aria-label={uiText(`${label}: nach oben`, `${label}: move up`)} title="Nach oben (Alt+↑)" disabled={index <= 0} onClick={() => nudge(id, -1)}><ArrowUp size={13} /></button>
          <button type="button" data-ctl="down" className="tbd-icon" aria-label={uiText(`${label}: nach unten`, `${label}: move down`)} title="Nach unten (Alt+↓)" disabled={index < 0 || index >= members.length - 1} onClick={() => nudge(id, 1)}><ArrowDown size={13} /></button>
          <span className="tbd-where" role="radiogroup" aria-label={uiText(`${label}: Ort`, `${label}: place`)}>
            <button type="button" role="radio" data-ctl="bar" aria-checked={group === 'bar'} aria-label={uiText(`${label}: in die Leiste`, `${label}: show on the bar`)} title="In der Leiste" disabled={!allowed.includes('bar')} onClick={() => place(id, 'bar', null, undefined, true)}><PanelTop size={13} /></button>
            <button type="button" role="radio" data-ctl="more" aria-checked={group === 'more'} aria-label={uiText(`${label}: ins Menü`, `${label}: put in the menu`)} title="Im Menü „Mehr“" disabled={!allowed.includes('more')} onClick={() => place(id, 'more', null, undefined, true)}><MoreHorizontal size={13} /></button>
            <button type="button" role="radio" data-ctl="hide" aria-checked={group === 'hidden'} aria-label={uiText(`${label}: ausblenden`, `${label}: hide`)} title="Ausblenden" onClick={() => place(id, 'hidden', null, undefined, true)}><EyeOff size={13} /></button>
          </span>
        </span>
      </li>
    )
  }

  const surfaceHasChanges = builtin ? overridden : Boolean(diff && (diff.order || diff.hidden || diff.more || diff.bar))
  const activeText = uiText(`${activePath ? 'Aktiv für diese Notiz' : 'Aktiv'}: ${whereLabel(active, doc)}`, `${activePath ? 'Active for this note' : 'Active'}: ${whereLabel(active, doc)}`)

  return (
    <DialogFrame
      icon={<PanelTop size={18} />}
      eyebrow="Werkzeugleisten"
      title="Werkzeugleiste anpassen"
      titleId={titleId}
      onClose={onClose}
      size="lg"
      className="toolbar-dialog"
      subheader={(
        <div className="tbd-tabs" role="tablist" aria-label="Werkzeugleiste">
          {TOOLBAR_SURFACES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`${titleId}-tab-${entry.id}`}
              aria-selected={entry.id === surfaceId}
              aria-controls={`${titleId}-panel`}
              tabIndex={entry.id === surfaceId ? 0 : -1}
              className={entry.id === surfaceId ? 'is-active' : ''}
              onClick={() => setSurfaceId(entry.id)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
                event.preventDefault()
                const at = TOOLBAR_SURFACES.findIndex((candidate) => candidate.id === surfaceId)
                const next = TOOLBAR_SURFACES[(at + (event.key === 'ArrowRight' ? 1 : TOOLBAR_SURFACES.length - 1)) % TOOLBAR_SURFACES.length]
                setSurfaceId(next.id)
                window.requestAnimationFrame(() => document.getElementById(`${titleId}-tab-${next.id}`)?.focus())
              }}
            >{entry.label}</button>
          ))}
        </div>
      )}
      footer={(
        <>
          <button type="button" className="secondary-button" disabled={!surfaceHasChanges} onClick={() => onChange((current) => resetProfile(current, effectiveId, surfaceId))}><RotateCcw size={14} /> Diese Leiste zurücksetzen</button>
          <button type="button" className="secondary-button" onClick={() => onChange((current) => resetProfile(current, effectiveId))}>Alles zurücksetzen</button>
          <button type="button" className="primary-button" onClick={onClose}>Fertig</button>
        </>
      )}
    >
      <div className="tbd-profile">
        <div className="tbd-profile-row">
          <label htmlFor={`${titleId}-profile`}>Profil</label>
          <select id={`${titleId}-profile`} value={effectiveId} onChange={(event) => { setEditId(event.target.value); setNaming(null) }}>
            <option value={DEFAULT_PROFILE_ID}>Standard</option>
            <optgroup label={translateUiText('Fachprofile')}>
              {BUILTIN_PROFILES.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </optgroup>
            {namedProfiles(doc).length > 0 && (
              <optgroup label={translateUiText('Eigene Profile')}>
                {namedProfiles(doc).map(([id, profile]) => <option key={id} value={id} data-i18n-ignore="">{profile.name || id}</option>)}
              </optgroup>
            )}
          </select>
          <button type="button" className="secondary-button" onClick={() => setNaming(naming === 'new' ? null : 'new')}><Plus size={14} /> Neues Profil</button>
          {effectiveId !== DEFAULT_PROFILE_ID && <button type="button" className="secondary-button" onClick={() => setNaming('duplicate')}><Copy size={14} /> Duplizieren</button>}
          {effectiveId !== DEFAULT_PROFILE_ID && !builtin && (
            <>
              <button type="button" className="icon-button" aria-label="Profil umbenennen" title="Profil umbenennen" onClick={() => { setRenameDraft(profileName(doc, effectiveId)); setNaming(naming === 'rename' ? null : 'rename') }}><Pencil size={14} /></button>
              <button type="button" className="icon-button" aria-label="Profil löschen" title="Profil löschen: seine Ordner nutzen wieder das übergeordnete Profil" onClick={removeProfile}><Trash2 size={14} /></button>
            </>
          )}
          {builtin && overridden && <button type="button" className="secondary-button" title="Verwirft deine Änderungen an diesem Fachprofil" onClick={removeProfile}><RotateCcw size={14} /> Original wiederherstellen</button>}
        </div>
        {naming === 'new' && <NewProfileForm onCreate={createFromCurrent} onCancel={() => setNaming(null)} />}
        {naming === 'duplicate' && <NewProfileForm initial={uiText(`${profileName(doc, effectiveId)} (Kopie)`, `${translateUiText(profileName(doc, effectiveId))} (copy)`)} onCreate={createFromCurrent} onCancel={() => setNaming(null)} />}
        {naming === 'rename' && (
          <form className="tbd-new" onSubmit={(event) => { event.preventDefault(); onChange((current) => renameProfile(current, effectiveId, renameDraft)); setNaming(null) }}>
            <label htmlFor={`${titleId}-rename`}>Neuer Name</label>
            <input id={`${titleId}-rename`} autoFocus value={renameDraft} maxLength={60} onChange={(event) => setRenameDraft(event.target.value)} />
            <button type="submit" className="primary-button" disabled={!renameDraft.trim()}>Umbenennen</button>
            <button type="button" className="secondary-button" onClick={() => setNaming(null)}>Abbrechen</button>
          </form>
        )}
        <label className="tbd-auto">
          <input type="checkbox" checked={autoSubjectsEnabled(doc)} onChange={(event) => onChange((current) => setAutoSubjects(current, event.target.checked))} />
          <span>Fachprofile automatisch anwenden</span>
          <small>Ein Ordner auf oberster Ebene, der wie ein Fach heißt (Mathe, Deutsch, Bio …), nutzt dessen Fachprofil, solange du ihm kein anderes Profil zuweist.</small>
        </label>
        <p className="tbd-note" role="status">
          <span data-i18n-ignore="">{activeText}</span>
          {effectiveId === DEFAULT_PROFILE_ID
            ? <> · Das Standardprofil gilt überall, wo kein Ordner ein anderes Profil hat.</>
            : builtin
              ? <> · Fachprofil für Ordner wie <span data-i18n-ignore="">{builtin.subjects}</span>{folders.length ? <>; zugewiesen: <span data-i18n-ignore="">{folders.join(', ')}</span></> : null}. Änderungen speichern eine eigene Fassung davon.</>
              : folders.length
              ? <> · Gilt für: <span data-i18n-ignore="">{folders.join(', ')}</span> und alles darin.</>
              : <> · Noch keinem Ordner zugewiesen: Rechtsklick auf einen Ordner, „Werkzeugleiste für diesen Ordner …“.</>}
        </p>
      </div>
      <div className="tbd-body" ref={bodyRef} role="tabpanel" id={`${titleId}-panel`} aria-labelledby={`${titleId}-tab-${surfaceId}`}>
        <p className="tbd-hint">{surface.hint}. Tastenkürzel funktionieren auch für ausgeblendete Einträge.</p>
        {GROUPS.map((group) => {
          const ids = resolved.order.filter((id) => resolved.placement[id] === group.place)
          return (
            <section
              key={group.place}
              className={`tbd-group${dragging ? ' is-target' : ''}`}
              aria-label={group.title}
              onDragOver={(event) => { if (dragging) { event.preventDefault(); setDropTarget(`group:${group.place}`) } }}
              onDrop={(event) => onDrop(event, group.place, null)}
            >
              <h3><group.Icon size={13} aria-hidden="true" /> {group.title} <small>{ids.length}</small></h3>
              {ids.length ? <ul>{ids.map((id) => rowFor(id, group.place))}</ul> : <p className={`tbd-empty${dropTarget === `group:${group.place}` ? ' is-drop' : ''}`}>{group.empty}</p>}
            </section>
          )
        })}
      </div>
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
    </DialogFrame>
  )
}

type FolderDialogProps = {
  folder: string
  doc: ToolbarDoc
  active: ActiveProfile
  onChange: Change
  onClose: () => void
  onCustomize: () => void
}

/** "Werkzeugleiste für diesen Ordner …": pick a profile for a folder, create one from its current layout, or inherit. */
export function ToolbarFolderDialog({ folder, doc, onChange, onClose, onCustomize }: FolderDialogProps) {
  const titleId = useId()
  const [naming, setNaming] = useState(false)
  const own = doc.folders?.[folder]?.profile ?? null
  // What applies without an assignment on this very folder: an ancestor's, the subject profile, or the default.
  const inherited = profileForPath(assignFolder(doc, folder, null), folder, { includeSelf: true })
  const effective = profileForPath(doc, folder, { includeSelf: true })
  const reason = (entry: typeof inherited) => {
    const name = profileName(doc, entry.id)
    if (entry.source === 'auto') return uiText(`Automatisch: ${name}`, `Automatic: ${translateUiText(name)}`)
    if (entry.source === 'explicit') return uiText(`${name} (Ordner ${entry.folder})`, `${translateUiText(name)} (folder ${entry.folder})`)
    return translateUiText(name)
  }
  const options: Array<{ value: string; label: string; hint?: string }> = [
    { value: 'inherit', label: 'Automatisch oder vom übergeordneten Ordner', hint: uiText(`Zurzeit: ${reason(inherited)}`, `Currently: ${reason(inherited)}`) },
    { value: DEFAULT_PROFILE_ID, label: 'Standard', hint: 'Ignoriert Fachprofile und Profile übergeordneter Ordner' },
    ...BUILTIN_PROFILES.map((entry) => ({ value: entry.id, label: entry.name })),
    ...namedProfiles(doc).map(([id, profile]) => ({ value: id, label: profile.name || id })),
  ]
  const selected = own === null || !(own === DEFAULT_PROFILE_ID || resolveProfile(doc, own)) ? 'inherit' : own
  const choose = (value: string) => onChange((current) => assignFolder(current, folder, value === 'inherit' ? null : value))
  const create = (name: string) => {
    const made = createProfile(doc, name, effective.profile)
    onChange((current) => assignFolder(createProfile(current, name, profileForPath(current, folder, { includeSelf: true }).profile, made.id).doc, folder, made.id))
    setNaming(false)
  }
  return (
    <DialogFrame
      icon={<PanelTop size={18} />}
      eyebrow="Werkzeugleiste"
      title={<>Für Ordner <span data-i18n-ignore="">{folder}</span></>}
      titleId={titleId}
      onClose={onClose}
      size="md"
      className="toolbar-dialog toolbar-folder-dialog"
      footer={(
        <>
          <button type="button" className="secondary-button" onClick={onCustomize}>Profile bearbeiten …</button>
          <button type="button" className="primary-button" onClick={onClose}>Fertig</button>
        </>
      )}
    >
      <p className="tbd-note" role="status"><span data-i18n-ignore="">{uiText(`Gilt jetzt: ${reason(effective)}`, `Applies now: ${reason(effective)}`)}</span></p>
      <p className="dialog-frame__lede">Alle Notizen in diesem Ordner und seinen Unterordnern nutzen das gewählte Profil. Ein Unterordner mit eigenem Profil geht vor.</p>
      <div className="tbd-choices" role="radiogroup" aria-label="Profil für diesen Ordner">
        {options.map((option) => (
          <label key={option.value} className={selected === option.value ? 'is-selected' : ''}>
            <input type="radio" name={`${titleId}-profile`} checked={selected === option.value} onChange={() => choose(option.value)} />
            <span><strong data-i18n-ignore={option.value !== 'inherit' && option.value !== DEFAULT_PROFILE_ID && !isBuiltinProfileId(option.value) ? '' : undefined}>{option.label}</strong>{option.hint ? <small>{option.hint}</small> : null}</span>
          </label>
        ))}
      </div>
      {naming
        ? <NewProfileForm onCreate={create} onCancel={() => setNaming(false)} />
        : <button type="button" className="secondary-button tbd-create" onClick={() => setNaming(true)}><Plus size={14} /> Neues Profil aus dem aktuellen Layout …</button>}
    </DialogFrame>
  )
}

export default ToolbarCustomizeDialog
