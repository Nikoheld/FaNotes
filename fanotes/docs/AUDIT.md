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

## The connection to the running app

Most tools read files. Six ask the app that runs (`live_state`, `log_follow`, `log_level`, `check_sync`, `window_snapshot`, `performance_trace`), and for them the app listens while the access is on (`electron/audit/live-host.cjs`). Never on a port of the network, on no system.

- **While the access is off** nothing listens, nothing of it is loaded, and no timer runs for it (`live.cjs`).
- **Where:** a socket in `<profile>/.audit/live/`, a folder only this user can enter (0700; the socket 0600). If that path is too long for a socket or the disk has none, a new folder of that kind in the temporary folder. On Windows a named pipe with a name from 16 random bytes. The place and a random key are in `<profile>/.audit/live.json` (0600), new each time the app begins to listen.
- **Both sides prove that they know the key** (HMAC-SHA-256 over two random numbers, the place and the side) before anything is asked or answered; the key itself is never sent (`live-wire.cjs`). Who connects without it hears one random number and is cut off, at the latest after three seconds. Who takes the place of the app learns nothing: the tool sends its request only after the proof. At most eight connections at once.
- **Nothing waits without an end** (`LIMITS` in `live-wire.cjs`): 3 s to begin to listen and for the proof, 90 s for an answer, 10 s to take it. The app never calls `end()` on the connection, the tool hangs up: on Windows `end()` waits until the other side has read everything, and neither `destroy()` nor quitting the app gets past that.
- **It ends with the access, in the same moment,** also in the middle of a call: the connections are cut first, then the session file is written. Before a call begins and before its answer goes out, the app also looks at the session, its mark and the clock again (`holds` in `access-host.cjs`).
- **The log:** the app writes the line itself before it answers. If it cannot, there is no answer (`no-log`), and `log_level` changes nothing.
- **What it cannot keep off:** another program of the same user, or on Windows of any user, can connect again and again without the key. It learns nothing and does not slow the app down noticeably, but for as long as it goes on it can keep the tool out, without a break. The tool then says `app-not-running`, as it does when the app hangs.
- **After a crash** nobody listens; the next start goes on with the access and listens at a new place with a new key.

None of the six changes a note, a setting or the sync. `log_level` changes one thing for at most 30 minutes, and never beyond the access or the journal being switched off: the journal also gets a line for every call between window and app.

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

`<profile>/.audit/access/<day>.jsonl`: when it began and ended, and every call with tool, options, size, time taken and what the program calls itself (at most 40 letters, digits and a few signs). Words that were typed (what was searched, names) stand there as `…`. The line is written before the answer goes out; if it cannot be written, there is no answer (`no-log`). 90 days, 2 MB a day, 6 MB in all; a full day gives no more answers. Old days go only when a second look at least a week later finds them old as well (`past.cjs`, the same for the journal and the files below): a start with a wrong clock deletes nothing. A clock that is ahead at one start in the last week before the end can make a file go up to 7 days early. Beside it the tools leave only the files of the next section.

Settings show all of it: equal calls that follow each other as one line with their number, and after 60 lines the older ones put together within each access. Every start, every end and every read of note text stays.

## Files the tools leave

`snapshot_save` and `report_export` leave one file each in `<profile>/.audit/kept` (`electron/audit/kept.cjs`), and so do `window_snapshot` (a picture, PNG) and `render_note` (pages, PDF); no tool takes a path.

- **Written by the door only** (`gated` in `fanotes-audit.cjs`), after it has asked for the permission a last time, under a name nobody lists yet. Then comes the line in the log, then the file gets its name, and only then the oldest go. No permission, no file; no line, and the file goes, after a crash at the next start or the next file. The tools themselves never write.
- **Only for the own user** (0700, 0600). 10 snapshots and 10 reports, 10 MB each, 20 MB together; the oldest go, at every new one and at a start of the app. After 90 days they go as well, once FaNotes is started; because a clock can be wrong, only when they were found old, or nearly so, a week before as well (`past.json` beside them holds since when). Pictures and pages have the same limits again for themselves.
- **Pictures and pages go with the access,** however it ends; after a crash at the next start of the app, unless the access still goes on then. One that is written while the access ends is not answered and goes too.
- **Snapshots and reports stay after the access:** a snapshot from before an update is of use only after it. Settings list them under "Gespeicherte Dateien", also while the access is off, with "Ordner öffnen" and "Löschen".
- **What is in them:** a snapshot holds pseudonyms, sizes, times and keyed checksums of notes, and the settings: plain ones with their value, of typed ones only a keyed checksum, of secrets only whether there is one. A report holds the answers of other tools. Never the text of notes. Names only when the call asked for them; then the file name ends in `-names`, the first line says it, and Settings show "mit Namen".
- **Pictures and pages show note text,** so both tools want `text`, and the log and Settings say "mit Notiztext".
- **Read back,** a snapshot is a file anybody could have changed: only numbers, pseudonyms and the app's own words come out of it. Its last line is a checksum of all the others, made with the key of the journal: `compare` says nothing at all of one that was cut or changed.

