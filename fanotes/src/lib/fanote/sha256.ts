// SHA-256 as the browser does it. The Electron main process has its own version (scripts/fanote-electron-codec.ts).
const toHex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')

export const sha256Hex = async (data: Uint8Array): Promise<string> => (
  toHex(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
)
