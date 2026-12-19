/**
 * The app's own fonts as data URLs. A picture made from the page's markup cannot load files, and without its fonts the
 * text in it would wrap differently from the text on screen. Each file is read once, when a picture first needs it.
 */

type FontFile = { family: string; weight: number; style?: 'italic'; load: () => Promise<{ default: string }> }

const FILES: readonly FontFile[] = [
  { family: 'Inter', weight: 400, load: () => import('@fontsource/inter/files/inter-latin-400-normal.woff2?inline') },
  { family: 'Inter', weight: 500, load: () => import('@fontsource/inter/files/inter-latin-500-normal.woff2?inline') },
  { family: 'Inter', weight: 600, load: () => import('@fontsource/inter/files/inter-latin-600-normal.woff2?inline') },
  { family: 'DM Sans', weight: 400, load: () => import('@fontsource/dm-sans/files/dm-sans-latin-400-normal.woff2?inline') },
  { family: 'DM Sans', weight: 600, load: () => import('@fontsource/dm-sans/files/dm-sans-latin-600-normal.woff2?inline') },
  { family: 'JetBrains Mono', weight: 400, load: () => import('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?inline') },
  { family: 'JetBrains Mono', weight: 600, load: () => import('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2?inline') },
  { family: 'KaTeX_AMS', weight: 400, load: () => import('katex/dist/fonts/KaTeX_AMS-Regular.woff2?inline') },
  { family: 'KaTeX_Caligraphic', weight: 700, load: () => import('katex/dist/fonts/KaTeX_Caligraphic-Bold.woff2?inline') },
  { family: 'KaTeX_Caligraphic', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2?inline') },
  { family: 'KaTeX_Fraktur', weight: 700, load: () => import('katex/dist/fonts/KaTeX_Fraktur-Bold.woff2?inline') },
  { family: 'KaTeX_Fraktur', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Fraktur-Regular.woff2?inline') },
  { family: 'KaTeX_Main', weight: 700, load: () => import('katex/dist/fonts/KaTeX_Main-Bold.woff2?inline') },
  { family: 'KaTeX_Main', weight: 700, style: 'italic', load: () => import('katex/dist/fonts/KaTeX_Main-BoldItalic.woff2?inline') },
  { family: 'KaTeX_Main', weight: 400, style: 'italic', load: () => import('katex/dist/fonts/KaTeX_Main-Italic.woff2?inline') },
  { family: 'KaTeX_Main', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Main-Regular.woff2?inline') },
  { family: 'KaTeX_Math', weight: 700, style: 'italic', load: () => import('katex/dist/fonts/KaTeX_Math-BoldItalic.woff2?inline') },
  { family: 'KaTeX_Math', weight: 400, style: 'italic', load: () => import('katex/dist/fonts/KaTeX_Math-Italic.woff2?inline') },
  { family: 'KaTeX_SansSerif', weight: 700, load: () => import('katex/dist/fonts/KaTeX_SansSerif-Bold.woff2?inline') },
  { family: 'KaTeX_SansSerif', weight: 400, style: 'italic', load: () => import('katex/dist/fonts/KaTeX_SansSerif-Italic.woff2?inline') },
  { family: 'KaTeX_SansSerif', weight: 400, load: () => import('katex/dist/fonts/KaTeX_SansSerif-Regular.woff2?inline') },
  { family: 'KaTeX_Script', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Script-Regular.woff2?inline') },
  { family: 'KaTeX_Size1', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Size1-Regular.woff2?inline') },
  { family: 'KaTeX_Size2', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Size2-Regular.woff2?inline') },
  { family: 'KaTeX_Size3', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Size3-Regular.woff2?inline') },
  { family: 'KaTeX_Size4', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Size4-Regular.woff2?inline') },
  { family: 'KaTeX_Typewriter', weight: 400, load: () => import('katex/dist/fonts/KaTeX_Typewriter-Regular.woff2?inline') },
]

/** `@font-face` rules for every app font named in `families` (computed `font-family` values). */
export const fontFaceCss = async (families: Iterable<string>): Promise<string> => {
  const names = new Set<string>()
  for (const value of families) for (const name of value.split(',')) names.add(name.trim().replace(/^["']|["']$/gu, ''))
  const rules = await Promise.all(FILES.filter((file) => names.has(file.family)).map(async (file) => {
    const { default: url } = await file.load()
    return `@font-face{font-family:"${file.family}";font-weight:${file.weight};font-style:${file.style ?? 'normal'};src:url(${url}) format("woff2")}`
  }))
  return rules.join('')
}
