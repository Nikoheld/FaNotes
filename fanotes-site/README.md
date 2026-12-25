# FaNotes Website

Öffentliche Download- und Produktseite für `fanotes.fasrv.ch`.

Unter `/notes/` wird zusätzlich die installierbare FaNotes-Web-App ausgeliefert. Das gebaute Bundle liegt in `public/notes`, speichert Benutzerdaten ausschließlich im Browser und besitzt eine eigene, eng begrenzte CSP für Blob-Arbeitsblätter, Web Worker, eingebettete Schriften sowie lokale AI-Dienste auf `localhost`. OpenAI, Gemini, Anthropic und Grok werden über `/api/v1/ai` an feste offizielle Endpunkte weitergeleitet; API-Schlüssel werden weder protokolliert noch gespeichert.

Der Node-Dienst erkennt den neuesten vollständigen FaNotes-Release bei jedem API- und Downloadaufruf automatisch im Ordner:

```text
/mnt/truenas/Fabio/FaNotes-Arch-x86_64
```

Sobald dort ein vollständiger Linux-Satz aus AppImage und portablem Archiv liegt, zeigt die Website ohne Neubau die neue Version, Dateigrößen, Prüfsummen und Änderungen an. Liegen zusätzlich Windows-Installer und portable Windows-App vor, werden sie als eigener Downloadkanal veröffentlicht. `SHA256SUMS`, `CHANGELOG.md` sowie die Installationsanleitungen für Linux und Windows werden gemeinsam ausgeliefert.

Automatische Updates und die Paketdownloads werden nur ausgeliefert, wenn `SHA256SUMS` mit dem Update-Schlüssel signiert ist. Die Signatur liegt **nicht** im Release-Ordner, sondern standardmäßig unter `/etc/fanotes/SHA256SUMS.sig` (oder `FANOTES_RELEASE_CHECKSUM_SIGNATURE`). So kann ein Schreibzugriff auf das Release-Verzeichnis allein kein signiertes Update erzeugen. `scripts/publish-release.cjs` schreibt diese Datei, wenn `FANOTES_UPDATE_SIGNING_KEY` gesetzt ist. Manuell:

```bash
node -e "const fs=require('fs');const c=require('crypto');const pem=fs.readFileSync('/etc/fanotes/update-signing-private.pem');const body=fs.readFileSync('SHA256SUMS');fs.writeFileSync('/etc/fanotes/SHA256SUMS.sig',c.sign(null,body,c.createPrivateKey(pem)).toString('base64')+'\n',{mode:0o600})"
```

## Lokaler Test

```bash
FANOTES_PORT=18185 node server.mjs
curl http://127.0.0.1:18185/api/health
curl http://127.0.0.1:18185/api/release
```

Die Produktion läuft als `fanotes-site.service` unter `www-data` und ist nur an `127.0.0.1:18185` gebunden. Nginx übernimmt TLS, Cloudflare-Origin-Filter, Sicherheitsheader, Reverse Proxy und die effiziente Auslieferung der großen Release-Dateien per internem `X-Accel-Redirect`.

## Private Produktstatistik

Das kennwortgeschützte Dashboard unter `/stats/` zeigt Website-Sitzungen, Web-App- und Desktop-App-Starts sowie echte Paketdownloads. Herkunft wird ausschließlich als Cloudflare-Ländercode erfasst; zusätzlich sind Downloadart, Desktop-Plattform und App-Version verfügbar. Der Dienst schreibt nur tägliche Summen nach `/var/lib/fanotes-analytics/aggregates.json`. IP-Adressen, Cookies, Gerätekennungen und einzelne Rohereignisse werden nicht gespeichert. Öffentliche Zählereignisse sind größen- und ratenbegrenzt, während Dashboard und Summary-API durch Nginx Basic Auth geschützt bleiben.

## Optionales Web-Vault-Backup

FaNotes Web kann unter **Einstellungen → Dateien & Vault** eine zusätzliche Server-Kopie aktivieren. Neue Tresore benötigen einmalig den privaten Einrichtungs-Code aus `/etc/fanotes/backup-enrollment-token`; der Browser speichert diesen Code nicht. Jeder Tresor erhält danach einen eigenen hochentropischen Wiederherstellungscode. Auf dem Server liegt nur dessen Scrypt-Ableitung, nicht das verwendbare Geheimnis.

