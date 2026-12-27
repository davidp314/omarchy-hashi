#!/bin/bash

# The plugin's entry point, end to end, in a shell of its own: Panel.qml is
# opened offscreen with a throwaway state directory, played through the same
# IPC route a script would use, closed, and opened again to see that the game
# came back as it was left. The running omarchy-shell is not touched.

set -uo pipefail

plugin=$(cd "$(dirname "$0")/.." && pwd)
shell=${OMARCHY_PATH:-/usr/share/omarchy}/shell
work=$(mktemp -d)
trap 'pkill -f -- "quickshell -p $work/config" 2>/dev/null; rm -rf "$work"' EXIT
mkdir -p "$work/config" "$work/state"
for item in "$shell"/*; do
  [[ $(basename "$item") == "shell.qml" ]] || ln -s "$item" "$work/config/$(basename "$item")"
done
cat >"$work/config/shell.qml" <<QML
import QtQuick
import Quickshell

ShellRoot {
  Loader {
    source: "file://$plugin/Panel.qml"
    onLoaded: item.open("")
    onStatusChanged: if (status === Loader.Error) console.log("PANEL_ERROR")
  }
}
QML

failures=0
check() {
  if [[ $2 == $3 ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', wanted '$3'"; failures=$((failures + 1)); fi
}

start() {
  XDG_STATE_HOME=$work/state QT_QPA_PLATFORM=offscreen QT_QPA_PLATFORMTHEME= QT_STYLE_OVERRIDE= \
    quickshell -p "$work/config" --no-color >>"$work/log" 2>&1 </dev/null &
  for _ in {1..60}; do
    [[ $(call status 2>/dev/null) == h* ]] && return 0
    sleep 0.25
  done
  return 1
}

stop() {
  pkill -f -- "quickshell -p $work/config"
  for _ in {1..40}; do pgrep -f -- "quickshell -p $work/config" >/dev/null || return 0; sleep 0.1; done
}

call() { quickshell ipc -p "$work/config" call davidp.hashi "$@"; }

start || { echo "FAIL  the panel never dealt a puzzle"; grep -E "WARN|ERROR" "$work/log" | head -20; exit 1; }
check "a first run deals the default puzzle" "$(call status)" "h9x9-medium-1 0/17"

# Three hints (three presses each) are three moves.
after=$(call press "h h h h h h h h h")
check "hints make moves" "$([[ $after != "h9x9-medium-1 0/17" ]] && echo moved)" "moved"
check "a what-if opens" "$(call press "b" | grep -o 'what-if')" "what-if"
call press "Right Shift+Down" >/dev/null
before=$(call status)
sleep 1.2
check "the game is written a moment after a move" "$(jq -r '.current.puzzle.id' "$work/state/davidp.hashi/state.json" 2>/dev/null)" "h9x9-medium-1"
check "the what-if is in the file" "$(jq -r '.current.branch != null' "$work/state/davidp.hashi/state.json" 2>/dev/null)" "true"

stop
start || { echo "FAIL  the panel did not come back"; exit 1; }
check "the game comes back as it was left" "$(call status)" "$before"
check "undo still reaches back past the restart" "$(call press "z z z z z z z z z z" )" "h9x9-medium-1 0/17"

# A new puzzle of another size, by the keys the sheet answers to.
call press "n Left Down Return" >/dev/null
for _ in {1..40}; do [[ $(call status) == h7x7-hard-1* ]] && break; sleep 0.25; done
check "the sheet deals another size and difficulty" "$(call status | cut -d' ' -f1)" "h7x7-hard-1"
stop

# A damaged file is a first run, not a crash.
echo '{"v":1,"current":{"puzzle":{"grid":{"rows":9,"cols":9},"islands":"<img src=x>","solution":"01"}},"seeds":{"__proto__":5}}' >|"$work/state/davidp.hashi/state.json"
start || { echo "FAIL  a damaged state file stopped the panel"; exit 1; }
check "a damaged state file deals afresh" "$(call status | cut -d' ' -f2)" "0/17"
stop

problems=$(grep -E "WARN|ERROR" "$work/log" | grep -F "$plugin" | sed -E 's/^ *(WARN|ERROR)[^:]*: //' | sort -u)
if [[ -n $problems ]]; then echo "FAIL  QML warnings:"; echo "$problems"; failures=$((failures + 1)); else echo "ok    no QML warnings"; fi
exit $(( failures > 0 ))
