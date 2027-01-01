# The `.fanote` note format

Status: **shipped, and on by default since 2026.12.2-beta.5** (Windows, Linux, the Android tablet app and Kanti+). The
format core is in `fanotes/src/lib/fanote/` (TypeScript) and `android/core/src/main/kotlin/ch/fasrv/fanotes/fanote/`
(Kotlin). Both are tested against the shared golden vectors in `fanotes/scripts/fixtures/fanote/`. Every version reads,
edits and syncs a `.fanote` that is there; converting a vault and creating new notes as `.fanote` can be switched off
(section 15).

A `.fanote` is one ZIP archive per note. It holds the note's text, ink, PDF, pictures and a finished `preview.pdf`.
Every note becomes one: text, handwriting, drawing sheet, worksheet, PDF note, writing project (`*.story`),
`Hausaufgaben.md`, `Kalender.md` and the notes in `Mit mir geteilt/`. Existing notes are converted automatically,
with a recoverable backup first.

---

## 0. Owner decisions (2026-12-02, final)

These replace the open questions of phase 1. Where an older paragraph below differs, this section wins.

1. **All notes become `.fanote`**, including writing projects (`*.story`, kind `story`, section 3.1),
   `Hausaufgaben.md`, `Kalender.md` and the `Mit mir geteilt/` folder. Every reader of those (homework, calendar,
   writing mode, shares, Kanti+ homework/planner, web app, server share pages) reads and writes them inside the
   archive. Because paths stay *logical* (section 2.7), `Hausaufgaben.md` is still addressed as `Hausaufgaben.md`;
   on disk it is `Hausaufgaben.fanote`.
   - **Exception for v1 (lead decision after review 1, 2026-12-03, for safety):** shares stay in the legacy format.
     The conversion skips every shared root (the owner's shared notes and folders) and `Mit mir geteilt/`, until a
     later version implements archive shares end to end (section 9).
2. **Existing notes are converted automatically, with a recoverable backup first, in every vault**: synced vaults
   once the server gate allows it (11.2), and also local vaults without FaNotes sync, on the first start of a
   capable version with the flag on. The owner accepted that other editors can no longer edit the `.md` files
   (they use "Inhalt anzeigen" or "convert back").
3. **`preview.pdf` is always included.** When it cannot be rendered yet, it is a deterministic one-page placeholder
   marked stale (6.3).
4. **Desktop (Electron Linux + Windows), the Android tablet app and Kanti+ read and edit** in the first version. The
   web app must keep working (read at least; edit where it edits notes today).
5. **Server:** the per-file sync limit becomes 256 MiB (1 GiB since 2026.12.1) and clients read it from the server
   (`usage.maxFileBytes` in `GET /account`); the client capability header, per-device capability records, the
   per-account migration state with a leader lease, and 426 for clients without `.fanote` support once the
   account's conversion has started (11.2). The lead deploys the server **before** the first app release with
   `.fanote`; agents never deploy.
6. **Kanti+:** no new exported activity or intent filter in v1; Kanti+ packaging (applicationId, signing, flavors,
   release config) does not change. The tablet app gets the intent filter (section 12).
7. **Windows "Inhalt anzeigen"** is an app command: it extracts a read-only copy and opens Explorer. The built-in
   ZIP folder route is used only once verified on Windows 11.
8. **A synced account converts only when every device with a live session reports `.fanote` capability**
   (server-coordinated, one leader device). Local-only vaults convert on the first start of the capable version.
9. **Upload cost:** whole-archive re-upload is accepted in v1 (archives are written on idle/close as in section 7,
   with deterministic bytes, so an unchanged note never re-uploads).

Other risks, handled in the design but worth knowing:

- **The preview is not byte-stable.** Chromium `printToPDF` and `pdf-lib` embed dates and IDs, so rendering the same
  note twice gives different bytes. The format therefore re-renders only when the content hash changed (6.3). The
  export code (`noteExport`, owned by another agent) should take a fixed date (`manifest.modified`) for previews.
- **Memory.** Both cores read archives from a byte array: fine for notes, wasteful for a 500 MB PDF. Phase 2 adds
  ranged reads of stored entries (offsets are already exposed) and a two-pass streaming writer (CRC first, then
  write). The format needs no change for either.
- **Android SAF folders write in place**, guarded by `WriteJournal`, not atomically. A `.fanote` interrupted mid-write
  is unreadable until the journal replays it. The journal must hold the full archive before the in-place write
  starts. This is already the rule; it must stay so for large files.
- **Windows file locks.** Antivirus, OneDrive or the indexer may hold the old archive during rename-over. The
  existing `renameWithRetry` covers this; the working copy keeps the edit when every retry fails.
- **Migration time.** Rendering previews for thousands of notes is the slow part. Conversion is resumable and
  batched (11.3).
- **Unicode versions.** NFC normalisation and case folding of entry names use the platform's Unicode tables
  (ICU in Node, JDK 17 on Android). They agree for every character that existed before Unicode 13. Names using
  characters added later could be judged differently. FaNotes itself only writes ASCII entry names except for
  `files/`.

---

## 1. Goals and non-goals

Goals:

- One file per note: copy, mail, trash, back up, conflict-copy and share it as a unit, with no families or
  orphaned sidecars.
- Open with any ZIP tool. Nothing is hidden, and a user can always get the text, PDF and pictures back.
- Deterministic: the same content gives the same bytes on desktop and Android, so sync never re-uploads an unchanged
  note. It also makes a future entry-level sync verifiable.
- Never lose a note: atomic saves, a previous version kept, crash recovery from the working copy, conflict copies
  for whole archives, and a migration that is gated, resumable, backed up and reversible.
- Forward compatible: unknown manifest keys and unknown entries survive a save by an older version. A file that
  needs a newer reader opens read-only (preview only).

Non-goals in v1: entry-level sync, streaming of huge archives, encryption inside the archive (sync already
encrypts end to end), editing in the web app.

---

## 2. Today's layout (what the change touches)

Facts below are from the code as of `main` 2026-12-02. File references are given so later phases can find them.

### 2.1 Note kinds and files

| Kind | Files today | How the app decides |
|---|---|---|
| Text note | `Name.md` (or `.markdown`), plus `Name.famd` companion once it has ink, text boxes, links, backups or annotations | `famd.cjs` / `src/lib/famd.ts` `MARKDOWN_NOTE_EXTENSIONS`, `companionNotePath`; the tree hides the `.famd` (`omitFamdCompanions`, `main.cjs`) |
| Handwriting page / drawing sheet | `Name.famd` with no `.md`/`.markdown`/`.pdf` sibling | sibling check (`note-companions.cjs`, Android `buildTree` in `NoteStore.kt`) |
| Worksheet (picture in a note) | `<!-- fanotes-worksheet:<id> -->` marker in the text plus `.fanotes/worksheets/<id>.<png/jpg/webp/gif/pdf/html>` and `<id>.json` (placement) | not a file kind; Android imports a picture as `Name.md` + worksheet |
| PDF note | `Name.pdf` + `Name.famd` companion (ink, text boxes, body text) in the same folder, created on the first annotation; blank side pages in `.fanotes/pdf-side/<pdf path>.famd` | `isPdfNotePath`, `noteMarkdownSourcePath` |
| Word / PowerPoint / picture opened as a note | converted to `Stem.pdf` / `Stem (Word).pdf` / `Stem (Bild).pdf` + `.famd` carrying `officeSource`; the original stays in the vault | `officePdfName`, `findLinkedOfficePdf` (`main.cjs`) |
| Ink marker | `<!-- fanotes-ink:<id> -->` pointing at a drawing-library record `.fanotes/assets/<id>.json/.png` (ink is read from the `.famd` first) | `readNoteInk` (`App.tsx`) |
| Writing project | `Name.story/` folder (`story.json`, `scenes/`, `bible/`, `snapshots/`) | `STORY_FOLDER`; converted to kind `story` (3.1) |
| Homework, calendar | `Hausaufgaben.md`, `Kalender.md` at the vault root (embedded JSON blocks) | `homeworkStore.ts`, `calendarModel.ts`, `DeskVault.kt`; converted like any text note, still addressed by their logical paths (2.7) |

The `.famd` format (v1 JSON, v2 packed with CRC-32, `electron/famdV2.mjs`, `FamdV2.kt`) is the Markdown body
followed by a payload: `ink`, `worksheets`, `paperStyle`, `noteLinks`, `noteBackups` (up to 40 manual backups),
`pageStats`, `textFields`, `textFieldTombstones`, `annotations`, `officeSource`, `pdfFrame`. **The archive stores
`.famd` files byte for byte.** The famd readers, writers, integrity checks and merge code are reused unchanged.

### 2.2 The `.fanotes/` folder (keyed by path unless noted)

| Path | Keyed by | Synced | Goes into the archive? |
|---|---|---|---|
| `pdf-side/<pdf path>.famd` | mirrored note path | yes | **yes** → `side-pages.famd` |
| `worksheets/<uuid>.*` + `<uuid>.json` | random id, owned by one note (duplicates clone) | yes | **yes** → `pictures/` |
| `assets/<id>.json/.png` (drawing library), `assets/onenote/<sha>.*` | id / content hash, shared | yes | referenced ink records are **copied** to `assets/`; OneNote images stay (shared, linked by path) |
| `pdf-ocr/<sha256(path)[:32]>.json`, `page-text/...` | hash of path, record holds `path` | yes | no: derived, regenerable, and large to re-upload. Keyed by the `.fanote` path from then on |
| `history/<sha1(path)>/` | hash of path | no (local) | no; snapshots become thin `.fanote` files (7.4) |
| `trash/` (Android), `tree-cache` | | no | n/a |
| `folder-colors.json`, `file-colors.json`, `subject-books.json` | note/folder path | yes | no; keys rewritten by the migration (11.3) |
| `onboarding.json`, `recognition-model.json`, `schulnetz/` | global | partly | no |

Device-local, keyed by path (renamed with the note today): page stats (`userData/page-stats`), heading folds,
paper view and PDF turn state (`localStorage`), the main search index (`userData/search-index`), the renderer
document index (IndexedDB), OS search sidecars (`Documents/FaNotes Search/...fnsearch`), Android `DocIndex`
(`filesDir/doc-index/*.jsonl`) and Kanti+ SQLite FTS. All of them simply see one more extension (`.fanote`) and
read its contents through the format core.

### 2.3 Pictures, attachments and links

- **Pasted or dropped pictures** become worksheets (above), not Markdown image links. A worksheet belongs to one
  note, so it moves into that note's archive.
- **`![alt](path)` Markdown images** are resolved only when reading (`noteImagePaths.ts`): relative to the note's
  folder, then from the vault root (a leading `/` means the root). Several notes may point at the same image, and
  OneNote imports share `.fanotes/assets/onenote/<hash>` on purpose. Renames rewrite nothing.
  **Decision:** linked vault images stay in the vault. Links from other notes keep working, and the conversion does
  not duplicate shared files. Inside an archive, `pictures/…`, `files/…` and `assets/…` paths resolve to entries
  first, then the vault rules apply as today. An explicit "Bilder einbetten" command (for sending a note outside the
  vault) copies linked images into `files/` and rewrites the links in that copy only.
- **`[[…]]` note links** (`hyperlinks.ts` `resolveNoteLinkPath`) resolve in this order: vault path, path relative to
  the note, then file name anywhere (same folder first, then shallowest). Case is ignored (de-DE plus NFC). Without
  an extension the order is `.md`, `.markdown`, `.pdf`, `.story`. Placed links (`noteLinks.targetPath`), calendar
  events (`notePath`), `subject-books.json` and share bindings hold paths too. **Nothing rewrites links on rename
  today.**
  **Decision:**
  - `.fanote` goes first in the extension order.
  - A link or path with a legacy extension (`Zelle.md`, `Doc.pdf#page=3`) falls back to the `.fanote` with the same
    stem when the legacy file is gone.
  - `.fanotes/fanote-aliases.json` says where each converted or imported note went, also when only the ending changed: the
    tablet's live links follow nothing else. The few renamed ones (name collisions) are found through it alone.
    An alias stays with the note that had the old name first. A note named `X (Konflikt …)` because `X.fanote` is
    another text gets none.
  - Links in other notes are **not** rewritten. That would touch every note on every device and multiply conflicts.

### 2.4 Sync (desktop TS `src/lib/sync/engine.ts`, Kotlin `android/core/.../sync/SyncEngine.kt`, server `fanotes-site/sync-api.mjs`)

- **Per-file, end to end.** Each file is encrypted (AES-GCM), its id is an HMAC of the path, and the metadata
  (path, size, mtime) is encrypted too. The server stores `{ id, revision, size, sha256(plain), meta, deleted }`
  and never sees names or contents.
- **Scope.**
  - `isNoteSyncPath` (TS) counts `.md|.markdown|.famd|.pdf`, everything under `.fanotes/` and `*.story` as notes.
    Everything else is an *attachment*, skipped when "Anhänge synchronisieren" is off.
  - **A `.fanote` would be an attachment today**: an old desktop with attachments off never sees it. Kotlin has no
    attachment switch and syncs every file.
  - Skipped everywhere: `.fanotes/{history,trash,tree-cache,onboarding.json}`, dot files, lock and temp files,
    and the share inbox.
- **Guards**, all keyed on note *content*, which for `.fanote` means the entries:
  - `noteSyncKind` (present/blank/unreadable): an unreadable file is never uploaded and never overwritten.
  - Severe-shrink and blank-over-content guards turn into `restoreInstead` plus a conflict copy.
  - The server repeats the check (`rejectsBlankOverwrite`, 409 `guard`).
  - Cleared-note markers (`markCleared`, Kotlin `clearedSyncPaths`) let an intentionally emptied note through.
  - A newer remote revision holds the upload (`holdUpload`). A dirty open note defers the pull.
- **Conflicts.**
  - "Same note" is decided by raw, canonical (page stats stripped) or identity (timestamps neutralised) hash, or by
    equal text up to line endings.
  - The desktop then tries a strict three-way merge of prose and ink (`autoMerge.ts`) with an encrypted merge base.
  - Otherwise it writes a conflict copy `<stem> (Konflikt <device> <YYYY-MM-DD HH-mm>).<ext>`. Per path, so today a
    `.md` copy loses its `.famd`: the family splits. A single archive fixes that.
- **Devices on the server** (`account.json`) are `{ id, name, platform, createdAt, lastSeenAt }`.
  - Every login creates a new device. At most 20 are kept; the oldest is evicted.
  - `lastSeenAt` is refreshed at most every 6 h by any authenticated request.
  - Sessions expire after 90 days without use.
  - **No app version or capability is recorded or sent** (no version header in `api.ts` or `SyncApi.kt`).

### 2.5 Shares and live editing (what the server reads)

- **Link shares** (`share-api.mjs`) are plaintext by design. The desktop (`src/lib/sync/share.ts`,
  `shareFiles.ts`) builds a record per note: markdown or the PDF note's famd body, `ink`, `textFields`, `type`, and
  `sheet`/`pages`.
  - PDFs and pictures are uploaded as raw files by SHA-256 (`share-files.mjs`, types pdf/png/jpeg/webp/gif only).
  - **The server never needs to read a `.fanote`.** The desktop extracts the entries when it builds the record.
  - Joiners create notes from the downloaded parts (`createPdfNoteFromBytes`, `placedExtension`). After migration
    they write `.fanote`.
- **User shares** (`user-shares.mjs`, `userShares.ts`) are end to end encrypted. A note share uploads the note's
  family (`noteFamily`: `.md` or `.pdf` itself and its `.famd` ink companion; never the other note with the same
  name), at most 50 MiB per file. A converted note's family is its one `.fanote` archive (decided by the
  `archivePath` in the encrypted share title); a `.pdf` or `.md` next to it is another note and stays out, in both
  directions: an incoming file outside the family is never written, and the owner deleting or renaming one never
  removes the friend's copy. See decision 0.5.
  - **`X.md` and `X.pdf` side by side:** a share, by link or with a person, takes `X.famd` along only with the one it belongs to
    (11.3 and 11.6; `src/lib/sync/shareOwner.ts`, desktop and web app; `shareFilesOf` on Android). For `unclear` and `pending-claimed`, only the note takes
    the companion. The PDF goes out without the companion's text, handwriting or text boxes, including on refresh.
    When a file of the name cannot be read, nothing is sent this time.
    The same when `X.pdf` is an archive already and `X.md` is still loose: an `X.famd` that is the PDF's by rule 1 of
    "Handwriting beside a converted PDF" does not go along with the note. Can the `X.famd` not be read beside an archive with a name of the
    conversion, nothing is sent this time either. The question is asked again after the read (`readOwnInk`), as on the tablet: an archive or an
    `X.famd` that came, went or changed meanwhile, so that the answer is another one, stops the upload this time. An `X.famd` that an older
    version sent with the wrong one stays with the friend as it is; what the friend changes in it never reaches the owner's file.
  - **A damaged `.famd`** (`electron/famdDamage.mjs`: empty, full of zeros, cut off, or without a payload beside a note or PDF) is not
    sent. The last whole version stays on the page and with the friend, and the share says "Wird nicht aktualisiert". A payload of a
    later app version is not damaged. Beside a text note, a share of that note, or of the PDF of its name, is not sent either, also not
    without the handwriting (outcome `newer`, 11.6). Where no text note has the name, it goes to a person with its PDF as it is; a page for
    a link cannot be made of it, so the last one stays. A folder shared with a person gets every file as it is, this one too.
