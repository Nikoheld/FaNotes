# Sync

Sync keeps a vault identical across devices through an account on `fanotes.fasrv.ch`. Every
file leaves the device encrypted; the server stores ciphertext under random-looking ids and
can neither read note contents nor file names. This document describes the design, the
guarantees and where the code lives. User-facing surfaces are listed in `USER_SURFACES.md`.

## Moving parts

| Piece | Location | Role |
| --- | --- | --- |
| Server | `fanotes-site/sync-api.mjs` | Accounts, sessions, encrypted blob store, change feed. Mounted by `server.mjs` under `/api/v1/sync`. |
| Crypto | `src/lib/sync/crypto.ts` | Key derivation, key wrapping, per-file AES-GCM, HMAC file ids. WebCrypto only. |
| API client | `src/lib/sync/api.ts` | Thin typed wrapper over the HTTP endpoints; resolves the origin per request. |
| Engine | `src/lib/sync/engine.ts` | Scan → pull → push cycle, conflict handling, cursors, an external store for React. |
| Note work | `src/lib/sync/noteJudge.ts`, `noteWork.ts`, `noteWorkClient.ts`, `noteWorker.ts` | Parsing, hashing input, merges and packing of merge bases, in a worker for files of 32 KB or more. Each version of a note is judged once and remembered by its content hash. The same functions run in the window when the worker cannot answer. |
| Host (desktop) | `electron/sync.cjs` + `preload.cjs` | Raw vault file access and `safeStorage`-encrypted secrets over IPC. |
| Host (web) | `src/lib/sync/browserSyncHost.ts` | Maps IndexedDB stores to a virtual file tree; secrets and state live in the `meta` store. |
| Host (Android) | `android/core/.../sync/` (`SyncEngine.kt`), wired in `android/app/.../AppGraph.kt` and `android/companion/.../CompanionGraph.kt` | The tablet app (`android`) and Kanti+ (`android-phone`) share one Kotlin engine. Same account, crypto, path rules and `/api/v1/sync` routes. |
| Host (headless) | `folder-sync/` ([README](../folder-sync/README.md)), `scripts/check-folder-sync.mjs` (`npm run check:folder-sync`) | One folder, for example a network share, in sync without the app: the same engine and desktop host in a plain Node process (see "Headless folder sync"). |
| UI | `src/components/SyncSettingsSection.tsx`, `src/App.tsx` | Settings → Konto & Sync, status-bar item, palette commands, remote-change application. |
| Shares | `fanotes-site/user-shares.mjs`, `src/lib/sync/userShares.ts` | End-to-end encrypted shares to a username and the push channel (see "Accounts without e-mail" and "Shares between users"). |
| Check | `scripts/check-sync-all-notes.mjs` (`npm run check:sync-all-notes`): a synthetic vault (nested, linked, Unicode, long names, side pages, closed-app changes, failures, reconciliation, scopes). `scripts/check-sync.mjs` (`npm run check:sync`) | Crypto unit tests, path rules, transport retry, and a three-device end-to-end run against the real server module. |
| Live co-editing | `fanotes-site/live-relay.mjs`, `src/lib/collab/` | Real-time text (Yjs), ink and presence for shared notes (see "Live co-editing"). |
| Check | `scripts/check-live-collab.mjs` (`npm run check:live-collab`), `fanotes-site/live-relay.test.mjs` | Two and three simulated devices against the real server: concurrent text and ink, presence, latency, idle silence, offline, permissions, ciphertext only. |
| Check | `scripts/check-account-share.mjs` (`npm run check:account-share`) | Username-only accounts, device-key sign-in, cloud sync off by default, username shares, push and revoke. |
| Check | `scripts/check-share-vault.mjs` (`npm run check:share-vault`) | A share rests in every vault but its own: nothing of another vault reaches the other person, nothing is written, deleted or joined live there. |
| Check | `android/core/src/test/.../sync/CrossClientSyncTest.kt` with `scripts/cross-client-sync-driver.mjs` | Every client against one account: the desktop engine (real Electron host, Linux and Windows names) and the Kotlin engine as the tablet app and Kanti+ build it, all against the real server module. Notes, ink (v1 and v2), PDFs with annotations, pictures, `.fanotes/` metadata, homework, umlauts and emoji, CRLF, a 6 MB file, renames, moves, folder deletes, restores, offline edits on two clients, blank saves, NFD names, names Windows cannot hold, another account on the same tablet. Runs in `android-app.yml` (needs `fanotes/node_modules`; skipped elsewhere unless `FANOTES_CROSS_SYNC=required`). |

## Keys

```
password + salt ──PBKDF2-SHA256 (600 000 rounds)──▶ 64 bytes
                                                     ├─ wrapping key (AES-256-GCM)  never leaves the device
                                                     └─ auth key                    the only secret the server sees
vault secret (32 random bytes) ──wrapped with the wrapping key──▶ stored on the server, opaque
vault secret ──HKDF-SHA256──▶ data key   AES-256-GCM for file contents and metadata
                           └─▶ id key     HMAC-SHA256 over the path = the file's server-side id
```

- **Register** (password account) creates the KDF salt, derives both halves, generates the vault secret, wraps it
  and sends `{ email, authKey, kdf, vaultKeyWrap }`. The server scrypt-hashes the auth key
  again before storing it, so a database leak yields neither the auth key nor the password.
- **Login** first calls `prelogin` for the account's KDF parameters, derives locally and sends
  the auth key. The response carries the wrapped vault secret, which only the wrapping key
  on the device can open. Unknown e-mail addresses get a deterministic fake salt (HMAC of
  the address) so the endpoint does not reveal which addresses have accounts.
- **Password change** re-derives, re-wraps the same vault secret under the new wrapping key
  and revokes every other device: they must sign in again. File blobs are not re-encrypted
  because the vault secret does not change.
- **Key renewal.** After a password sign-in to an account with an older iteration count the app renews the derivation with
  the same password by itself. It sends `"keepSessions": true`: the server then keeps the other devices signed in. A server
  that does not know the field signs them out; the app sees that in the device list and says so. A real password change
  never sends the field.
- **Forgotten password** cannot be reset: without the password no key exists that unwraps
  the vault secret. The UI says so before an account is created.
- Every file blob is `12-byte IV ‖ AES-GCM(data key, plaintext, additional data = file id)`.
  Metadata (path, size, modification time) is encrypted the same way and travels in an
  `X-FaNotes-Meta` header. Contents are hashed (SHA-256 of plaintext) so devices can skip
  uploads and detect identical files without decrypting anything on the server.

Secrets on the device: the desktop stores the session token and the raw vault secret through
Electron `safeStorage` (OS keychain / DPAPI / libsecret) in the user-data directory; the web
build keeps them in the IndexedDB `meta` store of the vault database. Per-vault sync state
(cursor, known files with revision and hash) is stored next to them.

**A keyring that is locked** makes nothing look missing: only a file that is not there means "no sign-in" or "no device
keys". At the start the app tries to read the sign-in again after 5, 15 and then every 60 seconds, and with "Erneut
versuchen" in the settings. Device keys that cannot be read are never replaced or removed (no account without a password
can be made meanwhile). A sign-in that cannot be read is copied to `account.secret.unreadable-<hash>` before a new one
takes its place.

## What the server knows

Per account: username (optional on accounts made before usernames) and e-mail address (optional; either one signs in), the published sharing public key and its vault-secret-wrapped private half, scrypt hash of the auth key, KDF salt and
iteration count, the wrapped vault secret, device names and platforms, session token hashes
with timestamps, and a file table of `{ id, revision, size, sha256(ciphertext), encrypted meta,
deleted, updatedAt, deviceId }`. Blobs live at `accounts/<id>/blobs/<fileId>`. File names,
folder structure and contents are never visible to the server; sizes and change times are.

Everything under `FANOTES_SYNC_DIR` (default `/var/lib/fanotes-sync`) belongs to `www-data`,
the systemd unit lists it as the only writable path besides the other data directories, and
nginx streams `/api/v1/sync/` bodies straight to Node (270 MB at most). Cloudflare in front of it refuses a body over
100 MB, so no request carries more than 90 MiB.

## Endpoints

All routes are under `/api/v1/sync`. Authenticated routes need `Authorization: Bearer <token>`
and `X-FaNotes-Account: <accountId>`.

