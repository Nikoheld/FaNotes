# Source this file. `retry_network <command…>` runs a build and repeats it (up to 4 attempts, 2/4/6 minutes apart) only
# when its log shows a network failure (GitHub release downloads, Gradle, Maven). Real build errors fail at once.
retry_network() {
  local attempt=1 max=4 log status errexit=0
  case $- in *e*) errexit=1 ;; esac
  while :; do
    log="$(mktemp)"
    set +e
    "$@" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
    if [ "$errexit" -eq 1 ]; then set -e; fi
    if [ "$status" -eq 0 ]; then rm -f "$log"; return 0; fi
    if [ "$attempt" -ge "$max" ] || ! grep -Eqi '(response code|status code|HTTP/[0-9.]+|HTTP|returned HTTP response code:?) ?(429|50[234])|Gateway Time-?out|Bad Gateway|Service Unavailable|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|Read timed out|Connection reset|Could not (GET|HEAD|download)' "$log"; then
      rm -f "$log"; return "$status"
    fi
    rm -f "$log"
    echo "::warning::Network error during the build (attempt ${attempt}/${max}). Retrying in $((attempt * 120)) s."
    sleep $((attempt * 120))
    attempt=$((attempt + 1))
  done
}
