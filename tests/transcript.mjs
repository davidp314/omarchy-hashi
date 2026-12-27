// One long deterministic exercise of the engine and the plugin's logic, as
// lines of text. tests/run.sh runs it in Node and in Qt's JavaScript engine
// and compares the two: the engine was written for browsers, and this is the
// proof that the shell's engine plays the same game, move for move.

import { generate } from "../engine/generator.mjs"
import { hint, hintText } from "../engine/hint.mjs"
import { isSolved, cycleBridge, toggleBlock } from "../engine/engine.mjs"
import { grade, countSolutions } from "../engine/solver.mjs"
import * as Session from "../logic/session.mjs"
import * as View from "../logic/view.mjs"

export const CASES = [
  [5, 5, "easy", 1], [7, 7, "easy", 2], [7, 7, "medium", 3], [9, 9, "medium", 4],
  [7, 7, "hard", 5], [9, 9, "hard", 12], [11, 11, "hard", 6], [13, 13, "medium", 7],
  [16, 16, "hard", 2], [20, 20, "easy", 3], [20, 20, "hard", 1], [6, 14, "hard", 9],
]

function digits(array) {
  let out = ""
  for (let i = 0; i < array.length; i++) out += array[i]
  return out
}

function describe(h) {
  const anchor = h.anchor.island !== undefined ? "i" + h.anchor.island : "s" + h.anchor.span
  const marks = h.marks.map((m) => m.s + "=" + m.bridges + (m.block ? "x" : "")).join(",")
  return [h.kind, h.rule, h.tier, anchor, marks].join(" ")
}

function drawn(view) {
  return view.spans.map((s) => "" + s.ink + s.pencil + s.block + (s.first ? "f" : "")).join("")
    + "|" + view.islands.map((i) => (i.met ? "m" : i.over ? "o" : i.error ? "e" : ".") + (i.pencil ? "p" : "")).join("")
}

export function transcript() {
  const lines = []
  for (const c of CASES) {
    const puzzle = generate({ grid: { rows: c[0], cols: c[1] }, difficulty: c[2], seed: c[3] })
    const board = Session.boardOf(puzzle)
    lines.push("puzzle " + puzzle.id + " as " + puzzle.gradedAs + " islands " + puzzle.islands.length
      + " spans " + board.spans.length + " answer " + digits(puzzle.solution)
      + " grade " + grade(board) + " count " + countSolutions(board, 3))

    // Through a worker's message and the state file, and back.
    const revived = Session.unpackPuzzle(JSON.parse(JSON.stringify(Session.packPuzzle(puzzle))))
    lines.push("  revived " + (revived !== null && digits(revived.puzzle.solution) === digits(puzzle.solution)))

    let session = Session.newSession(puzzle, board)
    let presses = 0
    while (!session.solved && presses < 2000) {
      const h = hint(board, puzzle, session.state, Session.historyOf(session), { branch: session.branch })
      if (!h) break
      presses++
      lines.push("  " + describe(h) + " :: " + hintText(h, board))
      const placed = Session.applyHint(board, session.state, h)
      const next = Session.moved(session, board, placed.state, placed.last)
      if (!next) { lines.push("  STUCK"); break }
      session = next

      if (presses === 2) session = Session.openBranch(session) || session
      if (presses === 5) {
        lines.push("  branch " + drawn(View.derive(board, session)))
        session = Session.keepBranch(session) || session
      }
      if (presses === 6) {
        // A wrong move, noticed, and taken back.
        let wrong = -1
        for (let s = 0; s < board.spans.length && wrong < 0; s++) {
          if (puzzle.solution[s] === 0 && session.state.bridges[s] === 0 && !session.state.blocks[s]) {
            const tried = cycleBridge(board, session.state, s)
            if (tried !== session.state) wrong = s
          }
        }
        if (wrong >= 0) {
          const bad = Session.moved(session, board, cycleBridge(board, session.state, wrong), wrong)
          const m = hint(board, puzzle, bad.state, Session.historyOf(bad), { branch: bad.branch })
          lines.push("  mistake " + describe(m) + " rewind " + Session.rewindSteps(m, bad.undo.length))
          const back = Session.undo(bad)
          lines.push("  undone " + (digits(back.state.bridges) === digits(session.state.bridges)))
          const again = Session.redo(back, board)
          lines.push("  redone " + (digits(again.state.bridges) === digits(bad.state.bridges)))
          const blocked = Session.moved(session, board, toggleBlock(board, session.state, wrong), wrong)
          lines.push("  blocked " + drawn(View.derive(board, blocked)))
        }
      }
      if (presses % 7 === 0) {
        const packed = JSON.parse(JSON.stringify(Session.packSession(session)))
        const back = Session.unpackSession(packed)
        lines.push("  saved " + (back !== null && digits(back.session.state.bridges) === digits(session.state.bridges)
          && back.session.undo.length === session.undo.length))
      }
    }
    lines.push("  solved " + isSolved(board, session.state) + " in " + presses + " presses, "
      + session.undo.length + " steps, view " + drawn(View.derive(board, session)))

    // Every span's own midpoint belongs to it, and every island to itself.
    let hits = 0
    for (let s = 0; s < board.spans.length; s++) {
      const mid = View.blockPoint(board, s)
      if (View.spanAt(board, null, mid.x, mid.y) === s) hits++
    }
    let own = 0
    for (let i = 0; i < board.islands.length; i++) {
      if (View.islandAt(board, board.islands[i].x + 3, board.islands[i].y - 3, 34) === i) own++
    }
    const sea = View.seaPatches(board, puzzle.id, View.spanMid(board, 0))
    lines.push("  hits " + hits + "/" + board.spans.length + " islands " + own + "/" + board.islands.length
      + " sea " + sea.length + " " + Math.round(sea[sea.length - 1].x * 1000) + " centre " + View.centreIsland(board))
  }
  return lines
}
