import { cardVersionsFromFiles, type WhatsNewCard } from './whatsNew'

/** One loader per card file; Vite splits them into tiny chunks that load only when a card opens. */
const CARD_LOADERS = import.meta.glob<WhatsNewCard>('../../resources/whats-new/*.json', { import: 'default' })

/** Versions that have a card, newest first. */
export const WHATS_NEW_CARD_VERSIONS = cardVersionsFromFiles(Object.keys(CARD_LOADERS))

export const loadWhatsNewCard = (version: string): Promise<WhatsNewCard> | null =>
  Object.entries(CARD_LOADERS).find(([file]) => file.endsWith(`/${version}.json`))?.[1]() ?? null
