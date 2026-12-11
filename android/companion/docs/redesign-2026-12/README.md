# Kanti+ redesign, December 2026 ("more like now, but better")

The approved mockups for the Android redesign. They are the spec for the implementation; keep them when the
scratch folders are gone. Synthetic demo data only (Tuesday 15 December 2026, 09:38).

- `heute/`: Heute. `sheet-before-after.png` has the 8 numbered changes; `after-{light,dark}[-full].png` is the
  morning, `after-evening-*` the evening ("Morgen zuerst"); `before-*` and `real-app/` show the app as it was.
- `tabs/`: every other tab. `sheet-overview.png` shows all of them; `sheet-<screen>.png` puts before and after side by
  side with numbered callouts (planer-tag, planer-woche, notizen, schule, noten, noten-fach, absenzen, mensa, pendeln);
  `after-<screen>-{light,dark}[-full].png` are the mockups; `real-app/` are Robolectric renders of the old screens.

Decisions taken when the design was approved:

- Same structure, navigation, features and data as before; the new visual language and the fixes of the listed problems.
- Numbers keep the app's locale format (decimal comma, `4,32`); averages in one column always have two decimals. The
  mockups show a decimal point; that is not followed.
- Left out because the app has no data for them: "Was mitnehmen", "auf Kurs" (there are no promotion rules in the code),
  "Nächste, wenn Sport länger geht". "Passt zur nächsten Lektion" waits for a folder-to-subject contract: the slot exists
  behind `LessonNotes.matcher` and stays hidden while that is null.
- Homework sits in the first lesson of its subject on its due day (`lessonForTask`).
- Subject colours stay as they are.

Code: shared parts in `KantiKit.kt` (Compose) and `KantiKitLogic.kt` (pure rules, `KantiKitLogicTest`). Screenshots of
the real screens: `android/scripts/redesign-shots.sh <out-dir>` (faketime on the demo day, `RedesignShotBase`).
PNGs here are reduced to 256 colours to keep the repository small.
