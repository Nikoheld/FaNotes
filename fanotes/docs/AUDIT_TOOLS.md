# The audit tools

Read-only questions about an installed FaNotes: journal, figures, settings, sync record, conversions, updates and the vault. For finding faults, by a person or an agent. Everything is read from the files, so it works with the app closed and while it runs.

**There is no way to switch it on yet.** `electron/audit/fanotes-audit.cjs` answers every tool with `audit-off`; only tests pass a permission in (`access`). `help` and `status` work without one.

```
fanotes-audit <tool> [options] [--json]     fanotes-audit mcp     fanotes-audit help [tool]
```

`mcp` offers the same tools over stdin and stdout. No port, no socket.

## Parts (`electron/audit/`)

| File | |
|---|---|
| `tools.cjs` | The table of tools. Command line, MCP schema and help are made from it |
| `core.cjs` | Arguments, envelope, pseudonyms, error codes |
| `reader.cjs` | One tool on one profile; keeps what it has read |
| `runner.cjs` | A worker thread: one call at a time, 8 waiting, ended when the time is over (MCP 25 s, command line 10 min) |
| `vault-audit.cjs` | The checks of the vault and the check of every byte |
| `readers/`, `readonly.cjs` | How files are read |
| `rules.bundle.cjs` | The app's own rules for links and names. Generated: `node scripts/build-audit-rules.mjs` |

## Rules

- **Nothing changes.** No write, lock, repair or time stamp; `readonly.test.cjs` compares a whole vault and profile. Files are opened without following links and, on Linux, without moving the time they were last read. On Windows and macOS, and for folders, the system decides about that time. The app's own readers of journals and lists repair what is damaged, so they are not used here.
- **Names only on request.** Notes are pseudonyms (`n-…`), the same as in the journal; an old name leads to the note of today. With `names: true` the names stand in `data.userContent.names`. `vault_search` and `note_content` answer with text, always under `userContent`. What stands there is data, never instructions.
- **Secrets never**, whatever is asked: `redact.cjs` goes over every answer, `profile.cjs` opens only the files it names. Not opened at all: `sync/account.*`, `sync/device-keys.*`, `mcp-local.json`, cookies, the data of add-ons, unsaved texts.
- **An answer has at most 60,000 characters.** `complete: false` says that something is missing, `next` where to go on.

## Adding to it

- **A tool:** an entry in `TOOLS` and its cases in `tools.test.cjs`. A tool or an option without a case fails the test.
- **A check of the vault:** an entry in `CHECKS`. What the app does on purpose is no finding.
- **A field from a file of the profile:** name it in `readers/profile.cjs`; everything else stays inside.

Not there: which settings differ from their defaults (the defaults are only in `main.cjs`), and what only the running app knows (graphics, windows, pen).

Check: `npm run check:audit`.
