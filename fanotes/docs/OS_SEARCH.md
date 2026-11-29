# System search (Windows Search, GNOME, KRunner, rofi, file indexers)

Desktop app only (Electron on Linux and Windows). Setting: **Einstellungen, Dateien & Vault, Systemsuche, "In der Systemsuche anzeigen"** (`osSearchEnabled`, on by default).

## How it works

- The renderer's document index (`src/lib/docSearch`, read only through `listDocs()` and `unitsOf()`) is mirrored to the main process. Notes, handwriting transcripts, PDF text and OCR, worksheets and annotations end up in one plain-text **sidecar** per note: `<Documents>/FaNotes Search/<vault name> (<id8>)/<Title> (<hash8>).fnsearch`.
- Sidecars live **outside the vault**, so they are never synced and never shown in the tree. They are written incrementally (only when the text changed), moved on rename and deleted with the note. Folders in "nur auf diesem Gerät" (`syncExcludedFolders`) and the MCP exclusions (`mcpExcludedFolders`) are never written. Documents without text (encrypted or unreadable PDFs) have no sidecar.
- `<userData>/os-search/state.json` names the open vault and its sidecar folder. The headless search and the D-Bus service read only that file and the sidecars. They never touch the vault or the renderer's IndexedDB.
- Switching the setting off deletes every sidecar, the state, the user-level launcher files and the registry entries.
- Documents is on purpose: it is in the default scope of Windows Search, Tracker/LocalSearch and Baloo, also on a NAS vault. Settings warns when that folder is inside a cloud folder (OneDrive, Dropbox, ...) or, on Windows, outside the default index scope.

## Headless search

```
FaNotes --search "<query>" [--json | --tsv] [--limit N] [--all-vaults]
```

Prints title, vault path, snippet and a `fanotes://open/<vault-id>/<note path>` link per result (exit code 0; 2 when not set up; 64 on bad arguments). The launcher files run it as plain Node (`ELECTRON_RUN_AS_NODE=1 <FaNotes> <copy of os-search-entry.cjs>` in `<userData>/os-search/runtime`), or with a system `node` when there is one (about 50 ms; the app's own runtime needs about 150 to 250 ms).

## Deep links

`fanotes://open/<vault-id>/<percent-encoded note path>` (also `fanotes://open?vault=<id>&path=<path>`). The parser (`electron/os-search-core.cjs`) refuses `..`, hidden or internal segments, encoded slashes, backslashes, control characters, unknown extensions (only md, markdown, famd, pdf, story) and, on Windows, streams, device names and 8.3 aliases. The main process then requires the vault id to be the open vault and the real path (symlinks resolved) to stay inside the real vault root, and only then tells the renderer to open the note.

## Linux

"Systemsuche einrichten" writes only into `$XDG_DATA_HOME` (default `~/.local/share`) and records every file in `fanotes/os-search/manifest.json`:

| File | Purpose |
| --- | --- |
| `dbus-1/services/ch.fanotes.SearchProvider.service`, `ch.fanotes.Runner.service` | D-Bus activation of the headless service (`--os-search-service`) |
| `gnome-shell/search-providers/ch.fanotes.SearchProvider.ini` | GNOME Shell search provider (`org.gnome.Shell.SearchProvider2`) |
| `krunner/dbusplugins/fanotes.desktop` | KRunner D-Bus runner (`org.kde.krunner1`) |
| `mime/packages/application-x-fanotes-search.xml`, `applications/fanotes-search-open.desktop` | `*.fnsearch` as a subclass of `text/plain` for Tracker/LocalSearch, Baloo and Recoll; opening one jumps to the note |
| `applications/fanotes-search.desktop` | only when there is no system `fanotes.desktop` (AppImage): names the GNOME provider |
| `fanotes/os-search/fanotes-search`, `fanotes-rofi`, `fanotes-search-menu` | terminal, rofi script mode, dmenu style menu |

AppImage: the commands point at the AppImage file. Arch package (`fanotes-bin`): commands point at `/opt/fanotes/fanotes`, links open through `/usr/bin/fanotes`; the package also installs the MIME type system wide (opening a `.fnsearch` file by double click needs the Settings setup, which registers the handler).

GNOME and KDE need nothing else: type in the overview or in KRunner (log out and in once after the first setup so GNOME Shell and Plasma re-read their provider lists).

### Hyprland with ML4W Dotfiles (rofi)

ML4W's launcher is rofi (Super+Ctrl+Return). rofi has no plugin API for external results, so FaNotes ships a **rofi mode**: type a word, press Enter, pick a result. Add to `~/.config/hypr/conf/custom.conf` (or any file your `hyprland.conf` sources; check which file your ML4W version uses for personal keybindings, this was not verified on a real ML4W install):

```
bind = SUPER CTRL, F, exec, rofi -show fanotes -modi "fanotes:$HOME/.local/share/fanotes/os-search/fanotes-rofi"
```

Nothing else is needed; the ML4W rofi config stays untouched. Other launchers use the same `fanotes-search-menu` script (it asks for the query, shows the results, opens the choice): `bind = SUPER CTRL, F, exec, ~/.local/share/fanotes/os-search/fanotes-search-menu` picks the first of rofi, wofi, fuzzel, bemenu, walker; set `FANOTES_MENU=walker` to choose. Walker and anyrun have no external-result API that fits a typed query that was found; they are not integrated except through `walker --dmenu` in the menu script (not verified).

## Windows

The NSIS installer (`build/installer.nsh`, per user, HKCU, no elevation) registers `.fnsearch` with the built-in plain-text PersistentHandler `{5e941d80-bf96-11cd-b579-08002b30bfeb}` and the open command `FaNotes.exe --open-sidecar "%1"`; the uninstaller removes the keys and `Documents\FaNotes Search`. Portable build, or after removing the entries: Settings, "Windows-Suche einrichten" writes the same keys with `reg.exe`. Windows Search then indexes the sidecars like any text file in Documents; results are titled `<note title> (<hash>).fnsearch`, and opening one starts FaNotes with the real note.
