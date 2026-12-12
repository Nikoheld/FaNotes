# Releasing a beta

One command on the release host, from a checkout of current `main`:

```
node scripts/release/finish-beta.mjs --start --commit --notes-dir <dir with the four Play texts>
```

It waits for green checks on `main`, starts **Alpha**, checks the published files, uploads both apps to Google
Play's internal test track, waits for the real update e2e and prints one summary line and a log entry. If it was
interrupted, run it again: it continues where it stopped and never starts a second release. It stops with the reason
on any failed or missing check and on any mismatch (files, checksums, release certificate, versionCode).

| Command | What it does |
| --- | --- |
| `finish-beta.mjs --commit` | finishes the current release, or with `--run <id>` a given Alpha run |
| `finish-beta.mjs --run <id>` | the same as a dry run: nothing is published on Play |
| `checks.mjs [--sha <commit>] [--wait <min>]` | is this commit green? |
| `notes.mjs --out <dir>` | writes the Play texts and the GitHub notes since the last release, to read or edit before the start |

All in `scripts/release/`. Without `--notes-dir` the texts of `notes.mjs` are used as they are.

## Release checks

Desktop flows, the updater and the Windows checks run on every push to `main` that touches the desktop app, so a
release normally only reads their result. When adding a shard or a path, change the workflow and `CHECKS` in
`checks.mjs`; a test keeps them equal.

## Notes in pull requests

Add what users notice to the pull request's body. Without these lines the title is used, and the German Play text
only says "Verbesserungen und Fehlerbehebungen".

```
Release note: Rotate the lasso selection with a handle.
Versionshinweis: Lasso-Auswahl mit einem Griff drehen.
Release app: fanotes
```

`Release note: none` leaves a change out. `Release app` (`fanotes`, `kantiplus`, `both`, `desktop`) is optional; it
decides in which Play text the line appears and otherwise comes from the title and the changed files.
