# The journal on this device

FaNotes writes down what happens in the desktop app: start, saving, opening, sync, conversions, errors, freezes. It exists for finding faults later. It stays on the device: it is never synced and never sent, and "Daten senden" neither reads nor controls it.

- **Place:** `<profile>/.audit/journal/`. `<day>-<n>.jsonl` holds the events (older files end in `.gz`), `metrics-<month>.jsonl` the hourly figures. The key is beside it (`<profile>/.audit/key`). The folder begins with a dot on purpose: a vault can hold the profile (the home folder on Windows), and tree, sync, shares, search and backups pass by such names (`profile-in-vault.test.cjs`). Files are 0600. File names use the local day, the lines inside UTC times.
- **Switch:** Settings, "Daten senden", card "Protokoll auf diesem Gerät": on/off, size, "Ordner öffnen", "Löschen". The choice is in `<profile>/.journal-choice.json`, not in the settings, so no sync, backup or settings page reset changes it. Without a choice `JOURNAL_ON_BY_DEFAULT` in `electron/audit/journal.cjs` decides; that is the only place. Resetting the app data removes the journal and keeps the choice, so "off" stays off.
- **Limits:** 2 MB per file, 16 MB and 30 days of events; of the figures 2 MB for the running month (then no more are added) and 2 MB and 12 months for those before. Less than 64 MB free: it stops writing.

## Event lines

`{ t, s, q, l, a, e, n?, ms?, b?, c?, d? }`

| Field | Meaning |
|---|---|
| `t` | Time in ms since 1970 |
| `s`, `q` | Id of this start, number of the line in it. A gap in `q` means lost lines |
| `l` | `error`, `warn`, `info`; `debug` only while a program with the audit access asked for more (`log_level`, at most 30 minutes) |
| `a`, `e` | Area (`AREAS` in `journal.cjs`) and event |
| `n` | The note as a pseudonym `n-…` |
| `ms`, `b`, `c` | Duration, size, error code |
| `d` | Fixed words and numbers; names in it are pseudonyms (`n-…` a path, `x-…` anything else) |

A line can be cut off by a crash or a full disk: readers skip what is no JSON.

## Figure lines

`{ h: "2026-12-21T14", s, v, m: { name: [count, sum, max, { bucket: count }] }, c: { name: count }, g: { name: value } }`. The bucket edges are `BOUNDS` in `metrics.cjs`. A line holds only what came after the one before, so lines of the same hour are added up. The current hour is lost when the main process is killed.

## No names, no texts, no secrets

- Notes are keyed hashes. The key (`<profile>/.audit/key`) is random per profile; who has the vault and the key can hash its paths and find the note (`lookup` in `pseudonyms.cjs`). "Löschen" also removes the key.
- Of an error only class, code, system call and the places in the app's own files are kept, never its message, except for the engine's fixed sentences. Messages of the app are kept as the template they were made from.
- Everything passes `redact.cjs`. It is the only way out for the journal and for every later audit tool.
- **A new setting** needs a class in `electron/audit/settings-classes.cjs`, or `npm run check:audit` fails.
- **A new event:** `audit.…` in `main.cjs` through `electron/audit/host.cjs`. Give it words of the program and numbers. Text that a person typed goes in only as `journal.pseudonyms.note()` or `.text()`.

- **Settings:** the journal takes a value only when the schema type is a switch, number, fixed word or colour. Of any other setting it says only that it changed.
- **Freezes** of the main process are measured for the journal even with "Daten senden" off; nothing of that is sent then. A line appears 16 s after the freeze, because only the resume message tells whether the computer slept instead. For the journal alone the main process is looked at 4 times a second (10 times with the performance switch of "Daten senden"): every freeze from 500 ms on is found, its length is up to 250 ms too long.

Reading it: [AUDIT_TOOLS.md](AUDIT_TOOLS.md).

Checks: `npm run check:audit` (no build needed), `npm run check:audit-journal-app` (real app).