| Route | Purpose |
| --- | --- |
| `POST /prelogin` | KDF parameters for a username or an address (fake but stable salt for unknown ones). |
| `POST /username` | Claim a username (accounts that have none) and publish the sharing key. |
| `POST /email` | Add or replace the optional e-mail; the current auth key is required. |
| `POST /userkey` | Publish the sharing key once for an account that has a username but no key. |
| `POST /register` | Create account + first device, returns session and revision 0. |
| `POST /login` | Verify auth key, create a device session, return the wrapped vault secret. |
| `GET /account` | Usage, quota, device list, session expiry. |
| `POST /logout` | Revoke the calling session and remove its device. |
| `DELETE /devices/:id` | Revoke another device's sessions. |
| `POST /password` | Rotate auth key and vault-secret wrap; revoke all other sessions. With `"keepSessions": true` (only the literal true; the current key is needed all the same) the other sessions and devices stay: for renewing the key derivation of the same password. |
| `DELETE /account` | Remove the account and every blob (requires the auth key again). |
| `GET /changes?since=N` | Page of entries with revision > N (500 per page, `next` cursor). |
| `GET /deleted`, `DELETE /files/:id/revisions` | Deleted files whose archived versions still take space (id, encrypted meta, bytes), and deleting those versions for good (`If-Match`, `X-FaNotes-Delete: 1`; 409 when the file is not deleted). Only by the user's click, nothing expires. The tombstone stays. |
| `GET /files/:id` | Blob with `X-FaNotes-Revision`, `X-FaNotes-Meta`, `X-FaNotes-Sha256` headers; 204 for tombstones. |
| `PUT /files/:id` | Upload with `If-Match: <baseRevision>`; 409 with the current entry on a mismatch. |
| `DELETE /files/:id` | Tombstone with the same precondition. |

Limits (all numbers are under "Limits at a glance"): 1 GiB per file, 15 GiB (1 GiB for the first 7 days of a new account)
and 50 000 files per account, 20 devices, sessions expire after 90 days without use. Rate limits per address and per account guard `prelogin`, `register`,
`login`, `password` and `delete`. All of them can be tuned through
`FANOTES_SYNC_MAX_FILE_BYTES`, `FANOTES_SYNC_QUOTA_BYTES` and `FANOTES_SYNC_MAX_FILES`.

## Limits at a glance

`npm run check:docs` compares every value here with the code. The apps take the limits of the server from `GET /limits`
and `GET /account`; what a server does not name falls back to the value in the app.

| Limit | Value | Set in | Name |
| --- | --- | --- | --- |
| One synced file (server) | 1 GiB | `../fanotes-site/sync-api.mjs` | `DEFAULT_MAX_BLOB_BYTES` |
| One synced file (desktop reads at most) | 1 GiB | `electron/sync.cjs` | `MAX_FILE_BYTES` |
| One synced file when the server names no limit | 100 MiB | `src/lib/sync/engine.ts` | `DEFAULT_MAX_FILE_BYTES` |
| One request | 90 MiB | `../fanotes-site/sync-api.mjs` | `MAX_REQUEST_BYTES` |
| Files from this size on go up in chunks | 16 MiB | `../fanotes-site/sync-api.mjs` | `CHUNKED_MIN_BYTES` |
| One chunk | 32 MiB | `../fanotes-site/sync-api.mjs` | `CHUNK_BYTES` |
| Storage per account | 15 GiB | `../fanotes-site/sync-api.mjs` | `QUOTA_BYTES` |
| Storage in the first days of an account | 1 GiB | `../fanotes-site/sync-api.mjs` | `NEW_ACCOUNT_QUOTA_BYTES` |
| Files per account | 50 000 | `../fanotes-site/sync-api.mjs` | `MAX_FILES` |
| Devices per account | 20 | `../fanotes-site/sync-api.mjs` | `MAX_DEVICES` |
| Older versions of a file on the server | 8 | `../fanotes-site/sync-api.mjs` | `MAX_REVISIONS_KEPT` |
| One file in a share between users (server) | 256 MiB | `../fanotes-site/user-shares.mjs` | `MAX_FILE_BYTES` |
| One file in a share when the server names no limit | 50 MiB | `src/lib/sync/userShares.ts` | `DEFAULT_SHARE_MAX_FILE_BYTES` |
| Files in a share between users | 3 000 | `../fanotes-site/user-shares.mjs` | `MAX_SHARE_FILES` |
| Size of a share between users | 512 MiB | `../fanotes-site/user-shares.mjs` | `MAX_SHARE_BYTES` |
| One file in a link share | 96 MiB | `../fanotes-site/share-files.mjs` | `fileBytes` |
| Files of a link share together | 512 MiB | `../fanotes-site/share-files.mjs` | `shareBytes` |
| Live state of a link share | 32 MiB | `../fanotes-site/share-live.mjs` | `stateBytes` |

## The sync cycle

The engine runs a cycle right after sign-in, 2.5 s after a local change is reported
(`syncEngine.notifyLocalChange()` from text saves and tree refresh), a few seconds after the pen rests (next
paragraph), every 60 s while automatic sync is on, when the window regains focus or comes back online, at once when
the server says that another device changed the vault (below), and on demand (palette → "Jetzt synchronisieren", or
the button in Settings → Konto & Sync).

**When handwriting starts a sync** (desktop, `src/lib/sync/inkPace.ts`). The main process reports every save of ink, a
text box, a highlight, pages beside a PDF or a worksheet to the main window (`noteLayerSaved` in `main.cjs`), also
those of a book in its own window, and `syncEngine.notifyInkSaved()` times the cycle. Each of these saves rewrites the
whole note, so they do not use the 2.5 s of text:

- 3 s after the last ink save (which follows the last stroke by 0.9 s, `inkAutosave.ts`): the pen rests.
- While someone writes on without such a pause, 30 s after the first save that waits.
- Never sooner after the last upload of notes than its size at 8 MB per minute, at least 10 s and at most 60 s (the
  regular round sends the note by then anyway). Counted from the end of the upload, so a slow line gets a pause too.
- The drawing record of a note (`.fanotes/assets/<id>.json`, the same strokes as plain JSON, up to ten times the size of
  the packed note) keeps a gap of its own by the same rule: the note goes up without it, the record follows with a
  later cycle, at the latest the regular round. "Jetzt synchronisieren" sends both at once.

The scan of a cycle packs the open `.fanote` working copies first (`packSettled`): those not edited for 2 s, and
those with edits older than 10 s even while someone writes by hand. Typed text waits for its pause (no text save for
10 s): a pack under the typist would let the next pull replace the copy the editor is based on. Archives with more
than 32 MB of stored files are left to the idle pack (60 s without an edit, at the latest 10 min). A pack made for a
running cycle starts no further cycle; idle packs follow the pace above.

**When a change reaches the other devices.** After every committed upload, delete or restore the server sends
`event: vault` with `{"rev": N}` (the revision, nothing else) over the open `GET /events` streams of the account's
other devices. The first change goes out at once, more of the same device within a second become one event. The
desktop pulls about 250 ms later (later when listing the vault is slow) and skips an event whose revision it has
already. The event starts nothing while automatic sync or cloud sync is off, or while the server asked for a pause. The
`ready` event that opens a stream carries the revision too, so a reconnect pulls only when something was missed. A
stream that stays silent for 100 s (the server writes every 30 s) is opened again. The 60 s poll stays as the
fallback. An older client ignores the event, and a newer client polls an older server as before. The desktop opens the
stream for every account, with or without a username.

**Order.** A pull takes files up to 8 MB first and bigger ones last, and the app shows what is on disk while the rest
still loads. A push sends new files up to 8 MB first, the newest in front, then changed ones, then big ones.

**Express lane.** While a cycle still moves files above 8 MB, the desktop fetches small files that other devices added
meanwhile beside it (`fetchNewSmallFiles`). On Android an added file is announced with `notifyFilesAdded` and a small one goes
up beside a running cycle (`uploadAdded`). The lane only takes what needs no decision: a path without a base and without a file here
(desktop), or without a base and without another version on the server (Android). Edits, deletes, data files, replaced
archives and clashes always go through the normal cycle. The cursor does not move for the lane.

1. **Pull.** Fetch `/changes` from the stored cursor. For each entry: look the id up in the
   local table; if unknown, download the blob to learn the path from its metadata. A remote
   change to a file that is currently open and dirty is *deferred* (the cursor is held back
   so it is retried next cycle) instead of overwriting unsaved work. A remote change that
   collides with a local change to the same path becomes a conflict copy (see below).
   Applied changes are written atomically (temp file + rename on desktop, single IndexedDB
   transaction on the web) and reported to the app, which refreshes the tree, reloads clean
   open tabs and closes tabs of removed files. The editor takes the new text over as small changes
   (`src/lib/outsideText.ts`): caret, selection, undo steps and the text in the window stay where they are, and what was
   typed and not yet handed to the app is kept and reported together with the new text. An older report of the editor that
   the app hands back late is no outside text and changes nothing. Checks: `npm run check:editor-outside-text`,
   `npm run check:typing-during-sync` (real app, second device, both panes).