Die Daten liegen außerhalb des Webroots unter `/var/lib/fanotes-backups`, gehören ausschließlich `www-data` und werden nie als frei gewähltes Archiv entpackt. Die API akzeptiert nur begrenzte FaNotes-JSON-Strukturen sowie PNG, JPEG, WebP, GIF und PDF. Alle Medien durchlaufen ClamAV vor und nach der Verarbeitung. Bilder werden dekodiert, auf sichere Abmessungen geprüft und ohne Metadaten neu erzeugt. PDFs müssen qpdf bestehen, werden normalisiert und bei JavaScript, Formularen, eingebetteten Dateien oder externen Aktionen verworfen. Generierte SHA-256-Namen, Pfadnormalisierung, Herkunftsprüfung, Quoten und Ratenlimits begrenzen zusätzlich Traversal, Polyglots und Speichermissbrauch. Kann ein Scanner oder Konverter nicht sicher arbeiten, wird der Upload abgewiesen.

ClamAV benötigt für die erlaubte PDF-Größe `StreamMaxLength 100M` in `/etc/clamav/clamd.conf`. Nach einer Änderung wird `clamav-daemon.service` neu gestartet. Der systemd-Dienst darf nur `/var/lib/fanotes-backups` beschreiben; `/etc/fanotes` und das Release-Verzeichnis bleiben schreibgeschützt.

## Nächtliche Sicherung des Sync-Speichers

`scripts/sync-backup.mjs` legt jede Nacht unter `/var/lib/fanotes-sync-backups/<Zeitstempel>` einen vollständigen Ordner an (`deploy/fanotes-sync-backup.*`). Gespeichert wird nur, was sich geändert hat: Eine Notizdatei, die in der neuesten fertigen Sicherung mit demselben Inhalt liegt, wird mit ihr verknüpft (Hardlink), alles andere kopiert.

- Verknüpft wird nur zwischen Sicherungen, nie mit dem laufenden Speicher, und nur nach dem Lesen beider Dateien (SHA-256), nie nach Zeit. Tabellen und Protokolle (`*.json`, `changes.jsonl`), die der Server an Ort ändert, werden immer kopiert.
- **Dateien in einer Sicherung nie an Ort ändern** (auch nicht mit `chmod`, `chown` oder `touch`) und nie einen Server darauf laufen lassen: Mehrere Tage teilen sich dieselbe Datei. `restore` kopiert immer.
- `<Zeitstempel>.manifest` neben dem Ordner enthält Größe und SHA-256 jeder Datei. Daran erkennt der nächste Lauf eine beschädigte Datei; sie wird gemeldet, nicht verknüpft und neu kopiert. Ein abgebrochener Lauf heißt `.partial`, zählt nicht und wird beim nächsten Lauf entfernt.
- Zwei Tage teilen sich eine unveränderte Datei auf der Platte. Gegen einen Ausfall der Platte hilft nur eine Kopie auf einem anderen Gerät; dabei Hardlinks erhalten (`rsync -aH`).

```
sync-backup.mjs backup --dry-run      liest alles und zeigt, was verknüpft und was kopiert würde
sync-backup.mjs check [--names]       vergleicht jede Sicherung mit ihrer Liste (Exit-Code 3 bei Schäden)
sync-backup.mjs link --dry-run        zählt gleiche Dateien in fertigen Sicherungen; ohne --dry-run werden sie verknüpft
sync-backup.mjs restore --archive <Ordner> --dest <leerer Ordner>
```

## Schulnetz für Kanti+

Die Telefon-App heißt Kanti+. `schulnetz-api.mjs` hält unter `/api/v1/schulnetz` genau ein Schulnetz-Konto je FaNotes-Konto. Refresh-Tokens liegen AES-256-GCM-verschlüsselt unter `/var/lib/fanotes-schulnetz` und werden nur vom einen Poller erneuert. Der Server liest Noten, Stundenplan, Prüfungen, Absenzen und Mitteilungen; Einschreiben und Bestätigen sind gesperrt. Push läuft über Firebase Cloud Messaging (HTTP v1, nur ein Sync-Ereignis, kein Notentext). Fehlt das Dienstkonto, bleibt das 15-Minuten-Netz. Einrichtung: `server-changes/schulnetz-companion/README.md`.

## Sync-API

