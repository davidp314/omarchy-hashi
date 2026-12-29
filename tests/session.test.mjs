// logic/session.mjs: the moves, the what-if, hints as moves, and what is
// believed when it comes back from disk.

import { test } from "node:test"
import assert from "node:assert/strict"
import { generate } from "../engine/generator.mjs"
import { cycleBridge, setBridge, toggleBlock } from "../engine/engine.mjs"
import { hint } from "../engine/hint.mjs"
import * as Session from "../logic/session.mjs"

function fresh(size = 7, difficulty = "medium", seed = 3) {
  const puzzle = generate({ grid: { rows: size, cols: size }, difficulty, seed })
  const board = Session.boardOf(puzzle)
  return { puzzle, board, session: Session.newSession(puzzle, board) }
}

const text = (a) => Array.from(a).join("")

// A span the answer leaves empty and that can take a bridge right now.
function wrongSpan(puzzle, board, state) {
  for (let s = 0; s < board.spans.length; s++) {
    if (puzzle.solution[s] === 0 && cycleBridge(board, state, s) !== state) return s
  }
  return -1
}

function solveByHints(puzzle, board, session) {
  let guard = 0
  while (!session.solved && guard++ < 500) {
    const h = hint(board, puzzle, session.state, Session.historyOf(session), { branch: session.branch })
    const placed = Session.applyHint(board, session.state, h)
    session = Session.moved(session, board, placed.state, placed.last)
  }
  return session
}

test("a move is one undo step and clears redo; a refusal is no move", () => {
  const { board, session } = fresh()
  const one = Session.moved(session, board, cycleBridge(board, session.state, 0), 0)
  assert.equal(one.undo.length, 1)
  assert.equal(one.last, 0)
  assert.equal(Session.moved(one, board, one.state, 0), null)
  const back = Session.undo(one)
  assert.equal(text(back.state.bridges), text(session.state.bridges))
  assert.equal(back.redo.length, 1)
  const again = Session.redo(back, board)
  assert.equal(text(again.state.bridges), text(one.state.bridges))
  assert.equal(Session.undo(session), null)
  assert.equal(Session.redo(session, board), null)
  const other = Session.moved(back, board, toggleBlock(board, back.state, 1), 1)
  assert.equal(other.redo.length, 0)
})

test("nothing mutates the session it was given", () => {
  const { board, session } = fresh()
  const frozen = JSON.stringify(Session.packSession(session))
  const one = Session.moved(session, board, cycleBridge(board, session.state, 0), 0)
  Session.openBranch(one)
  Session.startOver(one, board)
  Session.undo(one)
  assert.equal(JSON.stringify(Session.packSession(session)), frozen)
  assert.equal(one.undo.length, 1)
})

test("start over is one undo step, and nothing on a blank board", () => {
  const { board, session } = fresh()
  assert.equal(Session.startOver(session, board), null)
  let s = Session.moved(session, board, cycleBridge(board, session.state, 0), 0)
  s = Session.moved(s, board, toggleBlock(board, s.state, 2), 2)
  const cleared = Session.startOver(s, board)
  assert.ok(Session.isBlank(cleared.state))
  assert.equal(text(Session.undo(cleared).state.bridges), text(s.state.bridges))
})

test("a what-if: keep leaves the marks, abandon takes them back, undo reopens it", () => {
  const { board, session } = fresh()
  const base = Session.moved(session, board, cycleBridge(board, session.state, 0), 0)
  const open = Session.openBranch(base)
  assert.equal(Session.openBranch(open), null)
  const tried = Session.moved(open, board, cycleBridge(board, open.state, 3), 3)
  assert.equal(text(tried.branch.bridges), text(base.state.bridges))

  const kept = Session.keepBranch(tried)
  assert.equal(kept.branch, null)
  assert.equal(text(kept.state.bridges), text(tried.state.bridges))

  const dropped = Session.abandonBranch(tried)
  assert.equal(dropped.branch, null)
  assert.equal(text(dropped.state.bridges), text(base.state.bridges))
  const reopened = Session.undo(dropped)
  assert.notEqual(reopened.branch, null)
  assert.equal(text(reopened.state.bridges), text(tried.state.bridges))

  assert.equal(Session.keepBranch(base), null)
  assert.equal(Session.abandonBranch(base), null)
})

test("hints solve every puzzle, and a win inside a what-if keeps it", () => {
  for (const [size, difficulty, seed] of [[7, "easy", 1], [9, "medium", 2], [9, "hard", 12]]) {
    const { puzzle, board, session } = fresh(size, difficulty, seed)
    const done = solveByHints(puzzle, board, Session.openBranch(session))
    assert.ok(done.solved, `${puzzle.id} solved`)
    assert.equal(done.branch, null)
    assert.equal(Session.openBranch(done), null)
    assert.equal(Session.undo(done).solved, false)
  }
})

