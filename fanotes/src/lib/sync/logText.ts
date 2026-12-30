import { getUiLanguage, translateUiText } from '../../i18n'
import { applyTemplateRules, compileTemplateRules, type TemplateRule } from '../templateText'

/**
 * The sync log stores the German sentence the engine wrote (entries are persisted and compared by text), so the
 * English version is produced when an entry is displayed. Each rule maps one German template to its English one.
 * Placeholders: {pN} a file path, name or other text that is kept as it is, {cN} an error message that is
 * translated through the regular UI catalog, {nN} a number. The English text refers to the same placeholder names.
 */
const RULES: ReadonlyArray<TemplateRule> = [
  ['Angemeldet als {p1}. Die Notizen des Kontos werden geholt.', 'Signed in as {p1}. The account notes are being fetched.'],
  ['Angemeldet als {p1}.', 'Signed in as {p1}.'],
  ['Benutzername {p1} gesetzt.', 'Username {p1} set.'],
  ['Konto erstellt. Es ist an den Schlüssel dieses Geräts gebunden. Cloud-Sync ist aus, bis du ihn einschaltest.', 'Account created. It is bound to this device\'s key. Cloud sync stays off until you turn it on.'],
  ['Konto erstellt. Cloud-Sync ist aus, bis du ihn einschaltest.', 'Account created. Cloud sync stays off until you turn it on.'],
  ['Konto erstellt. Der Vault-Schlüssel wurde auf diesem Gerät erzeugt und verschlüsselt hinterlegt.', 'Account created. The vault key was generated on this device and stored encrypted.'],
  ['Abgemeldet. Die Notizen bleiben auf diesem Gerät.', 'Signed out. The notes stay on this device.'],
  ['Die Passwort-Verschlüsselung des Kontos wurde auf den aktuellen Stand gebracht.', 'The account\'s password encryption was brought up to date.'],
  ['Die Schlüsselableitung konnte nicht aktualisiert werden (Server {n1}); nächster Versuch bei der nächsten Anmeldung.', 'The key derivation could not be updated (server {n1}); it is tried again at the next sign-in.'],
  ['Die Schlüsselableitung konnte nicht aktualisiert werden; nächster Versuch bei der nächsten Anmeldung.', 'The key derivation could not be updated; it is tried again at the next sign-in.'],
  ['Passwort geändert; alle anderen Geräte müssen sich neu anmelden.', 'Password changed; all other devices have to sign in again.'],
  ['Konto und alle Daten auf dem Server gelöscht.', 'Account and all data on the server deleted.'],
  ['Die Anmeldung ist abgelaufen oder wurde von einem anderen Gerät beendet. Bitte erneut anmelden.', 'The sign-in expired or was ended from another device. Please sign in again.'],
  ['Sync abgeschlossen ({n1} hochgeladen, {n2} gelöscht).', 'Sync finished ({n1} uploaded, {n2} deleted).'],
  ['„{p1}“ gehört zu einem anderen PDF als dem, das jetzt so heisst. Die Handschrift liegt als „{p2}“ daneben.', '“{p1}” belongs to another PDF than the one that has this name now. The handwriting is kept beside it as “{p2}”.'],
  ['„{p1}“ kann die Handschrift eines PDFs sein, das bleibt. Ein anderes Gerät hat sie mit der gleichnamigen Notiz gelöscht; sie bleibt hier und wird wieder gesendet.', '“{p1}” may be the handwriting of a PDF that stays. Another device deleted it with the note of the same name; it is kept here and sent again.'],
  ['„{p1}“ ist zu groß für eine einzelne Anfrage und wird in Teilen hochgeladen.', '“{p1}” is too large for a single request and is uploaded in parts.'],
  ['„{p1}“: der unterbrochene Upload geht bei {n1} % weiter.', '“{p1}”: the interrupted upload continues at {n1} %.'],
  ['1 Änderung im neuen Notizformat wartet, bis das Konto umgewandelt ist.', '1 change in the new note format is waiting until the account is converted.'],
  ['{n1} Änderungen im neuen Notizformat warten, bis das Konto umgewandelt ist.', '{n1} changes in the new note format are waiting until the account is converted.'],
  ['„{p1}“ hat auf den anderen Geräten denselben Namen wie „{p2}“, aber einen anderen Inhalt. Beide Fassungen bleiben.', '“{p1}” has the same name as “{p2}” on the other devices, but different content. Both versions stay.'],
  ['„{p1}“ wird noch nicht auf dem Server gelöscht: Der Ordner konnte hier nicht vollständig gelesen werden.', '“{p1}” is not deleted on the server yet: the folder could not be read completely here.'],
  ['„{p1}“ wird erst gelöscht, wenn die umgewandelte Notiz auf dem Server ist.', '“{p1}” is deleted only once the converted note is on the server.'],
  ['{n1} alte Notizen werden erst gelöscht, wenn die umgewandelten Notizen auf dem Server sind.', '{n1} old notes are deleted only once the converted notes are on the server.'],
  ['1 Bild oder Zusatzseite wird erst gelöscht, wenn die umgewandelte Notiz auf dem Server ist.', '1 picture or side page is deleted only once the converted note is on the server.'],
  ['{n1} Bilder und Zusatzseiten werden erst gelöscht, wenn die umgewandelten Notizen auf dem Server sind.', '{n1} pictures and side pages are deleted only once the converted notes are on the server.'],
  ['Sync abgeschlossen ({n1} hochgeladen, {n2} gelöscht, {n3} Konflikt(e)).', 'Sync finished ({n1} uploaded, {n2} deleted, {n3} conflict(s)).'],
  ['Synchronisierung angehalten.', 'Sync stopped.'],
  ['Sync fehlgeschlagen.', 'Sync failed.'],
  ['Der Server hat schwächere Schlüsselparameter geliefert, als dieses Konto bisher verwendet. Die Anmeldung wurde aus Sicherheitsgründen abgebrochen.', 'The server returned weaker key parameters than this account has used so far. Sign-in was cancelled for security reasons.'],
  ['Der Server bremst kurz. Der Sync geht in {n1} s weiter.', 'The server is slowing requests down briefly. Sync resumes in {n1} s.'],
  ['Ein Eintrag konnte nicht übernommen werden und wird später erneut versucht ({c1}).', 'An entry could not be applied and will be retried later ({c1}).'],
  ['„{p1}“ wurde anderswo gelöscht, hier aber geändert – die lokale Fassung bleibt.', '“{p1}” was deleted elsewhere but changed here – the local version stays.'],
  ['Metadaten eines Eintrags konnten nicht entschlüsselt werden ({c1}).', 'The metadata of an entry could not be decrypted ({c1}).'],
  ['„{p1}“ unterscheidet sich von „{p2}“ nur durch Gross-/Kleinschreibung und wird auf diesem Gerät nicht synchronisiert.', '“{p1}” differs from “{p2}” only in letter case and is not synced on this device.'],
  ['„{p1}“ hat einen Namen, den Windows nicht speichern kann, und wird auf diesem Gerät nicht synchronisiert.', '“{p1}” has a name Windows cannot store and is not synced on this device.'],
  ['„{p1}“ wurde Aufgabe für Aufgabe zusammengeführt.', '“{p1}” was merged task by task.'],
  ['Die Einträge der neuen Liste „{p1}“ wurden in die Liste vom Server aufgenommen.', 'The entries of the new list “{p1}” were added to the list from the server.'],
  ['Die Liste „{p1}“ wurde vom Server zurückgeholt; die kurze hier enthielt nichts Neues.', 'The list “{p1}” was fetched back from the server; the short one here held nothing new.'],
  ['„{p1}“ wurde Absatz für Absatz zusammengeführt; {n1} Absatz/Absätze waren auf beiden Geräten geändert und stehen jetzt doppelt da.', '“{p1}” was merged paragraph by paragraph; {n1} paragraph(s) were changed on both devices and now appear twice.'],
  ['„{p1}“ wurde Absatz für Absatz zusammengeführt.', '“{p1}” was merged paragraph by paragraph.'],
  ['Konflikt bei „{p1}“: die neuere Fassung dieses Geräts bleibt, die andere liegt unter „{p2}“.', 'Conflict in “{p1}”: the newer version on this device stays, the other one is saved as “{p2}”.'],
  ['„{p1}“ wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.', '“{p1}” was changed on both devices; the changes were merged.'],
  ['„{p1}“ wurde auf zwei Geräten neu geschrieben; die neuere Fassung gilt.', '“{p1}” was rewritten on two devices; the newer version applies.'],
  ['Die Konfliktkopie „{p1}“ wurde in „{p2}“ übernommen und in den Papierkorb gelegt.', 'The conflict copy “{p1}” was merged into “{p2}” and moved to the trash.'],
  ['Konflikt bei „{p1}“: die lokale Fassung liegt jetzt unter „{p2}“.', 'Conflict in “{p1}”: the local version is now saved as “{p2}”.'],
  ['„{p1}“ ist auf diesem Gerät vorhanden, lässt sich aber nicht lesen. Die Fassung vom Server wird nicht darübergeschrieben; der Abgleich versucht es später erneut.', '“{p1}” exists on this device but cannot be read. The server version is not written over it; the sync will try again later.'],
  ['„{p1}“ wurde nicht hochgeladen: {c1}', '“{p1}” was not uploaded: {c1}'],
  ['„{p1}“ konnte nicht auf dem Server gelöscht werden: {c1}', '“{p1}” could not be deleted on the server: {c1}'],
  ['„{p1}“ konnte nicht gelesen werden und wird nicht hochgeladen.', '“{p1}” could not be read and is not uploaded.'],
  ['„{p1}“ ist leer und wird nicht über die vorhandene Fassung hochgeladen.', '“{p1}” is empty and is not uploaded over the existing version.'],
  ['„{p1}“ wurde nicht hochgeladen, der Server ist voll: {c1}', '“{p1}” was not uploaded, the server is full: {c1}'],
  ['„{p1}“ passt nicht mehr in den Speicher des Kontos: {c1}', '“{p1}” no longer fits in the account storage: {c1}'],
  ['„{p1}“ war im Sync gelöscht, liegt hier aber noch vor – die lokale Fassung wird wieder hochgeladen.', '“{p1}” was deleted in sync but is still here – the local version is uploaded again.'],
  ['„{p1}“ konnte nicht abgeglichen werden und wird später erneut versucht ({c1}).', '“{p1}” could not be reconciled and will be retried later ({c1}).'],
  ['„{p1}“ fehlten Absätze der Fassung auf dem Server; sie wurden wieder eingefügt.', '“{p1}” was missing paragraphs of the server version; they were added back.'],
  ['„{p1}“ wurde stark gekürzt; alle Absätze sind als gelöscht vermerkt, die Kürzung wird hochgeladen.', '“{p1}” was shortened a lot; all paragraphs are marked as deleted and the shortened version is uploaded.'],
  ['„{p1}“: Der Sync-Server lehnt diese Fassung wiederholt ab (Konflikt mit der Fassung auf dem Server). Sie bleibt auf diesem Gerät und wird erst nach der nächsten Änderung oder neuen Fassung vom Server erneut gesendet.', '“{p1}”: The sync server keeps refusing this version (conflict with the version on the server). It stays on this device and is sent again only after the next change or a new version from the server.'],
  ['„{p1}“ wurde auf einem anderen Gerät gelöscht und ist hier beschädigt oder unvollständig. Die Datei bleibt nur auf diesem Gerät.', '“{p1}” was deleted on another device and is damaged or incomplete here. The file stays on this device only.'],
  ['„{p1}“ wurde auf einem anderen Gerät gelöscht und ist hier stark gekürzt. Die Datei bleibt nur auf diesem Gerät.', '“{p1}” was deleted on another device and is heavily shortened here. The file stays on this device only.'],
  ['Der Sync-Server hat die stark gekürzte Fassung von „{p1}“ nicht übernommen. Die lokale Kopie liegt unter „{p2}“.', 'The sync server did not accept the heavily shortened version of “{p1}”. The local copy is saved as “{p2}”.'],
  ['Stark gekürzte Fassung von „{p1}“ wurde nicht hochgeladen. Die lokale Kopie liegt unter „{p2}“.', 'The heavily shortened version of “{p1}” was not uploaded. The local copy is saved as “{p2}”.'],
  ['„{p1}“ ist viel kürzer als die vorhandene Fassung und wird nicht darüber hochgeladen.', '“{p1}” is much shorter than the existing version and is not uploaded over it.'],
  ['Die Verschlüsselung deines Kontos wurde erneuert. Deine anderen Geräte müssen sich einmal neu anmelden, mit demselben Passwort.', 'The encryption of your account was renewed. Your other devices have to sign in again once, with the same password.'],
  ['Beschädigte Fassung von „{p1}“ wurde nicht hochgeladen. Was davon übrig ist, liegt unter „{p2}“.', 'The damaged version of “{p1}” was not uploaded. What is left of it is saved as “{p2}”.'],
  ['„{p1}“ bestand hier nur noch aus Nullen, wie nach einem Stromausfall. Die Fassung vom Server ist wieder da.', '“{p1}” held nothing but zeros here, as after a power cut. The version from the server is back.'],
  ['Die Fassung von „{p1}“ auf dem Server ist beschädigt und wird nicht übernommen.', 'The version of “{p1}” on the server is damaged and is not applied.'],
  ['Leere Fassung von „{p1}“ wurde nicht hochgeladen. Die lokale Kopie liegt unter „{p2}“.', 'The empty version of “{p1}” was not uploaded. The local copy is saved as “{p2}”.'],
  ['Abgleich mit dem Server: 1 Datei fehlt dort und wird erneut hochgeladen.', 'Reconciling with the server: 1 file is missing there and is uploaded again.'],
  ['Abgleich mit dem Server: {n1} Dateien fehlen dort und werden erneut hochgeladen.', 'Reconciling with the server: {n1} files are missing there and are uploaded again.'],
  ['Konflikt bei „{p1}“ nicht gelöst: die Datei wurde auf einem anderen Gerät erneut geändert.', 'Conflict in “{p1}” not resolved: the file was changed again on another device.'],
  ['„{p1}“: die Fassung von {p2} gilt jetzt auf allen Geräten.', '“{p1}”: the version from {p2} now applies on all devices.'],
  ['„{p1}“: die bisherige Fassung bleibt, die Konfliktkopie wurde entfernt.', '“{p1}”: the previous version stays, the conflict copy was removed.'],
  ['„{p1}“: beide Fassungen bleiben als eigene Dateien.', '“{p1}”: both versions stay as separate files.'],
  ['„{p1}“ konnte nach dem Abbruch nicht zurückgesetzt werden ({c1}). Die Konfliktkopie bleibt erhalten.', '“{p1}” could not be restored after the cancellation ({c1}). The conflict copy is kept.'],
  ['„{p1}“ wurde auf einem anderen Gerät geändert und bleibt erhalten.', '“{p1}” was changed on another device and is kept.'],
  ['Der verknüpfte Ordner „{p1}“ ist nicht erreichbar. Seine Notizen werden erst wieder abgeglichen, wenn er zurück ist; nichts darin gilt als gelöscht.', 'The linked folder “{p1}” cannot be reached. Its notes are synced again once it is back; nothing in it counts as deleted.'],
  ['„{p1}“ wurde hier gelöscht, auf einem anderen Gerät aber inzwischen geändert. Die neuere Fassung ist wieder da.', '“{p1}” was deleted here but changed on another device in the meantime. The newer version is back.'],
  ['Die Notizen auf diesem Gerät wurden zuletzt mit dem Konto „{p1}“ synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest.', 'The notes on this device were last synced with the account “{p1}”. Cloud sync stays off until you turn it on for this account.'],
  ['Die Notizen auf diesem Gerät wurden zuletzt mit einem anderen Konto synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest.', 'The notes on this device were last synced with another account. Cloud sync stays off until you turn it on for this account.'],
  ['Der Sync-Zustand konnte nicht gespeichert werden ({c1}).', 'The sync state could not be saved ({c1}).'],
  ['Für „{p1}“ ist keine freie Konfliktkopie möglich.', 'No free name for a conflict copy of “{p1}” is left.'],
]

const COMPILED = compileTemplateRules(RULES)

export const translateSyncLogText = (text: string): string => {
  if (getUiLanguage() !== 'en') return text
  return applyTemplateRules(COMPILED, text, translateUiText) ?? translateUiText(text)
}

/** The rule table itself, for the catalog check that instantiates every rule. */
export const SYNC_LOG_RULES = RULES
