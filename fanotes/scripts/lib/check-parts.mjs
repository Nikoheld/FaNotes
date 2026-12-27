// For scripts/local-check.mjs: which variables run only a part of a check, and what an exit code says.

/** The variables of a check that pick a part or a case of it, with the comment or line that explains them. */
export const partsOf = (source) => {
  const names = new Set([...source.matchAll(/process\.env\.(\w+)/gu)].map((match) => match[1]).filter((name) => /(?:^|_)(?:ONLY|PARTS?|CASES?)(?:_|$)/u.test(name)))
  const lines = source.split('\n')
  return [...names].sort().map((name) => {
    const word = new RegExp(`\\b${name}\\b`, 'u')
    const about = lines.find((line) => /^\s*(?:\/\/|\*)/u.test(line) && word.test(line)) ?? lines.find((line) => word.test(line)) ?? ''
    return { name, about: about.trim().replace(/^(?:\/\/|\*)\s*/u, '').slice(0, 200) }
  })
}

/**
 * 75: the queue never started it. 77: the check skipped. 124 or no code: stopped. None of them says anything about the code,
 * so none counts as a pass, and none proves that a planted bug was found.
 */
export const judge = (status, planted = false) => {
  if (status === 75) return { verdict: 'none', word: 'NOT RUN' }
  if (status === 77) return { verdict: 'none', word: 'SKIPPED' }
  if (status === 124 || status === 137 || status === null) return { verdict: planted ? 'none' : 'bad', word: 'STOPPED' }
  if (planted) return status === 0 ? { verdict: 'bad', word: 'NOT FOUND' } : { verdict: 'good', word: 'found' }
  return status === 0 ? { verdict: 'good', word: 'ok   ' } : { verdict: 'bad', word: 'FAIL ' }
}
