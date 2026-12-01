# FaNotes: Google Play store assets

These are the store assets for the FaNotes Android app (`ch.fasrv.fanotes`, developer account
FaStudios). They are uploaded by hand in the Play Console under **Grow > Store presence > Main
store listing**. The brand rules are in [../../BRAND.md](../../BRAND.md).

| File | Size | Play Console field | Purpose |
| --- | --- | --- | --- |
| `icon-512.png` | 512 x 512, 32-bit PNG (RGBA, fully opaque) | App icon | The FaNotes f on the paper tile, full bleed. Play applies its own rounded mask and shadow, so the file has no rounded corners and no shadow. |
| `feature-graphic-1024x500.png` | 1024 x 500, 24-bit PNG, no alpha | Feature graphic | Tile, "FaNotes" wordmark (Newsreader) and the line "Mitschreiben, markieren, lernen." The key content stays inside the centre, so Play's crops keep it. |
| `phone/01-notiz-mit-skizze.png` | 1080 x 1920 (9:16) | Phone screenshot 1 | A Markdown math note with a hand-drawn parabola and a circled table cell: typing and the pen on one page. |
| `phone/02-pdf-annotieren.png` | 1080 x 1920 (9:16) | Phone screenshot 2 | A physics worksheet PDF filled in by hand: answers in the boxes and marks on the diagram. |
| `phone/03-hausaufgaben.png` | 1080 x 1920 (9:16) | Phone screenshot 3 | Homework planner: week strip and upcoming tasks by subject, with due dates and priority. |
| `phone/04-kalender.png` | 1080 x 1920 (9:16) | Phone screenshot 4 | Calendar in the agenda view: lessons, a test, training and homework in one list. |
| `phone/05-suche.png` | 1080 x 1920 (9:16) | Phone screenshot 5 | Search across the whole vault: one query finds every note that mentions it. |

## How the screenshots were made

- They show the real debug build of `android/app` on an Android 15 (API 35) emulator with a phone
  profile (1080 x 1920 px, 420 dpi, German `de-CH` locale). The status bar is in demo mode
  (`sysui_demo_allowed`, 09:30, full battery, no notifications).
- All content is synthetic: German school notes (Mathematik, Biologie, Physik, Deutsch, Geschichte,
  Englisch), a worksheet PDF printed from HTML, and hand-made `Hausaufgaben.md` and `Kalender.md`.
  No real user data and no real names.
- The ink was drawn through the emulator's stylus input. The handwriting uses FaNotes' own school
  script glyphs (`fanotes/src/lib/schoolScriptPaths.json`).
- Play limits: PNG or JPEG, 24-bit, no alpha; each side 320 to 3840 px; the long side at most twice
  the short side. All five files comply. Play needs 2 to 8 phone screenshots; 4 or more make the
  app eligible for the larger listing formats.

## Not included

- **Tablet screenshots** (7" and 10"): not made in this round.
- **Promo video**: none.

To regenerate the icon and the feature graphic after a change to the mark, run
`python3 docs/brand/export.py`. The screenshots have to be taken again by hand.
