# Real update end-to-end check

`.github/workflows/real-update-e2e.yml` is a manual (`workflow_dispatch`)
release check. It installs a real, published FaNotes build and lets it update
to a real, published newer build: production signing key, real GitHub release
assets, the real install helpers. The ordinary updater CI
(`desktop-updater.yml`) only talks to a fake server with throwaway keys; this
one catches problems such as the Windows 2026.11.4 update that never ran its
detached helper (fixed in 2026.11.5, #1477).

## Running it during a release

| After publishing | Run |
| --- | --- |
| a beta | `gh workflow run real-update-e2e.yml -f channel=beta -f expect_version=<beta>` |
| a stable | `gh workflow run real-update-e2e.yml -f channel=stable -f expect_version=<stable>` |

`scripts/release/finish-beta.mjs` starts it after every beta.

`from_version` is the build installed first. Left empty it is the previous
release a user of that channel could have: for beta the previous beta (or a
newer stable), for stable the previous stable, never older than `2026.11.5`, the
first stable with a working Windows updater. The run first waits (up to 20
minutes) until the update feed on fanotes.fasrv.ch lists the release. A platform
whose unchanged packages a beta reused is skipped: it offers no update there.
Run it before telling users. For `channel=stable` the target must be the newest
stable; a stable profile never sees a beta.

## What it does

Windows (`windows-latest`) and Linux (`ubuntu-24.04`, xvfb, real AppImage), each
in three scenarios, every one starting from a fresh install of `from_version`:

- `quit`: the app (throwaway `--user-data-dir` profile, update channel and
  "first run done" seeded in `config.json`) checks, downloads and verifies the
  update by itself; the window is closed and the update installs on quit.
- `restart`: the same, but with "restart to update"; the install helper starts
  the new version itself.
- `background`: `FaNotes --background-update` with no app running (the
  Scheduled Task / systemd timer route).

Checks after each scenario:

- the signed manifest from the release verifies against
  `fanotes/electron/update-public-key.pem` (same `verifyManifest` as the app)
  and names `expect_version` on the requested channel;
- `install-result.json` is `ok` for `expect_version`;
- the installed version is `expect_version` (Windows uninstall registry key;
  Linux: the AppImage on disk has the SHA-256 of the signed manifest);
- the updated app starts, reports `expect_version`, and keeps running for 30 s;
- no `failedInstall` in `updates/state.json` or in the app state, no
  `install-attempt.json` left over, no rolled-back or not-completed install.

The app is not modified and no environment switch is set: the build is driven
over Chromium's `--remote-debugging-port` and the same preload API the
Settings page uses. Failure artifacts hold the driver log, the app output and
the updater files (`install.log`, `state.json`, markers).

## Known outcomes

- Windows 2026.11.4 and older cannot update themselves (the helper never
  started); install the newer Setup manually. The workflow only prints this.
- Found by this check: the Windows install helper dropped the user's launch
  switches on "restart to update" (PowerShell 5.1 returns a JSON array as one
  object). Fixed in the helper; builds up to 2026.11.5 still carry the old helper,
  so a restart from them starts with default switches (the workflow tolerates it).
- The updater asks the unauthenticated GitHub API, which allows 60 requests per
  hour and IP. A run that fails with HTTP 403 from `api.github.com` is a shared
  runner rate limit: re-run the failed jobs.