## The picture of the window

`window_snapshot` with `mode: picture` takes the main window's own page (`capturePage`), so nothing else of the screen, no other window and no dialog of the system can be in it. Whether there is one is decided in the window (`src/lib/audit/windowView.ts`), by a list of what may be seen: the note, the tabs, the sidebar, the inspector. Nothing is hidden for a picture; it is refused.

- **Refused** while anything else is there: Settings, sign-in, sharing, any dialog, menu, layer or page, also one that is added to the app later. The same for a password field, a frame with another page (a web page, an embed), and words the redactor would blank.
- **People:** also refused while the window shows somebody: who edits a note or is in it, their pen or cursor, the list of what others share, and the folder of a share, which has the name of that person. Whoever adds another such place adds it to `PEOPLE`; a test counts the files that know a person.
- **Only what can be seen refuses:** many layers are always there and empty, and a line only for screen readers is one pixel large. The list of parts keeps them closed all the same.
- **Of that very frame:** from the check until after the picture every change of the page counts, every key, click and scroll too, and what may be seen is looked at once more after it. Then the picture is thrown away, and after the fourth time there is none.
- **And not an older one:** what `capturePage` gives can be seconds behind on a slow page, and still show what was closed since. So the window draws a small mark for the time of the picture, eight grey fields of 8 pixels at the left edge of the access bar, in greys the main process has just made up. Only a picture that shows them is given, the very one they were found in; they were drawn with what was looked at, so nothing in it is older. When they do not come within 5 seconds there is none ("The window is still drawing."). The mark is the only thing the tools ever change in the window. It moves nothing, screen readers do not hear it, and it goes with the answer, a refusal, the end of the access or a reload, at the latest after 15 seconds.
- **Without a picture** the tool lists the parts of the window: role, place, state and the app's own words. With `text` also the other words that can be read there: names of notes, but also what the window shows of a note outside of its page, like headings in the outline, text boxes and tags. Of the page itself only the length, of a password field only that it is one, from parts that are not on the list nothing. What stands in a `title`, `aria-label` or `alt` is given only when it is a text of the app itself, `text` or not: the title of the cloud button holds the address of the account.
- **What a check cannot see:** what stands in handwriting or in a picture inside a note, and what changes without a change of the page between the check and the picture: a rule of a style sheet, what appears under the pointer, a drawing on a canvas. All of that is the app's own. Who asks for `text` gets notes as they are.
- **What it costs:** the main process is held up by the picture itself, some 20 to 60 ms in an ordinary window, half a second for a photo that fills a 4K screen.

`render_note` gives the stored preview of an archive, the pages as the app drew them. It opens nothing. Not given: a PDF with a password, a note without drawn pages, one that was changed after they were drawn (what was taken out since would still stand in them; the owner opens it and lets the app save it, then they are drawn anew), a note in which the other tools would blank something, and one whose handwriting part cannot be read. A PDF that a note is made of is not searched for passwords itself, only the text, the boxes, the side pages and what was recognised.

## What it does not protect from

A program that runs as the same user can do what the user can. It can read notes and profile without any of this, write a session file and its mark while the app is closed, change the log, or change the app. Nothing in the app can prevent that. The switch is an agreement with programs that keep to it, and it shows and records what they do; it is no wall against others. In Settings this stands in one sentence.

What still holds against careless programs and old copies: a session written while the app runs is ended within a minute, nearly always within moments, and logged as `not-from-here`. One without its mark opens nothing. A copy of both files, made while the access was on and put back while the app is closed, counts until its end time, on the same computer and only until that is started again. That can also be a backup of the profile, made during an access and put back after FaNotes was closed; the next start shows the bar.

The name of the program in the log is what it says about itself; Settings write "nennt sich …". It is free text, so a program could write words of a note there.

Passwords and keys that FaNotes stores are never given out. What the owner has written into a note is part of the note, a password too: the tools hide only what looks like one.

## Windows

- No switch on the command line and no link, on any system. There are also no link command lines that lead from Settings into a client: only text to copy.
- The command that is copied starts `FaNotes.exe` with `ELECTRON_RUN_AS_NODE=1` and the tool inside the app. That is proven from inside an app archive on Linux, not with the installed app on Windows; that has to be tried by hand before a beta.
- `session.json` has no rights of its own there. It has those of the profile folder, which belongs to the user. The same goes for `live.json` with the key.
- The pipe has the usual rights of Windows: other users of the computer can list its name, and open it to read. Node offers no way to forbid that, nor to refuse other computers. So the name protects nothing, the proof does: a stranger can read one random number, and can hold up the eight connections, three seconds at a time and again and again. A name that somebody took before is not used, the app takes another one.
- The Windows checks in CI run `live.test.cjs`: the handshake, the taken name, the pipe opened only to read, the end in the middle of a call. Not tried: a second user of the computer, and another computer on the network.

## AppImage

