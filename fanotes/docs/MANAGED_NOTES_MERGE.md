# Merging the task list and the calendar

`Hausaufgaben` and `Kalender` are JSON inside a note (`<!-- fanotes-homework-v1 … -->`, `<!-- fanotes-calendar-v1 … -->`).
When two devices changed such a note, it is merged entry by entry, by `id`, never by lines. Desktop and web:
`src/lib/sync/managedMerge.ts`. The cases in `scripts/fixtures/calendar-merge-cases.json` are the test of this rule for
every client (TypeScript and Kotlin read the same file).

**B** = last common version (may be missing), **L** = this device, **R** = server. Values are compared as the normal reader
gives them (so a missing and an empty field are the same), not as text. The result is a new text, R itself, or "refuse".
**Refuse** means: the ordinary conflict copy, both files stay whole.

## Reading a side

1. No marker, and the text is blank or only the note's heading: an **empty side**. It is never a sign that entries were
   deleted. The other side is taken whole.
2. No marker and any other text, or two blocks, or JSON that does not parse: refuse.
3. Checked in the raw JSON, since the readers repair silently: an entry without an id, an id used twice, or an entry the
   reader would drop (count in the file differs from the count read): refuse.
4. B is missing, damaged or empty: "no B". Then nothing counts as deleted.

## Calendar events, by id

1. On one side only and not in B: keep.
2. In B and missing on one side: the other side equals B → deleted. The other side changed it → keep the changed one.
3. On both sides, one equals the other or B: the other one.
4. Changed on both sides: group by group. A group equal to B on one side (or equal on both) takes the changed value.
   Groups: `title`; `calendarId`; `location`; `notes`; `notePath`; and as one group `start`, `end`, `allDay`, `recurrence`,
   `recurrenceInterval`, `recurrenceDays`, `recurrenceMonthDays`, `recurrenceNthWeekdays`, `recurrenceUntil`.
   `exceptionDates` is a set: what neither side removed, plus what either side added, ascending.
5. A group changed differently on both sides (or different, with the event not in B): keep both events. R's keeps the id,
   L's follows it as `<first 70 characters of the id>-2` (then `-3` …, the first one free in B, L and R). Two exceptions:
   - `hw:` ids are made from the task list, which is merged on its own: R's value for that group, no second event.
   - `schulnetz-` ids (imported exams, the same on every device) when the event is not in B: one entry, R's value for each
     group. Different `notes`: the longer one if it contains the other, else R's, a line break, L's.

## Calendars, by id

Steps 1 to 3 as above. Changed on both sides: field by field; `color` and `visible` changed differently take R, `name`
changed differently refuses. A deleted calendar stays while a kept event is in it (from the side that has it, else from B).

## Tasks

Newer `updatedAt` wins, and a mark in `deletedTasks` removes a task that was not changed after it (`mergeHomeworkDocuments`).
**Every writer** (page, sync, AI access, add-ons, tablet, web) sets such a mark when it deletes a task and keeps the marks
that are there at every save, also after the list was published to an API channel.

## For both

- **Fields the app does not know** are kept through reading, merging and saving. A side without such a field has not changed
  it: older apps drop it when they save. It comes back from the other side, else from B, also in a task or event that only
  one side has, and in both events of step 5. `null` is a value, not a missing field. Events and calendars, changed
  differently: R. Tasks: the value of the task that wins stays. `lesson` is a known field: it follows the winning task.
- **Text around the block** is kept, three-way, in this order: both sides equal; a side with only the app's standard text
  (an older app writes it over whatever stood there, so that side has not changed it, also when the other side equals B); a
  side equal to B. Changed differently on both sides: refuse.
- **One side is B itself**, byte for byte (in an archive that is merged because of another entry): the other side alone says
  which entries and marks there are and in which order. An entry missing there was deleted, with or without a mark
  (2026.12.2-beta.5 and older delete a task without one). Only unknown fields and the text around the block come back from
  B, as above. If that side also has another text around the block, the note changed on both sides and the steps above hold.
- **Order:** R's entries in R's order, then those only in L.
- **Limits:** more than 2,000 events, 24 calendars or 400 skipped days in one event: refuse.
- **Before writing** the result is read back and must hold exactly the merged entries, else refuse. If it equals R, R's file
  is taken as it is.

## A new list in place of a long one

The user trashes or renames the list, and the app writes a new one under the same name with the next entry. The size guard
(here and on the server) refuses a very short file over a long one, so the account's list comes back. The new list (L) then
joins it (R), and the result is uploaded in the same cycle (`joinNewList`, cases in `scripts/fixtures/new-list-cases.json`):

- **No common version:** an entry L lacks is not deleted. A mark in `deletedTasks` counts as always.
- **The same task, different content:** the later `updatedAt` wins. The same or no time: refuse. Events: as above, both stay.
- **The three standard calendars** every new list starts with are no edit while they are unchanged: one R has under that id,
  perhaps renamed, stays as in R; one R does not have comes back only for an event in it. Also for "The two names", rule 3.
