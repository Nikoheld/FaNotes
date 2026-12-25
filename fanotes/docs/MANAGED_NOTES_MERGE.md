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

## The open page

The Tasks page and the calendar never write the list from memory over the file (`src/lib/managedNoteStore.ts`). A save
reads the file, puts the change on top by the same rule (B = what the page last read, L = the edited list, R = the file),
and writes only if the file is still the one it read; otherwise it starts again.