test("the hint's stages stop at two for a mistake, and rewind goes back to before it", () => {
  const { puzzle, board, session } = fresh(9, "medium", 4)
  const wrong = wrongSpan(puzzle, board, session.state)
  assert.ok(wrong >= 0)
  let s = Session.moved(session, board, cycleBridge(board, session.state, wrong), wrong)
  for (let i = 0; i < 2; i++) {
    const h = hint(board, puzzle, s.state, Session.historyOf(s), {})
    assert.equal(h.kind, "mistake")
    assert.equal(Session.nextHintStage(2, h), 2)
    // Not the hint's to fix: play two right moves on top by hand instead.
    let right = -1
    for (let k = 0; k < board.spans.length && right < 0; k++) {
      if (puzzle.solution[k] > s.state.bridges[k] && setBridge(board, s.state, k, puzzle.solution[k]) !== s.state) right = k
    }
    s = Session.moved(s, board, setBridge(board, s.state, right, puzzle.solution[right]), right)
  }
  const found = hint(board, puzzle, s.state, Session.historyOf(s), {})
  assert.equal(found.kind, "mistake")
  assert.equal(found.movesAgo, 2)
  const steps = Session.rewindSteps(found, s.undo.length)
  assert.equal(steps, 3)
  const back = Session.rewind(s, steps)
  assert.ok(Session.isBlank(back.state))
  assert.equal(back.redo.length, 3)
  assert.equal(Session.rewindSteps(found, 2), 0)
  assert.equal(Session.rewind(s, 99), null)
  assert.equal(Session.nextHintStage(1, found), 2)
  assert.equal(Session.nextHintStage(2, { kind: "rule" }), 3)
})

test("the undo stack is capped", () => {
  const { board, session } = fresh()
  let s = session
  for (let i = 0; i < Session.UNDO_MAX + 50; i++) s = Session.moved(s, board, toggleBlock(board, s.state, 0), 0)
  assert.equal(s.undo.length, Session.UNDO_MAX)
})

test("a session survives JSON and comes back equal", () => {
  const { puzzle, board, session } = fresh(9, "hard", 12)
  let s = Session.moved(session, board, cycleBridge(board, session.state, 0), 0)
  s = Session.openBranch(s)
  s = Session.moved(s, board, toggleBlock(board, s.state, 4), 4)
  s = Session.undo(s)
  const back = Session.unpackSession(JSON.parse(JSON.stringify(Session.packSession(s))))
  assert.equal(back.session.puzzle.id, puzzle.id)
  assert.equal(back.session.puzzle.seed, 12)
  assert.equal(text(back.session.puzzle.solution), text(puzzle.solution))
  assert.equal(text(back.session.state.bridges), text(s.state.bridges))
  assert.equal(text(back.session.branch.bridges), text(s.branch.bridges))
  assert.equal(back.session.undo.length, s.undo.length)
  assert.equal(back.session.redo.length, s.redo.length)
  assert.equal(back.board.spans.length, board.spans.length)
})

test("what is not a puzzle is not believed", () => {
  const { session } = fresh(7, "easy", 2)
  const good = () => JSON.parse(JSON.stringify(Session.packSession(session)))
  const bad = (change) => { const p = good(); change(p); return Session.unpackSession(p) }

  assert.equal(Session.unpackSession(null), null)
  assert.equal(Session.unpackSession("<img src=x>"), null)
  assert.equal(Session.unpackSession({}), null)
  assert.equal(bad((p) => { p.puzzle.islands = "<img src=x>" }), null)
  assert.equal(bad((p) => { p.puzzle.islands[0].n = 9 }), null)
  assert.equal(bad((p) => { p.puzzle.islands[0].r = -1 }), null)
  assert.equal(bad((p) => { p.puzzle.grid.rows = 1e9 }), null)
  assert.equal(bad((p) => { p.puzzle.grid.rows = 7.5 }), null)
  assert.equal(bad((p) => { p.puzzle.id = "<b>h7x7-easy-2</b>" }), null)
  // An answer that does not solve the islands it came with.
  assert.equal(bad((p) => { p.puzzle.solution = p.puzzle.solution.replace(/[12]/, "0") }), null)
  assert.equal(bad((p) => { p.puzzle.solution += "1" }), null)

  // A damaged position keeps the puzzle and loses only the progress.
  const blank = bad((p) => { p.state.bridges = "9".repeat(p.state.bridges.length) })
  assert.ok(Session.isBlank(blank.session.state))
  const short = bad((p) => { p.state.blocks = "1" })
  assert.ok(Session.isBlank(short.session.state))
  // A damaged undo stack costs only the stack.
  const noUndo = bad((p) => { p.undo = [{ state: { bridges: "x", blocks: "y" } }] })
  assert.equal(noUndo.session.undo.length, 0)
  const notArray = bad((p) => { p.undo = { length: 5 } })
  assert.equal(notArray.session.undo.length, 0)
})

