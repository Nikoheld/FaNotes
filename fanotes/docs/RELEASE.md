# Releasing a beta

One command on the release host, from a checkout of current `main`:

```
node scripts/release/finish-beta.mjs --start --new --commit --notes-dir <dir with the four Play texts>
```

It stops if a release check is red on `main`, starts **Alpha**, checks the published files, uploads both apps to
Google Play's internal test track, waits for the real update e2e and prints one summary line and a log entry. If it was
interrupted, run it again: without `--new` it continues where it stopped and never starts a second release. It stops with the reason
on any failed or missing check and on any mismatch (files, checksums, release certificate, versionCode).

Other jobs compete for the same 40 or so runners. `--make-room` pauses the running checks of pull requests before Alpha
starts and starts them again when the release is verified or has stopped.

| Command | What it does |
| --- | --- |
| `finish-beta.mjs --commit` | finishes the current release, or with `--run <id>` a given Alpha run |
| `finish-beta.mjs --run <id>` | the same as a dry run: nothing is published on Play |
| `hand-over-releases.mjs --expect <version>` | gives the website the new release list at once (`finish-beta.mjs` does it; run it by hand after a stable) |
| `checks.mjs [--sha <commit>] [--wait <min>]` | is this commit green? |
| `notes.mjs --out <dir>` | writes the Play texts and the GitHub notes since the last release, to read or edit before the start |

All in `scripts/release/`. Without `--notes-dir` the texts of `notes.mjs` are used as they are.

## The workflows

- **Alpha** (`alpha.yml`): stops on a red check, writes the version, tags, calls **Release**.
- **Release** (`release.yml`): `release-build.yml`, then publishing, "Verify the published release" and the update e2e
  at the same time. Also for stables (`version.yml`) and pushed tags.
- **Release build** (`release-build.yml`): plan, platform builds, missing release checks. Its last job is only green
  when every platform is built (betas: or reused) and every check is green; publishing needs it.
- **Release dry run** (`release-dry-run.yml`): the same build with throwaway keys and a read-only token. Runs on pull
  requests that change the release workflows, or by hand.

A beta may take compiled classes and R8 output of identical inputs from the Gradle cache that only runs on `main`
write; packaging and signing never come from it. A stable release compiles everything and runs every check itself.

## Release checks

Desktop flows, the updater, the Windows checks, the Android and Kanti+ tests and the server tests run on every push to
`main` that touches what they cover, so a beta normally only reads their result (`checks.mjs`). What is not green yet
runs next to the builds. When adding a shard or a path, change the workflow and `CHECKS` in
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
