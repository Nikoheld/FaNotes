#!/bin/bash
# :core:test in parts, one Gradle run (and one `heavy` call, where there is one) per group, so that a long class does
# not hold back the others. For this machine only; GitHub runs :core:test as a whole.
#
#   ./core-test-groups.sh                      check the groups, then run every one
#   ./core-test-groups.sh check                only the check: is every test class in exactly one group?
#   ./core-test-groups.sh planner trash        only these groups
#   ./core-test-groups.sh rest -- --offline    anything after -- goes to Gradle
set -euo pipefail
cd "$(dirname "$0")"

# The long classes have a group of their own (a regular expression on the class name). "rest" is every other class of
# the packages listed here. A class of a new package is in no group and turns the check red: add the package.
long_names=(vanished planner trash)
long_classes=('ch\.fasrv\.fanotes\.sync\.Vanished[A-Za-z0-9_]*Test' 'ch\.fasrv\.fanotes\.sync\.PlannerTwoDeviceSyncTest' 'ch\.fasrv\.fanotes\.vault\.TrashRestoreFaultTest')
rest_packages='audit|commute|desk|famd|fanote|icons|ink|input|json|net|recognition|schulnetz|share|study|study\.crypto|sync|text|vault'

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
  for i in "${!long_names[@]}"; do [[ $class =~ ^(${long_classes[i]})$ ]] && found+=("${long_names[i]}"); done
  [[ ${#found[@]} == 0 && $class =~ ^ch\.fasrv\.fanotes\.($rest_packages)\.[A-Za-z0-9_]+$ ]] && found=(rest)
  if [[ ${#found[@]} == 1 ]]; then members[${found[0]}]+="$class "
  else echo "RED: $class is in ${#found[@]} groups ${found[*]}"; bad=1; fi
done <<< "$classes"
total=$(wc -l <<< "$classes")
sum=0 parts=
for group in "${long_names[@]}" rest; do
  count=$(wc -w <<< "${members[$group]:-}"); sum=$((sum + count)); parts+=" $group $count,"
  ((count)) || { echo "RED: group $group is empty"; bad=1; }
done
echo "groups:${parts%,}; together $sum of $total test classes"
((bad == 0 && sum == total)) || { echo "RED: the groups do not cover every class exactly once"; exit 1; }

groups=()
while (($#)); do [[ $1 == -- ]] && { shift; break; }; groups+=("$1"); shift; done
[[ ${groups[*]:-} == check ]] && exit 0
((${#groups[@]})) || groups=("${long_names[@]}" rest)
export FANOTES_CROSS_SYNC=${FANOTES_CROSS_SYNC:-required} # a sync test that cannot start fails instead of being skipped
failed=0
for group in "${groups[@]}"; do
  [[ -n ${members[$group]:-} ]] || { echo "no group named $group"; exit 2; }
  filters=(); for class in ${members[$group]}; do filters+=(--tests "$class"); done
  run=(./gradlew --no-daemon --build-cache :core:test --rerun "${filters[@]}" "$@")
  command -v heavy > /dev/null && run=(heavy --label "core test $group" "${run[@]}")
  rm -rf core/build/test-results/test # so that the count below is of this run
  "${run[@]}" || { echo "FAILED: group $group (exit $?)"; failed=1; }
  cat core/build/test-results/test/*.xml 2> /dev/null | awk -v group="$group" '/^<testsuite / {
    match($0, / tests="[0-9]+"/); t += substr($0, RSTART + 8, RLENGTH - 9); match($0, / skipped="[0-9]+"/); s += substr($0, RSTART + 10, RLENGTH - 11); c++ }
    END { printf "group %s: %d classes, %d tests, %d skipped\n", group, c, t, s }'
done
exit $failed