2. **Scan.** Walk the vault (up to 3 operations in parallel) and compare size + mtime with
   the last known state; hash the changed files.
3. **Push.** Upload changed files with `If-Match` on the revision the device last saw;
   delete remotely what disappeared locally. A 409 means someone else changed the same file
   in the meantime. The 409 carries the server's current entry (revision, hash, metadata), and
   the device settles it right there, once (see "Conflicts" below).

**Scope.** Settings → Konto & Sync → "Anhänge synchronisieren" (default on). Off, only notes travel: `.md`,
`.markdown`, `.famd`, PDFs, writing projects (`*.story`) and everything under `.fanotes/` (companions,
`pdf-side` pages, metadata, the per-device account statistics in `.fanotes/stats/`, see STATISTICS.md). Images and other files are attachments. Every
synced file type stands in the desktop's file tree (`electron/tree-files.cjs`), also one FaNotes cannot open. Turned on again, the
setting lists everything from the start, because the skip list holds only 1,000 entries. Entries that did not fit
(a linked folder that is offline for long) are remembered as a mark in the state: once there is room again, or that folder is
back, everything is listed from the start. Marks for deleted and renamed files have no limit. The desktop lists the vault in a
worker thread (`electron/sync-scan.cjs`), so a big vault does not hold up the pen. Linked folders (folder locations)
take part: the desktop host walks their real folders and maps files back to the logical path; a file that
is new on this device is written to the folder's first location. Local-only: other dot folders, history,
trash, caches, temp and lock files.

**Failures are never silent.** A file that cannot upload (above the server's limit of 1 GiB, unreadable or damaged, refused by
the server, account storage full) is listed in `failed` with its reason: the status line reads "3 Dateien
nicht hochgeladen", Settings → Konto & Sync lists each file with a retry button. One refused file does not stop the
files after it. Changes that wait (an open note, notes in the new format before the account is converted) are named as such,
never "synced". A note with two versions is announced once on every device. Sign-in, network and server-wide errors still end the cycle.

**Reconciliation.** On start, after sign-in and after a connection came back (offline error or the `online`
event) the cycle first compares the local manifest with the server's file table (`/changes?since=0`,
metadata only). Anything the local manifest calls synced that the server lacks (restored backup, lost
upload) is forgotten and uploaded again. There is no timer for this; idle devices do nothing extra.

**Change detection** uses size and mtime, plus the status-change time (ctime) so an external edit that
restores the mtime is still found and compared by content. The time of the sync's own write is
remembered too, so a version that has just arrived is not read a second time.

Skipped: the local history (`.fanotes/history`), the tablet trash (`.fanotes/trash`), tree cache, onboarding state, hidden files
other than `.fanotes/`, editor lock files (`.~lock.*`, `~$*`, `*.tmp`), `.DS_Store`,
`Thumbs.db`, `desktop.ini`, and anything above the server's limit for one file (reported in the log).

**A note that became much shorter** (under a quarter, from 4 KB) is uploaded only when the user cut it in the open editor,
which had loaded the whole file (`markEdited`; kept in the state until the upload). Otherwise it may be half a file: it
becomes a conflict copy and the note comes back.

Conflict copies are named `<name> (Konflikt <device> <YYYY-MM-DD HH-MM>).<ext>` in every interface language, because
installed versions find them by that word. Read are also `Conflict`, `Conflit` and `Conflitto`, for a later version that
writes them. They stand next to the original and are listed in Settings → Konto & Sync until dismissed.

## Conflicts

A change from another device meets a local change of the same file either in the pull or as a 409 on
upload. Both take the same path (`applyRemote`), in this order:

1. **Same note.** Equal canonical bytes, equal identity (page statistics and timestamps left out), or the
   same text apart from line endings and a byte-order mark: the server version is taken, no copy.
   - Also the same note as another writer stores it (2026-12-09): the desktop and Android write the keys of an
     ink page in different orders, so equal pages are compared value by value (`sameNoteContent`; inside a
     `.fanote` entry by entry, `sameFanoteContent`). This needs no merge base, so a device that signs in with
     notes it already has does not copy them.
2. **Automatic merge** (desktop, `src/lib/sync/autoMerge.ts`), only when it is provably lossless:
   - Markdown and the prose of a `.famd`: three-way line merge against the version both devices last had
     in common. Accepted only when the two sides' changes are separated by at least one unchanged line
     (identical changes count once). The result is checked by projection: undoing one side's hunks must
     give back the other side exactly, and the other way round.
     - A side that only rewrote the line endings or the byte-order mark (a Windows editor) made no edit:
       the other side's text is taken (2026-12-09).
     - Lines both sides added at the very same place, replacing nothing (two devices that each add to the
       end of a list), keep both blocks: this device's first, lines both blocks start or end with once
       (2026-12-09). An added line next to a line the other side edited or removed is still not merged.
     - A last line without a line break (most notes end like that) is merged as if it had one, so a line
       added after it is an added line and not an edit of the last line. Whether the result ends with a
       line break is settled three-way on its own: a side that changed it decides, else it stays.
   - Ink: strokes have no id in the file, so a stroke's identity is its exact content. The result is the
     local strokes minus those the other side erased, plus those it added. Every other payload part must be
     changed on one side only (or identically on both); duplicate strokes or anything else changed on both
     sides is not merged.
     - The drawing is the strokes and what they are stored against (the page frame, sections, PDF layout,
       layers). A side that left the drawing as it was gives way to the other side's drawing as a whole;
       strokes of both sides are united only when the rest of the drawing is the same on both.
     - What is no drawing never blocks that (2026-12-09, `INK_DERIVED`): the invisible search transcript
       and its time (the editors rewrite them in a save of their own a few seconds after every ink edit),
       each device's recognition setting, the solver's results, the overlay quality stamp. Each is settled
       three-way on its own; two different transcripts keep every line of both, two different settings
       keep this device's.
   Android runs the same rules (`AutoMerge.kt`); `scripts/fixtures/merge-golden.json` holds both clients to
   the same bytes.
   The merge is written here, uploaded in the same cycle with the remote revision as base, and logged
   ("... wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.").
3. **Conflict copy** as before, whenever 1 and 2 do not apply. Nothing is ever dropped.

**A new note under a freed name.** A note was renamed, moved or trashed, and another one takes its name before the sync ran.
The server still has the old note under that path. Nobody may take the new note for an edit of the old one:

1. The user's own rename, move or trash marks the path and the files the app really took along (`markGone`; the desktop's
   main process lists them, `electron/gone-files.cjs`). A companion that is missing for another reason is not in that list and is
   put back. Marks of a conversion or an import do not count for the rules below.
   The files go one after the other, and the list is only known at the end. So the path and the names that can go along are noted
   *before* the first one moves (`beginLeaving`, `leaving` in the sync state) and withdrawn when the change ended, also when it
   failed. While one is noted, a sync puts no missing file back, and it looks once more right before it writes one that it had
   already downloaded. When the app ended in the middle, the next push settles the note: what is gone gets the user's mark, what
   still lies there is not deleted, and what cannot be reached waits (`settleLeaving`).
2. A file at or under a marked path whose size or time is not that of the synced version is remembered as *replaced*
   (`replaced` in the sync state) until it was uploaded or is gone: the mark ends with one cycle, the upload may not.
3. A replaced file goes up as it is, however much smaller, also while it is still empty. One that cannot be read waits: it is
   neither sent nor overwritten. The task list and the calendar keep their own rule. A replaced `.fanote` counts as unchanged
   only when its bytes are the same, not when only its text is (an untouched template), and a delete from elsewhere, meant
   for the old note, does not take it.
   When the delete of the old note is already on the server, there is no common version left to compare with, and the server
   guards the deleted note against a much shorter one. This device therefore remembers the names it freed with the revision of
   that delete (`freed`, the last 500; also for a rename outside the app that it recognised) and sends the clear flag when the
   server still has exactly that delete. A name freed on *another* device is not covered: a short note there is listed as not
   uploaded until it has grown.
