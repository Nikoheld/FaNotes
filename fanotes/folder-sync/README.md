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
| `status` | Exit code 0: all is well, 1: look at the text, 3: not running. `--json` for programs, `--names` lists the files that are not synced. |
| `sync-now` | Through the running service, or one round without it. |
| `confirm-deletions` | See below. `--restore` brings the files back instead. |
| `logout` | Ends the sign-in. All files stay. |

Log lines and `status.json` hold counts, sizes and kinds of errors, never names or contents. The names for `status --names`
are in a file of their own in the private state directory.

For an audit the service also keeps `rounds.jsonl` in the state directory: the time, duration and counts of its rounds, state changes, conversions and error codes, never a name or a path. Quiet rounds are summed up once an hour. At most two files of 256 KB (`rounds.jsonl`, `rounds.old.jsonl`). `site-audit.mjs folder-sync` of the website reads it (`fanotes/docs/AUDIT_SERVER.md`).

## What it protects against

- **The share is away, empty or another one.** Before every round, and again before anything is written, uploaded or
  deleted, the folder must lie on the expected file system and hold the marker. Otherwise the service pauses, changes
  nothing and looks again. It never creates the folder or the marker itself. Never copy the marker to another folder.
- **Errors and half listings.** A timeout or a folder that cannot be listed ends the round, and the service pauses until
  it works again. After an input/output error on one file the marker and the whole listing are checked again: if both are
  fine, only this file is left alone and tried again with growing pauses, up to an hour; it counts as there, so it is not
  deleted, replaced or converted. Five such files in one round are taken for trouble with the share: pause.
  These files get their growing pauses too, so they do not hold up the rest for good. A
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
  times early, the contents count too: a `.fanote` must have its directory, a PDF its end mark (one that stays without it
  is damaged and goes up as it is after an hour without a change, but is not converted), and a file that is empty, has a long run of zeros, or is an Office file without its end goes up only after ten minutes without a change.
  Before an old note is converted, which moves the original, two full reads must also be equal. A file that is never
  complete is not read again and again; `status` counts it, and it is never changed or deleted. Temporary and system files (`~$*`, `*.part`, `*.tmp`, `.DS_Store`, `Thumbs.db`, recycle
  folders and others) stay out.

- **A second service.** One state directory belongs to one computer and one process. One folder belongs to one state
  directory: `setup` refuses a folder that another one uses.

`status` counts what is not synced by kind:

| Kind | |
| --- | --- |
| `name` | A file already in the folder has a name Windows cannot open. Rename that local file. A NAS may show such a file under a short name it made up (`con.md` as `CSHOFG~F.MD`); then that name is synced. |
| `link` | A link, or a folder that a link or a file has replaced. Links are never followed, and what was behind one is not deleted from the account. |
| `incomplete` | The end of the file is missing. A PDF goes up after an hour, others after ten minutes, a `.fanote` never: copy it again. |
| `unreadable` | Input/output errors when it is read or written. `sync-now` tries again at once. |
| `open-elsewhere` | Another program has it open, or the service may not read it. |

Three things to know:

- A file that you delete within seconds after the service wrote it may come back once: the service cannot tell that from a
  write that the share lost. Delete it again.
- If the folder and the account hold different files of the same name at the first start, the account's version keeps the
  name, and the one from the folder stays beside it as a conflict copy.
- Some servers keep no change time of their own. There an edit that leaves both the size and the date of a file as they
  were (some tools put the old date back) is not noticed: change the file's date to send it. If another device changes
  the file before that, its version takes the name and yours stays beside it as a conflict copy.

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
| `pollSeconds`, `settleSeconds`, `remoteSeconds` | 30, 20, 60 | Time between looks at the folder, rest of a new file, time between questions to the server. On a CIFS share the time of a new file can still change for about 4 seconds after it was written: keep `settleSeconds` well above that. |
| `maxDeletes`, `maxDeletePercent` | 20, 10 | The limits above. |
| `trashDays`, `keepReplaced` | 30, `true` | The trash above. |
| `convert` | `true` | Old notes and PDFs that are copied in become `.fanote` files once the account uses that format; the originals are kept in `.fanotes/legacy-backup`. Old notes that have already synced stay as they are, unless handwriting for one of them is copied in; the app converts them. |
| `attachments` | `true` | Sync pictures, Office files and other files too. |
| `windowsNames` | `true` | Names that Windows cannot hold and case collisions get reversible local names such as `.fnw-what？.pdf`. Keep the prefix. The original name syncs to other devices. |
| `ignore` | `[]` | More names to leave out, with `*` and `?`. |
| `localFolders` | `[]` | Folders that stay out of the sync. Nothing in them is converted either. |
| `mergeBases` | `false` | Keep the last synced versions in the state directory. Both sides edited: fewer conflict copies, more disk space. |
| `secretKeyCredential` | `null` | Name of a systemd credential (32 random bytes or more) that seals the stored sign-in. If sealing fails, nothing is stored. |
| `exitAfterPausedMinutes` | 0 (never) | End with code 75 after such a long pause, so that systemd starts the service with fresh mounts. |

## With systemd

The example unit lets the service write to its state directory and the folder only. It gives the service mounts of its own,
which follow those of the system. With an automounted share that is unmounted when idle:

- The share may go away between two looks. Every look starts by opening the marker, which mounts it again.
- Order the service after the mount, but do not use `RequiresMountsFor=` or `Requires=`: the idle unmount would stop the
  service with it.
- `ReadWritePaths=` can name the mount point of the share or a folder below it. With the mount point the service sees
  every unmount and mount, but may write to the whole share. With a folder below it nothing else on the share can be
  written, and the share stays mounted for the service while it runs, also when the system has unmounted it.
- `exitAfterPausedMinutes` (10 in the example) is the way out if these mounts are ever stale: systemd starts the service
  anew, with the mounts of that moment.
- On a CIFS mount that belongs to root, `noperm` lets the service's own user read and write.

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
