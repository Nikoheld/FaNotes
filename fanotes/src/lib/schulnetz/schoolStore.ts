// The app-wide view of the Kanti+ link: whether the signed-in account is linked, and the cached schedule.
// A tiny external store, so the calendar, the settings card and the App read the same state without prop chains.
import type { SchoolSnapshot, SchoolSyncInfo } from './types'

export type SchoolStoreState = { linked: boolean, snapshot: SchoolSnapshot | null, info?: SchoolSyncInfo }

let state: SchoolStoreState = { linked: false, snapshot: null }
const listeners = new Set<() => void>()

export const schoolStore = {
  getState: () => state,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  set: (next: SchoolStoreState) => {
    const sameInfo = next.info?.status === state.info?.status && next.info?.serverAt === state.info?.serverAt && next.info?.serverError === state.info?.serverError
    if (next.linked === state.linked && next.snapshot === state.snapshot && sameInfo) return
    state = next
    for (const listener of [...listeners]) listener()
  },
}
