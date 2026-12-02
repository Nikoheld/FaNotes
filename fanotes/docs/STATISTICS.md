# Statistik and opt-in diagnostics

Two separate things live in Settings: the **Statistik** page (read-only; the account statistics below sync end-to-end encrypted with the user's own account, nothing else leaves the device) and the **Diagnose & Verbesserung** card (opt-in, off by default).

## 1. Statistik page

Settings, section "Statistik". Desktop and the web build (`StatisticsPage.tsx`, pure logic in `src/lib/vaultStats.mjs`, loader in `vaultStatsLoader.ts`); the Android tablet has the same page (`android/core`: `VaultStats.kt`, `VaultStatsLoader.kt`, mirroring `vaultStats.mjs`).

Shown:

- Vault: notes by kind, subjects with their folder colours, total size, largest, newest and recently changed notes.
- Activity heatmap: up to 53 weeks, from file modification times, page-stats active days and note history (Android also counts story progress).
- Streaks.
- Words: words in notes, words typed (page stats), words written in writing-mode stories (`progress/*.json`). Markdown syntax, comments, code blocks and the `.famd` payload do not count as words.
- Study time per weekday and per subject (account statistics, summed over the account's devices; see below). Android also shows strokes and pen time.
- Homework done/open/overdue and upcoming exams (Android reads `Hausaufgaben.md`; exams are recognised by words such as Klausur, Prüfung, exam, Test).
- Flashcards: due, reviewed, retention.
- Sync state, including the server usage the sync status reports.

Not shown, because the data does not exist: data uploaded (the sync engine does not expose it), and per-day app time (only per-note totals are kept; no new tracking was added).

How it is computed: in the renderer in small slices (four file reads in flight, yielding about every 10 ms), cached per file mtime and size, and aborted when the page is closed. A progress bar and skeletons show while it loads. On Android it runs on `Dispatchers.IO` with the same limits and is cancelled when the page is left. The charts are plain SVG/CSS with theme tokens, dark mode and aria labels. Everything is derived from the vault and the account statistics files in it; no request is made. Numbers and dates follow the UI language on both platforms (Android: `StatFormat.kt`, `StatFormatTest`).

Checks: `node fanotes/scripts/check-vault-stats.mjs`; Android `:core:test` (`VaultStatsTest`, `StatFormatTest`).

### Account statistics

What a device records about the user's own work (time on a note, typing time, words typed, pen strokes, pen time, notes opened) is kept per device in the vault, so it syncs with the account and every client shows the sum. Code: `src/lib/accountStats.ts` (format, pure), `src/lib/accountStatsStore.ts` (desktop I/O, `App.tsx` records), `android/core/.../desk/AccountStats.kt` and `AccountStatsRecorder.kt` (byte-compatible port, used by the tablet app and Kanti+).

Which numbers come from where:

| Number | Source |
| --- | --- |
| Notes, words in notes, subjects, size, flashcards, homework, exams, story words, edited days | Derived from the synced notes themselves (same on every device once synced; unchanged). |
| Time in notes, per weekday and subject; words typed; strokes and pen time; notes opened per day; active days from them | Recorded on the device. Before: only in that device's page stats (desktop `userData/page-stats`, `.famd` payloads kept per device). Now: `.fanotes/stats/<device>.json`, summed over all devices. |

Format (`v: 1`), written in a fixed key order so the same content always gives the same bytes (desktop and Kotlin alike):

```json
{"format":"fanotes-account-stats","v":1,"device":"k3x9q0a1bz","kind":"desktop","updatedAt":"2026-12-02T10:00:00.000Z",
 "days":{"2026-12-02":{"t":1800000,"k":600000,"w":120,"o":1}},
 "months":{"2024-10":{"t":9000000,"wd":[0,9000000,0,0,0,0,0],"a":1234}},
 "notes":{"Mathe/Algebra.md":{"t":1800000,"k":600000,"w":120,"o":1,"d":"2026-12-02"}},
 "other":{},
 "moves":[["Mathe/Alt.md","Mathe/Neu.md","2026-12-02"]],
 "base":{"at":"2026-12-02T10:00:00.000Z","from":"desktop-page-stats",
   "notes":{"Mathe/Algebra.md":{"t":3600000,"l":"2026-09-01T08:00:00.000Z|2026-09-01T08:00:00.000Z","wd":[0,3600000,0,0,0,0,0]}},
   "days":{},"other":{}}}
```

`days` are this device's totals per local day, `notes` its per-note totals (`d` = last day the note was used), `other` per-subject totals of notes beyond the cap, `base` the imported history.

Counters: `t` ms on the page, `k` typing ms, `w` words typed, `s` strokes, `p` pen-down ms, `o` notes opened (once per note and day). Rules:

- One file per install (desktop: the writing mode's writer id; Android: an id in no-backup storage). Only that device writes it, so files never conflict. A device id is 6 to 40 of `[0-9a-z]`; conflict copies and other names in the folder are ignored.
- Days are the device's local days. Days older than 731 days fold into months (`wd` = time per weekday, `a` = active-day bitmask). At most 1500 notes (the rest go to `other` by subject), 2000 baseline notes, 400 moves, 600 months; readers skip files over 2 MB.
- Notes are referenced by vault path (FaNotes has no stable note ids). A rename or move is recorded in `moves` and applies to entries whose last day is on or before the move day, folders included; a path that no longer exists counts under its subject. A `.md` / `.fanote` pair with the same stem is the same note.
- Unknown fields are kept on rewrite (forward compatible). A file that cannot be parsed is skipped by readers; its own device replaces it.
- Clock skew: totals do not depend on any clock (nothing is "last writer wins" across devices); a wrong clock only files time under another day.

Migration (once, idempotent): when a device first creates its file it adds a `base` from its page statistics (desktop: local page stats and `.famd` payloads; tablet: `.famd` payloads; Kanti+ had none). A file that already has a `base` never gets another, so a restart or a second run changes nothing. Copies of one note's record on several devices (a fresh device inherits a `.famd` payload, or the vault was uploaded earlier under another install id) share the lineage `createdAt|firstOpenedAt`, and the merge counts only the largest copy. From the moment a device books a note into its file it stamps the note's page stats with `accounted` (the counters at that moment); the baseline takes at most the stamp, so time is never in both the baseline and the day buckets.

Gate: signed in, a device without its file waits for its first finished sync cycle before creating one (the account may already hold it). Signed out, sync off, or notes on hold for another account (#1666): the file is written locally and never uploaded to the wrong account; it goes up with the vault once the user signs in or adopts the notes. Signing out deletes nothing.

UI: the Statistik page says "Statistik mit deinem Konto synchronisiert" (or "nur auf diesem Gerät") with the device count, and a small "Alle Geräte / Dieses Gerät" switch in the same row; the Sync card has a "Statistik" row. Kanti+ shows "Lernzeit in Notizen" on its Statistik screen. Display formats are unchanged.

Checks: `node scripts/check-account-stats.mjs` (format, damaged files, sum, renames, size bound, idempotent migration, gate); `:core:test` `AccountStatsTest` (same cases, byte-identical to the desktop) and `CrossClientSyncTest` (desktop, tablet and Kanti+ record time and all show the sum; another account's hold); `:app` `AccountStatsViewModelTest`; `:companion` `AccountStatsCompanionTest`.

## 2. Opt-in diagnostics

Card "Diagnose & Verbesserung" in Settings. Code: `src/lib/diagnostics.mjs` (pure helpers), `src/lib/diagnosticsClient.ts`, server `fanotes-site/diagnostics-api.mjs`, report script `fanotes-site/scripts/diagnostics-report.mjs`. Android has a Kotlin port with the same schema (v1) and rules; desktop test vectors run in its JUnit tests.

### Controls

- Two toggles, both **off by default**: anonymous usage statistics, and logs. While a toggle is off nothing for it is counted or sent.
- "Vorschau" shows the exact JSON that would be sent.
- "Jetzt Logs senden": a manual report of the scrubbed recent errors plus an optional comment. This is the only place with free text.
- "Meine Daten löschen": deletes everything stored on the server for this install id, then renews the id.
- "ID erneuern": a new random install id without deleting server data.
- At most one automatic send per 24 hours.

### What is sent

The payload (`schemaVersion` 1, `kind` `daily` or `report`) holds:

- `installId`: 32 random hex characters, created on the device and kept in local storage. It is not derived from the user, device or vault.
- `app`: version, platform, architecture, UI language.
- With usage consent: feature counters (names like `tool.<name>`, `view.statistics`, `view.settings-<section>`; counts only), error counts by key, startup time rounded to 100 ms, and the vault size as buckets (note count and MB, for example 100, 250, 500), never the exact number.
- With logs consent: up to 60 entries of error class (from an allow-list), an optional uppercase code, up to three app-bundle `file:line` frames (bundle file names only) and a 12-hex hash for grouping.
- The comment of a manual report, scrubbed (max 1000 characters).

### What is not sent

Note content, titles, file names, vault paths, subject names, the user name, IP addresses in the payload, or error message text. Errors are reduced to class, code, bundle frames and a hash; the message is used only to compute the hash (digits and quoted parts are normalised first). The existing bug-report path is unchanged and separate.

### Scrubbing

`scrubText` runs on the client and is repeated on the server (the two copies are compared by a check). It URI-decodes, then replaces tokens and secrets, URLs, e-mail addresses, IPv4/IPv6 addresses, pairing codes, every quoted segment, absolute and relative paths (including the home and vault directory), file names with known extensions, long hex hashes and long mixed tokens, plus the user name and vault folder words, with placeholders such as `<url>`, `<path>`, `<name>`. It over-redacts on purpose.

### Server

`POST /api/v1/diagnostics` (64 KB cap; payload re-validated and re-scrubbed; 12 per install per day and 60 per IP per hour, answered with 429) and `DELETE /api/v1/diagnostics/<install id>`. Records are appended to one JSONL file per day in the data dir (mode 0600, writes serialised), with a 1 GB data-dir cap and 90-day retention. The server keeps no IP address in the record. Frames of the Android package `ch.fasrv.fanotes.*` are accepted only after the server version that includes PR #1211 is deployed; until then Android frames are dropped and nothing else changes.

Read the data with `node fanotes-site/scripts/diagnostics-report.mjs [--dir /var/lib/fanotes-diagnostics] [--days 30] [--json]`. It aggregates installs, versions, platforms, errors, feature usage, startup times and note-count buckets.

### Deploy (from PR #1203; an operator step, not done by merging)

1. Create `/var/lib/fanotes-diagnostics`, owned by the user of the site service.
2. Install the updated `fanotes-site/deploy/fanotes-site.service` (it sets `FANOTES_DIAGNOSTICS_DIR` and adds the `ReadWritePaths`) and run `systemctl daemon-reload`.
3. Install the new `location` for the endpoint and the `limit_req` zone from `fanotes-site/deploy/fanotes-fasrv.conf`, then `nginx -t` and reload nginx. The same change makes `$fanotes_client_ip` trust `CF-Connecting-IP` only from Cloudflare ranges: verify the list against cloudflare.com/ips.
4. Restart the site service.
5. Optional: `FANOTES_DIAGNOSTICS_MAX_BYTES` changes the 1 GB cap.

### Checks

`node fanotes/scripts/check-diagnostics.mjs`, `node --test fanotes-site/diagnostics.test.mjs`; Android `:core:test` (`DiagnosticsTest`).
