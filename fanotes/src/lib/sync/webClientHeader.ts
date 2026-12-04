// The capability header of the web build (fanotes-site FANOTE-SERVER-API 1): `web/<version> (web); formats=fanote1`.
//
// `formats=fanote1` says "this build understands .fanote archives, an account may convert". The web build READS
// archives (text, ink, pictures, PDF; src/lib/fanote/webArchives.ts) and never writes them: edits, renames, moves and
// deletes of an archive note are refused in the browser, so an archive can only change through sync from another
// device, and the web never creates the legacy file of an archive note. That is the whole contract of the header
// for the web; a build that cannot even read must not send it.
import { APP_VERSION } from '../appVersion'

/** Flip to false to leave the web build "old": the server then answers 426 once an account converts. */
export const WEB_SENDS_FANOTE1 = true

const VERSION = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$/u

export const webClientHeader = (platform: string | undefined = typeof window !== 'undefined' ? window.fanotes?.platform : undefined): string | null => {
  if (!WEB_SENDS_FANOTE1 || platform !== 'web') return null
  const version = VERSION.test(APP_VERSION) ? APP_VERSION : '0.0.0'
  return `web/${version} (web); formats=fanote1`
}
