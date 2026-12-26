'use strict'

/**
 * What qwen-vision-worker.py reports, in words. The worker sends a code and its values (`{"code": "...", "values": [...]}`),
 * never a sentence: which one it is depends on the computer (a device file, a missing driver), so a sentence made there
 * would only be missed in the translations on a computer that has it. The sentences here are the German source texts; the
 * same templates are in src/lib/uiTemplates.ts (with values) or in the catalogs (without).
 * check-helper-texts.mjs goes through every code in every language.
 */
const WORKER_MESSAGES = Object.freeze({
  'npu-device-missing': 'Kein Linux-NPU-Gerät gefunden (/dev/accel/…). Installiere den Intel NPU Driver (linux-npu-driver / intel-driver-compiler-npu + level-zero) und starte neu. Core Ultra X9/H/V braucht einen aktuellen Treiber.',
  'npu-device-file': 'NPU-Gerätedatei vorhanden: {p1}',
  'npu-driver-windows': 'Unter Windows: Intel NPU-Treiber und Intel Graphics/NPU-Software aus dem Intel Driver & Support Assistant installieren, dann neu starten.',
  'openvino-unavailable': 'OpenVINO ist nicht verfügbar ({p1}). Installiere OpenVINO für denselben Python-Interpreter: {p2}',
  'openvino-devices-unreadable': 'OpenVINO-Geräte konnten nicht gelesen werden: {p1}',
  'npu-not-seen': 'Keine Intel-NPU von OpenVINO erkannt (sichtbare Geräte: {c1}). Dein Core Ultra besitzt eine NPU – OpenVINO sieht sie aber nicht. Aktualisiere OpenVINO (≥2026.1 nötig für Qwen3-VL) und den NPU-Treiber.',
  'genai-unavailable': 'openvino-genai fehlt ({p1}). Installiere: {p2}',
  'pillow-unavailable': 'Pillow fehlt für Bildvorbereitung: {p1}',
  'npu-missing': 'Keine Intel-NPU gefunden. Qwen3-VL ist in FaNotes absichtlich NPU-only.',
  'genai-missing': 'openvino-genai fehlt. Installiere OpenVINO GenAI für die NPU-Laufzeit.',
  'model-missing': 'Das Qwen3-VL-Modellverzeichnis fehlt.',
  'image-missing': 'Das Eingabebild fehlt.',
  'pipeline-unavailable': 'OpenVINO GenAI VLMPipeline nicht ladbar: {p1}',
  'genai-too-old': 'OpenVINO GenAI ist zu alt für Qwen3-VL (Unsupported \'qwen3_vl\'). FaNotes braucht openvino-genai ≥2026.1. In den Einstellungen erneut „Lizenz akzeptieren & alles laden“ wählen — die Laufzeit wird dann automatisch auf 2026.1+ aktualisiert. Gerät={p1}.',
  'model-not-loaded': 'Qwen3-VL konnte auf der NPU nicht geladen werden. Aktuelle OpenVINO/GenAI-Wheels (≥2026.1) und den aktuellen Intel-NPU-Treiber für Core Ultra nutzen. Gerät={p1}. Details: {p2}',
  'inference-failed': 'NPU-Inferenz fehlgeschlagen: {p1}',
  'no-text': 'Qwen3-VL lieferte keinen Text.',
  'request-empty': 'Leere Worker-Anfrage.',
  'request-invalid': 'Ungültige Worker-Anfrage: {p1}',
  'command-unknown': 'Unbekannter Befehl: {p1}',
  'tokens-invalid': 'Ungültige Tokenanzahl.',
})

/** The sentence for one message of the worker, or null when it is none. An empty value means "none" ("keine"). */
function workerMessage(message) {
  if (typeof message === 'string') return message || null
  const template = typeof message?.code === 'string' && Object.hasOwn(WORKER_MESSAGES, message.code) ? WORKER_MESSAGES[message.code] : null
  if (!template) return null
  const values = Array.isArray(message.values) ? message.values : []
  return template.replace(/\{[pc](\d)\}/gu, (_all, index) => String(values[Number(index) - 1] ?? '').trim() || 'keine')
}

/** A reply of the worker with its messages in words. */
function readWorkerReply(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return reply
  const host = reply.host && typeof reply.host === 'object'
    ? { ...reply.host, hints: (Array.isArray(reply.host.hints) ? reply.host.hints : []).map(workerMessage).filter(Boolean) }
    : reply.host
  return { ...reply, ...(reply.error === undefined ? {} : { error: workerMessage(reply.error) }), ...(host === undefined ? {} : { host }) }
}

module.exports = { WORKER_MESSAGES, workerMessage, readWorkerReply }
