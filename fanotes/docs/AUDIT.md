# The audit access

Settings › "Daten senden" › "Prüfzugriff" lets a program on this computer, such as an AI agent, look into the app to find faults: the journal, figures, settings, the sync record and all notes, with names and text. It reads only. What it reads it can send to its maker; the card and the question say so.

It is off until the owner switches it on, for 15 minutes, 1, 4 or 8 hours. The [journal](AUDIT_JOURNAL.md) is something else: it is on by default, stays on this device and says no names. The tools are described in [AUDIT_TOOLS.md](AUDIT_TOOLS.md).

Neither is in the release notes or on the What's new card. This was decided by the owner.

## On

1. The button in Settings asks the main process (`fanotes:audit-access`, `ask`; only from the main window).
2. The main process asks the owner in a dialog of the system. It says what the program sees, that it may send this on, and until when. "No" is the default.
3. After "yes" it writes the session: `<profile>/.audit/session.json`, only for the own user (`electron/audit/session.cjs`), and beside it `open.json`, the mark that the app began exactly this session. The end time is the one the question named. If the vault changed while the question was open, nothing begins.

It cannot be switched on where nobody would notice a change (the folder `.audit` cannot be watched), where the profile lies in the vault or a linked folder, on a disk without rights for files, and in the portable version for Windows: that one is unpacked anew at every start and deleted when it is closed, so no program could be set up with it.

`begin` in `access-host.cjs` is the only code that writes a session, and it always asks. A test holds that. So these cannot switch it on: a file in the vault, sync, a setting (there is none), an add-on, a page or a command in the app, a start with arguments, a `fanotes://` link, `fanotes-audit on` (it says that the owner has to).

## While it is on

Every window has a bar on top with the end time and "Zugriff beenden"; one click ends the access. It lies over dialogs and stays in full screen. The title of every window begins with "Prüfzugriff". A notice of the system appears when it begins.

Rules for the look: whatever fills the window by itself has to begin below the bar (`auditBar.css`; a test finds new ones), and a menu that is placed by a script takes `windowTop()` as the top of the window.

## When FaNotes is closed

- **Closed normally:** the access ends (`closed`). That goes for the window, "Beenden", an update, a reset of the app data, for `SIGTERM`, `SIGINT` and `SIGHUP`, and for logging off and shutting down as far as the system tells FaNotes (Linux: see below). A question that is still open then begins nothing, also after a yes. FaNotes has no icon in the notification area, so closing the window closes the app. On macOS, where the app stays without a window, the access ends with the window, because nothing would show it.
- **After a crash, a kill or a start that failed:** it goes on until its time is over, so that a program can look into it. Nothing shows it in that time; the next start does.
- **Logging off on Linux** ends it only when FaNotes gets a signal before its display goes away. If the display goes first, Electron ends the app in the same moment ("Failed to shutdown"; tried with X11, not with Wayland), and no code of FaNotes runs any more. Then it is like a crash: the access goes on until its time is over or the computer starts again, and programs of the same user that still run get answers. The next start shows it.
- **At a start:** a session counts only with its mark. Every end takes the mark away, also the one when FaNotes is closed. A session without it, or with an unclear one, is ended as `not-from-here` and stands in the list. The tools ask for the mark too, so a session that was put back does not open anything while the app is closed.

## Its end

| | |
|---|---|
| `stopped-by-owner` | The click |
| `closed` | FaNotes was closed |
| `expired` | The time is over |
| `off` | The program ended it itself |
| `updated`, `other-vault` | Another version, another vault |
| `restarted`, `clock` | The computer was started again, the clock was changed |
| `in-vault` | The profile now lies in the vault or a linked folder, so sync could carry the file |
| `not-from-here` | The app did not write the file: it appeared or changed while the app runs, or it lay there without its mark at a start |
| `removed` | The file is gone, or its mark is gone or damaged while the app runs |

The tools look at the file themselves, before a call, twice a second during it and before the answer goes out. The end does not depend on the app.

The app hears of changes in `.audit` from the system. Once a minute it also looks whether the folder is still the same one, because not every system reports that a folder was moved or put back. A deleted folder can leave its number to the next one, so its time of birth counts too, and a report about the folder itself is always taken as another folder. While the folder is missing or cannot be watched, the app looks every second. What nobody reports waits for the minute: on Windows a folder `.audit` that was moved, elsewhere a whole profile that was moved.

"Fast Startup" of Windows is no restart for this: the system keeps its running time. Shutting down ends the access anyway, because FaNotes is closed then.

## The log

`<profile>/.audit/access/<day>.jsonl`: when it began and ended, and every call with tool, options, size, time taken and what the program calls itself (at most 40 letters, digits and a few signs). Words that were typed (what was searched, names) stand there as `…`. The line is written before the answer goes out; if it cannot be written, there is no answer (`no-log`). 90 days, 2 MB a day, 6 MB in all; a full day gives no more answers. It is the only thing the tools write.

Settings show all of it: equal calls that follow each other as one line with their number, and after 60 lines the older ones put together within each access. Every start, every end and every read of note text stays.

## What it does not protect from

A program that runs as the same user can do what the user can. It can read notes and profile without any of this, write a session file and its mark while the app is closed, change the log, or change the app. Nothing in the app can prevent that. The switch is an agreement with programs that keep to it, and it shows and records what they do; it is no wall against others. In Settings this stands in one sentence.

What still holds against careless programs and old copies: a session written while the app runs is ended within a minute, nearly always within moments, and logged as `not-from-here`. One without its mark opens nothing. A copy of both files, made while the access was on and put back while the app is closed, counts until its end time, on the same computer and only until that is started again. That can also be a backup of the profile, made during an access and put back after FaNotes was closed; the next start shows the bar.

The name of the program in the log is what it says about itself; Settings write "nennt sich …". It is free text, so a program could write words of a note there.

Passwords and keys that FaNotes stores are never given out. What the owner has written into a note is part of the note, a password too: the tools hide only what looks like one.

## Windows

- No switch on the command line and no link, on any system. There are also no link command lines that lead from Settings into a client: only text to copy.
- The command that is copied starts `FaNotes.exe` with `ELECTRON_RUN_AS_NODE=1` and the tool inside the app. That is proven from inside an app archive on Linux, not with the installed app on Windows; that has to be tried by hand before a beta.
- `session.json` has no rights of its own there. It has those of the profile folder, which belongs to the user.

## AppImage

An AppImage is mounted at another place every time, so the tool is copied to `<profile>/.audit/tool/` (`tool-copy.cjs`) and started with the AppImage as Node. The copy of an older version answers `other-version`; a damaged one is made again when Settings or the switch look at it.

## Checks

`npm run check:audit` (`access.test.cjs`; no build needed), `npm run check:audit-access-app` (real app).
