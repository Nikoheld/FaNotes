# Source this file in a release build step (bash, set -euo pipefail, ANDROID_HOME and RUNNER_TEMP set).
#   prepare_signing              exports the keystore for Gradle and sets EXPECTED_CERT
#   check_apk <apk> <package> <version> <code>   signature, certificate, package, version
#   check_aab <aab>              signature and certificate
#   check_cache_use <log>        no signed or packaged file may come from Gradle's build cache
# DRY_RUN=true signs with a throwaway key made here; the real key is never passed to a dry run.

# The certificate of the FaNotes release key (CN=FaNotes, O=FaSRV, C=CH), SHA-256. Public: it is in every published APK.
FANOTES_RELEASE_CERT=3d7a4c224b8b24a1f68496a21156964ba5671dcbfe69effb42e829efe794c2d2

prepare_signing() {
  local keystore="$RUNNER_TEMP/fanotes-release.keystore"
  if [ "${DRY_RUN:-false}" = true ]; then
    rm -f "$keystore"
    export FANOTES_ANDROID_KEYSTORE_PASSWORD="dry-run-$RANDOM$RANDOM" FANOTES_ANDROID_KEY_PASSWORD=
    FANOTES_ANDROID_KEY_PASSWORD="$FANOTES_ANDROID_KEYSTORE_PASSWORD"
    keytool -genkeypair -keystore "$keystore" -storetype PKCS12 -alias fanotes -keyalg RSA -keysize 2048 -validity 2 \
      -dname 'CN=FaNotes dry run' -storepass "$FANOTES_ANDROID_KEYSTORE_PASSWORD" 2>/dev/null
    EXPECTED_CERT="$(keytool -exportcert -keystore "$keystore" -alias fanotes -storepass "$FANOTES_ANDROID_KEYSTORE_PASSWORD" 2>/dev/null | sha256sum | cut -d' ' -f1)"
  else
    if [ -z "${FANOTES_ANDROID_KEYSTORE_B64:-}" ] || [ -z "${FANOTES_ANDROID_KEYSTORE_PASSWORD:-}" ]; then
      echo "The Android release keystore is not configured." >&2
      return 1
    fi
    printf '%s' "$FANOTES_ANDROID_KEYSTORE_B64" | base64 -d > "$keystore"
    EXPECTED_CERT="$FANOTES_RELEASE_CERT"
  fi
  export FANOTES_ANDROID_KEYSTORE="$keystore"
}

check_apk() {
  local apk="$1" package="$2" version="$3" code="$4" badging certs
  "$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --min-sdk-version 29 --print-certs "$apk" > "$RUNNER_TEMP/apk-certs.txt"
  certs="$(sed -n 's/^.*certificate SHA-256 digest: //p' "$RUNNER_TEMP/apk-certs.txt")"
  if [ "$certs" != "$EXPECTED_CERT" ]; then echo "$apk is not signed with the FaNotes release key only: $certs" >&2; return 1; fi
  # sed reads all input, so pipefail never sees a SIGPIPE.
  badging="$("$ANDROID_HOME/build-tools/36.0.0/aapt2" dump badging "$apk" | sed -n '1p')"
  echo "$badging"
  case "$badging" in
    "package: name='${package}' versionCode='${code}' versionName='${version}' "*) ;;
    *) echo "$apk must be ${package}, versionCode ${code}, versionName ${version}." >&2; return 1 ;;
  esac
}

# The bundle carries the release key's signature: Play App Signing uses it as the upload key.
check_aab() {
  local aab="$1" certs
  jarsigner -verify "$aab" > "$RUNNER_TEMP/aab-verify.txt"
  grep -q '^jar verified\.' "$RUNNER_TEMP/aab-verify.txt" || { echo "$aab is not signed." >&2; return 1; }
  keytool -printcert -jarfile "$aab" > "$RUNNER_TEMP/aab-certs.txt"
  certs="$(sed -n 's/^[[:space:]]*SHA256: //p' "$RUNNER_TEMP/aab-certs.txt" | tr -d ':' | tr 'A-F' 'a-f')"
  if [ "$certs" != "$EXPECTED_CERT" ]; then echo "$aab is not signed with the FaNotes release key only: $certs" >&2; return 1; fi
}

check_cache_use() {
  echo "Gradle tasks from the build cache: $(grep -c ' FROM-CACHE$' "$1" || true)"
  if grep -E '^> Task :[a-z]+:(package|sign|bundle|assemble|finalize)[A-Za-z]*Release[A-Za-z]* FROM-CACHE$' "$1" | grep -vE ':(bundle|package)[A-Za-z]*(Classes|Resources|Res|LocalLintAar)'; then
    echo "A packaged or signed file came from the build cache." >&2
    return 1
  fi
}
