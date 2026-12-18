# FaNotes folder sync

Keeps one folder, for example a network share, in two-way sync with a FaNotes account. No window, no Electron: one
Node 22 process that runs the same sync engine as the desktop app. Files copied into the folder appear in FaNotes on
every device after about a minute; notes written in FaNotes appear in the folder.

## Build and install

```sh
node folder-sync/build.mjs --out /opt/fanotes-folder-sync    # in fanotes/, with its node_modules
```

The directory then needs nothing but `node`. Copy `config.example.json` to `/etc/fanotes-folder-sync/config.json`
(another place: `--config <file>`) and change `folder`. Run every command as the user of the service.

```sh
node fanotes-folder-sync.mjs setup     # once, while the share is mounted
node fanotes-folder-sync.mjs login     # asks for name and password in the terminal
node fanotes-folder-sync.mjs run       # or the example unit fanotes-folder-sync.service
```

| Command | |
| --- | --- |
| `setup` | Writes a marker with a random id into `.fanotes/` of the folder and creates the state directory. `--adopt`: the folder has a marker already (new state directory, moved folder). The service that used the folder before then pauses for good. |
| `login` | Only in a terminal. The password is never an argument or an environment variable, and is not shown or stored. |
| `run` | Until SIGTERM or SIGINT. Log lines are JSON on standard output. |
| `status` | Exit code 0: all is well, 1: look at the text, 3: not running. `--json` for programs. |
| `sync-now` | Through the running service, or one round without it. |
| `confirm-deletions` | See below. `--restore` brings the files back instead. |
| `logout` | Ends the sign-in. All files stay. |

Logs and status hold counts, sizes and kinds of errors, never names or contents.

## What it protects against

- **The share is away, empty or another one.** Before every round, and again before anything is written, uploaded or
  deleted, the folder must lie on the expected file system and hold the marker. Otherwise the service pauses, changes
  nothing and looks again. It never creates the folder or the marker itself. Never copy the marker to another folder.
- **Errors and half listings.** An input/output error, a timeout or a folder that cannot be listed ends the round. A
  file only counts as deleted when two looks missed it and a third one, right before the delete, finds nothing.
- **Many deletes at once.** More than `maxDeletes` files, or more than `maxDeletePercent` of them, within ten minutes
  are not deleted anywhere until `confirm-deletions`. Everything else keeps syncing. In a small folder the percentage
  is reached quickly.
- **Deletes and new versions from other devices.** The file here moves to `.fanotes/trash/folder-sync/<date>/deleted`.
  The version before the day's first change goes to `.../replaced`. Both are removed after `trashDays`.
- **A wrong clock.** After a jump of more than a day nothing is removed from the trash until the new time has held for a
  day.
- **Files that are still being copied.** A file is left alone until its size and times were the same in two looks
  `settleSeconds` apart, and while another program has it open for itself. Since a share can show the final size and
  times early, the contents count too: a PDF must have its end mark and a `.fanote` its directory, and a file that is
  empty, has a long run of zeros, or is an Office file without its end goes up only after ten minutes without a change.
  Before an old note is converted, which moves the original, two full reads must also be equal. A file that is never
  complete is not read again and again; `status` counts it, and it is never changed or deleted. Temporary and system files (`~$*`, `*.part`, `*.tmp`, `.DS_Store`, `Thumbs.db`, recycle
  folders and others) stay out.

- **A second service.** One state directory belongs to one computer and one process. One folder belongs to one state
  directory: `setup` refuses a folder that another one uses.

`status` counts what is not synced by kind:

| Kind | |
| --- | --- |
| `name` | Windows cannot hold the name (`what?.pdf`, `CON.pdf`, a dot at the end). Rename the file. |
| `link` | A link, or a folder that a link or a file has replaced. Links are never followed, and what was behind one is not deleted from the account. |
| `incomplete` | The end of the file is missing. Copy it again, or use `sync-now` to have it looked at once more. |
| `open-elsewhere` | Another program has it open, or the service may not read it. |

This is a sync, not a backup. Keep backups of the share. After restoring an older state of the share, stop the service
first: old contents look like new edits.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `folder`, `stateDir` | | Absolute paths. The state directory lies outside the folder, with mode 0700 and files 0600; otherwise the service does not start. |
| `deviceName` | `Folder sync` | As the account lists this device. |
| `server` | FaNotes' own | Another sync server (https). |
| `mount.required` | `true` | The folder must be a mount point or lie below one other than `/`. |
| `mount.types` | `[]` | Allowed file systems, for example `["cifs"]`. The type found at setup must stay the same in any case. |
| `pollSeconds`, `settleSeconds`, `remoteSeconds` | 30, 20, 60 | Time between looks at the folder, rest of a new file, time between questions to the server. |
| `maxDeletes`, `maxDeletePercent` | 20, 10 | The limits above. |
| `trashDays`, `keepReplaced` | 30, `true` | The trash above. |
| `convert` | `true` | Old notes and PDFs that are copied in become `.fanote` files once the account uses that format; the originals are kept in `.fanotes/legacy-backup`. |
| `attachments` | `true` | Sync pictures, Office files and other files too. |
| `windowsNames` | `true` | Names that Windows cannot hold, or that differ only in case, are not written to the folder. |
| `ignore` | `[]` | More names to leave out, with `*` and `?`. |
| `localFolders` | `[]` | Folders that stay out of the sync. Nothing in them is converted either. |
| `mergeBases` | `false` | Keep the last synced versions in the state directory. Both sides edited: fewer conflict copies, more disk space. |
| `secretKeyCredential` | `null` | Name of a systemd credential (32 random bytes or more) that seals the stored sign-in. If sealing fails, nothing is stored. |
| `exitAfterPausedMinutes` | 0 (never) | End with code 75 after such a long pause, so that systemd starts the service with fresh mounts. |

## With systemd

The example unit lets the service write to its state directory and the folder only. With an automounted share, keep the
idle timeout longer than `pollSeconds`; the looks then keep the share mounted.

To seal the sign-in with a key outside the state directory:

```sh
head -c 32 /dev/urandom | systemd-creds encrypt --name=sign-in-key - /etc/fanotes-folder-sync/sign-in-key.cred
```

Set `"secretKeyCredential": "sign-in-key"`, enable `LoadCredentialEncrypted=` in the unit, and sign in with the same
credential:

```sh
systemd-run --pty --uid=fanotes-sync -p LoadCredentialEncrypted=sign-in-key:/etc/fanotes-folder-sync/sign-in-key.cred \
  /usr/bin/node /opt/fanotes-folder-sync/fanotes-folder-sync.mjs login
```
