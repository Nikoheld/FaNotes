package ch.fasrv.fanotes.fanote

/** Stable failure codes, the same strings as `FanoteErrorCode` in fanotes/src/lib/fanote/errors.ts. */
enum class FanoteErrorCode(val code: String) {
    NOT_ZIP("not-zip"),
    CORRUPT("corrupt"),
    TOO_LARGE("too-large"),
    TOO_MANY_ENTRIES("too-many-entries"),
    ZIP64("zip64"),
    ENCRYPTED("encrypted"),
    UNSUPPORTED_METHOD("unsupported-method"),
    BAD_ENTRY_NAME("bad-entry-name"),
    DUPLICATE_ENTRY("duplicate-entry"),
    SYMLINK("symlink"),
    OVERLAP("overlap"),
    SIZE_MISMATCH("size-mismatch"),
    CRC_MISMATCH("crc-mismatch"),
    BAD_MIMETYPE("bad-mimetype"),
    MANIFEST_MISSING("manifest-missing"),
    MANIFEST_INVALID("manifest-invalid"),
    MISSING_ENTRY("missing-entry"),
    INVALID_INPUT("invalid-input"),
}

class FanoteException(val code: FanoteErrorCode, message: String) : IllegalArgumentException(message)

internal fun fanoteError(code: FanoteErrorCode, message: String) = FanoteException(code, message)
