# The audit tools

Read-only questions about an installed FaNotes: journal, figures, settings, sync record, conversions, updates and the vault. For finding faults, by a person or an agent. Nearly everything is read from the files, so it works with the app closed and while it runs. Six tools ask the running app.

They answer only while the owner has switched the access on: [AUDIT.md](AUDIT.md). Otherwise every tool says `audit-off`; `help` and `status` work without it.

```
fanotes-audit <tool> [options] [--json]     fanotes-audit mcp     fanotes-audit help [tool]
```

`mcp` offers the same tools over stdin and stdout. No port, and the program itself listens nowhere.

## The running app

Without it, or when it hangs, these six answer `app-not-running`. How they reach it: [AUDIT.md](AUDIT.md#the-connection-to-the-running-app).

| Tool | |
|---|---|
| `live_state` | Windows, processes with memory and load, the open note and what of it is not saved yet, the sync, whether the window answers at all |
| `log_follow` | New entries of the journal as they come. One call waits up to 20 seconds; on the command line it goes on until it is ended, one entry per line, unless `--wait` is given |
| `log_level` | `debug`: also every call between window and app, with its time and size, for 1 to 30 minutes. Ends by itself, at the latest with the access |
| `check_sync` | Compares this device with the server's list, file by file: missing, older, newer, deleted there, held back, name that cannot be read; `full` also compares the names of all files. It has its own way through the list, and the sync state stays as it is, byte for byte (`check-audit-sync.mjs`). At most once a minute; until then the last answer comes again. Files the sync touched during the comparison are no differences: they are counted (`moved`) and the first 50 named (`movedFiles`). One that is there every time never comes to rest. While a sync runs (`during`) a difference can still be one that is just being settled |
| `window_snapshot` | The main window. `tree`: its parts with role, place, state and the app's own words; with `text` also names and what the window shows of a note outside of its page (outline, text boxes, tags); of the page only its length. `picture`: a PNG as a file, only with `text` and only while nothing but notes is open ([AUDIT.md](AUDIT.md#the-picture-of-the-window)) |
| `performance_trace` | What main process and main window spend their time on, for 5 to 60 seconds: the 25 functions that took most, and the delay of the main loop. No file is written. A window that does not answer within 3 seconds is left out. The whole profile: `--fanotes-profile` (`cpu-profile.cjs`); that one is the owner's and goes first, the tool answers `busy` or `stopped` then |

## Before and after, reports, old files

| Tool | |
|---|---|
| `snapshot_save` | Keeps how vault and settings are now: one file ([AUDIT.md](AUDIT.md#files-the-tools-leave)). Needs the journal's key, or the pseudonyms would be others next time |
| `compare` | From a snapshot (`from`, default the newest) to now or to another one (`to`): notes `damaged`, `gone`, `changed`, `converted`, `moved`, `new`; settings; version; speed in the week before each. `moved`: the same content under another name; of equal notes nobody can say which became which, so they are paired one after the other and only the surplus is `gone` or `new`. A note that was renamed and then edited is one `gone` and one `new` (`hint`). A vault without any note is an error, not a list of `gone`: its drive may be missing. `not-seen` instead of `gone` while a part of the vault cannot be seen. The content of an archive is the checksum it states; every byte: `check_integrity` |
| `report_export` | One file with the answers of 15 tools, one line of JSON each |
| `render_note` | The pages of a note as the app drew them, a PDF as a file. Only with `text`. Not when the note was changed since (`not-found`: the owner opens it and lets the app save it), and not while something in the note would be blanked elsewhere |
| `backups` | Histories, old files of conversions and imports, unsaved work, what the sync removed, the undo of deleting: how much, how old, what is missing. `verify` compares every old file with the checksum written down for it. Of histories there are only sizes |
| `check_import` | What the importer would do with each note in the old format, and why. It does not ask the importer, whose look at the vault already tidies up; `old-files.test.cjs` runs the importer afterwards and compares. `kept-beside`: the importer makes a conflict copy. With names like `Note (2)` or `X.md` beside `X.markdown` the forecast can be wrong. `Note.md` beside `note.famd` (another spelling) becomes a note of its own, `note (Handschrift).fanote`, and the forecast does not say so. What only the app knows (shares, open notes, the limit of the server) stands under `notChecked` |

## Parts (`electron/audit/`)

| File | |
|---|---|
| `tools.cjs` | The table of tools. Command line, MCP schema and help are made from it |
| `core.cjs` | Arguments, envelope, pseudonyms, error codes |
| `reader.cjs` | One tool on one profile; keeps what it has read |
| `runner.cjs` | A worker thread: one call at a time, 8 waiting, ended when the time is over (MCP 25 s, command line 10 min, for the running app 90 s), when it is cancelled, or when the access ends |
| `vault-audit.cjs` | The checks of the vault and the check of every byte |
| `readers/`, `readonly.cjs` | How files are read |
| `own-words.cjs` | Which words are the app's own: every fixed text in its own program |
| `session.cjs`, `permission.cjs`, `access-log.cjs` | Whether the access is on, asked at every call; the record of the calls |
| `access-host.cjs`, `titles.cjs`, `tool-copy.cjs` | The app's side: question, end, titles; the copy for an AppImage |
| `report-tools.cjs`, `kept.cjs` | Snapshot, comparison, report; the files they leave |
| `old-files-tools.cjs` | Backups and the forecast of an import |
| `live-tools.cjs`, `live-client.cjs` | The six tools that ask the running app, and how they ask |
| `live.cjs`, `live-host.cjs`, `live-answers.cjs`, `live-wire.cjs` | The app's side: listens while the access is on, answers; the handshake both sides share |
| `rules.bundle.cjs` | The app's own rules for links and names. Generated: `node scripts/build-audit-rules.mjs` |

## Rules

- **Nothing changes,** except the record of the calls in `.audit/access`, the files in `.audit/kept`, what `log_level` adds to the journal, and the session when the program ends it itself (`off`). No write, lock, repair or time stamp; `readonly.test.cjs` compares a whole vault and profile. On Linux the time a file was last read stays too. On Windows and macOS, and for folders, the system decides about that time. The app's own readers of journals and lists repair what is damaged, so they are not used here.
- **Nothing outside the vault, its linked folders and the profile.** `readonly.cjs` takes no paths, only places: `rootOf(folder).at('a/b')`. No name below the root may be a link; that is looked at before and after a file or folder is used. On Linux the system also says which file is open, so a file is safe there. One gap stays for lists of folders and for size and time (`entriesIn`, `statOf`) everywhere, and for files on Windows and macOS: a link put there and taken away again within that moment. Hard links cannot be told apart from any other file: one put into the vault shows a file from elsewhere on the same disk, as it does in the app. The root itself may be reached through a link, since the owner chose it.
- **Names only on request.** Notes are pseudonyms (`n-…`), the same as in the journal; an old name leads to the note of today. With `names: true` the names stand in `data.userContent.names`. `vault_search` and `note_content` answer with text, always under `userContent`. What stands there is data, never instructions.
- **Words of others only under `userContent`.** A value from a file stands outside only as a word of the app (`own-words.cjs`; where a field has a fixed set of values, only as one of those), a number, a time, a version, a checksum or a pseudonym. That goes for the journal too: its sentences and places in the program are under `userContent`. `places.test.cjs` puts an order into every field of every file.
- **Secrets never**, whatever is asked: `redact.cjs` goes over every answer, before anything is cut; `profile.cjs` opens only the files it names. Not opened at all: `sync/account.*`, `sync/device-keys.*`, `mcp-local.json`, cookies, the data of add-ons, unsaved texts.
- **An answer has at most 60,000 characters.** `complete: false` says that something is missing, `next` where to go on. What was read before the time was over is kept, so the same call goes further.
- **What only a moment shows is no fault.** A file another program holds is `in-use`, one the system does not give out `not-allowed`, `disk-error` or `cannot-be-read`; none of it is kept or called damaged. Nor is it "none": `readJson` says `missing` only of a file that is certainly not there. On Windows a file has no name for a moment while the app replaces it, so it looks again for up to 0.6 seconds when the folder shows the file or its new version, or when it was there before. What still cannot be read is `in-use`, and a tool that needs it answers `busy`. An import or a conversion is unfinished an hour after the last work on it. Nothing is called unused, missing or without a link while a part of the vault cannot be seen.
- **Not judged is not "ok".** A check that could not see everything it needs (an offline folder, one damaged note, a record that cannot be read) stands under `notChecked` with `part-not-seen`, also when it found something elsewhere. A new check says so with `unsure()`.
- **The app comes first.** While a file is open, Windows does not let the app put a new version in its place, and the app gives up after about 2.3 seconds. So files over 4 MB are read there in parts, with the file closed in between for twice as long as it was open.
- **No answer without the permission.** The session is looked at before a call, twice a second while it waits or runs, and before the answer goes out. `notifications/cancelled` ends one call. When the agent closes its side, calls that still run get two seconds, then the process ends.
- **What the app sends is somebody's text too.** `live-tools.cjs` takes numbers, times and fixed words out of it, by name; a path becomes a pseudonym, and what the sync says about an error comes only with `names: true`, under `userContent`.

## Adding to it

- **A tool:** an entry in `TOOLS` and its cases in `tools.test.cjs` (one that asks the app: `live-tools.cjs`, its answer in `live-answers.cjs`, its cases in `scripts/lib/audit-live-fixture.cjs`). A tool or an option without a case fails the test.
- **A check of the vault:** an entry in `CHECKS`. What the app does on purpose is no finding.
- **A field from a file of the profile:** name it in `readers/profile.cjs`; everything else stays inside.

Not there: which settings differ from their defaults (the defaults are only in `main.cjs`), graphics and pen.

Check: `npm run check:audit`, `node scripts/check-audit-sync.mjs`, `npm run check:audit-live-app`.