An AppImage is mounted at another place every time, so the tool is copied to `<profile>/.audit/tool/` (`tool-copy.cjs`) and started with the AppImage as Node. The copy of an older version answers `other-version`; a damaged one is made again when Settings or the switch look at it.

## Android

`android/core` (`ch.fasrv.fanotes.audit`) holds the same journal in Kotlin, for the tablet app. Nothing starts it by itself: an app makes an `AuditJournal` with a folder that is not backed up and calls `record`. The Kanti+ app, which shares `android/core`, does not.

- `AuditJournal`: the same lines, `<day>-<n>.jsonl` and the last days packed. `record` only puts the event in a list; one thread of its own writes it 2 seconds later (an error at once) and ends when nothing is left, so there is no timer at rest. 1 MB a file, 8 MB in all, 30 days, 200 events a second, 5000 of one kind an hour, nothing below 64 MB of free space.
- `AuditRedactor` and `AuditPseudonyms`: the rules of `redact.cjs` and `pseudonyms.cjs`. Both sides read `scripts/fixtures/audit-vectors.json`: `vectors.test.cjs` makes and checks it on the desktop, `AuditVectorsTest` checks it in Kotlin. After a change of the rules: `FANOTES_WRITE_VECTORS=1 node --test electron/audit/vectors.test.cjs`, then make Kotlin give the same.
- `AuditBundle`: a ZIP of the journal and the parts the app adds. Every line goes through the rules once more; a line that is no JSON is left out and counted.
- `SyncEngineOptions.onEvent` (default: none) tells what the sync did in fixed words and numbers. It never gets the sentences of the sync log, because they hold names.

Not there: the figures of the hour, the level `debug` and following the journal live.

The tablet app (`DeviceJournal.kt`) keeps it in `no_backup/audit`, on by default like the desktop. The switch is a file beside it, not a setting. It writes: start, shown and hidden, a crash (before the app ends), how the app ended before (Android's own list, from Android 11 on), a crash of the handwriting model (the count, and whether it no longer reads by itself), a note that was opened or could not be opened, a save that failed or took a second or longer, a vault that cannot be reached, conversions, which setting was changed (the value only of a switch) and what the sync did.

Settings › Statistik › "Protokoll auf diesem Gerät": switch, size, "Löschen", and "Prüfbericht exportieren": `AuditBundle` with the parts `ends` (of a hang also where the main thread stood, classes and methods only), `sync`, `conversion`, `storage` and `settings` (switches and small numbers; of anything else only whether it is set). It reads no note. The file lies in `cache/audit-report` until the next report or the next start; Android's share dialog gives it to the app the owner picks.

### The access over adb

Settings › Statistik › "Prüfzugriff": a program on a computer that is connected by USB debugging may read the same report. It never gets a note, a name or a text, also not on request.

- **On:** only by the owner, in that card, with a question that names the time (15 minutes, 1, 4 or 8 hours). `AuditAccess.begin` has that one caller; a test holds it. No command, setting, file, sync or backup begins it.
- **It lives in memory only.** After an update, a crash, a restart of the tablet or whenever Android ended the app it is off. It also ends with its time (on the clock that nobody can change), with another vault, with one tap on the bar and with `fanotes-audit tablet off`.
- **While it is on** a bar with "Zugriff beenden" is on top of the window (`AuditBar`), in the notes and in the writing mode; the app begins below it. Small dialogs lie over the darkened bar; one that fills the screen (settings, AI, GlyphenWerk) shows the bar itself (`auditBarOver`, a test finds new ones). If no such window is on the screen, there is no answer (`hidden`).
- **The door** is `AuditProvider` (`content://ch.fasrv.fanotes.audit`). The manifest asks for `DUMP`, which no app can ask the owner for. It can be given to an app by adb, so the provider also looks at the caller: everyone but the shell of adb and root is refused. It knows two places, `/status` and `/bundle`, and one method, `off`. While the access is off it says `off` and nothing else. The report is made in a file that has no name any more when it is handed over.
- **The log:** `no_backup/audit/access.jsonl`: every beginning, end and reading. No line, no answer. Shown in the card.
- **What it cannot keep off:** whatever runs as the shell of adb, also an app on the tablet that was given that right by adb. Such a program can look at the screen and press buttons anyway.

On the computer: `fanotes-audit tablet status`, `tablet bundle --out <file.zip>`, `tablet off`, each with `--serial <device>` if several are connected (`electron/audit/tablet.cjs`; needs `adb`). It is not a tool of the MCP server, and the access of the computer has nothing to do with it. `tablet on` only says who can.

## Checks

`npm run check:audit` (`access.test.cjs`, `live.test.cjs`; no build needed), `node scripts/check-audit-sync.mjs` (the comparison with a real sync server), `npm run check:audit-access-app` and `npm run check:audit-live-app` (real app). The test with a second user of the computer needs `sudo` without a password: it runs in CI, elsewhere with `FANOTES_AUDIT_OTHER_USER=1`.
