import { useEffect, useMemo, useState } from 'react'
import { addDays, weekMonday } from '../lib/agenda'
import { demoOccupancy } from '../lib/demo'
import { dateLabel } from '../lib/i18n'
import {
  afternoonWindow, AREA_NUMBERED, AREA_OTHER, defaultFreeRoomsDay, findFreeRooms, lessonSlots, nextSlot, nowWindow, readOccupancy, roomFacets,
  slotWindow, type FreeLessonRef, type FreeRoom, type RoomOccupancy,
} from '../lib/freeRooms'
import { useKanti } from '../state'
import { Banner, Button, Card, Empty, Icon } from '../components/ui'
import { useClock } from './common'

type Preset = 'now' | 'next' | 'afternoon' | 'custom'
const MIN_CHOICES = [0, 30, 45, 90, 180]
const STORE = 'kanti-web:free-rooms'

interface Saved { favourites: string[]; hidden: string[] }

const loadSaved = (): Saved => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORE) || '{}') as Partial<Saved>
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 500) : [])
    return { favourites: list(parsed.favourites), hidden: list(parsed.hidden) }
  } catch { return { favourites: [], hidden: [] } }
}
const store = (value: Saved) => { try { window.localStorage.setItem(STORE, JSON.stringify(value)) } catch { /* kept in memory only */ } }

const toggle = <T,>(list: T[], item: T): T[] => (list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item])

const lessonText = (lesson: FreeLessonRef | null) => (lesson ? [lesson.subject, lesson.classes.join(', ')].filter(Boolean).join(' · ') + ` (${lesson.start}–${lesson.end})` : '')

