# Hashi

Hashiwokakero (Bridges) for the [Omarchy](https://omarchy.org) shell. Join the
numbered islands with bridges so that every island carries as many as its
number, no bridge crosses another, at most two run between a pair, and every
island can be reached from every other.

![Hashi, part-way through an 11 × 11](preview.png)

- Any of seven sizes from 5 × 5 to 20 × 20, in three difficulties.
- Every puzzle is generated on the spot and proven to have exactly one answer.
  A puzzle is its size, difficulty and number: "9 × 9 · Hard · no. 12" is the
  same puzzle on every machine.
- **Hint** is three presses: where to look, then why, then the move itself as
  one ordinary undoable step. If the board already disagrees with the answer,
  Hint says so instead, and offers to go back to before the mistake.
- **Check** says whether everything so far is in the answer, and on a second
  press shows the oldest mark that is not.
- **What if** opens a second, dashed ink for trying something out. Keep the
  marks or abandon them; either is one undo step.
- Undo is unlimited and survives closing the window, as does the game.
- An ordinary window, not an overlay: Hyprland tiles, floats and closes it like
  any other, and the board fits whatever size it is given.
- Drawn entirely from the theme's colours, and playable without the mouse.

It runs no background process, makes no network request, and costs the shell
nothing while its window is closed.

## Install

Not published yet. From a checkout:

```
ln -s "$PWD" ~/.config/omarchy/plugins/davidp.hashi
omarchy-shell shell rescanPlugins
omarchy plugin enable davidp.hashi
```

Then open it from its bar icon, or bind a key to

```
omarchy-shell shell toggle davidp.hashi
```

Built and tested on Omarchy 4.6.1.

## Playing

| | |
|---|---|
| click open water between two islands | lay a bridge, then a second, then none |
| drag from an island | lay a bridge that way |
| right click | mark "no bridge here" (and again to clear it) |
| arrows | move from island to island |
| `shift` + arrow | lay a bridge that way |
| `x`, then an arrow | mark "no bridge" that way |
| `z` · `shift z` | undo · redo |
| `h` | hint |
| `c` | check |
| `b` · `shift b` | what-if: open, or keep · abandon |
| `r` | go back to before a mistake, when Hint or Check offers it |
| `n` | new puzzle |
| `?` | the keys |
| `esc` | close a sheet, dismiss a hint, put the cursor away |

An island fills in when it has its number, and gains a second ring, so the
board never says anything by colour alone. An island with too many bridges is
ringed in the theme's urgent colour at once; nothing else is marked wrong
until you ask.

The game is kept in `~/.local/state/davidp.hashi/state.json`.

### From a script

```
omarchy-shell davidp.hashi status                  # h9x9-hard-12 14/20
omarchy-shell davidp.hashi press "Right Shift+Down h h h"
```

`press` takes the same keys the window does, which is how the tests play.

## How it is built

```
manifest.json
Panel.qml        the window and the saved-game file; what the shell loads
BarWidget.qml    the bar icon
Game.qml         the game: keys, clicks, hints, sheets, everything on the page
ui/              Board (the chart), Stroke, DashRing, Palette, Label
logic/           session.mjs (moves, undo, what-if, disk format) and
                 view.mjs (what to draw, where a click lands); no QML
engine/          the puzzle engine: generator, solver, hints, and SPEC.md,
                 the contract its tests hold it to
i18n/en.json     every string the plugin shows
tools/           look.sh
tests/
```

The engine is plain JavaScript with no QML in it, so Node can run and test it.
It began in a Hashi web app and was written for browsers; two things had to
change for Qt's JavaScript engine, and both matter to anyone bringing
JavaScript into a shell plugin:

- Qt's engine cannot parse object spread (`{ ...a, ...b }`).
- A `WeakMap` in the solver crashed Qt 6.12 outright during generation. A
  crash inside a plugin is a crash of the whole shell (bar, notifications and
  lock screen), so a test keeps weak collections out for good.

Puzzles are generated in a `WorkerScript`, off the thread that draws the bar.

What is read back from the state file is validated before it is used (a
puzzle must be a legal layout whose stored answer solves it), every `Text` is
plain text, and no value from the file reaches a shell command.

The hint sentences come from the engine and are in English only; the rest of
the interface is translatable (`i18n/`), and falls back to English.

## Working on it

```
tests/run.sh
```

runs everything, none of it touching the running shell or the real saved game:

- `node --test`: the engine's own 228 tests against `engine/SPEC.md`, the
  tests of `logic/`, and the rules above;
- a long scripted game (twelve puzzles generated, solved by hints, branched,
  undone, saved and restored) run in Node and in Qt's JavaScript engine, the
  two transcripts compared line for line;
- `Panel.qml` opened in an offscreen shell of its own and played over IPC,
  closed and reopened, and handed a damaged state file;
- real mouse events on the board.

`tools/look.sh` renders the game offscreen to a PNG, in any theme and window
size, after any sequence of moves:

```
tools/look.sh --theme catppuccin-latte --size 1100x700 \
  --do 'game.pressHint(); game.pressHint()' --out /tmp/hashi.png
```

A working copy linked into the plugins directory (see Install) is not seen by
the shell's file watcher, which does not follow the link, so after an edit run
`omarchy-shell shell reloadPlugins`.

## Not yet

Custom rows × columns, typing a puzzle's id to replay it, a timer, sound, the
"show neighbours" aid and saved puzzles: all in the web app, none here yet.

## Licence

MIT.
