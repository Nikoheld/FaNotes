# Kanti+ ↔ FaNotes: subject folders and lesson links

This is the shared contract between FaNotes (desktop and Android) and Kanti+ (companion and kanti-web). Every reader
and writer must follow it exactly.

## P1. `.fanotes/schulnetz/subjects.json`: which note folder belongs to which school subject

```json
{
  "version": 1,
  "subjects": {
    "franzosisch": {
      "name": "Französisch",
      "codes": ["F2a"],
      "folder": "Sprachen/Französisch",
      "source": "user",
      "updatedAt": "2026-12-11T10:00:00.000Z"
    }
  }
}
```

### Subject key (folding rule)

The key of `subjects` is the folded subject name. Apply these steps, in this order:

1. trim;
2. Unicode NFKD;
3. strip combining marks (`\p{M}`);
4. lower case;
5. collapse every whitespace run to one space.

No other character is changed. Examples:
- "Französisch" and "franzosisch" give `franzosisch`;
- "Mathematik (GF)" gives `mathematik (gf)`.

Implementations:
- `subjectKey` in `fanotes/src/lib/schulnetz/subjects.ts`;
- `subjectKey` in `fanotes/electron/school-subjects.cjs`.

A reader folds the keys it reads too, so a key written by an older or foreign writer still matches.

The subject name is the lesson's `courseName`, else `timetableText`, else `text` (that is, `subjectOf(event)`).

### Fields

- **`name`**: the subject as Schulnetz names it, for display.
- **`codes`**: the Schulnetz course codes of this subject. These are the snapshot's `courseId` values (Schulnetz
  `courseToken`). The snapshot has no separate `course.code` field. Codes are compared exactly, after trimming both
  sides. At most 8.
- **`folder`**: a vault-relative path with `/` separators, no leading or trailing slash, and no empty, `.` or `..`
  parts. It never points into `.fanotes`. Writers normalise it. Readers tolerate `\`, a leading or trailing slash and
  empty parts. `null` means no fixed folder (use the guess).
- **`source`**: `"user"` means the user chose the folder. `"auto"` means an app picked or created it and stored the
  choice so it stays stable. An app may replace an `auto` entry. It never replaces a `user` entry unless the user acts.
- **`updatedAt`**: an ISO 8601 time in UTC (`…Z`). It decides the merge.

An entry is never deleted. Clearing it sets `folder: null` with a new `updatedAt`. Every writer keeps fields it does
not know, both top-level fields and entry fields.

### Lookup (the same in every app)

1. The entry with the item's subject key, if its folder exists.
2. Else the entry whose `codes` contain the item's `courseId`, if its folder exists.
3. Else the folder-name guess: `subjectFolder` in `fanotes/src/lib/schulnetz/calendar.ts`.
4. Else a new top-level folder named after the subject. The app then stores an `auto` entry for it.

### Renames

When a folder is renamed or moved, FaNotes rewrites `folder` for every entry that points at it or below it. When the
folder is trashed, FaNotes sets `folder` to `null`. Both changes get a new `updatedAt`.

### Sync merge

Implementations:
- `mergeSchoolSubjects` in `fanotes/src/lib/sync/metaMerge.ts`;
- `mergeSchoolSubjects` in `android/core/.../sync/MetaMerge.kt`.

Both produce byte-identical output, checked against `fanotes/scripts/fixtures/meta-merge-vectors.json`.

- **Subjects** merge per key:
  - an entry only one side has is kept;
  - when both sides changed an entry, the newer `updatedAt` wins (an entry without a valid time loses to one with
    a time). Equal times fall back to the usual device rule: the newer file, then the larger device id;
  - fields the winning entry lacks are kept from the losing one.
- **Other top-level fields** merge like any `.fanotes/*.json` file.
- **This file never becomes a conflict copy.** If one side is not a JSON object, the other side is kept. If neither
  side is, the device rule picks one.

## P2. Homework task → lesson link (`Hausaufgaben.md`, `fanotes-homework-v1`)

A task may carry `"lesson": { "subject": "Mathematik", "start": "2026-12-15T08:00", "key": "…" }`.

- **`start`**: the lesson's local Europe/Zurich wall time, `YYYY-MM-DDTHH:mm`, with no zone suffix.
- **`subject`**: the lesson's subject name (folded with the P1 rule when compared).
- **`key`**: optional and opaque. FaNotes writes the snapshot event's `id|start`; readers only compare it for
  equality.

Every reader and writer keeps `lesson` when it rewrites a task. A malformed `lesson` (no valid `start`) is dropped.
The task stays.

A reader links a task to a lesson that is still in the snapshot: either the same `key`, or the same `start` and
subject. **If the linked lesson no longer exists**, the reader ignores the link and falls back to the subject plus
due-day rule. That rule also applies to a task without a link: the task belongs to the first lesson of its subject
on its due day. On desktop this is `tasksByLesson` in `fanotes/src/lib/schulnetz/kantiView.ts`.
