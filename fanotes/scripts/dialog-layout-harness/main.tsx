// Test-only page: renders one real dialog chosen by ?d=<name> with long synthetic text, for check-dialog-layout.mjs.
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { ConfirmDialog } from '../../src/components/ConfirmDialog'
import { FolderPathDialog } from '../../src/components/FolderPathDialog'
import { InsertPdfDialog } from '../../src/components/InsertPdfDialog'
import { NoteExportDialog } from '../../src/components/NoteExportDialog'
import { ShareLinkDialog } from '../../src/components/ShareLinkDialog'
import { ShareUsernameDialog } from '../../src/components/ShareUsernameDialog'

const w = window as unknown as { fanotes?: Record<string, unknown> }
w.fanotes = { platform: 'web' }
const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
document.documentElement.dataset.theme = theme
document.body.classList.add(`app-theme-${theme}`)
const noop = () => undefined
const long = 'Sehr langer Name einer Notiz mit vielen Wörtern und Unterstrichen_ohne_Leerzeichen_die_nicht_umbrechen_koennen_1234567890'
const dialogs: Record<string, JSX.Element> = {
  confirm: <ConfirmDialog open title="Bitte bestätigen" message={`${long} wirklich in den Papierkorb verschieben?`} onConfirm={noop} onCancel={noop} />,
  export: <NoteExportDialog title={long} kind="pdf" sidePages onExport={async () => undefined} onClose={noop} />,
  exporttext: <NoteExportDialog title={long} kind="text" onExport={async () => undefined} onClose={noop} />,
  sharelink: <ShareLinkDialog state={{ link: `https://fanotes.fasrv.ch/s/${'abcdef0123456789'.repeat(6)}`, mode: 'edit', title: long }} onClose={noop} />,
  insertpdf: <InsertPdfDialog name={long} pageCount={40} target="note" busy={false} progress={null} error="Fehler: eine ziemlich lange Fehlermeldung, die auch auf schmalen Fenstern lesbar bleiben muss." onConfirm={noop} onCancel={noop} />,
  username: <ShareUsernameDialog purpose="owner" initial={long} signedIn={false} onClaim={async () => { throw new Error('x') }} onDone={noop} />,
  folderpath: <FolderPathDialog folderName={long} folderPath={`/home/user/${long}/${long}`} initialPaths={[`/home/user/${long}`]} folderChoices={[`/home/user/${long}`, '/tmp/a']} usesVaultFolders={false} onBrowse={async () => null} onClose={noop} onSave={noop} />,
}
createRoot(document.getElementById('root')!).render(dialogs[params.get('d') ?? 'confirm'])