`sync-api.mjs` bedient unter `/api/v1/sync` die Ende-zu-Ende-verschlüsselte Synchronisation der Desktop-App, der Web-App und der Android-Tablet-App (Einstellungen → Sync, Plattform `android`). Der Server sieht nie ein Passwort und nie einen Dateinamen oder Inhalt: Der Client leitet aus dem Passwort per PBKDF2 einen Anmeldeschlüssel ab, den der Server zusätzlich mit Scrypt hasht, und einen Einpackschlüssel, der das Gerät nicht verlässt; der eigentliche Tresorschlüssel liegt nur eingepackt auf dem Server. Dateien kommen als AES-256-GCM-Chiffrate unter HMAC-Kennungen an, ihre Metadaten (Pfad, Größe, Änderungszeit) ebenfalls verschlüsselt in einem Header. Ein vergessenes Passwort kann deshalb nicht zurückgesetzt werden.

Die Daten liegen unter `/var/lib/fanotes-sync` (`FANOTES_SYNC_DIR`), gehören `www-data` und sind neben den anderen Datenverzeichnissen der einzige beschreibbare Pfad des systemd-Dienstes: `emails/<sha256(E-Mail)>` und `usernames/<sha256(Benutzername klein)>` zeigen auf ein Konto (beides optional, mindestens eines ist gesetzt), `user-shares/<id>/` hält Ende-zu-Ende-verschlüsselte Freigaben an Benutzernamen und `user-share-prefs/<konto>.json` Vertrauens- und Blockliste (Push per `GET /api/v1/sync/events`, siehe `user-shares.mjs`), `accounts/<id>/account.json` hält Zugangsdaten, KDF-Parameter, eingepackten Schlüssel, Geräte und Sitzungen, `index.json` plus `changes.jsonl` die Dateitabelle mit Revisionen und Tombstones, `blobs/<fileId>` die Chiffrate. Schreibvorgänge sind atomar und je Konto serialisiert. Grenzen: 256 MiB je Datei (Chiffrat, öffentlich unter `GET /api/v1/sync/limits`); ein einzelner Request trägt höchstens 90 MiB (Cloudflare lehnt Bodies über 100 MB ab), größere Dateien gehen als resumable Upload in Stücken (`/files/:id/uploads`, `FANOTES_SYNC_MAX_REQUEST_BYTES`, `FANOTES_SYNC_CHUNK_BYTES`, `FANOTES_SYNC_CHUNKED_MIN_BYTES`; offene Uploads verfallen nach 24 h), 15 GB (neue Konten in den ersten 7 Tagen 1 GB) und 50 000 Dateien je Konto, 20 Geräte, Sitzungen verfallen nach 90 Tagen ohne Nutzung (`FANOTES_SYNC_MAX_FILE_BYTES`, `FANOTES_SYNC_QUOTA_BYTES`, `FANOTES_SYNC_MAX_FILES`). `prelogin`, `register`, `login`, Passwortwechsel und Kontolöschung sind je Adresse bzw. Konto ratenbegrenzt; unbekannte E-Mail-Adressen erhalten einen deterministischen Schein-Salt, damit der Endpunkt nicht verrät, welche Adressen ein Konto haben. Nginx reicht Bodies unter `/api/v1/sync/` ungepuffert mit 270 MB Limit an Node weiter (`deploy/fanotes-fasrv.conf`); Node erlaubt einem Request 30 Minuten (`FANOTES_REQUEST_TIMEOUT_MS`). Das `.fanote`-Migrations-Gate (`fanote-migration.mjs`, Header `X-FaNotes-Client`, `account.json` → `devices[id].client` und `formats.fanote`, Routen `/formats/fanote*`) ist ohne `FANOTES_FANOTE_MIGRATION=1` passiv: Es zeichnet nur Client-Versionen auf, keine Umwandlung kann starten und kein alter Client wird abgewiesen. Entwurf und Prüfungen: `fanotes/docs/SYNC.md`, `npm run check:sync` im App-Repository.

## Update-API

Ab FaNotes 2026.10.6 laden Linux und Windows das signierte Update-Manifest und die Pakete von den GitHub-Releases. Der Server baut diese Apps nicht. Sync bleibt die Verbindung der Apps zu diesem Server. Installierte Exemplare bis einschließlich 2026.10.5 fragen weiterhin die folgende API; 2026.10.6 wird dort einmalig mit ausgeliefert, damit sie auf die GitHub-Updates wechseln.

Die ältere API bleibt für diesen Übergang erreichbar:

