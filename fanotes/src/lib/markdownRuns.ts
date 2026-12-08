/**
 * Joins the Markdown of sibling runs. Word and web pages split one bold or italic stretch into several
 * elements (spell-check or language spans, `<b>a</b><b>b</b>`); written one after the other their markers
 * would read `**a****b**`, which Markdown shows as literal asterisks. Equal markers at the seam are dropped.
 */
export const joinRuns = (parts: string[]): string => parts.reduce((out, part) => {
  const closing = /(?<!\\)(\*{1,3}|~~)$/u.exec(out)?.[1]
  if (closing && part.startsWith(closing) && !/^\*{4,}/u.test(part)) return out.slice(0, -closing.length) + part.slice(closing.length)
  return out + part
}, '')