test("saved puzzles: newest first, each once, removable, and checked when read back", () => {
  const a = fresh(7, "easy", 1).puzzle
  const b = fresh(7, "easy", 2).puzzle
  let saved = Session.withSaved([], Session.savedEntry(a, 1000))
  saved = Session.withSaved(saved, Session.savedEntry(b, 2000))
  assert.deepEqual(saved.map((e) => e.puzzle.id), [b.id, a.id])
  assert.ok(Session.isSaved(saved, a.id))
  saved = Session.withSaved(saved, Session.savedEntry(a, 3000))
  assert.deepEqual(saved.map((e) => e.puzzle.id), [a.id, b.id])
  assert.equal(saved[0].savedAt, 3000)
  assert.deepEqual(Session.withoutSaved(saved, a.id).map((e) => e.puzzle.id), [b.id])

  // A saved puzzle deals again exactly as it was.
  const back = Session.unpackPuzzle(JSON.parse(JSON.stringify(saved[0].puzzle)))
  assert.equal(text(back.puzzle.solution), text(a.solution))

  const dirty = JSON.parse(JSON.stringify(saved)).concat([
    { puzzle: { id: "<img src=x>" }, savedAt: 5 }, null, "x", saved[0], { puzzle: saved[1].puzzle, savedAt: "soon" },
  ])
  const clean = Session.unpackSaved(dirty)
  assert.deepEqual(clean.map((e) => e.puzzle.id), [a.id, b.id])
  assert.deepEqual(Session.unpackSaved("nope"), [])

  let many = []
  for (let i = 0; i < Session.SAVED_MAX + 5; i++) {
    const e = Session.savedEntry(a, i)
    e.puzzle.id = "h7x7-easy-" + (100 + i)
    many = Session.withSaved(many, e)
  }
  assert.equal(many.length, Session.SAVED_MAX)
})

test("a typed id is a request, or a reason", () => {
  assert.deepEqual(Session.requestFromId(" H9x9-Hard-12 "), { grid: { rows: 9, cols: 9 }, difficulty: "hard", seed: 12 })
  assert.deepEqual(Session.requestFromId("h6x14-easy-3"), { grid: { rows: 6, cols: 14 }, difficulty: "easy", seed: 3 })
  assert.equal(Session.requestFromId("h9x9-expert-1").difficulty, "expert")
  assert.deepEqual(Session.requestFromId("nine by nine"), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId(""), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId(null), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId("h4x9-easy-1"), { error: "id.size" })
  assert.deepEqual(Session.requestFromId("h9x21-easy-1"), { error: "id.size" })
  assert.deepEqual(Session.requestFromId("h9x9-hard-12" + "0".repeat(80)), { error: "id.bad" })
  // The request makes the very puzzle the id names.
  const r = Session.requestFromId("h7x7-medium-3")
  assert.equal(generate(r).id, "h7x7-medium-3")
})

test("the timer's text", () => {
  assert.equal(Session.formatElapsed(0), "0:00")
  assert.equal(Session.formatElapsed(7999), "0:07")
  assert.equal(Session.formatElapsed(750000), "12:30")
  assert.equal(Session.formatElapsed(3723000), "1:02:03")
  assert.equal(Session.formatElapsed(-5), "0:00")
  assert.equal(Session.formatElapsed(NaN), "0:00")
})

// The save file is read back only up to Panel.qml's stateLimit, so the
// fullest game there can be has to fit well inside it: the biggest board, a
// what-if open at every step, and as much history as is ever kept.
test("the fullest save there can be fits well inside the limit it is read back under", () => {
  const limit = 8000000
  const { puzzle, board, session: start } = fresh(20, "hard", 1)
  let session = start
  for (let i = 0; session.undo.length < Session.UNDO_MAX && i < Session.UNDO_MAX * 40; i++) {
    const s = i % board.spans.length
    const next = cycleBridge(board, session.state, s)
    if (next === session.state) continue
    session = Object.assign({}, session, {
      state: next, branch: session.state, solved: false, redo: [],
      undo: session.undo.concat([{ state: session.state, branch: session.state }]).slice(-Session.UNDO_MAX),
    })
  }
  assert.equal(session.undo.length, Session.UNDO_MAX)
  let back = session
  for (let i = 0; i < 700; i++) back = Session.undo(back)
  assert.ok(back.undo.length + back.redo.length <= Session.UNDO_MAX)
  const shelf = []
  for (let i = 0; i < Session.SAVED_MAX; i++) shelf.push(Session.savedEntry(puzzle, 1e12))
  for (const s of [session, back]) {
    const bytes = JSON.stringify({ v: 1, current: Session.packSession(s), saved: shelf }).length
    if (process.env.SHOW_SIZE) console.log("fullest save: " + bytes + " bytes")
    assert.ok(bytes < limit / 2, bytes + " bytes")
  }
  // And no board at all could pass it: a 20 x 20 grid has at most 760
  // places a bridge could go, each a digit in four strings a step.
  const spans = 2 * 20 * 19
  assert.ok(Session.UNDO_MAX * (4 * spans + 120) + 200000 < limit)
})
