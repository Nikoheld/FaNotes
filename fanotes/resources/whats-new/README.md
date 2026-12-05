# "Was ist neu" cards

One JSON file per **stable** release, named `<version>.json` (for example `2026.11.6.json`). The desktop app shows the
newest card once after an update; it is also reachable from the command palette and Settings > Updates ("Was ist neu").
Android may read the same files later, so the format is platform-neutral.

## Write a card in a few minutes

```json
{
  "version": "2026.11.6",
  "title": "Neu in FaNotes 2026.11.6",
  "intro": "One short German sentence.",
  "highlights": [
    { "icon": "file-up", "title": "Word und PowerPoint", "text": "One line.", "platforms": ["desktop"] }
  ],
  "pages": [
    { "icon": "users", "headline": "Gemeinsam schreiben", "text": "Two or three sentences.", "illustration": "collab" }
  ]
}
```

| Field | Rule |
| --- | --- |
| `version` | Must equal the file name. Stable versions only (`x.y.z`). |
| `title` | 1-60 characters. |
| `intro` | 1-160 characters. |
| `highlights` | 1-10 items (keep it compact; about 8 per platform), shown as the list on the first page. |
| `highlights[].icon` | A lucide icon name from the allowed list `WHATS_NEW_ICONS` in `src/lib/whatsNew.ts` (kebab-case). To add one, add the name there and its import in `src/components/WhatsNewCard.tsx`. |
| `highlights[].title` | German, 1-40 characters. |
| `highlights[].text` | German, one line, 1-110 characters. |
| `pages` | Optional. Spotlight pages for features that need extra highlighting. **Max 3 pages in total** (hard owner rule for every card), counting the overview page (hero + highlight list) when it is shown. Without `pages` the card is a single page. |
| `overview` | Optional, default `true`. `false` skips the overview page, so up to 3 spotlight `pages` make up the whole card (`highlights` are then only metadata). |
| `pages[].icon`, `headline`, `text` | Icon, headline (1-60) and 2-3 sentences (max 420). |
| `pages[].illustration` | Optional built-in drawing: `collab`, `documents`, `layout`, `theme`, `fanote`, `toolbar`, `storage`. Drawn inline by the app, no network. |
| `platforms` | Optional on every highlight and page: a list of `desktop`, `android`, `web`. Missing means every platform. The desktop app hides items that do not list `desktop`. |
| `draft` | Optional `true` marks an item that is still in progress. The card shows a small "Entwurf" tag on it, so drafts are visible in review. |

## English

All text is German. For every `title`, `intro`, `text` and `headline`, add the exact German string and its English
translation to `fanotes/resources/i18n/en.json` (then `npm run i18n:sort`).

## Check

```
npm run check:whats-new            # format, translations, show rules (also part of npm run check:fast and CI)
npm run check:whats-new -- --release   # additionally fails while any item is still "draft": true
```

## When the card shows

- Once, shortly after the app is idle on a new stable version that has a card (or an older unseen card).
- Never on a fresh install (first-run onboarding comes first), never on beta, alpha or nightly builds, never twice.
- A user who skipped versions sees only the newest card; "Frühere Neuigkeiten" lists the older ones.
- The last seen version is stored in the app settings as `whatsNewSeenVersion`.
