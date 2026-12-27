#!/bin/bash

# The mouse, end to end: real press, move and release events aimed at the
# board in an offscreen shell, checked against the game they should produce.
# The default first puzzle (h9x9-medium-1) is the board: island 0 has a span
# to the east (0) and to the south (1).

set -uo pipefail
cd "$(dirname "$0")/.."

got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([Array.from(game.session.state.bridges).join(""), Array.from(game.session.state.blocks).join(""), game.session.undo.length, game.cursor, game.chart.hoverSpan, game.noteKey])' \
  --do '
    var p = hand.span(0); hand.click(p.x, p.y);
    p = hand.span(3); hand.click(p.x, p.y); hand.click(p.x, p.y);
    p = hand.span(5); hand.rightClick(p.x, p.y);
    var a = hand.island(0);
    hand.drag(a.x, a.y, a.x + 10, a.y + 80);
    hand.drag(a.x, a.y, a.x + 60, a.y + 5);
    hand.drag(a.x, a.y, a.x + 60, a.y);
    hand.drag(a.x, a.y, a.x + 60, a.y + 70); hand.drag(a.x, a.y, a.x + 3, a.y - 2);
    hand.click(5, 5);
    var c = hand.island(6); hand.click(c.x + 4, c.y + 4);
    hand.move(hand.span(8).x, hand.span(8).y)' 2>&1)

# One click on span 0; two on span 3; a block on 5; a drag south lays span 1;
# two drags east take span 0 to two and round to none; a diagonal drag goes
# the way it went further (south: span 1 to two); a drag that comes back, and
# a click on water no span owns, do nothing; a click on an island moves the
# cursor there; the pointer ends over span 8.
want='value: ["020200000000000000","000001000000000000",8,6,8,""]'
failures=0
if grep -qF "$want" <<<"$got"; then
  echo "ok    clicks, a right click, drags and hover reach the game"
else
  echo "FAIL  the pointer: wanted $want"
  echo "$got" | sed 's/^/      /'
  failures=1
fi

# Real key events, through the window's focus rather than handleKey(): the
# first arrow puts the cursor on the middle island (8), shift+arrow lays a
# bridge from it, x then an arrow blocks, z takes that back, ? opens the keys
# and any key closes them, n opens the sheet and escape closes it.
got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([game.cursor, game.session.undo.length, game.session.redo.length, game.armed, game.sheet, game.hintStage, Array.from(game.session.state.bridges).reduce(function(a, b) { return a + b }, 0)])' \
  --do '
    hand.key(Qt.Key_Down); hand.key(Qt.Key_Right, Qt.ShiftModifier);
    hand.key(Qt.Key_X); hand.key(Qt.Key_Left); hand.key(Qt.Key_Z);
    hand.key(Qt.Key_Question, Qt.ShiftModifier); hand.key(Qt.Key_A);
    hand.key(Qt.Key_N); hand.key(Qt.Key_Escape);
    hand.key(Qt.Key_H); hand.key(Qt.Key_H)' 2>&1)
want='value: [8,1,1,false,"",2,1]'
if grep -qF "$want" <<<"$got"; then
  echo "ok    real key presses reach the game through the window's focus"
else
  echo "FAIL  the keyboard: wanted $want"
  echo "$got" | sed 's/^/      /'
  failures=1
fi
exit $failures
