#!/usr/bin/env python3
"""Compiles every regular expression of the Android sources with ICU, the engine Android uses.

The unit tests run on the JVM, whose engine takes patterns that Android refuses ("(?U)", a bare "}", "\\b{g}"). A refused
pattern at the top of a file stops the whole file from loading on the device. This check needs no device: it reads the
patterns from the sources and hands them to the ICU library of this computer.

  python3 android/scripts/check-android-regex.py              check core, app and companion
  python3 android/scripts/check-android-regex.py --self-test  prove that the check finds such patterns
  python3 android/scripts/check-android-regex.py --list       print the patterns as JSON (to run them on a device)
"""
import ctypes
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCES = ("core/src/main", "app/src/main", "companion/src/main")

TEXT = r'(?:"""(?P<raw%d>.*?)"""(?!")|"(?P<esc%d>(?:[^"\\\n]|\\.)*)")'
# Regex("..."), unicodeRegex("..."), Pattern.compile("...") and "...".toRegex(). `private fun REF(key) = Regex(...)` too.
CALL = re.compile(r'(?:\b(?:Regex|[a-z]\w*[rR]egex|uregex|Pattern\.compile|toPattern)\(\s*' + TEXT % (1, 1) + r'(?P<more>\s*\+)?|' + TEXT % (2, 2) + r'\s*\.to(?:Regex|Pattern)\()', re.S)
ANY_CALL = re.compile(r'\b(?:Regex|unicodeRegex|uregex|Pattern\.compile)\((?!\s*\))')
CONSTANT = re.compile(r'\bval\s+(\w+)\s*(?::\s*String)?\s*=\s*' + TEXT % (1, 1))
ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b"}
FLAG = re.compile(r"UNICODE_CHARACTER_CLASS|CANON_EQ")


def unescape(text):
    return re.sub(r"\\(u[0-9a-fA-F]{4}|.)", lambda m: chr(int(m[1][1:], 16)) if len(m[1]) == 5 else ESCAPES.get(m[1], m[1]), text)


def literal(match, n):
    raw = match.group(f"raw{n}")
    return (raw, True) if raw is not None else (match.group(f"esc{n}"), False)


def fill(text, raw, constants):
    """The pattern with `$NAME` and `${...}` filled in: the constant of the same file, otherwise a 1 (it also fits in `{$n,}`)."""
    out, at = "", 0
    for m in re.finditer(r"\$\{([^}]*)\}|\$([A-Za-z_]\w*)", text):
        if not raw and len(re.search(r"\\*$", text[:m.start()])[0]) % 2:
            continue
        out += (text[at:m.start()] if raw else unescape(text[at:m.start()])) + constants.get(m[1] or m[2], "1")
        at = m.end()
    return out + (text[at:] if raw else unescape(text[at:]))


def blank_comments(source):
    """Comments may name a forbidden flag; strings that hold `//` stay."""
    token = re.compile(r'"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)+\'|//[^\n]*|/\*[\s\S]*?\*/')
    return token.sub(lambda m: re.sub(r"[^\n]", " ", m[0]) if m[0][:2] in ("//", "/*") else m[0], source)


def patterns(name, source):
    """(file, line, pattern) for each expression; the pattern is None where it is put together at run time."""
    source = blank_comments(source)
    constants = {}
    for m in CONSTANT.finditer(source):
        constants[m[1]] = fill(*literal(m, 1), constants)
    found, seen = [], set()
    for m in CALL.finditer(source):
        n = 1 if m.group("raw1") is not None or m.group("esc1") is not None else 2
        line = source.count("\n", 0, m.start()) + 1
        seen.add(m.start())
        found.append((name, line, None if m.group("more") else fill(*literal(m, n), constants)))
    for m in ANY_CALL.finditer(source):
        if m.start() not in seen:
            found.append((name, source.count("\n", 0, m.start()) + 1, None))
    for m in FLAG.finditer(source):
        found.append((name, source.count("\n", 0, m.start()) + 1, "(?U)"))
    return found


def icu():
    libraries = [(int(m[1]), p) for p in glob.glob("/usr/lib/*/libicui18n.so.*") + glob.glob("/usr/lib/libicui18n.so.*") if (m := re.search(r"\.so\.(\d+)$", p))]
    if not libraries:
        sys.exit("No ICU library found (package libicu): this check cannot run without it.")
    version, path = max(libraries)
    call = getattr(ctypes.CDLL(path), f"uregex_open_{version}")
    call.restype = ctypes.c_void_p
    call.argtypes = [ctypes.c_char_p, ctypes.c_int32, ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]

    def refused(pattern):
        data, status = pattern.encode("utf-16-le"), ctypes.c_int(0)
        call(data, len(data) // 2, 0, None, ctypes.byref(status))
        return status.value > 0
    return version, refused


def self_test(refused):
    sample = '\n'.join([
        'private const val UNIT = "min|h"',
        'val ok = Regex("""^\\s*(\\d+)\\s*($UNIT)$""")',
        'val dollar = Regex("\\\\$\\\\{x\\\\}")',
        'val flag = Regex("(?U)\\\\s+")',
        'val filled = unicodeRegex("(?:$UNIT)}")',
        'val later = "a}".toRegex()',
        '// Regex("(?U)") in a comment is fine',
        'val java = Pattern.compile("a", Pattern.UNICODE_CHARACTER_CLASS)',
    ])
    bad = [line for _, line, pattern in patterns("sample", sample) if pattern is not None and refused(pattern)]
    if bad != [4, 5, 6, 8]:
        sys.exit(f"self-test failed: refused lines {bad}, expected [4, 5, 6, 8]")


def main():
    found = []
    for folder in SOURCES:
        files = sorted(glob.glob(os.path.join(ROOT, folder, "**", "*.kt"), recursive=True) + glob.glob(os.path.join(ROOT, folder, "**", "*.java"), recursive=True))
        if not files:
            sys.exit(f"No sources in {folder}")
        for path in files:
            with open(path, encoding="utf-8") as file:
                found += patterns(os.path.relpath(path, ROOT), file.read())
    if "--list" in sys.argv:
        return print(json.dumps([{"at": f"{name}:{line}", "pattern": pattern} for name, line, pattern in found if pattern is not None], ensure_ascii=True))
    version, refused = icu()
    self_test(refused)
    if "--self-test" in sys.argv:
        return print(f"self-test passed (ICU {version})")
    bad = [f"{name}:{line}: {pattern!r}" for name, line, pattern in found if pattern is not None and refused(pattern)]
    open_ones = [f"{name}:{line}" for name, line, pattern in found if pattern is None]
    print(f"{len(found) - len(open_ones)} patterns compiled with ICU {version}, {len(open_ones)} put together at run time (not checked)")
    if "--verbose" in sys.argv:
        print("\n".join(open_ones))
    if bad:
        sys.exit("Android refuses these patterns (for Unicode-aware \\s, \\w, \\b use unicodeRegex):\n" + "\n".join(bad))


if __name__ == "__main__":
    main()
