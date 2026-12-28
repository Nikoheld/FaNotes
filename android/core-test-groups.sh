#!/bin/bash
# :core:test in groups, one Gradle run (and one `heavy` call, where there is one) per group, so that the long classes do
# not hold back the others. This is the only list: on GitHub every group is a job of its own (android-app.yml).
#
#   ./core-test-groups.sh                      check the groups, then run every one
#   ./core-test-groups.sh check                only the check: is every test class in exactly one group?
#   ./core-test-groups.sh lists vault          only these groups
#   ./core-test-groups.sh rest -- --offline    anything after -- goes to Gradle
#   ./core-test-groups.sh verify <folder>      did every class run in exactly one of <folder>/<any name>/*.xml?
set -euo pipefail
from=$PWD
cd "$(dirname "$0")"

# Seconds on GitHub, 28 December 2026: lists 585-735, sync 420-610, vault 390-490, rest 265-375. The vault classes wait
# for the disk and took more than twice as long on a slow one, so the longest of them is in "rest". A class of a new
# package is in no group and turns the check red: add the package to a group with room.
groups_all=(lists sync vault rest)
packages=('' 'sync' 'vault' 'audit|commute|desk|famd|fanote|icons|ink|input|json|net|recognition|schulnetz|share|study|study\.crypto|text')
# A long class that is not in the group of its package.
declare -A moved=([ch.fasrv.fanotes.sync.VanishedListsTest]=lists [ch.fasrv.fanotes.sync.KilledUploadTest]=vault
  [ch.fasrv.fanotes.vault.TrashRestoreFaultTest]=rest)

# Every class of the test sources that may hold tests: named ...Test, or declared in a file with tests.
# shellcheck disable=SC2016 # the $ belong to awk
classes=$(find core/src/test \( -name '*.kt' -o -name '*.java' \) -print0 | xargs -0 awk '
  function done_file(  i) { for (i = 1; i <= n; i++) if (tests || name[i] ~ /Tests?$/) print package "." name[i]
    if (tests && n == 0) print "unreadable:" file; n = 0; tests = 0; package = "" }
  FNR == 1 { if (file != "") done_file(); file = FILENAME }
  /^package / { package = $2; sub(/;$/, "", package) }
  /@(Test|TestFactory|ParameterizedTest|RepeatedTest|TestTemplate)([^A-Za-z0-9_]|$)/ { tests = 1 }
  match($0, /^((@[A-Za-z0-9_.]+(\([^)]*\))?|public|internal|open|final) +)*class +[A-Za-z0-9_]+/) {
    c = substr($0, RSTART, RLENGTH); sub(/.*class +/, "", c); name[++n] = c }
  END { done_file() }' | sort)

declare -A members
bad=0
while read -r class; do
  [[ $class == unreadable:* ]] && { echo "RED: no test class found in ${class#unreadable:}"; bad=1; continue; }
  found=()
  if [[ -n ${moved[$class]:-} ]]; then found=("${moved[$class]}"); unset "moved[$class]"
  else for i in "${!groups_all[@]}"; do [[ $class =~ ^ch\.fasrv\.fanotes\.(${packages[i]:--})\.[A-Za-z0-9_]+$ ]] && found+=("${groups_all[i]}"); done; fi
  if [[ ${#found[@]} == 1 ]]; then members[${found[0]}]+="$class "
  else echo "RED: $class is in ${#found[@]} groups ${found[*]}"; bad=1; fi
done <<< "$classes"
for class in "${!moved[@]}"; do echo "RED: $class is moved to a group, but there is no such class"; bad=1; done
total=$(wc -l <<< "$classes")
sum=0 parts=
for group in "${groups_all[@]}"; do
  count=$(wc -w <<< "${members[$group]:-}"); sum=$((sum + count)); parts+=" $group $count,"
  ((count)) || { echo "RED: group $group is empty"; bad=1; }
done
echo "groups:${parts%,}; together $sum of $total test classes"
((bad == 0 && sum == total)) || { echo "RED: the groups do not cover every class exactly once"; exit 1; }

# The classes with a report in the given files, one line each: a class that ran twice stands there twice.
ran() { sed -n 's/^<testsuite name="\([^"]*\)".*/\1/p' "$@" | sort; }
count_tests() { awk '/^<testsuite / {
  match($0, / tests="[0-9]+"/); t += substr($0, RSTART + 8, RLENGTH - 9); match($0, / skipped="[0-9]+"/); s += substr($0, RSTART + 10, RLENGTH - 11); c++ }
  END { printf "%d classes, %d tests, %d skipped", c, t, s }' "$@"; }

if [[ ${1:-} == verify ]]; then
  cd "$from"
  shopt -s nullglob
  reports=("${2:?verify needs a folder}"/*/*.xml)
  ((${#reports[@]})) || { echo "RED: no reports in $2"; exit 1; }
  for part in "$2"/*/; do parts=("$part"*.xml); ((${#parts[@]})) && echo "$(basename "$part"): $(count_tests "${parts[@]}")"; done
  echo "together: $(count_tests "${reports[@]}")"
  difference=$(diff <(echo "$classes") <(ran "${reports[@]}")) || { echo "RED: did not run (<), or ran twice or unknown (>):"; echo "$difference"; exit 1; }
  exit 0
fi

groups=()
while (($#)); do [[ $1 == -- ]] && { shift; break; }; groups+=("$1"); shift; done
[[ ${groups[*]:-} == check ]] && exit 0
((${#groups[@]})) || groups=("${groups_all[@]}")
export FANOTES_CROSS_SYNC=${FANOTES_CROSS_SYNC:-required} # a sync test that cannot start fails instead of being skipped
failed=0
for group in "${groups[@]}"; do
  [[ -n ${members[$group]:-} ]] || { echo "no group named $group"; exit 2; }
  filters=(); for class in ${members[$group]}; do filters+=(--tests "$class"); done
  run=(./gradlew --no-daemon --build-cache :core:test --rerun "${filters[@]}" "$@")
  command -v heavy > /dev/null && run=(heavy --label "core test $group" "${run[@]}")
  rm -rf core/build/test-results/test # so that the count below is of this run
  "${run[@]}" || { echo "FAILED: group $group (exit $?)"; failed=1; }
  reports=(core/build/test-results/test/*.xml)
  [[ -e ${reports[0]} ]] || { echo "RED: group $group ran no test"; failed=1; continue; }
  echo "group $group: $(count_tests "${reports[@]}")"
  difference=$(diff <(tr ' ' '\n' <<< "${members[$group]}" | sed '/^$/d' | sort) <(ran "${reports[@]}")) || { echo "RED: group $group, did not run (<) or does not belong (>):"; echo "$difference"; failed=1; }
done
exit $failed