```text
GET /api/v1/updates/linux-x64?current=2026.7.1&channel=stable
GET /api/v1/updates/windows-x64?current=2026.7.2-beta.1&channel=beta
GET /api/v1/updates/linux-x64?current=2026.10.2&channel=nightly
```

Stable berücksichtigt ausschließlich vollständige Releases. Beta berücksichtigt zusätzlich neuere `-beta.N`-Vorabversionen. Nightly folgt jedem Commit auf main, der kein Stable- oder Beta-Release ist (`X.Y.Z-nightly.<UTC-Zeitstempel>.<Commit>`), und bevorzugt einen neueren Stable-Stand. Kanalgebundene Paket- und Delta-Pfade verhindern, dass ein Manifest versehentlich Dateien eines anderen Kanals lädt. Nightly liegt unter `/download/nightly/…` und `/download/delta/<plattform>-x64/nightly/<version>`. Jedes Manifest enthält die aktuelle Version, Release Notes, Downloadgrößen und SHA-256-Prüfsummen. Es wird nach Sprache und Kanal serverseitig mit Ed25519 signiert; FaNotes enthält ausschließlich den zugehörigen öffentlichen Schlüssel und verwirft unsignierte, veränderte oder für eine andere Plattform beziehungsweise einen anderen Kanal ausgestellte Antworten.

## Web Push (Kanti+ im Browser)

Benachrichtigungen bei geschlossenem Tab: VAPID (RFC 8292), Nutzdaten verschlüsselt nach RFC 8291 (`aes128gcm`), Zustellung nach RFC 8030, alles mit `node:crypto` in `web-push.mjs`; der Meldungstext kommt aus `web-push-notice.mjs`.

| Was | Wert |
|---|---|
| Schlüsseldatei | systemd-Credential `web-push-vapid`, sonst `FANOTES_WEB_PUSH_VAPID`, sonst `/etc/fanotes/web-push-vapid.json` (JSON `{publicKey, privateKey}`, base64url, Modus `0600`) |
| Erzeugen | `node scripts/generate-vapid.mjs [Datei]` (überschreibt nichts, druckt nur den öffentlichen Schlüssel) |
| Kontakt (VAPID `sub`) | `FANOTES_WEB_PUSH_SUBJECT`, Standard `https://schulnetz.fasrv.ch/` |
| Ohne Schlüsseldatei | Web Push ist aus: `/session` meldet `webPush: false`, die Einstellung bleibt verborgen, alle Routen antworten 404. Die Datei wird höchstens einmal pro Minute neu gesucht. |

Routen unter `/api/v1/kanti-web` (Same-Origin und CSRF wie die anderen ändernden Routen): `GET /push/key` (öffentlich), `GET /push/status`, `POST /push/subscribe` (`{subscription, connectionId, lang}`), `POST /push/unsubscribe` (`{connectionId?}`, ohne Verbindung wird das Abo ganz entfernt).

Aufbewahrung: Das Abo (Endpunkt und die beiden Schlüssel des Browsers, Sprache, Verbindungs-IDs) steht in der Browser-Sitzungsdatei (`web/sessions/`), eines pro Sitzung. Es wird gelöscht beim Abschalten, beim Abmelden, wenn die Sitzung abläuft (30 Tage ohne Nutzung, spätestens 90 Tage), wenn die Verbindung entfernt oder die App-Identität gelöscht wird, wenn das Konto gelöscht wird und wenn der Push-Dienst 404 oder 410 meldet. Endpunkte erlaubt: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com` (https, Standardport). Endpunkt und Schlüssel erscheinen in keinem Log; im Überwachungsprotokoll der Notenzusage steht pro Push nur der HTTP-Status (`web`).

Gesendet wird dort, wo auch die App ihren Sync- und Anmelde-Push bekommt (`publishChanges` und `ping` in `schulnetz-api.mjs`): dieselben, nach den Meldungseinstellungen gefilterten und bei verdeckten Noten geschwärzten Einträge, hohe Dringlichkeit bei Noten und Änderungen von heute bis in sieben Tage, `Topic` je Verbindung. Der stille Pendel-Push für das Widget geht nicht an Browser.

## Install guides

`/download/install-guide` and `/download/windows-guide` serve `guides/`, which are copies of `fanotes/packaging/INSTALL_ARCH.md` and `INSTALL_WINDOWS.md`. After changing a guide there, copy it here (`release-guides.test.mjs` fails otherwise) and install the site. Install `guides/` together with `server.mjs`.
