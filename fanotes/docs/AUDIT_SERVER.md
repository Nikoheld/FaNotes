# Audit of the server and the folder sync

`fanotes-site/scripts/site-audit.mjs` lets the owner's own agent look into the website's server and the NAS folder sync, read-only. It is a command, not a service: no port, no route, no session. It runs while somebody runs it, and the operating system's right to read the data is the switch. The desktop audit is described in `AUDIT_TOOLS.md`; the answers come in the same envelope.

## Use

```
sudo -u www-data node /opt/fanotes-site/scripts/site-audit.mjs audit
sudo -u www-data node /opt/fanotes-site/scripts/site-audit.mjs help
sudo -u www-data node /opt/fanotes-site/scripts/site-audit.mjs mcp            # for an agent, also through ssh
sudo -u fanotes-sync node /opt/fanotes-site/scripts/site-audit.mjs folder-sync
sudo journalctl -u fanotes-site -o cat --since -24h | sudo -u www-data node /opt/fanotes-site/scripts/site-audit.mjs log --log -
```

`www-data` owns the site's stores, `fanotes-sync` the state of the folder sync, and the journal needs a user that may read it. Root can read all three in one run; the command writes nothing either way. A store this user cannot read is reported as `not-allowed`.

| Command | What it gives |
|---|---|
| `overview` | the commands, which stores can be read, first steps |
| `audit` | everything once: findings by severity, each with what to ask next |
| `health` | units (state, restarts, memory, since when), the loopback health answer with backup age and grade poller, configured limits, load and memory of the machine |
| `disk` | files and bytes per store, free space, the reserve below which uploads are refused (5 %, at most 20 GiB), growth and an estimate of the days left |
| `stores` | each store folder: files, bytes, newest and oldest, leftovers, links |
| `integrity [--verify]` | does every JSON file and line parse, does every row of a file table have its blob of the right size; `--verify` also compares SHA-256 |
| `sync` | totals, client versions, and a row (pseudonym) for each account that needs a look: damaged, quarantine, held bodies, unfinished uploads |
| `shares` | share links and shares between accounts as counts |
| `log` | the service log: errors, warnings, refused uploads and why, conflicts by reason; requests, sync rounds, accepted uploads and durations from hours with three or more accounts; server faults of the website, counted by kind of route (also a finding of `audit`) |
| `errors` | errors, crashes, failed syncs and updates the apps reported; numbers of bug reports |
| `performance` | start time, pen delay, freezes, memory from the diagnostics data |
| `usage` | visits, opens, downloads as the site counts them |
| `backups [--verify\|--hash]` | age, size, count; `--verify` reads the newest copy against its own tables, `--hash` its content |
| `folder-sync` | state, signed in or out, what is not synced by kind, and the history of rounds, changes, conversions and errors |
| `drift --manifest <file>` | installed program files against main: same, changed, missing, extra |

Version against main: in a checkout of `origin/main` run `node fanotes-site/scripts/site-audit.mjs manifest > manifest.json`, take the file to the server and pass it with `--manifest`.

A copy of the data: `--root <dir>` with `<dir>/fanotes-sync`, `<dir>/fanotes-shares` and so on. Then neither systemd, the running server nor the journal is asked; give a saved log with `--log`.

## Privacy

Other people have accounts on the server, so there is no option for names. An answer holds numbers, times, fixed words of the program, versions and pseudonyms. Everything read from a file or a log is mapped onto a list of known words (the rest becomes `other`); a last check (`site-audit/frame.mjs`, `gate`) drops any string that is not declared or of a fixed shape, and the desktop's redactor runs after it. Account pseudonyms are keyed with a random key per run; `--key-file` (32 or more hex characters) keeps them the same over time.

Exact numbers can point at a person as well as a name: they find an account again under the next pseudonym, and two answers subtracted from each other show what one of them did. So faults stay visible with counts, and use of the app is shown only in the mass:

- Rows per account exist only for accounts with trouble. Their sizes are powers of two, "last seen" is within 1, 7, 30 or 90 days, and rows are ordered by pseudonym.
- A group of fewer than three accounts, owners or installations gets no number (`few`, or `null`). Group counts are rounded down to multiples of three, so that a total less the shown groups does not give the small ones.
- `log`: requests, rounds, accepted uploads and durations come from finished clock hours with three or more accounts; other hours show only errors and no-room. The rows per account always cover the same seven days, whatever `--hours` says.
- `errors` and `performance` take windows of 7, 30, 90 or 400 days. `performance` takes one value per installation.
- `usage`: the breakdowns (countries, downloads, systems, versions) always cover 90 days.
- A reading cut short by `--seconds` gives its sizes as powers of two.
- Numbers out of other computers' records are rounded and capped.

On a small server this leaves many hours and groups empty. That is intended.

Never opened: `server-secret`, the e-mail and user name indexes (only counted), `/etc/fanotes`, the folder sync's sign-in, sync state and list of names. Files are opened for reading only, nothing is locked, and no link below a store folder is followed; a store folder that is itself a link is followed. `systemctl` and `journalctl` are run from `/usr/bin` with an empty environment but the locale. The process runs at low priority and `--verify` rests between blocks.

## Finding the account behind a finding

An owner who reads `acc-… missing 1` needs to know which account to repair. Run the audit with `--key-file <file>`, then:

```
sudo -u www-data node /opt/fanotes-site/scripts/site-audit.mjs whois acc-0123456789ab --key-file <file>
```

The answer is the name of the account's folder in the sync store and nothing else: no user name, no e-mail. `whois` is not a tool, so MCP cannot ask it, and it answers only when its output is a terminal, so an agent that runs commands through a pipe does not get an id by accident. This is no barrier against an agent that has a real terminal as this user: it can read the stores anyway.

## Not included

Certificate age (needs root or the network), the rate limit counters in the server's memory (429 answers are counted from the log), stack frames and feature counters of the diagnostics (their words come from other computers; `scripts/diagnostics-report.mjs` shows them to the owner), contents of the Schulnetz and homework stores (files and damage are counted), a tracing of slow requests.

## New records

- Sync server: the log line of a refused request now says why (`reason`: `quota`, `server-full`, `files`, `guard`, `chunk-hash`, ...), one of a fixed list. It goes to the journal as before.
- Folder sync: `rounds.jsonl` and `rounds.old.jsonl` in its state directory, at most 256 KB each.

## Installation

```
node fanotes/scripts/build-site-audit.mjs --out <stage>/fanotes-site
```

puts the command, its modules (`site-audit/`) and the desktop modules it uses (`audit-lib/`) into a staged copy of the website. Nothing has to be started. Only the new log field needs the site restarted, and the round log needs the folder sync built and restarted.

Tests: `npm run check:audit-server` and `node scripts/check-folder-sync.mjs`.
