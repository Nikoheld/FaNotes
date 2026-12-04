/** Position and width of a worksheet picture, from its alt text `fanotes-sheet x=… w=…` (null: not a sheet). */
export const parseSheetAlt = (alt: string | undefined): { x: number; width: number } | null => {
  const match = /^fanotes-sheet(?: x=([0-9.]+) w=([0-9.]+))?$/u.exec(alt ?? '')
  if (!match) return null
  if (match[1] === undefined) return { x: 0, width: 1 }
  const width = Math.min(1, Math.max(0.05, Number(match[2]) || 1))
  return { x: Math.min(1 - width, Math.max(0, Number(match[1]) || 0)), width }
}
