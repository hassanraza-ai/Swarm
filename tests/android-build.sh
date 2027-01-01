#!/usr/bin/env bash
set -euo pipefail
helper="$(cd "$(dirname "$0")"/.. && pwd)/scripts/android-build.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
export PATH="$scratch:$PATH"
cat > sleep <<'STUB'
#!/usr/bin/env bash
echo "$1" >> waited
STUB
chmod +x sleep
cat > gradlew <<'STUB'
set -eu
[[ "$*" == "--no-daemon assembleDebug" ]] || exit 99
echo run >> attempts
case "$CASE" in
  success) exit 0 ;;
  failure) echo 'Compilation failed' >&2; exit 7 ;;
  temporary) if [[ -e waited ]]; then exit 0; fi ;;
esac
echo 'Could not GET dependency. Received status code 429 from server: Too Many Requests' >&2
exit 8
STUB
check_build() {
  rm -f attempts waited
  local status=0
  CASE="$1" bash "$helper" || status=$?
  [[ $status == "$2" && $(wc -l < attempts) == "$3" ]]
  if [[ $3 == 2 ]]; then
    [[ $(cat waited) == 60 ]]
  else
    [[ ! -e waited ]]
  fi
}
check_build success 0 1
check_build failure 7 1
check_build temporary 0 2
check_build persistent 8 2
echo 'Gradle retry checks passed'
