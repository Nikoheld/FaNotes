# Änderungsverlauf

## 2027.1.1

- Aktualisiere bitte zuerst alle Computer, danach Tablet und Handy
- Die Suche findet handgeschriebene Wörter und Text in Textfeldern
- Ganze handgeschriebene Seiten in Text umwandeln, mit Spalten, Kästen, Skizzen und Formeln
- Dateien und Ordner anheften, Vorschau-Tab, Notizen und PDFs öffnen dort, wo du warst
- Eine andere Notiz in die offene Notiz einfügen
- Versionsverlauf mit Handschrift und Bildern, auch für gelöschte Notizen
- Aufgaben auf dem Tablet bearbeiten, gelöschte Aufgaben und Termine zurückholen
- PDF-Formularfelder sind eingeschaltet, auch für nummerierte Aufgaben ohne Linien
- Notizen mit Zeichen wie ? oder : im Namen kommen auch auf Windows an
- Ein PDF und eine Notiz mit gleichem Namen behalten ihre eigene Handschrift
- Genauere 3D-Modelle der Zeichentabletts, Geschichten sind jetzt freiwillig
- Kanti+: TAM-Intranet, zwei Schulen in einer Ansicht, geänderte und gelöschte Noten bleiben sichtbar
- Sehr viele Korrekturen beim Speichern, Umbenennen und Synchronisieren

## 2026.12.2-beta.9

- When a PDF and a note have the same name, typing, renaming, moving or deleting the note no longer takes the PDF's handwriting. Update FaNotes on all your devices: an older version still takes the handwriting. (#2430)
- Typing in a note that has the same name as a PDF no longer moves the PDF's handwriting into the note. (#2493)
- Converting handwritten formulas makes fewer mistakes with roots, fractions, minus signs and the digit 5. (#2494)

## 2026.12.2-beta.8

- Notes and folders with characters like "?" or ":" in their name now sync to Windows. Your other devices keep the original name. (#2489)
- Stories are now optional: turn them on in Settings under Editor. Stories you already have stay in your file list and open as before. The command list no longer picks a command just because the mouse rests on it. (#2488)
- Converting a handwritten page now handles columns, boxed notes, sketches and formulas: the text comes in reading order, with fractions, exponents and roots. (#2487)
- The 3D models of drawing tablets and pens now show the real shapes, keys, rings and dials of each device, and six more tablets are included. (#2486)
- PDF form fields are on by default. You can type beside short numbered or lettered exercises even without printed answer lines. (#2485)
- Pin files and folders to the top of their folder, including the top level of your vault. (#2484)
- In Kanti+, a new event starts in the calendar you used last, and no longer in a hidden one. (#2483)

## 2026.12.2-beta.7

- Android: When notes are converted, handwriting stays with its note even if another program changed the text and a PDF has the same name. (#2479)
- If converting your notes is interrupted and something is written in the meantime, no handwriting is lost or lands in the wrong note; what cannot be placed safely stays in your vault. (#2439)
- New calendar events go into the calendar you used last, and a task opened in the calendar can be marked as done right there. (#2476)
- Moving several notes or folders one right after another by dragging now always works. Before, a second quick drag could do nothing. (#2474)
- When the backup of an interrupted conversion is lost, Settings now say which note is missing handwriting, and old handwriting no longer ends up in another document of the same name. (#2473)
- Handwriting from another device no longer goes missing on the page you have open, also in the second column. (#2468)
- After an interrupted conversion, old handwriting no longer ends up in another document of the same name, and a conversion no longer runs without end after a folder was shared for a while. (#2471)
- Sharing works at the first click even if the note was converted, renamed or moved while the share dialog was open, and never shares another note that has taken its name. (#2470)
- Old notes that hold a drawing inside the text file no longer lose it when you edit them on Android. (#2469)
- When a sync brings an older note without the handwriting stored inside its text file, the desktop app now always keeps the previous version in the version history first. (#2465)
- In the web app, looking at a note no longer changes it or uploads it again, and older notes that keep their handwriting inside the text file no longer lose it when you open or edit them. (#2464)
- Tablet: sharing a text note by link no longer sends along the handwriting of a PDF with the same name that was already converted. (#2467)
- Desktop: when a note and a PDF have the same name, handwriting made on the PDF on another device no longer ends up in the note. If it is unclear where it belongs, it stays in the file list as a page of its own. (#2451)
- On the tablet, pictures, sheets and text boxes stay in place when you write near the edge of the page. In notes with a picture or sheet the page now grows only at the bottom, and a stroke ends at the edge of the paper. (#2463)
- Looking at a note no longer changes it. Until now, FaNotes could remove blank lines at the end, set a new date and upload the note again, or fix the default paper in it. (#2462)
- The Kanti+ website shows a drawing stored inside an old text note and keeps it when you edit the text, and it no longer takes a task list or calendar damaged by a power cut for an empty one. (#2461)
- A file that a power cut left full of zeros is no longer synced over the good version. The good version comes back from the server. (#2453)
- A large PDF or note that has just arrived from another device is no longer read a second time, so FaNotes has less to do while syncing. (#2459)
- Handwriting in a folded section is no longer lost after the section was dragged to the very top of the page. Notes already affected show the section again if its handwriting is still in the file. (#2452)
- Undoing a move on the tablet now also brings the note back when a folder is being renamed or moved at that moment. (#2457)
- If the file with the blank pages beside a PDF is damaged or comes from a newer version, FaNotes now says so and no longer overwrites it. What you write beside the PDF meanwhile is kept. (#2455)
- Moving or folding a handwriting section can no longer leave its heading outside the page, where the section and the handwriting folded away in it were no longer shown; a section left just above the top of a page is shown again. (#2449)
- If a power cut damages a note's handwriting file, sharing keeps the last good version and tells you, instead of sending the damaged file. (#2445)
- On tablet and in Kanti+, a long stroke that reaches past a folded section now stays on the page. (#2442)
- Tablet: A share link to a note no longer shows handwriting that belongs to a PDF with the same name, and the other way round. If a note's link leaves such handwriting out, the share window says so. (#2450)
- If another program changes a .famd note at the very moment FaNotes saves it, the other text is now kept in the version history. (#2438)
- If a note suddenly loses most of its text, its version history now always has the text from just before. Handwriting that cannot be saved is kept, tried again and offered at the next start. (#2425)
- With the pen in hand, the letter keys for the tools now also work right after you click the open note in the file list or its tab. (#2415)
- Tablet: If a note cannot be saved when you leave it, the message now names the note and keeps saying that your work is in a recovery copy. Tablet and Kanti+: the message about a PDF note now says whether its PDF is missing, was replaced or could not be checked. (#2447)
- With the lasso, one click or tap on a stroke now selects it. On the tablet, tapping a colour paints the selected ink, and you move it by dragging, with the pen or a finger. Ink dragged quickly with a finger on the computer is now always saved. (#2424)
- PDFs and typed notes reopen where you left them, also when you got there with the keyboard, the page buttons, the page number or a thumbnail. Until now a PDF could reopen on an earlier page. (#2440)
- Sharing a note with a person or as a link no longer uploads the handwriting on a PDF with the same name, and a synced share no longer writes over that PDF's handwriting. (#2437)
- Kanti+ tests: a reading that a test looks at is held until it has looked (#2436)
- If converting notes to the new format was interrupted and you wrote in a note before it went on, handwriting on a PDF with the same name stays in the PDF. (#2433)
- Tablet: very long notes open faster, and typing in them no longer makes the app hang. (#2435)
- Kanti+: no ghost ink when the page changes height (#2432)
- When another program or computer saves a note at nearly the same moment, FaNotes notices it more often and keeps both versions. (#2396)
- In PDFs, search starts at the page you are reading, page keys work at once, and Ctrl+Z undoes text marks and brings back removed or moved text boxes. (#2419)
- On the computer, handwriting picked with the lasso can now be copied, cut and pasted with Ctrl+C, Ctrl+X and Ctrl+V, also into another note or a PDF, and it stays selected after an undo. An undo no longer removes strokes that have just arrived from another device. On the tablet, every drawing brush remembers its own width. (#2408)
- Tablet: with a hardware keyboard you can type as soon as a note is open, without tapping the page, and no key lands in another note. (#2410)
- Leaving or closing a large note right after undoing or redoing an inserted note is no longer refused with a wrong "could not be saved" message. (#2420)
- On the tablet, the text field in the second pane stays open while its note is renamed or moved, and undo still works. (#2423)
- On desktop, you can now undo a move even if a note or folder got a new name because its name was already taken at the destination. (#2417)
- Kanti+: undo and redo of section changes no longer lose typed titles or put text boxes in the wrong height, and a resting hand no longer rubs out strokes meanwhile. (#2418)
- Closing a note right after writing in it with the pen no longer wipes its text, and closing FaNotes keeps what you just wrote in the second pane. (#2414)
- Whose X.famd is when a PDF and a note share a name: the rule and its cases (no app code) (#2416)
- Stories no longer lose letters when you type while the app is busy or hold a key down on a slow computer. (#2406)
- A note that arrives by sync is shown at once, also when another note is closed at the same moment. (#2409)
- FaNotes uses much less memory when you open, insert into, undo or redo in many notes with handwriting. (#2405)
- The folder sync service no longer converts old notes that have already synced when a new or damaged file is copied into the folder. (#2413)
- Kanti+ asks before it drops what you typed in an event, route or mark, an open form stays when you rotate the phone or tap a notification, and a due task is found only once. (#2398)
- A note you click last stays open, even while the handwriting of the note before it is still being saved. Before, FaNotes could switch to the other note by itself a moment later, and what you wrote then went into that note. (#2404)
- Finding and filing notes takes fewer steps. In the search, Enter opens the first hit. On the computer, the search also remembers your last words, "Move to folder" starts at the folder you used last, and closing the search or quick capture puts the cursor back where you were writing. If you move a note to the wrong place, you can take it back with the Undo button in the message, or on the computer with Ctrl+Z in the list. (#2379)
- A PDF in the second pane opens at the top of the page, as wide as the pane, and comes back where you left it. (#2401)
- New events are on the day you are looking at, the calendar search finds events in any week, tasks open from the week and month view, and find and replace in stories starts at the cursor. (#2402)
- If you open a PDF or a story while typing, no letters end up in the note you came from any more. (#2399)
- If the app was closed or the connection broke in the middle of a sync, notes you then trashed, renamed or edited no longer come back or end up as conflict copies. A note you restored from the trash no longer disappears again. Folder sync on a server: several damaged files no longer hold up all the others. (#2391)
- Note windows that were still reopening when you closed FaNotes are no longer forgotten. (#2400)
- The desktop app's handwriting reader no longer crashes in the background when the app is ended by force while it reads a line. (#2403)
- You can keep writing while you rename or move an open note or its folder. No stroke and no letter is lost any more. (#2397)
- Web app: add-ons now come only from the official add-on collection. Other sources still work in the desktop app. (#2388)
- The calendar bar keeps its buttons together in narrow windows, and an event dragged beyond the visible hours lands where it is shown. (#2394)
- In split view there is now a single pen bar, always for the note you are working in. The pen's keys also work again right after you close a text box with Escape. (#2395)
- Tablet and Kanti+: if the app is closed or the connection breaks during an upload, notes no longer get a needless conflict copy, and deleted or renamed notes no longer come back. (#2390)
- Kanti+ CI: the account tests run instead of skipping themselves (#2389)
- Opening a note whose file is missing a part no longer changes it, and the part comes back from an earlier version when there is one. (#2385)
- Handwriting is quicker to edit. On the computer, one click on a colour paints the ink you selected with the lasso, the width and colour keys also work for the marker and the eraser, and the pen's keys work as soon as you pick up the pen. On the tablet, you can drag selected ink directly, copies stay selected so you can move them right away, and copy, colour, delete and undo stay within reach. On both, pressing the eraser button again brings back your pen or marker. (#2376)
- Android tests: local runs can skip waiting for the disk (FANOTES_TEST_NOSYNC) (#2372)
- PlannerTwoDeviceSyncTest: wait for the first sync after sign-in instead of 50 ms (#2373)
- Android core tests: run them in groups, with a check that no class is left out (#2374)
- Kanti+: put the lists away after a change of school, and bring them back (#2322)

## 2026.12.2-beta.6

- After you name a new note and press Enter, you can keep typing: the text goes into that note, below its heading. Before, it could end up in another note. (#2375)
- In narrow windows, the buttons for GlyphenWerk in the settings no longer stick out of the dialog. (#2371)
- Handwriting that arrives from another device while you are typing in the same note no longer gets lost, and renaming a folder while a note in it is being saved no longer hangs. (#2370)
- Handwriting near the top or bottom edge of a note with a picture is no longer lost and no longer lands too high or too low. Pictures stay beside their handwriting when the sheet grows to the left. (#2369)
- A change another person made to a shared note no longer disappears when you open the note after working offline. The note now shows what both of you wrote. Everybody who shares notes should install this update. (#2368)
- Escape closes pen menus and dialogs without leaving pen mode, the page number of a PDF follows scrolling, finding a word no longer pushes the sheet sideways, and figures at the edge of the sheet get paper around them. (#2361)
- Strokes drawn while saving hangs are no longer lost when you quit without saving. The next start puts them back into the note. (#2367)
- While you write long strokes without a pause, what you wrote or erased before is saved sooner, so a crash costs less. (#2366)
- FaNotes looks tidier: pages, menus and dialogs now follow one style, nothing is cut off in narrow windows or in French and Italian, and folder names are no longer translated in menus. (#2359)
- Tablet: with finger drawing on, lines a resting palm rubbed out no longer come back twice or at the wrong place when a section is folded or the page changes at that moment. (#2357)
- Handwriting you add while a PDF is being changed (inserting a note or pages, or undoing that), or while you are leaving a note, stays and no longer lands in another note. If its note is not open, FaNotes says that the strokes are waiting for it. (#2362)
- On the tablet, choosing a version in a conflict no longer loses unsaved text boxes, links, or what you write meanwhile. All of it is in one conflict copy. (#2364)
- Clicking a section arrow, a tick or a picture near the top or bottom edge of a note no longer scrolls the page away or selects text that the next letter would replace. (#2360)
- What you type right after switching to another note now always lands in the note you chose, even when it takes a moment to open. (#2351)
- On the tablet, text and pen strokes written right after swapping two notes side by side are no longer lost. (#2358)
- A typed section title is no longer lost when sections are dissolved or merged: it stays on the page as text, and a mis-tap can be undone right away. (#2348)
- Tasks on the tablet can be edited, and deleted tasks, events and series can be brought back. Dialogs keep what you typed, changes in the calendar stay, sharing takes long texts whole, and the trash is in the file list. (#2350)
- Dissolving or merging sections can now be undone, and the typed title is never lost: it stays on the page as text. (#2342)
- On the tablet, heading, list and quote buttons keep the cursor where it is, and pressing them again takes the format off. A note can no longer take the name of a PDF, so its handwriting never shows on the PDF. (#2344)
- Kanti+: a pen stroke stays when a call, the notification shade or another tool interrupts it, and a resting hand no longer moves the zoomed page. (#2343)
- Many small fixes in the calendar, tasks, study time, overview and flashcards. You can now change the notes of a task, and sharing no longer says an account does not exist when you are offline. (#2355)
- A pen stroke drawn while a note is still opening, or while FaNotes is in the background, is no longer lost. (#2349)
- Tablet: a hand that touches the screen before or beside the pen no longer takes a stroke away or moves the page. (#2337)
- Text you are typing in a task or calendar entry no longer gets lost when you look at another page or click beside the window. If you change a due task in the calendar, the task itself changes too. (#2352)
- Android: two notes that swap names now always reach your account under the right name, even when their files have the same size and time. (#2335)
- Undoing or redoing an inserted note no longer makes the page jump early when saving is slow. (#2345)
- Web app: if the same note is open in two browser tabs, saving in one no longer replaces what you typed in the other. (#2347)
- The website's PDF viewer uses the same code as the app again. (#2346)
- Quick capture and "Move note" take what you type right after opening them from the command palette. Before, words could be lost or end up in the open note. Ctrl+F now works right after you open a PDF from the file list. (#2341)
- Marks in a PDF, links, backups and stories no longer lose what another device or window saved at the same time. (#2331)
- After writing in a note on the tablet, undo on the computer no longer takes away strokes made on the tablet. Notes from before this update open once with an empty undo list. (#2340)
- Notes that swap names now also reach your account under the right name when the vault is on a drive that does not record when files were last changed. (#2336)
- After Ctrl+K you can type or paste the address of a link, and text behind a link no longer becomes part of it. Backspace no longer glues text to a table, a code block or a formula. In a table cell the formatting buttons work on that cell. The quick capture keeps text you have not added yet. Ticks stay when you paste a checklist or turn more lines into tasks. (#2339)
- Heading, list and quote buttons no longer select the whole line, so what you type next is added instead of replacing it. Press a button again to take the format off. Nested lists keep their levels. (#2338)
- Handwriting beside or below the pages of a PDF, and beyond the edge of large pages, is no longer squeezed onto the edge when you edit the note; large pages show it again, and beside a PDF it is kept, though the computer may show only a part of it. In shared notes, a wrong line could disappear or move when somebody else erased something while you had handwriting selected, and ink could end up beside the spot where you saw it when the page grew while you moved, resized, turned or erased; both are fixed. (#2333)
- What you open right after the start stays: the app no longer puts its own note over it, and what you type in Tasks or in the settings no longer ends up in a note. (#2334)
- If you closed a shared note at the moment your other device's version arrived, that version could be lost. It now stays, together with what the others wrote. (#2328)
- On the tablet, you can open another folder even when the open PDF note can no longer be saved. Its handwriting is kept in a recovery copy. (#2329)
- Just opening a note no longer changes its file, so two devices that only look at a note keep the same version. Handwriting that lies beyond the edge of the page stays visible and is no longer squeezed onto the edge. In shared notes, handwriting can no longer appear twice after opening. (#2315)
- If a note changed while FaNotes was adding something to it (a quick entry, a worksheet, a new heading, text from people you share it with) or converting it, the newer text or handwriting could be lost. Both now stay. Add-ons can no longer overwrite what you typed after they read the note. (#2327)
- Setting up FaNotes for the first time leads into the app again; the setup page no longer comes back. (#2326)
- Kanti+: leave a note that cannot be saved, once its work is in a recovery copy (#2325)
- If you typed something, or inserted a note or undid that, just as FaNotes saved in the background, and then quit straight away, that last change could be lost. It is now kept. (#2321)
- On Android, handwriting no longer ends up on another PDF that a sync put in its place, and unfinished work is found after a crash. (#2311)
- Editing an event on the tablet no longer overwrites what another device changed in it while the editor was open. A sync at the moment of saving no longer costs events or tasks, and a note still loading while you open another folder no longer appears there. (#2319)
- Writing is safer: closing the app with the pen on the page keeps the stroke under it, a pen that rests on the page keeps writing afterwards, a short hang no longer turns handwriting into a straight line, a hand that touches the page beside a resting pen costs no ink, strokes made while switching notes are kept, and a line held straight stays in its place while an inserted note is undone or redone. (#2269)
- If you closed a tab and quickly opened another note, FaNotes could jump to the neighbouring note, and what you typed went in there. The note you opened now stays. (#2320)
- A task list, calendar or note that you delete on another device no longer comes back by itself. The Tasks page and the calendar also show at once what another program changed in their file. (#2316)
- A note you share while the pen is still out now reaches the other person right away. (#2318)
- On Android, the last versions of a deleted note are kept when another note gets its name, and can be opened as a new note. (#2312)
- The top bar keeps the same buttons in the same place on every screen. Menus, the calendar, tasks and settings also show everything in a narrow window, and a few leftover German words are translated. (#2313)
- Kanti+: Delete my Kanti+ data leaves nothing of the school on the phone (#2314)
- When another device gives an open note's name to a new note, what you were typing or drawing stays in your old note, kept as a copy beside it. (#2282)
- Changing how an event repeats now asks before saving whether the whole series should change, instead of dropping the new rule. Settings and the command palette open above the writing mode, error messages say in plain words what went wrong, Enter ends a list, and in a narrow window the sidebar makes room for the page. (#2280)
- Kanti+: an edit stays with the school and the account it was made in (#2298)
- Deleting a note no longer deletes its earlier text versions: they stay under "Versions without a note", and cleaning up never removes the newest version of a note. (#2306)
- Writing with a pen: when your hand touches the screen, the rest of the stroke is no longer lost, and the hand leaves no marks beside a resting pen. A quick tap on a button right after moving or turning the ruler with your fingers now counts. (#2310)
- On Android, notes that are renamed, moved or deleted during a sync no longer come back under their old name, and an older note that takes a known name is no longer mixed with the one that was there. (#2308)
- Handwriting on a PDF page no longer moves down when the sidebar or the window changes its width twice in quick succession. (#2309)
- New stories, subject books and OneNote pages are saved as .fanote notes too. FaNotes asks before it turns a picture or Office file into a PDF note, tells you when your default folder is missing, and shows under Settings how much space version history and helper files use. (#2258)
- Text, highlights and handwriting added while a note is being renamed, moved or put in the trash now stay with that note, and no extra file appears under the old name. (#2307)
- On Android, new tasks and events no longer disappear from view after the old list was deleted or renamed. (#2297)
- If you put another note under the name of an old one, FaNotes now always keeps the two apart when syncing, even when the other note is the older one. A note that was converted on two devices stays one note. A task list or calendar that you delete while it is being synced now stays deleted. (#2293)
- Search and Quick Open find the right note first. The exact title leads, conflict copies come last, a long note no longer fills the results, the first search after a start answers sooner, and commands are found by their name in the chosen language. (#2279)
- What you save at the very moment a shared note or a resolved conflict is written is no longer overwritten. A note is no longer mixed with another one that got its name on another device: yours is kept beside it as a copy. (#2303)
- Words you type right after renaming or moving an open note are no longer lost on a slow computer, and the heading of a new note now always takes the new name. (#2302)
- After a crash or power cut, notes open again with the pen or keyboard as you last left them. (#2301)
- The study time counts every note of a large vault and no longer counts a note that was only left open. (#2281)
- When you delete or rename your task list or calendar and add something new, the new entry now joins your existing list instead of ending up in a conflict copy, and entries another device added in the meantime are kept. (#2292)
- Kanti+: a recovery copy says which note it was (#2300)
- When you draw on the same page on two devices and the page grows on one of them, both drawings now end up in one note. (#2299)
- Escape closes the open pen panel first, wide pages open at the start of the lines, PDF zoom is kept, large recognised circles are round, and handwriting is read in the background only on mains power. (#2278)
- Settings have fewer doubles, the Snow theme draws no stray lines, and the tablet app uses the same words as the computer. (#2294)
- FaNotes starts with less work, because it no longer unpacks every note to find its tags. Writing in notes with a large PDF needs far less memory and no longer makes the app pause, and the note file in your folder is updated sooner after saving. A change from another device that arrives while a note is being saved is no longer lost, and a task list or calendar from another device now shows at once on the page you have open. Programs you connect through the MCP server now also see notes in linked folders, and the MCP command from the settings works with the AppImage. FaNotes no longer becomes the default program for web pages, keeps the program you chose for .fanote files, says when API keys cannot be encrypted on your computer, and sends no diagnostics before you have answered the notice. (#2255)
- One click in the sidebar shows a note in a preview tab, which the next one replaces; editing, double-clicking or pinning keeps it. A new note takes its first line as title and name, and every note remembers for itself whether you write with pen or keyboard. A note you drag while files arrive is always the one you grabbed. (#2273)
- On the tablet, ticking a task no longer loses text under folded headings, and typed text, marks and pictures always stay in the note they were made for. (#2286)
- On touch screens, a quick swipe no longer picks up a note or folder when the app is busy for a moment, and holding a finger to pick one up works reliably. (#2296)
- When you rename, move or delete a note and create a new one with the same name, sync now keeps the two apart, and a short new note is uploaded right away. The old text no longer comes back into the new note, and changes made to the old note on another device are kept as a separate copy. (#2275)
- On the tablet, restoring a recovery copy of a PDF note puts your handwriting on its own pages, even if the note was renamed or moved in the meantime, and never on the pages of another note. (#2288)
- On Android, the sync and an open note no longer write over each other, and an unsaved edit never ends up in another note of the same name. (#2283)
- Kanti+: a disconnected school sign-in stays gone (#2290)
- Handwriting and text can no longer end up in the note you open next, and they follow a note that is renamed or moved meanwhile. (#2287)
- Your own names of notes, folders and tags are never translated any more. English, French and Italian no longer show German text, dates look the same everywhere, and the window title shows the note you have open. On a touch screen, a tap on selected text closes the Cut/Copy menu and it stays closed. (#2268)
- Syncing and converting notes on Android no longer stops because a file was moved or deleted at the same moment. (#2277)
- Ending a share now always works, even while someone is writing in the shared note, and an ended share no longer comes back after a server restart. (#2284)
- After a note was renamed, moved or deleted, its old handwriting and side pages no longer come back on Android, and a new note under the old name stays the new note. A text box opened right after a note was opened stays open. (#2276)
- Drawing for the first time in a note on two devices no longer makes a conflict copy. Notes deleted offline and conflict copies you resolved stay deleted, earlier versions stay with a note you rename or move, and sync starts again on its own when the tablet could not open the sign-in at first. A PDF called "Kalender" or "Hausaufgaben" no longer hides your calendar or your tasks. (#2266)
- Sync no longer drops waiting files or deletions, and accounts without a password stay safe when the keyring is locked. If the keyring opens late, sync starts by itself. A note you cut down stays short. The app shows how many notes are waiting and tells you when a note has two versions. An old task list or calendar file beside the new one is merged into it. A PDF named like the calendar or the task list no longer blocks it. (#2263)
- The Tasks page, the calendar and other pages no longer close by themselves shortly after the app starts. (#2274)
- Kanti+ web: repeating events like the app and the desktop, and open tabs pick up a new version (#2272)
- Kanti+: scanned pages are drawn in the website's PDF viewer (#2271)
- Kanti+ web: read and write .fanote archives (#2250)
- Handwriting in a .fanote file you received on its own is now shown on the desktop, even when it was stored only inside the file. (#2270)
- If the drive with your vault is unplugged or the folder is moved, FaNotes no longer creates an empty vault in its place. Your text is kept, FaNotes asks before closing, and it saves as soon as the vault is back. (#2267)
- Kanti+: an edit of a task or event no longer undoes what another device changed (#2248)
- The task list and the calendar keep your own text around the list, and details of newer versions, when an older FaNotes on another device saves at the same time. (#2261)
- None (server maintenance). (#2265)
- Kanti+: a form saves only what was changed in it (#2264)
- On Linux, FaNotes now notices within seconds when an open note is changed or deleted by another program, also after you have edited it. If a window hangs, text typed into a locked note is kept too. If the vault folder is suddenly missing, FaNotes no longer creates it again and asks before closing. (#2262)
- Dragging a note into a folder in the sidebar puts it into the folder under the pointer. The list no longer moves while you drag. (#2259)
- Kanti+: fixed pdf.js, upload limit that fits the server, patched dev tools (#2260)
- Switching between notes is quick again when the sidebar shows many notes. (#2247)
- Tasks and calendar events added or changed on two devices at the same time are now combined instead of ending up in a conflict copy. Deleted tasks no longer come back from another device. (#2256)
- A note clicked twice while it was still loading now opens. Emoji and dictated text are kept while a note is briefly locked, and so is a pen stroke when the note's file disappears while you draw. Add-ons can write ink into notes that have none yet, and into notes from older versions. (#2232)
- When two devices draw into the same new note, both drawings now end up in one note. A stroke erased or moved on one device no longer comes back after the page was saved on another. A short note edited on one computer while another only refreshed its preview no longer turns into a conflict file. (#2251)
- Switching quickly between scanned PDFs no longer leaves the pages white. (#2254)
- When a share ends, your unsent changes now stay on your device. Live editing catches up reliably after a bad connection. New under Settings → Account & sync → Sync options: see deleted notes in the cloud and delete them permanently to free space (needs the updated server). (#2245)
- Kanti+ web: no entry twice, no half list, no lost text (#2257)
- The version history now shows every kept version of a note, also after renaming or moving it, and versions of deleted notes. Each one can be opened as a new note with its handwriting, pictures and PDF. (#2246)
- Tasks and calendar entries added on two devices are now combined instead of ending in a conflict copy. An open Tasks page or calendar no longer overwrites what another device added, deleted tasks stay deleted, and a damaged list can be restored with one click. (#2240)
- Handwriting stays smooth while the app saves. On pages with many strokes, curves no longer turn into straight pieces, and opening and saving such notes no longer makes the app pause. (#2243)
- On Linux, "Reset app data" in the AppImage opens FaNotes again. Opening FaNotes while an update is being installed no longer undoes the update. From the update after this one, the window appears about 8 seconds sooner. (#2242)
- Kanti+ web: say it when the own data cannot be opened or loaded (#2244)
- Live editing of shared notes is safer. Someone who may only read a note can no longer slip changes into a running session, and the server no longer loses a change when several devices open the note at the same moment. (#2241)
- Kanti+ web: never write a .md beside a .fanote task list or calendar (#2239)
- Kanti+ web: a save in Hausaufgaben.md or Kalender.md loses nothing (#2238)
- On tablets, the library copy of a large handwritten note is brought up to date again once enough memory is free. (#2237)
- Kanti+ now lists unsaved work that was kept on your phone, so you can open it as a new note or delete it. (#2236)
- Typing no longer loses letters when the app saves at the same moment on a busy computer. If a note has to be paused, what you type is kept and added afterwards. (#2234)
- Work the tablet could not save into its note can now be opened again as a new note ("Sicherungskopien" in the command palette). (#2231)
- Kanti+ no longer creates an unnecessary conflict copy when a picture position cannot be saved after a section edit. (#2235)
- Handwriting from older versions that the tablet showed as an empty page is visible again and is kept when you go on writing. (#2221)
- Disconnecting a school while offline now reaches the server later, and an older action no longer undoes a newer one. If you never disconnect your school, nothing changes for you. (#2227)
- Shortcuts and typing on a hardware keyboard work on the tablet right after a note is opened. (#2233)
- A changed mark is now announced as a changed grade, not as a new one, and grades that an earlier version listed as "removed" and "new" after a change of mark are one grade again. (#2228)
- Unsaved work in Kanti+ is now kept in a separate recovery copy for each time a note is opened, including text boxes. (#2230)
- Strokes drawn upwards on the tablet no longer break off near the top of a PDF or a long note. (#2229)
- Kanti+: A stroke you are still drawing is saved when you leave the note, and writing at the page edge no longer loses parts of a stroke. (#2225)
- Kanti+: Handwriting on a worksheet or picture stays where you wrote it, also near the edge of the page. Strokes near the top of long notes are no longer cut off. (#2224)
- Kanti+: old grades no longer show as removed when a new semester starts, and a changed mark now shows as a change. (#2223)
- A note whose handwriting cannot be loaded on the tablet now opens to read, says why and offers to load it again, instead of taking strokes that were never saved. A note that cannot be saved no longer keeps you from opening another one. (#2222)
- An older version of a note shared with another person can be restored without the handwriting appearing twice. Everyone then sees that version, and it can be undone. Without a connection it is refused. (#2209)
- Inserting a note no longer loses handwriting in older notes, and undone insertions no longer come back with the next stroke. (#2216)
- After an inserted note is undone, redo brings back your last stroke or word and no longer the inserted note. (#2212)
- Handwriting, text and text boxes added on the tablet while a note is still opening no longer disappear from the page or end up in a "Konflikt" copy. (#2219)
- A new note that opens while you are already in another one no longer stops that note from syncing. (#2220)
- Deleting, renaming, moving or duplicating a note on the tablet can no longer hit another note of the same name when the list was out of date. (#2215)
- Opening, renaming, moving or deleting a note just while Kanti+ converts it to the new file format no longer leaves a "Konflikt" copy. (#2211)
- On the tablet, Ctrl+Z and Ctrl+Y on a keyboard now also undo and redo handwriting. (#2214)
- On the tablet, leftover files of an older version no longer make the same copy of a note again and again, and old links open the right note. (#2213)
- Kanti+ now also saves while you write or type without a pause, so a crash loses seconds of work instead of the whole stretch. (#2210)

## 2026.12.2-beta.5

- Handwriting that arrives from an older version while the note is open is no longer lost. (#2208)
- A converted note that looked empty shows all its handwriting again after the update, together with what was written since. (#2207)
- Handwriting in a note with a lot of text no longer appears twice when somebody joins by an edit link. (#2204)
- On the tablet, writing up to the edge of a worksheet or picture no longer moves or enlarges the print under your handwriting. (#2206)
- Tablet: in split view, typed text stays visible when you go back to the pen. (#2202)
- Opening a note just while it is converted to the new format no longer splits it into conflict copies. (#2198)
- After updating, notes shared with a person that contain almost only handwriting keep syncing instead of pausing. A shared note opens from the sidebar as the note itself, not as its conflict copy. (#2201)
- After moving or renaming a note, FaNotes no longer lists it at its old place as well if the app was closed unexpectedly right afterwards, and handwriting can no longer get lost in such an entry. (#2197)
- On the computer, folding a handwriting section keeps the ink in its place. (#2196)
- A live link now always shows your latest handwriting, on large pages too. If an update cannot be sent, FaNotes tries again by itself and the list of shares says so. (#2195)
- On the computer, handwriting from the tablet stays in its place on a page with a PDF or picture. (#2187)
- Handwriting in a note shared with another person is no longer there twice after the app is started again. (#2189)
- A big handwritten note no longer gets its strokes twice when saving is slow. (#2194)
- On the tablet, notes are now also saved while you write, type or hatch without a pause: after about ten seconds at the latest. (#2192)
- On the tablet, Back cancels renaming instead of saving half a name, the search bar in a note is no longer hidden behind the title, and Back or Escape first closes an open colour, figure or "More" panel. (#2193)
- After inserting recognised handwriting as text, the ink no longer comes back over the text after a restart. Undo now takes the inserted text out, brings the ink back and continues through your earlier strokes. (#2185)
- Notes in the new format that you shared with a person in an earlier version now reach them. If FaNotes cannot be sure which note you meant, it asks you first and names the note. If you undo the conversion to the new format, the note now tells you that its share is paused and how to go on. (#2182)
- On the tablet, a worksheet or picture you put into a note stays under your handwriting when you open the note again. (#2184)
- Tablet: if reading handwriting for the search crashes twice on a device, FaNotes pauses it and starts normally. You can turn it on again in the settings. (#2181)
- On the tablet, the pen no longer writes through open panels, a new text box is visible right away, search takes your typing even when a text box is open, searching in a note no longer overwrites its text, and renaming in the file list works again. (#2186)
- Fixed: handwriting or text from another device could get lost in an open note when it arrived at the very moment FaNotes was saving that note, or not show up until the next edit. (#2166)
- Formulas in text boxes now keep their value in PDF and Word exports. Fractions, roots, integrals and sums no longer come out scrambled. (#2183)
- Kanti+: changed and deleted grades are kept in the FaNotes account. (#2162)
- Clicking a search result from a deleted note no longer replaces the handwriting of the note that is open, and converted notes stay findable. (#2180)
- Links to notes now hold much more handwriting, up to 20,000 strokes per note. (#2179)
- On the tablet, text boxes are edited and shown like the note itself, with tables, lists and formulas, and can be moved and widened with handles. The PDF export now contains them. (#2168)
- Live links, shared folders and shares with a person now send only the note you shared. If FaNotes is not sure that it is still the same note, nothing is sent, the last version stays online and Settings → Sharing says why. "Update again" there takes a live link up again without a new address. Edits made offline go out as soon as the connection is back. A few old links do not continue by themselves after their note was converted. (#2149)
- Text another person saved while you were joining a shared note is no longer overwritten, and leaving right after an edit no longer creates a needless conflict copy. (#2172)
- Android: a shared folder that was replaced by another one while you had unsaved changes no longer publishes the notes of the new folder. (#2177)
- Search now finds handwritten words and the text in text boxes in all notes, on desktop and tablet. FaNotes reads them on your device while you are idle; the tablet downloads its reading model (57 MB) over Wi-Fi when needed. On desktop, text boxes are part of every export (PDF, Word, LaTeX, Markdown, folder ZIP) and read-only in shared notes you may only read. (#2167)
- A note or folder shared with another person now stays with the vault it was shared from. Opening another vault with a note or folder of the same name no longer shares, replaces or deletes anything there. If FaNotes is not sure which vault an existing share belongs to, the share is paused and you can continue it in Settings → Account & Sync → Shares. (#2174)
- On the tablet, undoing the conversion of notes no longer gives up a note's new file while part of its backup cannot be read. The note stays as it is and can be undone later. Newer side pages and edits stay too. (#2171)
- Tablet: replacing handwriting with text is safe and one undo takes it back; crossed-out words are left out and can be added with a tap; the card says when a drawing could not be read; GlyphenWerk learns your handwriting from lines you write. (#2169)
- Text you type while a shared note is still connecting is no longer lost. (#2159)
- Android: a shared folder that was replaced by another one no longer publishes a note that only shares a date with yours, undoing a conversion no longer doubles notes after an interruption, and a link that stands still can be let through again after you have seen what it would show. (#2161)
- Android: when notes are converted to the new format, handwriting stays with its PDF, also when you wrote it while the conversion was interrupted. (#2123)
- Restoring on the tablet now keeps a note in the trash until all its files have really arrived. (#2165)
- Kanti+: choosing an app icon no longer crashes the app. (#2163)
- On the tablet you can now insert another note into the open one, with its text, handwriting and pictures, and undo it in one step. (#2135)
- Trashed notes now leave the file list at once, and restoring on the tablet no longer risks splitting or mixing notes. (#2118)
- Android: live links no longer publish a different note or folder that took over the shared name, and undoing a conversion brings back every note of the same name. (#2151)
- A note whose name Windows cannot store (for example with ? or :) is now still listed under Settings → Sync after a restart. It stays on your other devices; rename it there to get it here. (#2158)
- A failed or undone "Insert a note" no longer deletes a picture that another note may still show. In a .fanote, undo also takes the inserted picture out of the file, unless it was marked up elsewhere in the meantime. (#2148)
- Notes you only look at are no longer saved as changed. Before, a note without a paper style of its own got the default one after a few seconds of reading, which caused needless uploads and could cause conflict copies. (#2157)
- Converting notes to the new format no longer loses track of PDF side pages when a network drive goes away in the middle. Handwriting on a PDF that is not there yet waits for its PDF instead of going into the text note of the same name. An old file that was locked during the conversion no longer produces more and more conflict copies. (#2143)
- Text boxes on a sheet are now edited like the note itself: tables, lists, tasks, formulas, headings, find and replace. (#2110)
- Notes keep the handwriting and PDF side pages that were made while they were being converted, also when a network drive goes away for a moment. "Convert back" names the folders that are missing and says how many notes were left out. (#2125)
- Links between notes, shared live links and lists keep working after notes are converted to the new format, and a live link never sends another note that has taken the old name. (#2127)
- Converting notes to .fanote no longer stalls for 30 seconds when a tab is opened or closed at the wrong moment. (#2142)
- On the computer, share links and their owner keys are now stored protected on your device. (#2138)
- Converting a page of handwriting now turns written sentences into text by itself, on tablet and computer. (#2134)
- GlyphenWerk learns your handwriting from one written line, and its conversion panel is easier to read. (#2131)
- Android: a chosen notes folder is recognised as the same one from the first moment. (#2129)
- On the computer, converting notes no longer separates handwriting from its PDF. (#2122)
- Converted notes can be shared as before, and finding a person to share with is easier. (#2103)
- On the computer, search finds the handwriting of typed notes in the new format too. (#2128)
- On the computer you can now insert another note into the open one. (#2120)
- Handwriting recognition is faster and makes fewer mistakes on real pages. (#2107)
- Android: in PDFs, exactly the word you select is marked; colours and single letters work. (#2116)
- On the computer, a power cut no longer blanks parts of an open note. (#2114)
- PDF marks look like a highlighter, and a narrowed PDF starts at the top. (#2115)
- Notes in the old format that turn up in your folder are taken over into the new format. (#2095)
- Android: a power cut no longer blanks parts of an open note in the new format. (#2112)
- On the computer, notes and PDFs can be opened in windows of their own. (#2111)
- A server can keep a folder of notes in sync without the app. (#2098)
- In PDF notes you can mark exactly the selected characters, in a colour. (#2097)
- Android: fixed a fault that stopped PDF text, spell check and tasks on some devices. (#2108)
- Pictures of a converted note are only tidied up once the note itself is safely synced. (#2104)
- The Daily Note has been removed. (#2100)
- Android: marks in PDF notes are exact and coloured, the same as on the computer. (#2099)
- FaNotes stays usable while a big page of handwriting is converted; you see the progress and can cancel. (#2101)
- Deleted notes no longer reappear in the trash after a restart, and arranging the toolbar is smooth and exact. (#2096)
- Android: a text box changed on two devices is merged part by part. (#2093)
- Sync now tells a full server apart from a full account. (#2091)
- Big handwritten pages are grouped into lines much faster. (#2089)

## 2026.12.2-beta.4

- test: stop the tablet's 60 s timer polluting the phone's download count (#2086)
- Fit the Mehr popover and the folder context menu (#2085)
- CI checks: condition-based waits in touch/sync-refusals/export flow, stale checks updated, two cheap checks wired in (#2084)
- famd: any line naming the token above the payload is damaged; Android v1 page past the cap saves as v2 (#2079)
- Viewer text boxes follow folded sections, web add-on ink append, health version from GitHub (#2077)
- Desktop: list Tab renumbering and fences, escaped managed comments, MCP nth-weekday reader (#2081)
- Check: line-grouping timing takes the best of three on a page that fits the strokes (#2083)
- sync: AutoMerge keeps both edits of one text box changed in different parts (#2080)
- Android: pictures follow section-edit undo, wrapped text-box height, split switch survives a conflict copy (#2082)
- Kanti+ text files: a closed file is always handed back to sync (#2078)
- Kanti+ server: keep blank-Thema grades; ignore grade uploads older than the server's read (#2076)
- famd: only a real payload header cuts a note (desktop + Android parity) (#2070)
- Android: forward HTML tag inserts, guard live pen strokes from sync reload, settle write journal before first read (#2075)
- Fix OCR after thread-setting change; add-on panel submit sends latest values (#2073)
- Kanti+ sign-in: an app hand-off cannot carry URI permission grants (#2074)
- Fix stuck conversion of vanished notes, edited legacy file removal, external path refresh, remote fetch guard (#2065)
- Kanti+: fix two grade-list crashes and a blurry PDF page (#2072)
- Kanti+: a second school's grade pushes use its own grade ledger (#2071)
- Kanti+: never write Schulnetz session ids to the log (#2068)
- Android: keep edits made while a note opens, and never overwrite a newer split file on swap (#2069)
- Keep stored exams after a failed read and after a second 401 (#2067)
- Make shared-file PUT and DELETE crash-consistent, and serve downloads under the share lock (#2066)
- French and Italian translation fixes (Mistral review, verified) (#2064)
- Kanti+ onboarding: choose the school (AKSA, BMZ, TBZ or other) (#2063)
- Kanti+ editor: a note that fails to open does not block its sync (#2062)
- Commute detail: live delay at the first and last stop too (#2061)
- Kanti+: a note could fail to open after #2058; UI guard test dates (#2060)
- Kanti+: text boxes move and fold with their section (#2058)
- Text boxes on a handwriting sheet move and fold with their section (#2055)
- Kanti+: section controls shrink with a short header instead of piling up (#2057)
- Kanti+: the secrets test key works in debug builds only (#2056)
- Kanti+: harden the saved TAM password (origin-bound capture, deletion tests) (#2054)
- Kanti+: keep the TAM password on the phone and sign in again by itself (#2053)

## 2026.12.2-beta.3

- Sections keep the same width on every window, display scale and zoom (#2050)
- Kanti+: handwriting sections like the desktop (#2052)
- Android no longer drops section titles, widths and subsections when a note grows or a section changes, draws narrowed sections like the desktop, and can insert a section from the More menu. (#2051)
- Rotate handle and compass: "Snap while turning" setting, default 1° (#2049)
- Kanti+: the phone reads Schulnetz itself at most every 6 hours while the server's copy is fresh (#2048)

## 2026.12.2-beta.2

- Opening and updating a large handwritten note from another device no longer freezes the app for half a second per change. (#2045)
- The compass is now a dial: a faint band shows the whole circle, degree ticks sit on its rim, arcs snap to 15/45/90 degrees and show their angle, and writing inside the circle is no longer blocked. (#2046)
- Kanti+ TAM: a second school reads again (its cookie jar is looked up on the main thread) (#2047)

## 2026.12.2-beta.1

- Text you type while another device changes the same note is no longer lost: both edits are merged, and the note stays editable. (#2043)
- A live-shared note whose changes could not be saved at closing no longer gets the restored text twice at the next start. (#2042)
- Writing near the left or right edge of the sheet at a low zoom no longer bends or breaks the stroke when the sheet grows; the sheet stays where it is under the pen. (#2044)
- The Fill tool now reaches every corner under the border, and the Laser pointer is smoother, glows, keeps what you drew until you pause, and comes in four colours. (#2036)
- The compass now snaps its needle to ink points and crossings, takes distances between two points as radius, draws a whole circle with one tap and arcs exactly where the pen touches. (#2039)
- Long sessions: a closed handwriting page no longer stays in memory, and big pages save a smaller undo history. (#2038)
- The lasso rotate handle has detents at 0, 45, 90 and so on, whole-degree steps, a live angle readout, a typed angle and arrow keys; the selection bar keeps one size at every zoom; scaling keeps the opposite corner in place and the pen width follows. (#2040)
- Held straight lines snap to horizontal/vertical up to about 9 degrees and sit exactly where the pen touched; holding the pen at the end of any stroke now tidies it into straight lines and smooth curves; handwriting improvement has a new level "Stark". (#2037)
- On Arch Linux with Hyprland, FaNotes now starts natively on Wayland when no pen is detected (sharp at any scale, fits half and quarter tiles) and returns to X11 by itself if that fails; Settings > Anzeigesystem lets you choose. (#2035)
- Short hints like "nothing to undo" now vanish after a second, the sidebar no longer moves by itself, and pen widths start at 1. (#2033)
- Markdown files (.md, .markdown) can now be opened with FaNotes from the file manager and are edited where they are, without copying them into the vault. (#2032)
- Kanti+: TAM intranet works, two schools in one view, promotion by school (#2034)
- Kanti+: far fewer wake-ups in the background, and a push shows its notice first (#2031)

## 2026.12.1

- Neues Notizformat .fanote: eine Datei pro Notiz, automatisch umgewandelt, mit Backup und Rückgängig
- Werkzeugleisten anpassen, auch pro Ordner, mit passenden Profilen für Schulfächer
- PDF in eine bestehende Notiz einfügen, Formularfelder in PDFs ausfüllen, HTML-Dateien öffnen
- Neues Lasso: drehen, spiegeln und mit acht Griffen skalieren, auch Figuren aus der Bibliothek
- Neue Werkzeuge Füllen und Mittelpunkt, Konstruktionsebenen, klareres Lineal und Geodreieck
- Formatieren wie in Word, neuer Tabellen-Editor auf Desktop und Android
- Bessere Handschrifterkennung bei Zeilen, Wortabständen und Formeln
- Sync: weniger Konfliktkopien, Handschrift nach wenigen Sekunden auf den anderen Geräten, Dateien bis 1 GB, 15 GB pro Konto
- Ein Dialog für Backups und frühere Versionen
- FaNotes gibt es jetzt auch auf Französisch und Italienisch
- Kanti+: neue Gestaltung, Planer mit richtigen Uhrzeiten, Hochladen im Hintergrund
- Schnelleres Öffnen von Notizen mit Handschrift und sehr viele Fehlerkorrekturen

## 2026.12.1-beta.11

- One command finishes a beta, and the update e2e plans itself (#2020)
- Sync: judge, merge and pack notes in a worker, each version once (#2015)
- Desktop: the app can always be closed when a note cannot be saved, and nothing is lost (#2014)
- Actions cache: delete entries nothing will read again (#2022)
- Server: the updater sees a new release within 2.5 minutes instead of up to 15 (#2018)
- Release checks run by themselves on every push to main (#2017)
- Sync: an added file reaches the laptop within seconds (#2012)
- Shares: the owner sees a decline within seconds and can share again (#2011)
- Kanti+ Wunschnotenrechner: one clear answer instead of "nötig" and "halbe Note" (#2016)
- Kanti+: added files go up at once and in the background, rows show the engine's per-file status (#2013)
- Kotlin sync: is this file on the server yet, and one refused file no longer blocks the rest (#2009)
- Schulnetz phone: one school-year request, Termine from the timetable, unreleased grades (*) (#2010)
- Diagnostics: tell errors apart, explain sync conflicts, no test runs, no sleep; hung D-Bus services no longer block the start (#2008)
- Settings, Konto & Sync: short overview with sub-pages instead of one long page (#2006)
- Kanti+ web: appointments over several days appear on each of their days (#2007)
- Schulnetz server: one request for the school year, Termine from the timetable, unreleased grades (*) (#2005)
- Kanti+ sheets: a quick fling no longer closes the sheet (#2003)
- Schulnetz: read Agenda types the user hid (switch on for the scan, back off), never report them as cancelled (#1999)
- Schulnetz sync: every loginto mode, fewer and paced reads, no table preference writes, parsers vs real markup (#1992)
- Kanti+ document search: no follow-up run after a sign-out (#2002)
- Kanti+ Lesen: pinch and the zoom buttons zoom the handwriting too (#1996)
- Kanti+: preview account dummy / dummy opens the demo (#2001)
- Kanti+: an exam in a lesson's place is not free time (#2000)
- Kanti+ Planer: a compact header, the schedule starts much higher (#1993)
- Kanti+ widgets: never-late minute ticks, commute widget refreshes itself and never goes silent (#1991)
- Writing mode: the same pages at open, whatever loads first (#1998)
- Writing mode: typing benchmark for a 600-page novel, faster keystrokes and Enter (#1997)
- CI test health: form-field and section-picture flakes, stale sync-stop count, two checks wired in, Vite watcher, Gradle cache (#1995)
- Developer reference for the note file format (fanotes.fasrv.ch/developers/fanote-format/) (#1994)
- Kanti+ predictive back: the card follows the finger, cancel and commit settle cleanly (#1990)
- Kanti+ Planer Woche: a real time axis instead of start-time columns (#1989)
- Kanti+ week view: a real time axis instead of one row per start time (#1988)
- Sections: the height bar can be dragged up to shrink a body (#1987)
- Word-like editor CI: fix the ink anchor check hanging after its last line (#1986)
- Never lose a keystroke typed during a note switch (#1983)
- Kanti+ Promi-Alter: photos load again (#1985)
- Kanti+ Mensa: show the whole vegi menu everywhere (#1984)
- CI: shard the slowest desktop and web checks, cancel superseded PR runs (#1981)
- Android CI: core tests once per pull request, parallel Gradle with build cache (#1980)
- CI flakes: format GET once per pass, per-page ink check, no apt for browsers, free debug ports (#1982)

## 2026.12.1-beta.10

- Fix HTML file hunt findings (#1954 follow-up) (#1974)
- Viewer: placed pictures follow folded sections like the desktop unfold (#1973)
- Pre-beta.10: large files beyond 200 arrive, SAF staging sweep, honest Schulnetz read errors, capture masking, refresh cap (#1979)
- Sync: keep the sync state across sign-out, so a re-sign-in to the same account makes no conflicts (#1976)
- Serialise openSchoolNote so a double click makes one folder and one note (#1975)
- Android: placed pictures follow ink sections (fold, unfold, insert) (#1977)
- Fix PDF form fields: invalidate stale cache, match old typed boxes by overlap (#1972)
- Fix five pre-beta.10 findings (login blank card, school today, editAgo, Mensa break, IdP chain) (#1978)
- Recognition: do not attach far-away marks to a text line (#1971)
- Keep task lesson and unknown task fields (Kanti+, kanti-web, homework API) (#1969)
- What's new 2026.12.1: lasso rotation, figure resize, recognition, HTML, form fields (#1970)
- Kanti+ integration (desktop): shared subject folders, exam revision notes, honest sync status, catch-up summary (#1961)
- Sync: a tracked note cut down over a tombstone stays unsynced, never a synced base (#1968)
- Kanti+ redesign 4/4: Noten, Fach, Absenzen, Mensa and Pendeln (#1967)
- Kanti+ redesign 3/4: Notizen and Schule (#1966)
- Kanti+ redesign 2/4: Planer Tag and Woche (#1965)
- Kanti+ redesign 1/4: shared kit and Heute (#1964)
- Handwriting recognition: eval harness + line tracking, word gaps, formula lines, personal vocabulary (#1959)
- Sync: stream large downloads into SAF folders; keep the part until written (#1963)
- Pictures on the sheet follow handwriting sections (#1949)
- Sync: stop polling after a 401, one .fanote state request per cycle, no endless 409 uploads (#1960)
- Rotate the lasso selection (handle, ±90° buttons, Ctrl+R) (#1955)
- Desktop: open HTML files in a safe read-only view, "Als Notiz übernehmen" (#1954)
- Formularfelder: find cells of open tables, dotted grids and ballot boxes (#1953)
- Kanti+: the Schulnetz sign-in never ends on a dead white page; log every step (#1962)
- Keep fast pen strokes on the compass circle (desktop and Android) (#1952)
- Sync: large files no longer block or loop; notes sync first (#1957)
- Kanti+: pull-to-refresh via a server read, honest last check, faster sign-in alert, no duplicate snapshot (#1958)
- Server: anonymized shapes of Schulnetz pages that broke a read (#1956)
- Server: pull-to-refresh reads on the server, heal asks while signed out, failed reads no longer look fresh (#1948)
- Paint recognized marker figures with clean mitred corners (#1951)
- Resize library figures with the lasso grips. (#1950)
- Kanti+: faster start, widget tick off the main thread, lighter pushes, 4 MB smaller APK (#1947)

## 2026.12.1-beta.9

- Desktop: renaming to a name with a dot works, "Link einfügen" is translated (#1945)
- Conflict lock: no hang in hidden windows, correct Ctrl+S message, quit waits for a resolution (#1946)
- Ink audit fixes: gentle short-axis grips, passive sheet wheel, AI placement guards (#1933, #1911, #1935) (#1940)
- Held-note-typing check: trace keypress and contenteditable changes on a lost key (#1944)
- Fix moving/copying ink past the page edge flattening it (#1942)
- Fix course grade rounding at exact x.25/x.75 ties (#1943)
- Desktop: Lernzeit no longer traps the note, Kanti+ opens on Heute, honest .fanote import summary, note renames keep a text extension (#1938)
- Table widget: outside edits keep the caret and never drop typed text (#1939)
- Conflicts: save an open note first instead of refusing it as unsaved (#1934)
- Kanti+ calendar check: timetable in next week, so it passes on any weekday (#1941)
- Android: erase repaints whole symbols, Shift+Enter in a backward cell selection, rectangle select in Mehr (#1937)
- Kanti web: stop pushes to paired browsers after a password change (#1936)
- Sync: fewer conflict copies (ink pages, lists, the same note in other bytes, line endings) (#1932)
- Konstruieren: the AI constructs geometry as ink at true centimetres (#1935)
- Ink lasso: every scale grip keeps the proportions by default (#1933)
- Desktop: Kanti+ tab in the ribbon after Kalender (#1929)
- Pendeln widget: trip to take first, slim medium bar, grouped both ways
- Kanti+: document index builds itself in the background, cheaply
- Widgets: hero card redesign with live countdowns, timeline, route switch
- AI menu no longer overlaps other menus (#1925)
- Mensa: refresh on its own (retry after failure, missing day, pull, timer)
- Kanti+: stay "connected" after a restart and during a short server outage
- Sync conflicts: resolve in the background, one after another (#1918)
- Desktop: one Import button for many file types incl. Office (#1922)
- Formularfelder: review fixes (urgent queue, links, stale host, rotation, cache key) (#1926)
- Table editor: line breaks, cell ranges, exact undo caret, wrapping columns (#1924)
- Android: grid editor for Markdown tables (cell overlay + toolbar) (#1923)
- Android: pen bar follows the desktop ink toolbar (order, palette, width presets) (#1921)
- Android ink: stop dropping every tile per stroke/erase frame; repaint only the erased box (#1920)
- Android: momentum (fling) scrolling for finger pan on the ink page (#1919)
- Desktop AI: Anthropic requests no longer send temperature (#1917)
- PDF notes: Formularfelder (detect writing places, hover ghost, click to type) (#1916)
- Desktop: less scroll blocking from pen-binding wheel listener; GPU blocklist opt-out (#1911)
- Lasso drag: ignore other pointers, end the drag when the selection goes away (#1915)
- Skip the paper caret lock on updates that cannot move the caret (#1914)
- Desktop: skip the directory fsync attempt on Windows saves (#1913)
- Pen buttons: Settings list shows and edits the binding the 3D configurator shows (#1912)
- Server: refuse a snapshot upload the server cannot read back (#1896)
- Kanti+ web: a password change also stops grade pushes to the browser it signed out (#1886)
- Ink: a stroke drawn while a page is still loading survives a note switch (#1909)
- Office PDF: a failed conversion never deletes another note's archive (#1877)
- Fix: learned pen/tablet key triggers with the plus key are dropped by the sanitizer (#1890)
- Kanti+ web: a hidden grade no longer shows its mark in its id or in the history's grade id (#1891)
- Fanote: fix conversion removing worksheets a legacy note still shows (#1894)
- Sync: a second file whose name differs only in Unicode form is reported, not silently skipped (#1905)
- Sync tests: a download that does not match its metadata is never written (#1893)
- Server: Kanti+ rate limits key clients by /64 and trust forwarded addresses only from the local proxy (#1888)
- Sync: upgrade older password hashing after sign-in (#1903)
- Sync: only the shrink guard restores the server copy; a refused blank restore keeps the local note pending (#1908)
- Fix: OneNote re-import duplicates pages whose title contains ".." (#1889)
- Android: a stroke drawn just before the app goes to the background is on disk (#1906)
- Ink: fix an erased page coming back after a section move (#1895)
- Sync: an edit in a tab opened before a pull never overwrites the pulled version (#1902)
- Android sync: report a second file whose name differs only in Unicode form (#1910)
- Fix: conflict diff marks whole long notes as changed (#1880)
- Fanote conversion: an archive edited during a retried conversion is kept (#1904)
- Android .fanote conversion: a worksheet another note still shows is kept (#1907)
- Kanti+: keep the TAM calendar link's credential out of the diagnostic log (#1898)
- Sync: fix a deleted note coming back when the delete lands between pull and reconcile (#1897)
- OneNote import: a failed page never deletes an existing note (#1892)
- Kanti+ web: a browser the app paired with a FaNotes account ends with that account's password change (#1901)
- Kanti+: the commute widget no longer shows trips that already left (#1899)
- Android: fix "Ersetzen" in the conversion card deleting the wrong strokes (#1900)
- Kanti+: fix log redaction leaving Authorization header credentials (#1887)
- Fix: targeted folder rescan drops linked-folder locations from the live tree (#1882)
- Android: fix go-to-line offsets and outdent on CRLF notes (#1884)
- Fix: custom CSS filter treats an escaped slash before a star as a comment start (#1883)
- Fix: math solver reads superscript digits as exponents (#1881)
- Ink: a slow page load can no longer be overwritten by new strokes (#1878)
- Server: fix owner share byte budget bypass by parallel uploads (#1885)
- Android: fix matching-bracket jump from a caret before a closing bracket (#1879)
- Point canvas: switching the grid keeps the drawing (#1876)
- styles.css: remove 162 declarations that a later rule of the same selector overrides (#1847)
- Editor: keep focus and keys when the next note's editor mounts (#1842)
- Android: an offline profile check no longer turns the public profile off (#1875)
- recognition.ts split: six modules under src/lib/recognition/, pure move (#1846)

## 2026.12.1-beta.8

- MCP calendar recurrence, PDF history pruning, edit kept during a .fanote pack (#1862)
- Ten desktop library fixes: add-on removal, Qwen text, shares, toolbar saves (#1867)
- Desktop: study annotations merge with remote changes, clearer backup and version errors, safer Office, LM Studio and update paths (#1868)
- Calendar: keep ordinal BYDAY (2MO, -1FR) on import, move whole weekday lists with a series (#1854)
- Desktop library fixes: long paragraphs never truncated, stale journal comments, DOCX drop-cap sections (#1869)
- Ink board: keep every pen press made while a heavy page restores (#1848)
- Calendar check: pin the renderer clock so it no longer depends on the time of day (#1874)
- Android logic fixes: backup restore, secrets, stats and history no longer lose data (#1872)
- Sync: deleted ink sections stay deleted, safer keep-the-copy, device-key retry, editor names survive offline (#1857)
- Android test: the conflict copy check no longer picks the history snapshot as the copy (#1873)
- Android core: dictionary restart, AI UTF-8, OneNote listing, UTC ICS, story merge CAS and low fixes (#1866)
- Android: safer highlight delete, AI preview and backup restore, text box limit, English chrome text (#1865)
- English, French and Italian users no longer see German on 17 Android screens (#1870)
- Server and Kanti+ web: failed pushes are offered again, translated profile and backup errors, stop picker spinner, request worker merge retry (#1871)
- Editor: no lost autosave after bulk upgrade, picture removal keeps your blank lines, scribble spares neighbour lines, full-length note diff (#1852)
- Android: a second note link from the same note no longer crashes the app (#1858)
- Fix split-pane ink overwrite, web vault PDF loss, add-on append races, viewer paragraph order (#1861)
- Components: scrubbed work-request logs, no raw remote strokes, fewer stale writes (#1863)
- Ink board: undo after reopen, section titles reliably saved, locked layers respected, PDF double rotate (#1855)
- Lib low-severity fixes: long selections, $ in text boxes, live seed retry, cleared live box, joinRuns, replace-all backup, journal, comment resolve, empty live share (#1864)
- Server and Kanti+ web: no lost data on read errors, escaped notes, distinct hidden-grade ids (#1860)
- Keep vault exclusions, safer cross-device moves, drive-letter folders and a stricter, explained custom CSS filter (#1850)
- Android: section insert keeps ink in place, crossing strokes survive collapse, English toasts, bounded log trim (#1856)
- Sync: KDF floor equals the server minimum (300k) so the legacy account keeps working (#1849)
- Keep a first pen stroke while a note's saved ink is read; ink checks name the guard that dropped a press (#1853)
- Kanti+: keep text after conflict reload and failed close, wait for boot in doc index, catch TAM sign-in errors (#1859)
- CI runs seven unwired checks; Kanti+ poller recovers from a stale lock (#1851)
- Handwriting learning reads .fanote notes; save a stroke committed after onPause at once (#1810)
- Ink board: remote strokes that arrive during an export are applied after its restore (#1836)
- Ink board: merge tap-session and stamp copies, stale width, export input guard (stacked on #1829) (#1833)
- Android: an ink-only edit survives resolving a conflict of the open note (#1844)
- check-ink-stroke: follow the slice paint through paintStrokes() (#1822)
- check-qol-ink: update stale source guards (fails on main) (#1826)
- check-workspace-design: the check was stale, the CSS is right (#1831)
- Android: remove unused code (verified by grep over android/) (#1809)
- Save handwriting pages past 250,000 points; say so when a page cannot be saved (#1845)
- Start without a vault: concurrent first calls share one vault preparation (#1839)
- Sync: refuse a server that lowers an account's PBKDF2 iterations (#1843)
- Ink board: pending dot kept on close, autosave max wait, listener and rAF cleanups (#1829)
- Old components: homework undo queue, share list refetch, margin transcript, flashcard keys (#1791)
- Worksheet import into a note the user switched away from no longer loses its unsaved text (#1835)
- Graphics contrast: measure the card the app really paints, lift heatmap level 1 on sepia (#1830)
- Old-code review (sync) 2: live share keys, conflict-copy CAS, exists() via stat, state-save errors (#1827)
- Remove dead exports in overlayInteract/paperCaretScroll/noteCanvas (#1799)
- Electron main.cjs: tree walks extracted, cross-device move fix, OCR limits helper (#1816)
- Legacy recog round 2: PDF OCR retry, example saving, ink recognizer dedupe (#1812)
- Keep a pen stroke drawn while a heavy note restores (#1841)
- switch-sections: wait for the live note before the edit step (#1840)
- Legacy core review 1: drag auto-scroll stuck, bulk upgrade overwrite race, dead CSS (#1824)
- Android legacy review round 1: data-loss fixes, minSdk 29 crash, drag-drop bounds, page leak (#1808)
- Kanti+ app: duplicate grade notices, crashing list keys, sign-in reason, atomic secrets (#1806)
- Kanti+ server: atomic stores, charset and entity decoding, allow-list hardening, poller lock fixes (#1805)
- Electron old-code pass D: custom CSS escapes, i18n state, preload characterization (#1790)
- Old lib code review: security and correctness fixes (css sanitizer, addons, math checker, glide, famd) (#1792)
- Shipped Rust old-code pass: panic-free CTC loss and fusion, bounded raster inputs, ort frame fixes, decoder rule helper (#1821)
- PDF viewer: turn only the note the user turned; destroy a PDF that lost its viewer (#1838)
- Legacy core review 2: lazy chunk failures in the editor, stale CSS declarations (#1828)
- Commute both ways: fr/it strings, cancellation in place, e2e and CI fixes
- PDF viewer: keep a typed password with the note it was typed for (#1832)
- lib: stack-safe scribble bounds, note diff with repeated lines (#1802)
- Calendar/ICS review: VALARM leak, export UNTIL/EXDATE types, last-instance skip (#1793)
- Recognition old code pass 3: spreads, handwritingDb write queue, recognition pins (#1817)
- Ink hunt 2: locked layer refuses ink, recolour keeps construction colours, mixed-selection and thin-pen checks (#1777)
- Old-code review (sync): CAS for removals and restores, share merge speed, kept-folder case (#1825)
- SettingsModal: a finished model download or share publish no longer undoes a setting changed meanwhile (#1813)
- Electron old-code pass B: famd header detection, note history serialisation, OneNote import hardening (#1788)
- Ink board: capped undo helper and pure stroke helpers with checks (#1823)
- Companion test: wait for the hidden WebView load instead of a single looper idle (#1819)
- Commute: "Both ways" mode, the next connections in both directions (default for new routes)
- Home Mensa card shows all dishes in full; Sport leaves the overall average
- Timing checks: scale to runner speed, wait for real signals, count work (#1815)
- famd: strip the sidecar from the last line-start brace candidate (parity with desktop #1792) (#1820)
- Android core: calendar recurrence/ICS parity, never-drop hidden ink, per-version syntax tables (#1818)
- Old lib review: data helpers (homework, ink samples, sections, add-on versions, outline, pdf painter) (#1795)
- Electron old-code pass C: delta apply safety, Hyprland scaling, AI stream hooks (#1789)
- core old-code pass 2: atomic note moves, ICS own-UID round trip, math guards, regex/quadratic cleanups (#1814)
- main.cjs: extract the LM Studio client (lm-studio.cjs), cap its response reads (#1781)
- Android core: parity, safe writes and performance fixes (old-code review, batch 1) (#1811)
- Recognition old code pass: shared personalized core, handwriting DB stale-load fix, ink profile race, spread overflow fixes (#1807)
- Web backup: keep local-only secrets on restore (homework API secret) (#1798)
- lib: pdf OCR identity, leaked pdf workers, add-on worker errors, misc fixes and dead code (#1797)
- Site: bounds (remote support, AI proxy, live shares), backup upload crash fix, shared body reader (#1782)
- Scroll position: a note scrolled with the wheel is remembered (images, ink, reopened tab) (#1796)
- Remove Rust crates and apps that ship in no build (Tauri shell, host, gpu, sync, ...) (#1786)
- Components: cancelled text-box drag restores, worksheet autosave failure is shown and retried, homework buckets follow midnight, calendar drag keeps the grabbed spot and DST wall time (#1804)
- Legacy electron review A: grok-build, qwen-vision, enhanced-math, handwriting worker fixes (#1784)
- Android sync: merge a note changed on two devices (parity with the desktop), apply a delete to a note only re-saved here (#1803)
- Build and release scripts: fail before writing, read every release page, drop a destructive dead script (#1801)
- UI round 2: uiFormat catalog strings, UI-locale dates, settings write race, school-year folders (#1776)
- addons: one worker per add-on, no start after stop (#1787)
- Public pages: fix share markdown hang on line separators, own-key catalogue lookups, stats/profile hardening, tests (#1800)
- Sync hunt 2: write CAS, session pack, deliberate clear, Android pull guard (#1774)
- Text hunt round 2: one heading parser, caret out of ink anchors, paste and table fixes, round-trip/IME/scroll checks (#1778)
- request-worker: only merge the PR on the request branch, pinned to the judged commit (#1783)
- Old code pass 2: ink pieces, line grouping, preview queue, trocr client (#1766)
- Electron main process, round 2: cross-device moves, atomic state files, worker cleanup, updater disk-full message (#1779)
- PDF hunt: keep ink on long PDF notes after reopen, protected PDF export and password feedback (#1773)
- UI bug hunt: fr/it strings, Kanti+ expiry, layers panel keyboard, last note, narrow toolbar (#1768)
- FileTree: per-vault folder memory, memoised rows; narrow-window dialogs (#1780)
- Kanti+: sign in again silently like the visible page does; repair the server's sign-in
- ocr-throttle check: end the first open when every page is stored, not only the last one (#1775)
- Rust: faster recognition decoder and raster, pedantic lints, rebuilt wasm (#1771)
- Sync hunt: merge text boxes/annotations per item; pull .fanote after working copies are packed (#1770)
- Text bug hunt: rich paste, paste into code, Tab on numbered lists (#1769)
- Ink hunt: locked/hidden layers vs select all and scribble erase; layer delete undo (#1767)
- PDF page organizer: focus trap, discard prompt, pure undo state (#1764)
- Electron main process: fix four old-code bugs (sidecar leaks, hidden folders, add-on list) (#1762)
- famd: read the payload of a CRLF note (#1761)
- Android: keep pen ink on detach, set damaged glyph library aside, UI-thread file IO (#1772)
- Android: write glyph library, sync state and sync secrets atomically (#1765)
- Site hardening: durable store writes, share upload leftovers, exact route prefixes (#1763)
- Dark app icon: Slate gradient background (#1760)
- Repair stale local checks, fix profile page asset route, deflake release-cache test (#1759)
- Make background text recognition of scanned PDFs gentle (#1758)
- Pen and tablet buttons: more actions, per-tablet profiles, learn mode, 3D configurator (#1757)
- Construction layers: several toggleable layers for construction strokes (#1756)
- Stop periodic main-process stalls while editing (write coalescing, sync-state GC, profile switch) (#1753)
- .fanote leftovers: new notes are born as .fanote, legacy files that arrive are converted in place (#1755)
- Editor: ink anchor never visible or splittable; no highlights in pen mode (#1754)
- PDF at 2x screens: pages stay on screen at 800 % zoom, flown-past pages unmount, zoomed pages paint a window (#1752)
- Tab snapshots: a note with handwriting returns as its last settled picture in the first frame (#1751)
- Faster ink note switches; fold arrows of sections work in keyboard mode, pen mode and touch (#1750)
- Site viewer: show the empty lines of text fields like the app (#1749)
- Text fields: stay in place while zooming; Markdown lists and empty lines (#1747)
- PDF: default zoom limit 800 %, sharp to 1600 %, render perf check (#1745)
- fanotes-site tests: /limits and the over-limit upload follow the 1 GiB per-file limit (#1748)
- Lasso stretch stays sharp: the drag bitmap is repainted at the target size (#1746)
- Raise the per-file sync limit to 1 GiB (#1744)

## 2026.12.1-beta.7

- Per-note caret and mode memory; open several .fanote files in separate tabs (#1741)
- CI: desktop flows job gets 45 minutes (#1743)
- Marker without seams, per-brush width memory, hairline pen widths, Marker in Mathe bar (#1740)
- Lasso drag of heavy selections stays smooth; sections and pictures stay put at the first stroke near an edge (#1742)
- Fix heap growth with uptime (App render scopes retained), add sync and render-churn stall checks (#1739)
- UI cleanup: one touch menu, no focus mode, narrower reset, calm indicators, no top-bar logo, dark app icon (#1733)
- Fix the site viewer under the production CSP (#1737)
- AI providers: persistent keys, draggable AI card, default/fallback order, subscription CLIs (#1736)
- Test: M4 session check polls for the packed note instead of a fixed 3 s race (#1738)
- Calendar: Kanti+ timetable, exams and change notifications (#1732)
- Rebuild the website note viewer for .fanote (#1735)
- Formatting bar: compact table row with hover size grid; one x²/x₂ control (#1729)
- Stop conflict copies from open/close: statistics are no edit; conflict view shows .fanote pages (#1734)
- Toolbar customizer: live preview of the bar and "Mehr" menu with drag and drop (#1731)
- Ruler capture band, compass construction colour and Konstruktionsmodus (#1730)
- Whats-new 2026.12.1: 3 pages, no AI (#1728)
- Whats-new card for 2026.12.1 (8 pages) and a 15 GiB default sync quota (#1727)
- Fanote: pack linked notes before convert-back/export, bounded session tick, rename-based publish (#1726)
- Desktop: importSubjectBook named the book with an undefined variable (ReferenceError) (#1725)
- Android: keep a running Kanti+ save alive, and never let SAF recovery write old bytes over a newer save (#1724)
- Sync: case-colliding names, share vault binding, share moves, stale-scan overwrites (#1723)
- AI actions: tuned prompts from a real eval, plus the eval harness (#1722)
- Add French and Italian UI translations (#1721)
- Show the new logo after an update (Linux launcher, Windows shell cache, Android roundIcon) (#1720)
- AI actions: open the menu inside the window when the note is scrolled
- android: the user's first tap wins over the start (tablet tab restore, Kanti+ first load) (#1718)
- android tablet test: make the open-note conversion test deterministic (#1717)

## 2026.12.1-beta.6

- Convert .fanote notes in linked folders where they live; repair beta.5 (#1715)
- Built-in subject toolbar profiles, applied automatically to subject folders (#1716)
- Fix the web end-to-end check and run it in CI (#1714)

## 2026.12.1-beta.5

- no-periodic-stalls (.fanote): a note drawn on while converting may stay legacy
- fanote: no window stall while a vault converts; archive-vault e2e variants
- Fix renderer TypeError on keydown events without a key (#1713)
- android .fanote tests: no 30 s busy wait in the open-note tests
- android .fanote conversion: never on the calling thread; leave notes open in an editor alone
- Backups: browse and restore backups and versions in one dialog (#1707)
- Windows emoji/symbol panel (Win+.): keep fields open when the window loses activation (#1711)
- Pin the .fanote flag off in legacy-format e2e fixtures
- Tablet pen bar: rare tools into Mehr (#1710)
- Turn the .fanote format on by default for beta.5
- check-text-field-toolbar: wait for the menu focus before filling the formula fields
- Kanti+ tests: set the .fanote flag explicitly
- Add fill and midpoint tools, marker replaces art studio, brighter colours, slower laser (#1701)
- Shared text field style: dictionary box and every unstyled field match the UI; stats names ellipsize (#1708)
- Clearer ruler and Geodreieck: readable print, accent edges, angle chip (#1706)
- android tablet tests: set the .fanote flag explicitly
- Formula x² and x₂ act on the selection when the fields are empty
- .fanote conversion: an app start never reconverts an undone account; limit test for both upload cases
- android cross-client test: convert the account before archives travel
- Sync engine: export CHUNKED_UPLOAD_CLIENT (checks compute the expected file limit from it)
- Updater: the install lock uses the manager's liveness check
- Chunked upload: this client chunks (CHUNKED_UPLOAD_CLIENT = true)
- Sync: a server's chunkedUpload raises the file limit only for a client that chunks
- check-sync-all-notes: no chunked upload advertised for the whole run
- Sync checks: advertise chunked uploads only where a case asks (main's server offers them now)
- Remove the PDF picture button; customizable note toolbars with per-folder profiles (#1698)
- Android: AI actions on the selection with reviewable diff, undo and custom actions (#1700)
- android tablet: fanote taken in stays legacy until the account is converted; no reconversion after an undo (desktop re-review)
- fanotes-site: chunked uploads for files above the proxy's request limit (#1689)
- Kanti+ fanote: no reconversion after an undo, held notes shown (desktop re-review)
- FANOTE_FORMAT: new-note policy, account-wide undo, revertedAt (review 2)
- FANOTE_FORMAT: one-request limit and deletes that wait for their archive (review 2)
- .fanote conversion: review 2 (B-new limit, new notes, account-wide undo)
- android fanote: archivesForNewNotes (desktop re-review 2)
- AI actions: act on the selection, reviewable streamed results, undo, custom actions (desktop) (#1691)
- android fanote: desktop re-review patterns (core)
- Sync: legacy deletes wait for their archive on the server; files must fit one request without chunked upload
- Updater: the install lock uses the manager's liveness check
- android tablet: task and calendar writes close and write the archive in one locked step (re-review M2)
- Make ViewModelStartupTest deterministic (#1705)
- Insert PDF pages into an existing note (desktop) (#1699)
- android sync: re-review fixes H2 and M1 (chunked uploads)
- AI providers: one interface, streaming, retry, precise errors, LM Studio LAN support (desktop + Android) (#1688)
- android fanote: re-review fixes H1 and M2 (core)
- Sync parity: leave the read-only GET /limits probe out of the compared requests
- Trim the desktop editor toolbar to the everyday tools (#1703)
- Shared-note presence per note, AI answers with document context, touch tap fix, arrow keys (#1695)
- Lasso: one Word-like selection with eight grips, mirroring and drag to move (#1697)
- fanote working copies: re-review fixes (N1, M1, M2, M5, L1, L2)
- Web archives: guard saveDrawing (N2), keep deleted/conflict holds and offer a text copy (M3), drop restored legacy shadows (M4)
- Chunked uploads: English for the new sync messages
- .fanote conversion: English for the new controller messages
- Sync log: English for the held .fanote changes
- Figures: add a dot grid to connect points and place them as ink (#1696)
- android sync: chunked (resumable) uploads, story kind, 413 refusals kept
- Chunked (resumable) sync uploads: resume from the stored state, checks in CI, doc 8.6
- Better shape recognition: rough shapes on max, tight axis snap, no snap on ruler (#1690)
- Kanti+ fanote: review 1 fixes in the app
- .fanote conversion: review 1 blockers 1/3/6/8 and the highs
- FANOTE_FORMAT: review 1 decisions (shares stay legacy, header from every capable build, client gate, conversion safety)
- android tablet fanote: review 1 fixes in the app
- android fanote: fixes of data-loss review 1 (core)
- .fanote sync: archive paths for delete/rename/move, header from every capable build, format gate, share guard
- fanote mount: no synchronous pictures/ listing on every resolve
- Inhalt anzeigen: extract into a private mkdtemp folder, not a fixed /tmp name
- Web app: read .fanote notes (read-only), send formats=fanote1
- fanote working copies: never wipe, truncate or orphan a working copy
- WIP chunked sync uploads (paused for the review fixes)
- Fix misleading updater 403 message (GitHub rate limit vs network filter) (#1687)
- Site catalogue: restore three translations that the stability check rejects
- FANOTE_FORMAT: the deployed server API, the Android proposals and the proxy limit
- fanote sync: a 413 (also a proxy's HTML page) holds the file back instead of retrying
- android sync: a 413 (also Cloudflare's HTML one) means "file too large", kept local, no retry loop
- tablet: skip .fanote shares until the tablet PR handles them (keeps the app compiling)
- i18n: sort the .fanote entries into canonical order
- fanote desktop: pack inside the per-path write queue the sync uses
- Kanti+: read and edit .fanote notes and tasks; conversion behind the flag
- tablet: open, edit and save .fanote notes; conversion behind the flag
- android core: .fanote phase 2 (working copies, streaming archives, conversion, sync)
- fanote desktop: sync hooks for archives, busy check by logical path
- fanote desktop: hooks for the conversion and the file association
- docs(fanote): desktop working copies, mount, preview policy, readers, feature flag
- fanote desktop: AI/MCP vault reads .fanote notes and never writes them
- fanote desktop: vault mount, preview, quit/suspend packing, search, app check
- Add English strings for the fanote session and store errors (i18n catalog check)
- fanote desktop: conversion to .fanote, backup, journal, convert back
- fanote desktop: sync engine (.fanote as one note, capability header, server limit, 426)
- fanote desktop: file association, double-click opens, Inhalt anzeigen
- fanote desktop: feature flag setting and the archive field of tree entries
- fanote desktop: format core for the main process, working copies, doc decisions

## 2026.12.1-beta.4

- Unify toolbar design across desktop, tablet and Kanti+ (#1672)
- Keep the English catalog in canonical order
- Polish tablet and phone settings
- Homework: keep and honour the desktop's deletedTasks tombstones on Android
- qol-night-settings check: read the changed count from its own element
- check-sync: the sync nginx body limit is 270m now
- Sync: merge .fanotes/ metadata instead of making conflict copies
- Drop the removed option counts from two settings source checks
- Leave the release-generated changelog to the release bot
- Polish the settings: accent tints, pills, shorter copy, accent buttons
- fanotes-site: allow 1200 migration steps per account and hour
- fanotes-site: .fanote migration gate, client capability records, 256 MiB files
- Sync statistics with the account: one stats file per device, summed everywhere
- Kanti+ web: settings polish, phone tab bar with More sheet, line nav icons
- Use an English OpenCode session title for AI answers (i18n catalog check)
- Add "Answer with AI" for selected text and handwriting
- check-pdf-pictures: hold at device scale factor 2 (small window)
- Export quality: Word-like formats, footnotes, title, math, LaTeX, ink text
- Update source checks for the search-driven tag filter
- Only treat #tag search as a filter when the tag is known
- fanote: keep JSON literals out of the i18n source scan
- Pictures on PDF notes: shown on their page, movable, in the export
- fanote format: design and core libraries
- Remove the tag chip strip from the sidebar; filter by typing #tag in the search
- Keep PDF note text boxes and ink visible after a picture is pasted
- Sync notes between the desktop, the tablet app and Kanti+ on one account
- Settings search finds "show formatting marks"
- Keep autocorrect undo on Backspace; split check accepts hidden heading marks
- Word-like inline formatting in the note editor

## 2026.12.1-beta.3

- Unified toolbars: markdown, ink, PDF and writing mode share one 36 px docked bar (28 px buttons, accent-tint active state, 1 px dividers); the ink pen size is a chip with a slider popover and rare tools moved into the "…" menu
- Android build: more Gradle heap and metaspace
- Android QA: ink, PDF, image, memory and editor fixes (A-15..A-83 subset)
- Android PDF notes: first-page trace marker, bench limits, docs
- WIP: Android PDF notes render pages on demand off the main thread
- Android: remove the foreground-service permissions WorkManager merges in
- Android QA: back navigation, WorkManager sync, reminders, legal links, secrets
- Public share live check runs in strict owner-key mode
- Make the privacy and account-deletion settings row searchable
- Keep the 4 GiB sync quota for established accounts
- Share owner keys: keyless shares stay writable by default during the rollout
- check-paper-square: read the square size variable from src/lib/appTheme.ts
- Android: keep sync state on 401, local IO errors, safer share, picker and lifecycle
- Make the generated service worker work without registration and timers
- Restore letter-holdout-report.json touched by a local check run
- Fix CI for renderer QA PR: revert tab roles, update source assertions
- Server QA security fixes: share owner keys, bounded relays, quotas, linear merge
- Move the desktop UI check entries away from the other QA branches' lines
- Move the file-handling check and picker state away from the D-1 branch's lines
- Android: keep edits safe across start, sync, split and undo (QA round)
- Book pop-out alone, quiet PDF viewing, safer reset (QA D-5, D-6, D-32, D-40, D-41)
- bughunt-1 check: the zoom accelerator pin now reads shell-accelerators.cjs
- Sync data safety: offline linked folders, recoverable remote deletes, account switch hold
- i18n entries for the new update messages; keep the AppRun script out of the German scan
- Desktop file handling fixes from the QA round (D-11, D-31, D-33, D-35..D-39, D-52)
- Drafting keys stay out of text boxes and inputs on the board
- Desktop shell: Qwen PATH lookup, process-group kill for Office engines, text import encodings, asar test files, Windows delta doc (D-48, D-54, D-55, D-56)
- Desktop shell: small-screen window minimum, offline update message, fuses, AppRun hints (D-8, D-9, D-10, D-12, D-47, D-49)
- QA i18n/a11y round: protect user names, search lowercasing, Android reminders and settings search
- Updater: GitHub fallback for an empty or stale feed, proxy-aware retry, safer Linux install helper (D-13, D-14, D-15, D-16, D-17)
- Server QA fixes: shutdown, optional backup, school limits, profile squat, privacy flows
- Fix renderer QA findings D-23..D-27, D-42..D-46, E-31..E-34, E-46
- Never write the vault path as null; find a lost vault again (QA D-1)
- Fix reload accelerators, AltGr split shortcut, Office external-link guard, diagnostics re-enable (D-2, D-3, D-4, D-7, D-28)
- Add parallel shift and edge-through-two-points to the ruler and Geodreieck
- Keep the shown basis per note while the app runs
- Privacy page: Google Play build has no updater; no cloud backup
- One shown basis per open; marks wait for the opened note's page box
- CI: skip lintVital in the pull request build of the Android app
- Opening stays read-only: the sheet basis lives in memory until an edit
- Add Google Play store assets for FaNotes
- CI: retry the Android app build on Maven rate limits, cache it from main
- Android: stop the sync service when its dataSync time runs out
- Android: keep secrets and sync state out of backups
- Android: github and play flavors, App Bundle on every release
- New FaNotes logo: a handwritten f with a highlighter crossbar
- Open lag check: scroll with the wheel, longer click timeout under throttle
- Site: public FaNotes privacy policy and account deletion pages (German and English)
- Text box toolbar check: a legacy box may gain a sheet basis on open
- Camera checks: a remembered PDF fit is fitted again
- Ink open check: a sheet basis added on open is not a move
- Update feed: keep the /latest Stable behind a full page of prereleases
- Stable marks on long notes: link sheet basis, settle repaint, fit camera
- check-pwa-sw: cover reload and no-cache requests without network
- i18n: English text for the update-server release list errors
- Read PDF text sidecars 8 at a time after an exclusion change
- Updater: read the release list from our server, GitHub API only as fallback
- Web app: reload without network opens the app again
- Keep the Office PDF link when the document or the PDF is renamed
- Text boxes on desktop side pages: never shown, never changed, kept byte for byte
- Kanti+: write on PDF notes, highlighter and widths, text boxes shown and editable
- Core: PDF ink editing setup, text box geometry and editor, save payload patch
- Ink tiles: prefetch ring only within the budget; preview test installs its strings
- Tablet renderers read stroke points by index
- Kanti+ PDF reader: lazy page sizes, bitmap pool, zoom buckets, prefetch
- Kanti+ ink view: committed ink in background-rendered tiles
- Ink core: stroke grid index, stroke key and undo/redo delta for renderers
- check-pdf-ink-width: wait for the app's own save, and prove opening writes nothing
- famd: refuse to write an editing payload whose ink is a stroke-less shell
- Kanti+ and tablet: large heap, draw and cull strokes from their arrays
- Ink: renderer helpers and tile bounds read the point arrays; per-stroke cap
- Big notes: read famd bytes into the model, save copies unchanged strokes
- Ink model: points in primitive arrays, grows without rewriting, undo as changes
- PDF ink layout: one shared case for what the desktop writes
- Desktop: PDF handwriting stays on its page at any window and content width
- Web: a note's handwriting can no longer be orphaned by a reload
- Open lag check: compare in sheet units; page watcher measures without flushSync
- Show PDF ink and text boxes where they were written on every client
- Note links set before the note's links are read merge with the stored list
- Core tests: 2 GB test heap so the famd size-cap tests do not run out of memory
- Open lag check: compare the long note's ink after one repaint
- Keep handwriting, text boxes and note links in place when a note opens under lag
- Text file editor: per-owner busy paths
- Notes cannot corrupt: cap, lossless round trip, durable writes, no lost updates
- Companion: Markdown formatting bar and editing for text files, pictures and Office files

## 2026.12.1-beta.2

- Android QA: ink, PDF, image, memory and editor fixes (A-15..A-83 subset)
- Android PDF notes: first-page trace marker, bench limits, docs
- WIP: Android PDF notes render pages on demand off the main thread
- Android: remove the foreground-service permissions WorkManager merges in
- Android QA: back navigation, WorkManager sync, reminders, legal links, secrets
- Public share live check runs in strict owner-key mode
- Make the privacy and account-deletion settings row searchable
- Keep the 4 GiB sync quota for established accounts
- Share owner keys: keyless shares stay writable by default during the rollout
- check-paper-square: read the square size variable from src/lib/appTheme.ts
- Android: keep sync state on 401, local IO errors, safer share, picker and lifecycle
- Make the generated service worker work without registration and timers
- Restore letter-holdout-report.json touched by a local check run
- Fix CI for renderer QA PR: revert tab roles, update source assertions
- Server QA security fixes: share owner keys, bounded relays, quotas, linear merge
- Move the desktop UI check entries away from the other QA branches' lines
- Move the file-handling check and picker state away from the D-1 branch's lines
- Android: keep edits safe across start, sync, split and undo (QA round)
- Book pop-out alone, quiet PDF viewing, safer reset (QA D-5, D-6, D-32, D-40, D-41)
- bughunt-1 check: the zoom accelerator pin now reads shell-accelerators.cjs
- Sync data safety: offline linked folders, recoverable remote deletes, account switch hold
- i18n entries for the new update messages; keep the AppRun script out of the German scan
- Desktop file handling fixes from the QA round (D-11, D-31, D-33, D-35..D-39, D-52)
- Drafting keys stay out of text boxes and inputs on the board
- Desktop shell: Qwen PATH lookup, process-group kill for Office engines, text import encodings, asar test files, Windows delta doc (D-48, D-54, D-55, D-56)
- Desktop shell: small-screen window minimum, offline update message, fuses, AppRun hints (D-8, D-9, D-10, D-12, D-47, D-49)
- QA i18n/a11y round: protect user names, search lowercasing, Android reminders and settings search
- Updater: GitHub fallback for an empty or stale feed, proxy-aware retry, safer Linux install helper (D-13, D-14, D-15, D-16, D-17)
- Server QA fixes: shutdown, optional backup, school limits, profile squat, privacy flows
- Fix renderer QA findings D-23..D-27, D-42..D-46, E-31..E-34, E-46
- Never write the vault path as null; find a lost vault again (QA D-1)
- Fix reload accelerators, AltGr split shortcut, Office external-link guard, diagnostics re-enable (D-2, D-3, D-4, D-7, D-28)
- Add parallel shift and edge-through-two-points to the ruler and Geodreieck
- Keep the shown basis per note while the app runs
- Privacy page: Google Play build has no updater; no cloud backup
- One shown basis per open; marks wait for the opened note's page box
- CI: skip lintVital in the pull request build of the Android app
- Opening stays read-only: the sheet basis lives in memory until an edit
- Add Google Play store assets for FaNotes
- CI: retry the Android app build on Maven rate limits, cache it from main
- Android: stop the sync service when its dataSync time runs out
- Android: keep secrets and sync state out of backups
- Android: github and play flavors, App Bundle on every release
- New FaNotes logo: a handwritten f with a highlighter crossbar
- Open lag check: scroll with the wheel, longer click timeout under throttle
- Site: public FaNotes privacy policy and account deletion pages (German and English)
- Text box toolbar check: a legacy box may gain a sheet basis on open
- Camera checks: a remembered PDF fit is fitted again
- Ink open check: a sheet basis added on open is not a move
- Update feed: keep the /latest Stable behind a full page of prereleases
- Stable marks on long notes: link sheet basis, settle repaint, fit camera
- check-pwa-sw: cover reload and no-cache requests without network
- i18n: English text for the update-server release list errors
- Read PDF text sidecars 8 at a time after an exclusion change
- Updater: read the release list from our server, GitHub API only as fallback
- Web app: reload without network opens the app again
- Keep the Office PDF link when the document or the PDF is renamed
- Text boxes on desktop side pages: never shown, never changed, kept byte for byte
- Kanti+: write on PDF notes, highlighter and widths, text boxes shown and editable
- Core: PDF ink editing setup, text box geometry and editor, save payload patch
- Ink tiles: prefetch ring only within the budget; preview test installs its strings
- Tablet renderers read stroke points by index
- Kanti+ PDF reader: lazy page sizes, bitmap pool, zoom buckets, prefetch
- Kanti+ ink view: committed ink in background-rendered tiles
- Ink core: stroke grid index, stroke key and undo/redo delta for renderers
- check-pdf-ink-width: wait for the app's own save, and prove opening writes nothing
- famd: refuse to write an editing payload whose ink is a stroke-less shell
- Kanti+ and tablet: large heap, draw and cull strokes from their arrays
- Ink: renderer helpers and tile bounds read the point arrays; per-stroke cap
- Big notes: read famd bytes into the model, save copies unchanged strokes
- Ink model: points in primitive arrays, grows without rewriting, undo as changes
- PDF ink layout: one shared case for what the desktop writes
- Desktop: PDF handwriting stays on its page at any window and content width
- Web: a note's handwriting can no longer be orphaned by a reload
- Open lag check: compare in sheet units; page watcher measures without flushSync
- Show PDF ink and text boxes where they were written on every client
- Note links set before the note's links are read merge with the stored list
- Core tests: 2 GB test heap so the famd size-cap tests do not run out of memory
- Open lag check: compare the long note's ink after one repaint
- Keep handwriting, text boxes and note links in place when a note opens under lag
- Text file editor: per-owner busy paths
- Notes cannot corrupt: cap, lossless round trip, durable writes, no lost updates
- Companion: Markdown formatting bar and editing for text files, pictures and Office files

## 2026.12.1-beta.1

- Request worker: retry git fetch, force the post-merge checkout
- Open pictures as PDF notes so they can be written on
- Export the blank side pages of a PDF note
- Keep calendar and homework notes out of the tag search
- Add hyperlinks with page numbers to notes, text boxes and PDFs
- Make long and scanned PDFs lag less
- Do not select interface text when the pointer moves over it
- Move handwriting sections upward, in keyboard mode too
- Touch check: report the page state when no selection appears
- Touch check: frame the ink with a real loop
- Android: retry the note-decode memory test before failing
- Turn the ruler with two fingers
- Stretch a select-tool selection from all four corners

## 2026.11.7-beta.2

- Text box toolbar check: look only at the open menu
- Request worker: fix false 'verification failed' after merges
- Side pages check: run the pen-mode inserts after the exact position checks
- Split view check: answer the first-run screen until a note is open
- Check figures, graphs and pen-mode text boxes on a blank side page
- Let note links sit on blank side pages too
- Test that Android keeps the side-page flag of a text box
- Move text boxes onto the blank side pages of a PDF note
- Keep the PDF text layer painter independent of the mark painting
- Keep other PDF highlights steady while one is added or removed
- Stop a centred page jittering when panned sideways
- Fix Cut, Copy and Paste in the editor's touch selection menu
- Fix blurry, off-screen and unthemed PDF page thumbnails
- Ignore the source markers in the text box sub/superscript check
- Put the caret where a text box was clicked
- Open PDF notes up to 512 MB instead of failing above 96 MB

## 2026.11.7-beta.1

- Search: cached main-process index, lazy snippets, perf check (#1528)
- Wait for the note text in the oversized-handwriting reader test
- Fix shape recognition for hand-drawn circles and ellipses
- Android sync: account deletion, hung transfers, local-only folders, cut-off SAF writes (N1-AS1..AS5) (#1597)
- Organisation round 2: daily-note double click, tag index and pin hygiene, Inbox capture flush (#1611)
- Fix MCP exclusions: line parsing, NFC, stem companions, token hint (#1610)
- Read only the file's own sidecar when trashing a single PDF (N1-PF1) (#1607)
- Backups and Office link round: no truncated backups, safe restore, atomic server snapshots (#1603)
- Android QoL night 3: multi-select in the note list, slim PDF find bar (#1594)
- Fix live channel losing in-flight edits on close and presence after a lost init race (#1608)
- Require a desktop highlight in release cards and gate stable tags in release.yml. (#1606)
- Fix PDF Ctrl+Shift+F/H shortcuts and double undo with the calendar (#1609)
- Writing mode QoL round 2: scene switcher, comment navigation, keyboard binder moves, goals in the status line (#1604)
- Fix sync UI round 2: reset keeps privacy, big sidecars, offline resolve (#1600)
- Homework deletes stay deleted, review count by distinct cards, lifetime retention (#1602)
- Android: keep desktop famd keys, literal and per-line transcript fixes, PDF side pages follow the PDF (#1605)
- Editor round 2: literal find, pre fence, table columns, math autocorrect (#1596)
- Translate remaining German UI strings and make the i18n catalog check scan all sources (#1601)
- Fix Windows night findings: 8.3 alias match, uninstall sidecars, case-folded vault id, linked-folder links, COM external rels (#1599)
- Share viewer hunt: device id binding, poll cap hold, locked file PUT, watch timeout, payload hook (#1598)
- Server auth round: delete profiles with accounts, hide fault details, one reserved-name list, no orphan dir on upload race (#1593)
- PDF notes QoL: zoom menu, jump history, Space paging, answer-box Tab order (#1591)
- Fix handwriting transcript: replace re-read lines, per-line corrections, real positions (#1592)
- Fix tree round 2: stem-group guard, history and sidecars follow entries, partial undo retry (#1595)
- Calendar round 2: first occurrence detaches, reload on outside change, modal-safe keys, DST length (#1585)
- Fix desktop shell: closing active tab with split, vault-switch note, inspector after swap (#1589)
- Updater: never block an upgrade on GitHub's Latest flag, honest Windows failure marker, release gates (#1587)
- PDF side pages: keep ink of missing pages, never drop unsaved strokes on a failed flush (#1590)
- Sharing UX: copy feedback, running-link reuse, safer stop, share list (#1581)
- Settings polish: per-setting reset, changed markers, keyboard nav, deep links (#1588)
- Fix writing round 2: split comments, synced progress, crash-deleted scenes, restore orphans (#1580)
- Android: close tabs, find/replace and conflict resolution never lose text (#1586)
- Onboarding and empty states: empty folder/vault actions, search hints, calendar and palette empty hints (#1574)
- Export round 2: pin the dialog to its note, folder ZIP with pictures, pending edits and PDF notes (#1584)
- Sync: no device waits on a crashed write; timeouts, offline conflict resolution, rename proof, base cleanup (#1583)
- Android find bar: one slim 44 dp row, replace and hit list on demand (#1582)
- Keep long OCR pages whole on reuse; blank pages follow /Rotate (#1573)
- Pen 3b: icon-only lasso actions at the selection + lasso/undo/eraser fixes (#1577)
- Add-ons/diagnostics round 2: store-file permissions, storage cap, stale index, email scrub, keyed note ids (#1579)
- Calendar and tasks QoL: undo, keep-length start changes, editing, quick dates (#1568)
- Search round 2: keep PDF text sidecars of sync-excluded folders local, OS-search prune, PDF find companion reset (#1576)
- Android QoL night 2: tree sort, close all tabs, tab mouse buttons, tree type-ahead, slimmer find bar (#1578)
- Settings/themes: Hyprland panel contrast, search coverage, light sidebar-search hover (#1575)
- Reland #1554: writing-sync tombstones (comment text, binder removed map, Android StorySync, Rust story crate) (#1570)
- Export QoL: Ctrl+Shift+X, Enter to export, file name preview, safe file names, landscape pages, folder ZIP export (#1569)
- Fix study and error round 2: cloze spacing, term/plate stats, duplicate fronts, path leaks (#1567)
- Reland #1565: PDF reading-spot find check waits on conditions; find-match camera measured immediately (#1571)
- Android: forced opens save pending edits first; split pane worksheet attach and finger taps (#1572)
- Pen round 3: colour/width/lasso/eraser shortcuts and lasso selection fixes (#1566)
- Make the load-sensitive tests deterministic: sync engine, derived-work guard, doc-search budget (#1564)
- Fix Android input round 3: cancel clears all fingers, tablet undo via model, no swipe after pinch (#1563)
- Night client UI 1: device-key signup repeat password, resumable share join, presence cleanup (#1561)
- Show German, actionable startup and first-run errors; catch template-literal toasts in i18n check (#1560)
- Night flows 1: OS-search exclusions, PDF find reading spot, full page text in page-text-v1 (#1556)
- Study QoL: cards from selection, review polish, Wörterbuch settings (#1550)
- Free rooms finder: all-rooms occupancy endpoint, shared logic, Kanti+ and web UI
- Fix Office/OneNote import round 2: fonts, ink text overflow, flipped text, checkboxes, sections, numbering, connectors (#1558)
- Sync: end the 409 storm, settle each conflict once, merge clashes that are provably lossless (#1534)
- Add predictive back preview for in-app page navigation
- Night perf round 1: PDF regex find in a worker, one-time section resize floor, Hyprland watcher release, incremental system-search reload (#1555)
- Android: keep note edits with their own note across switches; re-arm sync after failed account delete (#1557)
- QoL night: PDF page organizer (duplicate, rotate, blank/lined/grid pages, undo) and Ctrl+G (#1538)
- Share: stop a half-made share, show every PDF page, fix lost live update (#1553)
- Organisation QoL: move-to dialog, Inbox quick capture, vault-wide tag chips (#1543)
- Fix shell findings: signed-out settings search, username trailing space, theme watcher race (#1536)
- Fix tree: stale scan mtime, multi-select context trash, folder rename expansion, focus (#1549)
- Fix PDF find: replace-all over all text boxes, regex replace in context, strict regex validation (#1537)
- Android QoL: long-press row actions, quick note, four-finger zoom reset (#1547)
- Fix release-cache stale retry, add-on proxy caching, GitHub failure cache, web trash message (#1539)
- Night visual round: shortcuts behind the what's-new card, share list overflow, PDF find bar wrap, settings rail rows (#1551)
- Keep note links across renderer reloads and explain links that cannot open (#1545)
- Fix add-on storage races and wipe-on-read-error (#1548)
- Remove test output committed by mistake; ignore .fanotes-build-cache (#1552)
- Writing mode: fix crash recovery, undone splits, comment deletes, scene breaks (#1546)
- Fix OS search sidecar sync, long names, folding and Word content controls (#1541)
- Fix keyboard handling: find-bar buttons, modal-safe global shortcuts, PDF sidebar keys (#1544)
- Calendar: correct ICS subset (exceptions, RRULE, TZID, UID round trip), strict homework API dates (#1540)
- Security round 1: keep search sidecars out of cloud folders, bind share identity to account id, align usernames (#1542)
- Share PDFs, handwriting pages and pictures live in link shares (#1535)
- Stop a running sync right after the file in flight on logout or sync off (#1531)
- PDF notes: same find bar as text notes (#1533)
- One account and sync settings page; one username per person (#1532)
- Let handwriting sections be made taller or shorter in keyboard mode (#1530)
- Add the "Desktop (Hyprland)" colour scheme (Linux) (#1521)
- Fix findings from the received logs (diagnostics, blocked read, release list, ink grow check) (#1529)
- Sort folders by recency in the most-recent tree order (#1524)
- Better spell checker and autocorrect (#1527)
- System search: find FaNotes notes from Windows Search, GNOME, KRunner and rofi (#1526)
- Compact settings sidebar: one line per page, no category headers (#1523)
- Close all notes button (tab bar, Ctrl+Shift+W, palette, tab menu) (#1520)
- Show the what's-new card only in packaged builds or with FANOTES_QA_VERSION (#1525)
- Remember the rotation a note was left in (#1522)

## 2026.11.6

- Gemeinsam live schreiben: geteilte Notizen per Link, Änderungen erscheinen sofort bei allen, mit Cursorn und Namen
- "In der Desktop-App bearbeiten" öffnet FaNotes direkt
- Word- und PowerPoint-Dateien öffnen sich als PDF-Notiz
- Suchen und Ersetzen bleibt beim Scrollen sichtbar und passt zum Design
- Tastenkürzel-Übersicht (Strg+/), Mehrfachauswahl, Angeheftet und Zuletzt geöffnet
- Gelöschte Notizen zurückholen, Stift-Tasten, zuletzt benutzte Farben
- Neues Tablet-Layout auf Android mit viel mehr Platz zum Schreiben
- "Was ist neu"-Karte nach Updates
- Viele Fehler behoben, unter anderem bei Sync, Kalender, Hausaufgaben, Suche und Add-ons

## 2026.11.6-beta.2

- Gemeinsam live schreiben: geteilte Notizen per Link, Änderungen erscheinen sofort bei allen, mit Cursorn und Namen
- "In der Desktop-App bearbeiten" öffnet FaNotes direkt
- Word- und PowerPoint-Dateien öffnen sich als PDF-Notiz
- Suchen und Ersetzen bleibt beim Scrollen sichtbar und passt zum Design
- Tastenkürzel-Übersicht (Strg+/), Mehrfachauswahl, Angeheftet und Zuletzt geöffnet
- Gelöschte Notizen zurückholen, Stift-Tasten, zuletzt benutzte Farben
- Neues Tablet-Layout auf Android mit viel mehr Platz zum Schreiben
- "Was ist neu"-Karte nach Updates
- Viele Fehler behoben, unter anderem bei Sync, Kalender, Hausaufgaben, Suche und Add-ons

## 2026.11.6-beta.1

- Kanti+: fix out-of-memory crashes on large handwriting notes (#1479)
- nginx (fanotes.fasrv.ch): repo matches the deployed config again (#1478)

## 2026.11.5

- Windows: Updates werden wieder zuverlässig installiert. FaNotes schliesst sich nicht mehr kurz nach dem Start, wenn der Update-Helfer nicht startet; ein fehlgeschlagenes Update wird nicht endlos wiederholt.
- Wichtig für Windows: Wer mit 2026.11.4 oder älter in der Neustart-Schleife steckt, installiert diese Version einmal manuell (FaNotes-Setup-2026.11.5-x64.exe).
- Rechtschreibung: Deutsch, Englisch und Französisch werden pro Notiz und pro Abschnitt automatisch erkannt, auch gemischt (z. B. Vokabellisten).
- Neues französisches Wörterbuch für Prüfung, Vorschläge und Autokorrektur.
- Autokorrektur ändert nur noch eindeutige Tippfehler; Wörter in Sprachen ohne Wörterbuch (z. B. Italienisch) bleiben unberührt.
- Kanti+: Notenverlauf und Trenddiagramm, Absenzen-Karte mit allen Namen, Agenda-Filter.

## 2026.11.4

- **Export.** Neuer Export-Dialog: Text-, Handschrift- und PDF-Notizen als PDF oder Word. Handschrift wird ein scharfes Vektor-PDF, PDF-Notizen behalten Handschrift und Markierungen.
- **Bilder.** Eingefügte Bilder liegen als Objekte auf dem Blatt: verschieben, Grösse ändern, ersetzen, entfernen mit Rückgängig. Keine grosse Leiste mehr über Bildern, PDFs und OneNote-Seiten.
- **Zoom.** Handschrift springt nach dem Zoomen nicht mehr an eine andere Stelle, und Zoomen in Notizen mit vielen Abschnitten ist flüssiger.
- **Zusammenarbeit.** Wer gerade mitschreibt, erscheint als kleine Kreise oben in der Tab-Leiste statt als Balken unten.
- **Textfelder.** Gleiche Formatierungsleiste wie Dokumente; sie bleiben nach Neustart und Sync an ihrem Platz und markieren beim Verschieben keinen Text mehr.
- **Tempo.** Notizen öffnen schnell ohne Flackern der Handschrift, keine periodischen Hänger mehr, der Speicher bleibt begrenzt.
- **Bedienung.** Weichere Übergänge bei Dateien, Menüs, Dialogen und Einstellungen.
- **Android.** Grosse Handschrift-Notizen kommen per Sync an; fehlende Handschrift wird nie als leere Notiz angezeigt.
- **Kanäle.** Geräte auf dem Beta-Kanal wechseln mit dieser Version einmalig auf Stable.

## 2026.11.4-beta.2

- Desktop: share presence as small avatars in the tab row instead of a bottom bar (#1463)
- Kanti+: zoomable read view, crash-safe PDF reader, all desktop file types (#1464)
- Desktop: vector PDF and Word export for handwriting notes, annotated PDF-note export (#1462)
- Note export dialog: real PDF and Word export for text notes (#1461)
- Desktop: handwriting stays on the paper while and after a zoom (#1460)

## 2026.11.4-beta.1

- Desktop: no freezes from the share poll; anonymous stall statistics (#1459)
- Desktop: no periodic freezes; memory stays bounded (#1458)
- Desktop: notes open fast with no handwriting flicker (#1457)
- Desktop: text boxes keep their place after restart and sync (#1456)
- Desktop: text boxes never select text while dragged and stay where you leave them (#1455)
- Desktop: smoother transitions for files, menus, dialogs and settings (#1453)
- Desktop: text boxes use the same formatting toolbar as documents (#1452)
- Site tests: pin the exam baseline test to its fixture date (#1454)
- Desktop: no squished or moving text when opening a handwriting note (#1450)
- Today: the nearest exam keeps a row in Up next when many tasks are due
- Redesign the Today page: one banner, hero with lesson strip, Up next, glance tiles
- Remind two days before the server's Schulnetz sign-in ends
- Android sync: large handwriting notes arrive; missing handwriting is never shown as an empty note
- Add whole-week Mensa page to the Kanti+ app
- Show absent teachers from the Schulnetz start page on Today

## 2026.11.3

- **Android-Tablet.** Neu gestaltete Oberfläche für Tablets: grössere Bedienflächen, Hoch- und Querformat, OLED-Theme, Stift-Werkzeugleiste mit Zeichenstudio, PDF-Textauswahl und Markierungen, Handschrift-Erkennung, Lernwerkzeuge und vollständige englische Oberfläche.
- **Android-Editor.** Lange Notizen öffnen und tippen ohne Hänger; Tabellen und Bilder erscheinen im Tastatur-Editor, Bilder auch mit Pfaden relativ zur Notiz.
- **Live-Zusammenarbeit.** Geteilte Notizen gemeinsam gleichzeitig bearbeiten, auch Handschrift; Teilen direkt an einen Benutzernamen, Konten ohne E-Mail.
- **Sync.** Uploads laufen parallel mit sichtbarem Fortschritt; eine Speicherung während eines Downloads und Konfliktkopien in geteilten Notizen gehen nicht mehr verloren; „Aus“ für Cloud-Sync bleibt nach einem Neustart aus.
- **Updates.** Notizen werden vor dem Neustart gespeichert, Updates installieren auf Wunsch beim Beenden, Downloads werden wiederholt, und Startoptionen (z. B. GPU- und Skalierungs-Flags) bleiben nach einem Update erhalten.
- **Zirkel.** Neu gestalteter Zirkel mit Nadel, Gelenk, Bleistiftschenkel und gut lesbarer Radiusanzeige.
- **Handschrift-Notizen.** Kein Flackern des Textes mehr, wenn direkt nach dem Zoomen gescrollt wird.
- **Tempo.** Schnellerer Start, flüssiges Tippen auch in sehr langen Notizen, grosse Einfügungen in Sekundenbruchteilen, weniger Speicher bei Texterkennung und Suche.
- **Editor.** Formatierung aus Word und Webseiten bleibt beim Einfügen erhalten, Überschriften bis H6, Windows-Zeilenenden bleiben erhalten, Ordner duplizieren, neue Notizen direkt benennen.
- **Windows.** Von Defender oder OneDrive gesperrte Dateien werden erneut versucht, ungültige Dateinamen sicher behandelt, Notepad-Dateien mit BOM korrekt gelesen.
- **Englisch.** Die englische Oberfläche zeigt keine halb übersetzten Sätze mehr, und eigene Ordner- und Notiznamen werden nie übersetzt.
- **Barrierefreiheit.** Dialoge sind per Tastatur bedienbar, alle Schaltflächen haben lesbare Namen, bessere Kontraste.
- **PDF.** Export eines PDFs speichert das PDF selbst, ein PDF im zweiten Teilbereich hat seine Werkzeugleiste, „Wiederholen“ bei fehlgeschlagener Texterkennung funktioniert.
- **Datenschutz.** Gesendete Diagnosedaten enthalten keine Dateipfade oder Notiznamen mehr.

## 2026.11.3-beta.9

- i18n: keep en.json sorted so pull requests stop conflicting on it
- ci(idle-wakeups): 6-minute watchdog, phase log and one retry instead of a silent 30-minute hang
- test(host): worksheet number check no longer trips on the save timestamp
- ci(android): cache Gradle, cancel superseded runs, run site tests in parallel
- i18n: drop duplicate "Live" key from merge
- Polish pass: shared tokens, theme-correct aliases, English strings, dialog consistency
- check-split-view: poll for pane texts instead of fixed pauses
- Fix split pane camera and workspace restore race; defer doc indexing; idle check diagnostics
- Live co-editing: several collaborators per note, live ink wire test
- Restore the split check to main's version
- Split check: do not depend on a timing-dependent remembered camera
- Add live co-editing for shared notes (text, ink, presence)
- Split check: give the last-open note and layout time to persist before and after the reload
- Split check: show the pane texts when the reload assertion fails
- Revert the scroller polling in the split fit (the cause was the shared remembered camera)
- Split panes ignore a remembered zoom-1 camera made for another pane width
- Split pane: fit the sheet even when the note's remembered camera is at zoom 1
- Split check: print paper view memory and sheet style when the fit assertion fails
- Split pane: wait for the lazy-loaded editor before fitting the sheet
- Use one OCR worker on low memory or battery
- Add live-board beautify check to ink-stable
- Make background OCR indexing cheaper and low priority
- Keep the OneNote layout on pages with ink.
- Sync: keep the Rust parity harness on the old request sequence
- Show the send-data notice only when the desktop bridge exists
- Remove the remote /mcp connector; keep the local MCP server
- Overhaul the OneNote import: normal notes, ink as .famd, page picker.
- Add accounts without e-mail or password and end-to-end encrypted shares to a username
- Scope remembered heading folds per vault
- Redo markdown tables as a Word-style editor
- Sync: upload every note, report failures, reconcile with the server
- Add optional handwriting beautifier (desktop)
- Send data on by default: crash reports, perf stats, one settings section
- Fix fullscreen black area, move folder fold button into search row, remember heading folds
- Pen marking menu by direction and support for non-Wacom pens
- Render ink in the website .famd viewer and drop the Grok-specific MCP connector parts

## 2026.11.3-beta.8

- Recover Alpha builds and reuse unchanged beta packages
- check-idle-wakeups: reload the page from inside, retry (CDP reload hangs on CI)
- Battery: stop idle caret blink and hidden work, add idle wakeup check
- Move OLED paper rules after the base paper rules
- Fix folders vanishing in linked folders, drops on closed folders, tree visuals
- Rename the fullscreen IPC channel so it is not treated as a vault mutation
- Unify the formatting toolbar, add sub/superscript, fullscreen and a hide-Markdown-keys setting
- Restore study time view, remove the Study tools (Lernwerkzeuge) UI instead
- Add OLED theme, rename AI access to MCP Server, redo settings layout
- Add stroke and area eraser modes; paint paper on PDF side pages
- Remove the study time view, add Geografie subject, rewrite README

## 2026.11.3-beta.7

- check-idle-wakeups: reload the page from inside, retry (CDP reload hangs on CI)
- Battery: stop idle caret blink and hidden work, add idle wakeup check
- Move OLED paper rules after the base paper rules
- Fix folders vanishing in linked folders, drops on closed folders, tree visuals
- Rename the fullscreen IPC channel so it is not treated as a vault mutation
- Unify the formatting toolbar, add sub/superscript, fullscreen and a hide-Markdown-keys setting
- Restore study time view, remove the Study tools (Lernwerkzeuge) UI instead
- Add OLED theme, rename AI access to MCP Server, redo settings layout
- Add stroke and area eraser modes; paint paper on PDF side pages
- Remove the study time view, add Geografie subject, rewrite README

## 2026.11.3-beta.6

- Fix worksheet ink page growing 27 px after the first write
- Install the root packages before the ink-stable build
- Side toolbar workflow: install the repo root dependencies too
- Keep the worksheet Entfernen needle and check it in pen mode
- Side toolbar: touch-safe check, wrap lasso actions, panels beside the rail, keyboard-toolbar check follows the class change
- Check erase, a sync pull and the worksheet overlay settle in check-ink-stable
- Two-finger fling under load; no layout read per preview frame
- Windows update helpers: hash with .NET and drop a leaked PowerShell 7 module path
- Fix the vertical editor toolbar: one scrolling rail, anchored popovers, layout check
- Desktop updater CI: allow the Chromium sandbox on the Ubuntu runner, show Electron's stderr on failure
- CI: download Electron so the side-pages desktop part runs
- Desktop: install updates in the background while FaNotes is closed
- Mark the side-pages command desktop-only in the Android parity test; CI root packages
- Keep handwriting where it was written
- CI: run the famd checks that pass on main in the side-pages workflow
- Add blank side pages beside PDF pages (desktop)
- Keep the pinch centre on the text when CodeMirror re-measures mid-gesture
- Smooth zoom and pan: anchored commits, owned pinch, pinch-true trackpad, fling
- Split view check: serve on a free port instead of Vite's default
- Split view: retry the fit zoom a few times while the pane sets up its own view
- Limit touch hit areas to listed controls and drop the touch-mode resizing
- Let check-viewport-raster accept the erase-patch reset before the raster call.
- Split view check: wait longer for the fitted second sheet on slow runners
- Keep the committed ink bitmaps of the last few heavy pages across note switches.
- Split view check: report the pane geometry when the text is clipped
- Split view: retry the fit zoom on slow machines and poll for it in the check
- Install the root dependencies in the touch workflow
- Split view CI: install the repository root dependencies too
- Make finger touch work across the desktop app
- Improve the split view: smooth divider, drop on an edge, fitted second sheet, PDF marks
- Fix check temp paths on Windows
- Fix new folders not showing in the tree
- Move the held ink bitmap on a grow under the pen instead of repainting.
- Point three stale ink checks at where the code now lives.
- Speed up startup: lazy recognition wasm, no trocr/pdf.js at startup, async hyprctl
- Cut layout reads and wasted work from the pen and scroll path
- Move the OCR word context index and the writing mode spelling onto the spell worker
- Make the host tests hermetic
- Security fixes in the Rust host and the Electron app
- Lint the Tauri shell's tests cleanly and run the Linux tests under Xvfb.
- Add a page-engine Rust workflow
- Add fanotes-gpu page engine foundation (W1-C)
- Pass the subject book script to eval by value (clippy).
- Bring the sync, index and story crates to main and add Rust CI.
- Fix the spelling workflow: install clippy and the root dependencies
- Move the spelling lexicon into a Rust wasm Web Worker
- Add fanotes-updater: Rust port of the desktop updater logic
- fanotes-input: native pen backends behind a PenSource trait
- Text boxes: use the note formatting toolbar plus size slider and custom colour
- Make two-finger pinch zoom smooth: slow pinches no longer lose their sub-threshold deltas
- Keep the sheet's ink extent when placing a text field or note link
- OCR: skip the sideways orientation pass on decisive pages, pause background OCR on low battery
- Android: beta polish (minSdk crashes, share into Writing mode, PDF mark undo, integration)
- Android: a new PDF mark past the 200 cap still saves
- Android: handwriting recognition, math solver and corrector from ink
- Android: PDF text selection and marks, Markdown text boxes, outline, share-in
- Android: rebuilt pen toolbar, Zeichenstudio, quick menu, laser, figures
- Skip onnxruntime-node's CUDA download in npm installs
- Android: study tools parity (crypto tools, key/map/plate editors, deck-wide flashcards)
- Android: conflict screen, note links and profile, document search index, system reminders
- Make the tablet app's pen ink, PDF opening and release build faster
- Keep the panel resize grab area off the note
- Android: tablet shell, window-size classes and touch layer (WP1)
- Keep the text box colour and size controls inside the top bar in the side toolbar and on narrow windows.

## 2026.11.3-beta.5

- Keep the current Vigenère cell visible in the square
- Add the Krypto-Werkzeug study block and editor
- Add pure logic and checks for the cryptology study tools
- Rebuild the snow theme as a canvas physics simulation
- Smoother, better looking handwriting frame and move tool
- Hide the note sheet until the remembered camera has landed
- Count tool switches and error toasts in the opt-in diagnostics

## 2026.11.3-beta.4

- Keep text boxes typed right before a browser tab closes
- Request worker: resolve merge conflicts, offline Android check, mark hand merges
- Add setting for a vertical or horizontal editor toolbar
- Remember pen or keyboard mode per document
- Add Wacom quick colour and tool menu (pan button + pen tip)
- Keep erasing while the Wacom eraser button is held
- Request worker: read CI via statusCheckRollup, never drop a failure report
- Keep a link sign-in flag that is not a flag.
- Keep a link school address that is not an allowed address.
- Keep a claimed pairing from replacing the new connection id.
- Keep a link device id that is not an id.
- Hide copied metadata from the changes feed.
- Keep a link mode that is not a mode.
- Leave a pairing code whose connections are not a list.
- Ignore a cleanup error after the sync response was sent.
- Keep a link sign-in that is not a sealed token.
- Leave a pairing code whose expiry is not a time.
- Keep a link sign-in time that is not a time.
- Work requests: optional auto-approve once CI is green
- Let the writer name a body recorded with copied metadata.
- Show text box colour and size controls in the top toolbar instead of floating next to the box.
- Let the eraser and undo take highlighter marks off a PDF.
- Keep a link revision that is not a count.
- Keep a commute pin day or empty departure list the sanitizer would change.
- Keep a snapshot parser version that is not a version.
- Render Markdown in note and PDF text boxes.
- Apply the theme to portaled popovers and dialogs and replace hard-coded colours with theme tokens.
- Remember the last text box font size for new text inserts.
- Keep a browser session whose expiry is not a time.
- Open notes and PDFs without a flicker.
- Keep a snapshot read time or balance that is not the known shape.
- Return a caught-up changes page without sorting every note.
- Let the request worker pick the model per request
- Reopen a book PDF at the exact spot inside the page where it was left.
- Restore a note when a short remnant hides the archive.
- Keep a snapshot week stamp that is not a time.
- Keep a commute walking time or delay limit the sanitizer would rewrite.
- Keep a commute pin arrival the sanitizer would clear.
- Keep a commute threshold, stop type, or notify flag the sanitizer would replace.
- Keep a commute weekday or schedule the sanitizer would replace.
- Read the mark when the cell also contains the point count.
- Do not publish a short remnant as a newer note.
- Keep a commute pin, via, or time the sanitizer would skip.
- Merge text boxes per box across web windows; save on hide; two-window and close checks
- Merge PDF text boxes box by box instead of replacing the whole list
- Do not drop or overwrite a note companion.
- Stop imported calendar series at UNTIL and COUNT.
- Keep sync bases for optional history and the handwriting model.
- Count handwriting in a collapsed subsection as ink.

## 2026.11.3-beta.3

- Keep a snapshot lesson that has no week.
- Leave start-page lines as text in a snapshot.
- Keep a snapshot row that is not a record.
- Read an ICS time with a numeric offset as that zone's clock.
- Keep a catalog entry that is not a class or room.
- Android: Fehler & Wünsche panel (work requests)
- Do not let an upload take a file slot it cannot fill.
- Reconcile open tabs on failed save and first keystroke; add Electron check
- Android copy fixes from review R18
- Wire Android stats cache and diagnostics tick into the app
- Keep a class week that is not a week.
- Harden local MCP token exposure and OneNote page serving (R19 leftovers)
- Fix vault-watch dots/toasts and statistics medium findings
- Test: find the quoted diagnostics location in the X-Real-IP check too.
- Fix MCP client compatibility (R5)
- Keep a commute timetable entry that is not a stored trip.
- Keep the exam material that Schulnetz stores in the mark field.
- Keep a reveal ledger id that is not a token.
- Test: find the quoted diagnostics location.
- nginx: quote the diagnostics location regex.
- Keep an agenda week that is not a week.
- Align the work-requests client with the merged server API.
- Align the request worker with the merged work-requests server API.
- Keep a grade ledger key that is not text.
- Add the Fehler & Wünsche work-requests panel (Ctrl+Shift+B).
- Add work-request worker that runs Claude Code headless per request.
- Add security headers to the work requests nginx locations
- Add work requests server API (owner SSE, worker claim, status machine)
- Harden diagnostics client address, study render and CSP delivery (R19, part 1)
- Writing mode: reachable soft-wrap line ends, kept Shift+Enter indentation
- Fix English catalog: duplicate keys, wrong values, missing Android strings
- Harden the heavy-page ink double buffer (review R4)
- Android: detect assignments on Android 12-14 and from synced text, keep the timer running, Aufträge as a bottom sheet
- perf(android): Statistik loader limits, saved facts cache, cheap diagnostics check (core)
- Fix eraser crossings and mid-segment cuts (desktop and Android)
- Fix dark-mode contrast: study legend inputs, error red, heatmap and chart colours; aria fixes
- Reserve only the bytes an open resumable replace still adds.
- Reconcile open tabs with outside renames, deletes and edits
- Fix study block UX: editor lock-out, overlapping key labels, caps (R9)
- Keep sync going through a throttle pause, show the pause, and stop waiting notes from holding the sync back.
- Give each Kurs course its own grade id.
- Keep commute settings that are not the known shape.
- Keep a push token that is not a token.
- Keep a commute alert that is not an alert record.
- Keep a browser session whose connections are not connections.
- Reserve only the bytes a resumable replace still adds.
- Keep a commute route the sanitizer would skip.
- Keep an explicit zero grade weight when an app upload says one.
- Keep a push ledger whose keys are not short strings.
- Keep a mensa cache whose days are not days.
- Keep a school link that is not the known shape.
- Keep a pairing code of another version.
- Keep every exam when Schulnetz reuses a scheduler id in another week
- Read the release share in a child so a hung listing can be killed.
- Keep a browser session whose version is not a number.
- Reserve only the archive bytes a replace still keeps.
- Keep a snapshot whose week maps are not objects.
- Count an archived note once when a replace is retried.
- Keep a timetable index that is not the class catalog.
- Keep a snapshot whose saved lists are not arrays.
- Docs: palm release, place on release, eraser sweep
- Android eraser: sweep between frames and skip strokes that cannot be reached
- Android study tools: place on release, survive recreation, cheaper painter
- Android: release the pen palm lock on every pen up or cancel

## 2026.11.3-beta.2

- Keep a snapshot whose grades or events are not lists.
- Keep a grade monitor that is not the known shape.
- Keep a revision whose log line could not be taken back.
- Read a grade whose mark is padded with a non-breaking space.
- Keep a commute state file that is not the known shape.
- Keep a commute file that is not the route list.
- Keep a notice that runs past midnight until it has ended.
- Keep a timetable room file that is not the known shape.
- Wait until systemd has accepted the watchdog ping.
- Publish a synced revision when closing the log fails.
- Keep a timetable class file that is not the known shape.
- Keep a published file table when a second load finishes.
- Keep a grade that is weighted zero at weight zero.
- Keep a commute budget file that is not the known shape.
- Keep the next revision off a torn change-log line.
- Take back a log line when its directory sync fails.
- Publish a revision only after its log line is durable.
- Keep a timetable pointer that is not the known shape.
- Keep two same-day exams with the same mark as separate grades.
- Keep a resumable upload bound to the revision it was opened against.
- Keep a reveal ledger that is not the known shape.
- Show a UTC calendar time in Europe/Zurich.
- perf: cut vault watcher rescan cost (Android SAF, desktop)
- Harden Android diagnostics scrubbing and sending
- Docs: Android has camera, PDF crop and compare view since #1220.
- Fix stale check scripts after settings/famd refactors
- test(sync): settle the initial register/login cycle in SyncEngineTest
- Add missing English translations for strings merged tonight
- Writing mode: fix three regressions from the render split (#1221).
- docs: study annotations, block safety rules, Statistik and diagnostics
- Android study images: desktop size caps and per-note budget
- Pin the stable annotation id test vectors as literals
- Make study tool storage safe against malformed and concurrently changed notes
- Android study tools: data-integrity fixes
- perf(writing): re-render only what changed per keystroke
- Android study annotations: camera reference, PDF crop, compare view
- Study annotations: stable ids, image size budget, undo reset on reload
- Android: fix main compile (rename study block painter)
- test: redraw the stored MCP port when the OS reserves it (Windows EACCES)
- ci: run local MCP and vault watch checks on Windows
- Live merge review fixes: gate swap resend, emit when absorb turns clean
- Android writing mode: merge another device's edits into the open story
- Fix three checks that tonight's merges left stale or flaky.
- Kanti+ web e2e: Zurich days in the seed, demo links across a minute, tour wait
- Android: study tools (Aufträge panel, study blocks, flashcards)
- Android: show and edit desktop study annotations (Lernen tools)
- Add the study tool commands to the Android command table
- Android: Statistik settings page and opt-in diagnostics UI
- Android: vault statistics and opt-in diagnostics (core)
- Keep a browser session that is not the known shape.
- Cache the unhashed Schulnetz icons for a day.
- Publish a note under its live name before the only copy is removed.
- Keep a commute timetable file that is not the known shape.
- Store picture-sheet images as vault files and extend the checks
- Keep the PDF toolbar tidy beside the task panel on narrow windows
- Skip empty groups in the sorting board list output
- Add Settings Statistik page
- Add opt-in diagnostics sharing (usage statistics and error reports)
- Drop the repeated text/html entry from the Schulnetz charset list.
- Keep study annotations on Android saves; readable selection label
- Harden local MCP server after security review
- Add study tools: assignments panel, highlights overview and note blocks
- Android: keep and render desktop text box colour and bold
- Keep the PDF toolbar zoom value on one line
- Rebuild the PDF text box tool: selection, toolbar, auto-grow, clean-up
- Leave a kept revision's short archive sibling in place.
- Keep the archived copy a restore would publish when old revisions are pruned.
- Keep a mensa cache that is not the known shape.
- Add study tools: callout labels, stamps, reference images, measuring
- Name UTF-8 on Schulnetz stylesheets.
- Live merge: close the review's data-loss paths.
- Double-buffer the heavy-page ink repaint
- Writing mode: merge another device's edits into an open story.
- Add local MCP server for desktop AI clients
- Pick up files that appear, change or vanish outside FaNotes
- Keep the live stroke visible until the committed layer shows it
- Make the eraser strictly local (desktop and Android)
- Match a delete leftover to the larger archived copy.
- List the archived copy a restore of that revision would publish.
- Replace the change log by rename when it is compacted.
- Writing mode: a typed space shows at once, faster typing, pinch zoom.
- Keep a push ledger that is not the known shape.
- Name UTF-8 on Schulnetz HTML responses.
- Restore the largest archived copy when a revision has two names.
- Publish the e-mail index only after the account id is stored.
- Keep an agenda baseline that is not the known shape.
- Unescape commas, semicolons and backslashes in a calendar event.
- Archive a replaced note through a temporary name before the revision is published.
- Map the Schulnetz sitemap type so the charset is actually sent.
- Keep a grade ledger that is not the known shape.
- Keep a deleted note's metadata so a restore still works after compaction.
- Send the Schulnetz sitemap and robots file as UTF-8.
- Pause a throttled sync instead of failing it.
- Link a recreated blobs directory before a note is written into it.
- Keep a browser session when the account file cannot be read.
- Check the account key again before a login issues a session.
- Keep the opener policy on API locations that replace the server headers.
- Do not wait again while a silent release share is still being read.
- Record new metadata when a resumed upload already has its bytes.
- Reload an account before a session touch writes it back.
- Remove a failed temporary file before it can sit beside a note.
- Link the incoming directory and make spool names durable.
- Leave a live blob in place when the upload already matches it.
- Keep the sensor policy on API locations that replace the server headers.
- Copy a missing live blob back from the matching archive.
- Keep the poller lock and the change log when they cannot be read.
- Keep a timetable page when its file cannot be read.
- Answer health even when the release share does not.
- Sync a quarantine directory when a rejected upload is kept.
- Save a new sync account before reserving its e-mail address.
- Sync the partials directory whenever a resumable upload is removed.

## 2026.11.3-beta.1

- Offer "Neue Geschichte" and "Geschichte importieren" in the Android command palette.
- Never write the server's version over a note this device cannot read.
- Record milestones 6 and 7 of the writing mode.
- Ship the writing mode inside the Android APK.
- Sync the archive directory after dropping old revisions.
- Run the writing mode's checks on pull requests.
- Jump from a search hit to the paragraph, and keep sync away from a story open on Android.
- Keep an account when its guest file cannot be read.
- Link the archive directory before copying the previous note.
- Keep a published timetable when its file cannot be read.
- Keep the push ledger when it cannot be read.
- Keep a saved commute route when its file cannot be read.
- Remove a delete leftover that still matches its archive.
- Open stories on Android tablets, and export and import stories everywhere.
- Re-paginate after a footnote edit, and refuse built-in names and broken emoji in stories.
- Deny framing on API locations that replace the server headers.
- Merge stories paragraph by paragraph in sync and index scenes for search.
- Sync the blobs directory before recording a recovered live file.
- Keep a Schulnetz account file when it cannot be read.
- Export stories as PDF, Word, EPUB, Markdown and text, and import Word, Markdown and text files.
- Keep the mensa cache when its file cannot be read.
- Add the story tools to the writing mode: corkboard, outline, bible, timeline, goals, versions.
- Keep an unlogged resurrection until its own upload arrives.
- Stop a hung FCM call and refuse redirects.
- Keep a browser session when its file cannot be read.
- Keep commute files when they cannot be read.
- Record a full divergent live blob before download or delete.
- Stop reading a Schulnetz page once it is too large.
- Refuse a timetable PDF with too many pages before reading it.
- Join folded iCal lines before reading a Schulnetz calendar event.
- Give a large sync upload the same 300 seconds nginx allows.
- Record a newer live blob before another upload replaces it.
- Send the Schulnetz size error before closing a real upload.
- Close a Schulnetz request once it is larger than the limit.
- Add the story tools' data: binder moves and trash, bible, progress, snapshots.
- Show spelling, grammar and style findings in the writing mode and autocorrect while typing.
- Close an upload once it is larger than the limit.
- Do not download a live blob whose size differs from its revision.
- Mark a sync backup late when it is older than 26 hours.
- Keep a cancelled calendar lesson instead of showing it as normal.
- Cancel an upstream error page that is not parsed.
- Add German and English writing assistance: autocorrect, rules, style, thesaurus.
- Refuse to delete a live blob that does not match the table revision.
- Remove a temporary account file when its replace fails.
- Record a finished upload when its body is already the live blob.
- Paginate incrementally and keep typing fast in a 600-page novel.
- Keep a published timetable when a later step fails.
- Flush the email index before saving a new sync account.
- Stop reading an oversized FCM response.
- Flush the account directory after appending a change-log line.
- Stop reading an oversized Mensa or timetable body.
- Open stories in a page editor: views, styles, find, notes, autosave.
- Roll back the grade ledger when the change log cannot be stored.
- Keep an archived revision when a retried save finds the live blob already replaced.
- Flush the blob directory before recording a new note revision.
- Keep every notification line when change-log updates overlap.
- Flush the note index before truncating the change log.
- Add the writing mode's editing commands, undo history and saving.
- Serialize commute saves so a slower write cannot restore older pins.
- Add the writing mode's document model, layout engine and bundled fonts.
- Ignore symlinks when measuring the revision archive.
- Design the writing mode: pages, story tools, autocorrect, sync and export.
- Let crawlers cache the Schulnetz sitemap and robots file.
- Share one Mensa cache load so a newer menu is not replaced.
- Report the newest sync backup age on health.
- Serve a sync download from the inode that matches its revision.
- Log timetable reads as JSON without class codes or room names.
- Count concurrent commute queries once each against the daily budget.
- Flush an archived note to disk before the live blob is replaced.
- Save concurrent commute timetables without dropping one.
- Keep the tree's ⋯ menu on screen and let notes and PDFs have a colour.
- Stop the hidden-grade check from matching the server clock.
- Count reserved uploads against the quota and stream the blob when restoring a revision.
- Count reserved partial uploads against the account quota on a direct put.
- Generate the sync OpenAPI document from the router.
- Log each sync request as JSON with a request id and no note or token.
- Report ciphertext hashes and accept a resumable upload only when its checksum matches.
- Stream sync uploads to disk so concurrent large notes stay out of the heap.
- Refuse an empty or truncated upload that would resurrect a deleted note.
- Do not follow a Mensa redirect off the menu host.
- Retry a failed FCM sign-in without logging the token.
- Log a timetable upload as JSON with counts only.
- Keep the last commute timetable on disk for a restart.

## 2026.11.2

- **Sync-Konflikte.** Neue Seite unter Einstellungen → Konflikte: beide Fassungen nebeneinander mit Vorschau (Text mit markierten Unterschieden, Handschrift, PDF, Bild). Eine Fassung behalten oder beide; die Wahl gilt auf allen Geräten.
- **Sync.** Ein Gerät mit altem Stand löscht keine neuere Fassung mehr, auch nicht später. Leere, ältere oder unvollständige Fassungen ersetzen keine Notiz, und eine zweite Konfliktkopie in derselben Minute überschreibt die erste nicht.
- **Handschrift.** Eine leere Seite wird nicht über Tinte gespeichert, die noch lädt. Lange Notizen speichern ohne Ruckeln.
- **Suche.** Die Vault-Suche findet Text in Notizen, PDFs, gescannten Seiten (lokale Texterkennung) und Arbeitsblättern und öffnet PDFs an der Fundstelle.
- **PDF.** Seiten erscheinen schneller, Vorschaubilder werden nur nahe der Ansicht gemalt.
- **Kanti+ Pendeln.** Strecken zur Schule und zurück mit Live-Verbindungen, Verspätungen, Gleisen, Umstiegen und Auslastung, einer festen Verbindung pro Tag, bis zu zwei Via-Halten, einer Detailansicht mit allen Halten, Warnungen und einem Widget.
- **Kanti+ Stundenplan.** Ausfälle erscheinen als „Fällt aus“, Änderungen mit Stellvertretung, dazu Pläne anderer Klassen und Räume und der frühere Heimweg, wenn die letzten Stunden ausfallen.
- **Kanti+ Prüfungen und Noten.** Nur die eigenen Prüfungen, neue Noten innert 10 Minuten als Mitteilung, geplante Absenzen mit vorläufigen Punkten.
- **Kanti+ im Browser.** schulnetz.fasrv.ch mit neuem Design, Übersicht auf Heute und Notendiagrammen; Kopplung mit einem Code aus der App.
- **Kanti+.** Mensa-Menü auf Heute, mehrere Schulkonten und das TAM-Intranet, neu gestaltete Widgets, Zurück-Geste mit Vorschau, der Schulkontoauszug lädt wieder, keine falsche Offline-Meldung beim Start.
- **Stabilität.** Stundenplan und Prüfungen bleiben erhalten, wenn ein Schulnetz-Abruf leer ist oder blockiert wird.

## 2026.11.2-beta.31

- Pendeln: the train card on Heute now sits under "Von der Schule" (Android and browser).
- Pendeln: via stops stay exactly as you enter them. A via equal to the start or the destination is kept, so loop routes like Brugg - Aarau - Lenzburg - Aarau work and are no longer cleaned up on sync.
- Pendeln: far fewer false "Anschluss gefährdet / verpasst". A change is judged by the official transfer time of the timetable (for example 4 min at Aarau) instead of a fixed extra margin, and the detail shows it ("Umsteigen in Aarau · 4 min (mind. 4 min)").
- Pendeln: for the way home after the last lesson, the setting is now your walking time from school to the stop (default 5 min instead of a 10 min buffer), and a train you cannot reach in time is no longer shown first.
- Fix: Prüfungen shows only your own exams. The Prüfungsplan lists the whole Abteilung; exams of courses you do not attend (another group or class) are no longer listed, planned, shown in the widget or in Kanti+ im Browser, and never trigger a notification.
- Exams that disappear because of this fix leave silently, without an "exam removed" notice. If your timetable has not loaded yet, nothing is hidden until it has.
- Fix: "FaNotes ist offline" no longer shows on every app start. While the app connects it keeps showing your saved data; "offline" appears only after repeated failed attempts or when the phone has no network for a few seconds, and disappears as soon as the connection is back.
- Android: the back gesture now shows the system preview (back to home, previous page) on Android 13 to 16. Back closes a search first, then goes back one page; the school sign-in goes back inside the web page while it can.
- Widgets: the home-screen widgets (Nächste Lektion, Pendeln) are redesigned to match the app: a clear header, whole rows at every size (nothing cut off), Material You colours in light and dark, rounded corners, and clear states for signed out, timetable not loaded, holidays, no route, loading and offline. Their titles follow the app language.

## 2026.11.2-beta.30

- Never write an empty handwriting page over a note whose ink has not loaded.
- Android: resolve sync 409s from the server's entry, and keep syncing past one damaged entry.
- End a sync cycle on rate-limit and server errors instead of skipping every entry.
- Do not restore a refused note under an open editor, and tell the app when a note is put back.
- Keep syncing when one remote entry is damaged.
- Resolve sync 409s from the server's entry so no note stays stuck, and stop rejecting normal edits to short notes.
- Refuse sync writes that would replace a note with older, empty, or partial content.
- Kanti+ web: the connection detail no longer repeats the delay as a note.

## 2026.11.2-beta.29

- Pendeln: tap a connection (on the route, on Heute or in the widget) to see every train, bus and tram of it with all stops in between, like the SBB app: planned and real times per stop, delays in colour, platforms and platform changes, cancelled stops, transfers with "Anschluss gefährdet/verpasst" and walking time, occupancy per leg.
- The connection detail shows where the vehicle is now (at a stop or between two stops) and refreshes every 30 seconds while it is open.
- Stops without real-time data show their planned time only, marked; nothing is guessed.
- Kanti+ im Browser (schulnetz.fasrv.ch): new design with a sidebar and a dashboard on Heute, charts for grades, a new sign-in and landing page, light and dark. The same connection detail opens from Pendeln and from the Heute card.
- Fix (browser): "Stand" on Pendeln showed UTC, an hour behind.

## 2026.11.2-beta.28

- Fix: pairing Kanti+ im Browser failed with "NetworkOnMainThreadException". Pairing, the browser list and removing a browser now run in the background, with a progress row and a clear error after 15 seconds instead of a hang.
- Fix: removing a connection or signing out now really unlinks it on the server; the request used to fail silently on the main thread.
- Every request of the app refuses to run on the main thread, and debug builds crash on such a request (StrictMode), so this cannot slip back in unnoticed.

## 2026.11.2-beta.27

- Pendelstrecken: pick the one connection you always take (for every day or per weekday); the route card, Heute, the widget, the web app and the alerts then follow exactly that train or bus, and the other connections are one tap away.
- A pinned connection that no longer runs (timetable change) is reported once with the nearest one, so you can pick it again; one that drops out on the day counts as cancelled, with an alternative.
- Up to two via stops per route, in order, in the app and on the web.
- Remove the half-class choice: all lessons show again in the timetable, Heute, the widget and the web app; the old choice is deleted on update.

## 2026.11.2-beta.26

- Pendelstrecken: add your routes to and from school (with an optional via stop) and see the next connections live with delays, platforms, transfers and occupancy, on Heute, in a new widget and on the web.
- Alerts from a delay you choose, for cancellations, missed transfers and platform changes, with alternatives right away.
- When your last lessons are cancelled, Kanti+ shows and pushes the earlier way home ("Letzte Stunde fällt aus – du kannst den Bus um … nehmen"); a cancelled first lesson shows the later way to school.
- Show cancelled lessons: Schulnetz marks them as deleted (struck through); the app, widget and web app now show them as "Fällt aus", and changed, moved and extra lessons get tags with the substitute teacher.
- Push a new cancellation within the 10-minute grade window, also in the evening and at night.
- Other classes' and rooms' timetables now use the same timetable design as your own plan, in the app and on the web.
- Schulkontoauszug: the statement loads again and shows the balance at the bottom.
- Remove the "nur lesen" labels.

## 2026.11.2-beta.25

- Compile the app's own code ahead of time with the baseline profile.
- Add UI regression guard and fair before/after perf harness
- Stop recomputing school data on the main thread on every scroll and tap.
- Add JVM UI performance harness (Robolectric + Compose test)
- Use synthetic teacher abbreviations in all timetable tests.
- Read the class timetable PDF by word coordinates

## 2026.11.2-beta.24

- Timetables: asking whether any exist is an answer, not an error.
- Kanti+ app: other classes and rooms from the school's timetable PDF
- Web: other classes and rooms view and the operator's timetable upload page
- Server: class and room timetables from the school's PDF (parser, storage, admin upload, serving)
- Add planned (provisional) absences with provisional points
- Half-class groups: detect Halbklassen, per-subject choice hides other groups
- Server: read the Mensa week from the menu page's public API, HTML page as fallback
- Kanti+ app: show a pairing code for the browser, report real pairing errors
- Add Playwright end-to-end test of the Kanti+ web app against a local full stack
- Web app: show the real reason per section, keep phone read errors apart, pair with a code from the app.
- Sync task done state both ways: merge Hausaufgaben.md per task, drop planner hold for homework
- Web: optional Mensa menu card in the Heute column
- Companion: optional Mensa menu card on Today
- Exams take their lesson's slot; scrollable widget and start-page lesson strip
- Server: cached Mensa menu endpoint for the start page
- Add Sonnet/Haiku project subagents and a model rule for routine work.
- Space only real Schulnetz reads apart and skip the overdue warning right after a start.

## 2026.11.2-beta.23

- Promise new grades on the phone within 10 minutes, around the clock.

## 2026.11.2-beta.22

- Refresh instantly on opening and push school news within minutes, battery-friendly.

## 2026.11.2-beta.21

- Count open absence reports as estimated absence points.

## 2026.11.2-beta.20

- Type-check the web app's tests with pinned Node types.
- Add Kanti+ im Browser (schulnetz.fasrv.ch).

## 2026.11.2-beta.19

- Add several school connections and the TAM intranet as a second provider.

## 2026.11.2-beta.18

- Announce no backlog from the first app upload after uploads were refused.
- Keep stored lessons through later syncs and read every grade row.

## 2026.11.2-beta.17

- Prepare the Kanti+ release bundle for Google Play.
- Add the Kanti+ privacy policy and account deletion pages.
- Add a demo mode for app review and in-app FaNotes account deletion.
- Bring back the K+ as the mark and add Play store assets.
- Redesign the Kanti+ mark on the Stundentakt palette.
- Load every semester week with the transid each Schulnetz page printed.
- Cut the work a page grow at the bottom of a long note does: warm save JSON in the background, shift the highlighter mask in place, and skip the unchanged axis.
- Count a web drawing's UTF-8 bytes with a native scan for non-ASCII characters.
- Stop re-reading every ink sample on autosave, stroke end, erase, and page grow.
- Keep large .famd autosaves off the Electron main thread and stop re-packing unchanged ink.

## 2026.11.2-beta.16

- Show the document search status and labels in English too.
- Keep a revealed PDF page on screen while the viewer restores its start page.
- Search document content from the vault search and open results at their page.
- Store page-text records on desktop and in the browser vault.
- Index document content for search, with a shared page-text contract.

## 2026.11.2-beta.15

- Retry release builds on download errors and cache their tools.

## 2026.11.2-beta.14

- Keep the server's timetable weeks and give older apps this week only.
- Follow a published timetable forward when the page shows no range.
- Match a lesson by id only within its week.
- Check a near week read without lessons again within half an hour.
- Read a week's first timetable silently and stop a false exam cancellation.
- Stop measuring every PDF page on each pen sample.
- Stop notices for past school events and load the timetable beyond this week.
- Hand PDFium bitmaps that own their buffer to ImageData without copying them again.
- Render PDF pages before queued thumbnails, and give every page a thumbnail painted only near the rail's view.
- Let PDFium draw every window directly, turned or not, instead of rasterizing and turning the whole page.
- Copy each PDFium frame out of the pipe once instead of once per 64 KiB read.
- Close the document index safely on sign-out and record search limits.
- Search the content of notes, PDFs and scans in Kanti+.
- Record the redesign verification and synthetic screenshots.
- Fix redesign regressions found in device checks and review.
- Redesign Kanti+ around a time-first design system.

## 2026.11.2-beta.13

- Load every offered timetable week and keep an unread week from looking free.

## 2026.11.2-beta.12

- Keep school-alert choices across updates and filter before display.
- Let each school alert be chosen separately.

## 2026.11.2-beta.11

- Restore the composable clock and keep agenda timing plain.
- Keep diagnostic failure lines out of the string checker.
- Add an opt-in diagnostic mode around the delivery probe.

## 2026.11.2-beta.10

- Add a device-scoped delivery test for school notifications.

## 2026.11.2-beta.9

- Use kotlin.test for the tab-entry regression.
- Stop the Heute and Planer tab-entry freeze on a full timetable.

## 2026.11.2-beta.8

- Fix Schulnetz WebView thread ownership

## 2026.11.2-beta.7

- Persist quiet exam week baselines and date agenda notifications (#1012)

## 2026.11.2-beta.6

- Load the next Schulnetz weeks when the timetable page has no date range.

## 2026.11.2-beta.5

- Guess a celebrity's age from a licensed photo (#1010)

## 2026.11.2-beta.4

- Retry a transient sync memory pause without dropping notes.

## 2026.11.2-beta.3

- Prevent ink sync OOM and preserve complete Schulnetz grade books (#1008)

## 2026.11.2-beta.2

- Keep the timetable when a Schulnetz read is blocked or times out.

## 2026.11.2-beta.1

- Keep timetable lessons when the scheduler id or the fetch is empty.
- Stop empty Schulnetz fetches from cancelling every exam.

## 2026.11.1

- **OneNote.** Windows und Linux importieren Desktop-.one-Dateien, auch Abschnitte mit Revisionsabhängigkeiten und Pfade mit Laufwerksbuchstabe. Der Android-Import bleibt unverändert.
- **Blatt.** Der Text bleibt beim Verschieben, Zoomen, Schreiben und Radieren stehen. Radieren löscht nur die betroffene Tinte. Scrollen und Zoomen laufen auf dem Compositor, und Tippen hält einen Schreibrand frei.
- **Schnee.** Das optionale Schneethema lässt Flocken liegen, zu Schneebällen wachsen und zur Seite schieben.
- **Teilen.** Geteilte Notizen zeigen Absätze und Formatierung. Mehrere Personen können dieselbe Notiz gleichzeitig bearbeiten, und die Handschrift erscheint mit den Abschnitten.
- **Handschrift.** Die Erkennung liest auf Linux und Windows lokal, lernt die eigene Schrift und hält die gelesenen Wörter näher an der Spur.
- **PDF.** Seiten ohne Text werden lokal per OCR gelesen. Die offene Handschriftseite lässt sich als PDF exportieren.
- **Suche.** Suchen und Ersetzen sitzt in der Notizleiste.
- **Kanti+.** Die Companion-App heißt Kanti+, zeigt Stundenplan, Noten und Archiv, benachrichtigt einmal je Note und spricht Deutsch.
- **Sync.** Eine leere Notiz ersetzt keine vorhandene. Große Notizen frieren das Fenster nicht ein.
- **Profil.** Die öffentliche Seite zeigt die Aktivitätstage.
- **Release.** Es gibt kein macOS-Paket mehr.

## 2026.11.1-beta.14

- Replace public Schulnetz fixtures and close the privacy gaps around them.
- Refuse to seal ink that a heavy-page paint has already cleared.
- Keep note text mounted while panning, zooming, writing, and erasing.
- Keep new-grade alerts instant without a frequent background wake.
- Let Kanti+ run without a FaNotes account.
- Polish Kanti+ screens for small phones, offline use, and accessibility.
- Send school alerts through Firebase data messages.
- Give Kanti+ the application id ch.fasrv.kantiplus.
- Notify each Schulnetz grade once per account.
- Rename the companion app to Kanti+.
- Add own grades, collective marks, adjustments and an archive.
- Redraw the companion home-screen icons.

## 2026.11.1-beta.13

- Make the companion bottom navigation bar configurable.
- Add an optional guess-the-grade mode for new Schulnetz marks.
- Move companion I/O off the UI thread and cut list jank.
- Smooth companion handwriting zoom, pan, and stroke caching.

## 2026.11.1-beta.12

- Add advanced Linux and Windows handwriting trajectory synthesis
- Redesign local personal handwriting synthesis for Linux and Android
- Stop Companion from polling Schulnetz in the background.
- Resize companion screens above the keyboard.
- Stop treating the Schulnetz course average as a grade.

## 2026.11.1-beta.11

- Rebuild Android Companion around daily planning and notes

## 2026.11.1-beta.10

- Open the matching Schulnetz item from a notification tap.
- Add Aargau pluspunkte, faster pushes, and companion desk prefs.

## 2026.11.1-beta.9

- Add the companion desk for timetable, grades, and private badges.
- Parse Schulnetz pages from the real 5.14 markup.
- Show the Schulnetz session and the note folders.
- Keep a long unknown word's letter when the pen is closer to it.
- Keep a capitalized pen spelling of four or eight letters.
- Keep a five-letter pen spelling the top reading still has.
- Take one word from a reading when the rest of that reading differs.
- Join a short German function word the pen already wrote onto the previous word.
- Take a vowel ending an unlisted word from a close reading.
- Capitalize a dictionary word after an article and an adjective.
- Restore a final letter when the same reading puts one digit back.
- Keep the one digit the pen already wrote in a number.
- Split a joined word when the same close reading changes one final letter.
- Take a four-letter word's first or second consonant from a close reading.
- Take the second vowel of a four-letter word a close reading already has.
- Take the function word a close reading already has before its stem.
- Take a three-letter dictionary word a close reading already has.
- Split a word at an interior capital the pen and a close reading share.
- Take a dictionary vowel a close reading already has.
- Join the words a close reading already wrote as one.
- Grow a dictionary word by the two-letter ending a close reading already has.
- Keep a two-edit unlisted spelling the pen and a close reading share.
- Keep a shorter dictionary word the pen and a tied reading share.
- Drop a dictionary word's final letter when a close reading already did.
- Keep an unlisted spelling a close reading already wrote.
- Keep an unknown letter the pen trace and a close reading share.
- Join two words when the best reading already wrote them as one.
- Keep an all-capital word the raw trace and the top reading share.
- Keep mit when the best reading already has it.
- Keep a shorter traced ending that is not a dictionary word.
- Grow a single letter into the repeat beside it.
- Repair a near letter repeat that sits beside a shorter token.
- Keep a traced abbreviation and a compound a close reading already wrote.
- Take a close dictionary spelling and lowercase a mid-sentence adverb.
- Keep a later dictionary word's case and a letter a close reading already has.
- Keep one letter a very close beam reading already added.
- Split a function word the top reading already separated.
- Restore a final comma when the top reading and the trace both have it.
- Keep an opening bracket the raw trace still has.
- Close a bracket against a letter and separate runs of repeated marks.
- Put a space between a closing quote and a different opening quote.
- Restore a period before a capital abbreviation and after a stray parenthesis.
- Move a quote off a closing parenthesis onto the following lowercase word.
- Capitalize a lone English i as the pronoun.
- Require a visible dictionary letter before lowercasing an English line's first letter.
- Lowercase an English line's first letter when a close beam reading already does.
- Score a fitted pen style on the corrected line, not the raw decode.
- Replace an unknown spelling with the one confirmed personal word within two edits.
- Keep the dictionary word made by swapping a traced insertion.
- Keep the final letter an unknown word's raw trace added.
- Use der after einen before a long capital word.
- Lowercase a three-letter word when a close beam reading already does.
- Replace a long unknown word with a separated group's dictionary compound.
- Read two narrow ticks in front of a closing quote as an opening quote.
- Replace a dictionary word when its own ink reads a longer dictionary word.
- Keep a repeated letter when a smaller rendering's raw trace shows it.
- Take the one two-substitution dictionary neighbor of a word with an interior capital.
- Write a final B on a capital word as its own letter.
- Capitalize the one lowercase letter in an otherwise capital word.
- Capitalize a leading sentence adverb and lowercase mid-sentence Sein.
- Correct an unknown word when one umlaut and one other letter match the dictionary.
- Capitalize a dictionary noun after an article.
- Prefer the traced completion the character model ranks first.
- Keep a larger rendering when it lengthens one dictionary word.
- Spell an unknown kraft plural as kräfte when the beam added e.
- Join a capital word to the following long lowercase unknown word.
- Keep a one-letter dictionary insertion from the upright reading.
- Replace an a with ä when that alternative is confident.
- Lowercase a capital F when that alternative is confident.
- Replace a word-final D with B when that alternative is confident.
- Replace an r with n when that alternative is confident.
- Replace a word-final letter with an apostrophe when that alternative is confident.
- Restore a closing quote when the pen drew it in place of a period.
- Turn an infinitive after an attributive adjective into the -ung noun.
- Join two pieces when the pen trace spells them as one token.
- Copy one letter of a long unknown word from a close reading.
- Keep a narrower line when it scores much higher and known words stay.
- Turn a period before a closing bracket into a comma when a narrower rendering agrees.
- Capitalize a line's first letter when a smaller rendering agrees on the rest.
- Read a slightly smaller line when one unknown word becomes a dictionary word.
- Keep a slight back-slant when it rewrites exactly two neighboring words.
- Join capital words when the pen trace has no space between them.
- Normalize mixed-case words when a smaller rendering agrees on the letters.
- Put back one traced letter when that whole word is in the pen trace.
- Swap one letter between short German function words in a close reading.
- Replace a comma after a closing quote with a period when the beam already has it.
- Replace a final comma with a period when a close raw reading already has it.
- Prefer a German function word one letter away in a close reading.
- Put back a closing parenthesis the pen drew between matching characters.
- Turn a doubled final letter into an exclamation when the beam already has it.
- Put back a hyphen the pen drew and the beam skipped.
- Grow a short word when a close reading has the dictionary word.
- Capitalize a later long word when a close reading already does.
- Copy a long unknown word from a smaller rendering.
- Join two words when a thicker pen already reads them as one.
- Retry a thinner or thicker pen when a long word is unknown.
- Keep a comma that sits inside a sentence.
- Keep one apostrophe when a close reading already has it.
- Join three copies of the same letter when the beam has them together.
- Promote one unknown letter to the dictionary word in a close reading.
- Keep Geburtstag from being rewritten as Geburtstags.
- Keep a final period when the beam already has that sentence.
- Match personal words to the dictionary folding, and allow removing them.
- Keep a letter the pen also drew when the dictionary would delete it.
- Keep a fine-tune only when every exact golden line stays exact.
- Record the personal model's held-out gain on the desktop decoder.
- Anchor scan logits while fine-tuning on real pen lines.
- Score fine-tunes with the desktop recognizer before keeping them.
- Use a lighter language model for English handwriting.
- Keep a written ß when a dictionary neighbor is applied.
- Prefer beam digits that match the pen when the words stay the same.
- Join a split word only when the dictionary has it as one word.
- Join a split word when the pen trace has no space.
- Keep ß in synthetic German training lines.
- Keep the personal model epoch that reads held-out lines best.
- Prefer a close runner-up that matches the pen trace.
- Stage the step-4500 ink checkpoint.
- Correct an unknown word when the dictionary has one neighbor.
- Keep the pen's period when the language model wants a comma.
- Keep ß in the German character language model.
- Stage the step-3000 ink checkpoint.
- Stage the desktop ink model and the rebuild toolchain.
- Place spaces and punctuation that the pen skipped.
- Add desktop handwriting personalization controls.
- Use the ink recognizer for handwriting-to-text and personalize it locally
- Add the desktop native host for the ink recognizer
- Generalize the fanotes-ocr sidecar to serve the ink line model
- Make ink line grouping robust and finalize the WASM decoder facade
- Add the ink line image, line grouping, LM beam decoder and head adaptation to fanotes-recog.

## 2026.11.1-beta.8

- Queue Schulnetz login behind an in-progress refresh.

## 2026.11.1-beta.7

- Let touching snow stick and grow into snowballs.
- Keep the Schulnetz session inside the WebView that signed in.
- Let settled snow slide apart and fall when a ledge moves.

## 2026.11.1-beta.6

- Keep paper scrolling and zooming on the compositor.
- Repaint only the ink an erase removes.
- Treat a Microsoft sign-in page as login required.

## 2026.11.1-beta.5

- Reserve a step of paper ahead of typed lines.

## 2026.11.1-beta.4

- Sign in to Schulnetz through the website session.

## 2026.11.1-beta.3

- Add the FaNotes Companion phone app with Schulnetz.
- Hide the companion record under a shared note.
- Show paragraphs and formatting on shared notes.
- Keep snow that is pushed past the window on the floor.
- Let snow settle on the shell and be pushed aside.
- Publish a beta when its tag already exists.
- Remove the macOS package from the release.

## 2026.11.1-beta.2

- Remove the macOS package from the release.
- Add an optional Snow theme with movable flakes.
- Read scanned PDF pages with the local OCR model.
- Show find and replace in the note editor as a FaNotes bar.
- Move the release workflows off Node.js 20 actions.

## 2026.11.1-beta.1

- Place a new note's camera even when the scroller still shows the last note.
- Stop a short note from snapping back to the bottom.
- Store a note text field when a tap lands on a normal page.
- Arm text-field placement and open the Sync settings page.
- Merge a remote stroke into an open drawing after that drawing has been saved.
- Apply remote strokes on an open page after that drawing has been saved.
- Absorb a shared edit only after the open editor already shows it.
- Keep a shared edit's basis until the open note shows the remote text.
- Keep simultaneous share edits when one buffer is still based on an older revision.
- Add an editable share that several people can change at the same time.
- Show shared handwriting in the editor column with every section open.
- Run OneNote import with pinned Android arm64 tools.
- Export the open handwriting page as the PDF.
- Import OneNote sections with the desktop one2html tools.
- Bring the Android tablet editor in line with the desktop app.
- Keep large famd notes from freezing the window.
- Keep the sidebar in place when a folder opens.
- Keep a weekly note snapshot and a 12-hour snapshot for two days.

## 2026.10.13-beta.6

- Write new notes in a compact famd encoding.
- Stop a highlighter tip from curving into the dropped pen-up stub.
- Fillet a highlighter corner when the next sample arrives.
- Append a see-through stroke instead of repainting it on every sample.
- Keep note text that contains a comment closer.
- Let Grok spend a Grok Build subscription.

## 2026.10.13-beta.5

- Add Grok as a cloud AI provider.

## 2026.10.13-beta.4

- Mark important PDF passages with the highlighter from the AI menu.

## 2026.10.13-beta.3

- Choose a copy or a live share from the note menu.
- Render a shared note instead of its source.
- Place a keyboard text field anywhere on a note.
- Clean the edges of the custom-color wheel.
- Stop the compass from announcing a drawn arc.
- Show a note's text before its .famd companion is parsed.
- Keep reopened handwriting outside the eraser until the disk meets it.
- Keep activity days the profile already published.
- Show every proven activity day on the public profile.

## 2026.10.13-beta.2

- Show a contribution calendar on the public profile.
- Draw the laser line only while the pointer is pressed.
- Let every settings page scroll, and tighten the section list.

## 2026.10.13-beta.1

- Let section edges be dragged in keyboard mode.
- Merge chosen sections into the top one.
- Share one left and right edge across every section.
- Publish the activity overview as soon as it is switched on.
- Select handwriting with a freehand loop.
- Add a laser pointer and placeable function graphs.
- Show the AI edit button only after a provider is connected.
- Shrink the pen-bar paper control and drop the view buttons.
- Let a section title be typed or handwritten.
- Keep sheet zoom on the compositor until the gesture pauses.
- Coast the sheet after a finger pan in pen mode.
- Count Grok grant rows in the Sync settings heading.
- Rearrange settings so each page holds one kind of control.
- Share a note or folder from the sidebar menu.
- Let the desktop app save a public username.
- Prefer a newer stable release on beta and resume GitHub downloads.

## 2026.10.12

- **Update.** Die Prüfung für Beta und Nightly liest die Release-Liste, auch wenn sie größer ist als das Manifest.
- **Handschrift.** Striche bleiben auf dem Papier, wenn das Blatt gedreht oder verschoben wird. Ein schnelles Umwenden endet nicht als Kreis. Der Punktcursor bleibt scharf. Ein Abschnitt lässt sich von rechts schmaler ziehen.
- **Zwei Finger.** Zwei Finger drehen das Blatt nicht. Zusammendrücken, Verschieben, die Drehknöpfe und Alt+Rad drehen oder zoomen weiter.
- **Marker.** Marker und Stift teilen eine Farbe. Der Textmarker behält seine eigene.
- **Werkzeuge.** Lineal und Zirkel werden kleiner, ohne ihre Form zu verlieren.
- **Figuren.** Die Linienstärke einer Mathematikfigur ist unabhängig von ihrer Größe.
- **PDF.** Eine große PDF bleibt offen und zeichnet nur das sichtbare Fenster. Die Textauswahl bleibt auf den Wörtern unter dem Zeiger. Stiftstriche werden in Bildschirmdichte gezeichnet.
- **Leiste.** Die obere Leiste ist enger, doppelte Knöpfe sind weg, und der Papiername bleibt frei vom Aufklapp-Pfeil. Die Editorleiste packt die Beschriftungen neben die Farbfelder.
- **Blatt.** Das Blatt reicht bis an die Scrollbalken. Offene Notizreiter nutzen die Pfad-Ecke.
- **Start.** Es öffnet sich die letzte Notiz statt der Startseite.
- **Teilen.** Eine Notiz oder ein Ordner lässt sich teilen, und der Link öffnet sich im Browser. Ein gestopptes Teilen bleibt gestoppt.
- **Name.** Der Nutzername ist eindeutig und hat eine öffentliche Aktivitätsseite. Ein vergebener Name bleibt beim Speichern der Desktop-Einstellungen erhalten.
- **Rechtschreibung.** Ein Korrekturvorschlag verschiebt das Wort nicht.
- **Statistik.** Seitenzahlen bleiben auf diesem Gerät und lösen keinen Abgleich aus.

## 2026.10.12-beta.5

- Keep a claimed username when desktop settings are saved.
- Require a unique username and a public activity page.
- Keep a stopped share stopped on the real site service.
- Record the local share upload status from the site server.
- Serve shared notes from the site and keep a stopped live share stopped.
- Share a note or a folder and open the link in the browser.
- Offer spelling corrections without shifting the word.
- Let the note sheet fill the scrollbar edges.
- Let open note tabs use the path corner.
- Paint PDF pen ink at screen density.
- Open the last note instead of the start page.
- Let a handwriting section band be narrowed from the right.

## 2026.10.12-beta.4

- Keep a quick pen turn from ending in a circle.
- Keep page statistics off the sync.
- Raster a large PDF as the visible window and keep it open.
- Keep two fingers from turning the paper.
- Drop the changelog conflict markers.
- Keep both changelog notes after merging main.
- Keep PDF text selection on the words under the pointer.
- Set a math figure's line thickness separately from its size.
- Scale the ruler and compass down without squashing them.
- Keep the Marker on the same color as the pen.
- Draw the handwriting dot as a vector so it stays sharp.

## 2026.10.12-beta.3

- Tighten the top bar and drop the controls that appeared twice.
- Draw the handwriting dot as a vector in the page, so it stays sharp on a high-resolution screen.
- Keep the Marker on the same color as the pen. A color chosen on either tool is the color of both. The Textmarker keeps its own color.
- Scale the ruler and the compass with their size. A small tool keeps its shape; grips, strokes and ticks shrink with it instead of squashing the body. The ruler can be 2 cm long and 1 cm wide, and the compass radius can be 1 mm.
- Set the line thickness of a math figure separately from its size.
- Keep PDF text selection on the words under the pointer. A drag no longer jumps across the gaps between glyph runs, and the selectable layer uses the same box as the page.
- Keep the paper still when two fingers twist. Pinch, pan, the turn buttons and Alt+wheel still turn or zoom the sheet.
- A large PDF on Linux and Windows rasters only the visible window and keeps the document open. Zoom scales on the compositor until the gesture stops.
- Page statistics stay on this device. Sync runs when the note itself changes, and a statistics-only save does not upload the note.
- Keep a pen stroke smooth through a quick turn. The end no longer finishes as a circle when the lift hooks back inside the nib.

## 2026.10.12-beta.2

- Keep handwriting on the paper when the sheet is turned. (#951)

## 2026.10.12-beta.1

- Keep handwriting on the same paper point when the sheet is turned or panned. A turned page was mapped through its axis-aligned box, so strokes slid and squashed.
- Shrink the note-link styles and the other icon-and-word buttons on the top bars, and leave each of those controls on the bar once.
- Keep the paper name clear of the dropdown chevron.
- Pack the editor bar so labels no longer sit on the color chips.
- Accept a GitHub release index larger than the update manifest.

## 2026.10.11

- **Kariertes Papier.** Die Kästchengröße lässt sich einstellen.
- **Radierer.** Der Radierer beginnt bei einem Pixel und lässt ferne Tinte stehen.
- **Rückgängig.** Die Tinten-Historie bleibt erhalten, wenn die App geschlossen wird.
- **Werkzeugwahl.** Die Popups für Werkzeugwahl und Formerkennung sind entfernt.
- **Werkzeuge.** Größen und die zuletzt gewählten Werkzeuge bleiben über einen Neustart erhalten.
- **Handschriftabschnitte.** Abschnitte lassen sich in eine neue Reihenfolge ziehen. Ein Unterabschnitt hat eine Breite, und der Text bleibt an seinem Platz.
- **Erscheinungsbild.** Ein Arbeitsflächen-Design ändert Blatt und Rahmen.
- **Figuren.** Eine Bibliothek bietet einstellbare zwei- und dreidimensionale Mathematikfiguren.
- **Stift.** Beim Zeichnen erscheint ein kleiner Punktcursor. Ein kurzes Halten rastet als Linie ein. Eine Vorhersage zeichnet keinen Strich quer über die Seite.
- **Marker.** Ein Marker behält seine Farbe, wenn ein anderer darüberfährt. Die Markerleiste sitzt in der Editorleiste.
- **PDF.** Eine Seite bleibt in der Mitte, wenn der Zoom Lücken an den Seiten lässt. Die Tastaturleiste entspricht dem Band.
- **Ziehen.** Ein Ziehen auf der Seite markiert die obere Leiste nicht.
- **Drehung.** Geschriebener Text bleibt scharf, wenn das Blatt gedreht ist.
- **Finger.** Ein Finger verschiebt die Seite, auch wenn nur der Stift zeichnet.
- **Notiz.** Jede Notiz öffnet wieder bei Zoom und Scrollposition, an der sie verlassen wurde.

## 2026.10.11-beta.2

- Remember tool sizes and choices across restarts.
- Let handwriting sections be dragged into a new order.
- Make each workspace design change the sheet and the chrome.
- Add a library of configurable 2D and 3D math figures.
- Show a small point cursor while painting.
- Let a marker keep its color when another marker crosses it.
- Fit the docked ink toolbar inside the editor bar.
- Satisfy the strict TypeScript build without changing ink results.
- Add English keys for chrome the catalog harvest still reports.
- Stop checks from requiring the removed status labels.
- Compact the note chrome and the Marker strip.
- Center a PDF page when zoom leaves gaps on the sides.
- Stop a page drag from highlighting the top bar.
- Stop a pen prediction from flashing a line across the page.
- Match the PDF keyboard bar to the ribbon.
- Keep typed text sharp when the sheet is rotated.
- Let one finger move the page while pen-only is on.
- Snap a short pen hold into a line.
- Restore each note at the zoom and scroll position where it was left.
- Add handwriting subsections with a width that leaves the text in place.

## 2026.10.11-beta.1

- Add an Alpha action that publishes the next beta from main.
- Make the square size of the paper background configurable.
- Let the eraser start at 1 px and leave distant ink.
- Keep handwriting undo after the app closes.
- Remove tool-select and shape-recognition popups.

## 2026.10.10

- **Startseite.** Die leere Seite ist eine Fläche aus Uhr, Datum, Notiz und Fächern.
- **Erster Start.** Die Ersteinrichtung ist eine Fläche statt vier Szenen.
- **LaTeX.** Einfache Formeln kommen über Knöpfe in den Text.
- **Fußnote.** Ein Codezaun in einer Fußnote bleibt offen, bis der passende Abschluss da ist.
- **Neue Notiz.** Das Textfeld steht, bevor die ersten Tasten ankommen.
- **Android.** Die Befehlsliste kann den Wiki-Link kopieren und die Aufgabe umschalten.
- **Stempel.** Neben der Uhrzeit gibt es einen reinen Datumsstempel. Rückgängig bei Tinte bleibt auf denselben Papierpunkten.
- **Schulschrift.** Festgeschriebene Schulschrift bleibt suchbar.
- **Arbeitsblatt.** Ein Duplikat behält sein Bild, auch wenn die Kennung im Dateinamen oder in einer anderen Markierung steckt.
- **Umbenennen.** Ist der Name der Begleitdatei schon vergeben, bleibt die Notiz beisammen.
- **Kalender.** Ein wiederkehrender Termin bleibt stehen, wenn ein späteres Vorkommen nicht gespeichert werden kann.
- **Papierkorb.** Ein Ordner mit einem Punkt im Namen behält beim Wiederherstellen seine Endung.
- **Ordnerpfade.** Ein Ordner zeigt Dateien aus mehreren Pfaden. Neue Notizen landen im ersten Pfad.
- **Grok-Connector.** Ein freigegebener Grok liest den synchronisierten Tresor nur lesend: Notizen, Prüfungen, Kalender, Hausaufgaben und Karteikarten.

## 2026.10.9

- **Ordnerpfad.** Ein Ordner kann auf einen anderen Ordner zeigen, auch auf mehrere. Die Dateien erscheinen zusammen in diesem einen Ordner. Der erste Pfad ist der Hauptordner für neue Notizen. Beim Wechsel kann FaNotes die Dateien aus dem bisherigen Ordner in den neuen verschieben und lässt belegte Namen liegen. Auf dem Desktop liegen die Pfade außerhalb des Vaults und bleiben auf diesem Gerät. Im Browser sind es andere Ordner desselben Vaults.
- **Android bleibt offen.** Die Notizseite fragt die Undo-Historie nicht mehr ab, bevor das Textfeld steht. Die App bleibt nach dem Öffnen offen.
- **Android-Update.** Beim Öffnen prüft die App GitHub und bietet ein neueres APK zur Installation an. Das Paket ist mit einem festen Schlüssel signiert. 2026.10.6, 2026.10.7 und 2026.10.8 waren jeweils anders signiert; diese eine Version muss einmal neu installiert werden.
- **Suche.** strasse findet auch Straße.
- **Tagesnotizen.** In einer Tagesnotiz geht es einen Tag zurück oder voraus.
- **Handschrift.** Ein Suchtreffer zeigt die Wörter, nicht die Seitenposition.
- **Datum.** Ein erweitertes Jahr vor dem ersten gültigen Zeitpunkt bleibt leer.

## 2026.10.8

- **Aufgabe umschalten.** Strg+Enter macht aus der aktuellen Zeile eine Aufgabe oder hakt sie ab. Überschriften, Zitate, Tabellen, Linien und Code bleiben. Alt+Umschalt+D dupliziert die Notiz. Kopieren fällt auf eine Textauswahl zurück, wenn der Browser die Zwischenablage sperrt.
- **Android-Tablet.** Löschen verschiebt in den Papierkorb auf dem Gerät, mit Rückgängig, Wiederherstellen und endgültigem Leeren. Eine Notiz lässt sich wie am Desktop duplizieren, der Wiki-Link kopieren, und `Strg+Umschalt+D` setzt das Datum an der Schreibmarke. Alle Ordner klappen mit einem Klick, die leere Seite zeigt die letzten Notizen, und im Stiftmodus bleibt der Bildschirm drei Minuten an.
- **Alltag.** Eine Notiz lässt sich duplizieren: Text, Handschrift, Verlinkungen und Arbeitsblätter kommen in eine neue Datei, die Antworten des Originals bleiben dort. Wiki-Link und Pfad kopierst du aus dem Dateimenü, `Strg+Umschalt+D` setzt das Datum an der Schreibmarke ein, alle Ordner klappen mit einem Klick zu, und die leere Seite zeigt die zuletzt geöffneten Notizen.
- **Kalenderdatei.** Eine ICS-Datei mit Weltzeit oder einer Dauer landet auf der örtlichen Uhrzeit. Dieselbe Datei noch einmal importieren aktualisiert den Termin und nimmt abgesagte Einträge heraus, statt ihn zu verdoppeln.
- **Bild einfügen.** Ein Screenshot aus der Zwischenablage landet auf der offenen Notiz, auch während der Cursor im Text steht. Text bleibt Text.
- **Terminerinnerung.** Der Hinweis im Kalender folgt der Sprache der Oberfläche und nennt weitere Termine, die gleich beginnen.
- **Karteikarten.** Nochmal legt die Karte hinter die anderen fälligen Karten, statt sie sofort wieder zu zeigen. Leertaste zeigt die Antwort, 1 bis 4 bewertet, und die Karte folgt der Sprache der Oberfläche. Ein Tag Abstand bleibt der nächste Kalendertag, auch wenn die Uhr in dieser Nacht umgestellt wird.
- **Ausgefallene Termine.** Eine wiederkehrende Kalenderdatei behält die ausgelassenen Tage. Ein erneuter Import ergänzt sie, ohne einen lokal übersprungenen Tag zurückzuholen.
- **Suche.** Ein Treffer, der nur in der Handschrift steht, zeigt diese Wörter. Der Hinweis „Dateiname“ bleibt dem Treffer im Dateinamen vorbehalten. Die Seitenzahl vor der Zeile bleibt unsichtbar.
- **Rückverweise.** `[[Mathe/Algebra]]` und `[[Algebra.md]]` zeigen auf diese Notiz. Ein Pfad in einen anderen Ordner mit demselben Titel zählt nicht mit.

## 2026.10.7

- **Android-Tablet.** Der Text liegt auf dem Papier, die Leiste klappt beim Schreiben ein, und der Radierer folgt der Spitze.
- **Sync.** Der Abgleich zeigt den Fortschritt, und ein zweiter Start geht nicht verloren.
- **Version.** Die Version lässt sich in GitHub Actions unter Update version setzen. Der Android-Release installiert das SDK, ohne am Lizenzdialog abzubrechen.

## 2026.10.6

- **Android-Tablet.** Die erste Android-App schreibt mit Stift, Radierer und Auswahl, öffnet Markdown, PDF und Bilder und gleicht denselben Tresor ab wie der Desktop. Die Anmeldung ist E-Mail und Passwort; der Server sieht weder Passwort noch Notizinhalt.
- **Builds auf GitHub.** Linux, Windows, macOS und Android werden mit GitHub Actions gebaut. Der Server baut die Apps nicht mehr.
- **Updates von GitHub.** Die Desktop-App lädt das signierte Update und die Pakete von den GitHub-Releases. Der Notizabgleich bleibt auf fanotes.fasrv.ch. Installierte Exemplare von 2026.10.5 holen sich dieses eine Update noch über den Server und fragen danach GitHub.
- **Sync für Android.** Der Server nimmt die Plattform `android` an und lässt den verschlüsselten Metadaten-Header der Tablet-App durch.
- **Handschrift-Datum.** Schrägstrich, Bruch und Uhrzeit in einer handschriftlichen Zeitangabe folgen derselben Lesart wie die Zurücksetzen-Markierung.
- **Englische Dialoge unter Windows.** Der englische Übersetzungskatalog liegt im Windows-Paket direkt beim Hauptprozess, damit Notiz- und Ordnerdialoge bei englischer Sprache vollständig übersetzt sind.

## 2026.10.5

- **PDF-Seiten bleiben sichtbar.** Ein erneutes Zeichnen der Notiz baut die Seite nicht mehr leer neu auf. Die Seite bleibt sichtbar, auch während Text markiert ist.
- **Nativer Abgleich.** Der eingebaute Host meldet Datei- und Ordnerfehler wie die Desktop-App und liest Datum, Zurücksetzen-Markierung und Handschrift-Zeitstempel auf dieselbe Weise.

## 2026.10.4

- **PDF-Darstellung.** Standardschriften, CMaps und die Bilddecoder für JPEG2000 und JBIG2 werden mitgeliefert. Symbole, asiatische Zeichen und CMYK-Farben erscheinen vollständig.

## 2026.10.3

- **Handgesten auf dem ganzen Schreibtisch.** Zwei Finger schieben, ziehen zum Zoomen und drehen das Blatt — auch über der Stiftebene, auf dem Fachbuch (inklusive ausgepopptem Fenster) und in GlyphenWerk. Ein Wisch vom Rand springt in der Notiz zurück oder vor, im Kalender und bei Hausaufgaben durch den Zeitraum, bei Karteikarten durch die Bewertung. Eine zweite Fingerspitze bricht den angefangenen Strich ab, statt ihn als Tinte zu lassen. Liegt der Stift auf, schluckt die Fläche die Handfläche, ohne die Seite zu verschieben.
- **Sync ohne Schlüsselbund.** Die Anmeldung wird auf dem Gerät verschlüsselt gespeichert, wenn kein Systemschlüsselbund verfügbar ist. Die Datei bleibt nur für den eigenen Benutzer lesbar.
- **Stabile Paketnamen.** Die Website erkennt wieder vollständige Stable-Pakete. Der Nightly-Zusatz im Dateinamen ist optional.
- **Nativer Abgleich.** Der eingebaute Host folgt bei Notizen, Suche, OneNote, Arbeitsblättern und Sync derselben Ordnung wie die Desktop-App.
- **Radierer und Verschieben.** Der Radierer trifft nur den berührten Buchstaben, und Handschrift lässt sich verschieben.
- **Linealbreite.** Die Breite des Lineals lässt sich wie seine Länge ändern.
- **Modellliste.** Die ganze AI-Modellliste wird sortiert, bevor die ersten tausend Einträge bleiben. Die LM-Studio-Liste im Fach behält alle Einträge.

## 2026.10.2

- **Nightly-Kanal.** Neben Stable und Beta kann der Update-Kanal auf Nightly stehen. Nightly ist jeder Commit auf main, der kein Stable- oder Beta-Release ist. Diese Stände können unfertig sein. Ein neuerer Stable-Stand wird automatisch bevorzugt.
- **Erscheinungsbild.** Schalter sind flach, die Schrift ist lesbar, die Farben folgen dem Thema, und Kalender, Hausaufgaben, Übersicht und GlyphenWerk füllen die Seite.
- **Marker und gerade Linie.** Der Marker bleibt in einer Wendung in der Spur. Eine Linie, die durch Halten gerade wird, bleibt so, bis der Stift abhebt; das Abheben setzt keinen Punkt mehr.
- **Zeilenerkennung im nativen Programm.** Die Erkennung einer Zeile läuft über fanotes-ocr statt über den bisherigen ONNX-Worker.
- **Suche springt zur Handschrift.** Ein Treffer in der unsichtbaren Transkription merkt sich die Höhe auf der Seite und scrollt dorthin.
- **Zweite Spalte schreibt mit.** Im Stiftmodus ist die fokussierte Spalte ein eigener Editor mit eigenem Verlauf und eigener Speicherung.
- **Abschnitte klappen auch den Text.** Der erste Handschrift-Abschnitt faltet die erste Überschrift, der zweite die zweite.
- **Sync-Konflikte bei Markdown.** In den Sync-Einstellungen vergleichst du die Fassungen und behältst die Serverfassung, die lokale Fassung oder führst beide zusammen. PDF und Tinte bleiben Kopien.
- **Handschriftmodell auf Wunsch.** Unter Sync kannst du die persönlichen GlyphenWerk-Beispiele als verschlüsselte Datei mitnehmen.
- **Ordner nur auf diesem Gerät.** Im Ordnermenü oder unter Sync bleiben große Bücher lokal, der Rest des Vaults synchronisiert weiter. Der Versionsverlauf kann zusätzlich mit.
- **Add-ons schreiben Tinte, erkennen, und erreichen Kalender und Hausaufgaben.** Neue Berechtigungen: `ink:write`, `recognition`, `calendar:read`, `calendar:write`, `homework:read`, `homework:write`.
- **Lernzeit.** Die stille Seitenstatistik wird lokal je Fach, als Tippzeit, Stiftzeit und Wochentag gezeigt.
- **Hausaufgaben im Kalender.** Ein Fälligkeitsdatum legt einen Termin im Kalender Hausaufgaben an. Erledigt wird er mit einem Haken.
- **Kalenderdatei und Erinnerung.** Der Kalender importiert und exportiert `.ics` und zeigt einen Hinweis, wenn ein Termin in den nächsten 15 Minuten beginnt.
- **macOS-Paket.** `npm run dist:mac` baut DMG und Zip für Apple Silicon und Intel. Bauen geht auf einem Mac; die Schritte stehen in `packaging/INSTALL_MAC.md`.
- **Französisch und bessere deutsche Zeilen.** Die Textsprache hat Französisch für Rechtschreibung und eine französische Nachkorrektur. Deutsche `ae`/`oe`/`ue`/`ss`-Verwechslungen werden auf ein bekanntes Wort mit Umlaut gezogen.
- **Nächster Schritt.** Der Mathe-Löser schreibt nur den nächsten Umformungsschritt in der eigenen Handschrift.
- **Lasso.** Ein Rahmen wählt Striche und verschiebt, kopiert, färbt oder löscht sie in einem Rückgängig-Schritt.
- **Randtranskript.** Die unsichtbare Erkennung steht am Rand. Ein Wort antippen korrigiert es, die Tinte bleibt.
- **Vorlagen.** Schule, UNI, Privat und Arbeit legen Vorlagen an; die Palette fügt Protokoll, Beweis, Cornell, Vokabeln, Tagebuch oder Besprechung ein.
- **Rückverweise.** Die Gliederung zeigt, welche Notizen mit einem Wiki-Link auf die offene Notiz zeigen.
- **PDF-Markierungen.** Ausgewählter PDF-Text wird an Seite und Zitat gehängt, übersteht Zoom und bleibt suchbar.
- **Versionen in der Gliederung.** Der Verlauf zeigt einen Textunterschied, ob Handschrift dabei ist, und stellt eine Fassung wieder her.
- **Karteikarten.** Lernfragen aus der Notiz werden mit Nochmal, Schwer, Gut und Leicht wiederholt. Der Plan bleibt in der Notiz.
- **Verbundene Handschrift bleibt lesbar.** Eine klare Addition wie `a + c` fällt nicht mehr in den Textmodus. Eine Null wird nicht mehr als Ü gelesen und Unendlich nicht als a. Ein trainiertes Wort wird nicht mehr von einem billigen Schnitt verdrängt, ein Apostroph in Buchstabengröße schlägt kein e, und ein verbundenes s kein c. GlyphenWerk bekommt nur den schon feststehenden Textanfang.
- **Englisch.** Dateibaum, Befehlssuche, Rechtschreibung, Tabs und Update-Hinweise mit Versionsnummer erscheinen auf Englisch, wenn die Oberfläche Englisch ist.
- **Die Handschrift bleibt beim Speichern.** Ein fehlgeschlagenes Lesen der Begleiterdatei gilt nicht mehr als leere Datei. Papier, Verknüpfungen, Sicherungen und Tinte werden in derselben Warteschlange geschrieben wie der Text. Schlägt das Schreiben der Begleiterdatei fehl, bleibt die Notiz ungespeichert. „Alte Notizen auf den aktuellen Standard“ übernimmt die vorhandene Handschrift.
- **Seitenstatistik bleibt in der Notiz.** Sie wird beim Öffnen aus der Begleiterdatei gelesen. Ein Lesefehler wird nicht als neue leere Statistik zurückgeschrieben. Umbenennen, Verschieben und ein Vault-Wechsel nehmen die laufende Sitzung mit oder verwerfen sie mit der Notiz.
- **Verlauf, Ordnerfarben, Fachbücher und Add-ons** ersetzen bei einem Lesefehler nicht mehr die vorhandene Datei durch eine leere Fassung.
- **Ein geleertes Kalenderfeld löscht den Kalender nicht.** Der letzte gespeicherte Name bleibt, und die Termine dieses Kalenders bleiben.
- **Arbeitsblätter folgen der wiederhergestellten Notiz.** Ändern sich die Marker im Text, lädt die Seite diese Blätter. Ein Blatt mit ungespeicherten Änderungen bleibt liegen.
- **Die Suche öffnet die Notiz der gefundenen Handschrift.** Sie hängt die Zeichnung nicht mehr an die gerade offene Notiz. Eine Zeichnung ohne Notiz kann weiter auf der offenen Notiz gezeigt werden.
- **PDF-Verlauf stellt den Text wieder her**, nicht die JSON-Begleiterdatei. Die Handschrift aus diesem Stand wird mit dem nächsten Speichern zurückgeschrieben.
- **Sync lädt Handschrift und Statistik neu**, wenn ein anderes Gerät die Begleiterdatei geändert hat und der Stift hier nichts Ungespeichertes hat.

## 2026.10.1

- **Kalender wie bei Notion.** Eine eigene Kalenderansicht (Tag, 3 Tage, Woche, Monat, Agenda) mit mehreren farbigen Kalendern, Ganztageszeile, Ziehen zum Anlegen, Verschieben und Verlängern, Wiederholungen, Suche, Minikalender und Verknüpfung zu Notizen und Tagesnotizen. Alles liegt lokal in `Kalender.md`.
- **Geteilte Ansicht und Hyprland: der Text bleibt stehen.** Wenn du zwei Notizen nebeneinander öffnest oder das Fenster unter Hyprland auf halbe Breite ziehst, rutscht die schon geschriebene Schrift nicht mehr von ihrem Papierpunkt. Die Textspalte behält ihre Blattbreite statt mit der Spalte zu schrumpfen, der Innenabstand folgt nicht mehr der Fensterbreite, und die Kamera bleibt auf denselben Papierpunkten — nur ein neues Ursprungspad darf die Schrift verschieben, und dann rückt die Kamera um genau dasselbe mit.

## 2026.9.22

- **Text in deine Handschrift: Schieber, Einfügen, Seite wächst, Buchstaben schwanken.** Die drei Regler Schriftgröße, Zeilenabstand und Natürliche Variation ändern Wert und Live-Vorschau, und Einfügen in das Textfeld setzt den Zwischenablage-Text ein — auch wenn der Stift auf einem Inline-Blatt aktiv ist; der Dialog zählt als Oberfläche, nicht als Tinte. Ein Text, der höher ist als das aktuelle Blatt, wird vollständig gesetzt, indem die Seite bis zur bestehenden Schreibgrenze wächst, statt „Der Text passt nicht auf diese Seite“ zu zeigen. Nur am Anschlag selbst wird blockiert. Bei der Voreinstellung der Variation haben wiederholte Buchstaben leicht unterschiedliche Höhen und sitzen nicht auf einer Linie; Variation 0 bleibt gleichmäßig. Die Tinte kommt weiter aus deinen GlyphenWerk-Vorlagen. GitHub-PRs #30 (stille Seitenstatistik / Zoom ohne Ruckeln), #31 (eigene Kamera je Spalte), #32 (Add-on-Store), #33 (Sync) und #34 (einklappbare Handschrift-Abschnitte).
- **Einklappbare Abschnitte beim Handschreiben.** Im Stiftmodus fügt „Abschnitt“ mit einem Tipp auf das Blatt eine Titelzeile ein — alles darunter rückt nach unten, nichts wird überdeckt. In die Kopfzeile schreibst du den Titel von Hand (etwa „Aufgabe 3“), darunter hat der Abschnitt beliebig viel Platz: Wer nahe an den nächsten Titel schreibt, schiebt ihn samt allem Folgenden weiter nach unten. Der Pfeil am linken Rand klappt den Inhalt ein — die Tinte des Abschnitts verschwindet, der Rest der Seite rückt nach oben — und wieder aus, exakt an die alte Stelle. Abschnitte werden mit der Stiftebene gespeichert; das × in der Kopfzeile löst einen Abschnitt auf und lässt die Tinte liegen. Ein- und Ausklappen setzt den Verlauf von Rückgängig zurück, weil verschobene Striche sonst an falscher Stelle wiederkämen. PDF-Notizen bieten keine Abschnitte, ihre Tinte gehört zur Seite darunter; auf Textnotizen bewegen Abschnitte nur die Handschrift, nicht den getippten Text.
- **Sync: deine Notizen auf allen Geräten, Ende-zu-Ende verschlüsselt.** Unter Einstellungen → Sync (oder Strg+P → „Sync einrichten“) legst du mit E-Mail-Adresse und Passwort ein Konto an; jedes weitere Gerät meldet sich damit an und holt den ganzen Tresor — Notizen, `.famd`-Begleiter, PDFs, Bilder, Ordnerfarben und Fachbücher. Danach läuft der Abgleich von selbst: 2,5 Sekunden nach jeder Änderung, jede Minute, beim Zurückkehren ins Fenster und sobald das Netz wieder da ist; ein Eintrag in der Statusleiste zeigt Stand, Fehler und Konflikte, „Jetzt synchronisieren“ steht in der Palette. Aus dem Passwort wird auf dem Gerät ein Schlüssel abgeleitet (PBKDF2, 600 000 Runden), der einen zufälligen Tresorschlüssel einpackt; jede Datei wird mit AES-256-GCM verschlüsselt, ihr Name durch einen HMAC ersetzt. Der Server speichert nur Chiffrate, zufällige Kennungen, eine Scrypt-Ableitung des Anmeldeschlüssels und die Geräteliste — er kann weder Inhalte noch Dateinamen lesen, und deshalb lässt sich ein vergessenes Passwort auch nicht zurücksetzen. Wird dieselbe Datei auf zwei Geräten geändert, gewinnt die zuerst hochgeladene Fassung den Pfad und die andere bleibt als „(Konflikt Gerät Datum)“-Kopie erhalten; eine offene, ungespeicherte Notiz wird nie von außen überschrieben. Geräte lassen sich einzeln abmelden, ein Passwortwechsel meldet alle anderen Geräte ab, das Konto kann samt allen Serverdaten gelöscht werden. Die Web-Version synchronisiert genauso; Sitzung und Tresorschlüssel liegen auf dem Desktop im Schlüsselbund des Systems. Unterlagen: `docs/SYNC.md`.
- **Add-on-Store: Erweiterungen aus GitHub, ohne FaNotes-Update.** Ein neuer Add-on-Store (Strg+P → „Add-on-Store“ oder Einstellungen → Add-ons) liest das offene Verzeichnis `Nikoheld/FaNotes-Addons`: Wer ein Add-on beisteuern will, legt dort einen Ordner mit `manifest.json`, `main.js` und `README.md` an und öffnet einen Pull Request — nach dem Merge baut das Repository seinen Index selbst neu, und das Add-on erscheint bei allen Nutzern im Reiter „Entdecken“ mit Suche, Kategorien, README, Berechtigungen und Prüfsumme. Installierte Add-ons lassen sich an- und abschalten, neu starten, aktualisieren (auf Wunsch automatisch beim Start) und entfernen; ein Reiter „Entwickeln“ lädt ein eigenes Add-on aus lokalen Dateien und zeigt sein Protokoll. Add-ons erreichen FaNotes über ein einfaches `fanotes`-Objekt: Notizen lesen, schreiben, anlegen und suchen, den Editor steuern, Handschrift und Seitenstatistik lesen, Befehle in die Palette hängen, Panels aus Bausteinen (Überschrift, Text, Markdown, Knopf, Eingabe, Auswahl, Liste, Fortschritt) im neuen Dock rechts zeigen, Einträge in die Statusleiste setzen, Hinweise und Dialoge öffnen, auf Ereignisse wie Notizwechsel, Speichern oder Stiftstriche reagieren, eigene Daten ablegen und — mit eigener Berechtigung und Host-Liste — https-Anfragen stellen. Jedes Add-on läuft in einem eigenen Web Worker ohne Zugriff auf Oberfläche, Dateien oder Netz; jeder Aufruf wird gegen die Berechtigungen aus dem Manifest geprüft, begrenzt (240 Aufrufe je Sekunde, 30 Sekunden je Aufruf) und überwacht: ein Add-on, das hängt, acht Fehler in einer Minute macht oder FaNotes flutet, wird gestoppt und deaktiviert — FaNotes selbst läuft weiter. Die vollständige Dokumentation mit Beispielen liegt im Add-on-Repository.
- **Geteilte Ansicht: jede Seite hat ihre eigene Kamera.** Bisher teilten sich beide Spalten einen Zoom — wer links hineinzoomte, zoomte rechts mit, und das Öffnen der zweiten Spalte setzte den Zoom der ersten zurück. Jetzt zoomt Strg+Mausrad nur das Blatt unter dem Zeiger; Strg++ / Strg+- / Strg+0, Esc und die Trackpad-Geste gelten für die zuletzt berührte Spalte. Die Handschrift-Vorschau der zweiten Spalte wird beim Zoomen in der neuen Größe nachgezeichnet statt als 1×-Bild gestreckt, und die Spaltenbreiten und der Trenner liegen auf ganzen Gerätepixeln, damit der Text der zweiten Spalte nicht auf einem halben Pixel weich gezeichnet wird.
- **Der Aufklapp-Pfeil neben Überschriften sitzt wieder richtig.** Die Falt-Spalte links vom Text war um einen Absatz nach unten verschoben (ein doppelter Innenabstand): Der Pfeil erschien unter der Überschrift statt daneben, und ein Klick traf die falsche Zeile — deshalb tat er nichts. Der Pfeil steht jetzt neben seiner Überschrift, klappt den Abschnitt ein und aus, und der weiße Streifen ohne Punkte, den die Spalte über das Raster legte, ist weg.
- **Statistik still in der `.famd`:** Die Statusleiste und die Gliederung zeigen nicht mehr „Auf der Seite 29 min 0 s“. Stattdessen führt jede Notiz ihre Statistik leise in der Begleiterdatei: wann sie erstellt, geändert, zuerst und zuletzt geöffnet, zuletzt geschlossen und gespeichert wurde; wie oft geöffnet und gespeichert; wie lange du auf der Seite warst (gesamt, mit Fenster im Vordergrund, längste und letzte Sitzung, je Stunde und Wochentag, an welchen Tagen); was du getippt hast (Tastenanschläge, geschriebene und gelöschte Zeichen, fertige Wörter, Zeilen, Einfügungen, Autokorrekturen, angenommene Vorschläge, Rückgängig/Wiederholen, Tippzeit und Tippschübe); was du von Hand geschrieben hast (Stift-auf-Papier-Zeit, Schreibzeit mit kurzen Pausen, Schübe, Striche, Punkte, Strichlänge in Millimetern, längster Strich, Handschrift- und Kunststriche, radierte Striche, Farben, Pinsel, aktueller Stand der Stiftebene) und wie das Dokument aussieht (Wörter, Zeichen, Zeilen, Absätze, Überschriften, Links, Bilder, Aufgaben und erledigte Aufgaben, Code- und Formelblöcke, Tabellen, Zitate, Listenpunkte, Lesezeit, Höchststand an Wörtern, hinzugefügte und entfernte Wörter). Geschrieben wird beim Speichern, beim Verlassen und Schließen der Notiz, beim Beenden und sonst alle 90 Sekunden — ohne dass „Speichern …“ aufblinkt. Der Sekundentakt der Statistik zeichnet dabei nicht mehr die ganze Oberfläche neu.
- **Zoom ohne Ruckeln:** Ein Mausrad- oder Trackpad-Zoom kommt als Schub vieler kleiner Schritte. Bisher baute jeder Schritt die komplette Stiftleiste samt Werkzeugen neu auf und zeichnete die ganze Handschrift in eine zoomgroße Fläche — auf einer vollen Seite mehrfach pro Schub. Jetzt folgt die Stiftebene der Kamera direkt, ohne Neuaufbau, und schärft die Tinte einmal nach, wenn der Schub abgeklungen ist; die Zwischenschritte skaliert das Blatt selbst. Auf einer Seite mit 200 Strichen sinkt die Skriptzeit eines Zoomschubs um rund drei Viertel, die Bildfolge bleibt bei 60 Bildern pro Sekunde.

## 2026.9.21

- **Handschrift und Text können nicht mehr verloren gehen:** Ein Strich, der während des Speicherns gezogen wurde, fiel bisher aus der Seite, weil das Speichern die Seite danach als sauber markierte — jetzt wird so lange nachgeschrieben, bis eine Speicherung den letzten Stand gesehen hat, und ein Stift, der beim Notizwechsel oder Schließen noch auf dem Blatt liegt, wird vorher als Strich übernommen. Stilles Speichern im Hintergrund meldet Fehler sichtbar und versucht es erneut; ein verlorener Grafikkontext malt die Tinte aus dem Modell neu statt ein leeres Blatt zu zeigen. Text- und Tintenspeicherung schreiben die `.famd`-Datei nacheinander statt gleichzeitig, sodass die eine nicht mehr den Stand der anderen überschreibt, und eine fehlgeschlagene Tinten-Einbettung gilt als Fehler, damit die Seite ungespeichert bleibt. Getippter Text wird unter der Notiz verbucht, in der er getippt wurde — auch wenn du sofort danach die Notiz wechselst — und der Editor behält noch nicht gesicherte Tastenanschläge, statt sie durch einen veralteten Stand zu ersetzen. Die Web-Version fragt vor dem Verlassen der Seite, wenn etwas ungespeichert ist.
- **Geteilte Ansicht:** Zwei Notizen nebeneinander oder untereinander. Strg+\ öffnet die zweite Spalte mit der zuletzt besuchten anderen Notiz (oder schließt sie), Umschalt+Klick oder Umschalt+Enter in der Dateileiste, im Tab-Menü und im Schnellwechsel öffnen eine Notiz rechts. Der Trenner lässt sich ziehen (Doppelklick: 50/50, Pfeiltasten: in Schritten, Pos1/Ende: Anschlag, Enter: Ausrichtung wechseln), die Kopfzeile der zweiten Notiz tauscht die Seiten (Strg+Umschalt+\), stellt um auf untereinander, holt die Notiz als einzige in den Vordergrund oder schließt die Teilung. Die zweite Spalte zeigt die gespeicherte Handschrift der Notiz deckungsgleich zum Text; die Spalte mit dem Fokus ist markiert. Umbenennen, Verschieben und Löschen folgen der zweiten Notiz, und Aufteilung, Ausrichtung und Verhältnis bleiben über Neustarts erhalten.
- **Navigation wie im Browser:** Ein Verlauf der besuchten Notizen mit Zurück und Vorwärts (Alt+← / Alt+→, die Daumentasten der Maus, zwei Knöpfe in der Tab-Leiste) ersetzt den bisherigen Zurück-Knopf, der nur nach einem Link funktionierte. Strg+1 … Strg+8 wechseln zum Tab an dieser Stelle, Strg+9 zum letzten, Strg+Umschalt+T öffnet den zuletzt geschlossenen Tab wieder. Tabs lassen sich mit der Maus umsortieren und anheften; angeheftete Tabs bleiben vorn, schmal und ohne Schließen-Kreuz. Ein Rechtsklick auf einen Tab bietet Rechts öffnen, Anheften, Schließen, Andere schließen, Rechts davon schließen, Pfad kopieren und Im Dateimanager zeigen. Offene Tabs, ihre Reihenfolge, angeheftete Tabs, die aktive Notiz und die Teilung kommen nach einem Neustart zurück — auch beim allerersten Start nach der Einrichtung.
- **Neue Zeile bleibt neue Zeile:** Wer im Tastaturmodus mit Enter eine leere Zeile begann, landete nach dem automatischen Speichern wieder am Ende der letzten Zeile mit Text — das Speichern schrieb den am Ende gekürzten Text in den Editor zurück, und der Cursor wurde auf die kürzere Länge gestutzt. Der Editor behält jetzt den Text genau so, wie er getippt wurde, und wenn eine Notiz von aussen ersetzt wird, wird nur die geänderte Stelle ausgetauscht, sodass der Cursor mitwandert statt zu springen.
- **Autokorrektur und Vorschläge:** Die Rechtschreibprüfung unterstreicht nicht mehr nur, sie hilft. Ein eindeutiger Tippfehler wird ersetzt, sobald du das Wort mit Leerzeichen, Satzzeichen oder Enter abschliesst (teh → the, Hasu → Haus) — vertauschte, doppelte oder fehlende Buchstaben, Nachbartasten auf der QWERTZ-Tastatur und vergessene Umlaute; ein blosser Buchstabentausch, ein Wort mit zwei ähnlich guten Kandidaten, Namen, Abkürzungen, camelCase, Code, Formeln, Links und Tags bleiben unangetastet. Das korrigierte Wort ist kurz gepunktet unterstrichen; Rückschritt direkt danach stellt dein Wort wieder her und merkt sich, dass du es so willst, Strg+Z nimmt genau die Korrektur zurück. Rechtsklick oder Strg+. auf ein unterstrichenes Wort öffnet Vorschläge (auch für zusammengesetzte Wörter und ein vergessenes Leerzeichen wie „auchdas“), „Ignorieren“ für diese Sitzung und „Zum Wörterbuch hinzufügen“ — Wörter im eigenen Wörterbuch werden nie mehr unterstrichen. Die Autokorrektur lässt sich in den Einstellungen unter „Editor“ abschalten; die Wortlisten laden erst, wenn die Notiz offen ist, damit der Start gleich schnell bleibt.
- **Dateileiste, Schnellwechsel und Pfadleiste:** In der Dateileiste bewegen ↑/↓ durch die sichtbaren Zeilen, Pos1/Ende springen an Anfang und Ende, ← und → klappen Ordner zu und auf oder wechseln zur Elternzeile, Entf löscht den markierten Eintrag (mit Rückfrage), und die aktive Notiz wird beim Öffnen in den sichtbaren Bereich gerollt. Aufgeklappte Ordner bleiben je Tresor gemerkt. Strg+O öffnet den Schnellwechsel: Tippen filtert alle Notizen unscharf nach Titel und Pfad, zuletzt geöffnete stehen vorn, Enter öffnet, Umschalt+Enter öffnet rechts. Die Statusleiste zeigt den Pfad der aktiven Notiz als Brotkrumen; ein Klick auf einen Ordner zeigt ihn in der Dateileiste.
- **Update sagt, was das Schul-WLAN blockiert:** Scheitert die Prüfung oder der Download, schreibt FaNotes den Vorgang ins Update-Protokoll (`updates/download-failures.log`) und zeigt unter Einstellungen → Updates, was dazwischenliegt: Umleitung auf eine Anmeldeseite, HTTP-Filter, ersetzte HTML-Sperrseite, HTTPS-Proxy mit fremdem Zertifikat, DNS ins Schulnetz, abgebrochene Verbindung oder Zeitüberschreitung.

## 2026.9.20

- **Lineal, Geodreieck und Zirkel wie auf dem Schreibtisch:** Die drei Zeichenhilfen im Stiftmodus sind neu gebaut und rechnen in echten Millimetern des Blatts. Das Lineal hat jede Länge von 5 bis 50 cm (Griff am linken Ende, Feld oder Vorgaben), trägt eine Zentimeter- oder Zoll-Skala und zeichnet an beiden Kanten; während du ziehst, liest eine kleine Blase Länge und Winkel der Kante ab. Das Geodreieck ist ein echtes Geodreieck: Die lange Kante ist die Zeichenkante mit Skala ab der Mitte (links negativ, rechts positiv), am Mittelpunkt sitzt der doppelte Winkelmesser 0–180°, die beiden Schenkel zeichnen im 45°-Winkel, im Dreieck liegen Parallelen-Hilfslinien, und mit F (oder dem Griff) klappt die Spitze auf die andere Seite. In der Nähe des Lineals legt es sich von selbst mit der Kante bündig oder mit einem Schenkel senkrecht an und gleitet daran entlang — Parallelen und Senkrechte wie mit Lineal und Dreieck auf Papier (Alt beim Ziehen: nicht anlegen). Der Zirkel rastet mit der Nadel an Lineal und Geodreieck ein, misst den Radius am gelben Punkt auch an Kanten ab („Maß übertragen“ mit gesperrtem Radius), zeichnet am grünen Punkt Bögen im Winkelraster oder per Taste 30°, 45°, 60°, 90°, 180°, 270° und ganze Kreise, im oder gegen den Uhrzeigersinn, optional mit einem Kreuz im Mittelpunkt — und ein Bogen bleibt auch dann rund, wenn das Blatt erst für ihn wachsen muss.
- **Zeichenhilfen mit Optionen:** Ein Feld „Optionen“ in der Stiftleiste öffnet die Karte „Zeichenhilfen“: Einheit (cm oder Zoll), Winkelraster (frei, 1°, 5°, 15°, 45°), Magnetstärke (aus, schwach, normal, stark), durchsichtige Werkzeuge, und je Werkzeug Länge, Größe, Winkel, Radius, Radius sperren, Mine-Stellung, Spiegeln, Parallelen, Anlegen, Mittelpunkt markieren, Bogenrichtung sowie Fixieren, In die Blattmitte holen und Ausblenden. Zahlen kannst du tippen oder mit Vorgaben setzen; die Einstellungen bleiben über Neustarts erhalten, die Werkzeuge liegen dort, wo du sie in dieser Sitzung abgelegt hast. Pfeiltasten verschieben das zuletzt berührte Werkzeug um 1 mm (Umschalt: 10 mm), Q/E drehen es. Der Stift zeichnet auch dann an der Kante, wenn er bis 6 mm innerhalb des Werkzeugkörpers aufsetzt; weiter innen verschiebt er es. Die Werkzeuge waren auf nicht quadratischen Blättern verzerrt gedreht und ihre Fangkanten lagen neben der gezeichneten Kante — die Drehung rechnet jetzt in Millimetern, die Werkzeugebene deckt sich mit dem Blatt statt mit dem Kamerarand, und ein neues Werkzeug erscheint immer ganz auf dem Blatt. Alle Beschriftungen, Blasen und Meldungen gibt es auch auf Englisch.
- **Text bleibt beim Zoomen scharf und in Form:** Das Blatt wird beim Zoomen nicht mehr schmaler umbrochen — Prozentbreiten werden mit dem Zoom multipliziert, sodass die Kamera das fertige Layout als Ganzes vergrößert. Schrift dehnt oder staucht sich nicht mehr, PDF-Seiten schrumpfen nicht zurück auf die Fensterbreite, und Tinte bleibt auf ihren Buchstaben. Die Zeilenleiste des Editors scrollt mit dem Text mit, statt beim seitlichen Schwenken über die ersten Buchstaben zu liegen. Unter Hyprland mit `force_zero_scaling` rendert FaNotes mit dem echten Monitor-Faktor aus `hyprctl` statt fest mit 2 (`FANOTES_DEVICE_SCALE` und `GDK_SCALE` werden beachtet); ohne `force_zero_scaling` weist das Protokoll auf die unscharfe Compositor-Skalierung hin.
- **Jede Notiz merkt sich ihre Kamera:** Zoom und der Papierpunkt unter der Bildmitte kommen beim erneuten Öffnen und nach einem Neustart zurück — du machst genau dort weiter, wo du aufgehört hast. Getippte Notizen verankern sich an der Zeile am oberen Rand, damit die Stelle auch bei langen Dokumenten stimmt. Jede eigene Eingabe übernimmt die Kamera sofort; ein Sprung aus der Gliederung oder Suche wird nicht mehr zurückgesetzt. Der Editor doppelt die Scrollposition unter Zoom nicht mehr (CodeMirror 6.43.11).
- **PDF ohne Flackern und ohne leeren Rand:** PDF-Seiten werden doppelt gepuffert gemalt — das nächste Bild entsteht in einer verdeckten Fläche und wird erst fertig eingetauscht, sodass Scrollen und Zoomen keine Seite mehr weiß blitzen lassen. Eine PDF öffnet auf Fensterbreite; Breite, Seite und ± in der Leiste bewegen die Kamera statt die Spalte umzubauen (Tinte bleibt 0–1 des Blatts), Breite und Seite folgen der Fenstergröße, ein eigener Zoom und eine gemerkte Kamera werden nicht neu eingepasst. Der Raum um die Seiten hat eine Farbe, und der Ladeplatzhalter lässt die Spalte nicht mehr um 220 px springen.
- **Löschen fragt in einer eigenen Karte:** Der Bestätigungsdialog hat sein eigenes Layout statt des Einstellungsrasters, Escape bricht ab, der Fokus bleibt im Dialog und Tab wechselt nur zwischen den beiden Knöpfen.
- **Marker ohne Streifen:** Durchscheinende Pinsel (Marker, Textmarker, Aquarell) werden als eine Form gemalt und dann mit ihrer Deckkraft aufgelegt, statt Segment für Segment übereinander — keine Nähte, Kerben oder dunklen Überlappungen mehr in der Linie.
- **Radiertes bleibt radiert:** Ein radierter Strich kommt nicht mehr zurück. Eine leer radierte Seite wird gespeichert statt als „nichts zu speichern“ übersprungen, und die erste Speicherung einer Notiz lädt nicht mehr ihren eigenen Stand zurück über das, was du seither radiert hast.
- **Englische Oberfläche vollständig:** Zeitstempel in der Statusleiste, die Hinweise zu Stift- und Tabletttasten und die GlyphenWerk-Aufforderung „Schreibe …“ erscheinen auf Englisch.
- **Handschrift bleibt beim Notizwechsel erhalten:** Gespeicherte Handschrift ist nach dem Wechsel zu einer anderen Notiz und zurück wieder da — auch im Tastaturmodus, in dem sie bisher gar nicht geladen wurde. Die Stiftebene wächst beim Öffnen nur bis zum Blatt statt bis zum Blatt plus Kamerarand; dieses endlose Wachsen ließ sie beim Notizwechsel abstürzen. Eine Notiz zeigt und speichert nur ihre eigene Tinte: Die Tinte der vorigen Notiz konnte für einen Moment auf dem neuen Blatt liegen und unter der falschen Notiz gespeichert werden. Eingebettete Tinte behält die Kennung ihrer Notiz, sodass der Stift nicht auf einer alten Kopie der Seite weiterschreibt, und nach dem Wechsel im Tastaturmodus nimmt er sofort wieder Eingaben an.
- **Tinte sitzt nach dem Wachsen des Blatts an derselben Stelle:** Die Seite wird mit dem Blatt gespeichert, auf das die Striche bezogen sind, die Tintenfläche wird in Blattpixeln statt in Prozent positioniert, und die Striche werden vor jedem Neuzeichnen an das gewachsene Blatt angepasst. Wächst das Blatt um eine Textzeile oder auf die Fensterhöhe, rutscht die Handschrift nicht mehr und erscheint beim erneuten Öffnen nicht mehr zusammengeschoben.

## 2026.9.19

- **Neue Notiz bleibt Text:** Beim Anlegen und Speichern erscheint die `.famd`-Begleiter-JSON nicht im Editor. Sichtbar bleibt nur der Markdown-Text; die Statistik liegt in der Begleiterdatei.

## 2026.9.18

- **Schreiben ohne Ruckeln:** Der laufende Strich wird nicht mehr bei jeder Stiftprobe komplett gelöscht und neu gemalt — nur sein letztes Stück wird ergänzt, einmal pro Eingabe statt pro Probe. Die Live-Ebene ist nur noch so groß wie der sichtbare Ausschnitt plus Rand und folgt dem Stift; ihre Bitmap wird schon beim Anlegen bereitgestellt, damit der erste Stiftkontakt sofort zeichnet. Die Tintenflächen werden nie mehr zurückgelesen, sodass Chromium sie auf der Grafikkarte belässt — unter Windows wie unter Linux/Hyprland. Beim Abheben wird die Seite nicht mehr komplett neu gezeichnet.
- **Englische Oberfläche leichter:** Zusammengesetzte Texte werden einmal übersetzt und gemerkt, statt bei jeder Änderung die ganze Regelkette zu durchlaufen.

## 2026.9.17

- **Tinte steht beim Scrollen und Wachsen fest:** Die Handschrift bleibt auf ihrem Papierpunkt — ohne das kurze Bild, in dem sie versetzt erschien und zurücksprang. Der Tintenausschnitt wird in Blattpixeln geplant und im selben Schritt wie sein Rahmen neu gezeichnet; beim Verschieben wird die Bitmap kopiert statt neu gemalt. Ganz unten auf dem Blatt kann wieder geschrieben werden, auch nach dem Scrollen bis zum Ende und bei Zoom.

## 2026.9.16

- **Tinte bleibt beim Wachsen stehen:** Wenn das Blatt beim Schreiben am Rand wächst, rutscht oder dehnt sich die Handschrift nicht mehr — auch nicht beim Scrollen danach. Die Tintenfläche wird nach dem Wachsen wieder neu gezeichnet und behält die Blattbreite, statt der alten Bitmap zu folgen. Radieren, Rückgängig und erneutes Öffnen zeigen die Tinte an derselben Stelle. Beim Zoom wächst das Blatt um einen Schritt statt bis zum Anschlag.
- **Send Data kommt an:** Die Seite nimmt Send-Data-Pakete unter `/api/v1/send-data` an, statt sie mit 405 zu verwerfen. Nginx und der Dienst speichern nur den begrenzten Linux/Hyprland-Kontext.
- **PDF öffnet auch hochkant in der Mitte:** Eine hohe PDF-Seite, die nur nach unten übersteht, liegt beim Öffnen in der Bildmitte. Es reicht nicht mehr, nur die Breite zu prüfen.
- **Jede Seite hat Statistik:** Jede Notiz merkt sich, wann sie erstellt und geändert wurde und wie lange du auf der Seite warst. Das siehst du in der Gliederung und unten in der Leiste.
- **Alte Notizen scharf umstellen:** In den Einstellungen gibt es „Alles umstellen“. Vorhandene Handschrift kommt auf den aktuellen scharfen Standard. Text, Tinte, Arbeitsblätter und Statistik bleiben erhalten — es wird zuerst eine Kopie geprüft.
- **Löschen fragt in FaNotes:** „Wirklich löschen?“ kommt als FaNotes-Dialog in der Mitte, nicht mehr als Hyprland-Fenster oben in der Ecke. Mit Send Data merkt FaNotes die Hyprland-Umgebung und nutzt genau diesen Dialog.
- **PDF öffnet in der Mitte:** Beim Öffnen einer PDF-Notiz liegt die Seite in der Mitte des Bildes. Du musst nicht erst zum Blatt scrollen.

## 2026.9.15

- **Schrift bleibt beim Randmalen stehen:** Wenn das Blatt am Rand wächst, rutscht die getippte Schrift nicht mehr visuell weg. Im selben Schritt wird die Zeichenfläche so aktualisiert wie nach dem Radieren von Geistertinte — die Schrift sitzt im nächsten Bild wieder auf ihrem Papierpunkt, ohne die Batterie mit einer Dauerschleife zu belasten.

## 2026.9.14

- **Notizwechsel ohne Stift bleibt leicht:** Beim schnellen Wechseln — auch zu .famd — wird die schwere Stiftebene nicht nachgeladen. Die Oberfläche laggt nicht und bleibt klickbar.

## 2026.9.13

- **Notizwechsel bleibt klickbar:** Beim schnellen Wechseln — auch zu .famd — laggt die Oberfläche nicht mehr und fängt keine Klicks. Die Stiftebene sitzt erst, wenn die Notiz bereit ist; ohne Stift kann sie Tastatur, Leiste und Notizen nicht blockieren.

## 2026.9.12

- **Stiftebene bleibt beim Notizwechsel:** Wenn der Stift an ist und du die Notiz wechselst, bleibt die Handschrift-Ebene. Ein abgehängtes Leisten-Ziel stürzt sie nicht mehr ab.

## 2026.9.11

- **Stiftebene stürzt nicht mehr ab:** Beim Wechseln leerer Notizen und An- und Ausschalten des Stifts bleibt die Handschrift-Ebene. Sie fällt nicht mehr auf „Die Stiftebene ist abgestürzt“ zurück.
- **Hinweise verschwinden von selbst:** „Durchkritzeln erkannt“ und „Form erkannt“ bleiben nicht kleben. Sie gehen nach kurzer Zeit weg — oder sofort über Schließen.

## 2026.9.10

- **Schrift kann nicht verrutschen:** Getippte Schrift bleibt auf denselben Papierpunkten. Schwenken, Verlängern, extra Kameraraum, verschachtelte Editor-Ebene und Nachwachsen können sie nicht bewegen. Nur ein neues Ursprungspad darf sie verschieben — und die Kamera rückt um genau dasselbe mit.

## 2026.9.9

- **Schrift kann nicht mehr verrutschen, wenn das Blatt wächst:** Schwenken, Verlängern, Ursprungspad und extra Kameraraum lassen die schon vorhandene Schrift auf denselben Papierpunkten. Nur ein neues Ursprungspad darf sie verschieben — und die Kamera rückt um genau dasselbe mit.

## 2026.9.8

- **Schrift bleibt stehen, wenn das Blatt grösser wird:** Wenn du das Blatt unten erweiterst, bleibt die schon vorhandene Schrift auf denselben Papierpunkten — auch nach einem schon gesetzten Ursprung. Sie rutscht nicht mehr geisterhaft weg.

## 2026.9.7

- **Schrift bleibt stehen, wenn das Blatt unten wächst:** Wenn du das Blatt schwenkst und unten mehr Papier aufmachst, bleibt die schon vorhandene Schrift auf denselben Papierpunkten. Die Kamera rutscht beim Verlängern nicht.

## 2026.9.6

- **Schrift bleibt beim Scrollen stehen, auch wenn das Blatt schon gewachsen ist:** Wenn du das Blatt schwenkst und es unten weiterwächst, bleibt die schon vorhandene Schrift auf denselben Papierpunkten. Ein schon gesetzter Ursprung wird nicht noch einmal angewendet.

## 2026.9.5

- **Schrift bleibt beim Scrollen und am Rand stehen:** Wenn du das Blatt schwenkst oder links am Rand schreibst, bleibt die schon vorhandene Schrift auf denselben Papierpunkten. Extra Kameraraum danach verschiebt den Text nicht mehr.

## 2026.9.4

- **Schrift bleibt am linken Rand stehen:** Wenn du links am Blatt schreibst und das Blatt wächst, bleibt die schon vorhandene Schrift auf denselben Papierpunkten. Auch wenn danach extra Kameraraum dazukommt, rutscht der Text nicht mehr.

## 2026.9.3

- **Schrift bleibt beim Scrollen stehen:** Wenn du das Blatt schwenkst, bleibt die getippte Schrift auf denselben Papierpunkten. Auch wenn das Blatt dabei weiterwächst, rutscht der Text nicht mehr hoch und runter.

## 2026.9.2

- **Fehlerbericht sieht Geistertext:** Wenn Schrift kurz wegrutscht und dann wieder an denselben Papierpunkt springt, merkt sich der Fehlerbericht das. Dazu gehören Textlage, Blatt, Kamera und die verschachtelte Editor-Ebene — zusammen mit Stift, Ursprung und Sprungfilter.

## 2026.9.1

- **Stift springt nicht mehr beim Malen:** Wenn du mit dem Stift oben am Blatt anfängst und nach unten ziehst, bleibt die Linie zusammen. Vorhandene Schrift, Tinte und die Kamera rutschen nicht. Fehlerberichte merken sich jetzt Blattgröße, Ursprung, Kamera und ob das Blatt gewachsen oder ein Sprung gefiltert wurde.

## 2026.8.77

- **Lineatur bleibt unter der Schrift:** Wenn du in eine Ecke des Blatts schreibst, rutscht der Text nicht mehr über die Linien. Die Lineatur wandert mit dem Ursprung mit — Schrift, Tinte und Gitter bleiben zusammen.

## 2026.8.76

- **Ecken schreiben verschiebt die Schrift nicht:** Wenn du in eine Ecke des Blatts schreibst, bleibt die schon vorhandene Schrift auf den Linien. Das Blatt wächst weiter — der Text rutscht nicht.

## 2026.8.75

- **Handschrift bleibt bei 500% Zoom scharf:** Auch wenn du von der normalen Ansicht weit reinzoomst, bleibt die Tinte klar. Sie wird nicht pixelig und dick.

## 2026.8.74

- **Handschrift bleibt bei 500% Zoom scharf:** Weit reinzoomen macht Tinte und PDF-Schrift nicht pixelig. Die Linie bleibt klar — auch bei 500%.

## 2026.8.73

- **Lange Linie nach unten verschiebt die Schrift nicht:** Wenn du mit dem Stift eine lange Linie nach unten ziehst, bleibt die schon vorhandene Schrift auf den Linien. Das Blatt wächst unten weiter — der Text rutscht nicht mit.

## 2026.8.72

- **Vorhandene Schrift bleibt beim Schreiben stehen:** Wenn du mit dem Stift am Rand des Blatts schreibst, wächst das Blatt weiter. Die schon vorhandene Schrift bleibt auf den Linien — sie rutscht nicht mehr weg.

## 2026.8.71

- **Handschrift auf PDF bleibt auf dem Blatt:** Die Tinte liegt auf der PDF-Seite, nicht im extra Kameraraum. Beim Scrollen rutscht sie nicht weg und springt nicht zurück.

## 2026.8.70

- **PDF-Schrift bleibt scharf und sitzt fest:** Auf einem PDF ist die Schrift nicht mehr pixelig und dick. Beim Scrollen bleibt die Handschrift genau auf dem Blatt — sie rutscht nicht weg und springt nicht zurück.

## 2026.8.69

- **Reinzoomen vergrössert die Schrift mit dem Blatt:** Beim Hineinzoomen bleibst du auf dem Papierpunkt, wo die Schrift steht. Du zoomst in den Text hinein wie in OneNote — Lineatur, Tinte und Schrift bleiben zusammen und rutschen nicht weg.

## 2026.8.68

- **Schärfere Schrift auf PDF:** PDF-Seiten und Handschrift bleiben auf HiDPI-Bildschirmen scharf. Reinzoomen macht die Schrift nicht mehr pixelig und dick.

## 2026.8.67

- **PDF im Stiftmodus:** Auf einem PDF kannst du wieder schreiben. Die Leiste mit Werkzeugen und Piktogrammen bleibt sichtbar.

## 2026.8.66

- **Linie sitzt am Stift:** Im Stiftmodus liegt die gezeichnete Linie wieder unter dem Stift, nicht viel weiter oben auf dem Blatt.

## 2026.8.65

- **Reinzoomen verschiebt die Schrift nicht mehr:** Beim Hineinzoomen bleibt die Schrift genau dort, wo du sie geschrieben hast. Tinte und Linien bleiben zusammen — der Schreibpunkt rutscht nicht aus dem Bild.

## 2026.8.64

- **Schnell scrollen verschiebt den Text nicht mehr:** Beim schnellen Schwenken bleibt die Schrift auf den Linien. Nur das Blatt bewegt sich — der Editor zieht den Text nicht hinter dem Caret her.

## 2026.8.63

- **Text bleibt beim schnellen Scrollen stehen:** Auch wenn du das Blatt schnell schwenkst, bleibt die Schrift auf den Linien. Nur das Blatt bewegt sich — der Text rutscht nicht mehr mit.

## 2026.8.62

- **Blatt wächst mit dem Stift:** Schreiben ganz rechts oder unten macht das Blatt weiter als das Fenster. Vorhandene Schrift bleibt stehen. Der Editor bleibt beim Tippen und Scrollen stabil.

## 2026.8.61

- **Unbegrenztes Blatt wie in OneNote:** Die Schreibfläche hat keine feste Seitengröße. Schreiben am Rand macht das Blatt weiter — auch links und oben — und vorhandene Schrift bleibt stehen. Du kannst ein Stück ins Leere schwenken, aber nicht ins Unendliche; der Schwenkraum wächst mit, wenn du weiter schreibst.

## 2026.8.60

- **Ein Canvas:** Das Stift-Overlay deckt Blatt und schwarze Bühne. Die Linie liegt auf dem Blatt. Links und oben endet es; rechts und unten wächst es weiter.

## 2026.8.59

- **Linie beim Zeichnen:** Im Stiftmodus malt der Stift wieder eine sichtbare Linie auf der Markdown-Notiz.
- **Blatt links und oben:** Das Blatt hat links und oben eine Kante. Dahinter bleibt der Hintergrund schwarz — es wächst dort nicht weiter.

## 2026.8.58

- **Hausaufgaben-API:** Über die API steuerst du Hausaufgaben und Termine — abfragen, anlegen, ändern, als erledigt markieren (auch Termine) und löschen.

## 2026.8.57

- **Linie beim Schreiben:** Im Stiftmodus malt der Stift wieder eine sichtbare Linie auf der Notiz. Markdown fängt den Stift nicht mehr.

## 2026.8.56

- **Stift schreibt, Tastatur markiert:** Im Stiftmodus schreibt der Stift. Text auf PDF und Notiz markierst du nur im Tastaturmodus.
- **PDF-Text bleibt stehen:** Beim Schreiben bleibt der PDF-Text sichtbar und an seinem Platz. Markierungen folgen den Buchstaben, ohne sie doppelt zu zeichnen.
- **Tastatur-Leiste:** Die obere Leiste im Tastaturmodus hat eigenes Aussehen, ohne Stift-Reste.
- **Arbeitsblatt Entfernen:** Entfernen bleibt auf der Textspalte erreichbar, auch links auf dem Blatt.
- **Verlinkung entfernen:** Eine gesetzte Verlinkung lässt sich wieder lösen — über Entfernen in der Leiste, das Kreuz am Marker oder Entf. Die verlinkte Notiz bleibt im Vault.

## 2026.8.55

- **Sichtbare Tinte:** Auf PDF und Notiz hat der Stift wieder eine normale Strichstärke. Die Linie bleibt unter dem Stift — nicht haardünn und nicht unsichtbar.

## 2026.8.54

- **PDF-Seite unter dem Stift:** Auf einem mehrseitigen PDF bleibt Handschrift und erkannter Text auf der Seite, auf der du schreibst — auch wenn das Blatt breiter als A4 ist. Nicht auf der anderen.

## 2026.8.53

- **Ein Canvas, auch auf PDF:** Die gepunktete Fläche ist eine Schreibfläche. Auf einem PDF bleibt die Tinte auf der Seite unter dem Stift — nicht auf der anderen.

## 2026.8.52

- **Ein Canvas:** Die gepunktete Fläche ist die Schreibfläche. Kein zweites Blatt drumherum. Du schreibst überall, wo die Punkte sind.

## 2026.8.51

- **Buch am Fach:** An ein Fach hängst du ein PDF. Oben blendest du das Buch ein — links, rechts, oben, unten oder in einem eigenen Fenster. Die letzte Seite bleibt gemerkt, und du kannst direkt ins Buch schreiben.
- **Send Data:** Unter Experimentell schickt FaNotes in Abständen Diagnose-Logs und Laufzeitdaten an fanotes.fasrv.ch, besonders für Linux und Hyprland. Standard aus; der Akku wird nicht leergezogen.
- **Gepunktetes Papier überall:** Die Punktlinie geht über das ganze sichtbare Blatt, nicht nur über die mittlere Schreibfläche. Leer bleibt ohne Punkte, PDF-Notizen ohne dieses Raster.

## 2026.8.50

- **Notiz-Backup:** Unter Experimentell schaltest du Backup in der oberen Leiste ein. Der erste Druck sichert die Notiz so wie sie ist; danach kannst du weitere Backups machen oder alte wiederherstellen.
- **PDF-Verlinkung trifft die Seite:** Ein Klick auf einem mehrseitigen PDF merkt sich die echte Seite, nicht immer Seite 1.

## 2026.8.49

- **Blatt in alle Richtungen:** Die Schreibfläche wächst links, oben, rechts und unten mit — das weisse Blatt füllt die Ansicht.
- **Scroll getrennt vom Text:** Du kannst ein gutes Stück in jede Richtung schwenken, aber nicht ins Unendliche. Die Textspalte bleibt stehen, auch wenn du an den Rändern schreibst.

## 2026.8.48

- **Verlinkung auf der Seite:** Irgendwo auf einer Notiz oder einem PDF setzt du eine Verlinkung. Ein Tippen öffnet die neue Notiz — praktisch, wenn ein PDF keinen Schreibplatz hat.
- **Zurück oben:** Nach einer Verlinkung bringt Zurück in der Tab-Leiste zur vorherigen Notiz; zwei Sprünge gehen in umgekehrter Reihenfolge zurück.
- **Stil wählen:** Symbol und Text sehen verschieden aus, auch nach dem Speichern. Symbol und Text zusammen geht ebenfalls.

## 2026.8.47

- **Blatt wächst mit:** Schreiben am unteren oder rechten Rand macht das Blatt weiter — nicht an einer A4-Wand.
- **Scroll nur über den Text:** Du scrollst Inhalt plus einen kleinen Schreibrand, nicht ins Leere nach oben, links oder weit darunter.

## 2026.8.46

- **Keine Linie nach oben rechts:** Schreiben auf der rechten Blatthälfte zieht keine gerade Linie zur Oberkante.
- **Kein Zusammendrücken nach rechts:** Wird das Blatt breiter, bleibt vorhandene Schrift links stehen.
- **PDF in der oberen Leiste:** Seite, Zoom und Suche sitzen in der Editorleiste, nicht mehr als Balken über dem PDF.
- **Letzte Notiz bleibt:** Nach dem Schließen öffnet FaNotes wieder die zuletzt geöffnete Notiz, wenn die Datei noch da ist.

## 2026.8.45

- **Remote Support trifft den Stift:** Werkzeug und Modus warten, bis die Stiftebene geladen ist. Der erste Stiftbefehl geht nicht verloren.

## 2026.8.44

- **Remote Support:** Unter Experimentell startest du eine Sitzung mit Code. Der Support kann dann FaNotes prüfen und testen — Version, Einstellungen, geöffnete Notiz, Vault-Namen, Werkzeug und Bild. Ohne Start oder nach dem Beenden bleibt der Zugriff zu.

## 2026.8.43

- **Keine Linie nach oben auf PDF:** Der erste Stiftkontakt auf einem PDF zieht keine gerade Linie zur Blattoberkante. Punkte über dem Blatt und Sprünge ins obere Band werden verworfen.
- **Tinte bleibt auf dem PDF:** Wird das Blatt unter dem Stift höher, bleibt die Schrift stehen — auch nach einer langen Linie.

## 2026.8.42

- **Text bleibt stehen:** Schreiben auf der Seite verschiebt den Markdown-Text nicht mehr. Tinte auf A4 ändert weder den linken Rand noch kürzt sie die Seite.

## 2026.8.41

- **Stift auf PDF:** Im Stiftmodus schreibt der Stift wieder auf dem PDF. Die PDF-Seite fängt den Stift nicht mehr, und die Tintenfläche deckt alle Seiten.

## 2026.8.40

- **Keine Linie nach oben:** Sobald du den Stift aufsetzt, entsteht keine gerade Linie zur Blattoberkante. Ein 0,0-Geist oder eine Vorhersage wird nicht als Strich übernommen.
- **Strich geht nach dem Wachsen weiter:** Wird die Seite mitten im Schreiben höher, bleibt der nächste Punkt auf der Linie — der Rest des Worts fällt nicht weg.

## 2026.8.39

- **Schrift bleibt oben stehen:** Schreiben im oberen Drittel der Seite verschiebt den Text nicht mehr nach oben — auch wenn die gemalte Box noch 0 war.
- **Nach rechts ohne Schrumpfen:** Schreiben über den rechten Rand macht das Blatt breiter, staucht vorhandene Notizen aber nicht mehr zusammen.
- **Blatt wächst wieder nach unten:** Am unteren Rand kommt wieder eine halbe Seite dazu. Die gemalte Fläche wird mit höher, nicht nur die interne Höhe.

## 2026.8.38

- **Trackpad hineinzoomen:** Pinch und Strg+Scroll vergrößern das Blatt wieder. Der erste Pinch-Tick und das von Chromium geschluckte Zoom-in gehen nicht mehr verloren.
- **Blatt wächst ohne Sprung:** Beim Schreiben am unteren oder rechten Rand wächst die Seite in halben Schritten. Vorhandene Schrift bleibt auf der Lineatur, und der laufende Strich macht danach keinen Satz nach oben.
- **Gliederung springt zur Überschrift:** Ein Klick in der Seitenleiste setzt den Cursor auf die Zeile. Tags in der Übersicht zählen auch gesetzte Schlagwörter, nicht nur `#hashtags`.
- **Richtige Versionsnummer:** Einstellungen, Fehlerbericht und die Web-App zeigen die echte Paketversion, nicht mehr eine alte 2026.8.2.
- **Im Dateimanager zeigen:** Die Befehlspalette öffnet den Speicherort der Notiz — im Browser lädt sie die Datei herunter.
- **Hyprland:** `force_zero_scaling` gilt auch aus per `source =` eingebundenen Dateien. Linux startet weiter mit Ozone X11, damit Stift und Trackpad denselben Seat teilen.

## 2026.8.37

- **Fehlerbericht kommt an:** Auch nach fünf Minuten Schreiben bleibt der Bericht unter dem Limit und wird an fanotes.fasrv.ch geschickt.

## 2026.8.36

- **Fehler melden:** Unter Einstellungen oder in der Befehlspalette kannst du kurz beschreiben, was schiefging. Die letzten fünf Minuten (Stift, Notiz, Werkzeug, Version) werden automatisch angehängt und nur an fanotes.fasrv.ch geschickt.
- **Lineal und Geodreieck:** Das Lineal hat zwei Zeichenkanten. Das Geodreieck fängt an allen drei Seiten und zeigt 0–180° am rechten Winkel.

## 2026.8.35

- **Handschrift bleibt stehen:** Beim Schreiben rutscht vorhandene Schrift nicht nach oben und wird nicht kleiner — auch wenn das Blatt schon höher war als die Seite.
- **Kein toter Stift:** Eine ungültige 0,0-Ersteingabe verschluckt den Strich nicht. Der nächste echte Punkt schreibt weiter.
- **Windows:** Nur Stift bleibt nach dem Zurücksetzen an. Handfläche, Finger und Maus zeichnen nicht.

## 2026.8.34

- **Handschrift bleibt stehen:** Beim Schreiben rutscht vorhandene Schrift nicht nach oben und wird nicht kleiner. Das Blatt wächst, die Zeichen bleiben auf ihrer Zeile.

## 2026.8.33

- **Trackpad nach dem Stift:** Nach dem Schreiben kannst du sofort mit zwei Fingern scrollen. Das Blatt fängt die Geste nicht mehr.
- **Keine Linie nach oben:** Ein Sprung zur Blattoberkante wird nicht mehr als Strich übernommen, auch wenn die Seite schon lang ist.
- **Linux:** FaNotes startet über X11, damit Stift und Trackpad sich nicht gegenseitig blockieren.

## 2026.8.32

- **Schrift bleibt am Ort:** Nach dem Tippen oder den Pfeiltasten rutscht der Text nicht mehr vom Lineal. Auch ein späteres Editor-Scrollen verschiebt die Schrift nicht.

## 2026.8.31

- **Blatt wächst früher:** Beim Schreiben bleibt mehr leeres Papier vor dem Rand. Du musst nicht mehr fast anstoßen, bevor die nächste halbe Seite dazukommt.
- **Keine Geisterlinie nach Zoom:** Eine ungültige 0,0-Stiftkoordinate auf einem verschobenen oder gezoomten Blatt zieht keine Linie mehr in die Seitenmitte. Pfeiltasten verschieben den Text weiter nicht vom Lineal.

## 2026.8.30

- **Text bleibt auf dem Lineal:** Geschriebener Text springt nicht mehr hin und her. Pfeiltasten ziehen die Schrift nicht vom Karopapier weg — nur das Blatt scrollt, die Schrift bleibt eins mit dem Hintergrund.
- **Keine Geisterlinien:** Vorhersagepunkte, 0,0-Koordinaten und eine fehlende Fläche ziehen keine Linie mehr in eine Ecke oder die Blattmitte.
- **GlyphenWerk-Korrektur bleibt:** Eine einmalige Korrektur gleicher Länge (zum Beispiel *meute* statt *heute*) setzt sich beim nächsten Erkennen durch.

## 2026.8.29

- **Hausaufgaben-API-Passwort:** Das API-Passwort liegt verschlüsselt im Desktop-Profil, nicht mehr als Klartext in der Konfiguration. Leerzeichen am Rand gehören nicht zum Passwort.

## 2026.8.28

- **Hausaufgaben-API:** Die experimentelle Abfrage auf fanotes.fasrv.ch bleibt hinter Schalter und Passwort. Ohne beides oder mit falschem Passwort kommen keine Titel zurück.

## 2026.8.27

- **Hausaufgaben-API:** Unter Einstellungen → Experimentell kannst du die lokale Hausaufgabenliste über fanotes.fasrv.ch abfragen. Ein eigenes Passwort schützt die Liste; ohne Schalter und ohne Passwort bleiben die Einträge unsichtbar.

## 2026.8.26

- **Zeichenstudio im Fenster:** Das Zeichenstudio bleibt nach dem Öffnen auf dem Bildschirm. Die Einblend-Animation schiebt es nicht mehr nach rechts aus dem Fenster.
- **Englisch vollständig:** Suche, Hausaufgaben, Ordner-Ziehen, Stift-Einstellungen, Notizmenü und Befehlspalette erscheinen auf Englisch, wenn die App-Sprache Englisch ist.

## 2026.8.25

- **Langer Stiftstrich:** Du kannst weiterzeichnen, ohne den Stift nach ein paar Sekunden anzuheben. Wacom unter Linux beendet den Strich nicht mehr, nur weil der Druck kurz auf 0 geht. Abheben und ein verpasster `pointerup` funktionieren weiter wie zuvor.

## 2026.8.24

- **Wacom-Lift auf Linux:** Nach dem Abheben bleibt der Stift nicht mehr „halb unten“. Scrollen, Zoomen, Klicks und Trackpad-Tinte funktionieren wieder, auch wenn Wayland kein `pointerup` schickt.
- **Zoom-Limit:** Unter Einstellungen kannst du den Höchstzoom von 50 % bis 600 % setzen. Standard bleibt 325 %.

## 2026.8.23

- **Eine Zoom-Kamera:** Text, Kästchen und Tinte wachsen mit demselben Faktor. Zoom sitzt nur noch auf dem Blatt, nicht noch einmal auf dem Editor — kein verzerrter Text und keine Punkte, die fast stehen bleiben. Strg+Mausrad bleibt am Cursor; danach scrollt man normal.
- **PDF als Notiz:** Neben Neue Notiz und Neuer Ordner importiert der PDF-Button ein Dokument als eigene Notiz — nicht als Arbeitsblatt auf einer Markdown-Seite. Handschrift liegt wie gewohnt in der `.famd`. Der Viewer blättert, zoomt, sucht, wählt Text, zeigt Miniaturen und die Gliederung.

## 2026.8.22

- **Zoom als ein Blatt:** Text, Kästchen und Tinte zoomen und verschieben sich gemeinsam. Die Schrift bleibt nicht mehr in der alten Größe stehen.
- **Keine Geisterschrift:** Schnelle Stiftbewegungen hinterlassen keine zweite Kopie mehr, die erst nach dem erneuten Öffnen verschwindet.
- **Ordnerübersicht:** Eine klare Liste statt Karten und Wissensgraph — Ordner, Unterordner, Notizen und letzte Änderung auf einen Blick.
- **Stiftleiste klickbar:** Blatt, AI und ••• reagieren auch nach dem Schreiben zuverlässig; die Werkzeuge überdecken die rechten Tasten nicht mehr.
- **Qwen kennt deine Buchstaben:** Die Texterkennung nutzt die trainierten GlyphenWerk-Buchstaben als Legende.
- **Experimentell:** Handschrift zu Text (Konvertieren, Suchindex, Mathe-Löser und -Korrigierer) liegt unter Einstellungen → Experimentell, standardmäßig aus. Nach jedem Update bleibt der Schalter aus, bis du ihn wieder einschaltest.

## 2026.8.21

- **Zoom als ein Blatt:** Kästchen, Schrift und Tinte wachsen gemeinsam. Hinweise, Zeichenstudio und Konvertieren bleiben in der normalen UI-Größe.
- **Formen zuverlässig glätten:** Stift kurz stillhalten. Fast waagerechte Linien werden horizontal, fast senkrechte vertikal. Die Empfindlichkeit liegt in den Einstellungen (Stift & Erkennung).
- **Tinte schon beim Schreiben rund:** Die Glättung greift unter dem Stift, nicht erst nach dem Abheben.
- **Ruhiges neues Blatt:** Zeichnet man weiter nach unten, springen die Kästchen nicht mehr hin und her.

## 2026.8.20

- **Qwen3-VL empfohlen:** Die Intel-NPU-Texterkennung ist die empfohlene Engine. Crops, Prompts und Zeilenlage sind schärfer; das kleine neuronale Modell bleibt als Rückfall.
- **Zoom ohne Hin und Her:** Die Zoom-Geschwindigkeit (1–10) liegt in den Einstellungen. Das Blatt bleibt unter dem Cursor, ohne zu springen.
- **Häuschen-Papier:** Die Kästchen oben links sind jetzt gleich groß wie der Rest.
- **Runder Zirkel:** Kreis und Bogen sind in jede Richtung gleich weit — kein Oval mehr, wenn das Blatt breiter oder höher als A4 ist.
- **Formen stillhalten:** Kreis, Linie, Rechteck, Quadrat, Dreieck oder Ellipse zeichnen und den Stift kurz stillhalten. Die Form wird geglättet; Buchstaben bleiben freihand.

## 2026.8.19

- **Notizen in Ordner ziehen:** Dateien lassen sich per Drag-and-drop in einen Ordner legen oder wieder herausziehen; die zugehörige `.famd` wandert mit.
- **Papier pro Notiz:** Leer, gepunktet, Häuschen, kariert, liniert oder Millimeter — der Hintergrund gehört zur Notiz, nicht zu den globalen Einstellungen.
- **Weitere Werkzeuge unter •••:** Tagesnotiz, Übersicht, GlyphenWerk und Befehle klappen unter dem unteren Punkte-Button auf und wieder ein.
- **Hausaufgaben-Kalender:** Die Woche beginnt am Montag. Deutsche und englische Texte bleiben getrennt.
- **Zoom wie in OneNote:** Ein Zoom für das ganze Blatt; Strg+Mausrad zoomt um den Cursor. Geteilte Ansicht teilt denselben Zoom.
- **Zirkel, Lineal, Geodreieck:** Beschriftung bleibt oben, Kreise sitzen auf der Vorschau, die Werkzeuge liegen flach auf dem Blatt. In Lineal und Geodreieck gezeichnete Striche rasten an der nächsten Kante ein.
- **Ruhiges Scrollen:** Der Text verzieht sich beim Scrollen nicht mehr; das Blatt läuft weicher.
- **Französisch:** Festes Schulfach in der Einrichtung (Englisch: French).
- **Saubere Animationen:** Einrichtung, Buttons, Toasts und Kalender bewegen sich einheitlich, ohne Sprünge.
- **`.famd`-Betrachter:** Unter https://fanotes.fasrv.ch/viewer lässt sich eine lokale `.famd` nur anschauen — ohne Upload und ohne Änderung.

## 2026.8.18

- **Obsidian-Look:** Dunkles und helles Farbschema wie in Obsidian — flache Grautöne, Violett-Akzent, ohne Leuchten.
- **Eine obere Leiste:** Im Stiftmodus poppt kein zweites Menü mehr. Dieselbe Leiste wechselt zu Stift, Lineal, Farben und Konvertieren.
- **Ruhigere Seitenleiste:** Nur Notizen, Suche, Stift, Hausaufgaben und Einstellungen sind sofort da. GlyphenWerk, Übersicht, Tagesnotiz und Befehle liegen unter „Weitere Werkzeuge“.
- **Papier wächst nur mit Inhalt:** Scrollen erzeugt kein endloses Leere mehr. Hinter der letzten Schrift bleibt Platz für einen Absatz, dann stoppt das Blatt.
- **Zirkel, Lineal und Geodreieck:** Im Stiftmodus messen, nachzeichnen, Kreise und Bögen setzen; Tinte rastet an der Kante bzw. am Kreis ein.
- **Tinte verschieben:** Mit der Lasso-Auswahl Handschrift verschieben, skalieren, kopieren oder löschen.
- **PDF-Markierungen:** Im Arbeitsblatt lassen sich Flächen hervorheben.
- **Geteilte Ansicht:** Zwei Notizen nebeneinander (Umschalt+Klick auf einen Tab).
- **Schlagwörter:** Tags in der Notiz und als Filter in der Seitenleiste.
- **Versionsverlauf:** Frühere Stände einer Notiz wiederherstellen.
- **PDF exportieren:** Die aktuelle Notiz inklusive Handschrift und Arbeitsblatt als PDF speichern oder drucken.
- **Bilder einfügen:** Einfügen und Ablegen von Bildern als Arbeitsblatt.
- **Hausaufgaben-Kalender:** Woche oder Monat statt nur der Liste.

## 2026.8.17

- **PDF-Entfernen bleibt sichtbar:** Die Schaltfläche „Entfernen“ sitzt auf der normalen Papier-Spalte und wandert nicht mehr mit dem unendlich nach rechts wachsenden Blatt aus dem Bild.

## 2026.8.16

- **Zoom auch im Textmodus:** Das Notizblatt lässt sich mit Tastatur (Strg++/−/0), Trackpad (Strg+Mausrad / Pinch) und der kleinen Zoom-Leiste unten rechts zoomen und drehen — unabhängig vom Stiftmodus. Die Ansicht bleibt beim Wechsel Tastatur ↔ Stift erhalten.
- **Kein pixeliger Text mehr beim Zoomen:** Blatt-Zoom nutzt CSS `zoom` statt `transform: scale()`. Chromium rastert die Schrift in der Anzeigeauflösung; `will-change: transform` (1×-Bitmap) ist entfernt.
- **Arbeitsblatt entfernen:** PDFs und Bilder lassen sich wieder über „Entfernen“ aus der Notiz lösen; Datei und Marker werden aus dem Vault gelöscht.
- **Unterordner in Unterordnern:** In jedem Ordner lässt sich ein weiterer Unterordner anlegen (Symbol, Rechtsklick oder leerer Ordner). Die Verschachtelung ist beliebig tief.
- **Nur Stift:** Im Handschriftmodus lässt sich „Nur Stift“ wählen — Finger/Hand zeichnen dann nicht mehr, nur der echte Stift. Unter Windows ist das die Voreinstellung.
- **PDF-Arbeitsblätter flüssig & scharf:** PDFs kommen als Rohbytes ins Fenster (kein riesiges Data-URL/`atob` auf dem UI-Thread). Nur sichtbare Seiten rufen `getPage` auf und werden hintereinander gerendert; beim Wegscrollen bleibt die Bitmap kurz liegen, danach ist die Seite wieder nur eine leere Box. Pixel- und Tintenbudget sind enger, damit lange Arbeitsblätter FaNotes nicht ausbremsen.
- **Desktop deutlich flüssiger (Linux & Windows):** Die Tinte rastert nur den sichtbaren Blattausschnitt in voller Schärfe statt einer riesigen Vollseiten-Bitmap. Resize wird entprellt, Chromium nutzt GPU-Rasterisierung (Windows zusätzlich ohne GPU-Blocklist), das Fenster erscheint erst wenn der Renderer bereit ist, und schwere Module (PDF.js, Editor, Formeln, Qwen) bleiben hinter dem ersten Frame.
- **Stabiler Desktop:** Abstürze in Editor, Stift, PDF, Hausaufgaben oder Einstellungen bleiben isoliert. Ein abgestürztes Notizfenster lädt sich selbst neu. Löschen/Umbenennen speichert Tinte und Arbeitsblatt zuerst. Beschädigte Handschrift oder fehlende PDF-Seiten blockieren die Notiz nicht mehr.
- **Kein eingefrorener Stift mehr:** Pointer-Capture gilt nicht auf dem Notizblatt. Trackpad-Zoom, Klicks auf Leiste/Tabs und ein verpasstes Stift-Ende geben die Eingabe sofort frei — Buttons bleiben klickbar, der +-Cursor bleibt nicht hängen.
- **`.famd` neben jeder `.md`:** Beim Speichern legt FaNotes zusätzlich eine `.famd`-Datei an (gleicher Name). Darin steckt der Markdown-Text plus die Handschrift. Die `.md` bleibt wie gewohnt lesbar; in der Dateiliste erscheint nur eine Notiz.
- **Stift schreibt unmittelbarer:** Die Tinte wird beim Bewegen gemalt, nicht erst im nächsten Bild. Chromium-Vorhersagepunkte füllen die Lücke zur Stiftspitze; Formprüfung läuft nicht mehr bei jedem Sample.
- **Formen sauberziehen:** Nach Kreis, Ellipse, Dreieck, Quadrat, Rechteck oder Linie den Stift etwa zwei Sekunden stillhalten — nur klar erkannte Figuren werden begradigt, Handschrift bleibt unverändert.

## 2026.8.15

- **Papier wächst nach rechts:** Beim Schreiben oder Scrollen am rechten Rand erweitert sich die Notizseite horizontal (Soft-Limit ~20 A4-Breiten); bestehende Handschrift bleibt positions­treu.
- **PDF-Arbeitsblatt-Import:** Grosse Data-URL-PDFs werden lokal dekodiert statt per `fetch` geladen – der Fehler „Arbeitsblatt nicht verfügbar / Failed to fetch“ entfällt.

## 2026.8.14

- **Stift + Trackpad-Zoom friert nicht mehr ein:** Während des Zeichnens mit dem Grafiktablett und gleichzeitigem Hereinzoomen (Trackpad/Strg+Mausrad) bleibt der +-Cursor nicht mehr hängen. Pointer-Capture gilt nur noch für die Maus; Stift/Touch enden sauber bei Zoom/Pan/Drehung, Gerätewechsel und Escape. Die schwebende Werkzeugleiste bleibt klickbar.

## 2026.8.13

- **Bessere Qwen3-VL-Handschrifterkennung:** Hochauflösendere, geglättete Strichbilder mit stärkerem Kontrast; OCR-Prompts (DE/EN) mit Zeilenerhalt; deterministische Decodierung; längere Token-Budgets; strengere Textbereinigung und intelligentere Übernahme gegenüber der klassischen Erkennung. Qwen wird auch genutzt, wenn der Auto-Modus Text stark vermutet.

## 2026.8.12

- **Qwen3-VL / OpenVINO GenAI:** Die Auto-Laufzeit installiert jetzt **OpenVINO + GenAI ≥2026.1** (inkl. `openvino-tokenizers`). Ältere 2025.x-Stacks meldeten `Unsupported 'qwen3_vl' VLM model type`. Beim Erkennen wird bei diesem Fehler einmalig die Runtime aktualisiert und der Lauf wiederholt.

## 2026.8.11

- **Unendlich langes Notizblatt beim Schreiben:** Scrollt man im Stiftmodus nach unten oder schreibt nah am unteren Rand, wächst die Seite in großen Schritten nach. Bestehende Handschrift bleibt positionstreu; Layout- und Canvas-Updates sind per `requestAnimationFrame` gebündelt, damit langes Scrollen nicht ruckelt (Soft-Limit ~40 A4-Seiten).

## 2026.8.10

- **Schärfere Handschrift beim Zoomen:** Die Tinten-Bitmap wird mit dem Zoom supersampled (bis ca. 2,6× View-Zoom, mit Speicherdeckel). Hereingezoomte Schrift bleibt klar statt pixelig; nach Zoom-Ende und Stift absetzen wird neu gerastert.

## 2026.8.9

- **Qwen3-VL / Core Ultra X9:** Die NPU-Erkennung erzwingt nicht mehr die veraltete Meteor-Lake-Plattform `OV_NPU_PLATFORM=3720` (das konnte NPUs neuerer Core-Ultra-Chips wie **Ultra X9 388H** unsichtbar machen). OpenVINO wählt die NPU automatisch (inkl. `NPU` / `NPU.0`).
- Die OpenVINO-Laufzeit verlangt **≥2025** (bzw. 2024.6+) und installiert sie bei Bedarf neu; Probe- und Fehlermeldungen listen sichtbare Geräte und Linux-Hinweise (`/dev/accel`, NPU-Treiber).

## 2026.8.8

- **Zoom/Pan/Drehung im Stiftmodus:** Das gesamte Notizblatt (Hintergrundraster, Text und Handschrift) bewegt sich wieder als **eine Einheit**. Die obere Werkzeugleiste bleibt schmal und fix am Bildschirm (Portal außerhalb der Transform).
- **Qwen3-VL OpenVINO-Laufzeit:** Beim „Lizenz akzeptieren & alles laden“ installiert FaNotes automatisch eine isolierte Python-Umgebung mit `openvino`, `openvino-genai` und `Pillow` (einmaliger Download), prüft danach die Intel-NPU und lädt erst dann das ~1,8&nbsp;GB INT4-Modell. Kein manuelles `pip install` mehr nötig.
- Klarere Statusmeldungen und Fortschritt für Laufzeit- vs. Modell-Download in den Einstellungen.

## 2026.8.7

- Neue **Hausaufgaben- & Termine**-Ansicht (Ribbon, Befehlspalette): To-dos und Termine mit Fach, Fälligkeit, Priorität und Erledigt-Status. Speicherung lokal im Vault als `Hausaufgaben.md` (Markdown mit strukturiertem JSON-Block).
- Der optionale Qwen3-VL-Worker startet zuverlässig aus dem AppImage/`app.asar`: Skript wird nach `userData` materialisiert, Python folgt Symlinks, `cwd` liegt nie im Asar – der frühere `spawn ENOTDIR`-Fehler entfällt.

## 2026.8.6

- Beim Klick auf Herunterladen erscheint sofort ein sichtbarer Download-Fortschritt (Prozent und übertragene Daten) in den Einstellungen; der Status springt nicht mehr stumm, bis der Download fertig ist.
- Zoom, Drehung und Verschieben der Handschriftseite bewegen nur noch den Blattinhalt. Die obere Werkzeugleiste bleibt fixiert oben und zoomt nicht mit.
- Optionales **Qwen3-VL 2B**-Vision-Modell (OpenVINO **INT4**, ~1,8&nbsp;GB) für Handschrift: erst nach Lizenzbestätigung geladen, jederzeit abschaltbar, **nur Intel-NPU** (Core Ultra, z. B. Ultra&nbsp;9) – kein CPU-Fallback, damit Strom sparsam und Performance hoch bleiben. Voraussetzung: OpenVINO GenAI + NPU-Treiber.
- Der Qwen3-VL-Python-Worker startet zuverlässig aus dem AppImage/`app.asar`: Das Skript wird vor dem Start nach `userData` materialisiert, Python folgt Symlinks (`/usr/bin/python3`), und `cwd` liegt nie im Asar – der frühere `spawn ENOTDIR`-Fehler entfällt.

## 2026.8.5

- Während dem Handschriftszeichnen lässt sich das Blatt zoomen und drehen: Toolbar-Buttons, `Strg`+Mausrad (Zoom), `Alt`+Mausrad (Drehung), `[` / `]` sowie `Strg`+`0` / `Esc` zum Zurücksetzen. Im Inline-Stiftmodus folgt das gesamte Notizpapier der Ansicht, damit Text und Tinte ausgerichtet bleiben; die Zeichen-Bitmap skaliert nicht mit und bleibt scharf.
- Nach Stiftnutzung unter Hyprland/Wayland bleiben Tastatur und Touchpad-Scroll wieder sofort nutzbar: Pointer-Capture wird robust freigegeben (inkl. globaler Sicherheitsnetz-Listener), der Canvas behält keinen hängenden Fokus mehr, und beim Verlassen des Stiftmodus wird die Eingabe freigegeben, ohne den virtuellen Desktop wechseln zu müssen.
- Die freie Einzel- und Mehrzeichenerkennung ist robuster: unsichere Glyphen behalten ein breiteres N-Best-Fenster für Wortkontext, stilunabhängige Stiftgeometrie löst enge Verwechslungen (z. B. e/c, o/0, l/1) ohne trainierte Klassen zu überschreiben, und bekannte Mehrbuchstabenwörter mit solider visueller Stütze gewinnen gegenüber inkohärenten Fragmenten.
- Das Notizpapier wächst mit dem Inhalt statt einer festen A4-Höhe: lange Seiten wie Willkommen.md übermalen den dunklen Workspace nicht mehr unten schwarz. Kurze Notizen behalten die A4-Mindestgröße.

## 2026.8.4

- Der Auto-Updater lädt Updates im Hintergrund herunter und speichert ein fertig geprüftes Paket über Neustarts hinweg. Ist die automatische Installation aktiv, wird es beim Beenden oder still beim nächsten Start installiert und die App startet nahtlos mit der neuen Version.
- Die Handschrifterkennung schützt normale Wörter besser vor fälschlichen Hoch-/Tiefstellungen: lateinische Buchstabenpaare brauchen bei ähnlicher Größe eine klarere vertikale Verschiebung, und echte Indizes bleiben mathematisch.
- Die Einzelzeichenerkennung nutzt stärkere stilunabhängige Stiftgeometrie (i/j-Punkt, T, F, 1/l/I, o/0 vs. offene Formen, e-Querbalken, s/5, b/h/p) und cached die teuren Cluster-Messungen pro Glyphe, damit Ranking und Live-Schreiben schnell bleiben.

## 2026.8.3

- Die inkrementelle GlyphenWerk-Erkennung koppelt weder die Anzahl neu gezeichneter Strichkörper noch den aktuellen klassischen Textvorschlag als harte Segmentierungsvorgabe zurück. Ein über zwei UJI-Writer getrennt ausgewerteter Audit zeigte, dass ein einzelner verbundener Stiftzug in 280 von 372 kontrollierten Doppelglyphen fälschlich wie genau ein neues Zeichen wirkte. FaNotes verwendet deshalb nur noch einen konservativen, case-sensitiven Präfix bereits stabiler Positionen als begrenzten Score; der neueste automatische Buchstabe bleibt provisorisch, ein kollabierter Kandidat erhält keinen Längenbonus und Tokens werden nie durch den Präfix überschrieben.
- Verbundene Wortanfänge verwerfen körpergroße Pseudo-Apostroph-Fragmente und dürfen genau eine nahezu gleichwertige Buchstabenform über einen plausiblen Wortpräfix auflösen. Ein einzelnes fehlgedeutetes Unendlichzeichen erhält nicht länger denselben Mathebeleg doppelt; echte Integrale und Unendlichzeichen bleiben auch mit veraltetem Textpräfix mathematisch geschützt.
- Bestätigte Textkorrekturen und manuell gesetzte Präfixe bleiben während der Debounce-Fenster und bei späten Host-Antworten erhalten; eine harte Host-Projektion ist nur noch erlaubt, wenn das neuronale Ergebnis exakt denselben Text erzeugt und der bestätigte Präfix weiterhin passt. Echte Großoperatoren werden zusätzlich über Strichgeometrie und direkte Mathe-Evidenz geschützt, auch wenn ein konkurrierender Textpfad sie in Fantasie-Buchstaben zerlegt.

## 2026.8.2

- Dieses Stable-Reparaturupdate wird Installationen von `2026.8.1` bewusst als vollständiges Paket statt als Differenzialupdate angeboten. Dadurch wird ein älterer oder unvollständig ersetzter `app.asar` sicher entfernt; der vollständige englische Übersetzungskatalog und der davon unabhängige Kern-Fallback sind im neuen Linux- und Windows-Paket enthalten. Der echte Pakettest startet die veröffentlichte AppImage und erstellt über dieselben IPC-Wege wie die Oberfläche eine deutsche Notiz, eine englische Notiz und einen Ordner.
- GlyphenWerk ordnet nachträglich gesetzte Punkte und Querstriche zuverlässiger ihrem Buchstaben zu, unterscheidet sehr schmale gepunktete `i`-Formen sowie zweistrichige `z`-Formen und lernt klassenspezifische Strichanzahlen, ohne bisher ungesehene Schreibvarianten zu bestrafen. Die gleiche geometrische Logik schützt kompakte Wortabstände und verhindert, dass eine wachsende Buchstabenfolge zu einem einzelnen Mathematiksymbol kollabiert.
- Die Textkorrektur verwendet den vollständigen deutschen und englischen Rechtschreibwortschatz sowie corpusgestützte Namen als begrenzte Zusatzbelege. Visuell gestützte, bereits gültige Wörter bleiben erhalten; eine nahe Modellalternative darf nur bei enger Form- und Kontextübereinstimmung gewinnen, damit normale Namen und Wörter nicht durch bloss häufigere, aber unpassende Kandidaten ersetzt werden.

## 2026.8.1

- Notizen und Ordner lassen sich wieder zuverlässig mit deutscher und englischer System- oder App-Sprache erstellen. Der vollständige englische Katalog wird im Linux- und Windows-Paket mitgeliefert; die Kernnamen für neue Notizen und Ordner bleiben zusätzlich ohne externe Sprachdatei verfügbar, sodass auch ein beschädigtes oder unvollständiges älteres Differenzialupdate die Vault-Funktionen nicht mehr blockiert. Ein neuer Pakettest öffnet die tatsächlich erzeugten Linux- und Windows-`app.asar`-Archive, prüft den enthaltenen Katalog und führt exakt deren Fallback-Modul ohne Ressourcendatei aus.
- die personengerechte GlyphenWerk-Erkennung gewichtet unabhängige Formmerkmale und persönliche Trainingsbeispiele robuster, schützt explizit trainierte Zeichen vor allgemeinen Umschreibungen und unterscheidet kompakte `Y`-Formen sowie schmale, ungepunktete Grossbuchstaben `I` konservativ von ihren Kleinbuchstabenvarianten

## 2026.8.1-beta.2

- die englische Main-Process-Lokalisierung wird nun auch in einem neuen Paket zuverlässig ausgeliefert; Notizen und Ordner lassen sich selbst bei einer fehlenden oder unvollständigen `resources/i18n/en.json` dank des eingebauten Kern-Fallbacks weiter anlegen. Der Verpackungs- und Electron-Test prüft diesen beschädigten-Paket-Fall sowie echte englische IPC-Aufrufe.

## 2026.8.1-beta.1

- die gepackte Linux- und Windows-App enthält wieder den vollständigen englischen Main-Process-Übersetzungskatalog; zuvor konnte bei englischer System- oder App-Sprache das Erstellen einer Notiz oder eines Ordners mit `Cannot find module '../resources/i18n/en.json'` abbrechen. Ein eingebauter Kern-Fallback hält die Vault-Dateifunktionen jetzt selbst bei einem beschädigten Paket oder unvollständigen älteren Differenzialupdate funktionsfähig, während ein echter Test sowohl die absichtlich fehlende Ressource als auch englische Notiz- und Ordneraufrufe in der gepackten Linux-App prüft

## 2026.7.4-beta.10

- ein optionales lokales PosFormer-Q4-Sequenzmodell liest auf Linux und Windows vollständige zweidimensionale Formeln gemeinsam und ergänzt die klassische Erkennung gezielt bei Brüchen, Wurzeln, Integralen, Summen, Grenzwerten sowie Hoch- und Tiefstellungen. Das rund 10 MB grosse, nicht kommerziell lizenzierte Modell wird erst nach ausdrücklicher Bestätigung geladen, per SHA-256 geprüft, nie beim Start ausgeführt und kann in den Einstellungen jederzeit deaktiviert werden; moderne x64-Prozessoren verwenden AVX2, ältere Systeme fallen nach einem isolierten SIGILL sicher auf eine generische Laufzeit zurück
- der echte FaNotes-Canvas erzeugt für das Sequenzmodell enge seitenverhältnisgetreue Formelbilder statt breiter Weissraumflächen, überzählige reine Schlussklammern werden konservativ repariert und ein auf unabhängigen Logit-Abständen kalibriertes Gate verhindert schwache Übernahmen. Im einmalig aggregierten reservierten MathWriting-valid-Holdout mit 100 nicht zur Abstimmung verwendeten Formeln sinken 2.482 Zeichenfehler auf 1.943 (21,72 Prozent relativ), 42 Formeln verbessern sich, vier verschlechtern sich und drei werden exakt; die weiterhin hohe CER von 73,46 Prozent wird ausdrücklich nicht als perfekte Erkennung ausgegeben
- die Text-/Mathematikentscheidung prüft scheinbare Hoch- und Tiefstellungen jetzt zusätzlich gegen die gemeinsame Grundlinie des vollständigen lokalen Wortes: Ein hoher Anfangsbuchstabe oder Ascender macht normal grosse Folgezeichen dadurch auch bei fast 20 Prozent Höhenabweichung nicht mehr zu Indizes (`Test`, `Lernen`, `Fabio`). Wörterbuchwörter, plausible Flexions- und Kompositumsformen, titelgeschriebene Namen sowie klare Sätze überstimmen reine Indexketten; ein deutlich kleineres und eigenständig versetztes `x_{max}`, Ziffernindexe, Potenzen, Brüche, Relationen und Operatoren bleiben mathematisch. Die gleiche Schranke verhindert, dass eine solche Fehlzuweisung als persönliches Index-Training gespeichert wird
- die N-Best-Rangfolge schützt die visuell führende Zeile jetzt vor unbelegten Struktur- und Namensumschreibungen: zusätzliche Wortgrenzen mit veränderter Buchstabenfolge, erfundene Klammern, veränderte Fortsetzungsbindestriche und gewöhnliche Wörter anstelle corpusgestützter englischer Namen erhalten gezielte Strafwerte; deutsche Namenslisten werden nur in dicht gesetzten Zwei- beziehungsweise Mehrnamenfolgen geschützt. Auf drei getrennten 600-Zeilen-Holdouts sinken die sichtbaren Zeichenfehler gegenüber Beta 9 um 27, fünf weitere Zeilen werden exakt und verschlechterte Beam-Wahlen fallen von 20 auf 6; zwei zusätzliche 120-Zeilen-Audits bleiben unverändert. Breitere deutsche Namensregeln wurden wegen messbarer Verschlechterungen verworfen

## 2026.7.4-beta.9

- die N-Best-Wortwahl bewertet die spätere eindeutige Korrektur des visuell führenden Beams jetzt bereits dann, wenn ein niedrigerer Beam mit einem anderen Wörterbuchwort konkurriert: Dadurch bleiben beispielsweise `brege` → `breve`, `tsists` → `twists` und `gradwell` → `graduell` erhalten, statt vorzeitig zu `break`, `tests` oder `graduelle` zu wechseln. Die zusätzliche Prüfung ist auf genau eine unbekannte kleingeschriebene Wortstelle mit unveränderten Grenzen und Satzzeichen begrenzt; Namen, gültige Wörter, Bindestrich-/Apostrophteile und mehrdeutige Alternativen bleiben unangetastet. Auf fünf getrennten deutschen und englischen Prüfmengen mit insgesamt 2.040 Zeilen entfernt die Änderung drei zuvor verschlechterte Kandidatenwahlen und drei Zeichenfehler, macht eine weitere Zeile exakt und verschlechtert keine Prüfmenge

## 2026.7.4-beta.8

- die englische Handschrifterkennung akzeptiert jetzt sowohl amerikanische als auch britische Schreibweisen vollständig; dadurch gelten unter anderem `moustache`, `specialised` und `deputise` als sichere Textwörter und können reine falsche Hoch-/Tiefindexhypothesen überstimmen. Für die OCR-Rangfolge werden zusätzliche britische Formen nur ab drei unabhängigen SUBTLEX-Belegen verwendet, während seltenere gültige Varianten weiterhin in der Tipp-Rechtschreibprüfung enthalten sind; so wächst die eigentliche OCR-Wortliste nur um rund 5,3 KiB. Auf denselben 1.800 getrennten englischen und deutschen Kandidatenpaaren sinken die sichtbaren Zeichenfehler um weitere sechs, drei Zeilen werden exakt repariert und keine Zeile verschlechtert sich

## 2026.7.4-beta.7

- die N-Best-Auswahl kann einen eng benachbarten zweiten Bildmodell-Beam jetzt für genau eine sichere Kleinwort-Reparatur verwenden: Nur ein unbekanntes Wort mit mindestens vier Buchstaben darf bei höchstens zwei Zeichen Abstand zu einem bekannten Wort werden; Wortgrenzen, Satzzeichen, Grossschreibung, Namen, Bindestrich-/Apostrophteile und bereits gültige Wörter sperren den Wechsel. Über 1.800 unabhängige deutsche und englische Beam-Paare sinken die sichtbaren Zeichenfehler um zwei, ohne eine einzige Verschlechterung; breitere Zeichen- und Wörterbuch-Sprachmodelle wurden nach negativen Holdout-Ergebnissen bewusst nicht aktiviert

## 2026.7.4-beta.6

- reine Buchstabenwörter werden nicht mehr wegen einzelner höher oder tiefer geschriebener Zeichen als Indexketten ausgegeben: Ein vollständig erkanntes Wörterbuchwort sowie klar grossgeschriebene Eigennamen wie `Hallo` und `Fabio` überstimmen eine ansonsten strukturlose `H_{allo}`-/`F_{abio}`-Hypothese auch bei deutlich unruhiger Grundlinie; echte Ziffernindexe (`x_1`), unbekannte klar versetzte Buchstabenindexe (`x_{max}`), Brüche, Relationen und Operatoren bleiben mathematisch
- das kontextuelle Zeilenmodell verwendet jetzt echte Zwei-Strahl-Dekodierung statt nur eines gierigen Pfades; die vorhandene konservative visuelle Rangfolge übernimmt ausschließlich ausreichend gestützte Modellkandidaten. Auf 120 unabhängigen deutschen ScaDS-Zeilen sinkt die CER nach der vollständigen Wortprüfung von 10,27 auf 10,08 Prozent (7 verbessert, 0 verschlechtert), auf 120 englischen IAM-Zeilen von 5,66 auf 5,49 Prozent (4 verbessert, 0 verschlechtert); gerade und ungerade Prüfhälften profitieren jeweils, während Strahl drei und vier keinen weiteren Treffer liefern
- der echte Web-Worker-Audit hält mit zwei Strahlen alle sieben kontrollierten verbundenen Zeilen, die zweizeilige Folge und die ungesehene IAM-OnDB-Zeile exakt; mit 2,62 Sekunden Kaltstart und rund 0,66 Sekunden warmem Mittel bleibt der zusätzliche Kandidat innerhalb der bisherigen Laufzeit, ohne Modellkopie oder parallelen Inferenzlauf
- erfundene Leerzeichen in unbekannten Namen und Fachwörtern werden jetzt direkt an der Stifttrajektorie geprüft: Kreuzt ein durchgehender, lokal dichter Stiftzug genau die vom Zeilenmodell vorgeschlagene Grenze, wird sie auch ohne Wörterbucheintrag entfernt (`Xyq aro` → `Xyqaro`); zwei lediglich eng nebeneinanderliegende unabhängige Stiftkörper und echte breite Wortlücken bleiben getrennt
- der klassische Abstandsschätzer wertet einen einzelnen abgesetzten Anschluss innerhalb eines Wortes nicht mehr allein wegen seines statistischen Ausreisserstatus als Wortgrenze; eine strengere absolute Schwelle aus Buchstabenbreite und x-Höhe schützt unbekannte Wörter, während kompakte Grenzen zwischen zwei bekannten Wörtern weiterhin durch gemeinsame Geometrie und Wortpartitionierung zurückgewonnen werden
- bei einem seltenen gültigen Einzelwort, das genau einen gleich langen häufigen Ein-Zeichen-Nachbarn besitzt, entscheidet FaNotes nicht mehr allein nach Sprachhäufigkeit: Nur wenn der kompakte Zeichenpfad den Nachbarn mindestens gleich gut stützt, wird eine zweite engere und dünnere Darstellung visuell geprüft; stimmen beide Ansichten überein, wird etwa `computed` sicher zu dem tatsächlich geschriebenen `computer`, während übereinstimmende Wörter, mehrdeutige Kandidaten und grossgeschriebene Namen keinen Zusatzlauf auslösen
- der verpflichtende Browseraudit verlangt jetzt nicht mehr nur vier Treffer, sondern alle sieben kontrollierten verbundenen Zeilen exakt: `test`, `hallo`, `lernen`, `mathe`, `computer`, `hallo test` und `computer test`; die zweizeilige Folge `hallo test`/`lernen macht` sowie die ungesehene IAM-OnDB-Zeile mit 0 Prozent CER bleiben ebenfalls exakt
- vorzeitig beendete Kontextmodelle können den sichtbaren Zeilenrest jetzt auch dann nicht mehr löschen, wenn einzelne Wortcrops fehlen: Eine längere rohe und korrigierte CTC-Folge muss denselben mindestens zwei Wörter langen Präfix stützen, der Rest muss positionsgetreu übereinstimmen und ein echtes Satzende sperrt jede Verlängerung; klare Schreibzeilen bleiben bis 24 statt bisher 12 physische Wortgruppen segmentiert
- die Wortfusion nutzt nun die tatsächlich gemessene Zeichenanzahl bei Wörterbuchkonflikten: ein anders langer seltener Nachbar blockiert die einzige gleich lange häufige Ein-Zeichen-Korrektur nicht mehr (`mallo` → `hallo`), und zwei unabhängig an verschiedenen Positionen beschädigte Modellwörter dürfen genau einen gemeinsamen visuellen 2+2-Mittelpunkt bilden (`rennen`/`learner` → `lernen`); gültige Wörter, Namen und mehrdeutige Fachformen bleiben geschützt
- im echten Browserpfad werden dadurch `hallo`, `hallo test` und die zwei Zeilen `hallo test`/`lernen macht` vollständig erkannt; die ungesehene IAM-OnDB-Zeile bleibt bei 0 Prozent CER. Auf je 120 unabhängigen Modellzeilen verbessert sich der deutsche Kontext von 10,46 auf 10,24 Prozent CER bei 11 verbesserten und keiner verschlechterten Zeile, der englische Kontext bleibt bei 5,64 Prozent und ebenfalls null Verschlechterungen
- Notizen lassen sich wieder zuverlässig über alle sichtbaren „Neue Notiz“-Aktionen erstellen; ein inzwischen gelöschter oder umbenannter Standardordner fällt sicher auf den Vault zurück, statt eine Fehlermeldung auszulösen
- Erstellen, Dateibaum aktualisieren und Editor öffnen sind getrennte Schritte: Ein späterer Darstellungsfehler löst keine zweite Dateierstellung mehr aus, und eine bereits angelegte Notiz bleibt direkt erreichbar
- Desktop-IPC und Browser-Vault normalisieren fehlende optionale Argumente gleich; unvollständige Dateien werden bei einem Schreibfehler geschlossen und entfernt, während eindeutige Dateinamen erhalten bleiben
- der Quellordner, die Browser-Schnittstelle, IPC-Kanäle, Trainingskennungen und internen Vaultpfade tragen jetzt durchgehend den Namen FaNotes; bestehende Vault- und Handschrift-Trainingsdaten werden automatisch, atomar und ohne Datenverlust übernommen
- ein neuer echter Electron-Regressionstest prüft die sichtbare Notizerstellung, fehlende Standardordner, leere IPC-Argumente und die Vaultmigration; der Web-End-to-End-Test betätigt ebenfalls den sichtbaren Button und verhindert doppelte Notizen
- das Startdokument enthält kein durch die Desktop-Sicherheitsrichtlinie blockiertes Inline-Skript mehr; Sprach- und Manifestwahl laufen über das gebündelte Startmodul, ohne CSP-Rendererfehler zu erzeugen
- die gemeinsame Text-/Mathematikerkennung verlangt für Hoch- und Tiefstellungen jetzt eine klare vertikale Verschiebung relativ zu Basis und Folgezeichen; natürliche Grundlinienschwankungen und unterschiedlich hohe Buchstaben erzeugen dadurch keine scheinbaren Indexe mehr
- auch kurze bekannte Wörter wie `der` können eine reine falsche Indexhypothese sicher überstimmen, während echte Hoch-/Tiefstellungen, Brüche, Wurzeln sowie Integral-, Summen- und Produktgrenzen mathematisch bleiben
- die erste Sprachkontextstufe respektiert jetzt das vollständige lokale OCR-Wörterbuch; korrekt gelesene Flexionsformen, britische Varianten, Namen und Fachwörter werden nicht länger von einer kleineren Häufigkeitsliste in ähnlich aussehende Alltagswörter umgeschrieben
- die abschliessende Wörterbuchkorrektur prüft Eindeutigkeit über alle Wortlängen sowie unabhängige Zeichen-, Präfix- und Suffixplausibilität; Apostrophe, Bindestriche, kurze Punkt-Abkürzungen und Namen im Satzinneren bleiben geschützt. Auf je 120 unabhängigen englischen und deutschen Zeilen sinkt die CER von 5,70 auf 5,64 beziehungsweise von 10,48 auf 10,27 Prozent, ohne eine einzige kontextbedingt verschlechterte Zeile
- CTC- und Kontextmodell stimmen ihre rohen Zeichenpositionen jetzt vor jeder Wörterbuchumschreibung ab: Ein häufiges Wort wird nur bei eindeutiger gemeinsamer visueller Nähe eingesetzt, während eine seltene Beam-Alternative keinen klareren direkten Zeichenpfad mehr verdrängt; die verbundene Browserzeile `hallo test` und eine ungesehene IAM-Stiftzeile werden dadurch vollständig erkannt
- erkannte Wortabstände werden zusätzlich gegen die tatsächlichen horizontalen Tintenlücken geprüft: Ist selbst die grösste Lücke eindeutig nur ein Buchstabenabstand und die verbundene Form ein gültiges Wort, verschwindet ein erfundener Modellabstand auch dann, wenn beide Fragmente einzeln sinnvoll wären (`will kommen` → `willkommen`); eine echte breite Lücke bleibt unverändert
- umgekehrt werden eindeutig gemessene physische Wortlücken monoton auf die erkannten Zeichenpositionen zurückprojiziert, falls die wortweise Erkennung auf die Gesamtzeile zurückfallen musste; `hallotest` erhält dadurch wieder `hallo test`, zusätzliche Modellgrenzen wie `hal lo test` werden auf die tatsächlich sichtbaren zwei Wörter reduziert und bereits korrekte Abstände nicht verschoben
- vorzeitig beendete Kontextzeilen können keine sicher einzeln erkannten Endwörter mehr löschen: Das Kontextpräfix wird wortweise gegen seine rohe visuelle Ausgabe ausgerichtet, darf lokal gestützte Lesarten wie `dem` → `den` übernehmen und wird danach verlustfrei mit allen fehlenden physischen Wortgruppen ergänzt; ein nicht ausrichtbarer fremder Anfang ersetzt überhaupt nichts
- die gleiche physische Vollständigkeitsprüfung kann bis zu drei eindeutig ungestützte häufige Kontextwörter an beliebigen Zeilenpositionen entfernen: Eine begrenzte Sequenzsuche muss nach dem Entfernen genau eine beste vollständige Ausrichtung zu allen sichtbaren Wortgruppen ergeben. Echte Wortaufteilungen wie `cannot`/`can not`, unbekannte Zusätze und bei Wiederholungen mehrdeutige Positionen werden nie automatisch beschnitten
- die harte geometrische Schwelle für Hoch- und Tiefstellungen toleriert jetzt bis zu 16 Prozent der Basishöhe statt 11 Prozent Grundliniendrift; ein systematischer Sweep hält 336 normale Varianten von `Test`, `Hallo`, `Fabio` und `Lernen` bis ±15 Prozent vollständig indexfrei, während 27 echte Hoch-/Tiefstellungsvarianten ab 18 Prozent samt Potenzen und Indizes erhalten bleiben

## 2026.7.4-beta.5

- Grunderkennung und persönliche GlyphenWerk-Daten bleiben jetzt als zwei unabhängige Evidenzquellen erhalten, selbst wenn für eine Zeichenklasse bereits eigene Beispiele existieren; FaNotes kann dadurch echte Zustimmung von einem Konflikt unterscheiden, statt das Grundmodell nach dem ersten Training vollständig auszublenden
- ein einzelnes widersprüchliches Trainingsbeispiel überschreibt keine sehr sichere Grund- oder Zeilenentscheidung mehr; stimmen Grundform und persönliche Form überein, kann bereits ein nahes Beispiel helfen, während mehrere wiederholt passende Beispiele weiterhin einen tatsächlich individuellen Schreibstil zuverlässig erlernen und gegenüber der Standardform durchsetzen
- Zeichen-, Wort-, Satz- und Segmentierungsentscheidungen verwenden dieselbe kalibrierte Konfliktlogik: schwaches Fehltraining zählt weder als Buchstabenstütze noch als Schutz einer falschen Ganzzeichen-Hypothese, wiederholte nahe Beispiele behalten dagegen ihre höhere persönliche Autorität
- Sprachkorrekturen, Zeichenhinweise und der persönliche Raster-Fallback übernehmen Basis- und Trainingswerte ausschließlich vom tatsächlich gewählten Zeichen; verworfene Buchstaben können ihre Beispielanzahl oder Konfidenz nicht länger an ein später ausgewähltes Zeichen vererben
- drei über die gebündelten Schreibstile verteilte Basisreferenzen pro trainierter Klasse halten die zusätzliche Prüfung kompakt; Typprüfung, sichtbarer GlyphenWerk-Pfad, reale IAM-OnDB-Zeile, verbundene Mehrzeilenschrift sowie 1.001 persönliche Text- und 216 Mathematikbeispiele bestehen unter festen RAM-, CPU- und Null-Swap-Limits

## 2026.7.4-beta.4

- die allgemeine Texterkennung trennt jetzt visuelle Sicherheit von Sprachkontext: eine unbekannte, aber sauber geschriebene Wortform gilt nicht länger als geometrisch fehlerhaft; dadurch bleiben insbesondere Eigennamen wie `Fabio` und bewusst gemischte Fach- oder Produktnamen wie `OpenCode` erhalten, während Satzkontext weiterhin echte Lesefehler korrigiert
- das kompakte Zeichenmodell und das kontextuelle Zeilenmodell werden über Struktur, Konfidenz, Wörterbuchbeleg und tatsächlichen Zeichenabstand gemeinsam ausgewählt; der Webpfad behält seine starke Kontextpriorität für normale Sätze, schützt aber visuell sichere einzelne Namen und Fachbegriffe vor radikalen Ersetzungen
- erfundene Abstände innerhalb eines Wortes werden mehrstufig und konservativ entfernt, wenn nur die verbundene Form ein bekanntes deutsches oder englisches Wort ergibt; echte Grenzen zwischen zwei gültigen Wörtern wie `in form` bleiben unangetastet
- bekannte Wörter mit versehentlichen internen Grossbuchstaben werden anhand ihrer ursprünglichen Anfangsform normalisiert, ohne Grossschreibung, Abkürzungen oder unbekannte CamelCase-Namen zu zerstören; die abschliessende Korrektur verbindet diese Fallprüfung mit dem gemeinsamen persönlichen Wörterbuch
- separat gesetzte Punkte sind nun eigenständige geometrische Evidenz: ein oberer Punkt unterscheidet `i`/`j` von `l`/`I`/`1`, zwei obere Punkte stützen deutsche Umlaute gegenüber ihrem Grundbuchstaben, auch wenn der Punkt oder Umlaut erst nach dem Wortkörper geschrieben wurde
- bei einem unsicheren einzelnen Wort prüft das CTC-Modell genau eine zweite, leicht anders skalierte Darstellung und übernimmt sie nur bei klar besserer Struktur oder Bewertung; sichere Wörter und ganze Sätze erhalten keine zusätzliche Inferenzlast
- die reale IAM-OnDB-Zeile bleibt mit 11,54 Prozent Zeichenfehlerrate deutlich unter der festgelegten 24-Prozent-Grenze; kontrollierte Wörter, zwei physische Zeilen, Namens-/CamelCase-Schutz, Kontextkorrektur, Text-/Mathematikkonflikte und die sichtbare GlyphenWerk-Erkennung werden zusätzlich als End-to-End-Regression geprüft

## 2026.7.4-beta.3

- FaNotes und das eingebettete GlyphenWerk verwenden jetzt dieselbe Text-/Mathematikentscheidung für die geometrische Basiserkennung, die neuronale Zeile und persönliche Trainingsbelege; widersprüchliche Teilentscheidungen zwischen Test-Tab, Notizseite und unsichtbarem Suchtranskript sind damit entfernt
- Text wird als vollständige Zeile statt als Folge isolierter Symbolstimmen bewertet: Buchstabenanteil, echte Wörter, Wortabstände, gemeinsame Grundlinie, mehrere physische Zeilen und eingemischte Zahlen stützen normale deutsche und englische Sätze, während bloss vorhandener Leerraum nicht mehr pauschal als Textbeleg zählt
- Brüche, Wurzeln, Gleichheits- und Relationszeichen, Hoch-/Tiefstellungen, Integrale, Summen und Produkte mit Grenzen sowie mehrzeilige Gleichungen erhalten explizite harte Strukturevidenz; eine plausible OCR-Textzeile darf diese mathematischen Anordnungen auch bei knappem Scoreabstand nicht überschreiben
- gekreuzte Plus-Striche und zwei parallele Gleichheitsstriche werden zwischen getrennten Operanden zusätzlich direkt aus der ursprünglichen Stiftgeometrie rekonstruiert; dadurch bleiben unter anderem `a + c` und `m = n` Mathematik, selbst wenn die erste Einzelglyphenliste den mittleren Operator nur als `l`, `e` oder `o` führt
- die erweiterte End-to-End-Matrix prüft Text in Deutsch und Englisch, Text mit Zahlen, mehrere Textzeilen, einzelne Ziffern, vier Grundoperatoren, Variablenformeln, Wurzeln, Brüche, Einzel-/Doppel-/Dreifachintegrale, Summen, Produkte, Grenzen, Indizes und mehrere Gleichungszeilen; Typprüfung, gemeinsame Konfliktregression und der sichtbare GlyphenWerk-Browserpfad bestehen mit 0 Byte Swap

## 2026.7.4-beta.2

- die Zwei-Buchstaben-Segmentierung behandelt den durchgehenden Hauptzug und später gesetzte Punkte, Querstriche, Diagonalen oder zweite Stämme getrennt: nur der echte Schreibkörper wird räumlich geteilt, während jeder abgesetzte Originalstrich vollständig einem der beiden Buchstaben gehört
- eine begrenzte Besitzer-Suche kombiniert räumliche Nähe, Strichanteil, lokale Anheftung und die tatsächliche Stiftreihenfolge; dadurch bleiben unter anderem `fF`, `Jt`, `Ij`, `kK`, `kN` und `x1` trennbar, ohne Teile des Nachbarbuchstabens zu stehlen oder einen Punkt beziehungsweise Balken zu zerschneiden
- Lücken zwischen später gesetzten Strichen und Übergänge im durchgehenden Schreibpfad werden vor allgemeinen Rastertälern geprüft; eine schmale interne Lücke in einem mehrstrichigen `k`, `K` oder `H` gilt nicht länger vorschnell als endgültige Buchstabengrenze, eindeutige normal breite Leerräume behalten jedoch den schnellen Pfad
- ein geometrisch eindeutig an einen Stamm gebundener, außergewöhnlich breiter `T`-Querstrich kann keiner Folgebuchstaben-Hypothese mehr zugeordnet werden; kurze tatsächlich mehrdeutige `f`-/`F`-Balken bleiben weiterhin durch persönliche Trainingsdaten entscheidbar
- die verpflichtende 60-Schreibenden-Regression erreicht für 3.720 Einzelzeichen, 33.480 getrennte Paare und 11.160 vollständig verbundene Paare jeweils 100 Prozent Pfad-, Vollständigkeits- und Besitzerkorrektheit; der produktive Browserpfad, 1.001 persönliche Textbeispiele und acht getrennte NAS-Holdouts mit 0 von 71 Zeichenfehlern bleiben grün

## 2026.7.4-beta.1

- der persönliche Rasterpfad kann innerhalb einer einzigen vollständig verbundenen Tintenkomponente jetzt bis zu 16 Buchstaben bilden; zuvor waren unabhängig von Wortlänge höchstens zwei Teile möglich, wodurch eng verbundene Schreibschrift trotz passender Einzelbuchstaben nicht vollständig gelesen werden konnte
- eine begrenzte Links-nach-rechts-Suche kombiniert niedrige Tintendichte, gleichmässige Ersatzgrenzen und die persönlichen GlyphenWerk-Prototypen; dadurch bleiben Anschlussstriche durchgängig sichtbar, ohne selbst als Buchstabe zu erscheinen oder Teile des Nachbarzeichens zu stehlen
- der bereits geprüfte Pfad für genau zwei berührende Buchstaben bleibt unverändert und wird getrennt von der neuen Mehrfachsegmentierung bewertet; leicht berührende Paare erhalten dadurch weiterhin ihre flexiblen natürlichen Zeichenbreiten
- die produktive Fusionsschranke akzeptiert die etwas höhere Rasterdistanz echter verbundener Schrift nur bei exakter Zeichenanzahl, bekanntem Wort, mindestens 75 Prozent visuell gestützten Zeichen, niedrigen persönlichen Durchschnittskosten und unverändert strenger Schnitt-Tintenbegrenzung
- eine neue Browserregression erzeugt `test` als eine einzige lückenlose Rasterkomponente, gibt absichtlich `tesl` als Zeilenmodellhinweis vor und prüft sowohl `test` als sichtbares persönliches Ergebnis als auch den tatsächlich akzeptierten produktiven Sicherheitsentscheid; die acht unabhängigen NAS-Bilder bleiben bei 0 von 71 Zeichenfehlern

## 2026.7.3

- der eingebettete GlyphenWerk-Test verwirft ein persönlich erkanntes Textzeichen oder Wort nicht länger, nur weil die allgemeine Zeilenerkennung dieselbe Tinte zuvor fälschlich als Integral, Doppelintegral oder anderes Mathematikzeichen eingeordnet hat
- die echte Frame-Brücke überträgt die fortlaufend gemessene Zeichenanzahl und einen vorhandenen stabilen Buchstabenhinweis an die persönliche Erkennung; dadurch bleibt eine bereits bestätigte Folge wie `t → te → tes → test` erhalten, wenn ein neu angefügter Buchstabe die Basiserkennung vorübergehend in den Mathematikmodus kippen lässt
- die persönliche Textfusion behandelt explizite Mathematikausgaben der OCR nicht länger als Text-Veto und kann für geeignete Einwortzeilen auf den bereits visuell gestützten Textkandidaten zurückfallen; reine neuronale oder untrainierte Vermutungen erhalten dieses zusätzliche Vertrauen ausdrücklich nicht
- ein neuer sichtbarer Chromium-Test zeichnet im echten eingebetteten GlyphenWerk-Canvas ein zweistrichiges `T`, führt das Ergebnis durch die reale `postMessage`-Brücke und prüft die tatsächlich gerenderte Textansicht; eine zweite Regression reproduziert `∫∫ → test` mit persönlichen verbundenen `t/e/s`-Formen
- die acht NAS-PNGs bleiben ein begrenzter direkter Raster-Modultest und gelten nicht mehr als End-to-End-Nachweis für den Live-Test; Stable 2026.7.3 wird stattdessen durch den produktiven Fusionspfad, die sichtbare Oberfläche, Typprüfung sowie Kontext- und Brückentests abgesichert

## 2026.7.2

- Stable- und Beta-Versionen folgen jetzt einem strikt aufsteigenden Zyklus: nach Stable `2026.7.2` beginnen Vorabversionen bei `2026.7.3-beta.1`, sodass eine Stable-Installation beim Wechsel in den Beta-Kanal niemals an einer semantisch älteren Vorabversion hängen bleibt
- der produktive persönliche Rasterpfad segmentiert eine handgeschriebene Zeile gemeinsam nach vollständigen Buchstabenkörpern, variablen Schnittpositionen, sichtbarer Tinte, persönlichen GlyphenWerk-Prototypen und deutschem beziehungsweise englischem Wortkontext; dadurch werden zwei Nachbarbuchstaben nicht länger als ein breites Zeichen zusammengezogen
- eine sichere Fusionsschranke übernimmt den persönlichen Rasterkandidaten nur bei enger visueller Übereinstimmung, passender Wortstruktur und höchstens drei Änderungen gegenüber dem allgemeinen Zeilenmodell; Modellvorhersagen werden weiterhin niemals automatisch als Trainingsdaten gespeichert
- der isolierte NAS-Holdout erkennt `Aufenthalt`, `Auftragsquote`, `Glykose`, `Leistung`, `Mappe`, `Prozessor`, `Rendevous` und `Zertifikat` mit 0 von 71 Zeichenfehlern; als Training dient ausschließlich der separate GlyphenWerk-Export, während alle acht PNG-Dateien nur einmalig und mit undurchsichtigen IDs ausgewertet werden
- die deutsch-englische Kontextsuche sortiert Wortlisten jetzt in exakt derselben Codepunktreihenfolge wie ihre Binärsuche; Wörter vor und nach Umlauten bleiben dadurch auffindbar und können die visuelle Erkennung zuverlässig absichern
- der neue Rasterpfad lädt erst bei einer tatsächlich geeigneten persönlichen Einwortzeile, begrenzt die Anzahl zwischengespeicherter Prototypen und verwendet vorallokierte Distanzberechnungen; normale Tastatur-, Mathematik- und untrainierte Erkennungspfade erhalten dadurch keine zusätzliche Startlast
- die ressourcenbegrenzten Regressionen bestehen mit 0 Byte Swap: verbundene Text- und Mathematikerkennung, 1.217 personalisierte Holdouts, echte IAM-OnDB-Handschrift, Wurzeln, Brüche, Mathe-Löser, Mathe-Korrigierer, signierte Delta-Updates und die Stable-Release-Policy bleiben grün

## 2026.7.1

- der erste Stable-Release mit Kalender-Versionierung bündelt die vollständig geprüften Beta-1- und Beta-2-Änderungen; bestehende Installationen auf `2.50.3` erhalten dadurch zuerst die neue Stable-/Beta-Kanalwahl und können anschließend in den Einstellungen zuverlässig zwischen beiden Kanälen wechseln
- Stable und Beta verwenden getrennte signierte Manifeste, Downloads und differentielle Updatepfade; ein Kanalwechsel verwirft fremde vorgeladene Pakete, erzwingt niemals ein Downgrade und behält Ed25519-Signatur, SHA-256, exakte Delta-Basis, Range-Fortsetzung, atomaren Wechsel und Rollback-Schutz bei
- die Segmentierungsengine bewertet verbundene Handschrift als Sequenz vollständiger Buchstabenkörper: berührende oder durch Anschlussstriche verbundene Buchstaben bleiben getrennt, und ein Buchstabe darf keine Teilstriche seines rechten Nachbarn mehr übernehmen
- Punkte, Querstriche und nachträglich gesetzte Anschlussstriche werden anhand von Position, Grösse, zeitlicher Stiftreihenfolge und Körpernähe zugeordnet; der obere Strich eines `T` bleibt beim Stamm, während ein rechts abgesetzter Anschlussstrich nicht als zusätzlicher Buchstabe erscheint
- wiederholt trainierte breite oder mehrstrichige Einzelzeichen behalten eine starke Ganzzeichen-Hypothese und werden weder in scheinbare Wörter aufgeteilt noch zu Integralen umgedeutet; persönliche GlyphenWerk-Daten erhalten dabei mehr Gewicht, ohne sichere visuelle Evidenz des allgemeinen Modells zu verdrängen
- das lokale Zeilenmodell, persönliche Prototypen, unabhängig gemessene Zeichenanzahl, Abstände sowie deutsche und englische Wortfolgen werden gemeinsam bewertet; Gross-/Kleinschreibung, unbekannte Eigennamen, kurze gültige Wörter und mehrere physische Schreibzeilen bleiben geschützt
- der optimierte persönliche Erkennungspfad vermeidet unnötige Längenhypothesen und kurzlebige Distanzdaten; die geprüften realen UJI-Wörter benötigen typischerweise rund 1,5 bis 2,7 Sekunden statt 3,8 bis 10,4 Sekunden bei identischer Ausgabe
- die begrenzten Regressionen bestehen mit 0 Byte Swap: 128 persönliche Holdouts erreichen 128/128 Treffer, der 60-Schreibenden-Audit hält für 3.720 Einzelzeichen sowie 44.640 getrennte und vollständig verbundene Paare den korrekten Segmentierungspfad bereit, und Text, Mathematik, Mehrzeiligkeit, Wurzeln, Brüche, Indizes sowie Integrationsgrenzen bleiben grün
- Linux, Windows und die Web-App verwenden denselben Erkennungs-, Korrektur- und Trainingskern; die deutsche und englische Oberfläche einschließlich Beta-Versionsstatus, GlyphenWerk, PWA, Backup und Offline-Neustart wurde vor der Stable-Freigabe erneut vollständig geprüft

## 2026.7.1-beta.2

- die Segmentierungsengine bewertet verbundene Handschrift jetzt als Sequenz vollständiger Buchstabenkörper statt über überlappende Begrenzungsrahmen allein; zwei berührende oder über einen Anschlussstrich verbundene Buchstaben bleiben dadurch getrennt, und der vorherige Buchstabe darf keine Teile seines Nachbarn mehr übernehmen
- Punkte, Querstriche und nachträglich gesetzte Anschlussstriche werden über Position, Grösse, zeitliche Stiftreihenfolge und Körpernähe ihrem tatsächlichen Buchstaben zugeordnet; insbesondere bleibt der obere Strich eines `T` vollständig beim Stamm, während ein rechts abgesetzter Anschlussstrich nicht als zusätzlicher Buchstabe erscheint
- wiederholt trainierte breite oder mehrstrichige Einzelzeichen behalten nun eine starke Ganzzeichen-Hypothese: ein korrekt angelerntes `T`, `d` oder `n` wird weder in mehrere scheinbare Buchstaben zerlegt noch durch einen zufälligen Wörterbuchbonus zu einem Integral- oder Wortfragment umgedeutet
- persönliche GlyphenWerk-Prototypen, das lokale Zeilenmodell, die unabhängig gemessene Zeichenanzahl, echte Abstände sowie deutsche und englische Wortfolgen werden gemeinsam bewertet; sichere Gesamtwörter bleiben erhalten, während visuell gestützte persönliche Folgen fehlerhafte neuronale Wörter korrigieren können
- Gross- und Kleinschreibung sowie unbekannte Eigennamen werden stärker durch die tatsächliche Zeichenform geschützt; eine Sprachkorrektur darf nur innerhalb eines eng begrenzten visuellen Verlusts eingreifen und verändert kurze gültige Wörter oder Namen nicht aufgrund eines bloss häufigeren Wörterbuchtreffers
- mehrere physische Schreibzeilen werden anhand ihrer Tintenlage rekonstruiert, auch wenn ein Erkennungsanbieter flache Tokenmetadaten liefert; Zeilenumbrüche bleiben durch persönliche Segmentierung, Wortkontext und sichtbare Ausgabe erhalten, ohne lange normale Wörter als mathematische Trennstriche an die nächste Zeile zu hängen
- der persönliche Erkennungspfad vermeidet unnötige Längenhypothesen bei bereits sicheren bekannten Wörtern und verwendet vorallokierte numerische Distanzberechnungen statt kurzlebiger Maps und Sortierungen; die geprüften realen UJI-Wörter benötigen dadurch typischerweise rund 1,5 bis 2,7 Sekunden statt 3,8 bis 10,4 Sekunden bei identischer Ausgabe
- die ressourcenbegrenzten Regressionen bestehen mit 0 Byte Swap: 128 persönliche Holdouts erreichen im kontrollierten 39-Klassen-Audit 128/128 Treffer, der 60-Schreibenden-Paaraudit hält für 3.720 Einzelzeichen sowie 44.640 getrennte und vollständig verbundene Paare den korrekten Segmentierungspfad bereit, und die End-to-End-Prüfung umfasst Text, Mathematik, Mehrzeiligkeit, Wurzeln, Brüche, Indizes und Integrationsgrenzen

## 2026.7.1-beta.1

- FaNotes besitzt jetzt getrennte Stable- und Beta-Updatekanäle: Stable bündelt gründlich geprüfte Änderungen in zwei bis höchstens vier Veröffentlichungen pro Monat, während Beta einzelne Neuerungen früher als klar gekennzeichnete Vorabversion ausliefert
- der gewünschte Kanal lässt sich direkt unter Einstellungen → Updates wechseln; Kanalwechsel verwerfen fremde bereits vorgeladene Pakete, führen niemals ein erzwungenes Downgrade aus und bevorzugen automatisch den nächsten neueren Stable-Stand
- Linux- und Windows-Manifeste, Vollpakete und differentielle Updates verwenden kanalgebundene, separat validierte Pfade; Ed25519-Signatur, SHA-256, Delta-Basis, Range-Fortsetzung, atomarer Wechsel und Rollback-Schutz bleiben vollständig erhalten
- die neue Kalender-Versionierung verwendet Stable-Namen wie `2026.7.1` und Beta-Namen wie `2026.7.2-beta.1`; eine reproduzierbare Release-Richtlinie verhindert mehr als vier Stable-Ausgaben pro Monat und prüft fortlaufende Beta-Nummern gegen GitHub
- alle 62 bisherigen Versionen von 1.0.0 bis 2.50.3 sind als zweisprachige GitHub-Releases veröffentlicht; vorhandene Linux- und Windows-Pakete tragen eigene SHA-256-Dateien, und künftige Releases müssen vor der Serverfreigabe vollständig mit Installern, ASAR-Dateien, Deltas, Dokumentation und Lizenzen auf GitHub liegen
- das GitHub-Repository erhält eine vollständig neue zweisprachige README mit Produktüberblick, Bildern, Funktionen, Datenschutz, Entwicklung, Projektstruktur, Downloadwegen und der Stable-/Beta-Richtlinie

## 2.50.3

- die Zwei-Buchstaben-Segmentierung verwendet nun die echte zeitliche Stiftreihenfolge und hält vollständige Züge zusammen; dadurch bleiben schmale, überlappende oder nahezu deckungsgleiche Nachbarzeichen getrennt, ohne einen einzelnen mehrstrichigen Buchstaben künstlich aufzuteilen
- nur der tatsächliche Zubehörzug darf beim Schneiden eines Wortes als unteilbarer Punkt oder Querstrich geschützt werden; ein Buchstabenkörper kann deshalb nicht mehr vom Querstrich seines linken Nachbarn gestohlen werden, während der breite obere Strich eines `T` vollständig beim Stamm bleibt
- hoch oder seitlich gesetzte i-/j-Punkte, zweizügige `w` sowie aus zwei Stämmen und einem mittleren Querstrich gebildete `H` werden als jeweils ein Zeichen behandelt; Zubehörgröße, relative Körperhöhe, Position, Form und reale Stiftzeit verhindern zugleich falsche Zusammenführungen
- der vollständige UJI-Pen-Characters-v2-Audit prüft 3.720 echte Einzelzeichen und 33.480 echte Buchstabenpaare von 60 Schreibenden bei 4 Pixel Überlappung, direkter Berührung und 1 Pixel Abstand: Einzelzeichensicherheit und verfügbarer Zwei-Zeichen-Pfad erreichen in diesem begrenzten Datensatz jeweils 100 Prozent
- neue End-to-End-Regressionen sichern `t → te → tes → test`, enge `te`-/`st`-Paare und ein breites `T` direkt vor `e` punktgenau ab; Wurzel, Bruch, Indizes, echte Doppel-/Dreifachintegrale, 1.001 persönliche Text- und 216 Mathematikbeispiele bleiben grün, alle ressourcenbegrenzten Prüfungen liefen mit 0 Byte Swap

## 2.50.2

- visuell klar geschriebene, unbekannte Eigennamen mit Grossbuchstaben am Anfang bleiben erhalten: die gemeinsame GlyphenWerk-/FaNotes-Fusion darf `Fabio` nicht mehr durch einen mehrfach abweichenden Wörterbuch- oder Kontextvorschlag wie `taboo` ersetzen; dieselbe Absicherung gilt auf Deutsch und Englisch, während eindeutige Korrekturen mit nur einem falschen Buchstaben weiterhin möglich sind
- nahe nacheinander geschriebene Buchstaben werden zusätzlich über ihre voneinander getrennten vollständigen Stiftkörper segmentiert; dadurch bleiben etwa `te` und `st` zwei Zeichen, auch wenn der normale Abstandsschätzer sie bisher zu einem breiten Einzelzeichen zusammengezogen hat
- Punkte, Querstriche und abgesetzte Anschlussstriche werden dem passenden Buchstabenkörper zugeordnet, statt als eigener Buchstabe zu erscheinen; echte eng stehende Integralstriche erfüllen die neuen Textkriterien nicht und bleiben deshalb Doppelintegrale
- Wacom-Stifteingabe erfasst nur den primären Stiftkontakt, während Touch- und Trackpad-Gesten weiterhin der Seitennavigation gehören; verlorene Pointer-Captures und ein Fensterwechsel räumen den Zeichenzustand zuverlässig auf, sodass das Trackpad nach dem Zeichnen sofort weiter scrollt
- neue Regressionen reproduzieren `Fabio` gegen den neuronalen Vorschlag `taboo`, nahe Zweibuchstabenfolgen, ein unverändertes echtes Doppelintegral sowie Stiftzeichnen mit anschließendem Trackpad-Scrollen im realen Chromium; sämtliche ressourcenbegrenzten Prüfungen liefen mit 0 Byte Swap

## 2.50.1

- die Live-Erkennung behält bei einer append-only geschriebenen Buchstabenfolge die bereits stabilen Buchstaben und ihre unabhängig gemessene Zeichenanzahl bei; ein neu angefügter Buchstabe kann das gesamte Wort deshalb nicht mehr vorübergehend zu `∞`, `∬` oder einem anderen einzelnen Mathematiksymbol zusammenziehen
- mehrstrichige Buchstaben werden bis zu ihrer fertigen Form aus allen seit der letzten Wortposition hinzugekommenen Strichen neu erkannt, statt einen unfertigen ersten Teilstrich festzuschreiben; nach einem kurzzeitigen Mathematikmodus kann derselbe Wortanfang beim nächsten Strich wieder sicher in den Textmodus zurückkehren
- die Text-Hysterese greift ausschließlich bei einer geometrisch passenden Folge aus mindestens zwei Buchstaben und lernt daraus nicht automatisch; Gleichungen, Operatoren, Brüche, Relationen, Integrationsgrenzen und echte Doppel- beziehungsweise Dreifachintegrale behalten ihre mathematische Entscheidung
- mehrdeutige Wörterbuchreparaturen verändern ein unbekanntes Wort nicht mehr, wenn zwei gleich nahe sinnvolle Kandidaten ohne visuelle Zeichenevidenz praktisch gleichauf liegen; die gemessene Fusion verschlechtert dadurch den begrenzten realen UJI-Satztest nicht länger gegenüber der neuronalen Zeile
- neue Regressionen prüfen die wachsende Folge `t`, `te`, `tes`, `test`, die Rückkehr aus einem vorherigen Mathematikmodus sowie den unveränderten Erhalt eines echten Doppelintegrals; alle ressourcenbegrenzten Prüfungen liefen mit 0 Byte Swap

## 2.50.0

- die Web-App lädt für die allgemeine Zeilenerkennung nur noch das dynamisch quantisierte 5,49-MB-Q8-CTC-Modell und ein vollständig Q8-quantisiertes 63,4-MB-Kontextmodell über ONNX Runtime WASM; maximal zwei OCR-Threads, verzögertes Laden und die einstellbare Freigabezeit begrenzen CPU- und RAM-Spitzen
- Linux und Windows führen das 21,3-MB-FP32-Zeilenmodell über eine schlanke native ONNX-Runtime in einem separaten Worker aus; die CPU-Laufzeit verwendet optimierte SIMD-Pfade auf Intel einschließlich Core Ultra sowie kompatiblen AMD-Systemen, ist auf vier Threads begrenzt und wird beim App-Start nicht geladen
- in den Einstellungen kann zwischen dem kompakten nativen Zeilenmodell und der erweiterten Erkennung mit zusätzlichem Kontextmodell gewählt werden; OCR-Kerne, Modellhaltezeit, parallele Hintergrundaufgaben und das RAM-Limit pro Renderer sind ebenfalls einstellbar
- Web, Linux und Windows verwenden trotz verschiedener Laufzeiten unverändert dieselbe Zeilen- und Wortsegmentierung, persönlichen GlyphenWerk-Trainingsdaten, Text-/Mathematikentscheidung, Korrekturhistorie und deutsch-englische Wortprüfung
- Modellmanifeste binden jede Q8- und FP32-Datei an Größe und SHA-256-Prüfsumme; Desktop-Pakete enthalten weder die Web-Q8-Modelle noch CUDA-, TensorRT- oder DirectML-Ballast, während die native Runtime bei Beschädigung sicher auf den verifizierten WASM-Pfad zurückfällt
- die realen Laufzeittests bestehen mit 0 Byte Swap: der native Zwei-Thread-Worker benötigt rund 85 MB Peak-RAM, der vollständige Chromium-Q8-Test bleibt einschließlich Browser unter 1,3 GB und erkennt die kontrollierten verbundenen Wörter sowie Mehrzeiligkeit exakt

## 2.49.0

- die gemeinsame Textfusion verwendet die unabhängig gemessene Zeichenanzahl jetzt auch für lange neuronale Wörter, kontrolliert zusammengezogene Wortfragmente und gleicht sie mit persönlichen Formen sowie einem sicheren deutsch-englischen Alltagswortschatz ab
- verbundene Buchstaben, abgesetzte Anschlussstriche und einzelne schwache Trennungen werden gemeinsam bewertet; vollständige visuell belegte persönliche Zeichenfolgen können ein falsches neuronales Wort ersetzen, während schwache Einmal-Trainingsdaten ein korrektes Gesamtwort nicht mehr verdrängen
- Wörterbuchreparaturen benötigen nun eindeutige Form-, Positions- und Abstandsevidenz und werden verworfen, sobald ein näherer sinnvoller Kandidat existiert; dadurch bleiben unbekannte Wörter erhalten und riskante Kontext-Halluzinationen werden verhindert
- tiefere Segmentierungsvarianten werden nur noch bei unbekannten neuronalen Wörtern mit grosser Abweichung zwischen gemessener und erkannter Zeichenanzahl berechnet; normale Zeilen behalten den schnellen einzelnen Segmentierungslauf
- der gemeinsame Wortschatz enthält zusätzliche häufige Begriffe aus Dokumenten, Schule, Studium und Mathematik, darunter `Datei`, `Papier`, `Abstand`, `Tabelle`, `Rechnen`, `Grenze`, `Funktion`, `Informatik`, `Physik`, `Chemie`, `Biologie`, `Wirtschaft`, `Aufgabe`, `Summe`, `Korrektur`, `Modell` und `Zeichnen`
- der reproduzierbare UJI-Audit prüft nun 60 unabhängige Schreibende auf 180 neuen Wörtern mit insgesamt 1.200 Zeichen: In diesem begrenzten Testsatz sinken 250 Zeichenfehler des reinen neuronalen Pfads nach sicherer persönlicher Fusion auf null, ohne Trainings- und Testsession zu vermischen
- die Regressionen sichern zusätzlich Gross- und Kleinschreibung, verbundene i-Punkte, echte sowie falsche Abstände, Mehrzeiligkeit, Korrekturen, Text-gegen-Mathematik-Modus, Integrale, Grenzen, Brüche und Wurzeln ab

## 2.48.0

- die persönliche Textfusion kombiniert das lokale Zeilenmodell, echte Stiftabstände, gemessene Zeichenanzahl und GlyphenWerk-Prototypen nun in einer gemeinsamen Kandidatenbewertung; eine plausible neuronale Wortform kann schwache persönliche Stellen ergänzen, ohne eine vollständige visuell belegte Folge pauschal zu überschreiben
- getrennte Tintengruppen einer verbundenen Zeile erhalten eine globale Zeichenverteilung: ein breiter Sechs-Zeichen-Körper mit zwei abgesetzten Zeichen wird bei einer Acht-Zeichen-Messung als `6+1+1` verarbeitet statt fälschlich als zehn Zeichen
- ein explizit längengeführter Segmentierungskandidat hält seine zugesagte Zeichenanzahl jetzt garantiert ein; der unbeschränkte Pfad läuft weiterhin parallel und schützt damit Eingaben, bei denen die unabhängige Strichmessung ungenau ist
- vollständige deutsche und englische Wörterbuchkandidaten werden erst bei einer tatsächlichen Erkennung geladen, schützen bereits korrekte Gesamtwörter vor verkürzenden Kontextkorrekturen und reparieren unbekannte Folgen nur bei ausreichend eindeutiger visueller Evidenz
- schwache Trennstriche und scheinbare Abstände innerhalb eines neuronalen Einzelwortes werden bei exakt passender gemessener Zeichenanzahl kontrolliert zusammengeführt; echte Wortgrenzen, Unterstriche, Bindestriche und mehrzeilige Eingaben bleiben räumlich erhalten
- ein korrektes neuronales Wörterbuchwort mit passender unabhängiger Zeichenanzahl darf nicht mehr durch eine zu kurze Einmal-Segmentierung ersetzt werden; wiederholt stark trainierte persönliche Formen behalten ihren eigenen Vorrang
- im reproduzierbaren UJI-Pen-Characters-v2-Audit mit 60 unabhängigen Schreibenden, 50 Einwortzeilen und 400 Zeichen sinkt die Zeichenfehlerrate der persönlichen Fusion in diesem begrenzten Testsatz von 23,75 Prozent beim reinen Zeilenmodell auf 0,00 Prozent; alle 95 neuronalen Zeichenfehler werden dort visuell und sprachlich aufgelöst
- die grosse verbundene Regression bleibt vollständig grün: 13 untrainierte Buchstaben, fünf verbundene Wörter, 18 Ziffern und Mathematiksymbole, Wurzel, Bruch, 1.001 persönliche Text- sowie 216 persönliche Mathematikbeispiele einschließlich mehrzeiliger Formeln, Integrale und Grenzen
- Schweizer Orthografie bleibt die einzige deutsche Erkennungsschreibweise: `ß` und `ẞ` sind weder Katalog- noch Trainingsklassen und erscheinen nicht in Erkennungsausgaben; alte importierte Inhalte werden kontrolliert zu `ss` beziehungsweise `SS` normalisiert

## 2.47.0

- verbundene persönliche Handschrift verwendet die Zeichenanzahl und Zeilenaufteilung des neuronalen Modells jetzt als exakte zusätzliche Segmentierungshypothese; die unbeschränkte persönliche Erkennung bleibt parallel erhalten, sodass ein falscher OCR-Zähler ein sicher trainiertes Zeichen nicht erzwingen kann
- der gemeinsame GlyphenWerk-/FaNotes-Fusionspfad verarbeitet mehrere physische Schreibzeilen einzeln, erhält Zeilenumbrüche und führt die gefundenen persönlichen Zeichen danach wieder mit der neuronalen Textzeile zusammen
- ein reproduzierbarer Grenzfall, der das verbundene Wort `test` ohne Führung als einzelnes `m` liest, wird nun über vier echte persönliche Tokens zu `test` aufgelöst; die Korrektur gilt sowohl im integrierten GlyphenWerk-Test als auch bei der Seitenkonvertierung
- ein sicher erkanntes bekanntes Einzelwort darf eine geometrische Integral-Fehlklassifikation nun auch im automatischen Modus korrigieren; unbekannte Variablenfolgen sowie Gleichungen, Brüche und Wurzeln bleiben ausdrücklich vor einem Text-Override geschützt
- die angezeigten GlyphenWerk-Korrekturtokens verwenden dieselbe neuronengeführte Segmentierung wie der sichtbare Ergebnistext, statt zwar das richtige Wort anzuzeigen, darunter aber falsch zusammengezogene Zeichen zur Korrektur anzubieten
- der leichte Wörterbuch- und Fusionspfad ist vom schweren ONNX/TrOCR-Lademodul getrennt; dadurch zieht eine persönliche oder kontextuelle Erkennung das neuronale Laufzeitpaket nicht unnötig in Arbeitsspeicher und Buildpfade
- ein neuer unabhängiger UJI-Pen-Characters-v2-Audit misst 7.440 echte alphanumerische Stiftproben von 60 Schreibenden und weist exakte, gross-/kleinschreibungsneutrale sowie Top-3-/Top-8-Ergebnisse getrennt aus, damit synthetische Holdouts die reale Generalisierung nicht mehr verdecken

## 2.46.0

- die allgemeine Offline-Zeilenerkennung verwendet jetzt ein zweisprachig feinabgestimmtes TrOCR-Modell mit FP32-Encoder und Q8-Decoder; im vollständigen unabhängigen deutschen ScaDS-Test erreicht die gewählte Browserausgabe 10,42 Prozent Zeichenfehler und 32,06 Prozent Wortfehler, während die echte ungesehene IAM-OnDB-Stiftzeile im Browser bei 3,85 Prozent Zeichenfehler liegt
- TrOCR dekodiert lokal mit einem begrenzten Beam von zwei Pfaden, lädt Modell und WASM erst bei einer tatsächlichen Konvertierung und gibt Speicher nach Inaktivität wieder frei; Web-App und Desktop senden dabei keine Handschrift an einen Erkennungsdienst
- GlyphenWerk-Test, Seitenkonvertierung und unsichtbare Suchtranskription verwenden nun denselben gemeinsamen Sequenzpfad: das neuronale Zeilenmodell liefert Kontext und Länge, wiederholt trainierte persönliche Zeichen behalten jedoch ihre visuell richtige Reihenfolge und werden nicht mehr durch ein scheinbar plausibles Wörterbuchwort überschrieben
- ein klassenbalancierter, bevorzugt sitzungsübergreifender Holdout entscheidet, ob adaptive Merkmalsgewichte die robuste Standardgewichtung tatsächlich schlagen; alle 1.001 persönlichen Beispiele bleiben erhalten, 624 diverse Laufzeitbeispiele und 13 Stilprototypen bestehen die verbundenen Holdout-Wörter `test`, `hallo`, `lernen`, `mathe` und `computer`
- Text- und Mathematikmodus werden gemeinsam bewertet: sinnvolle mehrwortige Sätze können falsche Integralhypothesen überstimmen, echte Gleichungen, Brüche, Wurzeln, Operatoren und räumliche Grenzen bleiben geschützt
- normale Hoch- und Tiefstellungen werden nicht mehr allein wegen ihrer Lage als Summengrenzen interpretiert; `2_{4}^{3}` bleibt eine Ziffernbasis, während die Zweibein-Geometrie von `∏`, Summen- und Integralgrenzen sowie Dreifachintegrale weiterhin korrekt gesetzt werden
- der persönliche Gesamtwortschutz und seine Herkunftsmetadaten sind konsistent: gewinnt eine mehrfach gelernte, visuell sichere Sequenz, werden weder einzelne Zeichen noch die angezeigte persönliche Evidenz nachträglich vom Sprachkontext verfälscht
- FaNotes verwendet durchgehend Schweizer Orthografie: `ß` und `ẞ` sind aus Katalog, Training, ZIP-Import, Erkennung und Text-zu-Handschrift entfernt; bestehende Texte werden für die Erkennung verlustarm zu `ss` beziehungsweise `SS` normalisiert
- Modell, WASM-Laufzeit und jedes einzelne Asset werden beim Build per SHA-256 geprüft; mitgelieferte NOTICE-Dateien dokumentieren TrOCR/UniLM, IAM, ScaDS.AI, Transformers.js und ONNX Runtime Web getrennt
- die Textauswahl erfasst beim Ziehen über den oberen oder unteren Papierrand die gesamte Editorfläche, einschließlich des Seiten-Paddings, und scrollt lange Notizen in beide Richtungen weiter

## 2.45.0

- die allgemeine Zeilenerkennung wurde nicht anhand weiterer synthetischer Formen bewertet, sondern auf allen 2.915 bisher ungesehenen Zeilen des unabhängigen IAM-Testsets: gegenüber dem bisherigen lokalen Modell sinkt die Zeichenfehlerrate von 15,06 auf 7,35 Prozent und die Wortfehlerrate von 51,21 auf 23,24 Prozent
- das auf beliebige Szenentexte ausgelegte PP-OCR-Modell wurde durch ein spezialisiertes PyLaia-IAM-CTC-Modell mit 5,3 Millionen Parametern ersetzt; das ONNX-Modell bleibt mit rund 21 MB praktisch gleich groß, wird weiterhin ausschließlich bei einer Handschriftkonvertierung geladen und benötigt im vollständigen Blindtest median 19,08 statt 15,59 Millisekunden pro Zeile
- ein begrenzter CTC-Strahl kombiniert die fünf visuell stärksten Zeichenpfade mit deutschen beziehungsweise englischen Buchstabenfolgen und den vorhandenen lokalen Rechtschreibfiltern; im vollständigen 2.915-Zeilen-Blindtest verbessert er das reine neuronale Ergebnis nochmals von 7,65 auf 7,35 Prozent Zeichenfehler, von 24,50 auf 23,24 Prozent Wortfehler und von 20,31 auf 22,16 Prozent vollständig richtige Zeilen
- der Browser-Laufzeittest verwendet nun zusätzlich eine echte, unveränderte IAM-OnDB-Stiftzeile mit 855 Punkten statt seine Aussage nur aus künstlich konstruierten Buchstaben abzuleiten; Wörterbuch und CTC-Evidenz holen dort die visuell plausible Namensalternative „Trevor“ statt „Frevor“ zurück
- persönliche GlyphenWerk-Kandidaten werden weiterhin zeichenweise mit dem Zeilenmodell fusioniert und mehrfach bestätigte persönliche Formen behalten Vorrang; das neue Modell ersetzt daher nicht die rund 1.000 trainierten Beispiele, sondern liefert ihnen eine wesentlich stärkere Erkennung verbundener Gesamtzeilen
- weil der spezialisierte Zeilensatz bewusst kompakt ist, schützt die Fusion starke geometrische beziehungsweise persönliche Evidenz für `ÄÖÜäöü` ausdrücklich vor einer Abflachung auf ASCII; eine eigene Regression prüft beispielsweise `ü` gegen ein neuronales `u`
- Modell, Zeichensatz, WASM-Laufzeit und Manifest werden weiterhin vollständig lokal und vor der ersten Verwendung per SHA-256 geprüft; das neue Manifest der Version 2 verweist nur noch auf die tatsächlich ausgelieferten PyLaia-Ressourcen und enthält deren MIT-Lizenz
- das neue reproduzierbare Benchmark-Werkzeug vergleicht beliebige ONNX-CTC-Modelle auf unabhängigen Parquet-Handschriftsätzen, trennt Groß-/Kleinschreibungsfehler, CER, WER, exakte Zeilen und Latenz und verhindert damit künftig irreführende Qualitätsaussagen aus zu kleinen In-House-Tests

## 2.44.0

- der strenge persönliche Holdout-Test steigt von 43,59 auf 100 Prozent: 39 Groß- und Kleinbuchstaben sowie Ziffern bleiben trotz Scherung, Größenänderung, umgekehrter Strichrichtung, veränderter Stiftbreite und zusätzlicher Stiftabhebungen korrekt
- wiederholt trainierte breite oder mehrstrichige Einzelzeichen werden nicht mehr in erfundene Wörter wie „ist“, „der“, „in“ oder „Es“ zerlegt; starke persönliche Evidenz für die vollständige Form schlägt nun einen zufälligen Wörterbuchbonus einer falschen Segmentierung
- ältere ähnliche Zeichenklassen werden nicht mehr allein wegen ihres Alters entwertet; legitime Paare wie `S/s`, `P/p` und `6/0` behalten ihre vollständigen Trainingsbeispiele, während bestätigte Korrekturen und eindeutig veraltete Fehl-Labels aus einer anderen Trainingssitzung weiterhin sicher Vorrang erhalten
- reine Textsätze mit i-Punkten und unterschiedlichen Buchstabenhöhen werden im automatischen GlyphenWerk-Test nicht mehr als `- \infty -` oder andere mathematische Formeln ausgegeben; lange beziehungsweise sinnvolle deutsche und englische Buchstabenfolgen dämpfen vereinzelte falsche Integral-, Unendlichkeits- und Indexhypothesen
- die neue Textabsicherung wird gegen „minimum ist neun“, „summe ist neun“, „mathe ist toll“, „hello math“ und „hello computer“ geprüft; eine echte Gleichung `1+2=3`, Brüche, Wurzeln, Integrale und Grenzen bleiben unverändert Mathematik
- einzelne trainierte Zeichen durchlaufen keinen sinnlosen Ein-Buchstaben-Sprachstrahl mehr; die persönliche Form entscheidet direkt und Groß-/Kleinschreibung wird nicht nachträglich ohne Wortkontext verändert
- alle 1.001 persönlichen Beispiele bleiben im Modell und in den Stilprototypen erhalten, während die Laufzeitklassifikation pro Klasse 48 zeitlich und stilistisch repräsentative Beispiele verwendet; die fünf verbundenen Wort-Holdouts sinken dadurch auf 0,92 bis 1,50 Sekunden statt bis zu rund 1,97 Sekunden
- der Feature-Cache bindet Einträge jetzt an Zeichenklasse, Stiftfingerabdruck und Bildlänge statt nur an die Beispiel-ID; erneut importierte GlyphenWerk-ZIPs mit aktualisierten Formen verwenden deshalb sofort die neuen Trainingsdaten

## 2.43.0

- das persönliche Handschriftmodell wird beim Linux-Start nicht mehr aus allen Trainingsbeispielen aufgebaut; Erkennungsdatenbank, Standardmodell, neuronale Laufzeit und KaTeX werden erst beim tatsächlichen Konvertieren, Testen oder nach einer neuen unkonvertierten Stifteingabe geladen
- die Entscheidung, ob der GlyphenWerk-Training-Button sichtbar sein muss, verwendet nur noch einen sehr kleinen IndexedDB-Zähler statt bis zu 1.024 vollständige Stiftbeispiele einzulesen und zu verarbeiten
- Desktop-Bootstrap und Sprachinitialisierung laufen parallel; vorhandene Zeichnungs- und Arbeitsblatt-Layer der ersten Notiz werden erst nach dem interaktiven Editor geladen, ohne Inhalt, Suche oder automatisches Speichern zu verändern
- im reproduzierbaren Linux-Stresstest mit 2.000 Notizen, 400 Stiftzügen und 1.000 Trainingsbeispielen sinkt die CPU-Arbeit während der ersten fünf Sekunden von 5,54 auf 0,84 CPU-Sekunden und die gemessene Lastspitze von 163 auf 22 Prozent
- der Electron-Build enthält nur noch die tatsächlich unterstützten deutschen und englischen Chromium-Sprachpakete; 53 ungenutzte Locale-Dateien entfallen und ihr entpackter Speicherbedarf sinkt von rund 46 auf 1,2 MB
- der Pfad zur gebündelten ONNX-WASM-Laufzeit wurde für installierte Linux- und Windows-Pakete korrigiert, sodass die weiterhin verzögert geladene neuronale Texterkennung bei der ersten echten Konvertierung zuverlässig startet
- die Startmessung kann realistische Stiftseiten und persönliche Trainingsdaten reproduzierbar vorbereiten; die visuelle Browserprüfung führt zusätzlich eine echte Seitenkonvertierung aus und sichert damit den neuen Lazy-Load-Pfad ab

## 2.42.0

- die persönliche Erkennung vergleicht nicht mehr nur kleine Rasterbilder, sondern fusioniert die visuelle Form mit 24 zeitlich geordneten Punkten pro Stiftstrich, Strichrichtung, Stiftabhebungen, Geometrie, Projektionen, HOG und Topologie; ähnliche Bilder mit unterschiedlichem Schreibablauf werden dadurch deutlich besser getrennt
- jede trainierte Zeichenklasse besitzt jetzt bis zu fünf unterschiedliche persönliche Stil-Prototypen sowie eine gemessene Streuung und Zuverlässigkeit; bis zu 1.024 Beispiele pro Zeichen fließen in diese Qualitätswerte ein, während höchstens 96 repräsentative Detailbeispiele die Erkennung schnell halten
- das generische lokale Zeilenmodell überschreibt GlyphenWerk nicht mehr bereits ab sehr niedriger Sicherheit, sondern wird zeichenweise mit den persönlichen Kandidaten fusioniert; mehrfach bestätigte persönliche Formen gewinnen gegen ein falsches OCR-Zeichen, ein einzelnes schwaches Beispiel darf ein sehr sicheres Zeilenmodell jedoch nicht blind verdrängen
- die erkannte Zeichenanzahl des Zeilenmodells dient bei sicheren einzeiligen Eingaben als zusätzliche Segmentierungshypothese; persönliche Stiftformen entscheiden weiterhin über die Zeichen selbst, wodurch verbundene unbekannte Wörter auch ohne Wörterbuchtreffer stabiler gelesen werden
- eine direkt angeklickte Zeichenalternative wird sofort als vertrauenswürdige Korrektur gelernt und baut das lokale Modell neu auf, ohne erst auf „Einfügen“ zu warten; zusammengezogene oder zu stark getrennte Wörter werden anhand der bestätigten Wortlängen neu segmentiert und erzeugen trotzdem wiederverwendbare Einzelzeichen
- exakt identische sowie sehr ähnliche alte Fehl-Labels werden gegenüber neueren oder ausdrücklich bestätigten Korrekturen unterdrückt; klassenweise Rauschmessung, vertrauensgewichtete Nachbarschaften und robuste lokale Mehrheitswerte verhindern, dass eine verunreinigte Trainingsklasse das gesamte Modell übernimmt
- verbundene Handschrift bewertet nun bis zu elf statt sieben plausible Trennungen, verwendet einen korrigierten physischen Breitenfaktor und bestraft winzige als Buchstaben missverstandene Anschlussfragmente; die früher reproduzierbaren Übersegmentierungen bei „hallo“ und Untersegmentierungen bei „computer“ sind damit behoben
- ein neuer Browser-Holdout-Benchmark prüft 1.001 persönliche Textbeispiele, 204 persönliche Mathematikbeispiele, verzerrte ungesehene Zeichen, verbundene Wörter, widersprüchliche T-/Doppelintegral-Korrekturen, verrauschte Klassen, Korrektur-Neusegmentierung und die Fusion gegen ein absichtlich falsches neuronales Wort
- der Linux-Build liefert vollständig gebündelte Renderer-Pakete nicht mehr ein zweites Mal als Laufzeit-node_modules aus; 6.667 unnötige Dateien einschließlich rund 61 MB nativer Canvas-Bibliotheken entfallen und app.asar schrumpft von rund 135 auf 54 MB
- das gehärtete AppImage verwendet startfreundliche Gzip- statt XZ-Kompression; im reproduzierbaren FUSE-losen Start mit 2.000 Notizen sinken Editorzeit von 13,90 auf 2,11 Sekunden und CPU-Arbeit von 13,89 auf 2,26 Sekunden, während die native Installation im Mittel nach 0,325 Sekunden editierbar ist

## 2.41.0

- der Linux-Startpfad deaktiviert ungenutzte Chromium-Hintergrunddienste wie Komponentenupdates, Übersetzung, Medienrouting, Synchronisierung und Optimierungshinweise; normale App- und AI-Netzwerkfunktionen bleiben davon unberührt
- CodeMirror wird beim Öffnen der ersten Notiz nur noch einmal konfiguriert, statt direkt nach seiner Erstellung alle Editor-Komponenten und die Rechtschreibprüfung ein zweites Mal aufzubauen
- der vollständige Vault-Abgleich, Auto-Updater, anonyme Startstatistik und die Pflege der Willkommensnotiz laufen nun deutlich später und voneinander getrennt; der lokale Baum-Cache und die erste Notiz bleiben sofort verfügbar
- verschlüsselte AI-Schlüssel wecken unter Linux nicht mehr während jedes normalen Starts den System-Keyring und D-Bus, sondern werden sicher erst beim tatsächlichen Öffnen des AI-Menüs entschlüsselt; andere Einstellungsänderungen bewahren die verschlüsselten Werte unverändert
- die deutsche Oberfläche überspringt die komplette DOM-Übersetzungsbeobachtung, während Englisch feste und dynamische Texte ohne den bisher sofort aufgebauten riesigen Ersatzindex übersetzt; ein vollständiger englischer Oberflächentest sichert alle Ansichten ab
- die erweiterte Linux-Messung erfasst nun auch die ersten zwölf Sekunden nach dem sichtbaren Start: Im reproduzierbaren Test mit 2.000 Notizen sinkt die gesamte CPU-Zeit um rund 19 Prozent und die CPU-Nachlaufspitze von 25 auf 12 Prozent

## 2.40.0

- eine in GlyphenWerk bestätigte Zeichenkorrektur besitzt nun sofort Vorrang für exakt dieselbe unveränderte Tinte; der durch das Speichern ausgelöste Modell-Neuaufbau darf die Auswahl nicht mehr automatisch erneut analysieren und auf das vorherige falsche Ergebnis zurücksetzen
- ein normales zweistrichiges großes `T` wird anhand einer breiten oberen Querlinie, eines mittig darunter verlängerten Stamms und der Kreuzungsposition als eindeutige T-Geometrie erkannt; Text- und Mathematikklassifikator bevorzugen dadurch `T` deutlich gegenüber `l`, `t`, Pluszeichen und allen Integralvarianten
- die automatische Moduswahl behandelt eine eindeutige einzelne T-Geometrie als starken Textnachweis, selbst wenn Mathematik der zuletzt verwendete Modus war; eine manuelle Korrektur auf einen einzelnen Buchstaben wechselt die aktuelle Vorschau ebenfalls unmittelbar und stabil auf Text
- das lokale Standardmodell wurde auf Version 5 angehoben und enthält jetzt zwei druckstärkenunabhängige handschriftliche Groß-T-Vorlagen, sodass die Korrektur bereits ohne persönliches Training greift und vorhandene persönliche Beispiele unverändert ergänzt werden
- echte Doppel- und Dreifachintegrale erhalten eine eigene Mehrstrichprüfung: Nur mehrere hohe, gekrümmte Integralzüge werden entsprechend bevorzugt, während parallele Geraden oder ein T mit Querstrich ausgeschlossen werden
- neue Regressionen prüfen dasselbe T im Textpfad, Mathematikpfad und automatischen Modus, ein bestätigtes persönliches T bei Mathematik als vorherigem Modus sowie den Erhalt eines echten Doppelintegrals

## 2.39.0

- kurze, getrennt gesetzte Auslauf- und Anschlussstriche rechts neben einem handschriftlichen Buchstaben werden anhand von Endpunkt, Grundlinienposition, Größe und Schreibrichtung wieder dem Buchstaben zugeordnet; die Kursivsegmentierung darf diesen geschützten Bereich anschließend nicht erneut als zweiten Buchstaben abtrennen
- für die Klassifikation wird neben der vollständigen Form kontrolliert auch der Buchstabenkörper ohne den als Anschluss erkannten Zierstrich bewertet, sodass beispielsweise ein `a` mit nachträglich gesetztem Verbindungsstrich weiterhin als einzelnes `a` statt als `am` gelesen wird
- Wortabstände verwenden jetzt pro Zeile eine adaptive Analyse aus Zeichenbreite, physischer x-Höhe, kompakter Schreibdichte, lokaler Streuung und getrennten Abstandsgruppen; gleichmäßig eng geschriebene Wörter erhalten dadurch keine erfundenen Leerzeichen, während ein echter lokaler Abstandssprung auch zwischen breiten Zeichen erhalten bleibt
- eine zusätzliche sprachliche Abstandsprüfung verbindet unbekannte Wortfragmente wieder, wenn ihre gemeinsame Form ein eindeutiges Wörterbuchwort ist, und kann mehrere fehlende Grenzen in einer zusammengezogenen Wortfolge zurückgewinnen; unbekannte Namen und Fachbegriffe werden nicht allein für das Wörterbuch zerlegt
- persönliche GlyphenWerk-Beispiele erhalten einen leicht erhöhten, weiterhin begrenzten Distanzvorteil, Ein-Beispiel-Prototypen bestehen jetzt zu 88 Prozent aus der persönlichen Form und die drei nächsten persönlichen Beispiele werden mit 72/20/8 Prozent gewichtet; das Standardmodell bleibt als geometrische Absicherung erhalten
- neue Regressionen prüfen den getrennten Anschlussstrich am `a` bis zum erkannten Ergebnis, gleichmäßige enge Zeichenabstände, einen einzelnen ungewöhnlichen Abstand innerhalb von `lernen`, kompakte echte Wortgrenzen und die kontrollierte Bevorzugung einer persönlichen Zeichenform

## 2.38.0

- beim Ziehen einer Tastatur-Textauswahl über den oberen oder unteren Rand scrollt die gemeinsame Papierseite jetzt stufenlos in beide Richtungen weiter und erweitert die Auswahl währenddessen
- getrennte Punkte und Akzente werden anhand von Größe, Abstand und horizontaler Position ihrem Buchstaben zugeordnet; insbesondere wird ein separat gesetzter i-Punkt nicht mehr als eigenes Zeichen oder als andere Zeile behandelt
- mögliche Trennungen verbundener Handschrift werden nicht mehr nur pro Tintenkomponente gewählt, sondern als begrenzter Suchraum im vollständigen Wort und in der vollständigen Zeile bewertet; dadurch bleiben breite Einzelbuchstaben geschützt, während zusammengezogene Buchstaben zuverlässiger getrennt werden
- Groß- und Kleinbuchstaben berücksichtigen jetzt Zeichenhöhe und Wortposition; horizontale Striche verwenden zusätzlich die Grundlinie, um Unterstrich und mittigen Binde-/Minusstrich auseinanderzuhalten
- die lokale Wortprüfung repariert nahe nicht sinnvolle Formen konservativ über bis zu zwei Durchläufe, berücksichtigt Wortfrequenz und Einfüge-/Löschfehler und schützt weiterhin Eigennamen, CamelCase sowie unbekannte Fachbegriffe
- Text in FaNotes und GlyphenWerk behält mehrere physische Schreibzeilen in korrekter Lesereihenfolge; kleine Punkte werden dabei anhand des nächstliegenden Buchstabens statt nur der groben Zeilenfläche zugeordnet
- mathematische Seiten werden in räumliche Rechenzeilen gegliedert, ohne Brüche, Wurzeln, Hoch-/Tiefstellungen oder Integral-, Summen- und Produktgrenzen auseinanderzureißen; mehrere Zeilen erscheinen als sauber ausgerichtete KaTeX-Formel
- Kreuzgeometrie stabilisiert Pluszeichen zwischen Operanden, eine strengere offene S-Kurve unterscheidet Integrale von Ziffern und Klammern, und erkannte Grenzwerte sind vor nachfolgenden Klammer-, Fakultäts- und Prozentheuristiken geschützt
- das untrainierte Standardmodell enthält einen eigenen Unterstrich und wurde auf Version 4 angehoben; bestehende persönliche GlyphenWerk-Daten bleiben vollständig kompatibel und erhalten automatisch die neuen Standardbeispiele
- neue Regressionen prüfen Auswahl-Autoscroll nach oben und unten, Groß-/Kleinschreibung, Unterstrichposition, i-Punkte, Wortkorrektur, verbundene Wörter, mehrere Text- und Mathematikzeilen sowie Integrale mit Ober- und Untergrenze

## 2.37.0

- GlyphenWerk übernimmt in der eingebetteten FaNotes-Ansicht jetzt das vollständig aufgelöste Theme einschließlich Hintergrund-, Panel- und Textfarben, beider Akzentfarben, UI-Schrift und der Einstellung für reduzierte Bewegung
- die Theme-Brücke reagiert ohne Neuladen auf System- und Einstellungswechsel, validiert ausschließlich bekannte CSS-Variablen und lässt die weiße Schreibfläche für stabile Trainings- und Erkennungseingaben unverändert
- der getrennte Text-/Mathematik-Schalter wurde durch eine gemeinsame automatische Erkennung ersetzt, die für jede Eingabe Wortstruktur, Zeichenkonfidenz und räumliches Formellayout zusammen bewertet
- Sätze, Terme und vollständige Gleichungen können auf derselben Testfläche geschrieben werden; der erkannte Modus, seine Sicherheit und der wichtigste Entscheidungsgrund werden unmittelbar angezeigt
- bei erkannten Formeln bleiben Brüche, Wurzeln, Hoch- und Tiefstellungen sowie Ober- und Untergrenzen korrigier- und trainierbar, während bestätigte Buchstaben und Symbole dasselbe persönliche Modell verbessern
- neue Integrations- und Browserprüfungen sichern die Theme-Palette, die sichere iframe-Kommunikation und die gemeinsame Text-/Mathematik-Oberfläche für Linux, Windows und Web ab

## 2.36.0

- eine neue vollständig lokale neuronale Texterkennung liest ganze handschriftliche Zeilen und Wörter direkt, statt verbundene Schreibschrift künstlich in einzelne Glyphen zu zerlegen
- Deutsch und Englisch werden mit visueller CTC-Bewertung und konservativem Wortkontext kombiniert; ähnlich aussehende Buchstaben werden im Satzkontext aufgelöst, während Eigennamen und Fachbegriffe unverändert bleiben
- mehrere Schreibzeilen, natürliche Wortabstände und zusammenhängende Buchstaben funktionieren ohne vorheriges GlyphenWerk-Training; persönliche GlyphenWerk-Beispiele und die spezialisierte Mathematikerkennung bleiben als ergänzende Pfade erhalten
- die unsichtbare Transkription für die Suche verwendet dieselbe zeilenbasierte Engine, sodass noch nicht konvertierte handschriftliche Seiten deutlich zuverlässiger auffindbar sind
- Modell, Zeichensatz und Laufzeit werden ausschließlich lokal ausgeführt, vor der Nutzung per SHA-256 geprüft und erst beim ersten Erkennen geladen; Startzeit und initialer Web-Download bleiben dadurch unverändert
- neue Browser-Regressionen prüfen verbundene deutsche und englische Wörter, Wortabstände, mehrere Zeilen, Eigennamen-Schutz, Integrität sowie kalte und warme Erkennungslaufzeiten

## 2.35.0

- das vollständig lokale Standardmodell enthält jetzt drei eingebettete Handschriftstile sowie maßstabskorrekte Einlinienformen für häufige Kleinbuchstaben und funktioniert direkt ohne persönliches GlyphenWerk-Training
- kollidierende Standardbeispiel-IDs und eine falsche X/Y-Skalierung wurden behoben; ähnliche Schreibstile werden nun nach der nächstliegenden Form gewichtet, statt durch unpassende Druckvarianten verwässert zu werden
- verbundene Wörter erhalten mehr geometrisch begrenzte Segmentierungshypothesen, einen breiteren visuellen Kandidatenraum und deutsche beziehungsweise englische Präfixbewertung; breite Einzelzeichen bleiben gegen erfundene Worttrennungen geschützt
- alle Ziffern von 0 bis 9 besitzen zusätzliche handschriftliche Grundformen; Plus, Minus, Malzeichen, Gleichheitszeichen, Wurzel, Integral und Summe verwenden ebenfalls maßstabskorrekte Stiftvorlagen
- ein neuer Formtest unterscheidet den Wurzelhaken von Integral, Klammer und Ableitungsstrich, während berührende Serifen und Querstriche zusammenbleiben und Inhalte innerhalb einer Wurzel getrennt gruppiert werden
- eine echte Browser-Regression prüft die untrainierte Erkennung jetzt exakt mit 13 Einzelbuchstaben, fünf verbundenen Wörtern, 17 Ziffern und Mathematiksymbolen sowie `\sqrt{7}` und `\frac{2}{3}`

## 2.34.1

- der Updater prüft die lokal installierte Binärbasis vor dem Delta-Download und wechselt bei älteren, unter derselben Versionsnummer ausgelieferten Builds automatisch auf das vollständig signierte Vollpaket, statt mit „Die installierte FaNotes-Datei passt nicht zur Basis des differentiellen Updates“ abzubrechen
- die sichere Ausweichroute gilt unter Windows und Linux auch dann, wenn ein Delta nicht vollständig geladen oder nicht exakt rekonstruiert werden kann; das Vollpaket muss weiterhin Größe und SHA-256-Prüfsumme des signierten Manifests erfüllen
- Downloadgröße, Fortschritt und Installationsart wechseln sichtbar auf den tatsächlich verwendeten Vollupdate-Pfad, sodass anschließend unter Windows der Installer und unter Linux das geprüfte AppImage verwendet wird
- bei exakt passender Basis bleiben die kleinen differentiellen Updates unverändert der bevorzugte Normalfall

## 2.34.0

- der Textmodus erkennt jetzt auch Schreibschrift und Ligaturen, bei denen mehrere Buchstaben ohne Absetzen in einem einzigen durchgehenden Stiftstrich verbunden sind
- bis zu fünf streng begrenzte Segmentierungshypothesen suchen dünne, überwiegend horizontale Verbindungszüge; breite Einzelbuchstaben wie W bleiben vor falscher Auftrennung geschützt
- visuelle Form, Strichgeometrie, Buchstabenbreite sowie deutsche oder englische Wort- und Buchstabenfolgen bewerten jede mögliche Trennung gemeinsam statt Zeichen isoliert zu erraten
- das vollständig lokale Standardmodell enthält zusätzliche kursive Serifenvorlagen sowie synthetische Ein- und Ausgänge für verbundene Groß-, Klein- und Sonderbuchstaben und funktioniert weiterhin ohne vorheriges Training
- bereits ein persönliches Beispiel pro Buchstabe erzeugt einen gegen das Standardmodell stabilisierten Handschriftprototyp; echte Stiftgeometrie, Schräglagenvarianten und eine sichere persönliche Priorität reduzieren den nötigen Trainingsumfang
- erkannte Teilstücke behalten ihre echten Stiftpunkte, sodass eindeutige Kontextkorrekturen auch verbundene Buchstaben automatisch weiter personalisieren; Einzelzeichen, Mathematik, Brüche und räumliche Indizes verwenden unverändert ihre spezialisierten Pfade

## 2.33.0

- die Web-App wird auf der Produktwebsite jetzt als vollständige, sofort nutzbare FaNotes-Variante mit direktem Einstieg, Funktionsübersicht und eigener Browser-Vorschau präsentiert
- bestehende lokale Web-Vaults reparieren die betroffene Willkommensnotiz sicher, und isolierte Papier- sowie Markdown-Flächen verhindern die zuvor mögliche schwarze Darstellung
- ein ressourcenschonender Firefox/WebRender-Sicherheitsmodus reduziert auf der Website teure Transparenz-, Filter- und Animationskombinationen und verhindert Browser-Abstürze
- Windows- und Linux-Updatemanifeste werden für jede Sprache vollständig vor der Auslieferung signiert; ihre Ed25519-Prüfung bleibt bytegenau gültig und der Windows-Fehler zur ungültigen kryptografischen Signatur ist behoben
- der Auto-Updater lädt bei unterstützten Vorgängerversionen nur die geänderten Datenblöcke, rekonstruiert die neue App lokal und prüft sie vollständig mit SHA-256 sowie dem signierten Manifest

## 2.32.0

- die gesamte FaNotes-App, die integrierte GlyphenWerk-Oberfläche, die Web-App und die Produktwebsite wechseln anhand der System- beziehungsweise Browsersprache vollständig zwischen Deutsch und Englisch; in den Einstellungen kann die Sprache zusätzlich fest gewählt werden
- das erste Onboarding bietet die vier Einsatzprofile Schule, UNI, Privat und Arbeit und bereitet jeweils passende, frei anpassbare Startordner vor
- die Website positioniert FaNotes als ruhigen Denk- und Notizraum für alle Lebensbereiche, zeigt die vier Profile in einer eigenen responsiven Sektion und verwendet keine Produktvergleiche mehr
- GlyphenWerk-ZIP-Dateien lassen sich weiterhin in den Einstellungen und neu direkt im sichtbaren GlyphenWerk-Kopfbereich importieren
- native Wayland-Sitzungen entfernen Vulkan auch aus erzwungenen Chromium-Featurelisten und überschreiben versehentlich gesetztes ANGLE-Vulkan mit hardwarebeschleunigtem OpenGL/EGL; nur der ausdrückliche Diagnose-Schalter kann Vulkan noch aktivieren
- die Willkommensnotiz verwendet für Strg+Z kein fehleranfälliges Inline-Code-Markup mehr; vorhandene betroffene deutsche und englische Willkommensdateien werden ausschließlich an dieser exakten Stelle repariert
- Übersetzungs-, Onboarding-, Start-, Rendering-, Website-, GlyphenWerk- und Sicherheitsprüfungen sichern denselben Stand für Linux, Windows und Web ab

## 2.31.0

- das Einstellungsfenster ordnet sämtliche vorhandenen Optionen in die drei klaren Gruppen „Aussehen & Schreiben“, „Stift & Arbeitsbereich“ und „FaNotes & System“, ohne eine bisherige Anpassungsmöglichkeit zu entfernen
- eine sofortige lokale Suche findet Einstellungen über Namen, Synonyme und Funktionen und springt direkt zur passenden Karte; die grössere responsive Oberfläche bleibt auf kleinen Fenstern vollständig bedienbar
- die Darstellungskarte nutzt ihre Breite ohne Leerräume, alle sechs Themes behalten WCAG-AA-Kontrast und Einstellungen besitzen eine ruhigere Typografie, konsistente Abstände sowie eindeutige Fokuszustände
- Microsoft-OneNote-Notizbücher lassen sich als `.one`, `.onetoc2`, `.onepkg` oder OneDrive-ZIP direkt in den aktiven Vault importieren; Notizbuch-, Abschnittsgruppen-, Abschnitts-, Seiten- und Unterseitenhierarchie bleiben erhalten
- OneNote-Seiten bewahren Positionen, Formatierung, Tabellen, Listen, Bilder, Freihand-Ink, Mathematik und durchsuchbaren Text in einer isolierten originalgetreuen Papieransicht; jede Seite erhält zusätzlich eine normale Markdown-Notiz
- Originalquellen und Anlagen werden bytegenau mit SHA-256-Manifest gespeichert, aber mit inertem Dateityp niemals ausgeführt; Archivpfade, Symlinks, Dateisignaturen, Größen und Anzahl werden vor und nach dem Entpacken streng begrenzt
- die OneNote-Konverter werden erst nach einem ausdrücklich gestarteten Import geladen, aus dem signierten `app.asar` in einen hashgeprüften privaten Werkzeugcache entfaltet und dadurch auch mit reinen Delta-Updates vollständig ausgeliefert
- der Linux-Startpfad lädt keine native Chromium-Rechtschreibengine mehr, verschiebt Updateprüfung, Vault-Vollabgleich, Willkommen-Migration und lokale Wörterbuchanalyse bis deutlich nach dem interaktiven Editor und reduziert eingebettete Startschriften
- fünf reale Starts der nativen Arch-/Portable-Installation mit 10.000 Notizen erreichten im Mittel 353 ms bis zur Shell und 766 ms bis zum Editor; der langsamste Lauf blieb mit 827 ms weit unter dem 3-Sekunden-Ziel
- der gesamte Prozessbaum verbrauchte dabei im ersten 3-Sekunden-Fenster durchschnittlich 0,88 CPU-Sekunden; ein Langseitentest mit 2.000 Strichen hielt p95 bei 16,7 ms ohne Frame über 25 ms und 20 MiB Renderer-Heap
- Linux, Windows und Web verwenden denselben neuen Settings- und Inhaltscode; Import-, Sicherheits-, Menü-, Theme-, Rendering-, Delta-, Startzeit- und CPU-Regressionstests sichern die Veröffentlichung ab

## 2.30.0

- die gemeinsame Tastaturansicht unterstreicht mögliche Rechtschreibfehler wie in Word direkt mit einer klaren roten Wellenlinie
- Deutsch und Englisch werden lokal pro Textzeile automatisch erkannt; gemischte Notizen dürfen beide Sprachen gleichzeitig enthalten und zeigen den erkannten Modus in der Statusleiste
- Wörter, die in einer der beiden Sprachen korrekt sind, bleiben auch in gemischten Schulnotizen unmarkiert; Schweizer Schreibweisen mit `ss` und zusammengesetzte deutsche Wörter werden berücksichtigt
- Mathematik, LaTeX, Inline- und Blockcode, URLs, Mailadressen, HTML, Markdown-Linkziele, Hashtags, Abkürzungen und bekannte FaNotes-Fachbegriffe sind bewusst von der Textprüfung ausgenommen
- das gerade geschriebene Wort wird erst nach dem Verlassen oder einer kurzen Schreibpause bewertet, sodass die Wellenlinie beim Tippen nicht flackert
- beide Wörterbücher sind als rund 620 KiB große, integritätsgeprüfte Filter eingebettet, werden erst nach dem ersten Editor-Render geladen und benötigen weder Netzwerk noch AI
- derselbe Prüfpfad läuft unter Linux, Windows und in der installierbaren Web-App; Wörterbuchdateien werden im PWA-Cache auch offline bereitgehalten
- Logik-, Integritäts-, Sprach-, Markdown-, Desktop-Rendering- und Webtests sichern Tippfehler, Mischtext, Schweizer Orthografie, Ausnahmen, Statusanzeige und rote Darstellung ab

## 2.29.0

- der bisherige LM-Studio-Dialog ist ein gemeinsamer AI-Bereich mit klaren Anbieter-Karten für LM Studio, Ollama, OpenAI, Gemini, Anthropic und OpenCode
- jeder Anbieter besitzt eigene, verständlich beschriftete Verbindungs-, Zugangsdaten- und Modellfelder; Modelllisten werden direkt über die jeweilige offizielle Schnittstelle geladen
- alle neun bisherigen Notizaktionen, ihre Mehrfachauswahl sowie gerenderte und rohe Markdown-Vorschau funktionieren unverändert mit jedem Anbieter
- LM Studio, Ollama und OpenCode dürfen ausschließlich geprüfte localhost- oder private LAN-Adressen erreichen; Weiterleitungen, eingebettete Zugangsdaten und öffentliche benutzerdefinierte Ziele werden blockiert
- OpenAI, Gemini und Anthropic verwenden feste offizielle HTTPS-Endpunkte, begrenzte Anfragen und anbieterspezifische Antwortparser
- Desktop-Zugangsdaten werden mit Electrons Betriebssystemspeicher verschlüsselt, nie in Vault-Backups übernommen und im Browser für Cloud-Anbieter nach dem Schließen des AI-Bereichs vergessen
- die Web-App leitet Cloud-Anfragen über einen ursprungsgeprüften, ratebegrenzten Proxy weiter, der Schlüssel weder speichert noch protokolliert; lokale Anbieter bleiben direkte Verbindungen vom eigenen Browser
- OpenCode-Sitzungen werden für jede Vorschau isoliert angelegt und anschließend gelöscht; Datei-, Shell-, Such-, Web- und Unteragentenwerkzeuge sind im Notizkontext ausdrücklich deaktiviert
- neue Adapter-, Sicherheits-, Desktop- und Web-Renderingtests prüfen alle sechs Anbieter, Header, URL-Grenzen, Sitzungsbereinigung, geheime Einstellungen und die responsive Oberfläche

## 2.28.0

- die überladene Notiz-Toolbar konzentriert sich jetzt auf die drei häufigsten Aktionen; Ansicht und Datei liegen in einem klar beschrifteten, gruppierten Notizmenü
- Fokusmodus, Gliederung und Dateizugriff besitzen verständliche Beschreibungen, eindeutige aktive Zustände, Tastaturbedienung und Screenreader-Semantik
- das Zeichenstudio ist in die Bereiche Pinsel, Farben und Piktogramme gegliedert, sodass nie mehr alle umfangreichen Werkzeuggruppen gleichzeitig sichtbar sind
- eine gemeinsame, stets erreichbare Einstellungsleiste hält Breite, Deckkraft und Spezialoptionen beim Wechsel zwischen den Zeichenbereichen stabil
- Datei- und Ordner-Kontextmenüs zeigen nun Art und Namen des ausgewählten Elements und ordnen Aktionen unter Erstellen, Darstellung und Verwalten ein
- Abstände, Schatten, Radien, Hover-, Fokus- und Öffnungsanimationen wurden für eine ruhigere visuelle Hierarchie über alle sechs Themes hinweg vereinheitlicht
- kleine Fenster erhalten automatisch einspaltige Zeichenmenüs und sichere viewportgebundene Kontextmenüs ohne abgeschnittene Aktionen oder horizontales Scrollen
- reduzierte Bewegung, WCAG-AA-Kontraste, ARIA-Tabs und semantische Menürollen werden durch neue statische und echte Electron-Renderingtests abgesichert

## 2.27.0

- das Zeichenstudio enthält jetzt eine integrierte Bibliothek mit 25 direkt einfügbaren Icons und Piktogrammen für Schule, Symbole und Alltag
- Buch, Rechner, Labor, Atom, Globus, Idee, Stift, Computer, Markierungen, Personen, Zeit, Medien und weitere häufige Motive sind kategorisiert und vollständig per Tastatur sowie Screenreader erreichbar
- ein ausgewähltes Piktogramm wird per Stift- oder Mausklick an der gewünschten Stelle der normalen Papierseite platziert; das Werkzeug bleibt für beliebig viele Wiederholungen aktiv
- Größe von 20 bis 180 Pixeln, freie Drehung, Deckkraft, 14 Vollfarben, eigene Farben und alle sieben Spezialtinten wirken auch auf Piktogramme
- die Symbole werden als auflösungsunabhängige Vektorpfade gerendert und bleiben dadurch beim Zoomen, Exportieren sowie auf Linux, Windows und im Web scharf
- Piktogramme verwenden denselben Undo-, Redo-, Autosave- und Löschpfad wie Zeichnungen; der Radierer berücksichtigt dabei ihre vollständige sichtbare Fläche
- gespeicherte Symbolkennung, Größe und Drehung werden beim Laden streng validiert, während ältere Zeichnungsdateien unverändert kompatibel bleiben
- Icons und Piktogramme sind von Handschrift getrennt und gelangen weder in die unsichtbare Suchtranskription noch in Text-, Mathematik- oder Rechenwegerkennung
- die responsive Bibliothek passt Anzahl und Anordnung der Symbole an kleine Fenster an und verwendet ausschließlich kontrastsichere Theme-Farben
- statische und echte Electron-Renderingtests prüfen alle 25 Motive, Kategorien, direkte Platzierung, Rotation, Autosave, JSON-Wiederöffnung und die Erkennungstrennung

## 2.26.0

- der bestehende Stiftmodus besitzt jetzt einen eigenen Zeichenmodus direkt auf derselben Papierseite; Tastaturtext, Handschrift und Zeichnungen bleiben gemeinsam sichtbar und editierbar
- acht eigenständig gerenderte Werkzeuge decken Fineliner, Bleistift, Marker, druckdynamischen Pinsel, Kalligrafiefeder, Textmarker, Aquarell und Spray ab
- 14 sofort verfügbare Vollfarben, eine freie Farbauswahl sowie Regenbogen-, Aurora-, Sonnenuntergang-, Ozean-, Gold-, Silber- und Neon-Spezialtinte ermöglichen deutlich vielseitigere Skizzen
- Breite und Deckkraft lassen sich fein einstellen; die zuletzt verwendete Kombination aus Pinsel, Farbe, Spezialtinte, Breite und Deckkraft wird lokal für die nächste Sitzung gemerkt
- Druck geeigneter Grafiktabletts beeinflusst Bleistift, Pinsel, Kalligrafie und Aquarell, während Marker, Fineliner, Textmarker und Spray bewusst gleichmässig bleiben
- Texturen und Spraypartikel verwenden eine pro Strich gespeicherte stabile Kennung, damit Zeichnungen nach Speichern, Neustart und Plattformwechsel exakt gleich aussehen
- vorhandene Zeichnungsdateien bleiben vollständig kompatibel; alle neuen Felder werden beim Laden streng validiert und auf sichere Werte begrenzt
- Kunststriche sind intern von Handschrift getrennt und gelangen weder in die unsichtbare Suchtranskription noch in Text-, Mathematik-, Bereichs- oder Rechenwegerkennung
- die einklappbare Zeichenpalette passt sich an kleine Fenster an, bleibt in der gemeinsamen Word-/Obsidian-artigen Seitenansicht und respektiert reduzierte Bewegung sowie sämtliche Themes
- der echte Electron-Renderingtest zeichnet einen Aurora-Spraystrich, wartet auf Autosave, öffnet die gespeicherte JSON-Zeichnung erneut und prüft Pinsel, Spezialfarbe, Textur-ID und die leere Handschrifttranskription

## 2.25.0

- der erste Start führt jetzt in drei kurzen, verständlichen Schritten durch FaNotes: Willkommen, gemeinsames Schreiben mit Tastatur und Stift sowie die persönliche Fächerauswahl
- eine animierte, echte FaNotes-Vorschau zeigt schon vor der Einrichtung, wie Ordner, Markdown, Handschrift und die Suche zusammenspielen
- die Schreibvorschau zeichnet Tinte schrittweise, erklärt die optionale Umwandlung und macht die unsichtbare Suchtranskription verständlich
- die Fortschrittsanzeige erlaubt das sichere Vor- und Zurückspringen; ein direkter Weg zur Fächerauswahl bleibt für erfahrene Nutzer erhalten
- gestaffelte Übergänge, gezeichnete SVG-Tinte und ruhige Tiefenbewegungen verwenden nur GPU-freundliche Eigenschaften und vergrössern den normalen Startpfad nicht, weil das Onboarding weiterhin separat geladen wird
- Systemeinstellung und FaNotes-Option „Bewegung reduzieren“ schalten alle dekorativen Bewegungen zuverlässig ab, ohne Inhalte zu verstecken
- Fokusführung, semantische Schrittanzeige, verständliche Beschriftungen und Live-Status machen die Einrichtung vollständig per Tastatur und Screenreader bedienbar
- kleine Fenster sowie alle sechs Themes besitzen eine eigene responsive, kontrastsichere Darstellung; der Webtest durchläuft alle drei Schritte und prüft Vorschau, Fächer und Abschluss

## 2.24.0

- das Suchfeld in der Seitenleiste ist jetzt wirklich direkt beschreibbar; Text, Dateinamen und die unsichtbare Handschrifttranskription werden in einer synchronisierten Vault-Suche zusammengeführt
- die Suche besitzt klarere Leerzustände, Trefferanzahl, Löschen per Knopfdruck, vollständige Tastaturnavigation und lässt sich zuverlässig mit Escape schließen
- Strg+S speichert nun auch ausserhalb des Markdown-Editors den gesamten aktuellen Arbeitsstand aus Text, Handschrift und Arbeitsblättern
- Strg+Tab und Strg+Umschalt+Tab wechseln zyklisch durch offene Notizen; Strg+W schließt nur den aktiven Notiz-Tab und niemals versehentlich das Electron-Fenster
- Notiz-Tabs sind vollständig per Tastatur und Screenreader bedienbar, zeigen ihren gesamten Pfad, scrollen beim Wechsel ins Blickfeld und lassen sich per Mittelklick schließen
- die linke Werkzeugleiste erklärt ihre Funktionen und Kürzel mit schnellen, theme-sicheren Tooltips; Toolbar-Schalter kommunizieren ihren Zustand zusätzlich semantisch
- Lade-, Fehler- und Leerzustände wurden ruhiger, verständlicher und handlungsorientierter gestaltet, ohne neue schwere Startabhängigkeiten einzuführen
- Statusleiste und Seitenleiste verwenden jetzt klare Aussagen wie „Schreibmodus“, „Gespeichert“ und „Lokal & privat“ statt technischer oder missverständlicher Statusbegriffe
- Meldungen bleiben bei Fehlern länger sichtbar, begrenzen sich auf vier Einträge, sind zugänglich angekündigt und können direkt geschlossen werden
- wichtige Navigations- und Dateibaumtexte sind besser lesbar; Abstände, Fokuszustände, kleine Fenster und alle sechs Themes wurden gemeinsam nachgeschärft
- der echte Electron-Renderingtest prüft zusätzlich direkte Vault-Suche, synchronisierte Suchwerte, Escape, Tabwechsel und sicheres Schließen einzelner Tabs

## 2.23.0

- der lokale, streng validierte Dateibaum-Cache öffnet die Oberfläche jetzt unabhängig von der Antwortzeit eines eingebundenen NAS; erst tatsächliches Lesen oder Schreiben einer Notiz wartet auf die vollständige Vault-Prüfung
- die einmalige Suche nach früheren App-Profilen läuft parallel zur Electron-Initialisierung und wird nach erfolgreichem Abschluss dauerhaft übersprungen
- unmittelbar aufeinanderfolgende Root-Prüfungen desselben sicheren Startvorgangs werden zusammengefasst, wodurch insbesondere SMB-/NFS-Vaults doppelte Netzwerk-Rundreisen vermeiden
- das Aktualisieren einer unveränderten alten Willkommensnotiz liegt nun außerhalb des interaktiven Startfensters
- der CodeMirror-Editor wird direkt nach dem ersten sichtbaren Frame parallel zu Cache- und Dateiarbeit vorgeladen; ein gemeinsames Modul-Promise verhindert doppelte Chunk-Anforderungen
- die nur einmal benötigte Fächerauswahl liegt in einem eigenen, bedarfsgeladenen Modul und vergrößert normale Folgestarts nicht mehr
- eingebettete Handschriftseiten und Arbeitsblätter rendern bei normaler Tastatureingabe nicht mehr unnötig erneut; stabile Referenzen halten ihre Canvas- und Dokumentzustände vollständig unabhängig
- Tab-Zeilen, Ordnersortierungen und LM-Studio-Kontextdaten werden wiederverwendet beziehungsweise nur noch bei tatsächlichem Bedarf berechnet
- die reproduzierbare Messung mit 2.000 Notizen verbessert den Mittelwert von 290 auf 272 ms bis zur Oberfläche und von 664 auf 634 ms bis zum interaktiven Editor; der robuste Median liegt bei 253/605 ms und der Langseitentest mit 2.000 Strichen hält p95 bei 16,7 ms ohne Frame über 25 ms

## 2.22.0

- die Stiftseite verwendet jetzt getrennte Ebenen für fertige und aktive Tinte; während eines Stiftzugs wird nur noch der neue Linienabschnitt gezeichnet, ohne die vollständige Seite pro Frame zu löschen, zu kopieren oder neu aufzubauen
- Undo und Redo teilen unveränderliche Strichdaten sicher zwischen Verlaufsschritten, statt bei jedem Aufsetzen sämtliche Punkte einer langen Seite tief zu kopieren
- Handschrift-Autosave schreibt die kompakte editierbare JSON-Seite im Browser-Leerlauf und erzeugt das hochauflösende PNG nur noch dann, wenn „Seite als Bild einfügen“ tatsächlich gewählt wird
- das Desktop-Dateiformat akzeptiert deshalb sichere JSON-only-Zwischenstände; vorhandene PNG-Vorschauen bleiben unangetastet und explizit eingefügte Markdown-Bilder werden weiterhin vollständig erzeugt und validiert
- grosse bestehende Handschriftseiten lösen beim Öffnen keine sofortige doppelte Vollseitenerkennung mehr aus; dadurch bleibt der Editor nach dem Laden ruhig und reaktionsfähig
- die unsichtbare Suchtranskription erkennt nach neuer Tinte nur den relevanten letzten Schreibkontext, arbeitet in begrenzten Blöcken und läuft automatisch im unfokussierten beziehungsweise minimierten Fenster
- jede neue Stiftberührung oder die Rückkehr zur App unterbricht laufende Hintergrundanalyse, sodass aktive Eingabe immer Vorrang vor Indexierung und lokalem Kontextlernen hat
- Radierer und Durchkritzelpfad verwerfen räumlich entfernte Striche über zwischengespeicherte Grenzen, bevor teure Segmentabstände berechnet werden
- der reproduzierbare Linux-Extremtest umfasst jetzt echten Pointer-Input, 2.000 Striche, Autosave, Suchindex, CPU-Zeit, Frametimes, Heap und den Nachweis, dass Autosave kein PNG neu berechnet
- Renderer, Speicherformat und Hintergrundsteuerung sind plattformneutral; Windows verwendet denselben effizienteren Stift- und Autosave-Code

## 2.21.0

- Linux öffnet grosse lokale und eingebundene Vaults über einen neuen schnellen Verzeichnisdurchlauf, der für reguläre Dateien nicht mehr je einen zusätzlichen Metadatenzugriff ausführt
- ein streng validierter, vaultgebundener Dateibaum-Cache macht Folgestarts sofort nutzbar; ein vollständiger Hintergrundabgleich übernimmt danach externe Änderungen ohne die erste Eingabe zu blockieren
- Updater, Delta-Kryptografie und Rechtschreibwörterbücher werden erst nach dem interaktiven Editor geladen und konkurrieren nicht mehr mit dem sichtbaren App-Start
- Mathematik-Renderer und aufwendige Markdown-Vorschauen werden bedarfsgerecht geladen; normale Notizen müssen diese Pakete beim Start nicht mehr parsen
- reproduzierbare Linux-Electron-Messung mit 2.000 Notizen verbessert die mittlere Zeit bis zur Shell von 316 auf 259 ms und bis zum Editor von 713 auf 629 ms; mit 10.000 Notizen sinkt der Editorstart von 868 auf 749 ms
- ein neuer echter Electron-Renderingtest prüft sechs Themes, Mathematik, Klappbereiche, Einstellungen, Stiftebene, GlyphenWerk und die Mindestgrösse 940 × 640 auf Rendererfehler, Überläufe und falsch positionierte Leisten
- alle Theme-Grundfarben bestehen weiterhin WCAG AA; die gleichen sicheren Ladegrenzen gelten auch im Windows-Build

## 2.20.0

- beim ersten Start erscheint jetzt eine eigene, theme-sichere Fächerauswahl statt ungefragt alle vorgefertigten Ordner anzulegen
- Mathematik, AMAT, Deutsch, Englisch, Physik, Chemie, Biologie, Geschichte, Informatik und Wirtschaft lassen sich einzeln oder gemeinsam auswählen
- AMAT und Wirtschaft sind als neue vorgefertigte Fächer mit eigener Farbe und verständlicher Beschreibung verfügbar
- der Ordner `Eingang` bleibt als klar gekennzeichnete, feste Schnellablage immer dabei; auch ein Start ausschließlich mit Eingang ist möglich
- die Auswahl wird im geschützten Main-Prozess validiert, atomar gespeichert und kann nach einem abgebrochenen Start ohne doppelte oder halbfertige Ordner fortgesetzt werden
- bestehende FaNotes-Vaults und Konfigurationen erhalten den Ersteinrichtungsbildschirm nicht rückwirkend und werden nicht automatisch verändert
- Linux- und Windows-App verwenden denselben Ersteinrichtungsablauf und dieselben Fächervorlagen

## 2.19.0

- die automatisch erzeugte `Willkommen.md` enthält jetzt eine vollständige, direkt ausführbare Einführung in den Handschrift-Workflow von FaNotes
- erklärt werden Schreiben auf der gemeinsamen Papieransicht, Druck- und Stifteinstellungen, automatisches Speichern sowie vollständig handschriftliche Seiten ohne Konvertierungszwang
- eigener Abschnitt für natürliches Löschen per Durchkritzeln, einstellbare Empfindlichkeit, präzisen Radierer und Wiederherstellung mit `Strg+Z`
- Bereichs- und Seitenkonvertierung, automatische Text-/Mathematik-Erkennung, lokale unsichtbare Suchtranskription und Personalisierung mit GlyphenWerk werden verständlich eingeführt
- Mathematik-Löser, Mathematik-Korrigierer und Text-zu-Handschrift erhalten kurze Anwendungshinweise sowie eine kleine Checklisten-Übung zum direkten Ausprobieren
- vorhandene `Willkommen.md`-Dateien werden nur aktualisiert, wenn sie bytegenau der früheren unveränderten FaNotes-Vorlage entsprechen; persönliche Ergänzungen bleiben unangetastet
- Desktop-App und Browser-Vorschau verwenden inhaltlich dieselbe neue Einführung

## 2.18.0

- die Empfindlichkeit der Durchkritzel-Löschung lässt sich unter „Stift & Erkennung“ stufenlos von 0 bis 100 Prozent einstellen
- eine niedrige Empfindlichkeit verlangt längere Gesten mit mehr Richtungswechseln und Tintenüberschneidungen; eine hohe Empfindlichkeit löscht bereits nach einem kürzeren, weiterhin eindeutigen Durchkritzeln
- die gewählte Stufe wird dauerhaft gespeichert und gilt identisch für Stift-, Windows-Ink-, Wayland- und Mauseingaben
- einzelne Durchstreichungen, normale Buchstaben, Wurzelzeichen, vertikale Kratzer und Gesten auf leerem Papier bleiben unabhängig von der Empfindlichkeit geschützt

## 2.17.0

- der automatische Updater überträgt nicht mehr das vollständige Programm, sondern ausschließlich die gegenüber der installierten Version neuen oder geänderten Binärblöcke
- inhaltsabhängige Blockgrenzen erkennen unveränderte Daten auch dann wieder, wenn sich ihre Position innerhalb eines AppImage oder einer App-Komponente verschoben hat
- Linux rekonstruiert das neue AppImage aus lokalen Blöcken und dem kleinen Delta-Paket; erst die vollständige SHA-256-Prüfung gibt den atomaren Austausch frei
- Windows aktualisiert die installierte `app.asar`-Komponente differentiell, ohne den kompletten NSIS-Installer erneut herunterzuladen
- jedes Delta ist exakt an Plattform, Basisversion, Zielversion, Quellhash und Zielhash gebunden und zusätzlich über das Ed25519-signierte Update-Manifest abgesichert
- abgebrochene Delta-Downloads werden per HTTP Range fortgesetzt; eine fehlerhafte lokale Basis, ein manipuliertes Paket oder ein unvollständiger Operationsplan werden vor jeder Installation verworfen
- Linux und Windows behalten einen geprüften Rückfallstand und starten nach dem Wechsel ein achtsekündiges Gesundheitsfenster; bei einem frühen Absturz wird automatisch zurückgerollt
- die Update-Oberfläche zeigt nun die tatsächlich übertragene Delta-Größe und erklärt, dass unveränderte Programmdaten direkt aus der lokalen Installation stammen
- wenn für eine ungewöhnliche oder übersprungene Basisversion noch kein passendes Delta existiert, lädt FaNotes nicht stillschweigend das gesamte Programm neu; der vollständige Installer bleibt ausschließlich als manueller Website-Download verfügbar

## 2.16.0

- Text- und Mathematikerkennung funktionieren jetzt sofort nach der Installation, auch wenn noch kein einziges persönliches GlyphenWerk-Beispiel vorhanden ist
- das vollständig lokale Standardmodell deckt 162 Zeichenklassen ab: Groß- und Kleinbuchstaben, Zahlen, Umlaute, griechische Zeichen, Satzzeichen sowie den gesamten FaNotes-Mathematikkatalog
- kombinierte Referenzen aus eingebetteten Druckformen, einlinigen Roman-Simplex-Zeichen und speziell konstruierten Mathematikpfaden erkennen sowohl originale Symbolformen als auch typische Stiftformen
- robuste Standardvorlagen für unter anderem `0`, `7`, `+`, `=`, Brüche, `√`, `∫`, `∑`, Produkte, Mengenoperatoren, Logikzeichen und Pfeile
- automatische Moduswahl, deutscher beziehungsweise englischer Wortkontext, unsichtbares Suchtranskript, Mathematik-Löser und Mathematik-Korrektur verwenden das Standardmodell auch bei leerem Training
- persönliche GlyphenWerk-Beispiele bleiben getrennt gespeichert und erhalten bei passenden Formen Vorrang; das Standardmodell wird dabei schrittweise durch die eigene Handschrift ergänzt statt ersetzt
- GlyphenWerk-Test und FaNotes-Konvertierungsdialog kennzeichnen klar, ob nur das Standardmodell oder zusätzlich persönliche Beispiele aktiv sind; Training ist nun ausdrücklich optional
- der Standardzeichensatz wird erst beim Öffnen der Handschriftfunktionen geladen, erzeugt keine IndexedDB-Daten und nutzt für schnelle Modellstarts keine unnötige Datenaugmentation
- Lizenzhinweise und vorgeschriebene Anerkennungen für die verwendeten Hershey-Roman-Simplex-Vektordaten liegen den App-Paketen bei

## 2.15.0

- GlyphenWerk ist jetzt als eigener, vollständig sichtbarer Bereich in die FaNotes-Seitenleiste integriert
- Training, Live-Test, Sammlung und ZIP-Export lassen sich direkt in der Seitenleiste wechseln; der aktive Bereich bleibt in Breadcrumb und Statusleiste sichtbar
- FaNotes und das eingebettete GlyphenWerk synchronisieren die aktive Ansicht über eine validierte lokale Nachrichtenbrücke, ohne den Arbeitsbereich neu zu laden
- Trainingsstand und persönlicher Modellfortschritt erscheinen unmittelbar in der Seitenleiste und aktualisieren sich nach jedem gespeicherten oder entfernten Beispiel
- die doppelte GlyphenWerk-Navigation im Arbeitsbereich wurde entfernt, sodass die gesamte Seitenbreite für Zeichenfläche, Erkennungsergebnis und Datensatzverwaltung verfügbar bleibt
- das Seitenleisten-Layout funktioniert mit allen FaNotes-Themes, an der minimalen Fenstergröße sowie mit ein- und ausgeklappter Leiste ohne horizontale Überläufe
- Linux- und Windows-Ausgabe verwenden denselben neuen GlyphenWerk-Arbeitsbereich und dieselbe lokale Erkennungsdatenbank

## 2.14.0

- GlyphenWerk ist jetzt vollständig in FaNotes eingebettet: **Erfassen**, **Erkennung testen**, **Sammlung** und **Exportieren** öffnen sich als eigener Arbeitsbereich ohne separate Website oder App
- ein neuer GlyphenWerk-Button in Seitenleiste und Befehlspalette sowie `Strg+Umschalt+G` öffnen Training und Live-Test direkt aus jeder Notiz
- bestätigte Zeichen, Korrekturen, eigene Symbolklassen und trainierte Hoch-/Tiefstellungen beziehungsweise Integral- und Summengrenzen werden unmittelbar in die FaNotes-Erkennungsdatenbank synchronisiert
- die Synchronisierung ist lokal, fortlaufend und abgesichert: Nachrichten werden an das eingebettete FaNotes-Fenster gebunden, Datensätze streng validiert und nur von GlyphenWerk verwaltete Beispiele automatisch entfernt
- der Stiftmodus führt bei fehlendem Training direkt zu GlyphenWerk; der bisherige ZIP-Import und vollständige ZIP-Export bleiben für Backups und bestehende Datensätze verfügbar
- responsive Einbettung ohne horizontale Überläufe sowie eine gezielte Electron-CSP-Freigabe ausschließlich für das mitgelieferte lokale GlyphenWerk
- reale Electron-Browsertests prüfen alle vier Tabs, die direkte Datenübernahme in IndexedDB, das Entfernen synchronisierter Beispiele und die Layoutbreite
- neue natürliche Löschgeste im Stiftmodus: vorhandene Handschrift mehrfach durchkritzeln und der abgedeckte Wortbereich verschwindet unmittelbar
- identische Geometrie-Erkennung für Windows Ink, Wayland, X11 und Maus durch plattformneutrale Auswertung in Seitenkoordinaten
- robuste Absichtserkennung kombiniert horizontale Richtungswechsel, Pfaddichte, Selbstkreuzungen und echte Berührungen mit bereits vorhandener Tinte
- normale Buchstaben, einzelne Durchstreichungen, Wurzelzeichen, vertikale Gesten und Kritzeleien auf leerem Papier bleiben unverändert als Zeichnung erhalten
- getrennt geschriebene Buchstaben, Punkte und Querstriche sowie vollständig verbunden geschriebene Wörter werden gemeinsam als abgedeckter Wortbereich entfernt
- jedes Durchkritzeln ist ein einzelner Undo-/Redo-Schritt; Erkennungsresultat, unsichtbares Suchtranskript, Autospeicherung und Canvas-Cache werden anschließend korrekt aktualisiert
- neue deterministische Gestentests schützen Wortgrenzen, benachbarte Zeilen, verbundene Schrift und die wichtigsten Fehlaktivierungsfälle

## 2.13.0

- vollständige Windows-10/11-x64-Ausgabe mit derselben Oberfläche und demselben Funktionsumfang wie Linux: Markdown-Vault, gemeinsame Tastatur-/Stiftseite, Handschrifterkennung, Arbeitsblätter, Mathematik, Text-zu-Handschrift und LM Studio
- nativer Windows-Benutzerinstaller mit Startmenü- und Desktop-Verknüpfung sowie eine einzelne portable Windows-EXE ohne Installationspflicht
- plattformneutraler Updatekern wählt strikt den passenden Linux- oder Windows-Kanal, validiert Dateiname und Downloadadresse und blockiert plattformfremde Manifeste
- Windows-Updates werden per Ed25519-signiertem Manifest angeboten, unterbrechbar heruntergeladen und vor dem lautlosen NSIS-Upgrade vollständig über Größe und SHA-256 geprüft
- Linux-AppImage-Updates behalten ihren atomaren Austausch und Rückfallpfad unverändert; Update-Einstellungen beschreiben nun das aktuelle Betriebssystem korrekt
- Website mit automatisch vorausgewähltem Windows-/Linux-Download, sichtbarem Plattformumschalter, getrennten Installer-/Portable-Karten und plattformspezifischen Installationsanleitungen
- Release-API erkennt vollständige Windows- und Linux-Paketsätze unabhängig, liefert getrennte signierte Plattformmanifeste und unterstützt Range-Downloads für alle vier Formate
- Windows-spezifische Regressionstests prüfen Manifestbindung, manipulierte Plattformdaten, Paketnamen, URLs, fortsetzbare Downloads, EXE-Hash und Installerstartargumente

## 2.12.0

- Editor-Eingaben werden in kurzen, verlustfreien Paketen an React und die Autospeicherung übergeben; Speichern, Tabwechsel und Beenden schreiben den letzten Stand weiterhin sofort synchron fest
- die Stiftansicht hält alle abgeschlossenen Striche in einem separaten Canvas-Cache und zeichnet pro Eingabeframe nur den gerade aktiven Strich neu
- zwischengespeicherte Zeigergeometrie und gemeinsam verarbeitete Radierer-Punkte vermeiden Layout-Abfragen und wiederholtes Filtern für jedes einzelne Coalesced Pointer Event
- PNG-Exportdaten werden zwischen Autospeicherung und unsichtbarer Suchtranskription wiederverwendet, statt dieselbe hochauflösende Seite mehrfach zu rendern und zu codieren
- automatische Handschrifttranskription startet nur nach echten Tintenänderungen im Browser-Leerlauf, pausiert in verborgenen Fenstern und verändert die aktive Eingabereaktion nicht
- Dateibaum, Formatierungsleiste, Zeichenfläche, Wortzählung und Theme-Farbvariablen vermeiden unnötige React-Neuberechnungen beim Schreiben
- Chromium drosselt Hintergrundfenster; dekorative Animationen pausieren ohne Fokus und die native Rechtschreibprüfung wird bei deaktivierter Option tatsächlich abgeschaltet
- ein neuer Effizienz-Regressionscheck bündelt 1.000 simulierte Editor-Ereignisse auf einen React-Snapshot und weist im Langseitenmodell 94,9 % weniger wiederholte Strichdurchläufe nach
- reale Browserprüfungen decken schnelle Tastatureingabe, Autospeicherung, lange Stiftbewegungen und die Fokus-/Energiedrosselung ohne Laufzeitfehler ab

## 2.11.0

- neuer **Mathe-Korrigierer** direkt in der Stift-Toolbar mit frei aufziehbarer Auswahl für komplette mehrzeilige Gleichungs- und Termumformungen
- räumliche Zeilensegmentierung hält Brüche, Wurzeln sowie Hoch- und Tiefstellungen in ihrem jeweiligen Rechenschritt zusammen
- lokale symbolische Prüfung vergleicht Terme, Gleichungsreste und vollständige Lösungsmenge und stoppt sichtbar beim ersten beweisbaren Fehler
- präzise Markierung der veränderten Handschriftstelle; verlorene oder unzulässig hinzugefügte Lösungen werden als fehlerhafte ganze Zielzeile hervorgehoben
- erkannte Rechenzeilen, Erkennungssicherheit und Begründung jedes Übergangs erscheinen in einem theme-sicheren Prüfpanel und lassen sich vor einer erneuten Analyse korrigieren
- dreistufige Sicherheitslogik: Grün für bewiesene Äquivalenz, Rot nur für widerlegte Schritte und Gelb für unsichere Erkennung, Definitionslücken oder lokal nicht entscheidbare Umformungen
- vollständige Rechnungen bleiben auf dem Gerät; die Algebra läuft mit Zeitlimit in einem separaten Worker und blockiert die Oberfläche nicht
- Regressionstests decken lineare und quadratische Gleichungen, verlorenes ±, Brüche, Wurzeln, Termumformungen, Mehrvariablen-Sicherheit, Parser-Schutz, Zeilentrennung und Fehlermarker ab

## 2.10.0

- neuer ein- und ausschaltbarer **Mathe-Löser** direkt in der Stift-Toolbar; ein Doppeltipp auf handschriftliche Mathematik öffnet die passenden Aktionen
- räumliche Ausdrucksauswahl hält normale Terme, Hoch- und Tiefstellungen, Wurzeln sowie gestapelte Zähler, Bruchstrich und Nenner zuverlässig zusammen
- vollständig lokale symbolische Rechenengine zum Vereinfachen und Ausrechnen von Termen, Lösen von Gleichungen, Ausmultiplizieren und Faktorisieren
- lineare und quadratische Gleichungen erzeugen verständliche Zwischen- und Ergebniszeilen; Variablen lassen sich bei Ausdrücken mit mehreren Unbekannten gezielt auswählen
- erkannter Ausdruck, Handschriftsicherheit und mathematische Vorschau werden vor dem Rechnen angezeigt; Fehlinterpretationen können direkt korrigiert werden
- abgesicherter Mathematikparser mit Zeichen- und Funktionsfreigabe, Längen-, Verschachtelungs- und Exponentengrenzen sowie hartem Zeitlimit in einem isolierten Worker
- Lösungen werden automatisch mit der persönlichen Text-zu-Handschrift-Engine als normale editierbare Stifttinte rechts oder in der nächsten Zeile fortgesetzt
- automatische Ausgabeanordnung übernimmt Schriftgröße, Zeilenabstand und bevorzugte Fortsetzungsposition aus bisherigen Lösungen – auch über Notizen hinweg
- klare Rückmeldung bei fehlenden persönlichen Trainingszeichen oder zu wenig Seitenplatz; Undo/Redo, Radierer, Autospeicherung und Suchtranskript bleiben vollständig integriert
- die große Algebra-Engine bleibt aus dem Startpfad ausgelagert; Regressionstests prüfen Brüche, Wurzeln, Gleichungen, Transformationen, Parser-Schutz, Auswahl und Handschriftpositionierung

## 2.9.0

- neuer **Text → Handschrift**-Modus direkt in der gemeinsamen Papier- und Stiftansicht
- eingegebener oder eingefügter Text wird aus den persönlichen GlyphenWerk-Strichdaten aufgebaut und nicht durch eine generische Handschrift-Schriftart ersetzt
- jeder Buchstabe variiert behutsam durch wechselnde persönliche Vorlagen, Form, Breite, Höhe, Neigung, Grundlinie, Druck und Strichstärke
- wiederholte Zeichen sehen dadurch individuell aus; **Neu variieren** erzeugt kontrolliert eine weitere natürliche Fassung
- kursive Übergänge verbinden geeignete Buchstaben innerhalb eines Wortes anhand ihrer tatsächlichen Ein- und Austrittsrichtung; Leerzeichen und Zeilenumbrüche trennen zuverlässig
- Live-Seitenvorschau mit Schriftgröße, Zeilenabstand, Variationsstärke, Verbindungsmodus, Einfügeposition und optionaler automatischer Anpassung an den freien Seitenplatz
- sicherer Wort- und Zeilenumbruch, Umlaut-Fallback aus persönlichen Grundglyphen, Schutz vor Seitenüberlauf sowie klare Anzeige noch nicht trainierter Zeichen
- erzeugte Handschrift bleibt normale editierbare Stifttinte mit Undo/Redo, Radierer, Autospeicherung und bekanntem Text im lokalen Suchtranskript
- neue deterministische Regressionstests für Zeichenvariation, Vorlagenwechsel, Verbindungen, Wortgrenzen, Umbruch, fehlende Zeichen, Auto-Fit und unveränderte Trainingsdaten

## 2.8.0

- deutsches und englisches Wortkontext-Modell bewertet Zeichenalternativen gemeinsam statt jeden Buchstaben ausschließlich isoliert zu wählen
- häufige Wörter lösen visuell ähnliche Zeichen auf, beispielsweise `Test` statt `Tost`, sofern beide Zeichenformen optisch plausibel sind
- Zeichen, die der Wortkontext geändert hat, werden in der Konvertierungsansicht sichtbar mit **Kontext** markiert
- automatische lokale Verbesserung 1,8 Sekunden nach der letzten Stifteingabe, ohne sichtbare Handschrift oder Markdown ungefragt zu verändern
- sichere Kontextentscheidungen und sehr eindeutige Zeichen aus bekannten Wörtern werden als persönliche Trainingsbeispiele übernommen
- Schutz vor Selbstverstärkung falscher Vermutungen durch Mindestabstand zum zweitbesten Wort, visuelle Plausibilitätsgrenze und exakte Wörterbuchprüfung
- automatisch erzeugte Beispiele werden dedupliziert, global begrenzt und auf höchstens 16 Beispiele je Zeichenklasse beschränkt
- GlyphenWerk-Beispiele und manuell bestätigte Korrekturen haben beim Modellbau immer Vorrang vor automatisch erzeugten Kontextbeispielen
- Regressionstests für `Test`/`Tost`, Deutsch und Englisch, unplausible Alternativen, unbekannte Wörter sowie echte IndexedDB-Persistenz

## 2.7.0

- einklappbare Markdown-Bereiche mit `<details>` und `<summary>` funktionieren direkt in der einzigen Obsidian-artigen Live-Ansicht
- neuer Formatierungsbutton **Einklappbarer Bereich** fügt einen vollständigen, sofort nutzbaren Klappbereich ein
- Inhalte in Klappbereichen unterstützen weiterhin Markdown, Tabellen, Aufgabenlisten, Links, Wikilinks und KaTeX-Mathematik
- Standard-Markdown, GitHub-Flavored Markdown und sichere HTML-Klappbereiche werden gemeinsam gerendert; Skripte und gefährliche Attribute bleiben gefiltert
- automatisierte Markdown-Prüfung deckt Überschriften, Textformatierung, Links, Listen, Aufgaben, Tabellen, Zitate, Mathematik und Klappbereiche ab
- sichtbarer Einklapp-Button direkt in der Ordner-Seitenleiste; erneutes Öffnen bleibt über Dateisymbol, Statusleiste und Befehlspalette möglich
- die Stift-Schnellleiste bleibt im Schreibmodus fest am unteren Fensterrand und bewegt sich nicht mehr mit dem Seiteninhalt
- **GlyphenWerk-Training** erscheint in der Stift-Schnellleiste ausschließlich, solange noch keine Trainingsbeispiele importiert wurden

## 2.6.0

- Startfenster erscheint sofort mit einer leichten FaNotes-Startfläche statt erst nach dem vollständigen Electron-Rendern
- lokales Profil wird ohne blockierende NAS-Zugriffe geladen; die sichere Vault-Prüfung läuft erst bei der eigentlichen Dateiabfrage
- ein nicht erreichbarer NAS-Vault blockiert die Oberfläche und die Vault-Auswahl nicht mehr
- Markdown-Editor, KaTeX und Browser-Vorschau werden nicht länger in den kritischen ersten Startmoment gedrückt
- Auto-Updater startet zeitversetzt, damit Oberfläche, Vault und Eingabe beim Start Vorrang haben
- V8-Codecache wird bereits ab dem ersten erfolgreichen Lauf ohne Aufwärmwartezeit verwendet
- neuer zweistufig bestätigter **App-Daten zurücksetzen**-Button unter **Einstellungen → Erweitert**
- Reset löscht Einstellungen, persönliches Handschrifttraining, Browserdaten, Caches und Update-Downloads vollständig und startet FaNotes neu
- Markdown-Notizen, Bilder, PDFs, Zeichnungen und Handschriftseiten im Vault bleiben bei einem App-Reset ausdrücklich erhalten
- offene Notizen, Handschrift und Arbeitsblätter werden vor dem Reset sicher gespeichert; bei einem Speicherfehler wird der Reset abgebrochen
- isolierter Reset-Test verhindert, dass alte App-Profile nach einem bewussten Reset ungewollt wieder importiert werden

## 2.5.0

- vollständiger Linux-Auto-Updater über die neue API auf `fanotes.fasrv.ch`
- automatische Prüfung kurz nach dem Start und anschließend alle sechs Stunden
- fortsetzbare Hintergrunddownloads mit sichtbarem Fortschritt und manueller Schnellaktion
- Ed25519-signierte Update-Manifeste sowie SHA-256-Prüfung nach dem Download und unmittelbar vor der Installation
- Schutz vor manipulierten Metadaten, fremden Downloadhosts, Downgrades und wieder eingespielten älteren Releases
- atomarer AppImage-Austausch mit Rückfall auf die bisherige Version, falls die neue App während des Starttests unerwartet endet
- sichere verwaltete Benutzerinstallation unter `~/.local/opt/FaNotes`, falls die gestartete App nicht direkt aktualisiert werden kann
- Installation beim Beenden erst nach erfolgreichem Speichern von Markdown, Handschrift, Arbeitsblättern und Einstellungen
- neuer Update-Bereich mit Status, Release Notes, Sicherheitsdetails und frei wählbarer Automatik

## 2.4.0

- **Training importieren** in den Einstellungen öffnet unmittelbar den nativen ZIP-Dateiwähler, ohne Umweg über die Stiftansicht
- importierte GlyphenWerk-Daten werden sofort in das aktive lokale Erkennungsmodell und eine bereits geöffnete Handschriftseite übernommen
- neue Schnellaktion **Seite konvertieren** für die komplette Handschrift einer Notizseite
- neue Schnellaktion **Bereich konvertieren** mit frei aufziehbarem Auswahlrahmen direkt auf dem Papier
- nur Striche innerhalb des ausgewählten Bereichs werden erkannt; Auswahl und Strichanzahl bleiben während der Ergebnisprüfung sichtbar
- Bereichsauswahl lässt sich per `Esc` abbrechen und meldet leere beziehungsweise zu kleine Auswahlflächen verständlich

## 2.3.1

- native Wayland-Sitzungen deaktivieren standardmäßig Vulkan; Chromium darf danach selbst den kompatiblen GL-/EGL-Pfad wählen
- Chromium-Features `Vulkan`, `DefaultANGLEVulkan` und `VulkanFromANGLE` werden im sicheren Wayland-Standardpfad deaktiviert
- explizite X11-, GPU- und Vulkan-Optionen bleiben als Diagnose- beziehungsweise Expertenauswahl erhalten
- verwaiste Electron-`SingletonLock`-, `SingletonCookie`- und `SingletonSocket`-Symlinks werden vor dem Einzelinstanz-Lock sicher erkannt und entfernt
- aktive Prozesse, normale Dateien, geänderte Locks und nicht eindeutig verwaiste Fremdhost-Locks bleiben unangetastet
- automatisierte Startup-Preflight-Tests für tote, aktive, ungültige und manuell konfigurierte Startzustände

## 2.3.0

- PDF-, PNG-, JPEG-, WebP- und GIF-Dateien als ausfüllbare Arbeitsblätter importieren
- Import wahlweise direkt in die geöffnete Notiz oder automatisch als neue, passend benannte Notiz
- ein- und mehrseitige PDFs lokal und bedarfsgeladen mit PDF.js in der gemeinsamen Papieransicht darstellen
- frei positionierbare, automatisch gespeicherte Textfelder direkt über Bildern und PDF-Seiten
- durchgängige Stiftebene über Markdown und sämtliche Arbeitsblattseiten für handschriftliches Ausfüllen per Grafiktablett
- Originaldateien und validierte Textfeld-Metadaten sicher und atomar unter `.fanotes/worksheets` im Vault speichern
- Antworten vor Notiz-, Vault- und App-Wechsel zusammen mit der Handschrift zuverlässig leeren beziehungsweise persistieren
- Tastenkürzel `Strg+Umschalt+I`, Befehlspaletteneintrag und schneller Importdialog für beide Zielarten

## 2.2.0

- eine einzige Word-artige Papierseite für Tastatur, Maus, Touch und Grafiktablett; kein Wechsel mehr in ein separates Zeichenstudio
- Obsidian-artige Markdown-Live-Ansicht ohne Quell-, Split- oder separaten Lesemodus
- direkte Darstellung von Überschriften, Fett, Kursiv, Code, Links, Aufgaben und KaTeX-Mathematik während der Bearbeitung
- Stiftebenen werden unsichtbar mit der jeweiligen Markdown-Datei verknüpft, beim Notizwechsel sicher gespeichert und beim Wiederöffnen automatisch geladen
- optionale Konvertierung und unsichtbare Hintergrundtranskription bleiben direkt auf derselben Seite verfügbar
- Zeichen- und Editorzustand werden vor Notiz-, Vault- und App-Wechsel zuverlässig geleert beziehungsweise persistiert
- Start-CSS und initiales JavaScript weiter verkleinert; Schriften, KaTeX, Editor, Handschrift, Suche, Einstellungen, Inspektor und LM Studio werden gestaffelt geladen
- alte Zeichenbibliothek, Zeichenstudio-Styles und sämtliche Editoransichts-Schalter entfernt

## 2.1.2

- alle sechs konkreten Farbschemata vollständig auf lesbare Text-, Status- und Flächenkontraste abgestimmt
- Klar- und Studierzimmer-Akzente überarbeitet; schwache Rahmen, Sekundärtexte und Zustandsfarben verstärkt
- frei wählbare Akzentfarben werden automatisch gegen sämtliche Theme-Flächen auf WCAG-AA-Lesbarkeit korrigiert
- kontrastsichere Beschriftungen auf Akzent-Schaltflächen, Farbfeldern, Fokusrahmen und Auswahlen
- themefeste Darstellung für Markdown-Editor, LM Studio, Zeichnungsbereich, Theme-Vorschau, Scrollleisten und Wissensgraph
- neue automatisierte Theme-Prüfung verhindert künftig Textkontraste unter 4,5:1

## 2.1.1

- Startfenster wird nicht mehr durch Profilübernahme und Vault-Vorbereitung blockiert
- initiales JavaScript-Bundle durch bedarfsgeladenen Editor, Markdown-Renderer, KaTeX und Zusatzbereiche um knapp 80 Prozent verkleinert
- Vault-Verzeichnisse werden mit begrenzter paralleler Dateisystemabfrage deutlich schneller eingelesen, besonders auf einem NAS
- kurzfristig gültige Vault-Prüfungen vermeiden redundante Netzwerkzugriffe, ohne die Pfadsicherheitskontrollen der Dateioperationen zu entfernen
- die Gliederung startet geschlossen, damit die Seiten-Scrollleiste am rechten Fensterrand liegt; sie bleibt über die Toolbar erreichbar
- breitere und stabil reservierte Scrollleiste ohne springende Inhaltsbreite

## 2.1.0

- neuer persistenter Automatikmodus für die Handschrifterkennung
- parallele Text- und Mathematikanalyse mit Auswahl anhand von Wortstruktur, Symbolen und räumlichen Formellayouts
- Brüche, Wurzeln, Operatoren, Hoch-/Tiefstellungen sowie Integral- und Summengrenzen beeinflussen die Modusentscheidung
- erkannter Modus, Entscheidungssicherheit und Grund werden direkt im Konvertierungsbereich angezeigt
- zuletzt erkannter Modus wird für mehrdeutige Eingaben gespeichert; Text und Mathematik bleiben manuell auswählbar
- bestehende Installationen wechseln einmalig auf Automatik und behalten ihren bisherigen Modus als sicheren Kontext

## 2.0.0

- vollständiges Rebranding zu FaNotes
- neue App-, Paket-, Launcher-, Binary- und Artefaktnamen für Arch Linux
- automatische, überschreibungsfreie Übernahme vorhandener Konfiguration und persönlicher Handschrift-Datenbanken
- vorhandene Vaults und der frühere interne Kompatibilitätsordner bleiben durch automatische Migration weiter nutzbar

## 1.3.0

- lokale LM-Studio-Integration mit automatischer Modellliste und optionalem API-Token
- Mehrfachauswahl für freien Auftrag, Rechtschreibung, Obsidian-Wikilinks, Faktenprüfung, Stil, Markdown-Struktur, Wissensergänzungen, Zusammenfassungen und Lernfragen
- sichere Verbindung ausschließlich zu `localhost` und privaten LAN-Adressen
- vollständige gerenderte und rohe Markdown-Vorschau vor jeder Übernahme
- bestehende Vault-Notizen als begrenzter Kontext für verlässliche Wikilinks
- klare Warnung zu Faktenprüfungen ohne Live-Internetzugriff sowie robuste Größen-, Zeit- und Antwortvalidierung

## 1.2.0

- frische oder leere Vaults öffnen sofort eine beschreibbare erste Notiz
- neue A4-Handschrift-Seiten im Hochformat für vollständige handschriftliche Notizen
- Tablet-Seiten speichern sich nach einer kurzen Schreibpause automatisch als PNG und editierbare Strichdaten
- Konvertierung bleibt vollständig optional und öffnet sich nicht mehr automatisch beim Schreiben
- lokale Hintergrundtranskription für Text und Mathematik, ohne die sichtbare Handschrift oder Markdown zu verändern
- Vault-Suche findet auch noch nicht konvertierte Handschrift-Seiten und öffnet den passenden Eintrag direkt
- robuste Pointer-Fläche für Maus, Stift, Druckwerte und Grafiktabletts
- native Linux-Fensterleiste statt einer zusätzlichen App-Leiste, damit Hyprland die Fensterdekoration steuern kann

## 1.1.0

- individuelle Ordnerfarben mit sicherer Speicherung im Vault
- Farben bleiben beim Umbenennen von Fächern und Unterordnern erhalten
- sieben vollständige Designwelten: System, Graphit, Klar, Mitternacht, Wald, Aurora und Studierzimmer
- vier Arbeitsflächen: Klar, Verlauf, Aurora und Papier
- neue Markdown-Leiste für Überschriften, Fett, Kursiv, Durchstreichen, Code, Links, Listen, Aufgaben, Zitate, Tabellen, Mathematik und Trennlinien
- Tastenkürzel für Fett, Kursiv und Links
- Fokusmodus zum Ausblenden der Seitenleisten
- verbesserte responsive Darstellung und neue farbige Fachnavigation
- zusätzliche IPC-Validierung und atomare Metadaten-Schreibvorgänge

## 1.0.0

- erste Arch-Linux-Version mit Markdown-Vault, Grafiktablett und lokaler Handschrifterkennung
