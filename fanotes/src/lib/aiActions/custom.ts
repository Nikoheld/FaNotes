/** Actions the user saved with their own prompt. Kept in local storage, validated on every read. */

import type { AiActionDef, AiActionKind } from './actions'

export type CustomAiAction = { id: string; title: string; prompt: string; kind: Extract<AiActionKind, 'edit' | 'answer' | 'insert'> }

export const CUSTOM_ACTIONS_KEY = 'fanotes.ai.customActions.v1'
const MAX_ACTIONS = 30
const MAX_TITLE = 60
const MAX_PROMPT = 4_000

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

const KINDS = new Set(['edit', 'answer', 'insert'])

const sanitize = (value: unknown): CustomAiAction | null => {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const title = typeof item.title === 'string' ? item.title.replace(/\s+/gu, ' ').trim().slice(0, MAX_TITLE) : ''
  const prompt = typeof item.prompt === 'string' ? item.prompt.replace(/\u0000/gu, '').trim().slice(0, MAX_PROMPT) : ''
  const kind = typeof item.kind === 'string' && KINDS.has(item.kind) ? item.kind as CustomAiAction['kind'] : 'edit'
  const id = typeof item.id === 'string' && /^custom:[\w-]{1,40}$/u.test(item.id) ? item.id : ''
  if (!title || !prompt || !id) return null
  return { id, title, prompt, kind }
}

export const loadCustomActions = (storage: StorageLike | null = defaultStorage()): CustomAiAction[] => {
  if (!storage) return []
  try {
    const raw = storage.getItem(CUSTOM_ACTIONS_KEY)
    const parsed = raw ? JSON.parse(raw) as unknown : []
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const list: CustomAiAction[] = []
    for (const entry of parsed) {
      const action = sanitize(entry)
      if (action && !seen.has(action.id)) { seen.add(action.id); list.push(action) }
    }
    return list.slice(0, MAX_ACTIONS)
  } catch { return [] }
}

export const saveCustomActions = (actions: readonly CustomAiAction[], storage: StorageLike | null = defaultStorage()): boolean => {
  if (!storage) return false
  try { storage.setItem(CUSTOM_ACTIONS_KEY, JSON.stringify(actions.slice(0, MAX_ACTIONS))); return true } catch { return false }
}

const defaultStorage = (): StorageLike | null => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }

const newId = () => `custom:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** Adds or updates an action; returns the new list, or null when title or prompt are empty. */
export const upsertCustomAction = (actions: readonly CustomAiAction[], draft: { id?: string; title: string; prompt: string; kind: CustomAiAction['kind'] }): CustomAiAction[] | null => {
  const next = sanitize({ ...draft, id: draft.id && /^custom:[\w-]{1,40}$/u.test(draft.id) ? draft.id : newId() })
  if (!next) return null
  const exists = actions.some((action) => action.id === next.id)
  const list = exists ? actions.map((action) => action.id === next.id ? next : action) : [...actions, next]
  return list.slice(0, MAX_ACTIONS)
}

export const removeCustomAction = (actions: readonly CustomAiAction[], id: string): CustomAiAction[] => actions.filter((action) => action.id !== id)

export const customToDef = (action: CustomAiAction): AiActionDef => ({
  id: action.id,
  group: 'custom',
  kind: action.kind,
  icon: 'custom',
  title: [action.title, action.title],
  hint: [action.prompt.slice(0, 90), action.prompt.slice(0, 90)],
  sources: ['note', 'pdf', 'ink'],
  temperature: action.kind === 'edit' ? 0.3 : 0.4,
  task: `Follow the user's instruction exactly:\n${action.prompt}`,
})