- **Written anew, or the old list put back?** (`isWrittenAnew`) Looked at once, at the first sync that finds the list changed under
  the user's open trash or rename mark. It is new when it holds none of the tasks or events of the common version, by id. Calendars do not
  count, nor do events the app makes itself with a fixed id (`hw:…` for due homework, `schulnetz-…` for an exam): they come back in a
  really new calendar. In the task list every id counts. An empty list is new. Otherwise it is the old list, renamed back or
  restored: the ordinary merge with the common version, and the size guard as for any list. Without the mark it is always the
  ordinary merge. The common version is only let go after this look; while the list cannot be read, the mark stays.
  A mark set again while a sync runs stays for the next sync, also when the name was marked before.
  Limits: put back and then every old entry deleted, or only such made events left, counts as new, so the old entries come back.
  An imported `.ics` keeps the ids of its file: imported again into a new calendar, it counts as the old one.
- **Only after the user's own trash or rename** in the app (the open mark, `isNewList`). Any other list the guard refuses keeps
  its conflict copy, also when it holds nothing new: it may be the user's own large deletion, and the copy is its only trace.
- **L without entries, or an empty file:** R as it is, no copy.
- **Refused** (also a damaged L, another note, or a result that is still very short, measured as the server does:
  encrypted, 28 bytes more; or one the server refuses all the same): L stays as a conflict copy beside R.

A short list is replaced as the user did it: the old entries are in the trash, or in the renamed file. Another device changed
it at the same time: its version comes back, and the new list joins it without a common version, as above. The version synced
before the list was trashed or renamed is none for the new file. A deletion the user makes **in** a list still counts.

## The open page

The Tasks page and the calendar never write the list from memory over the file (`src/lib/managedNoteStore.ts`). A save
reads the file, puts the change on top by the same rule (B = what the page last read, L = the edited list, R = the file),
and writes only if the file is still the one it read; otherwise it starts again.

A due task is also shown in the calendar, as the event `hw:<task id>`, made from the task list at every save of it. A change
to that event in the calendar (title, day, time, notes, all-day, moved, deleted) is therefore a change of the task and goes
into the task list first, by its id; the event follows. If the task was deleted meanwhile, a change stays as an ordinary
event with an id of its own.

## The two names

`Hausaufgaben.fanote` and `Kalender.fanote` in the vault's **main folder** belong to the task list and the calendar.
Same names in other folders are ordinary notes. Compare the stem without case and in NFC (`kalender.pdf` counts).

1. **Only a `.md` note may be stored under these two names.** Any other note gets the label of its kind, the labels the
   import already uses: ` (PDF)`, ` (Handschrift)`, ` (Schreibprojekt)`, ` (Markdown)` (for `.markdown`), then
   ` (PDF 2)`, ` (PDF 3)`, ... `Kalender.pdf` -> `Kalender (PDF).fanote`. Never over an existing file.
   Holds for: conversion, import of old notes, stragglers, a new or imported PDF or page, rename, move into the main
   folder, taking in a foreign `.fanote`. Alias, links, history and sidecars follow as for any labelled name.
   Old files (`Kalender.pdf` as a loose file) keep their name until they are converted. (Desktop conversion, not import:
   the second one is ` (PDF) (2)`, its usual numbering. Readers must not depend on the exact label.)
2. **An archive of another kind that already sits there is no list and no empty list.**
   - Reading shows no list; nothing is written and nothing is moved by reading.
   - The moment a list has to be saved: first **rename** that archive by rule 1 (the ordinary rename, bytes unchanged,
     open tabs, history, links and the sync's old-name mark included), then create the list under its own name.
   - The rename did not work or the name is still taken: save nothing, say so ("Eine andere Notiz heißt „Kalender“. Benenne
     sie um, dann lässt sich der Eintrag speichern."). Never write into `Kalender 2`.
   - An archive that is damaged, locked, or from a newer version is an error, never "not there": nothing is moved or written.
3. **An old `Hausaufgaben.md` / `Kalender.md` beside its archive** (also a newer one, written after the conversion) is united
   entry by entry (above, no common version), the archive is read back, then the old file goes into the
   backup. It becomes a conflict copy only when the merge refuses exactly these bytes. Locked, open or changed meanwhile:
   both stay, the next pass looks again. If a note of another kind has the archive's name: rule 2 first.
4. **Sync.** The server sees one file shrink from a PDF to a short list, so its size guard refuses it. `x-fanotes-clear` may be
   set for this path only when all holds:
   a. the local file is a list path (one of the two archives) and of kind markdown, with content (an empty one waits);
   b. the server's version was downloaded, its revision is the one in If-Match, and it is of **another kind**;
   c. that very note is under another name here **and on the server already**: same kind, same `created`, same `document.pdf`
      (CRC and size), every content entry still there, and text and ink entries with at least a quarter of their size.
   It is here but not on the server yet: wait, do not upload the list. It is nowhere: no flag, the guard acts as today
   (the note comes back, the list is kept beside it). So upload the two lists **last** in a push.
   If the move was synced before the list existed, the name is a tombstone and (b) cannot be read. Then the flag needs an
   archive of another kind named `Kalender (...).fanote`, here and on the server, that is **proven to have been there before
   the list**: it was moved away from this very path here (old-name mark or alias), or its `created` is older than the new
   list's. Another PDF that merely has such a name is not enough. Without that proof: no flag. (The desktop uses `created`.)
5. **Merge.** Is the common version of another kind than the list, there is no common version (union, nothing counts as deleted).
   Two lists made on two devices after the same PDF moved aside become one list.