/** "Free rooms": which rooms have no lesson in a window of the school day. Everything is computed on this device. */
export const FreeRoomsPanel = ({ connectionId, onOpenRoom }: { connectionId: string; onOpenRoom: (room: string) => void }) => {
  const { t, api, demo, data, language } = useKanti()
  const clock = useClock()
  const [occupancy, setOccupancy] = useState<RoomOccupancy | null>(null)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState<Saved>(loadSaved)
  const today = new Date(`${clock.today}T12:00:00Z`)
  const weekday = ((today.getUTCDay() + 6) % 7) + 1
  const [day, setDay] = useState(defaultFreeRoomsDay(weekday))
  const [preset, setPreset] = useState<Preset>('now')
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [areas, setAreas] = useState<string[]>([])
  const [floors, setFloors] = useState<number[]>([])
  const [types, setTypes] = useState<string[]>([])
  const [minMinutes, setMinMinutes] = useState(0)
  const [search, setSearch] = useState('')
  const [onlyFavourites, setOnlyFavourites] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)

  useEffect(() => {
    if (demo) { setOccupancy(demoOccupancy()); return undefined }
    if (!connectionId) return undefined
    let live = true
    setFailed(false)
    api.timetableRooms(connectionId).then((value) => { if (live) { const read = readOccupancy(value); setOccupancy(read); setFailed(!read) } }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [api, connectionId, demo])

  const update = (next: Saved) => { setSaved(next); store(next) }
  const slots = useMemo(() => (occupancy ? lessonSlots(occupancy) : []), [occupancy])
  const facets = useMemo(() => (occupancy ? roomFacets(occupancy) : { areas: [], floors: [], types: [] }), [occupancy])
  const schoolDay = weekday <= 5
  const isToday = schoolDay && day === weekday

  // The window: a preset (live with the clock) or the chosen lesson range.
  const window_ = useMemo((): [string, string] | null => {
    if (preset === 'now') return schoolDay ? nowWindow(clock.minutes) : null
    if (preset === 'next') { const slot = nextSlot(slots, isToday ? clock.minutes : -1); return slot ? [slot.start, slot.end] : null }
    if (preset === 'afternoon') return afternoonWindow(slots)
    return slotWindow(slots, range[0], range[1])
  }, [preset, schoolDay, isToday, clock.minutes, slots, range])

  // The date of the chosen weekday: this week, or next week from Saturday on.
  const date = addDays(weekMonday(clock.today) , (weekday > 5 ? 7 : 0) + day - 1)
  const result = useMemo(() => {
    if (!occupancy || !window_) return null
    return findFreeRooms(occupancy, {
      day, from: window_[0], to: window_[1], date, vacations: data.snapshot?.vacations || [], absences: data.snapshot?.teacherAbsences || null,
    }, { areas, floors, types, minMinutes, search, favourites: saved.favourites, onlyFavourites, hidden: showHidden ? [] : saved.hidden })
  }, [occupancy, window_, day, date, data.snapshot, areas, floors, types, minMinutes, search, saved, onlyFavourites, showHidden])

  const areaName = (area: string) => (area === AREA_NUMBERED ? t.freeAreaNumbered : area === AREA_OTHER ? t.freeAreaOther : area)
  const chip = (label: string, active: boolean, onClick: () => void, key = label) => (
    <button type="button" key={key} className={`free-chip${active ? ' active' : ''}`} aria-pressed={active} onClick={onClick}>{label}</button>
  )
  const pickSlot = (index: number) => {
    setPreset('custom')
    // First tap sets the lesson, a tap on a neighbouring one widens the range, a tap inside narrows it.
    setRange(([a, b]) => (preset !== 'custom' ? [index, index] : index < a ? [index, b] : index > b ? [a, index] : [index, index]))
  }
  const choosePreset = (next: Preset) => {
    setPreset(next)
    if ((next === 'now' || next === 'next') && schoolDay) setDay(weekday)
  }
  const row = (room: FreeRoom, kind: 'free' | 'partial' | 'likely') => {
    const name = room.meta.room
    const favourite = saved.favourites.includes(name)
    const hidden = saved.hidden.includes(name)
    return (
      <li key={`${kind}:${name}`} className="free-room">
        <button type="button" className={`free-star${favourite ? ' active' : ''}`} aria-pressed={favourite} aria-label={favourite ? t.freeUnfavourite : t.freeFavourite}
          onClick={() => update({ ...saved, favourites: toggle(saved.favourites, name) })}>★</button>
        <button type="button" className="free-room-main" onClick={() => onOpenRoom(name)} aria-label={`${name}: ${t.freeOpenRoom}`}>
          <strong>{name}</strong>
          <span className="free-until tabular">{room.wholeDay ? t.freeWholeDay : kind === 'partial' ? t.freeFromUntil(room.from, room.until) : t.freeUntil(room.until)}</span>
          <small className="muted">
            {[room.before ? t.freeBefore(lessonText(room.before)) : '', room.after ? t.freeAfter(lessonText(room.after)) : '', room.guess ? t.freeLikelyLesson(lessonText(room.guess)) : ''].filter(Boolean).join(' · ')}
          </small>
        </button>
        <button type="button" className="free-hide" aria-label={hidden ? t.freeRestore : t.freeHide} title={hidden ? t.freeRestore : t.freeHide}
          onClick={() => update({ ...saved, hidden: toggle(saved.hidden, name) })}><Icon name={hidden ? 'eye' : 'close'} size={16} /></button>
      </li>
    )
  }
  const group = (title: string, rooms: FreeRoom[] | undefined, kind: 'free' | 'partial' | 'likely', note = '') => (rooms && rooms.length ? (
    <Card className="free-group" key={kind}>
      <h3>{title} <span className="muted">({rooms.length})</span></h3>
      {note ? <p className="muted small">{note}</p> : null}
      <ul className="free-list">{rooms.map((room) => row(room, kind))}</ul>
    </Card>
  ) : null)

  if (failed) return <Banner tone="warning" icon="warning">{t.freeLoadFailed}</Banner>
  if (!occupancy) return <div className="loading"><span className="spinner" /></div>
  const nothing = result && !result.holiday && !result.free.length && !result.partial.length && !result.likely.length
  const filtered = areas.length + floors.length + types.length > 0 || minMinutes > 0 || search.trim() !== '' || onlyFavourites
  return (
    <div className="free-rooms">
      <Card className="tt-picker free-controls">
        <div className="free-row" role="group" aria-label={t.freeDay}>
          {t.freeDayNames.map((name, index) => chip(name, day === index + 1, () => setDay(index + 1), name))}
        </div>
        <div className="free-row">
          {([['now', t.freeNow], ['next', t.freeNext], ['afternoon', t.freeAfternoon], ['custom', t.freeCustom]] as const).map(([key, label]) => chip(label, preset === key, () => choosePreset(key), key))}
        </div>
        <div className="free-row" role="group" aria-label={t.freeSlots}>
          {slots.map((slot, index) => chip(slot.start, preset === 'custom' && index >= range[0] && index <= range[1], () => pickSlot(index), `${slot.start}-${slot.end}`))}
        </div>
        <div className="free-row">
          <span className="muted small">{dateLabel(date, language)}{window_ ? ` · ${t.freeWindow(window_[0], window_[1])}` : ''}</span>
          <Button tone="outline" onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen}>{t.freeFilters}{filtered ? ' •' : ''}</Button>
        </div>
        {filtersOpen ? (
          <div className="free-filters">
            <input type="search" className="free-search" value={search} placeholder={t.freeSearch} aria-label={t.freeSearch} onChange={(event) => setSearch(event.target.value)} />
            {facets.areas.length > 1 ? <div className="free-row"><span className="tt-picker-label">{t.freeBuilding}</span>{facets.areas.map((area) => chip(areaName(area), areas.includes(area), () => setAreas(toggle(areas, area)), area))}</div> : null}
            {facets.floors.length > 1 ? <div className="free-row"><span className="tt-picker-label">{t.freeFloor}</span>{facets.floors.map((floor) => chip(t.freeFloorName(floor), floors.includes(floor), () => setFloors(toggle(floors, floor)), String(floor)))}</div> : null}
            {facets.types.length > 1 ? <div className="free-row"><span className="tt-picker-label">{t.freeType}</span>{facets.types.map((type) => chip(t.freeTypes[type] || type, types.includes(type), () => setTypes(toggle(types, type)), type))}</div> : null}
            <div className="free-row"><span className="tt-picker-label">{t.freeMinDuration}</span>{MIN_CHOICES.map((value) => chip(value ? t.freeMinutes(value) : t.freeAnyDuration, minMinutes === value, () => setMinMinutes(value), String(value)))}</div>
            <div className="free-row">
              {chip(t.freeOnlyFavourites, onlyFavourites, () => setOnlyFavourites(!onlyFavourites), 'fav')}
              {saved.hidden.length ? chip(t.freeHiddenRooms(saved.hidden.length), showHidden, () => setShowHidden(!showHidden), 'hidden') : null}
            </div>
          </div>
        ) : null}
        {occupancy.uploadedAt ? <p className="muted small tt-picker-source">{t.freeAsOf(occupancy.semester, dateLabel(occupancy.uploadedAt.slice(0, 10), language))}</p> : null}
      </Card>
      {result?.holiday ? <Banner icon="info">{t.freeHoliday(result.holiday)}</Banner> : null}
      {!window_ ? <Empty icon="info">{t.freeNoSchoolNow}</Empty> : null}
      {result ? <>
        {group(t.freeGroupFree, result.free, 'free')}
        {group(t.freeGroupPartial, result.partial, 'partial')}
        {group(t.freeGroupLikely, result.likely, 'likely', t.freeLikelyNote)}
        {nothing ? <Empty icon="info">{filtered ? t.freeNoneAtAll : t.freeNone}</Empty> : null}
      </> : null}
    </div>
  )
}