- **Which note an upload sends** (`src/lib/sync/shareSource.ts`, `electron/share-source.cjs`): every upload that happens
  by itself goes through one gate. It sends the exact file, the archive the share remembers (path and manifest `created`), or
  one proven to be the shared file: this device's journal says that it converted that very file into it, or its content is
  what the server already has. Never a note that merely has the name, and never one only because an alias names it: after
  "convert, rename, new note with the old name" that is another note, whatever its number. Otherwise nothing is sent, the server keeps the last version, and
  the share says "Wird nicht aktualisiert". Exports and AI actions still take the note the tree shows.
  - `created` is the identity of a note: an archive without one is not sent, and a copied archive gets a new one
    ("Ordner duplizieren"; a copy made in a file manager keeps it and cannot be told from the original).
  - A loose file at the share's path beside the remembered archive: neither is sent. A loose file at a path that a
    conversion turned into an archive since the share last looked has to prove itself too.
  - A dialog that stays open (sharing with a person, the link form in the settings) remembers which note it was opened for and looks it up
    with every click (`pickShare`, `findPickedShare`): converted by this device, renamed or moved, it is still the same note. A loose file is known by the
    file itself (`seen`: device, inode and time of birth, through the app's own saves; the conversion journal keeps it as `mark`). An
    archive is known by its `created` at its place, elsewhere only with the same `contentHash` as well, and only when there is exactly one. Not
    certain (replaced by the sync or another program, converted by another device, a renamed folder): nothing is shared, and the dialog says so.
  - Proof by content means the very same text, text boxes, handwriting and file as on the server (of a folder more than half of its
    notes). Much alike is no proof: two notes from one form are. A title, an empty form or nothing at all is in many notes and
    proves nothing. An archive that another device converted and edited before this one looked is not proven either: the link
    stands still and says so.
  - The list of old names can arrive from another device while the shared file still lies here and is being edited. The file that this
    app saw before the list named it is still the shared one (`pasts`), through the app's own saves. One that came later has to prove itself.
  - No answer from the server is not "another note". Neither is a page without notes or of another share, nor a single 404 or 410: only the
    third in a row, or a page that says so, means that the link has ended. Without an answer the share says that it could not be checked yet and remembers the archive it
    found, its `created` and a fingerprint of the content at that moment (`source.maybe`). When the server answers, its page is
    compared with that fingerprint, so an edit made meanwhile does no harm. The candidate alone never proves anything.
  - A shared folder is known by the notes in it, because its path stays when the sync empties and refills it and the file system gives its
    number to the next folder. `source.held` has one entry per note: 12 digits of a hash of its path in the folder, for an archive also of its
    `created`; no names, and at most 64 entries (those with the smallest hash, 1.7 KB), however big the folder is. The places of pictures are remembered only where there is no note.
    - A note that cannot be read keeps the entry it had, or is remembered by its place alone. A linked folder in it that is offline is one place, and what
      is remembered already stays as it is. While one is away that was there when the folder was remembered, nothing is sent (`away`, the link
      says `unreadable`): the page would lose its notes. A folder that nobody may open (`lost+found`) is not `away`.
    - Linked folders (`folder-locations.cjs`) are looked up as the tree shows them (`locateLinked`): the linked folder itself and folders in it are
      folders like any other, several places lie over each other, and the first that has a name counts. A place that is away, or was replaced by
      the empty folder of its mount point, decides nothing: `unreadable`, never "gone", and no other place speaks for it. A loose note that was not there then
      has to prove itself when it is back (`gone`). When a drive comes back as another device, a note that is deleted there is `unreadable`, not `missing`, until the app is started again.
    - An archive that cannot be read (locked, empty, cut off) is a missing one: another folder can have an archive at the same place. When the
      folder would be the shared one only with such archives, nothing is sent, the memory stays and the link says `unreadable`. When enough others
      are there, the link goes on after the 50 seconds, and the page keeps the version it has of the unreadable note, if the link remembers that archive (asked for at every
      upload, because another device may have sent a newer one). An archive that was unreadable when it was remembered counts on neither side.
      A share with a person does not upload the unreadable file and does not remove it either. The tablet app stops on any damaged archive.
    - An archive the app wrote back after its file was gone, and a conflict copy, prove nothing: the app writes open edits into whatever folder has
      the path by then. The manifest key `writtenBack` says so (in the archive itself, so it holds after a crash or a restart) and is part of
      the hash the folder remembers; conflict copies are also known by their name. Their text does not count against the page either.
      The other notes decide, or that nothing new is in the folder. Once remembered, after a yes or with a renewed memory, such an archive counts like any other.
    - Another folder can have the path since the last look. Right before the app renames or deletes something in a shared folder it asks what lies there
      (`lookIntoFolders`), and only an entry that is there exactly as remembered moves or goes (`movedInFolder`). Without an answer within 2 seconds the
      memory stays: at worst the share waits or asks. A loose file has only its path to compare. Only the files that change are asked about. Several in one
      go read theirs at once (`ahead` in `src/lib/entryChange.ts`), share the 2 seconds, and each then only asks whether its files are still the same, at the place where the app would find them now.
      With a rename inside the folder an entry also moves when the archive there is the remembered note written back by the app (its `created` alone
      fits): it only gets the new place and still proves nothing. A deletion, or a move out of the folder, never takes such an entry along.
    - What is renamed or deleted in the app in a folder of that name does not change what a link or a share with a person remembers while it stands
      still because the folder is not certain or not there (`isDoubt`), or while the share rests because it may belong to another vault.
    - Live editing asks the same gate: before a room is looked up, again before the room gets the text, before an upload that was refused is written
      again, and for every other share of the note before its friend gets into the room (`joinLive`, `rebaseLive`, `unifyRoom` in `userShares.ts`).
    - A share with a person first belongs to a vault (`vaultOf` in `userShares.ts`), then to a note: only in its own vault is it looked at here. "Hier
      weiterführen" there is a yes to what lies at the path; that is remembered, once more after the first pull (`goesOn`).
    - While the app still has the note from before a replacement open, it would read that one: a folder that has to be proven waits (`stale`).
    - An archive counts by its `created`, wherever it is in the folder; a loose file only by its path, so edits on any device do no harm. Notes
      made in one go often have the same `created`: when the app knows a second note with it (remembered, in the folder, elsewhere in the vault, or
      twice in the conversion journal), it counts only at its own place, or where the journal of the app's own moves put it. A single date at
      another place, with nothing else of the folder there, counts for nothing: the page decides. This device's own
      conversions, renames, moves and deletions, and those of a friend who may edit, are taken along at once.
    - More than half of them are there, or half when an archive is among them: it goes on. When notes are missing, nothing is sent for 50 seconds
      (`lost`): the sync may just be emptying the folder. For an hour the missing ones still count, so that nothing takes the folder over step by
      step (`lost.most`: that loss was small enough and does not count again when the app itself deletes others). Then the memory is renewed.
    - Fewer are there: it goes on when more than half of the notes on the server's page are there unchanged; then the memory is renewed. It also goes
      on when nothing new is in the folder, only remembered archives, each at its remembered place, and notes that are on the page exactly like that,
      after the same 50 seconds.
      Then nothing becomes public that is not, and the deleted notes leave the page. That page holds only what was left, and one note would prove
      any folder, so from then on (`lost.shrunk`) the page decides nothing. This ends when the memory is renewed: all notes are back, or enough
      of them for an hour. The tablet app has the same rule (`ShareFolder.kt`).
    - Otherwise it stands still. "Wieder aktualisieren" in the list of links (`offerShareRenewal`, `acceptShareRenewal`) names the note that would really
      be read (the archive the link remembers or the one its old name stands for, else what is at its path) and its first line, or the folder and
      how many notes would go out. A yes sends exactly that content: when it is another one by then, or that cannot be found out, nothing is sent and the
      question comes again. The yes holds for this one upload: when the server does not take it, the link stands still as before and the
      person tries again. Nothing is remembered of it, because a loose file that is swapped later could not be told from the one shown.
      Only for a live link of the open vault that stands still because of a doubt (`other`), of a folder or of one note. Not for an editable link:
      its shared document would be mixed with another note.
    - Nothing is remembered (a share made by an older version, or a folder that was empty): the folder at the path is sent, as a loose
      file is, and remembered from then on. Asking would stop every old folder link with one edited note, and the version before sent it anyway.
  - A single loose file that something outside the app replaced under the same name is still sent, and so is a folder of loose files whose
    names are mostly the same as those of the shared one.
  - A link that stands still looks again by itself: at once when a note changes or the connection is back, else after 1, 5, 15 and
    then every 60 minutes (`shareLooks.ts`). A page that was read once is not read again for an hour. The notice goes when the note is
    certain and whole again, and what was written meanwhile goes out, as does an edit whose upload found no connection (`unsent`).
  - **A share with a person made by 2026.12.1 to 2026.12.2-beta.4** (`adoptArchive` in `userShares.ts`): of a converted note those versions put only
    the plain name into the title, found no file of that name and never sent anything. The archive goes on as the shared note, and is
    remembered on the device (`ShareLocal.archive`, the title cannot change), when it is in the share already, byte for byte, or when nothing is in the share, this
    device's own conversion made the archive the tree shows under that name, and neither the archive nor a folder it lies in, the vault's own included, was touched since the share was made (`restsSince`,
    `ctime`). Saved, renamed or moved since: another note may have had the name then, and nothing tells. Then the share rests, the owner
    is told which file is meant (`UserShareView.unsent`), and "Hier weiterführen" takes that archive with their yes. An archive that cannot be read is neither taken nor sent.
  - **A conversion that was undone** (`revertVault`): a share with a person that holds the archive keeps its format, so it stands still (`reverted`): nothing is
    sent, removed or written on either side. The note (`SharePausedBanner`), the share dialog and the list of shares say that the conversion was undone, that the last version stays shared,
    and to share the note again. The share still remembers its archive. Converted again, the same archive (`created`) goes on by itself: the journal notes which file the undo
    wrote from which archive (`item.undone`: `created`, the file's mark and the hash of every file of the note), and a new conversion of these very files with this very content keeps `created`. A file that was replaced since gets a new `created`, and the share goes on
    standing still: every save in the app does that, also the one of an open note when the app quits. The same text is no proof, two notes from one template have it. A share made while the note was a plain file goes on with that file, as before.
- **Only whole notes** (`readWholeCompanion`, `ShareIncompleteError`): a note whose handwriting is damaged, or named by its
  text (`fanotes-ink:`) but not there yet, is not sent, alone or in a folder link. Neither is one that is more than a share
  holds (20,000 strokes, an editable link 2,500, 80 sections, 200 text boxes, 500,000 characters, 400 notes, 8 MB); many points are thinned evenly
  over all strokes instead. A folder link goes on without such a note only when it was never on the page. A share with a
  person skips a `.fanote` or `.famd` that is cut off.
- **Live editing** (Yjs, `live-relay.mjs`, `share-live.mjs`, `collab/`) works on the text, ink and fields, not on
  files. The persistence hooks (`readFile`/`writeFile`, `sharedNotePage.ts` `readPage`/`writePage`) then write
  through the working copy (7.1).

### 2.6 Other clients

- **Android tablet app.**
  - `VaultIo`: `DirectoryVault` (app-private; temp + fsync + `ATOMIC_MOVE`) or `SafVault` (picked folder; writes in
    place, guarded by `WriteJournal`).
  - Kinds via `buildTree`/`isNotePath`. Today a `.fanote` is `NoteKind.FILE` ("open in another app"); it is not
    broken.
  - Saving records history (`.fanotes/history/<sha1(path)>`) and checks `famdIntegrity`.
  - It can write PDFs (`NotePdfExport.kt` `writeNotePdf`, `android.graphics.pdf.PdfDocument`) and render them
    (`PdfRenderer`).
- **Kanti+.** A full note browser and editor on the same `NoteStore` (app-private `DirectoryVault` only), homework
  and calendar files, SQLite FTS search. No intent filters, no flavors. `applicationId ch.fasrv.kantiplus`, signing
  from env vars: **left untouched**.
- **Web app** (fanotes web build). `browserSyncHost.ts` keeps text notes in the IndexedDB `files` store. Every other
  synced file, a `.fanote` included, is a Blob in `assets`: kept and re-uploaded, but not shown in the tree
  (`browserApi.ts` lists only `.pdf` and `.story` from assets). Not broken.
- **kanti-web** (`fanotes-site/kanti-web`, the `/notes/` web vault client) parses `.famd` itself (`src/lib/famd.ts`,
  `src/vault/notes.ts`). It ignores unknown extensions: not broken, but it shows nothing until phase 2 adds reading.
- **Desktop tree.** It lists only known extensions (`TREE_EXTENSIONS`, `main.cjs`). A `.fanote` is hidden today, and
  the tree-cache validator would refuse it ("unknown file type"). Phase 2 adds it.

### 2.7 Logical paths (decision, phase 2)

Every client keeps addressing a converted note by its **logical path**: the archive path with `.fanote` replaced by
the legacy extension of its kind.

| Kind | Archive | Logical path | Entry the logical path stands for |
|---|---|---|---|
| `markdown` | `A/X.fanote` | `A/X.md` (or `A/X.markdown` when `manifest.legacyExtension` says so) | `note.md` |
| `famd` | `A/X.fanote` | `A/X.famd` | `note.famd` |
| `pdf` | `A/X.fanote` | `A/X.pdf` | `document.pdf` |
| `story` | `A/X.fanote` | `A/X.story` (a folder) | the entries, `A/X.story/scenes/1.md` = entry `scenes/1.md` |

The companion of a markdown or PDF note keeps its logical path `A/X.famd` (entry `note.famd`), and PDF side pages
keep `.fanotes/pdf-side/A/X.pdf.famd` (entry `side-pages.famd`). `A/X.famd` fits every markdown archive, also one with a
`legacyExtension` and one without a `note.famd` yet (the first drawing makes it). It is a part of the note: rename, move
and delete act on the archive by its main path only. A loose `A/X.md` hides the archive with its handwriting.

Consequences:

- **Everything keyed by path keeps its key**: `pdf-ocr`/`page-text` sidecars (`sha256(logical path)`),
  `folder-colors.json`, `file-colors.json`, `subject-books.json`, `notePath` in `Kalender.md`, share bindings, page
  statistics, heading folds, paper view, history folders and `[[links]]`. The migration rewrites none of them
  (11.3 step 7 only adds the alias map for renamed collisions).
- **Links to `Name.md` resolve to `Name.fanote`** without any rewrite, because `Name.md` is the logical path.
- The desktop resolves a logical path to the working copy (7.1) when no legacy file of that name exists; a real
  legacy file always wins its own path. If both a legacy `A/X.md` and a markdown `A/X.fanote` exist (a straggler,
  11.4), the tree shows the legacy note as `A/X.md` and the archive under its own name `A/X.fanote` (extension
  `fanote`, opened like any note) until the straggler is converted.
- Sync, conflict copies, trash and the file system see the real `.fanote` path. A conflict copy
  `A/X (Konflikt …).fanote` has the logical path `A/X (Konflikt …).md`.
- Android, Kanti+ and the web apps use the same rule, so synced path-keyed records stay valid across clients.

---

## 3. Archive layout

```
mimetype            stored, first entry, "application/vnd.fasrv.fanote+zip" (no newline)
manifest.json       deflated, canonical JSON (section 4)
note.md             kind "markdown": the note text, byte for byte as the old Name.md
note.famd           kind "famd": the page; kinds "markdown"/"pdf": the companion (optional until it has content)
document.pdf        kind "pdf": the original PDF, byte-identical, stored
side-pages.famd     kind "pdf": blank side pages (was .fanotes/pdf-side/<path>.famd)
pictures/<id>.<ext> worksheet pictures in original quality (was .fanotes/worksheets/<id>.<ext>)
pictures/<id>.json  worksheet placement (was .fanotes/worksheets/<id>.json)
assets/<id>.*       drawing-library records the note's ink markers point at (copies)
files/…             attachments embedded by "Bilder einbetten" / future use
preview.pdf         a finished PDF with every mark drawn in (section 6), stored
<anything else>     unknown entries: preserved verbatim by every writer
```

- **Kinds:** `markdown` (`note.md`), `famd` (a handwriting page, drawing sheet or worksheet page: `note.famd`), `pdf`
  (`document.pdf`, plus `note.famd` and `side-pages.famd` when they have content). `manifest.main` names the
  defining entry: `note.md`, `note.famd` or `document.pdf`.
- **Convert back** is a fixed mapping, so it can be done with any unzip tool:
  - `note.md` → `<Name>.md` (or `manifest.legacyExtension`)
  - `note.famd` → `<Name>.famd`
  - `document.pdf` → `<Name>.pdf`
  - `side-pages.famd` → `.fanotes/pdf-side/<folder>/<Name>.pdf.famd`
  - `pictures/*` → `.fanotes/worksheets/*`
  - `assets/*` → `.fanotes/assets/*` (only if missing)
- **Entry names.** FaNotes writes ASCII names except below `files/`. Worksheet ids keep their UUIDs, so markers
  stay valid.

---

### 3.1 Kind `story` (writing projects, phase 2)

A `Name.story/` folder becomes `Name.fanote` with `kind: "story"` and `main: "story.json"`. Every file of the folder
is an entry under its relative path (`story.json`, `scenes/<id>.md`, `bible/…`, `snapshots/…`); empty folders are
not kept. Convert back writes the entries into `Name.story/`.

Readers built before `story` existed (the phase-1 cores) see an unknown kind and open the file read-only, so they
never damage a writing project. The TypeScript core knows the kind from phase 2 on; the Kotlin core must add
`story` to `FANOTE_KINDS`/`MAIN_ENTRY` before Android edits writing projects.

Phase 2 state on Android: the Kotlin core does not know `story` yet. The tablet app and Kanti+ show story archives
read-only (their preview) and do not convert `.story` folders; the desktop owns the layout.

## 4. Manifest (`manifest.json`, schema v1)

```json
{
  "contentHash": "4c1f…64 hex",
  "created": "2026-11-30T08:15:00.000Z",
  "entries": {
    "note.famd": { "sha256": "…", "size": 123 },
    "note.md": { "sha256": "…", "size": 456 },
    "preview.pdf": { "sha256": "…", "size": 7890 }
  },
  "format": "fanote",
  "formatVersion": 1,
  "generator": { "app": "FaNotes", "platform": "linux", "version": "2026.12.3" },
  "kind": "markdown",
  "main": "note.md",
  "minReaderVersion": 1,
  "modified": "2026-12-01T17:42:10.500Z",
  "preview": { "path": "preview.pdf", "source": "4c1f…", "stale": false },
  "title": "Zellbiologie – Überblick"
}
```

| Key | Rule |
|---|---|
| `format` | always `"fanote"` |
| `formatVersion` | version of the writer's spec (1). Informational |
| `minReaderVersion` | lowest reader version that may **edit** the file. A reader whose `FANOTE_READER_VERSION` is lower opens it read-only (shows `preview.pdf`, offers "update FaNotes"), and never writes it |
| `kind` | `markdown`, `famd`, `pdf` or `story` (3.1). An unknown kind also means read-only |
| `title` | the note's title at the last content save, for viewers outside FaNotes. The file name stays the title in the app; a rename does **not** rewrite the archive (so a rename stays a cheap sync rename) |
| `created`, `modified` | ISO-8601 UTC. `created` is the note's identity: every writer carries it over, and only a new note gets a later one (SYNC.md, "A new note under a freed name"). `modified` changes only when `contentHash` changes |
| `generator` | app, version, platform of the last writer |
| `main` | the defining entry of the kind (`note.md`, `note.famd`, `document.pdf`, `story.json`) |
| `entries` | every entry except `mimetype` and `manifest.json`: SHA-256 (hex) and size of the uncompressed bytes |
| `contentHash` | SHA-256 over `name NUL sha256 LF` of every entry except `preview.pdf`, in UTF-8 byte order of the names. Equal content gives an equal hash on every platform; sync uses it as the note's identity |
| `preview` | `null` or `{ path, source, stale }`. `source` is the `contentHash` the preview was rendered from; `stale` = `source != contentHash` (derived, written for people and tools) |
| `legacyExtension` | optional: `.markdown` when the note came from such a file (convert back) |
| `writtenBack` | optional: 16 random hex digits, new each time. The desktop app sets it when it saves open edits although the note's file is gone, and in the conflict copies it writes. `created` stays the note's. Only the folder rule of 2.5 reads it; other versions keep it as an unknown key |
| anything else | **unknown key: preserved verbatim on every save**. Extensions go at the top level; the nested objects of v1 are closed |

Serialisation (canonical JSON, identical on both platforms):

- keys sorted by UTF-16 code units;
- two-space indentation exactly like `JSON.stringify(v, null, 2)`, plus a final `\n`;
- strings escaped like `JSON.stringify`;
- **numbers only as safe integers**. A future field that needs a fraction stores it as a string. A manifest with any
  other number is invalid, so no platform has to agree on float formatting.

Readers accept a UTF-8 BOM and refuse non-UTF-8, bad JSON, missing or ill-typed known keys, malformed hashes and
entry names (`manifest-invalid`).

---

## 5. The container: byte-exact writing, hardened reading

### 5.1 Deterministic writing (same content → byte-identical archive)

- **Entry order:** `mimetype`, `manifest.json`, then all other entries sorted by the UTF-8 bytes of their names. No
  directory entries.
- **Header fields:**
  - local header: version needed 20, flags `0x0800` (UTF-8 names), time 0, date `0x0021` (1980-01-01), CRC-32,
    sizes, no extra field, no data descriptor;
  - central directory: version made by 20 (MS-DOS), no comments, attributes 0;
  - end record without comment;
  - no ZIP64: an archive past 4 GiB or 65,535 entries is refused.
- **Compression.** Method 0 (stored) applies to:
  - `mimetype` and empty entries;
  - already-compressed types: pdf, png, jpg/jpeg, gif, webp, avif, heic/heif, jxl, zip, fanote, docx/xlsx/pptx,
    odt/ods/odp, epub, the audio/video containers, gz, bz2, xz, zst, br, 7z, woff/woff2;
  - any entry whose deflate output would not be smaller.

  Everything else (text, JSON, `.famd`, `.md`) uses method 8 (deflate).
- **Deflate is the format's own encoder** (`deflate.ts` / `FanoteDeflate.kt`):
  - Why: zlib, Chromium's zlib (Node, Electron, browsers, Android) and the JDK's `Deflater` all produce valid but
    different bytes, so a platform-native deflater would make the same note differ by platform.
  - LZ77: greedy, 3-byte multiplicative hash (15 bits), 32 KiB window, at most 64 chain candidates, the first
    longest match wins.
  - Blocks: one dynamic-Huffman block per 16,384 symbols. Code lengths come from package-merge (limits 15/15/7),
    with ties broken by symbol, leaves before packages.
  - Code-length run-length coding as in zlib.
  - Cost: output 3-7 % larger than zlib level 6 (measured on `App.tsx` and synthetic ink). About 25 MB/s in V8;
    inflate about 70 MB/s.
  - Any inflater decodes it. A change to any constant changes the bytes and needs a new `formatVersion`.
- **Writers must not rewrite an archive whose content did not change** (`sameFanoteContent`: same `contentHash`,
  same preview source, same title). `modified` is bumped only with `contentHash`.

### 5.2 Reading untrusted archives (zip bombs, zip slip, tricks)

Every archive is untrusted: double-clicked, synced from another device, shared by a stranger, or repacked by an
archive tool. `openFanote` checks the container and the manifest **before inflating anything else**. Both
implementations run the same checks in the same order, so they refuse with the same code (`FanoteErrorCode`):

| Check | Code |
|---|---|
| archive ≤ 1 GiB, end record closes the file (no prepended/appended data), central directory ends at the end record, entry walk matches its size | `too-large`, `not-zip`, `corrupt` |
| no ZIP64 locator or markers, no multi-disk | `zip64`, `corrupt` |
| ≤ 10,000 entries | `too-many-entries` |
| methods 0 and 8 only; no encryption flag | `unsupported-method`, `encrypted` |
| names: UTF-8 (CP437 only without the UTF-8 flag), NFC-normalised, relative, no `.`/`..`/empty segments, no `\ : * ? " < > |` or control characters, no leading space or trailing space/dot, no Windows device names (`con`, `nul.txt`, `com1`…), ≤ 255 bytes per segment, ≤ 1024 bytes and 8 levels | `bad-entry-name` |
| no duplicates, also after case folding (a working copy on Windows or Android must not collide) | `duplicate-entry` |
| no Unix symlinks | `symlink` |
| declared size ≤ 1 GiB per entry, ≤ 2 GiB in total; stored entries have equal sizes | `too-large`, `corrupt` |
| local header matches the central entry (method, name); data does not run into the directory; **no two entries overlap** (the overlapping-file bomb) | `corrupt`, `overlap` |
| inflate never writes past the declared size and must produce exactly it; CRC-32 must match | `size-mismatch`, `corrupt`, `crc-mismatch` |
| `mimetype`, when present, must be ours | `bad-mimetype` |
| `manifest.json` exists and is ≤ 1 MiB; valid (section 4) | `manifest-missing`, `too-large`, `manifest-invalid` |
| the kind's main entry exists, unless read-only | `missing-entry` |

Non-fatal **warnings** tell the app to rewrite the manifest on the next save:

- `mimetype-missing` / `mimetype-not-first`: an archive tool repacked the note;
- `unlisted-entry` / `listed-entry-missing`;
- `hash-mismatch` and `content-hash-mismatch`: someone edited `note.md` inside an archive tool. CRC-32 still
  proves the bytes are intact, so this is a user edit, not damage, and the app takes it as the new content.

**A listed entry that is missing** (`listed-entry-missing`, other than `preview.pdf`) is the exception. FaNotes writes the
list anew with every change, so another program took that part out, and the list is the only trace of it. The desktop opens
the note and writes nothing (no new list, no preview) until the note is edited. The edit then looks for the part, by its
SHA-256, in the kept versions and puts it back; without one, the note is saved with what it has. An open working copy that
still has the part puts it back. A kept version (7.4) lists what it really holds, so it can always be read again. The web app
and the AI access do not write into such a note.

Extraction to a working copy writes only validated names below the session directory. Names are compared after
NFC and case folding, and files are created with `O_EXCL`/no-follow (the desktop's existing `atomicWrite`
flags). That is the zip-slip protection on top of the name rules.

---

## 6. `preview.pdf`

### 6.1 Content

A finished PDF with everything drawn in, made by the existing export code (`src/lib/noteExport`):

- **text notes:** `exportTextNote` (Electron `printToPDF`; the pdf-lib fallback elsewhere);
- **ink, drawing and worksheet pages:** `exportNonTextNoteBytes` / `exportInkPdf`;
- **PDF notes:** `exportAnnotatedPdfNote` (the marks on the original pages, side pages included).

A password-protected PDF cannot carry marks (`ENCRYPTED_PDF_EXPORT_MESSAGE`). Its preview is the unmarked document,
with `source` = contentHash: it is accurate for what can be shown.

### 6.2 When it is regenerated

- **Desktop** (implemented in phase 2: `electron/fanote-sessions.cjs` `refreshPreview`, `src/lib/fanotePreview.ts`):
  - while a working copy is open and clean, its preview is stale and it has been idle ≥ 5 minutes, at most once per
    5 minutes per note. The main process asks the renderer for exactly that `contentHash` and packs the answer only
    if the content is still the same;
  - unmarked PDF notes (no ink, text boxes, highlights, body text or side pages): the preview is `document.pdf`
    itself, made by the main process without the renderer;
  - text notes without handwriting or worksheet markers: rendered headless from `note.md` with `exportTextNote`
    (default export options), whether or not the note is on screen;
  - handwriting notes and marked PDF notes: rendered with the export dialog's code path, only while the note is the
    active one and the window is unfocused or hidden, so the export never disturbs the view;
  - closing a note, quit and suspend pack without waiting for a preview: a note closed with a stale preview gets a
    fresh one the next time it is open and idle;
  - new notes and conversions start with the placeholder preview (`source` = 64 zeros, stale).
  - **Never when `contentHash` is unchanged**: renderers are not byte-stable (dates, IDs), and a re-render of
    unchanged content would cause an upload.
- **Android tablet and Kanti+** (phase 2, `android/core` `FanoteWorkspace`) never render `preview.pdf`:
  - an edited note keeps its last `preview.pdf`, marked stale (`preview.source` stays the old hash);
  - a new PDF archive (import, conversion) uses `document.pdf` itself as the preview, with
    `source = contentHash({document.pdf})`, which is correct while it has no marks;
  - a new markdown archive gets the placeholder with `UNRENDERED_PREVIEW_SOURCE` (64 zeros).

  The next desktop that has the note idle refreshes stale previews.
- **Web:** never renders; read-only in v1.

### 6.2a Which preview is a placeholder

Only the bytes of `preview.pdf` tell, never `preview.source`. In existing notes a placeholder can carry the source of the
rendered preview it replaced (6.3), and "never rendered" is written in two ways: 64 zeros, and
`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`. Readers must expect both. The two placeholder pages:

| Written by | Bytes | CRC-32 | SHA-256 |
| --- | --- | --- | --- |
| Desktop (`electron/fanote-store.cjs`) | 820 | 2188686895 | `0822a61cc1c7cedb854b56719327ed47b8950b19a92205426d08318111122bbf` |
| Tablet, Kanti+ (`FanoteWorkspace.kt`) | 615 | 2004421409 | `69a0ef702cc45fc559ea46f7618c36f27a8f574901290443b11b2e5f2c7614a7` |

An archive without `preview.pdf` is treated like one with a placeholder. These pages must not change: an app that writes
another one needs its hash added to this table and to every reader first.

In a sync merge a rendered preview wins over a placeholder and keeps its old source, so it stays stale and is rendered
again. Where that archive would pass the sync limit, it gets a placeholder. The size guard (a much smaller file does not
replace a note) stays; an archive passes it with the clear flag only when, compared with the server's version of the
revision it replaces: without both previews it would pass, every content entry is still there, and each `.md`, `.famd` and
`.json` entry has at least a quarter of its size.

### 6.3 Preview-only writes never win

A rewrite that only changed `preview.pdf` (same `contentHash` as the sync base) loses silently against any remote
change: no conflict copy, no 409 retry. Two desktops refreshing the same preview therefore cannot fight.

If the preview cannot be rendered (renderer error, too large for the sync limit), the writer stores a one-page PDF
saying so, with `source` = the old hash. The preview stays stale and the archive stays valid. `preview: null`
appears only in archives from a platform that has never been able to render one.

---

## 7. Working model: edit unpacked, write the archive at safe points

### 7.1 Desktop (Electron)

- **Working copy** (`electron/fanote-sessions.cjs`). Opening a `.fanote` creates a session in
  `<userData>/fanote-work/<sha1(vault root)[:16]>/<sha1(archive path)[:24]>/`:
  - `entries/`: every entry, extracted (a 50 MB PDF note opens in about 0.6 s, so in-place reads were not needed);
  - `base/`: the entries up to 8 MiB as last packed or loaded, the merge base for 7.5 (`baseEntries` keeps the
    hashes of all of them);
  - `session.json`: `{ v, archivePath, archiveSha256, baseEntries, manifest, fileState, dirty, openedAt, lastEditAt,
    lastPackAt }`.

  It lives outside the vault, so the vault watcher and sync never see half-written state. At most 16 clean sessions
  stay open; a clean session closes after 10 minutes without use. A worksheet of an archive note (`pictures/<id>.*`)
  stays reachable after that: the vault remembers which archive holds it and reopens the working copy on demand.
- **Session keys.** The directory and lock key is the archive path, NFC-normalised and lower-cased when the vault's
  file system ignores case (probed per vault: the root is looked up with its name's case swapped; Windows and macOS
  by default), so two spellings of one file share one working copy. Two spellings that fold together but are
  different files are refused. Working copies of older versions (keyed by the path as typed) are still recovered.
- **A working copy is never deleted in place.** A (re)extraction is written to `<work>/.staging/` and renamed over the
  session directory; a replaced or closed copy is renamed to `<work>/.trash/` and deleted there, with retries for
  Windows `EBUSY`/`EPERM`. If that rename fails, `session.json` is renamed to `session.dropped.json` before anything
  is deleted. A half-deleted copy therefore never has a `session.json` and is never packed (a pack refuses a working
  copy without one). Before the old copy is deleted, its files are compared with the state the reload started
  from: an edit saved meanwhile puts the old copy back, the session becomes dirty and the next pack merges. Both
  folders are swept at the next start. A leftover that cannot be recovered (unreadable
  `session.json`) is moved to `<work>/kept/` when its note opens, never deleted.
- **Path mapping** (`electron/fanote-mount.cjs`, `resolveVaultPath` in `main.cjs`). Editors keep their IPC
  (`readFile`, `writeFile`, companions, `read/writePdfSidePages`, worksheets, story files…). When no plain file
  holds a logical path, the main process maps it to the working-copy file of the archive (2.7): text → `note.md`,
  companion → `note.famd`, side pages → `side-pages.famd`, `.fanotes/worksheets/<id>.*` of a worksheet the note
  holds → `pictures/`, story files → the entries. Rename, move, trash, reveal and duplicate act on the archive file
  after packing and closing its session. The tree lists archives under their logical names with `archivePath` set.
  Every write into a working copy runs under the session lock and is announced to the renderer as a changed
  logical path, as the watcher does for plain files.
- **Another note at an open path.** When the archive on the disk was made at another time (`created`, later or earlier) than the
  one the working copy came from, the two are never merged. Exempt: a date the sync recorded for the same note (converted
  twice), a date that cannot be read, the task list and the calendar (SYNC.md, "A new note under a freed name"). While the note is in a tab of the window, its
  working copy stays the old note and the window is told (`fanotes:note-replaced`): it locks the tab, saves what it still has
  through the usual saves, takes the path out of its live shares (they go on once they find their own note there again), and
  then asks for the new note. Only that packs the old one as a conflict copy (when it was edited)
  and unpacks the new one. If a step fails nothing is replaced. Saves that set out before the window shows the new note are
  refused (`NOTE_STALE`). Until it says so its tab stays locked and it is told again every few seconds; a tab opened anew, or a
  window that reloaded, has read the new note and may write at once. A note in a tab keeps its working copy. Without the window (quit, start after a crash) the pack makes the same conflict copy.
- **Packing** writes the archive with the core library and replaces the file atomically (7.4). Then the renderer is
  told (`fanotes:fanote-archive-written`) and calls `syncEngine.notifyLocalChange()`, as a save does today. A watcher
  event for an archive first reloads (clean) or marks for merge (dirty) its open session, then reaches the renderer
  with the logical path.
- **When the main process packs:** after the idle and continuous-editing intervals (7.3), before rename/move/trash,
  on window close and every quit (`before-quit` holds the quit while packing), on system suspend, on vault switch.
  Leftover working copies of a vault are recovered (7.5) 3 s after it opens, and before a session reopens.

### 7.2 Android tablet and Kanti+

- The same model, in the shared core (`FanoteWorkspace` plus `FanoteOverlayIo`, which redirects the editors'
  side-page, worksheet and ink-record paths into the working copy, so `NoteStore` and the editors work unchanged).
  Working copies live in `noBackupFilesDir/fanote-work/<vault hash>/` on the tablet and in
  `noBackupFilesDir/fanote-work/` in Kanti+ (one store), never in the cache, which the system may purge.
- Sync always reads the real files in the vault, never the overlay.
- Packs happen (timings in 7.3):
  - when leaving the note;
  - after the idle pause (10 s; 60 s for archives over 32 MiB) and at least every 2 min (10 min);
  - when the process goes to the background (`ProcessLifecycleOwner` `ON_STOP`, in a `NonCancellable` coroutine,
    with an expedited WorkManager job as a fallback);
  - on recovery at the next start (an unreadable session directory is kept and reported, never deleted).
- Every pack is streamed to a temp file, read back (CRC of every entry plus the content hash), fsynced and moved
  atomically; nothing is rewritten when nothing changed.
- A working copy left on disk is checked before it is used again (`repairLeftover`). The unpacked files are not synced
  one by one, while `session.json` is, so after a power cut or a forced restart a file can come back empty, short,
  zeroed in blocks or missing. Such remains, in a file `session.json` does not know as written by the app, are no edit:
  they are taken from the archive again, and real edits of other entries are kept and packed. An entry that neither a
  save nor a power cut explains goes into a conflict copy and the archive is not touched. When the note itself is gone
  too, the working copy stays.
- Writes go through `VaultIo`: `DirectoryVault` writes atomically, and `SafVault` writes the full archive to its
  journal before the in-place write.

### 7.3 Timings

Desktop and Android use the same values but for the first pause: a pack no longer blocks the desktop, so it follows sooner.

| Event | Action |
|---|---|
| Each edit | written to the working copy (today's autosave cadence and debounce, unchanged) |
| 4 s without edits (Android: 10 s) | pack, keeping the old preview (stale). Archives whose stored data exceeds 32 MiB: 60 s |
| Continuous editing | pack at least every 2 min (≤ 32 MiB stored data) or every 10 min (larger) |
| Scan of a sync cycle (desktop) | pack copies of at most 32 MiB not edited for 2 s, or, unless text was saved in the last 10 s, with edits older than 10 s. Saved ink starts a cycle soon after the pen rests (SYNC.md). A save of the page statistics alone is no edit here |
| Note closed, or another note takes its place | render the preview if stale (10 s budget), then pack |
| Before rename, move, trash, share, export or "Inhalt anzeigen" of the note | pack (no preview wait) |
| App quit, window close, logout, system suspend (`powerMonitor`), vault switch | pack every dirty session. The desktop holds the quit for up to 15 s in total (a hard limit, also when one pack hangs); previews only if time remains. A copy not packed in time stays on disk and is packed by the crash recovery at the next start |
| Remote change for an open note | clean session: apply to disk, reload the working copy. Dirty: deferred, as today (`isPathBusy`), and merged at the next pack (7.5) |

Since the working copy persists, a longer interval risks nothing except sync latency. The intervals bound
re-uploads of large archives (risk 0.2).

### 7.4 Atomic save and the previous version

- **Write.** A temp file `.fanotes-<pid>.<hex>.tmp` goes in the same folder (`O_EXCL|O_NOFOLLOW`), then fsync, then
  rename over the archive (`renameWithRetry` on Windows), then fsync of the folder (`writeFanoteFile` in
  `electron/fanote-store.cjs`); Android `DirectoryVault` does the same. Entries of 256 KiB and more in all are packed in
  a worker thread (`electron/fanote-zip-pool.cjs`), so a note with much ink does not hold up the main process.
- **Verify.** Before the rename, the new archive is read back from disk (`openFanote` + CRC of every entry). A writer bug
  cannot replace a good note with a bad one.
- **What did not change is copied** (desktop). When the archive on disk is still the one this session read or wrote last
  (size, time and inode), stored entries from 1 MiB on whose file in the working copy is as it was unpacked are copied
  from the old archive to the new one in pieces, with their CRC and SHA-256 checked on the way; the PDF of a note is
  never in memory for a pen stroke. The file is read back whole and compared with what was sent, and its entry list,
  manifest and every other entry are checked. The bytes are those `writeFanote` makes. An entry whose checksum is wrong
  in the old archive is not copied: the pack starts again from the working copy.
- **Another program wrote meanwhile** (desktop). The app's own writes and its sync share a queue per path; Syncthing, a
  cloud folder, the folder sync service or another computer on a network drive do not. Right before every attempt to
  rename, the archive is compared with the one the pack was made from (size, time and inode, then SHA-256). When it is a
  different one, it stays, and the pack starts again from it (7.5 step 3). An archive that is gone or cannot be read
  counts as changed too: the pack starts again, finds no file and writes the note back as such. At most three times;
  after that the working copy stays dirty for the next pack.
- **Previous version.** The replaced archive goes to the local history
  (`.fanotes/history/<sha1(archive path)>/<id>.fanote-snapshot`, the last 30, listed in `fanote-index.json`) as a
  **thin snapshot**: every entry except `document.pdf` and `preview.pdf`. Packs of a note being edited cut one at most
  every 10 minutes. `document.pdf` is stored once per folder and version of the PDF. The index records its hash so a
  restore can re-attach it; when the snapshot that carries it is pruned, it hands the PDF on to the oldest one that still
  needs it, and stays until that worked. History stays local (not synced, unless the existing "sync
  history" option is on), as today. Saves of the note text also keep recording the existing per-path text history.
  Snapshots of one folder are written one at a time, the file before the index and the index before old files go; a
  snapshot file the index does not name (or a damaged index, kept as `fanote-index.unreadable.json`) is found by the
  files. Index entries also carry `created` and `kind` of the note. The limit of 30 counts the versions of this note
  (`created`), not those of another one that had the path before.
- **Text versions** (`electron/note-history.cjs`, rules in `noteHistoryPolicy.mjs`, cases for the desktop and the tablet in
  `scripts/fixtures/text-version-cases.json`). An entry of `index.json` may have `noteCreated`: the `created` of the
  `.fanote` it was saved from, as its manifest writes it. Loose notes and older apps write none; a date that cannot be read
  counts as none; two dates of the same moment are the same note. Every rewrite keeps the fields it does not know. The
  clean-up (12-hour versions go after two days, weekly and forced ones stay) never takes the newest version of a note;
  thins entries without `noteCreated` for themselves and keeps the newest of them; leaves those of another note alone, and
  they do not count for when this note keeps its next one; and does nothing for a note that is not certainly there.
  Trashing a note leaves them. When a note comes to a path where versions of a gone one lie (a move, or an undo after
  another note had the name), those go into a folder of their own: its name is not the hash of the `path` in its index,
  it is never cleaned up and always listed as "versions without a note".
- **Whose version it is** (`electron/fanote-history.cjs`). A rename or move in the app takes the folder along. A folder
  left under a former path (older versions, a rename on another device or in a file manager) is shown with the note that
  has the same `created` and kind, when exactly one archive of the vault has it (conflict copies apart) and its own
  versions do not alternate in time with those of the folder; it is read where it is, nothing is moved. When a folder of
  the vault does not answer, nothing is proven. A version under a note's path that is surely another note's (its date and
  the note's are both readable and differ; archive: `created`, text: `noteCreated`) is not in that note's history. It and
  every other history are listed as "versions without a note", under the old name. Without such a date it stays with the path.
- **Restore.** In place: text and handwriting, plus pictures the note no longer has; the current state is kept first,
  whatever its size (up to 128 MB, else the restore stops). As a new note: every entry, each checked against the manifest,
  with the PDF from the snapshot that holds it and a `created` of its own. Deleting a note leaves its snapshots.

### 7.5 Crash recovery and archive-level conflicts

At start, and before a session reopens, every session directory is checked:

1. Clean and archive unchanged: delete the session.
2. Dirty, and the archive on disk is still `archiveSha256` (nothing else wrote it): pack. This is the normal crash
   case: nothing is lost, at most the last few seconds were not yet packed.
3. Dirty, and the archive changed meanwhile (sync pulled a newer version, or an external edit): run a three-way
   merge per entry against `base/`:
   - an entry changed on one side only: take that side;
   - `note.md`/`note.famd` changed on both: the existing strict merge (`autoMerge.ts` `mergeNoteStrict`);
   - `preview.pdf`: either side, marked stale.
   - If anything cannot be merged losslessly: keep the archive as it is and write the working copy as
     `<Name> (Konflikt <device> <YYYY-MM-DD HH-mm>).fanote` next to it, listed in Settings → Konto & Sync like other
     conflict copies. **Both versions are kept; nothing is dropped.**
4. Session directory unreadable: keep it, and log and report it in the diagnostics. It is never deleted
   automatically (when its note is opened it moves to `kept/` and the note opens from the archive).
5. Dirty, but the pack fails (archive locked or unreadable, disk full): the working copy stays. When its note is
   opened, the working copy is opened as it is (still dirty) instead of a fresh extraction.

**After a power cut** (or a forced restart) the unpacked files are not trusted. They are not synced one by one when a
note opens, while `session.json` is, so a file can come back empty, short, zeroed in blocks or missing. Before step 1,
every entry that is not the one the note was opened with is judged. `session.json` lists the files as they were unpacked
(`unpacked`: size, time, inode). The app drops that stamp itself, after a save is synced and before a file is removed, so
only a file that still has it can be damaged: when it holds nothing the original does not hold, it is taken from the
archive again. Every other entry is an edit,
whatever it looks like (a picture with blocks of zeros, text cut short by an undo, statistics the last pack did not
write), and is kept and packed. An
unpacked file with content that neither a save nor a power cut explains goes into a conflict copy and the archive is not
touched. When the note itself is gone too, the working copy stays.

A `session.json` of the desktop versions up to 2026.12.2-beta.4 has no `unpacked`, only `fileState`, which holds saved files too.
From such a record a file only counts as damaged when no save can have left it so: it is shorter than recorded though its inode
and time are the recorded ones, or it has blocks of zeros and its time lies within the unpacking (between the birth of `entries/`
and `openedAt`), and in both cases the rest equals the original. A missing file counts as removed, except the one entry
the kind cannot do without (`document.pdf` of a PDF note).

**Killed while the archive is written.** Before the archive is replaced, `session.json` names it (`pending`: its hash, the
hashes of its entries, and which entries came from the other side). An archive with that hash at the next start is our own,
not a change from elsewhere, and becomes the merge base.

Recovery of a directory runs under the archive's lock, so a note opened while the start-up recovery runs waits for
it instead of recovering it a second time. Working copies are kept per vault path; when a vault was moved or
renamed, recovery also looks at the other vault work folders: a working copy whose old vault root no longer exists
moves to this vault when this vault holds the same archive (same relative path and manifest `created`), and is then
recovered as above. A root that may only be offline (its parent folder is gone too, or it is a drive root) is left
alone. The move names the new path in session.json before renaming the folder, so a crash in between loses nothing.
A conflict copy is written once per working-copy state and archive version: when the reload after it fails, later
packs retry the reload instead of writing more copies.

Sync uses the same rules for two devices that changed the same `.fanote` (sections 8.3 and 8.4).

---

## 8. Sync, guards and conflicts with `.fanote`

Phase 2/3 changes. The protocol and the server are unchanged, apart from 11.2.

1. **Scope.**
   - TS `isNoteSyncPath` and the Kotlin path rules count `.fanote` as a note, never as an attachment.
   - Working-copy directories, the migration journal and `.fanotes/legacy-backup/` are never synced (new
     `SKIPPED_INTERNAL` entries).
2. **Kinds and guards.**
   - `noteSyncKind` for `.fanote`:
     - `unreadable` if `openFanote` fails or the main entry fails its integrity check (famd CRC). Never uploaded,
       never overwritten.
     - `blank` if the main entry is blank by today's famd rules and there is no `document.pdf`.
     - otherwise `present`.
   - The shrink guards compare archive sizes as today. Removing a stored PDF is a severe shrink, as it should be.
   - Cleared-note markers apply to the `.fanote` path.
3. **Identity.**
   - Two `.fanote` files with equal `contentHash` are the same note: the server version is taken and no copy is
     made. This replaces the canonical/identity hashes. Page statistics are not in the archive; they stay local.
   - The same holds when a text entry is the same note as another writer stores it (the desktop and Android order
     the keys of an ink page differently): `sameFanoteContent` compares such entries value by value, also without
     a merge base (2026-12-09).
4. **Merge.**
   - The desktop keeps a merge base per `.fanote` with the manifest and the small entries only (no PDF or preview;
     8 MiB cap as today).
   - Both sides changed: the entry-wise three-way merge of 7.5. Otherwise a whole-archive conflict copy
     `X (Konflikt …).fanote` (one file, the family can no longer split).
   - A side made at another time (`created`, later or earlier) than the merge base is another note that took the name: never
     merged, always the conflict copy. Exempt: a date this device recorded for the same note (SYNC.md, "A new note under a freed
     name"), a date that cannot be read, the task list and the calendar.
   - Kotlin has no text merge today and keeps producing conflict copies, which is safe.
5. **Preview-only changes** lose silently (6.3).
6. **Size.** `MAX_FILE_BYTES` comes from the server (`usage.maxFileBytes` of `GET /account`, or the public
   `GET /limits`, 1 GiB since 2026.12.1 (256 MiB before), decision 0.5). It counts **ciphertext**: plaintext + 28 bytes must
   fit. Without the field the old 100 MiB applies. A larger file is listed as not synced and never sent.
   - **One request** (review 2): a file must fit one request, `min(server limit, maxSingleRequestBytes)` (90 MiB when
     `/limits` does not say), unless the server advertises the chunked upload (`chunkedUpload` in `GET /limits`); then
     the server limit applies and large files go up in chunks (below). The conversion uses the same limit for
     `maxArchiveBytes` (11.3), so no archive is written that could never be uploaded.
   - **The public limit is lower; chunking is the answer.** `fanotes.fasrv.ch` is behind Cloudflare, which refuses
     any request body over ~100 MB with its own HTML `413` before nginx is reached. The desktop therefore sends large
     files as a chunked, resumable upload (server: `fanotes-site` PR #1689; not behind the format flag, it is for every
     file):
     - **Limits** from `GET /limits`: `maxSingleRequestBytes` and `chunkedUpload { minBytes, chunkBytes,
       maxChunkBytes }`. Chunked uploads are used only when the server advertises `chunkedUpload`; fields it lacks fall
       back to 16 MiB / 32 MiB / 90 MiB. No request body is ever larger than `maxSingleRequestBytes`.
     - **Above `minBytes`** (or after a non-JSON `413` on a plain PUT, the proxy's page), when advertised: `POST /files/:id/uploads
       {size}` with the PUT's headers (`If-Match` base, `X-FaNotes-Sha256`, meta, blank/clear flags), then the chunks
       one after another as `PATCH …/uploads/:uploadId` with `Upload-Offset` and `X-FaNotes-Chunk-Sha256`, then
       `POST …/complete`. Below `minBytes` a plain PUT as before. At most one upload per file at a time.
     - **Resume.** `{ path, fileId, uploadId, size, sha256, baseRevision }` (and the nonce, so the same plaintext
       gives the same ciphertext) are stored in the sync state before the first chunk. After a stop, a crash or a
       lost connection the next cycle asks `GET …/uploads/:uploadId` for the offset and sends only the rest.
     - **Faults.** A lost PATCH answer: the chunk is sent again (the server answers 200 for bytes it already holds). A
       `409 offset`: continue from the server's offset. `400 chunk-hash`: the chunk again (nothing was stored). `404`
       (expired or swept): a new upload. A local change, or a moved base: `DELETE` the upload and start a new one
       with the new bytes.
     - **Complete** is judged like the PUT: `409 stale` becomes a merge or a conflict copy, never an overwrite; a
       guard refusal the same as for a PUT. A lost complete answer is repeated; a `409` whose entry has this file's
       SHA-256 and size is this upload, and its revision is adopted (no second upload).
     - **Status:** the sync status shows the share of the running upload (`· 42 %`).
     - **Shares** (`/shares` file uploads) have no chunked route: a file above `min(shareMaxFileBytes,
       maxSingleRequestBytes)` stays on the device with a clear message.
     - Android uses the same protocol (`ChunkedUpload.kt`). Long uploads may still meet the proxy's response timeout per
       request; chunks keep each request short.
   - **A `413`.** A proxy's HTML page on a plain PUT switches that file to the chunked upload; on a chunk, the
     chunk size is halved (down to 1 MiB). The server's JSON `413`, or a proxy page that still comes at the smallest
     chunk, means "too large" for this file. The desktop (`engine.ts`) then lists the file with a clear reason (the server's sentence, or "Zu groß für die Verbindung zum
     Sync-Server…" for a non-JSON answer), never changes or drops the local file, goes on with the other files, and
     does not send a file at least as large as the smallest refused upload again for 6 hours, so a large file is
     not re-uploaded on every cycle. Android: to do (it should do the same).
7. **Rename and move** are one file, so `pendingRenames` covers them. The `pdf-ocr`/`page-text` sidecars move as
   today (`rewritePdfOcrSidecars`), now keyed by the `.fanote` path.
   - The app shows an archive note under its logical path (`A/X.md`), but sync tracks the file on disk. A trash,
     rename or move marks the tree entry's `archivePath` (`A/X.fanote`) deleted; the engine also maps a logical path
     it does not track to the tracked `A/X.fanote`. Otherwise the archive counts as "vanished" and comes back.
8. **The format gate on the client** (review 1). The engine sends archives, and the deletes of legacy notes that a
   local archive of the same stem replaced, only while the account's migration state closes the server's gate
   (`leader-leased`, `converting`, `converted`, `reverting`; `GET /formats/fanote`, asked at most once a minute and
   updated by every migration step). Before, they wait (`formatHeld` in the sync state, not a failure), so an old
   client never receives a file it cannot read or loses a note it can. A legacy note that vanished next to its
   archive without a delete mark is neither downloaded again (a duplicate) nor deleted; the conversion marks the
   ones its journal removed (11.3).
   - **Deletes wait for their archive** (review 2): even with the gate closed, the delete of a legacy note that a
     local archive replaced goes out only once every archive of that stem is tracked with the bytes on disk (it was
     uploaded and not refused). An archive refused by a proxy `413`, a `507` or any failure keeps the legacy files on
     the other devices; the deletes follow in the cycle in which the archive arrives. They count in `formatHeld`.
     The same goes for the parts of the note in `.fanotes/`: the other devices still show it from its old files. Side
     pages (`pdf-side/`) wait with their PDF. A picture (`worksheets/<id>.*`) waits for every archive that is not
     confirmed and holds a `pictures/<id>.*`. When no such archive holds it, nothing owns it and it is deleted. An
     unconfirmed archive that does not open may hold any picture: pictures wait for it until the file is a day old.
   - The sync status shows `formatHeld` ("N Notizen im neuen Format warten"), and Settings explains why.

---

## 9. Shares, live editing, server pages

- **Link shares:** the desktop reads entries with the core library and builds the same records. The server and
  `share-files.mjs` are unchanged: they still receive PDFs and pictures, never archives (`share-files` accepts only
  pdf/png/jpeg/webp/gif). Joiners write `.fanote`
  once their vault has migrated, legacy files before.
- **User shares, v1:** shares stay legacy (0.1). The conversion never touches a shared root or `Mit mir geteilt/`, and
  a share never sends the delete of a legacy file that a local archive of the same stem replaced (the other side
  would lose the note). A note that was converted before it was shared has only its archive on disk (the tree names
  it `X.md`): the share family of a note therefore includes `X.fanote`, so the archive itself is shared and both
  sides' edits travel as whole archives (2026-12-18; before that such a share was empty). The design below is for a
  later version.
- **User shares, later:** decision 0.5. The share family becomes `{X.fanote}` once both accounts have migrated; until then
  the owner's app sends the legacy family and converts the recipient's edits back. The server cannot convert
  (ciphertext only); every share object carries `formats.fanote = { owner, recipient, wire }`, and `wire` is
  `fanote` only when both accounts are `converted`. The owner app re-reads `GET /shares` before each send and, when
  `wire` changes, re-sends the family once in the new form and deletes the old files of the share. The recipient
  keeps the family the share holds. The per-file share limit is 256 MiB (`shareMaxFileBytes`, was 50 MiB); the
  per-share and per-account totals are unchanged. `POST /users/lookup` returns the other account's state.
- **Live editing** is unaffected: Yjs state, presence and relay are file-agnostic. `publicShareLive` and
  `sharedNotePage` read and write through the working copy (7.1); a bound note that is not open is packed by the
  live module after its write, with the same timings.
- **Server web pages:** `share/` and `viewer/` render records and raw PDFs, unchanged. kanti-web `/notes/` gains
  read support through the TS core (phase 2); until then it ignores `.fanote` files.

---

## 10. Search, metadata and everything keyed by path

- **Indexes** read `.fanote` through the core library:
  - the desktop main search index (`vault-search-index.cjs`), the renderer document index (`docSearch`), OS search
    sidecars, Android `DocIndex` and Kanti+ FTS;
  - fingerprint: size + mtime of the `.fanote`, plus the `pdf-ocr`/`page-text` sidecars;
  - text from `note.md`/`note.famd` (prose, `searchTranscript`, text boxes), `side-pages.famd`, and the PDF text of
    `document.pdf` (read in place, it is stored).
- **Keys.** Page stats, heading folds, paper view, reading spot, colors and subject books keep their path keys: the
  logical path (2.7), so nothing is re-keyed.
- **Desktop main search index** (phase 2): an archive is listed under its logical path; its text is read from
  `note.md`/`note.famd` with positioned reads of just those entries (`fanote-store.cjs` `readFanoteEntries`), never
  the PDF. Story archives are indexed per `.md` entry.
- **OCR records** of a PDF inside an archive (`pdf-ocr`, `page-text`) use the PDF's size and a content stamp
  (the first 48 bits of its SHA-256, `stableDocumentMtime`) instead of the file mtime, which changes on every open of
  a working copy. The stamp is the same on every device.
- **AI access (local MCP server):** lists and reads archives under their logical paths (text, handwriting, PDF
  companions, stories, Hausaufgaben, Kalender) and never writes them; it refuses to create a plain file that would
  hide an archive.
- **Calendar.**
  - `notePath` values with legacy extensions resolve through the stem fallback and the alias map (2.3).
  - The migration leader also rewrites them in `Kalender.md`, the only synced data file that holds note paths.
- **Trash:** one file. The desktop's system trash and undo copy, and Android's `.fanotes/trash`, need nothing new.
  Worksheet pictures now go with the note instead of being orphaned.
- **Office originals:** `findLinkedOfficePdf` also looks at PDF notes stored as archives (by their logical
  `Stem (Word).pdf` names); `officeSource` stays in the famd payload.

---

## 11. Migration

### 11.1 Principles

Older desktop, Android and Kanti+ versions in the field must never lose a note. Conversion:

- starts only when every device of the account can read `.fanote`;
- keeps every old file in a recoverable backup;
- is resumable and idempotent;
- can be undone.

Release order:

1. **Server deploy** of the capability record and the gate (11.2). No behaviour change for old clients.
2. **Capable release.** Desktop, tablet and Kanti+ read and write `.fanote` and report `fanote1`. New notes are
   still created in the legacy format, and **no conversion runs**. The web app and kanti-web ship with the server
   and gain read support.
3. **Migration release** (or a server-side switch in the capable release), once the device table shows most
   accounts are ready.

### 11.2 Server addition (deployed)

The server part is deployed (`fanotes-site`, `sync-api.mjs`). The full reference is the server's API note; this is
what the clients rely on. Errors are `{ error: "<German sentence>", reason?: "<code>", … }` with the sentence
localised by `Accept-Language`: clients branch on the status and `reason`, never on the text.

**Client header.** `X-FaNotes-Client: <product>/<version> (<platform>); formats=fanote1` on every request,
including `/login` and `/register`:

- `product`: `desktop` | `tablet` | `android` | `kantiplus` | `web` | `kanti-web`; `version`: digits and dots with
  optional `-pre` / `+build`; `platform`: `linux` | `windows` | `win32` | `macos` | `darwin` | `android` | `ios` |
  `web`. `formats` is a comma list of lowercase tokens; at most 256 printable ASCII characters, one header.
- A **malformed** header gets `400 { reason: "client-header" }` on every route, so clients reduce their values to
  what the grammar accepts (or send no header). A missing header means an old client.
- `formats=fanote1` means "this build reads and writes `.fanote`", independent of its migration flag.
  - Android (tablet and Kanti+) sends it from every capable build. With its flag off it edits archives only once
    the account is `converting`/`converted` (otherwise it could not edit them at all).
  - The desktop sends it from every build that reads and writes archives, whatever `experimentalFanoteFormat` says
    (lead decision after review 1): a flag-off desktop does read and edit archives, and without the header it
    would block `ready` and then meet the 426 gate. The web build sends no desktop header.
- The server keeps the parsed header per device (`devices[].client = { product, version, platform, formats,
  seenAt }` in `GET /account`), written only when it changes. The 426 gate is decided per request from that
  request's own header, never from the record.

**Limits.** `GET /limits` (public): `{ maxFileBytes: 1073741824, encryptionOverheadBytes: 28, maxFiles,
quotaBytes, newAccountQuotaBytes, shareMaxFileBytes: 268435456 }`. `maxFileBytes` counts ciphertext and is also in
`GET /account` → `usage.maxFileBytes`. The proxy in front of the public host takes less (8.6). A single request may
run up to 30 minutes on the server.

**Migration state.** `GET /formats/fanote` returns `{ state, migrationId, epoch, enabled, gate, leader, leaseUntil,
leaseActive, youAreLeader, leaseMs, progress, ready, liveDays, blocking[], devices[], …timestamps }`;
`GET /account` carries the short form `formats.fanote = { state, gate, ready, enabled, leader, leaseUntil,
youAreLeader }`. States and their meaning in this document:

| Server `state` | This document | Gate (426 for clients without `fanote1`) |
|---|---|---|
| `none`, `pending` (an account that asked to convert) | off | open |
| `leader-leased` (claimed, nothing converted yet), `converting` | converting | closed |
| `converted` | on | closed |
| `reverting` | convert back running (11.5) | closed until `done` |

A **live device** has a session that has not expired and was seen within `liveDays` (90). `ready` is true when
every live device reports `fanote1`; `blocking` lists the others (`no-client-header` / `no-fanote1`) with name,
platform, product, version and last seen. The UI shows them with "Aktualisieren oder abmelden"
(`DELETE /devices/:id`, unchanged).

**Steps** (all `POST /formats/fanote/<step>`, idempotent, each returns the state view; every step needs
`formats=fanote1` in its own header, else `409 not-capable`; refusals are 409 with `reason` and the view):

| Step | Effect |
|---|---|
| `request` | `none` → `pending` (optional) |
| `claim` | from `none`/`pending`, needs the server switch and `ready` (`disabled` / `not-ready`): → `leader-leased`, caller is leader, new `migrationId`, lease `leaseMs` (15 min). **The gate closes here.** In a leased state: renew by the leader, `lease-held` for others, handover after the lease expired (`epoch` + 1) |
| `heartbeat` | the leader renews the lease, at least every `leaseMs/3` |
| `progress {done, total}` | stores progress and renews; **the first call moves `leader-leased` → `converting`**; must come before the first archive is written |
| `release` | the leader gives up: `leader-leased` → `pending` (gate opens); `converting`/`reverting` keep their state without a leader |
| `done` | `leader-leased`/`converting` → `converted`; `reverting` → `none` (gate opens) |
| `abort` | `pending`, or `leader-leased` before any `progress` → `none`; later `use-revert` |
| `revert` | `converting`/`converted` → `reverting`, caller is leader, `epoch` + 1 |

Other reasons: `not-leader`, `no-lease`, `reverting`, and 400 `progress`. The steps are limited to 1200 per account
and hour (429 with `retryAfter`), so `progress` is sent per batch, not per note. Removing, signing out or evicting
the leader device drops its lease. State changes are pushed to open `GET /events` streams as `event: formats`
(`{"fanote":{"state","leader","epoch"}}`); clients re-read `GET /formats/fanote` on it (Android re-reads hourly and
at start for now).

**Gate.** While the gate is closed, `GET /changes` and every `/files/…` route (including revisions, restore and
resumable uploads) from a request **without** `fanote1` get:

```
HTTP 426   X-FaNotes-Rejected: format
{ "error": "Dieses Konto verwendet das neue Notizformat. Bitte FaNotes aktualisieren, um weiter zu synchronisieren.",
  "reason": "format", "required": "fanote1", "state": "converting" }
```

Nothing is read or written. Sign-in, account, devices, `/formats/*`, `/events` and shares are not gated, so the user
can still remove an old device. Old desktops end the cycle with status `error` and show that sentence, then retry on
the normal interval with their files untouched; old Android builds treat 426 as non-transient. Capable clients
treat 426 as "update needed": the cycle ends, no fast retry, files untouched (desktop and Android, tested).

**Server switches** (environment): `FANOTES_FANOTE_MIGRATION=1` lets `request`/`claim`/`heartbeat`/`progress` move a
conversion forward (off: headers are recorded, `abort`/`revert`/`done`/`release` still work, no new gate can start);
`FANOTES_FANOTE_LEASE_MS`, `FANOTES_FANOTE_LIVE_DAYS`, `FANOTES_SYNC_MAX_FILE_BYTES`, `FANOTES_SHARE_MAX_FILE_BYTES`,
`FANOTES_REQUEST_TIMEOUT_MS`.

### 11.3 Conversion (the leader device)

1. **Preconditions.**
   - Only a vault that never synced converts without the server. A vault that ever had an account (a sync state,
     or the marker a sign-out leaves) converts only signed in with cloud sync on; an expired session, a sign-out or
     sync turned off never makes it "local" (review 1).
   - Before the claim, without touching anything: a full sync cycle, the shared roots (fresh from the server; not
     known for sure means wait), the free space and the plan (`preflight`: sizes only). Nothing is claimed when one
     of them fails.
   - `claim` succeeded (the gate is closed, 11.2) and a full sync cycle finished after it: no pending uploads, no
     notes held for 409s. Old clients are refused from the claim on, so nothing new can arrive from them.
   - Any failure after the claim sends `release`: before the first converted note the state goes back to `pending`
     (gate open); after it the lease is free and this or another device continues.
   - `progress {done: 0, total: N}` is sent **before the first archive is written**, `progress` after every
     batch, and a `heartbeat` at least every `leaseMs/3`. On `not-leader` / `no-lease` the leader stops writing
     and re-reads the state: if the lease merely expired it claims again and continues idempotently (step 6),
     otherwise another device took over and it becomes a non-leader. `abort` is allowed only before the first
     `progress`.
   - Free disk space of at least 1.2x the size of the notes and once more the largest of them (its backup copy).
   - Every open note has been packed or saved.
2. **Plan.** Walk the vault and group families:
   - `X.md`(+`X.famd`) → markdown;
   - `X.famd` alone → famd;
   - `X.pdf`(+`X.famd`, +side pages) → pdf;
   - worksheets and ink assets by their markers.

   - `X.story/` (folder) → story (3.1);
   - `Hausaufgaben.md`, `Kalender.md` → markdown like any other note;
   - shared roots and `Mit mir geteilt/` are skipped (0.1, v1); a note under a share made after the plan is left
     alone (`excluded`);
   - a note bigger than what this device can upload stays legacy (as an archive it could never sync): the server's
     per-file limit, and one request unless the server offers the chunked upload (8.6).

   Skip `.fanotes/`, attachments and files held by name rules. Conflict copies are notes and are converted with
   their names.

   **Collisions:**
   - More than one of `X.md`, `X.markdown` and `X.pdf`: "Whose `X.famd` is" below says who takes the `.famd`; the others
     get `X (2).fanote`, `X (3).fanote`. When the answer is unclear, nothing of this name is converted: the texts, the
     `.famd` and the PDF stay as they are and are listed as unclear (11.6). Other notes do not wait for them, and the name
     is not tried again on a timer: only when one of these files has changed, or at the next start.
   - `X.famd` with a `pdfFrame` or an `ink.pdfLayout` beside a text that does not claim it, and no `X.pdf`: copied before its PDF. The text is
     converted without it. It stays loose and holds up nothing: when the PDF comes, both become one archive, and until then
     the importer lists it as unclear (11.6). Pictures it shows stay too.
   - An existing `X.fanote`: numbered name.

   **Whose `X.famd` is.** The question is asked only where a text note has the name of `X.pdf` (here or on its way), or of
   a `.famd` with a `pdfFrame` or an `ink.pdfLayout`, a damaged one or one of a newer format. It does not belong into every save: a note that names the drawing of its
   `X.famd`, and whose file says nothing of a PDF, is known by the bytes the save has read anyway. A
   rename, move, delete, trash, duplicate or share of a note with an `X.famd` reads that file once, inside the lock, right
   before the change.

   Where it arises, it is one question, asked by everything that shows or writes a `.famd`, converts, imports, renames,
   moves, deletes, trashes, duplicates or shares it (`companionOwnerOf` and `foreignCompanion` in
   `electron/fanote-import.cjs`, `famdOwner` on Android, and the same in the web app). The answer is a text note, the PDF,
   or unclear. The PDF gets the file only on positive evidence; in doubt the text note keeps it. Cases as data:
   `scripts/fixtures/famd-owner-cases.json`, one list for all apps. **Built in part on Android:** shares ask it (2.5),
   the conversion, the operations of 11.6 on the files (rename, move, delete, trash, duplicate) and the saves of a text
   note: its text goes into `X.md` alone while `X.famd` is not its own, and a stroke makes the copy first. Showing,
   searching and writing on the PDF ask it too (11.6, "A PDF on Android"). The first stroke in a note whose `X.famd` is the
   PDF's does not stop there yet (it makes the copy as well).

   - The name: same folder, same stem after NFC and lowercase. Its text notes: `X.md`, `X.markdown` and the typed archive
     `X.fanote` (its `note.md`).
   - Typed text: a text without its hidden `<!-- fanotes-… -->` comments, trimmed.
   - A note claims the `.famd` when it mirrors it (equal after CRLF → LF and trim, and not empty), or has an ink line
     whose id the `.famd` carries, in its text or as `ink.id`.
   - **Cannot be read** (an I/O error, not downloaded yet, too large to look at) and **damaged** are two things. A damaged
     file was read and holds zero bytes, or names a payload that cannot be understood. A payload of a newer format (a
     schema or a header after v2) is not damaged: its text alone is judged. No app that does not know the format writes it
     anew, converts it, copies it into a duplicate or sends it.

   The first step that fits decides:

   1. A transfer of a text note of the name, of `X.famd` or of `X.pdf` is pending, or the listing of the folder or one of
      these files cannot be read: **unclear**. Where it is only a transfer and a note claims the `.famd` as it is on disk
      now, that holds for the PDF's side alone; the note's side is that of step 3. Not where the claim contradicts the file
      itself (step 3): then it is unclear for both, whichever file of the name is on its way.
   2. There is no `X.famd`: the **note**; without a note, the **PDF**. A damaged one beside a text note: **unclear**,
      before any claim, even where its text mirrors the note, because nobody may write into it.
   3. A note claims it: **that note**. A mirror counts before an ink line, then `.md`, `.markdown`, `.fanote`. But where
      the file has a `pdfFrame` or an `ink.pdfLayout` as well, and `X.pdf` is here or on its way, the two contradict each
      other: **unclear**. Typing into `X.md` used to write its text and ink line into the PDF's file, so the claim proves
      nothing there. The note that claims it takes it along with a copy first (11.6). Without `X.pdf` the claim holds: a
      note that was brought back alone does not wait for ever. A claim on a file of a newer format counts as such a
      contradiction beside the PDF, since what the file says of the PDF cannot be read. Without `X.pdf` the desktop and
      the web app say **unclear** also where a step gives a file of a newer format to a note; what may be done with it
      is the same row of 11.6 either way.
   4. There is no text note: the **PDF**; without `X.pdf` the `.famd` is a note of its own.
   5. It has a `pdfFrame`, and no typed text of its own or no `X.pdf` here: the **PDF**.
   6. There is no `X.pdf`, and it has no `ink.pdfLayout`: the first **note**. With one it is as with the PDF here (steps 7
      to 9), whether or not a transfer names the PDF: a note and the handwriting can arrive before `X.pdf` without the
      server's list naming it. So such a file is never a note's that does not claim it.
   7. It has typed text of its own: **unclear**.
   8. A text note of the name has no typed text (blank, or only an ink line): **unclear**.
   9. It has `ink.pdfLayout`: the **PDF**.
   10. Else: **unclear**.

   Step 9 needs the layout to be recorded. Kanti+ (on a new PDF), the desktop (from 2026.12.1) and the tablet app record
   it. The tablet app does so with a save that happens anyway, and never while a text note of the name is beside the PDF
   (looked up in the write lock, right before the write); a record that is there already stays. Handwriting of an older
   tablet app beside a typed note is unclear until then.

   The answer is formed again inside the write lock, from the files as they are before the write, right before every
   write, rename, move and delete. The answer from opening a note is good for showing only.

   **Handwriting beside a converted PDF.** "Converted" means: the journal or an import log of this device says that `X.pdf`
   of exactly this folder and stem went into an archive (and it was not converted back), or an archive of kind `pdf` has a
   name a conversion gives it (`X.fanote`, `X (PDF).fanote`, `X (PDF <n>).fanote`, `X (<n>).fanote`). `X.pdf` itself is no
   longer there. The same rules hold in a conversion that is resumed, in a later run and in the importer.

   1. An `X.famd` without typed text that no note of the name claims (step 3 above: neither the text it mirrors nor an ink
      line with its id) never goes into the typed note, also when `X.md` is the only file beside it.
   2. It replaces `note.famd` in the archive of the PDF when all of this holds: a record of this device names that archive;
      the archive still holds the same PDF (by hash); its `note.famd` is, by hash, the one this device put there; and the
      new file **contains everything** that entry has. Contains everything: the same typed text; every stroke, every text
      box, every mark, link, picture reference and every folded section with the same content; and every other field with
      the same value, also fields the reader does not know. Lists are compared as sets of whole items (two equal items
      count twice), never by id alone: a stroke that was moved or recoloured is another one. The size and origin of the
      page (`sourceWidth`, `sourceHeight`, `sourceOriginX`, `sourceOriginY`) and `pdfFrame` must be the same, and missing
      in both or in none, since they say where the strokes lie. In doubt the answer is no: either file is damaged, cut off,
      full of zeros or of a schema or header version the reader does not know, or a page number of side pages is there
      twice. Fields the reader does not know count at every depth, down to a single point. Not compared, because they are no content: `updatedAt`,
      `pageStats`, `inkHistory` and what the merge calls derived (`INK_DERIVED` in `src/lib/sync/autoMerge.ts`:
      `searchTranscript`, `transcriptUpdatedAt`, `transcriptMode`, `recognitionPreference`, `detectedRecognitionMode`,
      `mathSolverEnabled`, `mathSolverHistory`, `overlayQuality`, `overlayQualityZoom`). New items and new fields are welcome. The archive as it was goes
      into the backup before it is written, the new file does too, and only then the loose one goes. In every other case,
      also when something was erased, the file stays loose where it is and is reported as unclear. An archive without a
      `note.famd` contains nothing that could be compared: then the signs of 11.6 are needed (`pdfFrame`, or begun while
      the import ran), else the file stays loose as well.
      Side pages (`.fanotes/pdf-side/.../X.pdf.famd`) follow the same rule with `side-pages.famd`, page by page; no sign is
      needed when the archive has none yet, their path names the PDF. Side pages that stay loose are reported too: nobody
      sees them in that folder.
   3. When the archive is open or being saved, was changed since (its entry is not the one this device put there), is of a
      newer version, or cannot be read, nothing is written and the file stays loose. "Open" is looked at again in the next
      run.
   4. A note that is planned again (another of its files changed) while its `.famd` path holds a file that is not its own
      keeps its own handwriting: the new plan takes the `.famd` with the bytes it was planned with from the backup, and the
      new file stays loose. Not its own is a changed `X.famd` when the main file of the note is gone already, or when the
      other note of the name claims it (for a typed note: when `X.pdf` is beside it and it does not mirror the text). The new
      file is then decided on its own, by the claim of a note or by rules 1 to 3. If the backup does not have the planned
      bytes, they come from the archive written before. Side pages that were changed after `X.pdf` was gone and lack
      something of the planned ones are kept apart in the same way. The importer keeps no plan: until it has written the
      archive, a note is what its files are now, and what was written over stays in the backup of the run that was cut short.
      When such a note is not converted after all (given up after 3 tries, converted back before its archive was written, left
      out because it is in a share by now, or its main file is gone), its own files go from the backup back into the vault, and nothing is
      written over: to their place when it is free, the handwriting is known as the note's there and no other document has the
      name by now (below), else handwriting as a
      page of its own, `X (Handschrift).famd`, and side pages as `.fanotes/pdf-side/X (andere Fassung).pdf.famd`. Settings lists them.
      If that is not possible now, the run stays open. In a folder that is read-only by now they wait in the backup.

      The next plan of the note takes its own files again, but only while the main file is **still that note**: a PDF by its
      hash. A typed note may have been edited: it claims the handwriting (step 3 above), or at least half of its lines of the
      time it was planned are still there. Lines are compared trimmed and whole, and only those count that have a letter or a
      digit behind a list mark at their start (`^(?:[-*+]|\d+[.)])(?:\s+|$)(?:\[[ xX]\](?:\s+|$))?`): `- [ ]`, `1.` and `---` are
      in any two texts. When no planned line counts, the answer is no. Otherwise another document has the name by now and
      gets nothing of it: what was in the backup only goes into the vault as above, a copy that lies there stays, becomes a
      page of its own, and Settings goes on listing it. A copy the run put back at the old place, and nobody changed since, moves
      to such a name first. The same when the main file is replaced before the note is planned again.

      A copy nobody changed goes once the archive has it. Not while it is open in any column or window, or was saved less than
      15 s ago: the note waits then. The conversion holds the lock of the copy, and compares its hash and deletes it in one step
      under that lock, so that no save can come in between.
   5. The rules are the same with the roles swapped: the typed note keeps its own `.famd` when the PDF's ink is written over
      it, and ink a note claims goes into that note, whether its text is still loose or in its archive already, and whatever
      that archive is called.

   Each note is recorded in `.fanotes/fanote-aliases.json` (synced, merged per old path):
   `{ "v": 1, "aliases": { "old/path.md": "old/path (2).fanote" } }`. The entry is written and flushed right before the
   note's old files go (`electron/fanote-aliases.cjs`). A list that cannot be read is never written over. It is looked at
   before the first archive is written (and before the account is claimed): then nothing is converted, the run stays
   unfinished and says so, and the next one goes on once the list is back. When the list breaks during a run, the run
   stops at that note, whose old files stay. A run also adds the entries of notes converted by versions that recorded
   renamed notes only. An import that was killed and goes on after the old file was edited moves the old name from the
   archive of the older text to the one of the edited file.
3. **Journal** `.fanotes/fanote-migration.json` (local, written atomically every 20 notes):
   `{ id, startedAt, device, items: [{ legacy: { path: sha256 }, target, state: planned|written|verified|removed }] }`.
   A restart continues from the journal; an item whose legacy hashes changed since it was planned is re-planned.
   The list is never trusted alone: right before a note is converted, and again before its files go, its family is looked
   up as it is now. Handwriting, side pages, pictures or scenes made since, or brought by the sync, go into the note; a
   `.famd` whose PDF or text arrived later goes into that note. Files an interrupted run removed already come back from
   the backup first. A note saved less than 15 s ago, and on Android also one that is open, waits for a later pass or the
   next start.
   Later runs (straggler runs, 11.4) add their items to the same journal under their own `migrationId`, so convert
   back reverts every run. A run with nothing to convert writes no journal and no backup folder.
4. **Backup.** Every legacy file that will be removed or moved into an archive (notes, companions, side pages,
   worksheets) goes to `.fanotes/legacy-backup/<migrationId>/<original path>`, as a compared copy, never as a hard link:
   a program that writes into the original in place, until it is removed, must not change the backup. The original goes
   after its copy, so the extra space is that of one note. Other content of the same path gets a name of its own
   (`.alt-<n>/` or `found-<id>/`); a backup is never written over. The backup
   is not synced, is listed in Settings with "Wiederherstellen" and "Löschen", and is offered for deletion after 90
   days, never deleted silently.
5. **Per note:**
   - build the entries from the legacy bytes, byte for byte;
   - render the preview (30 s budget, else the placeholder of 6.3);
   - write `X.fanote` with `O_EXCL`;
   - verify: open it, read every entry and compare its SHA-256 with the legacy file → `verified`;
   - check the SHA-256 of **every** legacy file of the note, then delete them → `removed`. A file edited meanwhile
     removes nothing: the note is planned again whole, and the archive written from the old bytes goes into the
     backup (`edited-archives/`), so the edit converts under the note's own name instead of a stale twin.
   - The note itself (`X.md`, `X.pdf`) goes first, its `X.famd` last. An `X.famd` with other bytes that is found when the
     note itself is gone, or that repeats the text of the other note of this name, was **made since** (by that note, or by
     the sync). It does not get into this archive, and the archive is not made again because of it: that would take the
     note's own handwriting out of the vault. It stays loose and is converted, or taken in by the importer, as what it is.
     When another file of the note changed as well, the note is planned again with its own handwriting from the backup
     (rule 4 of "Handwriting beside a converted PDF").
   - A note that fails is tried again in the same run, at most 3 times in all; then it stays legacy (its archive,
     a duplicate of the files that stay, goes into the backup) until the user presses "Erneut prüfen". Later
     automatic runs do not plan it again, so no run, backup folder or Konflikt archive is added per start.
   - **Two drives.** The note is in a linked folder on a share, its side pages are in the vault, or the other way round. A file
     that was there when the note began and is not now, in a folder that is another one by now (`folderIdOf`), is on a share
     that went away: the archive found there is on the disk underneath and goes into the backup, and nothing is removed. No
     archive is made from the backup when the files are gone and no archive is there. When the vault itself went away, the run
     ends (`vault-away`), and its journal is not written anew. An archive goes into the backup only once all files of
     its note are back in the vault.
   - **Old files that cannot be deleted** (locked, or their share went away) after the archive was verified stay with their
     note. Every later run tries to delete them again first; they never get an archive of their own while they are unchanged.
   - **Android** removes in the same order: the note itself first, its `X.famd` last, and its list says `famdLast`. A
     list without it (older versions took a PDF's `X.famd` first, with the PDF still there): for a note whose archive
     such a run wrote, any `X.famd` with other bytes is new. The PDF and its side pages then stay beside a new drawing no
     text claims, and a text stays beside the drawing that repeats it, so that the two become one note. An `X.famd` that
     a converted note of the other kind of this name holds byte for byte is what is left of that note: it goes, and is
     not given to the file beside it. Writing a note out again (import of an `X.fanote`, convert back) writes over no
     side pages and no worksheet picture that lie there. A note planned again because another of its files changed, while
     its `X.famd` is not its own, keeps the handwriting it was planned with. Where a run goes on, an `X.famd` with typed
     text is never the PDF's. Beside a converted PDF of the name, an `X.famd` without typed text that no note claims, and
     one that a converted text note claims, stays loose and the run reports it: Android never writes it into an archive.
     Side pages saved after their PDF went go into its archive only when that certainly holds all it had; else they stay
     loose and are reported, and once the note is done they are also copied as a page of handwriting into the list,
     because Android shows side pages nowhere.
     Rule 4 of "Handwriting beside a converted PDF" holds here too for a note that is not converted after all and for
     the plan that takes its files again, with these differences. Android does not ask whether a folder is shared (it skips
     `Mit mir geteilt`), so no note is left out for that. Its settings keep no list of these pages: the run reports them,
     and a side-pages copy is also shown as a page in the list. Older handwriting is never taken where the note got newer
     of its own since (the older one then gets a page of its own first), and after "convert back" only while the copy still
     lies there unchanged. A note that goes on reads what it has in the backup alone
     from there into its archive and does not put it back at its old place first, so that a run that is cut off leaves it
     beside no other document of the name. While a copy that lies at its old place cannot move from there (open, or saved
     moments ago), the notes of the name wait. That file is itself the source of the move, so it needs no backup. The
     lock of a copy is the claim on its note, which the app's loads and saves wait for; the sync and other apps do not
     take it, so the hash is read last before the delete. A run that goes on keeps a note that failed while its
     handwriting has still to move. While a list of an earlier run gives no answer (a damaged one is only named), the
     notes that have handwriting or side pages wait. Handwriting that was in the backup alone and is in neither place
     any more (the backup deleted or damaged) is not waited for: the note is converted without it and the run names the
     file. When the note itself is gone, what it had from the backup alone becomes a page of its own and the run says
     "X is gone". "Convert back" leaves an `X.famd` that holds every stroke of the archive's one and more, and that no
     other note claims, where it is and puts the note back beside it under its own name (11.5 would give the whole
     family another name). A text note with an `X.pdf` of the name keeps the bigger file only if it repeats the note's
     text or is named by its ink line. Side pages with other content still give another name, and then an `X.famd` a
     cut-off removal left there, byte for byte the one written under the new name, goes, but only when no other PDF has
     the old name and no text claims it.
     "Another document has the name" also means one of the other kind: a new text where the PDF was that does not claim
     the handwriting, or a PDF alone where the text was. The copy at the old place moves to a name of its own then too. A
     run cut off after a note's archive was written, with another document of the name there before the next run, does the
     same with the `X.famd` that still lies beside it: it was the earlier note's.
     What still differs from rule 4 and from the desktop: after "convert back" with changed side pages the note has another
     name, and an `X.famd` the sync then brings under the old one goes to the text there. And storage that shows the folder of
     the earlier lists as empty
     is believed. Android has no importer: a run that was cut off goes on from its list, and what comes after a finished
     run is planned anew by the next one from the files as they are.

   `created` comes from the oldest of the family's birth/mtime values and `modified` from the newest, so a re-run
   writes the same bytes and the conversion is idempotent.
6. **Sync** runs between batches of 50 notes; a batch runs while no sync cycle does, and returns the paths it
   removed, which the renderer marks deleted before the next cycle (otherwise sync takes them for vanished and
   downloads them again). A run killed between the delete and the mark leaves them held (8.8); the next start asks
   the journal which held paths the conversion removed and marks those. The cycle uploads `X.fanote` and deletes
   the legacy paths. The leader renews
   its lease. If the lease runs out (the leader crashed or went offline), another capable device may take over and
   continues idempotently: an existing `X.fanote` whose entries match the legacy bytes is accepted as written.
7. **Metadata.** Nothing is re-keyed: path-keyed records use logical paths (2.7), which the conversion keeps. The
   old paths are in `.fanotes/fanote-aliases.json`. Then a last sync cycle and
   `POST /formats/fanote/done` (→ `converted`). After the claim every full sync cycle also requires `formatHeld = 0`
   (8.8), so `done` never passes while an archive or a legacy delete waits.
8. **New notes** (review 2) are `.fanote` only with the flag on and once the state is `converted`, or in a vault that
   never synced; never under a shared root or in `Mit mir geteilt/`. The renderer's controller tells main (per vault,
   after every run, undo and sync cycle, at most once a minute); until it did, main creates legacy files, which a
   later straggler run converts. Every way in the desktop app follows this answer (`newNotesAreArchives` in `main.cjs`):
   notes, copies, PDF notes, subject books, stories (written whole), kept versions as a new note, OneNote pages. The AI
   access runs without the app and reads the last answer from `new-notes.json` in the app data folder. The web app cannot
   write archives and creates plain files.
9. **Linked folders** ("Ordnerpfad", `electron/folder-locations.cjs`). A vault folder can live elsewhere on disk; the
   tree and sync read it from its locations and hide the vault folder of that name. The conversion does the same
   (`createLocator` in `fanote-convert.cjs`): it plans by logical path, reads the legacy files in the linked folder,
   writes the archive next to them (in the location that holds them when a folder has several), backs them up into
   the vault's `.fanotes/legacy-backup/` and removes only those.
   The hidden vault folder is never read or written. A linked folder with a location that is not reachable is skipped
   whole (conversion and undo wait for it). Links that cannot be read stop the run. "Convert back", export and the
   working copies resolve the same way; previews, version history and the sync hooks name such an archive by its
   vault path.
   - **Repair of 2026.12.1-beta.5**, which converted the hidden vault folder instead. At every vault start and
     before every conversion run or undo, each `.fanote` in the hidden vault folder of a reachable linked folder is
     handled under the note's write lock:
     - a note of the same name (`.fanote`, `.md`, `.markdown`, `.famd`, `.pdf`, `.story`) is in the linked folder
       with the same content (archive entries without the preview, or the legacy files byte for byte): it is a
       duplicate and is set aside;
     - a note of that name is there with other content: the archive moves in beside it under a conflict name;
     - no note of that name is there: in a vault that never synced on this device (no sync state) it is the only copy
       and moves in; in a vault that ever synced it is set aside (`no-twin`), because a finished delete leaves no trace
       in the sync state and moving it in could bring a note deleted in the linked folder back on every device.

     "Set aside" is `.fanotes/linked-leftovers/<time>/<path>`: never synced, never listed as a backup to restore,
     never deleted automatically. A set-aside or conflict copy settles its beta.5 journal item (`superseded`, only
     items planned without the links), so undo never restores it over the linked note. Moves are a hard link plus
     unlink (undone when the unlink fails) or a temporary copy, fsync, hash check and exclusive link to the final
     name; never over an existing file. An archive that cannot be moved stays, is reported, and is tried again at the
     next start; a failure never stops the conversion or undo. Nothing is deleted. One notice lists what moved, what
     became a conflict copy, what was set aside and what could not be moved.
   - A linked folder that cannot be written (read-only share) is left in the old format before anything is backed up.
     A note whose folder turns read-only during a run is settled as skipped (`excluded`, or `failed` when its archive
     was already written), so the run still finishes.
     A name in two locations of one linked folder is logged; the first location is used, as in the tree.
   - Sync keeps a linked folder whose every location is offline as an empty folder: the hidden vault folder never
     stands in for it, so its stale copies are never uploaded.
   - Backups: a backup that already exists under a name is reused only when its hash matches; otherwise the file is
     backed up under a new name recorded on the journal item. Notes found while a run is open get their own backup
     folder inside the run. "Restore" is offered and accepted only for a run of this device; with an account, an
     undo that converted nothing back while archives remain never sends `done`.

### 11.4 Other devices during and after conversion

- **Capable non-leader devices** keep syncing. They receive `X.fanote` together with the tombstones of `X.md` and
  `X.famd`, and apply both as usual.
- A device that finds another device's active lease does nothing and looks again every 15 minutes; once the state
  is `converted` it converts its own leftovers as stragglers.
- **Stragglers.** After the state is `on` (`converted`), never while `reverting` or while another device converts,
  any capable device with its flag on converts every legacy note it finds (shared roots excepted)
  locally: its own local-only notes, files from excluded folders, notes restored from elsewhere, and a legacy file
  re-uploaded because a device edited it during the conversion window. If `X.fanote` already exists:
  - the legacy file's main content equals the archive's: the legacy file is just removed (backup first);
  - otherwise it becomes `X (Konflikt <device> <date>).fanote`.

  Never lost.
- **New sign-ins** from old versions get the 426 gate. From capable versions, nothing special happens.
- **Vaults without a sync account** convert on the first start of a capable version with the flag on (decision
  0.2), with the same plan, journal, backup and verification; there is no server gate and no lease.

### 11.5 Undo and "convert back"

- **Per note:** "Im alten Format exportieren" writes the legacy family (mapping in section 3) to a chosen folder. Any
  unzip tool does the same by hand.
- **Whole vault** ("Umwandlung rückgängig machen", while the backup exists):
  1. `POST /formats/fanote/revert` moves the state to `reverting` with the caller as leader (heartbeat and
     progress as in 11.3); the gate stays closed until the restore is synced and `done` moves the state to `none`,
     so old clients sync again only after every note is back in the legacy form.
  2. For each converted note:
     - write the legacy family from the current archive (from the backup when the archive cannot be read). Unchanged
       since the conversion: remove the `.fanote`; edited since: move it into the backup.
     - The note gets its old name, also for side pages (`.fanotes/pdf-side/.../X.pdf.famd`) or scenes it did not have
       before. All its names are looked at before the first file is written, and a file with other content (an old copy
       that came back, handwriting of another note) is never replaced: then the whole family gets another name, the one
       of its archive (`X (PDF).fanote` → `X (PDF).pdf`, `X (PDF).famd`, its side pages), else one with a number
       (`X (2).md`, `X (2).famd`) beside which nothing else lies. An archive with another name keeps it too with
       handwriting it did not have before, since `X.famd` would be shown with `X.md`. Links to `X.pdf` in other notes do
       not follow, as in the import (11.6).
     - Pictures are stored by id: one that is there in another version stays, and the archive is kept in the backup.
     - A file that was read-only is so again: its content is written first, then it gets the rights of its backup.
     - A name the drive does not answer for is neither free nor gone (11.6, "When the drive does not answer"): that note stays
       an archive and is listed as failed, the others go back, and the undo can be asked for again.
  3. Only the alias map is removed; path-keyed metadata never changed (2.7).
  4. Every run that is not converted back yet is reverted (the first conversion and every straggler run), newest
     first. The feature flag stays on until the revert and `done` succeeded (the steps need the capability), then it
     is turned off. A converted note whose archive is gone since (renamed, moved or deleted) is not brought back:
     that would duplicate the renamed note or undo the delete; its files stay in the backup. That needs its folder to be
     there: when the folder is missing too, it can be a share that is away as well as a folder the user deleted. The note
     is listed as failed with that folder (`folder`), nothing is written there, and the undo can be asked for again. Asked
     again while it is still missing, the note is left out like a deleted one. If the folder does come back later, the
     run can be reverted once more ("Diese Sicherung wiederherstellen" too). The app names the folders that are missing
     and, after the undo, how many notes were left out for that (`goneFolders`).
     A note in a linked folder can be on another drive than the vault, which gets its side pages and pictures: its
     archive goes only while the vault is the folder it was when the undo began (device and inode, `folderIdOf`).
     The journal is never written anew while it is missing (the next undo would find that one on the disk under the
     mount point), and a vault that shows nothing but what an undo writes itself counts as away.
  5. Notes converted back are not converted again by an automatic run (also with `FANOTES_FANOTE_FORMAT=1`), and an
     undo that did not finish stops automatic runs, the importer's too; turning the flag on again or "Erneut prüfen"
     gives that undo up and converts them. Only a note nothing can bring back (an unreachable linked folder, a damaged
     archive without its backup) keeps an undo from finishing; it can be asked for again.
  6. "Diese Sicherung wiederherstellen" reverts one run. With an account it is allowed only when that run is the
     last one not converted back (otherwise the device would differ from the server and the other devices).
  7. **With an account the undo is for the whole account** (review 2): after this device's runs, every archive still
     in the vault goes back too (other devices' runs, new archive notes, renamed ones), in place, with a free name
     when a legacy name holds other content, the archive into a backup. Revert and a sync cycle repeat until no
     archive is left (one may arrive from another device meanwhile); `done` waits until then, and the state stays
     `reverting` (the gate closed) while one cannot be converted back. The undo is offered on every device of a
     converted account, also one that never converted itself. A local vault keeps archives it had before.
  8. After an undo (`revertedAt` of the server's view) no device converts again by itself, flag or not; only turning
     the flag on in Settings (the click, a user event) or "Erneut prüfen" does. Loading the settings at a start is
     not turning it on, whatever the default: the app attaches the conversion only once the saved settings are in.

### 11.6 Importer for old-format notes

`electron/fanote-import.cjs` turns loose notes (`.md`, `.markdown`, `.famd`, `.pdf` with or without `.famd`, `.story`
folders) into archives whenever they turn up: at vault open, after a sync that brought some, and for files copied into
the vault. No question; one notice with the count and the backup folder. Behind the flag of section 15. It takes over the
local conversion and the straggler passes of 11.3; the leader's conversion of a synced vault and the undo stay there.

**When.** `oldNotesMayBeImported` (`src/lib/fanote/importClient.ts`) is the one condition, asked before every batch: a
vault that never synced, or an account in the state `converted`. Any other account, and one whose state is unknown, is
left untouched: an old device could not read the archives. Main refuses a vault with sync history that is claimed to
have none. With sync, a cycle runs right before, and none during a batch. The permission is for one vault and one
account: it is asked again, with the list of shares, once the sync is quiet and right before each batch. The batch names
its vault, and main refuses it when another one is open. The shares are asked for whenever somebody is signed in, also
with the sync off; with an unknown list nothing is imported, and it is asked for again after 16 s, 32 s, ....
The sync stands still during a batch, so the list is only read there (no share is synced), for at most 10 s; a list
read in the last 10 s counts unless a share changed.

**One note.** Read whole, twice looked at (same size and time) → backup → archive written under a new name → read back,
every entry against the hash of its original → log line → originals removed, all or none: hashed in place, renamed into
`<backup>/.leaving/`, hashed again, deleted. A file that changed or is locked puts everything back, and the new archive
goes to `<backup>/superseded/`. So a kill, a full disk or a lock leaves the originals or a verified archive, and the next
run finishes what was cut short.

**What comes meanwhile.** Right before the archive is written, and again before the originals go, the importer looks for
files that belong to the note and were not there when it was read: its `.famd`, side pages, pictures, scenes, also the
PDF or Markdown of a lone `.famd` (`arrivedFile`, the conversion of 11.3 uses the same). It looks once more when the
originals are set aside, for programs that do not know our locks. If there is one, the note stays loose (what was set
aside goes back) and the next run imports it whole.

**What an import left behind.** Whose a lone `X.famd` is, `noteOfCompanion` says, with "Whose `X.famd` is" (11.3). A PDF
imported under this name counts as `X.pdf` there, and its handwriting goes into that archive only when that is certain
(below). Beside both archives it needs a sign: when it does not repeat the text and none of the points below ties it to the PDF, it is in neither (unless one of them has the
same handwriting already), stays loose and is listed as unclear. The same without a record, when an archive has the name a
PDF gets beside a text (`X (PDF).fanote`, `X (2).fanote`), and for handwriting with `pdfFrame` whose PDF is not here, also beside a loose text (copied before its PDF): it waits. For a typed note see "Handwriting beside
the archive of a typed note" below. Handwriting of a PDF, or `.fanotes/pdf-side/.../X.pdf.famd` whose PDF is not loose any
more, goes into the archive of the PDF (`joinFor`) when that is certain, which needs all of these:

- this device's import logs or journal say that `X.pdf` of exactly this folder and name went into that archive;
- the archive still holds the same PDF (by hash);
- it has no such entry yet, or the new file contains everything the entry has and the entry is the one this device put
  there (rule 2 of "Handwriting beside a converted PDF" in 11.3: then the archive as it was goes into
  `edited-archives/` of the backup first, and the entry is replaced);
- where it has no such entry yet, the handwriting (not the side pages) says that it is on a PDF (`pdfFrame`), or was begun (`ink.createdAt`) while that import ran.

The entry is added or replaced and everything else in the archive stays; the preview counts as old. An open note is saved before and
read again after. The loose file goes into the backup like any old file. When it is not
certain, the file stays as it is, however often the app starts: no archive, no further backup. `X.famd` is listed in
Settings as unclear (without a notice; under another name it is imported), also when the archive of the PDF has other
handwriting. Only an `X.famd` with typed text of its own is a page of its own then, `X (Handschrift).fanote`. Side pages
are listed there with the name of their PDF, and with a notice, until it is solved: nobody sees them in their folder.
Side pages without a record and without an archive of the PDF's name have nothing to go to and stay silently.

The file list of the desktop shows such an `X.famd` as a note of its own, also beside `X.md`, `X.fanote` or both. Opened,
`X.md` neither shows it nor writes into it.

**When the drive does not answer.** Only "no such file" (`ENOENT`, `ENOTDIR`, a name too long to exist) means that a file is
not there, and only of a file nothing else speaks for: one that a listing names, or that was there a moment ago, "cannot be
read now". One listing can lack a file too. So whose handwriting is, is decided on what two looks agree on, the names
beside it and the records of earlier runs; else the note waits as changed. Any other error (`EIO`, `EBUSY`, `EACCES`, `ESTALE`, ...) means that nothing is known, and no decision is made from it:
not whose handwriting this is, not that a note was deleted, not that a name is free, and nothing is written or removed.
It holds up that note only (all notes of its name, as they are decided together), with the reason unreadable, and a folder
that does not answer only the notes in it; without the vault folder itself the pass ends. The app looks again after 16 s,
32 s, ... and at each sweep, and names the note after four looks. A record of an earlier run that cannot be read keeps back the notes
whose handwriting needs it, for four passes: it can belong to a program whose files this one may never read. The
conversion and "convert back" (11.3) keep to the same rule; there such a note is listed as not converted back.

**Two drives.** The PDF of a linked folder can be on a share, its side pages are in the vault. When some originals are there
and others are not, none is removed and the next run settles what is left: that takes in what the user deleted meanwhile, too.
If the folder of the note is another one than it was read from (`folderIdOf`), the share is away and the new archive is on the
disk underneath: it is taken out again, or a run before the share is back would find it and remove the side pages.

**Names** depend only on the files, never on the device (every client's importer must use the same):

- `X.fanote` goes to `X.md`, else `.markdown`, else a lone `.famd`, else the PDF, else the project. Stems that differ
  only in case or Unicode form count as one.
- Every other note of the stem, and a note beside an `X.fanote` of another kind: `X (Markdown|Handschrift|PDF|Schreibprojekt).fanote`,
  then `X (PDF 2).fanote`. `X.famd` goes where "Whose `X.famd` is" (11.3) says.
- Old files whose content an archive of this note holds already (also with other line endings, or a `.famd` that
  differs only in `updatedAt`/`pageStats`): no new archive, they are only removed.
- A note with a labelled name has a new path (`X.pdf` is now `X (PDF).pdf`): open tabs, history, colour, pins and tags follow
  as with a rename, but only those of its own files: an `X.famd` that belongs to the Markdown keeps its history. Links in
  other notes do not follow, also as with a rename.
- Other content beside an archive of the same kind: `X (Konflikt alte Datei <hash> <YYYY-MM-DD HH-MM>).fanote`. The hash
  is the first 8 hex digits over the old files (sorted `entry NUL sha256 LF`), the date is the archive's `created` in UTC.

**Handwriting beside the archive of a typed note.** Up to 2026.12.1 the desktop did not find `note.famd` in markdown
archives and wrote ink, text boxes, marks and links to a loose `X.famd` beside `X.fanote`. Such a file is never a page of
its own ("Handschrift"); it goes into the archive (`electron/fanote-companion.cjs`, the same result on every device):

- The archive has no `note.famd`: the loose one goes in, with its pictures.
- The same content: the archive is not written.
- One side has every stroke, box and mark of the other unchanged: it is the note, whatever the times say (a file that was
  only opened later is no newer drawing). Else the newer one counts (time of payload and ink; at the same time the archive).
- That side still has every stroke of the other (by stroke id), and no box or mark of both differs: one `note.famd` with
  the boxes, marks and links of both; a deleted box stays deleted. The paper is the one chosen last, also when the other
  side has more strokes; what says where a stroke lies (page size, PDF layout) stays with the strokes.
- Both have strokes of their own, and the text is the same: both go into the archive's page. A version that did not find the
  ink in the archive showed an empty sheet, so what is newer is not all there is. Strokes are the same by place on the paper,
  look and the pen's times (`inkStrokeMatch.mjs`), not only by id. A stroke that was erased in the loose file comes back. The
  paper stays that of the archive when the loose sheet has none of its strokes.
- It is not certain which strokes are the same (one was moved, sections or layers differ, only one page has a size), or the
  text or the same box differs: the archive keeps its name and the loose file stays beside it as
  `X (Konflikt alte Datei <hash> <date>).fanote` (hash of its `.famd`). Only a newer loose file that lacks nothing of the
  archive (the same box edited) takes its place, and the archive is the copy. An unreadable `note.famd` counts as older.
- Cases as data for every app: `scripts/fixtures/fanote-companion-cases.json`.
- The loose file has another text and neither the drawing nor the text ties it to the note: it also stays as such a copy.
- The tablet joins nothing yet: the archive keeps its name and its bytes, and the loose file becomes `X (2).fanote`. When
  `X.fanote` or a numbered copy holds it byte for byte already, it is only removed (backup first), so the same file
  arriving again makes no further copy. A loose text with the ink id of the archive does not take the old name along.

**One way for all of this** (`carryOut`, `writeInto`): backup, conflict copy, archive (read again, compare-and-swap on its
hash, read back), log, then the loose file goes. A killed run is repeated and ends the same. What went into an archive
that was there, or that it had already, is marked `companion` in the log and is no entry of the undo journal: the note has one of its own, and
"convert back" writes out what its archive holds then, with this handwriting and these side pages. An entry of its own
would take the whole note back, or bring back an old state of it. Beside a damaged archive, one of a newer version, or a shared
one, the file stays; until it is in the archive the app shows and writes the loose file, and rename, move and delete
take it along.

**While the loose file waits.** The desktop shows and writes the handwriting in the archive of a typed note, not the loose
`X.famd` beside it (`noteInkFile` in `main.cjs`); an archive without handwriting has nothing to hide, there the loose file is the
note's until the importer took it in. Every ink save compares with the page the window had. When that page came from another file
(a loose file beside a PDF, a renamed note), or is no longer known, strokes that are only in the file stay, strokes that are not in
it were never
erased, and what cannot be put together safely is kept once as a conflict copy (`ink-versions.cjs`, `ink-arrival.cjs`).

**Not the typed note's.** That holds only for handwriting that "Whose `X.famd` is" (11.3) gives to this note. A PDF's, and
an unclear file beside a typed archive, the app neither shows nor writes with the typed note, and leaves it where it is
on rename, move and delete (`electron/fanote-foreign-ink.cjs`): any save, the page statistics alone, would put the note's
text into it, and the next import would take it for this note's. The note has the `note.famd` of its archive then; a loose
note (handwriting with `pdfFrame` or `ink.pdfLayout` whose PDF is not here) shows none, keeps its statistics on the device, and refuses
ink until the file has another name. Settings lists the file. Beside the archive of a PDF nothing changes: the app
shows such a file with the PDF.

**While a text note and a PDF share a name** (both loose, `X.md` or `X.markdown` beside `X.pdf`). The answer of 11.3
decides what each may do. "Alone" means without `X.famd`, which stays where it is.

| Answer | The note | The PDF |
|---|---|---|
| that note | as ever; rename, move, delete, trash, duplicate, convert and share take `X.famd` | shows no handwriting, takes no ink, boxes or marks; every operation alone |
| the PDF | text goes into `X.md` only; shows only the `.fanotes/assets` copy of its own ink line, read only; takes no ink; every operation alone | shows and writes `X.famd`; every operation takes it |
| unclear | shows it as before and stays writable (below); rename, move, delete, trash, duplicate and share take it (shared, the note goes as it shows itself); not converted | shows no handwriting, takes no ink; operations alone, a rename or move after the copy below; not converted |
| unclear because a claim contradicts the file (11.3 step 3) | as unclear, but nothing is shared | as unclear; nothing is shared |
| unclear for a transfer only, and a note claims the file on disk | as "that note": writes as ever, no conflict copy; converting and importing wait | as unclear |
| unclear, and `X.famd` is of a newer format | as damaged (next row), but it is not duplicated either | as unclear; nothing is shared |
| unclear because `X.famd` is damaged | typing goes into `X.md` only and nobody writes into `X.famd`; rename, move, delete and trash take it (copy first where the PDF is here or pending), duplicate copies both files as they are; nothing is shared; not converted | as unclear; nothing is shared |

With two text notes, the one that does not get the file does everything alone and shows no handwriting of it. A typed
archive takes only what the answer gives it: an unclear or damaged file beside it stays, and no copy is made. While a file
cannot be read, nothing writes, renames, moves, shares or removes it, and the PDF of its name keeps its name and place: its
handwriting would stay behind under the old one. Deleting the PDF alone stays possible.

A damaged `X.famd`, or one of a later version, is not shared, neither with the note nor is the PDF sent without it: a link or a friend keeps the last
good state. The same holds while a note claims a file that says it was made on the PDF: the handwriting may be the PDF's,
the note's or both, and a link must not show it with the wrong one.

**A link that shows the note's own.** The answer is the PDF, and the note has an ink line: its own handwriting is not on this
device. Each upload with handwriting remembers in the link's record the ink id it sent.

- The remembered id is in an ink line of the note: the link shows the note's own handwriting. Nothing is sent, the last good
  state stays, and the user is told.
- Else (an older record without an id, another id, a new link): the link may show the PDF's handwriting, or none. The note goes
  out without handwriting, with a sentence of its own (table below).

A note without an ink line goes out without handwriting, as in the table above. Cases: `links` in `famd-owner-cases.json`. The
core of the Android apps has the rule (`shareFilesOf`, `inkIdSent`); the records of the apps do not remember the id yet.

**Writing while unclear.** The pupil goes on writing in the own note. Text and page statistics go into the `.md` alone
(statistics stay on the device): `X.famd` keeps its bytes, so a save does not change the answer. Before the first change
of `X.famd` by the user (a stroke, the eraser, a box, a mark), before the note is renamed, moved, deleted or trashed, and
before the PDF is renamed or moved away (also by the button below), the file is kept byte for byte as a conflict copy
(only when `X.pdf` is here or pending, or the file says it was made on a PDF, and the file holds something of a person:
handwriting, boxes, highlights, also those in its text part, annotations, links, the line of a picture or sheet put on
the page (`fanotes-worksheet:`), or typed words). The copy is `X (Konflikt <hash>).famd`, `<hash>` the first 8 hex digits of the SHA-256 of
its bytes, so two devices make the same file and not two. A file of that name with other bytes is not written over: the
copy then has the whole hash in its name. The copy is on disk and read back before the change; without it there is no
change. Whatever the PDF had drawn is in the copy. After the first stroke the file holds the note's text, so the note
claims it: it is the note's, or, where it still says that it was made on the PDF, stays unclear (11.3 step 3). A note that
claims the file and has such a copy beside it goes on writing without another one.

**A file of a later version** (a schema above `fanotes-famd-v2`, or a header line this version does not know) says nothing
here. Nobody writes over it, on no path. Beside a text note it is handled as a damaged one: the text goes into the `.md`
alone, the file goes along byte for byte, and its name is not converted. The note is not duplicated, for the file would have to be
copied into the duplicate.

**What a note may not keep is said, never dropped.** Where a note takes no ink, everything that would go into its `X.famd` is refused
with a sentence before it begins (a stroke, a text box, a link, a section, pasted ink, inserted handwriting), and what was begun
before the answer changed stays on the page as not saved. Text, pictures and worksheets are stored as ever: their line in `X.md`
(`fanotes-worksheet:`) names a file of its own and claims no `X.famd`. On a PDF that line stands in `X.famd`, so a picture there is
refused with the same sentence while the file is not certainly the PDF's.

**Looking at a PDF writes nothing.** The frame of a PDF with turned pages (`pdfFrame`) is written with the first stroke, box
or mark on it. Up to 2026.12.2-beta.8 the desktop wrote it on opening, also into the file of a note of that name. Such a
file is unclear beside the PDF: the note shows its ink and goes on writing, one copy is kept, and once the PDF has its own
name the file is the note's again.

**While a sync runs**, the names it has listed and not yet written (`X.md`, `X.markdown`, `X.famd`, `X.pdf`, also large
files that come last) count as pending, from before its first write. A note on its way counts like one that is here: a PDF
of its name that is opened meanwhile neither shows nor takes handwriting (`unclear`), also a PDF that only lies on this disk
and is not synced. A name leaves the list once its file is written, and at the end of that sync in any case, so a file that
was put off, skipped or refused blocks nothing. After a restart only a missing `X.pdf` still counts. Handwriting that is
shown already stays visible.
A PDF that was open before keeps its page and takes strokes: nothing is written while the note is on its way, the page
keeps the strokes and saves them by itself afterwards, also when the sync ends without the note. The PDF opened meanwhile
shows its own handwriting by itself once that is known, and takes no stroke before. Strokes that were kept when the app
closed go back only then; when it takes too long they stay stored, and no copy is made for that.

**A PDF on Android, and where it differs from the desktop on purpose.** The tablet (both panes) and Kanti+ show and take what the
table gives the PDF, with the sentences and the button below. The sentence stands above the pages from the start, not only at the
first stroke. Three answers differ while files are on their way:

- *Opened while a file of the name is on its way.* Where the files that are here give the PDF its handwriting, the page says that
  the handwriting has not arrived yet, as for any late handwriting, and is asked again when the files of its name are here, at the
  latest when the sync ends. The sentence about the note would come and go with every sync that brings a new text of the note.
- *A file of the name that could not be taken from the server* (damaged there, or not to be stored here) stays on the list after the
  sync and after a restart, for a rename, a share and the conversion too: nobody can say yet whose the handwriting is. So that the PDF
  is not read-only for good, the page offers the button for its own name whenever no sync runs. The `.famd` then stays where it is,
  with one conflict copy, as for any unclear one.
- *A page that is open with its handwriting* saves by the files that are here, not by the list of those on their way. The desktop
  refuses that save and tries it again. On Android a stroke the person sees being accepted is safer on the disk: otherwise every
  word typed into `X.md` on the computer would stop the writing on `X.pdf`, also where the file says that it is the PDF's. The
  question and the write are one step under one lock with the sync, which puts no file of the name in between. The save leaves the
  record it leaves anyway (`ink.pdfLayout`, or `pdfFrame` with a turned page), so a note that arrives after it does not get the
  handwriting. A page opened without its handwriting writes nothing.
- Do the files that are here not give it to the PDF any more, nothing is written into `X.famd`: all strokes of the page go into one
  conflict copy, `X (Konflikt <device> <time>).pdf` with its `.famd`. Only when that is on the disk is the page read again; it takes
  no more strokes then. If the copy cannot be written, the page stays as it is, unsaved. An `X.famd` or `X.pdf` that was replaced
  since the page was opened makes the same copy as ever, before this question.

After a rename, move or trash that kept a conflict copy first, both apps name it. An older `.famd` without a record, whose page column
the height of the sheet does not give back (room for writing was added below the pages), gets no `ink.pdfLayout` at a save: a guess
would move the strokes in the other apps. Such handwriting becomes unclear when a note of the name arrives later; the PDF says so,
and the strokes are in the copy after the button. `pdfFrame` is not written in its place: a file with it and one without count as
different places for the strokes (11.3), so the archive of the PDF would not take newer handwriting any more.

**A delete of `X.famd` from another device** takes the file only where it is certainly the note's (11.3, asked with the files that
are here before the first delete is applied), or where `X.pdf` goes too. Up to 2026.12.2-beta.8 trashing, renaming or moving `X.md`
took the handwriting of the PDF along, also after typing had written the note's text into it.

1. The list of the whole pull counts, all its pages and what earlier pulls put off, never the order in it. A delete of `X.pdf` in it
   (trashed, renamed or converted there): `X.famd` goes along. But where an archive of the PDF is here or listed, it goes only once that
   archive is here and holds handwriting: an older version can have converted the PDF after it had lost the handwriting. Then
   the file stays and is sent again.
2. Else, `X.pdf` is here or on its way, and the file is the PDF's or unclear: it stays, and the delete waits for a minute. With an
   archive of the PDF beside it, it waits as long as `X.pdf` stays and is not sent back.
3. After that minute the file is sent again, on top of the delete. A hash of its content, without the page statistics, is
   remembered in the sync state (`heldInk`). Until the server has it, its record there has no hash (`sha256: ''`) and the revision of
   the delete. Such a record is not forgotten when the state is compared with the server.
4. The delete of `X.pdf` comes later still: a remembered file that has the same content and is the PDF's goes too, here and on the
   server. Changed since, it stays.
5. A file changed here since the last sync stays in any case, as after any delete.
6. A page that is open for drawing holds back only a delete that would take its file. What stays is decided and sent at once, so
   the strokes of the open page are never on one device alone.
7. The handwriting belongs to the content of the PDF it lay beside, not to the name. The sync remembers that PDF by its hash (`oldInk`,
   for 7 days). Has `X.pdf` other content in the same pull, during the minute, or after the file was sent again, also after a
   restart or under another entry id, then `X.famd` does not stay under the name: it becomes one conflict copy
   `X (Konflikt <hash>).famd`. Its bytes are the file without the page statistics and the hash is of those bytes, so all
   devices make the same copy. There is no copy only if the file holds no marks and no words, or if the same content is
   certainly here in another file (under the new name of the PDF, in its archive, as a copy). Strokes drawn on the new PDF stay with it.
8. This is decided when all files of the pull are here, and asked again right before the file is sent again. As long as a new version
   of `X.pdf` is listed and not here, the delete waits, however long that takes.
9. A PDF that was only saved again, with no delete of `X.famd`, changes nothing.
10. Another `X.famd` that arrives while a delete still waits replaces the one that stayed, which is kept as a copy first unless the
    new one has all of it (`famdHolds` in `electron/famdOwner.mjs`): typed text, strokes, text boxes, highlights, links (whatever
    the order of their fields) and the app's own lines, which for a drawing of the web app, a picture or a worksheet are all that names it. The path a link starts from does not
    count. In doubt, and for a damaged or newer file, there is a copy. The two are
    never merged: strokes drawn here while the delete waits go into that copy together with those from before it. Only where the new
    one is certainly what this device had at the last sync (the same hash, without the page statistics) was the delete just taken
    back: the file here stays with its new strokes, without a copy, and is sent on top of it.
11. An app that ends at any moment decides the same after its next start. All that the decision needs is in the saved state before
    the cursor moves past the entry it came from: the hash of the PDF (`oldInk`) as soon as `X.pdf` is gone or has other content
    while `X.famd` is still here, not only when another PDF arrives; and that a file is certainly the note's (`noteInk`, by its
    SHA-256) before the first delete of the pull is applied. An empty hash is never an answer: for a file that waits to be sent
    again, `heldInk` says its content. Where that is missing too (changed here, deleted elsewhere, app started again), the entry in
    `oldInk` is written with an empty `content`, which is read from the disk at the next look.
    An entry of an earlier PDF never stands in the way: with other content than `X.famd` has now it is replaced, and with the content
    of the last sync it gets the one that is on the disk, with the strokes that are not sent yet. While `X.pdf` is gone and `X.famd` is here, the entry does not expire.
12. Another spelling of the same name (`plan.pdf` and `Plan.pdf`, or the two Unicode forms) is decided by the PDF. The same content:
    the PDF was only renamed. The old `plan.famd` goes once the new `Plan.famd` holds the same strokes or more; else it becomes a
    conflict copy first. Other content: point 7. Were both PDFs there before, they are two documents, and each delete applies to
    its own. On a disk that takes both spellings for one file, only the record of the old spelling goes, never the file.
13. One `X.famd` that cannot be removed now, or whose copy cannot be written, is tried again with the next sync. Everything else in
    the pull is applied, and the device goes on sending.
14. The tablet and Kanti+ (`ArrivingInk` in the shared core) follow the same points with the same saved fields. In addition such a
    delete never ends handwriting for good there: a file that goes is moved to the trash of that device first, unless the same
    handwriting is certainly in another file or was just kept as the conflict copy.

Known limits:

- The app ends after the new `X.pdf` is written and before the old `X.famd` is set aside, and somebody draws on that PDF before the next
  sync, or had strokes there that were not sent yet. The file then has other content than the one remembered, so it counts as changed here
  and stays under the name, with the old strokes in it.
- Another device deletes `X.famd` and draws a new one before this one syncs. This one never hears of the delete, so the new file is an edit to
  it: strokes drawn here meanwhile are merged into it, and those from before leave the page. The version history has them where it kept a version.

**Backups** made by hand of a note whose `X.famd` is not certainly its own are kept on the device, beside the vault, and go into the
note's own file with the first backup after it has one. Restoring a backup or a version there brings back the text only.

**An open note that is converted beside a PDF** becomes `X (2).fanote`. The tab goes there with what is typed, by the old name in
the alias list, and only when that archive holds the text the tab saved last. Where an old file `X (2).md` is
there too, the archive cannot be opened until that one is converted: the tab stays open for typing and waits up to 8 seconds.
After that, and where the archive holds another text, the text is saved as a note of its own and the tab goes on in it. As long as
that archive cannot be opened, no other file is taken for the note, also not one with the same text. A tab that is
paused because its file is gone looks again with each change in the folder. It never goes to `X.fanote`, which is the PDF's.

**The first stroke that is not allowed** is not started: it shows one sentence and the button "Give the PDF its own name".
Only a tap on the button renames: `X.pdf` becomes `X (PDF).pdf`, or `X (PDF 2).pdf` and so on while a note, a PDF or a
`.famd` has that name. `X.famd` goes along only when the answer is the PDF. Links to `X.pdf` do not follow, as with any
rename. Nothing is renamed without the tap. A `.famd` whose PDF is not here has no button (rename the note). The importer
and the conversion list an unclear name with the last sentence below.

| Where | Deutsch | English |
|---|---|---|
| On the PDF, `X.famd` holds marks and is not its own | Es gibt auch eine Notiz mit dem Namen „X“. Darum lässt sich auf diesem PDF nicht schreiben. Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird; sie liegt bei der Notiz. | A note is also called “X”, so you cannot write on this PDF. The PDF may have handwriting that is not shown here; it is kept with the note. |
| Sharing, the note claims a file made on the PDF | Es ist nicht sicher, ob die Handschrift zu dieser Notiz oder zum PDF mit demselben Namen gehört. Darum wird nichts geteilt. | It is not certain whether the handwriting belongs to this note or to the PDF with the same name, so nothing is shared. |
| On the PDF, else | Es gibt auch eine Notiz mit dem Namen „X“. Darum lässt sich auf diesem PDF nicht schreiben. | A note is also called “X”, so you cannot write on this PDF. |
| In the note, the answer is the PDF | Es gibt auch ein PDF mit dem Namen „X“, und die Handschrift unter diesem Namen gehört zu ihm. Darum lässt sich in dieser Notiz nicht von Hand schreiben. | A PDF is also called “X”, and the handwriting saved under this name belongs to it. So you cannot write by hand in this note. |
| Button | Dem PDF einen eigenen Namen geben | Give the PDF its own name |
| Sharing, `X.famd` is damaged | Die Handschrift dieser Notiz ist beschädigt. Darum wird nichts geteilt. | The handwriting of this note is damaged, so nothing is shared. |
| Sharing, `X.famd` is of a newer format | Die Handschrift dieser Notiz kommt von einer neueren Version der App. Darum wird nichts geteilt. | The handwriting of this note is from a newer version of the app, so nothing is shared. |
| Duplicating, `X.famd` is of a newer format | Die Handschrift dieser Notiz kommt von einer neueren Version der App. Darum wird die Notiz nicht dupliziert. | The handwriting of this note is from a newer version of the app, so the note is not duplicated. |
| Sharing, the note claims a file made on the PDF | Es ist nicht sicher, ob die Handschrift zu dieser Notiz oder zum PDF mit demselben Namen gehört. Darum wird nichts geteilt. | It is not certain whether the handwriting belongs to this note or to the PDF with the same name, so nothing is shared. |
| Sharing, the link shows the note's own handwriting | Die Handschrift dieser Notiz ist auf diesem Gerät nicht da. Der Link zeigt sie weiter und bleibt, wie er ist. | The handwriting of this note is not on this device. The link still shows it and stays as it is. |
| Sharing, else, the note has an ink line and the answer is the PDF | Die Handschrift dieser Notiz ist auf diesem Gerät nicht da und fehlt im Link. Unter ihrem Namen liegt die Handschrift des PDFs. | The handwriting of this note is not on this device and is missing in the link. The handwriting under its name is the PDF's. |
| List of the importer | „X“: Notiz und PDF heissen gleich, und es ist nicht sicher, wem die Handschrift gehört. Nichts wurde geändert. Das PDF hat vielleicht Handschrift, die nicht angezeigt wird. | “X”: a note and a PDF have this name, and it is not certain which of the two the handwriting belongs to. Nothing was changed. The PDF may have handwriting that is not shown. |

**Older versions** still take `X.famd` along when they delete or rename the PDF, also when it is the note's. What the user
can get back:

| App | After deleting the PDF | After renaming or moving the PDF |
|---|---|---|
| Desktop | "Rückgängig", offered right after deleting, puts the PDF and `X.famd` back. Later both are in the trash of the system, as two files; `X.famd` can be restored alone. A device that gets the deletion by sync puts them into its system trash too. | The old name is not given back while the note has it (the PDF gets a number): the file stays with the PDF. |
| Tablet, Kanti+ | The app's trash holds them; it is not synced. Restored on the deleting device, PDF and `.famd` come back together, as `X 2` while the note has the name. A device that got the deletion by sync has the handwriting in its own trash, as `X.famd`, unless the same handwriting is in another file there; the PDF is in the trash of the deleting device only. | The old name is refused while the note has it: the file stays with the PDF. |
| Web | Only the "Rückgängig" offered right after deleting. A deletion that arrives by sync removes the file there, with nothing to take back. | Renaming the PDF back brings the file along, as long as the note has made no new `X.famd`. |

Besides that, on every app:

- The version history of the note stays and holds earlier states of its handwriting. An automatic version is made at
  most every 12 hours, so the newest strokes can be missing.
- `.fanotes/assets/<id>.json` stays on every device. It holds the drawing as last saved (not text boxes, highlights or
  links). A note with that ink line shows it again, and its next save writes it back. The copy of a PDF's own drawing is
  named by no note, and no screen lists it.

**Left as they are:** shares and `Mit mir geteilt` (never listed); notes that are open, written in the last 15 s (not
for page statistics: the app leaves a text file alone when only they moved on, and knows the time it gave a `.famd` for them),
changing or locked, or that miss a part the sync could not bring (tried again after 16 s, 32 s, ..., then with the next
trigger); notes in an unreachable linked folder; notes the user converted back (until asked); and,
named once and listed in Settings: damaged files (also an empty `.md` whose `.famd` has text: it lost its own), incomplete PDFs (no end mark), unreadable files, projects with links or unreadable folders, read-only folders,
notes above the size limit, file names an archive cannot hold. An empty `.md` is listed as empty, without a notice, and
is imported once something is in it.

**What the user sees.** The sidebar and open notes are read again first, then one notice of at most two short sentences
appears. It stays until it is closed when there is something to look at: "Konflikt" versions and notes that stay old.
Its button leads to Settings, which lists those with the reason, the removed old copies and the backups with a button to
their folder. Files the importer wrote are not announced as new. An old file that stays beside an archive of the same
name is shown as "X (alte Datei)" and the archive as "X".

**Pictures** (`.fanotes/worksheets/`) go at the end of a run when no loose note shows them any more. A note in the
trash of the system is not seen: restored from there, its pictures are missing beside it, but they are in the backup.

**Files.** Backups are `.fanotes/legacy-backup/<id>/` with `.backup-info.json` (`kind: "import"`) and
`.import-log.jsonl`, one line per note. Until the undo of 11.5 goes, a finished import is also a run in its journal, so
"convert back" covers it.

**Without the app.** The module needs only Node and no file watching, and works on a network share (no hard links:
copies compared by hash; coarse times; names that ignore case). Temporary files of a killed writer (`.fanotes-<pid>.<20 hex>.tmp`),
also those beside side pages, go after a day: the process number means nothing when the writer is another computer. Everything else comes in as a parameter, described at
`createImporter`:

```js
const importer = createImporter({ accountReady, isBusy, withNoteLock, onImported, settleMs: 10_000 })
const result = await importer.run(vaultRoot, { exclude: sharedRoots, maxArchiveBytes, limit: 50 }) // again while result.more
```

The caller marks `result.removedPaths` (or `error.partial.removedPaths`) deleted before its next sync cycle and runs no
cycle meanwhile; after a kill, `removedByImport(root, paths)` says which missing files the importer took.

Checks: `check-fanote-import.mjs`, `check-fanote-import-two-devices.mjs`.

### 11.7 Handwriting inside an old `.md`

**Agreed 2026-12-29 and 2027-01-01, not built yet.** Until an app has the rule it does what it did.
Cases as data: `scripts/fixtures/famd-block-cases.json`, one list for all apps.

An old `X.md` (or `X.markdown`) can hold a famd payload in the text file itself. The **block** is everything that reading cuts
off the end of the text: the header, the payload, and the line breaks before them. Handwriting in it is never lost, and never shows
up where it was not written.

- **The block holds something** when its payload has strokes, text boxes, marks, links or anything else besides page statistics. A
  block with **statistics only** is no handwriting: it is never shown, makes no `X.famd`, no page and no version in the history, and
  may go with any save.
- **The block cannot be read** when it is damaged or of a newer format, both as in 11.3, or when it is a payload without a header (the
  oldest form, a JSON object with our schema at the end of the file).
- **A header this version does not know** begins a block only where the whole line has exactly the form of ours:
  `<!-- fanotes-famd:v<number> chars=<number> -->`, with or without more ` <name>=<value>` before the ` -->`. Any other line is text, however
  similar, and is never hidden. Such a block is cut off only for showing, never at a save: the save puts the same bytes back.
  Where it is cut off, the note always says that it holds handwriting it cannot read (point 3), so nothing disappears silently.
- **`X.famd` holds all of it** is `famdHolds` (11.6, "A delete of `X.famd`", point 10), asked with the block alone: the text in front of
  it is the note's and is not compared. Besides, the size and origin of the page (`sourceWidth`, `sourceHeight`, `sourceOriginX`,
  `sourceOriginY`) have to be the same, and missing in both or in none, and so does every **unknown field** of the block: any key the app
  does not know, in the payload and in `ink`. `updatedAt`, `pageStats` and `worksheets` never count, and neither does `noteBackups` (the
  history has them, next point). In doubt, and where one of the two cannot be read, the answer is no.
- **Before a block is cut out**, `X.md` as it is goes into the history of the note, always and not only at the usual pace. If that fails,
  the block stays, and the handwriting is saved into `X.famd` all the same. Only statistics go without a version.
- **`X.famd` beside it** means one that is the note's or unclear (11.3). One that is certainly the PDF's is treated in point 6.

1. **Only the block.** There is no `X.famd`: the block is the note's handwriting, and every app shows it. Opening writes nothing. A save of
   the text alone leaves the block byte for byte. The first save that writes handwriting, boxes or marks takes these steps, each one
   finished before the next:
   1. `X.famd` is written new, never over a file: the text of the note and the payload of the block as it is.
   2. It is read back and has to hold all of the block. Else it goes again, the block stays, and the save is refused like one that failed.
   3. `X.md` goes into the history and is saved without the block.
   4. What the user changed is saved into `X.famd`, as in any note. So a stroke of the block that was erased is an erased stroke, and
      not one that `X.famd` lacks.
2. **The block and `X.famd`.** `X.famd` is shown, never both. This is common: the desktop wrote an `X.famd` with only the new stroke. A save
   of the text alone leaves the block here too. At a save that writes handwriting:
   - `X.famd`, as it was before that save, holds all of the block: the block goes (history first).
   - Else the block becomes a page of its own first, `X (Handschrift).famd`: the block without text, its bytes as they are. It is read back,
     then the block goes (history first), and the user is told (sentence below). The name is the next free one
     (`X (Handschrift 2).famd`, ...) and nothing is written over. Where a page of such a name has these bytes already, nothing is written; the same when it is the `note.famd` of an
     archive of such a name.
   - The page cannot be written: the block stays, and the handwriting is saved into `X.famd` all the same.
3. **A block nobody can read** is never cut out, not shown as text and never made into a page. Every save writes it back as it
   is, behind the new text. Without an `X.famd` the note says that its handwriting cannot be read and takes none; text
   can be typed. With one, `X.famd` is shown and written as ever.
4. **Sync.** A version of `X.md` arrives, and its block does not hold all that the block here holds (or it has none): the version here
   goes into the history of the note first, always and not only at the usual pace. If that fails, `X.md` is not replaced and the sync
   tries again. The same when one of the two blocks cannot be read. An `X.famd` that comes in the same pull does not count: it may not be
   here yet. Changed on both sides, the two are merged or kept as ever; a conflict copy of `X.md` is a text note with a block of its own.
5. **Conversion and importer** (11.3, 11.6) do not look at the block. `X.md` becomes `note.md` byte for byte, with the block, and `X.famd`, where
   it is the note's, becomes `note.famd`. No page is made and nothing is compared. The first save of the archive that writes handwriting
   moves the block ("In an archive" below).
6. **With an `X.pdf` beside it** the new `X.famd` has to be certainly the note's by 11.3, at every moment from step 1 on.
   - The note has typed text, or `X.md` has the ink line of the block: it claims the file, and point 1 holds as it is.
   - It has neither: the ink line goes into `X.md` first, with the block still behind it. If that is not possible, the block stays.
   - The block says that it was made on a PDF (`pdfFrame` or `ink.pdfLayout`): a claim would contradict the file (11.3 step 3). The
     block stays and is shown, and the note takes no handwriting until the PDF has its own name (11.6).
   - `X.famd` is certainly the PDF's: for the note it is not there. The block is shown, read only, with the sentence and the
     button of 11.6, and it is never compared with the PDF's file. Once the PDF has its own name, point 1 holds.
   - `X.famd` is unclear: it is shown as in 11.6, and the block stays.

**After a kill** the files say where it stopped, and nothing has to be remembered. Before step 1 of point 1: only the block. After it: both
with the same strokes, and the next save that writes handwriting takes the block out (point 2). After step 3: an ordinary note. After the page of
point 2 was written: the page with these bytes is there, so no second one is made.

**In an archive** points 1 to 3 hold with `note.md` for `X.md` and `note.famd` for `X.famd`. Every archive of a note with a block has it in
`note.md`, since the conversion takes `X.md` byte for byte. Opening and a save of the text leave it there. At the first save that writes
handwriting, the note as it was goes into the history, and both entries change in one write of the archive: without a `note.famd` the
block becomes one, together with the change; else the block goes or becomes a page, as in point 2. The page is a file beside the archive,
`X (Handschrift).famd`, written and read back before that save. An app that only shows archives shows the block when there is no
`note.famd`, and never as text. A loose `X.famd` that the importer finds beside an archive with a block and no `note.famd` goes in as in
11.6, and the block is then decided by point 2.

**Links and exports.** Where `X.famd` is shown, what goes out of `X.md` or `note.md` leaves the block out: a link never carries
handwriting the note itself does not show.

**The sentence when a page was made**, in every language of the app: "In „X“ lag noch ältere Handschrift. Sie ist jetzt eine eigene Seite: „X (Handschrift)“." /
"“X” still held older handwriting. It is now a page of its own: “X (Handschrift)”."

**An app that does not know this rule** shows no handwriting for "only the block", or cuts the block out at a save. It loses nothing for
good where the others have the rule: its `X.md` arrives there as in point 4. What the rule leaves behind (`X.md` without a block, `X.famd`,
a page) are ordinary files that every version reads.

---

## 12. File association and opening

- **Windows (NSIS, per user).**
  - electron-builder registers the extension:
    `fileAssociations: [{ ext: "fanote", name: "FaNotes.Note", description: "FaNotes-Notiz", mimeType: "application/vnd.fasrv.fanote+zip", icon: "build/fanote.ico", role: "Editor" }]`,
    which writes `HKCU\Software\Classes\.fanote` and the ProgID.
  - `build/installer.nsh` adds the verb `HKCU\Software\Classes\FaNotes.Note\shell\inhalt` ("Inhalt anzeigen") →
    `"$INSTDIR\FaNotes.exe" --show-contents "%1"` (decision 0.6), and the uninstaller removes it (as it removes
    `.fnsearch`).
  - The portable build registers nothing; double-click works after "Mit FaNotes öffnen".
- **Linux.**
  - `packaging/fanotes.desktop` gets `MimeType=x-scheme-handler/fanotes;application/vnd.fasrv.fanote+zip;` (it
    already uses `%U`).
  - A shared-mime-info package `fanotes-fanote.xml`:
    `<mime-type type="application/vnd.fasrv.fanote+zip"><comment>FaNotes-Notiz</comment><sub-class-of type="application/zip"/><glob pattern="*.fanote"/><magic priority="60"><match type="string" offset="30" value="mimetypeapplication/vnd.fasrv.fanote+zip"/></magic></mime-type>`.
    `sub-class-of application/zip` makes file managers offer their archive tools under "Öffnen mit". The magic
    matches because `mimetype` is the first, stored entry (as in ODF and EPUB).
  - Where it is installed:
    - the Arch package installs it to `/usr/share/mime/packages` (as `application/x-fanotes-search` today);
    - the AppImage and tar.gz write it to `~/.local/share/mime/packages` and run `update-mime-database` at first
      start, the way `protocol-handler.cjs` writes the URL handler.
- **Desktop opening.**
  - `main.cjs` gains argv handling (first start and `second-instance`) for `.fanote` paths; today only `fanotes://`
    and `.fnsearch` are accepted (`queueNoteLinkFromArgv`).
  - A file inside the current vault opens as that note.
  - A file outside the vault is validated and then offered with "In Tresor übernehmen" (copied into the vault root
    with a free name and opened) or "Inhalt anzeigen". Editing it in place outside the vault is not part of v1.
  - The file is validated with `openFanote` before anything is shown.
- **Android tablet app.**
  - `ShareIntakeActivity` (already exported) gets VIEW and SEND filters for `application/vnd.fasrv.fanote+zip`.
  - For `application/octet-stream`, a `pathSuffix=".fanote"` filter is added. Content URIs often carry no name, so
    intake checks `looksLikeFanote` (the first 100 bytes) before treating a file as a note.
  - No `application/zip` filter: it would claim every ZIP.
  - Manifest change only; no applicationId, signing or flavor change.
- **Kanti+:** no change (decision 0.6).

---

## 13. The core libraries

**TypeScript, `fanotes/src/lib/fanote/`.** Pure and dependency-free. It runs in the renderer, web, workers and
Node; the only platform API is WebCrypto (SHA-256).

| Module | Contents |
|---|---|
| `deflate.ts` / `inflate.ts` | the deterministic encoder (5.1); a bounded decoder (all block types, never past the declared size) |
| `zip.ts` | `writeZip` (byte-exact fields), `readZipDirectory` (all checks in 5.2), `extractZipEntry` (CRC-checked) |
| `paths.ts` | `entryNameProblem`, fold keys, UTF-8 byte order, stored-extension list |
| `canonicalJson.ts` | canonical manifest JSON |
| `manifest.ts` | constants, kinds, `parseManifest`, known keys |
| `archive.ts` | `writeFanote(input)` → `{ bytes, manifest }`; `openFanote(bytes, limits)` → `{ manifest, kind, readOnly, names, warnings, unknownKeys, read, readAll, actualContentHash }`; `fanoteContentHash`, `looksLikeFanote`, `sameFanoteContent` |

**Kotlin, `android/core/src/main/kotlin/ch/fasrv/fanotes/fanote/`.** The same API (`writeFanote`, `openFanote`,
`FanoteArchive`, `FanoteException(code)`) in the JVM-only core module. Inflate uses `java.util.zip.Inflater`,
bounded the same way; deflate is the line-by-line port.

**Golden vectors, `fanotes/scripts/fixtures/fanote/`.**

- `vectors.json` describes every input: text, base64, an xorshift32 generator, and repeats.
- Deflate vectors give the expected output hash.
- 4 valid archives (markdown, famd sheet with unknown keys and entries and a stale preview, PDF note, legacy
  `.markdown` without preview) give the expected bytes.
- 21 hostile archives give the expected error code: zip slip, absolute paths, backslashes, Windows device names,
  duplicates, case duplicates, a symlink, overlapping entries, a shared header, a bomb, CRC, encryption, method,
  huge declared size, no manifest, wrong mimetype, a float in the manifest, broken JSON, missing main entry, not a
  ZIP, trailing garbage.
- 2 archives from other tools give the expected warnings: data descriptors, directory entries, zlib deflate, no
  mimetype, a comment, Unix attributes, and a note edited by hand.

**Checks.**

- `npm run check:fanote` (`fanotes/scripts/check-fanote.mjs`, CI `fanote-format.yml`):
  - unit tests, including Kraft completeness of the length-limited codes;
  - deflate output checked against zlib, and zlib streams of every level read by our inflate;
  - bounds, names, canonical JSON, write/open round trips;
  - Python `zipfile` and `unzip -t` reading our archives;
  - the vectors byte for byte. `--write` regenerates them after an intended format change.
- `FanoteVectorsTest` (android/core, `:core:test`, CI `android-app.yml`, which now also runs on fixture changes):
  the same vectors in Kotlin, and Kotlin writing **the same bytes** as TypeScript.

---

## 14. Phase plan

Phases 1 to 4 are done; the table shows what each one held.

| Phase | Content |
|---|---|
| 1 | design, core libraries, vectors, CI |
| 2 | read support everywhere: desktop tree, opening, double-click, search, links, sync as a note; tablet and Kanti+ listing and opening; web and kanti-web read-only; server capability header and record (11.2, deploy first); ranged reads |
| 3 | write support: working copies, packing, preview, entry-wise merge, conflict copies, history snapshots; new notes as `.fanote` only once the account's state is `on`. **The first capable release ships phases 2 and 3 together, migration off** |
| 4 | migration: gate, leader, backup, journal, stragglers, convert back, file associations, Android intent filters |
| 5 | later: entry-level sync, streaming writer for huge archives |

---

## 15. The setting on the desktop

Everything that changes what a desktop writes is behind the setting `experimentalFanoteFormat` (default **on** since
2026.12.2-beta.5; Settings → Experimentell; `FANOTES_FANOTE_FORMAT=1` turns it on for one run). A vault that was
converted back stays as it is until the switch is clicked (11.5). With it off:

- no note is converted and new notes are plain files; the sync capability header still announces `fanote1` (11.2);
- archives that are already in the vault (another device, a test, a double-clicked file) are still listed, opened,
  edited, packed and synced, because refusing to edit an existing note would be worse.

With it on, the conversion (11.3/11.4) runs for local vaults at the first start and for synced accounts under the
leader lease, and new text notes are created as `.fanote` once the vault may hold them (11.3 step 8). Turning it off again stops new conversions; converted
notes stay archives until "convert back" (11.5).

Not behind the flag, because they protect every vault: the server's file limit (8.6), the chunked uploads and the
`413` handling (8.6: listed with a reason, no retry loop, the local file untouched) and the reading of archives that
already exist.

Checks (`.github/workflows/fanote-desktop.yml`): `check-fanote-sessions.mjs --big` (working copies, crash and kill
recovery, merges, conflict copies, 50 MB PDF timings), `check-fanote-readers.mjs` (ranged reads, AI access) and
`check-fanote-desktop-app.mjs` (the real app under Xvfb with the setting on: tree, open/edit/pack, preview, search,
stories, new notes, rename, reload on external change, quit and crash recovery).

## Appendix A. Construction layers (ink document, 2026-12-07)

Helper lines of a geometry drawing (stroke field `construction: true`, see `src/lib/inkConstruction.ts`) can be grouped
into layers, like the layers of an image editor. All fields live in the ink (drawing) document of a page, inside
`note.famd`, so they travel in `.fanote` archives, sync and exports without a format change.

- Document fields (both missing in a note that never used layers; a plain note's file does not change):
  - `constructionLayers`: array of `{ id, name, color?, visible, locked, order }`. `id` is a string of at most 64
    characters, `name` at most 60 (empty = the default name), `color` is `#rrggbb` (missing = the construction colour
    of the drafting settings), `visible` is the default a viewer starts with, `locked` stops erasing and selecting,
    `order` is the position in the panel. At most 32 layers.
  - `activeConstructionLayer`: the layer id new construction strokes go to.
- Stroke field `layerId`: the layer of a construction stroke. `construction: true` is always written next to it, so an
  app or version that does not know layers (Android, older desktop versions) still shows and keeps the stroke as an
  ordinary construction stroke. Android keeps both fields (unknown stroke and document fields pass through,
  `ConstructionStrokeTest`).
- Migration: a construction stroke without `layerId` belongs to the default layer `construction` (created on demand,
  not stored while it is the only layer, unnamed, uncoloured, visible and unlocked). A `layerId` the list lacks (an older
  app saved the strokes without the list) gets an implicit layer with that id.
- Visibility is a view state. Toggling it never modifies or saves the note; the desktop keeps it per note on the
  device (`localStorage`, key `fanotes.constructionLayerView.v1`) and applies it over the saved `visible`. The saved
  `visible` is written from the current state whenever the note is saved for another reason, so it carries the
  author's choice to viewers (the website viewer) and to devices that never toggled the layer. It is not synced on its
  own, so hiding a layer never causes a sync conflict.
- Hidden layers are not painted, not exported (PDF, images, DOCX) and not hit by the eraser or the lasso; neither are
  locked layers. Colours: a layer colour wins over the global construction colour; the stroke's own `color` is only the
  fallback for apps that do not know layers.
- Unknown stroke fields now survive a load and save on the desktop (`readSavedInkStrokes` keeps every key it does not
  handle itself).
