# The audit access

Settings › "Daten senden" › "Prüfzugriff" lets a program on this computer, such as an AI agent, look into the app to find faults: the journal, figures, settings, the sync record and all notes, with names and text. It reads only. What it reads it can send to its maker; the card and the question say so.

It is off until the owner switches it on, for 15 minutes, 1, 4 or 8 hours. The [journal](AUDIT_JOURNAL.md) is something else: it is on by default, stays on this device and says no names. The tools are described in [AUDIT_TOOLS.md](AUDIT_TOOLS.md).

Neither is in the release notes or on the What's new card. This was decided by the owner.

## On

1. The button in Settings asks the main process (`fanotes:audit-access`, `ask`; only from the main window).
2. The main process asks the owner in a dialog of the system. It says what the program sees, that it may send this on, and until when. "No" is the default.
3. After "yes" it writes the session: `<profile>/.audit/session.json`, only for the own user (`electron/audit/session.cjs`).

`begin` in `access-host.cjs` is the only code that writes a session, and it always asks. A test holds that. So these cannot switch it on: a file in the vault, sync, a setting (there is none), an add-on, a page or a command in the app, a start with arguments, a `fanotes://` link, `fanotes-audit on` (it says that the owner has to).

## While it is on

Every window has a bar on top with the end time and "Zugriff beenden"; one click ends the access. It lies over dialogs and stays in full screen. The title of every window begins with "Prüfzugriff". A notice of the system appears when it begins. After a restart of the app all this is there again. With the app closed the access goes on until its time is over, so that a start that fails can be looked into; nothing shows it then.

## Its end

| | |
|---|---|
| `stopped-by-owner` | The click |
| `expired` | The time is over |
| `off` | The program ended it itself |
| `updated`, `other-vault` | Another version, another vault |
| `restarted`, `clock` | The computer was started again, the clock was changed |
| `in-vault` | The profile now lies in the vault or a linked folder, so sync could carry the file |
| `not-from-here` | The file appeared or changed while the app runs, and the app did not write it |
| `removed` | The file is gone |

The tools look at the file themselves, before a call, twice a second during it and before the answer goes out. The end does not depend on the app.

"Fast Startup" of Windows is no restart for this: the system keeps its running time. The end time holds anyway.

## The log

`<profile>/.audit/access/<day>.jsonl`: when it began and ended, and every call with tool, options, size, time taken and what the program calls itself. Words that were typed (what was searched, names) stand there as `…`. The line is written before the answer goes out; if it cannot be written, there is no answer (`no-log`). 90 days, 2 MB a day, 6 MB in all; a full day gives no more answers. It is the only thing the tools write. Settings show the last 60 lines.

## What it does not protect from

A program that runs as the same user can do what the user can. It can read notes and profile without any of this, write a session file while the app is closed, change the log, or change the app. Nothing in the app can prevent that. The switch is an agreement with programs that keep to it, and it shows and records what they do; it is no wall against others. In Settings this stands in one sentence.

What still holds against careless programs: a session written while the app runs is ended within moments and logged as `not-from-here`. One written while the app is closed is shown at the next start like any other, and lasts eight hours at the most.

The name of the program in the log is what it says about itself.

## Windows

- No switch on the command line and no link, on any system. There are also no link command lines that lead from Settings into a client: only text to copy.
- The command that is copied starts `FaNotes.exe` with `ELECTRON_RUN_AS_NODE=1` and the tool inside the app. That is proven from inside an app archive on Linux, not with the installed app on Windows.
- `session.json` has no rights of its own there. It has those of the profile folder, which belongs to the user.

## AppImage

An AppImage is mounted at another place every time, so the tool is copied to `<profile>/.audit/tool/` (`tool-copy.cjs`) and started with the AppImage as Node. The copy of an older version answers `other-version`.

## Checks

`npm run check:audit` (`access.test.cjs`; no build needed), `npm run check:audit-access-app` (real app).
