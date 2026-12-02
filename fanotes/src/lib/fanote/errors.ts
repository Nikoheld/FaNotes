export type FanoteErrorCode =
  | 'not-zip'
  | 'corrupt'
  | 'too-large'
  | 'too-many-entries'
  | 'zip64'
  | 'encrypted'
  | 'unsupported-method'
  | 'bad-entry-name'
  | 'duplicate-entry'
  | 'symlink'
  | 'overlap'
  | 'size-mismatch'
  | 'crc-mismatch'
  | 'bad-mimetype'
  | 'manifest-missing'
  | 'manifest-invalid'
  | 'missing-entry'
  | 'invalid-input'

/** Every failure of the format core carries a stable code the apps can map to a message. */
export class FanoteError extends Error {
  readonly code: FanoteErrorCode
  constructor(code: FanoteErrorCode, message: string) {
    super(message)
    this.name = 'FanoteError'
    this.code = code
  }
}