4. When the other device edited the old note meanwhile, the new note keeps the name and the edited old one becomes a conflict
   copy. The device with the new note knows that from 2. Both devices also know it from the archive: with a common version, a side
   whose `created` is a readable time and **different** from every date the common note is known by, later or earlier, is another
   note. The two are not merged, whatever the entries are (text, ink, pictures, side pages); a delete meant for the old note does
   not take it; and it goes up also when its text is that of the common version (a template). A missing or unreadable date
   (anything but date, time and offset) proves nothing, and the lists are exempt.
   Shared cases: `scripts/fixtures/fanote-note-dates-cases.json`.
5. The dates a note is known by are that of the common version and that of this device's own file at the last sync (`created` in the
   sync state; `dates` beside it when there is more than one, at most four, the common version's first; older versions ignore both). They differ when one note was converted on two
   devices: a file with equal content is left as it is. An edit of such a file goes up with the date of the common version and
   nothing else changed (`withDate`; an archive this version can only read goes up as it is), and a merge writes that date too, so
   the other devices never see a new one. The file here keeps its own. Once the server's version takes its place, its earlier date is
   still kept in `dates`.
   The record of an older version has no `created`. The date is added while the file is unchanged since the last sync (its bytes are
   the common version's, or its content, size and time are those recorded), a part of the files per cycle after the uploads and only until the user writes, and never while a mark
   from 1 or 2 is open.

Limits: a note whose conversion was undone and that was converted again, or that was converted twice and edited before this version
first saw it unchanged, counts as another note: when both sides changed, both are kept. A loose `.md`/`.famd`
has no such date: when the device with the new note syncs first and both notes share lines, the other device still merges its
edit into the new note. Its own version goes whole into the note's history first when the merge takes a quarter of its lines
or half of its ink away (`losesMuch` in `electron/note-history.cjs`), not only every 12 hours.

**The task list and the calendar after a trash.** Trashing is the user's own deletion and holds as long as nobody changed the
list elsewhere after the last common version. When another device did, *changed* beats *deleted*, as for any note: its list
comes back with everything in it, and the entries of the new list join it. What the other device added is a new entry and
stays in every order. When the new list was already on the server before the other device synced its addition, that device
merges with the common version: the addition and the new entries stay, the events trashed before it stay away. Rules for the
entries: `MANAGED_NOTES_MERGE.md`, "A new list in place of a long one".

The common version (the *merge base*) is kept per note by the desktop (`mergeBases`): the exact
ciphertext the server holds for the revision this device last synced, encrypted with the vault's data
key, in its own slot of the sync state store (`state-<sha256(account, vault, file id)>.json` in the sync
directory; JSON `{ v: 1, kind: 'merge-base', id, revision, sha256, blob }`). It is written best effort
behind the cycle, only for `.md`/`.markdown`/`.famd` up to 8 MB, and used only when revision and hash match
the manifest. A device without it (an older build, the web app, a fresh sign-in) keeps the conflict copy.
The manifest format is unchanged.

**Strokes that arrive under an open board** (desktop, `electron/ink-arrival.cjs`). An ink save writes the board's whole page, and
the board reads nothing while it holds something unsaved, so the file can have strokes that board never saw. The board gets the
name of the version it loaded (`inkVersion`) and gives it back with each save (`inkBase`); main keeps those versions in memory
(`ink-versions.cjs`). When the file is another version by then, or is replaced while the save is composed:

- strokes the file has and that version had not join the page, placed by the page box in pixels (the board may have grown the page);
- strokes gone from the file go, unless they were changed on the board; strokes erased on the board stay erased;
- sections, layers, another PDF column or a page box that does not fit are never guessed: the other version is kept as a
  conflict copy and the board's page is saved.

The board takes the strokes in at its next quiet moment (`arrivedInk`). Until then each save compares again, so they stay in the
file. A version that is no longer known (after a restart, or many pages ago) counts as the file when the save began.
The save only replaces the file it read, five attempts at most; on a drive that reports another time or inode at every look
the bytes decide.

### Two notes of one name, and one note with two dates (`.fanote`)

An archive keeps the date in its manifest (`created`) for life, so a file whose readable date is another one, earlier or later, is
another note: it is never merged with the one the devices had, a deletion of that one does not take it, and it is uploaded even when
its content is the same (two notes of one template). A date that cannot be read proves nothing. The task list and the calendar are
exempt: the apps write them anew.

One note can have two dates: converted on two devices, each archive has its own. With equal content the file here is left as it is, and
its date is recorded beside the common version (Android: `created` in the file's entry of the sync state; older versions
ignore it and drop it when they write the state). Both dates are then that note. Such a file is uploaded with the common version's
date, so the other devices never see a new one.

A record of an older version has no such date. While the file is unchanged it is the same note whatever its date says, and
the date is added, up to 64 MB of archives in a cycle. Unchanged means: the hash of the whole file is the recorded one (a new time does not
matter), or, when the recorded hash is that of the other device's archive, the same content, size and time. The marks of the user's own rename or trash go before all of this.

Accepted limits: another program that puts a note with the same content, size and time under the name before the date was
added is not noticed. A note converted twice and edited before the first cycle after the update can end as a conflict copy,
and so can one whose other device still runs an older version.

### Files the app itself moves or deletes (Android)

The store announces a rename, a move or a deletion before the first file leaves (`NoteChanges.going`: the note, its `.famd`,
side pages and versions in one report) and says at the end what really went (`gone`) and what did not (`stayed`). In between the
sync treats these paths as busy: it neither brings them back nor deletes them in the account. The open report is in the
state as `leaving` (older versions ignore it). When an app ended in the middle, the next cycle drops the mark of every file that still
lies there and deletes only what is really missing. A folder that lists nothing, or lacks other files nobody took away, may not
really be there (a card, a storage provider): then nothing is decided and the report waits (`settleLeaving`). When files come back
into it, it had been emptied, and what was announced comes back too. A file that is being brought back is looked at again right
before and after it is written.

Limit, as on the desktop: when a rename fails halfway and a sync ran in between, the file that had moved is put back, and the
copy the sync had sent under the new name stays beside it. And when the folder had also lost other files after the app ended in the middle of a
rename, the note can come back under its old name as well: a duplicate instead of a deletion on a guess.

### The first ink of a note, drawn on two devices

Each device gives new ink its own id and its own page size, so two first drawings used to be two different pages and
always ended as a conflict copy. When the common version has no ink and no ink link, they are merged
(`src/lib/sync/firstInk.ts`, Kotlin twin `FirstInkMerge.kt`, shared cases in `scripts/fixtures/first-ink-cases.json`):

- The remote id wins; this device's link in the text is changed to it and the text is merged as usual.
- Both drawings go on one page: the larger origin, and from there the larger rest of either page, per axis. Points move by
  the rule of a growing page, `new = (old * old size + added paper) / new size`. A side that is on that page already keeps
  its points as they are. All strokes stay, equal ones once.
- `title`, `paperStyle` and `createdAt` take this device's value when both differ. What only one side has is kept.
- The drawing record of the winning id gets the merged ink when it is on this device; the other record stays.
- Both notes are kept as before when there is no common version, one stroke id stands for two strokes, both sides have
  different sections, or the page sizes differ and a side has text boxes, note links, annotations, sections or a stroke
  without readable points.

### A task list or calendar in the trash

When one device trashes the list (or renames it) and another device changed it meanwhile, the change beats the deletion: the list stays
with its old entries too, joined by whatever the first device has put in a new list since. Without a change by the other device the
trashed list stays in the trash. How two lists are joined is in `MANAGED_NOTES_MERGE.md`.

Whether the list is a new one or the old one put back is the rule of `MANAGED_NOTES_MERGE.md` ("A new list in place of a long one"),
with the desktop's cases (`scripts/fixtures/new-list-cases.json`, `common`). Android asks at each look while the mark is open
(`isListWrittenAnew`). The mark goes once the account's version is the common one (merged, sent, or found there already), after that write or upload
went through, and stays while the list was not compared yet (it was busy, or a save came in between). A list taken away once more
meanwhile keeps its mark: the engine counts how often a path was taken away.

### `.fanotes/` metadata

The small JSON files under `.fanotes/` are written by every client, often on their own (a page turn, a colour,
a timetable poll), so a whole-file conflict copy was the usual outcome of two devices touching the same file.
They now settle by path (`src/lib/sync/metaMerge.ts`, Kotlin twin `android/core/.../sync/MetaMerge.kt`):

| Files | Policy on a clash |
|---|---|
| `folder-colors.json`, `file-colors.json`, `subject-books.json`, `recognition-model.json`, `toolbar.json` (toolbar profiles and folder assignments, only differences from the defaults; src/lib/toolbar/profiles.ts), `onenote/imports.json`, `stats/*.json`, `schulnetz/**` user data (desk, colours, hidden lessons, planned absences, grade book, hypothetical) and every other `.fanotes/**/*.json` not listed below | **merge**: per key three-way with the common version; without one, a union (a value only one side has is kept) |
| `assets/*.json` (ink mirrors of a note), `worksheets/*.json` | **three-way**: merged only with the common version; without it the conflict copy as before |
| `page-text/*.json`, `pdf-ocr/*.json`, `schulnetz/(connections/<slot>/)?{snapshot,lease,link}.json`, `assets/*.png` | **whole**: derived or polled; the newer file wins whole, no copy |
| `history/`, `trash/`, `tree-cache/`, `onboarding.json` (not synced), conflict copies, other files | unchanged |

Merge rules (identical in both languages, checked byte for byte against the shared vectors in
`scripts/fixtures/meta-merge-vectors.json`): objects merge per key; lists whose items all carry a unique string
`id` merge per id; lists of flat records without an id (a subject book) merge per the text fields every item has;
other lists of strings or objects are sets (an item one side removed and the other kept is removed). A value
changed on both sides goes to the newer entry (`updatedAt`, `modifiedAt`, `changedAt`, `savedAt`, `mtimeMs` of
the nearest object), then the newer file, then the larger device id. A key deleted on one side and untouched on
the other stays deleted. The result keeps the local file's indent and final newline and JavaScript key order, so
the desktop and the Kotlin apps write the same bytes. Files over 4 MB, or that are not both JSON objects or both
arrays, are not merged.

The common version is kept by the desktop as for notes (merge-base slots, now also for these paths) and by the
Kotlin engine inside its state (`metaBases`: revision, hash, text; up to 256 KB per file and 2 MB in all; older
versions ignore the field). The identity a sync compares for these files is their canonical JSON (sorted keys,
no layout), so a rewrite of the same data in another layout is neither an upload nor a clash. The desktop
writers skip a write whose data did not change (`electron/data-file-write.cjs`; the handwriting model ignores
`exportedAt`, the PDF text sidecar `createdAt` and `producer`), and the Android vaults skip a `.fanotes/` JSON
write whose bytes are already there.

**Homework tombstones.** `Hausaufgaben.md` merges task by task on every client. A task deleted on the desktop
leaves a tombstone (`deletedTasks: [{ id, deletedAt }]`); the Kotlin apps (tablet, Kanti+) now read, keep and write
them, record one on their own deletes, and honour them exactly as the desktop does: in the file merge and in the
merge with the published list a tombstoned task stays deleted unless it was changed after `deletedAt`, and a
confirmed publish clears them. Before, an Android save dropped them and the Kotlin merge brought the task back.

**Copies left by older versions.** Before each upload the engine looks at `(Konflikt …)` copies of these files
whose file exists. A **merge** copy is merged into its file (the file's own values win, keys only the copy has are
added); a **whole** copy is dropped in favour of the file; a **three-way** copy goes only when it holds nothing
new (for an ink mirror: no stroke the file lacks; for a worksheet: the same data). The copy is then moved to the
trash (desktop: the system trash; Android and Kanti+: the vault trash, `.fanotes/trash/`) and deleted on the
server, so the other devices drop their copy too; the open-conflict count no longer includes it. A copy that is
not JSON, holds something new, or whose file is gone stays and stays listed. Log: "Die Konfliktkopie „…“ wurde
in „…“ übernommen und in den Papierkorb gelegt."

Checks: `npm run check:sync-meta` (vectors, policy, desktop writers, web host, two desktops against the server),
`MetaMergeTest`, `SyncEngineTest` (Kotlin), `CrossClientSyncTest.metadataChangedOnEveryClientAtOnceMergesWithoutConflictCopies`
(desktop, tablet and Kanti+ at once).

**An answer that never came.** An upload can arrive while the app is killed or the connection breaks before the new
revision is in the saved state. The next pull then lists this device's own version as if another device had written it.
Rules, the same in the tablet's engine:

- `files` (hash and revision) changes only with the server's answer, or when a pull proves that the server has exactly
  these bytes. "Sent, answer unknown" is a small record of its own, one per file, written before the upload
  (`rememberSent`) and removed once the saved state knows a newer version. Its slot is named after the account, the vault
  and a random key of this sync state (`sentKey`), so another account, another vault or a state that starts again never
  takes it over. No record means nothing was sent.
- It counts only when the server's version *is* the upload: the SHA-256 of the encrypted bytes, which no two uploads share.
  Never the device id; a copied profile has the same one. That version is then the common one, also as merge base, and what
  happened here since (typed on, renamed, trashed) is an edit of it. If another device already wrote a later version, the
  history has no hashes to prove ours, so both are kept as in any clash.
- A record that cannot be read decides nothing: the change waits for the next cycle. One that cannot be written does not
  stop the upload.
- A delete whose answer was lost: a note the user took out of the trash or renamed back since (its mark is still open) is kept
  when that delete comes back with the pull, and goes up again.

Check: `npm run check:sync-lost-answer`.

**A 409 is settled once.** When the newer revision cannot be applied now (the note is open with unsaved
work, the pen mode holds the `.famd`, the server copy cannot be read here), it waits on the retry list,
and the file is not uploaded again until the pull has applied it: an upload from the old base can only
be refused again. Up to 2026.11.6 every cycle sent that upload again and got another 409 (the "409
storm": 93 % of all uploads of one account were refused for weeks). A server that is behind the device's
record (restored backup) makes the device compare its file as new; a note deleted elsewhere and heavily
shortened here stays on this device instead of being retried every cycle. A held upload is quiet while the newer revision only waits for the note to be closed;
when that revision cannot be used on this device (damaged, cannot be decrypted) the file is listed as not uploaded,
with the reason. An external rename (vanished file + same bytes under a new name) is recorded in the state
(`pendingRenames`, ignored by older versions) before the new name is uploaded, so a stop between the upload and the
delete of the old name finishes the rename on the next cycle instead of putting the old name back. No cycle starts
while a vault switch or a sign-in replaces the state.

**Server log.** Every refused upload or delete is logged with `reason` (`stale`/`guard`), `base` (the
`If-Match` revision), `current` (the server revision) and `fileKey` = first 16 hex of
`sha256("fanotes-sync-conflict\n" + account + "\n" + fileId)`: no file id in the log, but the operator can
match a key against the account's own file table. The tenth, hundredth, ... refusal of one file within an
hour adds a `sync-conflict-repeat` warning line. `journalctl -u fanotes-site | grep sync-conflict-repeat`
shows a loop at a glance; the same `fileKey@base` repeating is a client that does not settle its 409.

Checks: `npm run check:sync-conflicts` (merge rules, the storm, line endings, statistics, a server behind
the device), `npm run check:sync-fuzz` (random interleavings across 2-3 devices: no edit is lost, the vaults
converge, no second 409 from the same base, nothing uploaded for app-internal writes; `SYNC_FUZZ_SEEDS=500`
for a long run), `scripts/check-sync-storm-desktop.mjs` (the storm in the real desktop app under Xvfb, counted
from the local server's log), `fanotes-site/sync-conflict-log.test.mjs`.

## Android clients

The tablet app and Kanti+ follow the desktop's rules (paths, conflicts, guards); the differences are where the apps
run:

- **Sign-in** takes the username or the e-mail address, as on the desktop (`SyncApi.prelogin`/`login` send
  `username` when there is no `@`). Up to 2026.12 both apps sent every name as `email`, so an account made on the
  desktop by username could not sign in on Android at all ("Bitte eine gültige E-Mail-Adresse angeben."). An
  account without a password (device key, desktop only) still needs a password added on the desktop first.
- **When it runs:** right after sign-in, 2.5 s after a local change, at once for files the user added (`notifyFilesAdded`), every 60 s while the app is open, at once when
  the app comes back to the front and the last cycle is older than 20 s (`RESUME_SYNC_AFTER_MS`), and every 15
  minutes in the background through WorkManager while signed in (tablet: `SyncWork`, Kanti+: `NotesSyncWork`,
  both with a network constraint). Leaving the app right after an edit syncs that edit instead of dropping the
  waiting debounce.
- **Another account on the same device** (E-22, as on the desktop): sign-out leaves the `signedOutFrom` marker in
  place of the state; a sign-in with another account while the vault holds files keeps the notes on hold
  (`foreignVault`/`foreignAccountId` in the state, nothing pulled or pushed) and says whose notes they are, until
  the user taps "Mit diesem Konto synchronisieren" (`SyncEngine.adoptForeignVault`).
- **A note emptied in the editor** is marked as cleared (`noteIsBlank`, `clearedSyncPaths`) in both apps, as the
  desktop does; otherwise the blank file would be taken for damage and the server copy put back.
- **A folder picked through the system file picker** (tablet, SAF) cannot store `" * : < > ? \ |` or control
  characters in names: the provider would write `a_b.md` for `a:b.md`, and that copy would travel back as a new
  note. Such notes wait on the server (`VaultIo.holdsName`, logged with the reason) until renamed elsewhere; the
  app-private vault and Kanti+ keep every name Linux keeps. On Windows and in Windows-compatible
  folder sync the engine keeps local paths in its bases and uses the original path for IDs and encrypted metadata.
  A local `.fnw-` prefix marks reversible substitutions such as `?` → `？`. Literal look-alikes stay distinct.
  Numbered prefixes protect reserved devices and case collisions. A note and its drawing share the same stem.
  Unicode forms with the same server ID remain separate locally and the second upload waits for a rename.
  The first pull replays the manifest, including names previously skipped. Older builds ignore dot names and
  their bases. The files stay on disk and on the server, and the next upgrade replays the manifest again.
  If the resulting path is too long, shorten a file or folder name on another device.

## Failure behaviour

- A request that fails before any response is repeated once when repeating is side-effect
  free (all `GET`s and `prelogin`). Account creation, login, uploads, deletions and password
  changes are never repeated automatically so a lost response cannot become a duplicate.
- Network errors set the status to *offline* and retry after 30 s; server errors set
  *error* and retry with the regular interval. Both are visible in the status bar and the
  activity log.
- A 401 (revoked session, password changed elsewhere) signs the device out and keeps the
  local files.
- Switching vaults re-attaches the engine to the new vault's state; the account stays
  signed in.

## Headless folder sync

`folder-sync/` runs `engine.ts` over `electron/sync.cjs` for a folder that other programs write to and that can go away.
What differs from the app, all of it outside the engine except the options named here:

- In the app a file that vanished without a delete mark is put back. In a folder people delete files by hand, so the
  option `reviewMissing` decides: delete, put back, or leave the file tracked and ask again next cycle. The service
  deletes what two looks missed, and holds everything once more than 20 files or 10 % are gone.
- Every folder access and every upload or delete request passes a guard (file system, marker file). Its failure is an
  "offline" error, so the cycle ends with the state unchanged. The host's `beforeRename` asks once more right before a
  downloaded version takes the place of a file.
- `isPathBusy` covers files that are still being copied: they are neither read nor replaced nor counted as missing. A
  file whose contents are not complete yet (no end of the PDF, a run of zeros) is hidden from the scan in the same way.
- EIO on one file is not an error of the share when the marker and a new listing are fine: that path is busy for a
  growing pause and the cycle goes on. For the engine it is present, never missing.
- Deletes are written to the state directory before the first request goes out, so a crash does not reset the limit.
- `windowsVolume` applies the name rules of Windows on Linux, since the share is used from Windows and macOS too.
- It is a device of its own with the normal client header, it never claims the account's `.fanote` conversion, and it
  converts copied-in old notes only once the account is converted.

## Web build and development

The web build talks to its own origin, which nginx proxies to Node. `vite.config.ts` proxies
`/api/v1/sync` to `FANOTES_SYNC_API` (default `https://fanotes.fasrv.ch`), so a local server
can be used with

```bash
FANOTES_SYNC_DIR=/tmp/fanotes-sync FANOTES_PUBLIC_ORIGIN=http://localhost:5173 node -e \
  "import('./fanotes-site/sync-api.mjs').then(({ handleSyncRequest }) => import('node:http').then(({ createServer }) => createServer(async (q, s) => { const u = new URL(q.url, 'http://x'); if (!(await handleSyncRequest(q, s, u))) { s.writeHead(404); s.end() } }).listen(18790)))"
FANOTES_SYNC_API=http://127.0.0.1:18790 npm run dev
```

`npm run check:sync` starts the server module on a random port, loads the client modules
through Vite SSR, and drives three fake devices through register, edit, sign-in, conflict,
deletion, password change and revocation.

## Accounts without e-mail or password

A new account needs a username only (3 to 32 ASCII letters, digits, `.`, `_`, `-`; unique ignoring
case; the server keeps `usernames/<sha256(lowercase name)>` as the uniqueness index, claimed with an
exclusive hard link like the e-mail index). E-mail and password are optional.

- **Without a password** the "password" the client feeds into the normal derivation is a random 32-byte
  *device key*. On the desktop it lives in its own `safeStorage` file (`device-keys.secret`) next to the
  session secrets and survives sign-out, so the account can sign in again on this device. Losing the
  device loses the account and its cloud data; the UI says so ("Ohne Passwort/E-Mail ist dein Konto weg,
  wenn du dieses Gerät verlierst."). The web build cannot protect a device key, so it always asks for a
  password. The server stores `credential: "device-key" | "password"` only to let clients present the
  right UI.
- **Adding a password later** uses the normal password change (the device key is the "current
  password"); the account becomes a password account and the device key is deleted. **Adding an e-mail
  later** uses `POST /email`. An e-mail never allows a password reset: only the password (or device key)
  opens the vault secret, so the data cannot be recovered without it.
- Existing accounts are unchanged: they keep e-mail sign-in and have `username: null` until the user
  claims one in Settings → Konto & Sync, which also creates their sharing key.
- **Cloud sync is off for new accounts** (`syncVaultEnabled`, default `true` only for settings that
  already existed). The account stays signed in for sharing; the engine skips pull, scan and push until
  the user turns the switch on. Existing users' setting is not changed. **Signing in** to an existing account
  turns it on (2026.12): a device where it was off would otherwise never get the account's notes. Another
  account's notes on the device still wait (see "Android clients", which hold them the same way).

## One username per person

Settings → Konto & Sync is one page (Konto, Synchronisierung, Geräte, Teilen & Profil); the old "Profil" page is
gone and `initialSection: 'profile'` opens the new one. `src/lib/username.ts` holds the rules:

- **Signed in:** the username is the account's (`sync-api`, `usernames/<sha256(lowercase name)>`, unique, cannot be
  changed, the same on every device after sign-in). It names the person for user shares, in presence and as the
  verified name on link shares and live editing.
- **Not signed in:** the username is `deviceUsername` in the local settings only ("nur auf diesem Gerät"). It joins
  link shares as an unverified name (an editor token still protects it on that share).
- **Account without a username** (older accounts): the device name is offered first. `POST /username` claims it if
  free, otherwise the person picks another. An account that has one keeps it; the device name stays as the fallback.
- **Sign out** returns to the device name. Nothing is deleted on either side.
- **Names from before.** `profileUsername` + `profileOwnerId` (the profile secret, `profile-api.mjs`, a separate
  namespace of lowercase names up to 24 characters) keep working: as the device name while signed out, as proof
  for link-share joins (`legacyIdentity`), and for the bindings that already exist (they keep their name and
  token; a withdrawn token is renewed with the proof that matches the binding's name).

Server (all additive, nothing is rewritten):

| Where | What |
|---|---|
| `POST /api/v1/share/<id>/join` | `viaAccount: true` plus the sync session headers proves the account's username. The editor entry gets `accountVerified`. A name verified by the profile secret is not taken over by an account of the same spelling (and the reverse) unless the device holds the editor token. |
| `PUT /api/v1/profile` | `viaAccount: true` plus the sync session: the public name must equal the account's username (when it fits the page's rules). The record gets `accountId`, so any device of the account may publish and unpublish. A record made with a device secret is linked when its owner presents the old secret and the matching account. |
| `fanotes-site/account-identity.mjs` | Reads the account of a request through `authenticateSyncRequest`. |

Tests: `fanotes-site/account-username.test.mjs`, `scripts/check-username.mjs`.

## Shares between users

Sharing a note or folder with a FaNotes username keeps the end-to-end design:

```
account key pair   ECDH P-256, public half published at account creation (or when a username is claimed)
                   private half wrapped with a key derived from the vault secret -> every device opens it
share key K        random 32 bytes per share, made on the owner's device
K for the recipient  ephemeral ECDH with the recipient's public key + HKDF + AES-GCM   (keyWrap)
K for the owner      the same with the owner's own public key                          (ownerKeyWrap)
K ──HKDF──▶ data key and id key, exactly like the vault secret: file contents, encrypted metadata
            (path, size, mtime, hash) and the title all stay ciphertext on the server
```

The server only sees who shares with whom, the permission (`read` or `edit`), status, sizes, revisions
and times. Routes (all under `/api/v1/sync`, same bearer session):

| Route | Purpose |
| --- | --- |
| `POST /users/lookup` | Exact, complete username -> public key. No prefix search, no list; 30 per minute and 120 per hour per account, misses limited to 20 per hour. |
| `GET /shares`, `POST /shares` | List incoming and outgoing shares; create one (40 per hour, 15 per hour per recipient, 200 open per owner). |
| `POST /shares/:id/respond` | Recipient accepts or declines (optionally blocks the sender). |
| `PATCH /shares/:id` | Owner switches `read` and `edit`. |
| `DELETE /shares/:id` | Owner revokes (the ciphertext is deleted); recipient leaves or declines. |
| `GET /shares/:id/changes`, `GET/PUT/DELETE /shares/:id/files/:fileId` | Per-share change feed and blobs, same `If-Match` revision rule as vault files. |
| `POST /blocks`, `DELETE /blocks/:name` | Block or unblock a sender. |
| `GET /events` | Server-Sent Events push channel (below). |

Spam control: a recipient accepts or declines the first share from anyone. People whose share the
recipient accepted, and people the recipient shared with, are trusted and arrive already accepted. A
blocked sender gets a normal answer and the share is recorded as declined; the recipient sees nothing.
The owner learns that a share was declined and nothing more: a block, and every share sent after it, looks
exactly like a decline (same status, same event, same words in the app). The owner can remove the entry or
share again.
A recipient with 50 pending shares from unknown senders takes no more.

**Push channel.** `GET /events` is a long-lived `text/event-stream` response (nginx already runs
`/api/v1/sync/` with `proxy_buffering off` and a 300 s read timeout; the server sends a keep-alive
comment every 30 s and also sets `X-Accel-Buffering: no`). Events are small hints: `shares` (the list
changed: created, accepted, declined, permission, revoked, left), `files` (a share has new revisions) and `vault`
(`{"rev": N}`: another device of this account changed the vault; see "When a change reaches the other devices"). The
desktop app keeps it open while it runs and reacts by fetching, so a share, an acceptance, a change or a
revocation shows up at once; a missed event is repaired by a full listing on reconnect. While a list of
shares is on screen and the channel is down (a proxy that holds back event streams), the app asks for the
listing every 5 s; otherwise it asks every 90 s. Up to 24 streams
per account; a stream ends when its session is signed out. A later live-collaboration feature can use
the same channel and the per-share `seq` change feed without a format change.

**On the recipient's device** an accepted share is a folder `Mit mir geteilt/<person>/<name>` in the
vault (shown in the sidebar, which also has a "Mit mir geteilt" panel for pending requests). That folder
is never part of vault cloud sync. Revoking removes the local copy at once. With `edit` permission the
recipient's saves go back through the same share; on a clash the shared version takes the path and the
local one is kept as a "Konflikt" copy.

Limits: 90 MiB per shared file (one request; the server itself takes 256 MiB), 3000 files and 512 MiB per share. A shared note is its `.md` / `.famd` /
`.pdf` family, or its one `.fanote` archive; a shared folder is everything syncable below it. A share does not follow a rename of the
shared path on the owner's side. What happens when the note is converted to `.fanote`, when that is undone, and to shares of converted notes from before the title
named the archive: `docs/FANOTE_FORMAT.md` 2.5.

## Live co-editing

An open shared note (accepted share; the owner always, a recipient read or edit) is edited live, desktop app only. Everything below is built on the share key of "Shares between users"; the server never sees plaintext. A share is one owner and one recipient, so several collaborators are joined through rooms (below).

**Documents.** One Yjs document per note and share: `text` (Y.Text, bound to CodeMirror with y-codemirror.next, undo per user through Y.UndoManager) and `strokes`/`dead` (ink). Ink strokes are a `Y.Map` keyed by stroke id; each entry is its own small map (`j` JSON, `o` order). Add = new entry, erase = delete entry and remember the id in `dead`, move = rewrite `j`. A move writes into the entry's own map, so an erase that races with it wins and nothing comes back half-alive. A stroke that is still being drawn is not part of the document until the pen lifts. Famd files keep their format; stroke ids derive from the stroke content when a file is loaded, random for new strokes, and never reach the file. Yjs and y-codemirror.next are loaded on demand (`import()`), only when a shared note opens.

**Transport.** `POST /shares/:id/live/:channel` (channel = the room id once a room exists) sends, `GET /shares/:id/live/:channel?since=N` catches up, and the existing `GET /events` stream pushes a `live` event. The channel is an opaque 32-hex name (an HMAC of the note path under the share's id key). Message kinds: `u` update (buffered, ordered by one sequence per share), `p` presence (relayed, never stored), `i` init (first writer wins, 409 otherwise), `s` snapshot (replaces buffered updates up to `upTo`; the sender applies everything the server holds first). The payload is `base64(iv || AES-256-GCM)` with the share's data key and `live:<channel>:u|p` as associated data. Auth is the sync session; `authorize` runs inside the per-share lock, so a revoke or a downgrade to read wins over a queued message. A read-only user can fetch and receive but every `POST` (also presence) is 403.

**Limits.** 256 KiB per update, 8 KiB per presence message, 8 MiB per snapshot, 900 updates and 300 presence messages per account and 10 s, 32 notes per share, 4000 updates / 16 MiB buffered per note (then 413 with `compact`, the sender must send a snapshot; nothing is dropped silently). Updates above 48 KiB are not inlined in the push event; the client fetches them. The buffer is persisted per share (`live.json`, mode 0600) and removed with the share.

**Latency and idleness.** Local edits are batched per animation frame (fallback 32 ms) and sent as one merged update; while a request is in flight further edits coalesce. Presence goes out at most every 80 ms, only the newest state. Nothing is sent while idle: presence refreshes every 30 s while the note is visible and expires after 75 s, the SSE stream's keep-alive comment is every 30 s.

**Offline.** Unsent updates stay in an outbox (also persisted in the per-device cache) and go out on reconnect with backoff 1 s to 30 s. The push stream's reconnect triggers `resync()`: fetch since the last seen sequence number, apply (Yjs updates are idempotent), send the outbox. A device caches the document (`readState`), so edits made to the file while away are merged as a 3-way change on the cached lineage instead of overwriting.

**Persisting and the file sync.** The editor reports every change as usual, so autosave writes the merged text and ink to the normal shared file and the existing share path uploads it; people who are not online at the same time get it from there. While a note is live the file sync leaves that file alone for that share: pulls of it are deferred (no conflict copies), and an upload that finds a newer base takes the server's revision (nothing is uploaded when the server already holds the same text). When the session ends the normal sync runs again. A file that was edited outside a session and cannot be taken over by the live state is kept as a "(Konflikt …)" copy.

**Several collaborators (rooms).** A note shared with several people is one live room. The owner picks a room id and a random room key, wraps the key under each accepted share's data key (`wrapRoomKey`, associated data `liveroom:<channel>`) and registers the mapping with `PUT /shares/:id/live-room` on every share of the note; a writer who opens a note nobody started may register the first mapping (409 otherwise), and the owner may overwrite it. The server keeps a room with one owner: a recipient can only register a room that no other share has, the owner only on shares of their own (403 otherwise), and a room id is refused (404) on a share that does not map it while another one does. At its start the server withdraws rooms an older server had let onto shares of two owners, or onto a read-only and a writable share of one person; the apps then start a new room from the note's text. Everyone posts, fetches and is pushed to through their own share URL, but the buffer is one room (`live-rooms/<room>/live.json`) and presence reaches everyone. Membership is "owner or recipient of an accepted share that maps the room", checked on every message, so a revoke or leave takes effect at once. **Revoking** a share first makes the owner rotate: a new room and key for the remaining shares (`rotateRoomsBefore`), then delete the share. The removed person is pushed nothing, gets 404 on the old room, and could not decrypt later messages anyway. Their open collaborators reconnect to the new room (their file text seeds it). If a recipient leaves on their own, the server stops delivering to them at once, but the key is only rotated the next time the owner revokes someone.

**Limits of the design.** Edits made by the web or Android apps (no live support) reach a live session only through the shared file. Pen indicators show the other person's position as a fraction of the sheet. Ink in very large notes (more than the 8 MiB snapshot limit) falls back to the file sync.

## Live co-editing of link shares ("Gemeinsam")

An editable link share (`https://fanotes.fasrv.ch/share/?id=…`, mode `edit`) is not end-to-end encrypted: the
share record already holds the readable markdown. Its text is therefore a Yjs document **on the server**
(`fanotes-site/share-live.mjs`, Yjs vendored as `fanotes-site/vendor/yjs.mjs`), one per shared note:

- Desktop clients (`src/lib/collab/publicShareLive.ts`) keep a `LiveChannel` per bound note without encryption
  (`keys: null`, `serverCompacts: true`), long-poll `GET /api/v1/share/<id>/live/poll` (25 s, answers within
  ~30 ms of an edit) and send updates and presence with `POST …/live/send` plus their editor token.
- Every accepted update is appended to `<id>.live.log` before it is acknowledged; `<id>.live.json` is the
  compacted state. The text is written back into the share record (revision + 1, history of 4) about 1.5 s
  after the last keystroke, so the viewer, `GET /session` and older desktop versions keep working. An older
  client's `POST /edit` is merged into the document the other way round. Every write of the record's notes
  (materialization, `POST /edit` with or without `liveText`) loads the documents of all notes of the share and
  moves the live state's `marker` to the record's revision; a record found past the marker is merged three-way
  against its history entry for the marker, so text typed after it is never reverted.
- Updates are checked before they touch a document: only the root Y.Text `text` with plain strings, at most
  `noteChars` per note and `stateBytes` (32 MiB) for the encoded state of all notes of a share (tried on a copy
  near a cap; shrinking is always allowed). A refused update (400/413) changes nothing else: no state is
  unloaded, the pending materialization stays.
- A share made before live editing is seeded from its record text on first use (new random lineage).
- The browser page long-polls `GET …/watch` and repaints the text and the people editing.
- Joining (`POST …/join` with `token: true`) returns an editor token. A name with a token, or a FaNotes username
  proven with the profile owner secret, cannot be used by somebody else on that share. Older clients that join
  without asking for a token keep name-only editing for names nobody holds. The first verified join of a name
  withdraws the tokens handed out for it before (somebody may have typed the name first); a desktop whose token
  was withdrawn joins again with its verified username.

On the desktop every bound note keeps its session while the app runs, also when the note is not open: then the
module writes the file itself. Bindings (share, note path, name, token, basis) are stored per vault in the sync
state directory, so they survive restarts. `basis` is the text last both in the file and on the server; edits
made without a session (app closed, offline) are the file's difference to it and are merged three-way when the
session starts. Shares made by older versions are found in `shareRecent` and joined again on start (no basis:
every line of both copies is kept). `shareRecent` is app-wide, so each entry records the vault it was made in
(`vaultId`, the sync vault id); live uploads and this adoption only use the current vault's entries. Entries
made before 2026.11.6 belong to the vault where most of the share's notes exist and match its text (from three
lines on, 80 % of the share's lines); only those notes are bound, and when unsure nothing is. That finds the vault only: before
anything is sent each note has to be exactly what the page has. A note moved to
the trash stops following its share (undo binds it again), so a new note at that path never joins it.
Which note a link means is in its entry (`rootPath`, `source`, with `paused` and `unsent`, see FANOTE_FORMAT.md). `noteLog` holds
the ids of the last changes of it: of two copies of the list the one that has the other's last change is newer
(`electron/share-list.cjs`, `share.ts`), however many changes a window with an old copy made. Changed in both, a rename or deletion
in the app counts more than what a look found, then an archive with its identity; else the note has to prove itself again. The list is loaded after the start; notes renamed
or deleted before that wait in `localStorage` (`src/lib/sync/shareMoves.ts`, paths only) and are applied once, also when the app ends in between (their ids are in `noteLog`).
Handwriting and text boxes of a shared note still go through `POST /edit`.

### PDFs, handwriting and pictures in link shares

A link share holds every kind of note: markdown (with ink), PDF notes (also Word and PowerPoint files, shared as
the PDF note they are converted to), handwriting-only `.famd` pages and pictures, alone or mixed in a folder.

- **What a note is.** A record note may carry `type` (`pdf`, `handwriting`, `image`; missing is markdown),
  `file` `{ hash, mime, size, name }`, `sheet` (the handwriting page's geometry without strokes: `sourceWidth`,
  `sourceHeight`, origin, and for a PDF its ink frame `pdfFrame`) and `pages`. A PDF note's text is the body of
  its `.famd` (with the text marks), so the marks are live like any text.
- **Files** (`fanotes-site/share-files.mjs`). `PUT /api/v1/share/<id>/files/<sha256>` uploads the bytes once (the
  desktop asks with `HEAD` first); the server checks the hash, the type the note names (PDF, PNG, JPEG, WebP, GIF,
  by their first bytes) and the caps: `FANOTES_SHARE_FILE_BYTES` (96 MiB; the desktop app opens PDFs up to 512 MB, larger ones are not shared) and
  `FANOTES_SHARE_FILES_BYTES` per share (512 MiB). Files live in `<share dir>/<id>.files/<hash>` (0600), are swept
  when no note names them and deleted with the share. `GET` serves a file to anyone holding the link (that is the
  membership of a link share, view or edit) only while a note of the share names it, as an attachment with its fixed
  type, `nosniff` and a sandbox policy. Editors cannot change the bytes; the owner replaces a file by sharing again.
- **Owner key.** A share made by this version is created with `X-FaNotes-Share-Owner` (32 random bytes, kept in
  `shareRecent` as `ownerKey`); from then on `PUT`, `DELETE` and file uploads need it. Shares made before keep
  working without one, and cannot hold files.
- **Live ink** (`share-live.mjs`). Besides `text`, a note's Yjs document holds `strokes` (stroke id -> `{ j, o }`,
  liveInk.ts), `dead`, `fields` (text box id -> JSON, liveFields.ts), `fdead` and `meta` (`w`, `h`: the page the
  0-1 strokes refer to; `pages`: where the PDF pages sit, for the browser). The server checks every struct of an
  update against that shape (it resolves where an overwrite or an insert lands), refuses anything else with 400 and
  caps strokes (20 000), points per stroke and per note, text boxes, and the share's state (32 MiB). A refused update
  changes nothing. Answers carry `ink: 1`; desktops bind the board to the document only then. Strokes go out on
  pen-up, the pen position with the name as presence; undo stays per person (DrawingBoard keeps the others' strokes
  in its undo snapshots).
- **Older clients.** The record's `ink` and `textFields` are written from the document (same 1.5 s debounce as the
  text). An older client's `POST /edit` is diffed against the record it replaced: added strokes and boxes join the
  document, removed ones are erased there. The first desktop that brings a page to the document adopts the record's
  strokes it has no copy of. The whole-page merge of shareEdit.ts stays off for a note whose server keeps ink live.
- **The owner's files.** While a bound note is not open, publicShareLive.ts merges its page itself
  (`readPage`/`writePage`, sharedNotePage.ts): the others' strokes and boxes go into the `.famd`, strokes drawn
  while no session ran join the share, and strokes erased then (in `inkBasis`, the content ids last both in the file
  and the share, but gone from the file) are erased in the share. A stroke drawn live and read back from a file is
  matched by content, so it is never doubled, and an erase also marks its content id dead.
- **Joiners.** A PDF note is created from the downloaded bytes (`createPdfNoteFromBytes`) with the owner's ink frame,
  a picture becomes a note holding it as a worksheet, a handwriting page a `.famd`. Their page starts empty and
  fills from the document.
- **The browser** paints PDFs with pdf.js (vendored at `fanotes-site/public/vendor/pdfjs/`, the app's version,
  `scripts/vendor-pdfjs.mjs --check`), at the page boxes a desktop reported, with the ink and text boxes from the
  live document (`/watch`), and shows pictures; it is view-only ("In der Desktop-App bearbeiten" edits).
- **Not live.** Blank PDF side pages stay local (the board is not bound while they are shown: their merged page
  would move every stroke), study annotations, worksheet pictures inside markdown notes, the web and Android apps.

`fanotes://share/<id>` (strictly 32 hex) opens a share in the app: Windows registers the scheme at run time
(HKCU), the AppImage writes `~/.local/share/applications/fanotes-url-handler.desktop`, the Arch package's
desktop entry lists the MimeType. Without a username the app asks for one first (see "One username per person"):
the account's when signed in, otherwise a name that stays on this device.
