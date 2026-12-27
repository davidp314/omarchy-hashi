// logic/view.mjs: where a pointer lands and what the board is told to draw.

import { test } from "node:test"
import assert from "node:assert/strict"
import { makeBoard } from "../engine/board.mjs"
import { newState, setBridge, setBlock } from "../engine/engine.mjs"
import { generate } from "../engine/generator.mjs"
import * as Session from "../logic/session.mjs"
import * as View from "../logic/view.mjs"

// A plus: a horizontal span and a vertical span crossing in the middle.
//
//       . A .
//       B . C
//       . D .
function plus() {
  const board = makeBoard({ rows: 5, cols: 5 }, [
    { r: 0, c: 2, n: 1 }, { r: 2, c: 0, n: 1 }, { r: 2, c: 4, n: 1 }, { r: 4, c: 2, n: 1 },
  ])
  const h = board.spans.findIndex((s) => s.dir === "h")
  const v = board.spans.findIndex((s) => s.dir === "v")
  return { board, h, v }
}

const at = (r, c) => ({ x: View.MARGIN + c * View.CELL, y: View.MARGIN + r * View.CELL })

test("the nearer centre line takes a point two corridors share", () => {
  const { board, h, v } = plus()
  const state = newState(board)
  const p = at(2, 2)
  assert.equal(View.spanAt(board, state, p.x - 30, p.y + 5), h)
  assert.equal(View.spanAt(board, state, p.x + 5, p.y - 30), v)
  assert.equal(View.spanAt(board, state, at(2, 1).x, at(2, 1).y + 49), h)
  assert.equal(View.spanAt(board, state, at(2, 1).x, at(2, 1).y + 51), -1)
  assert.equal(View.spanAt(board, state, 5, 5), -1)
})

test("a bridge takes the overlap from an empty span crossing it, but not from a block", () => {
  const { board, h, v } = plus()
  const p = at(2, 2)
  const bridged = setBridge(board, newState(board), h, 1)
  assert.equal(View.spanAt(board, bridged, p.x + 2, p.y - 40), h)
  // Outside the overlap the empty span still answers.
  assert.equal(View.spanAt(board, bridged, at(1, 2).x, at(1, 2).y - 20), v)
  const blocked = setBlock(board, newState(board), h, true)
  assert.equal(View.spanAt(board, blocked, p.x + 2, p.y - 40), v)
})

test("a block's X steps aside from a crossing line", () => {
  const { board, h, v } = plus()
  const mid = View.spanMid(board, h)
  assert.deepEqual(View.blockPoint(board, h), { x: mid.x - View.BLOCK_SHIFT, y: mid.y })
  const vm = View.spanMid(board, v)
  assert.deepEqual(View.blockPoint(board, v), { x: vm.x, y: vm.y - View.BLOCK_SHIFT })
  // Each still inside its own corridor, and its own span's to click.
  const state = newState(board)
  const hp = View.blockPoint(board, h)
  assert.equal(View.spanAt(board, state, hp.x, hp.y), h)
})

test("islands, drags and the cursor's start", () => {
  const { board } = plus()
  const b = board.islands[1]
  assert.equal(View.islandAt(board, b.x + 20, b.y - 20, 34), 1)
  assert.equal(View.islandAt(board, b.x + 40, b.y, 34), -1)
  assert.equal(View.dragDir(10, -3), 1)
  assert.equal(View.dragDir(-10, 3), 3)
  assert.equal(View.dragDir(2, -9), 0)
  assert.equal(View.dragDir(2, 9), 2)
  assert.ok(View.centreIsland(board) >= 0)
  const ends = View.spanEnds(board, 0)
  assert.ok(ends.x2 - ends.x1 >= 0 && ends.y2 - ends.y1 >= 0)
})

test("derive: met, over, covered dots, and the what-if's second ink", () => {
  const puzzle = generate({ grid: { rows: 7, cols: 7 }, difficulty: "easy", seed: 2 })
  const board = Session.boardOf(puzzle)
  let session = Session.newSession(puzzle, board)
  const double = puzzle.solution.findIndex((k) => k === 2)
  const single = puzzle.solution.findIndex((k) => k === 1)
  assert.ok(double >= 0 && single >= 0)

  session = Session.moved(session, board, setBridge(board, session.state, double, 1), double)
  let view = View.derive(board, session)
  assert.deepEqual(view.spans[double], { ink: 1, pencil: 0, block: 0, first: false })
  for (const cell of board.spans[double].cells) assert.equal(view.covered[cell[0] * 7 + cell[1]], 1)
  assert.equal(view.total, board.islands.length)

  session = Session.openBranch(session)
  session = Session.moved(session, board, setBridge(board, session.state, double, 2), double)
  session = Session.moved(session, board, setBlock(board, session.state, single, true), single)
  view = View.derive(board, session)
  assert.deepEqual(view.spans[double], { ink: 1, pencil: 1, block: 0, first: true })
  assert.deepEqual(view.spans[single], { ink: 0, pencil: 0, block: 2, first: false })

  // Three bridges on an island numbered below three is over, and never met.
  const small = board.islands.findIndex((p, i) => p.n === 1 && board.islandSpans[i].length > 0)
  if (small >= 0) {
    const s = board.islandSpans[small][0]
    const over = Session.newSession(puzzle, board)
    over.state = setBridge(board, over.state, s, 2)
    const seen = View.derive(board, over)
    assert.equal(seen.islands[small].over, true)
    assert.equal(seen.islands[small].met, false)
  }

  const solved = Session.newSession(puzzle, board)
  solved.state = { bridges: puzzle.solution, blocks: new Uint8Array(board.spans.length) }
  const done = View.derive(board, solved)
  assert.equal(done.met, done.total)
  assert.ok(done.islands.every((i) => i.met && !i.over && !i.error && !i.pencil))
})

test("an island met only by what-if bridges is pencilled", () => {
  const puzzle = generate({ grid: { rows: 7, cols: 7 }, difficulty: "easy", seed: 2 })
  const board = Session.boardOf(puzzle)
  let session = Session.openBranch(Session.newSession(puzzle, board))
  const one = board.islands.findIndex((p) => p.n === 1)
  const s = board.islandSpans[one].find((k) => puzzle.solution[k] === 1)
  session = Session.moved(session, board, setBridge(board, session.state, s, 1), s)
  assert.equal(View.derive(board, session).islands[one].pencil, true)
  assert.equal(View.derive(board, Session.keepBranch(session)).islands[one].pencil, false)
})

test("the sea is seeded, spreads from its origin, and covers the page", () => {
  const { board } = plus()
  const origin = { x: 60, y: 60 }
  const a = View.seaPatches(board, "h5x5-easy-1", origin)
  const b = View.seaPatches(board, "h5x5-easy-1", origin)
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, View.seaPatches(board, "h5x5-easy-2", origin))
  assert.equal(a.length, 25 + 16)
  assert.ok(a.every((p) => p.delay >= 0 && p.delay <= 1 && p.tone >= 0 && p.tone <= 2))
  assert.equal(Math.max(...a.map((p) => p.delay)), 1)
})

test("neighbours: every facing island, and whether another bridge could go", () => {
  const { board, h, v } = plus()
  const left = board.spans[h].a
  const top = board.spans[v].a
  const fresh = newState(board)
  assert.deepEqual(View.neighbours(board, fresh, left), [{ span: h, island: board.spans[h].b, open: true }])

  // A bridge across the line of sight closes it; so does a block.
  const cut = setBridge(board, fresh, v, 1)
  assert.equal(View.neighbours(board, cut, left)[0].open, false)
  assert.equal(View.neighbours(board, setBlock(board, fresh, h, true), left)[0].open, false)
  // These islands are 1s: one bridge fills both ends.
  assert.equal(View.neighbours(board, cut, top)[0].open, false)

  // A double is full, and a full far island closes the span from this side.
  const wide = makeBoard({ rows: 3, cols: 5 }, [
    { r: 0, c: 0, n: 3 }, { r: 0, c: 2, n: 2 }, { r: 0, c: 4, n: 1 }, { r: 2, c: 0, n: 1 },
  ])
  const ab = wide.islandDirs[0][1]
  const bc = wide.islandDirs[1][1]
  let s = setBridge(wide, newState(wide), ab, 1)
  assert.equal(View.neighbours(wide, s, 0).find((n) => n.span === ab).open, true)
  s = setBridge(wide, s, ab, 2)
  assert.equal(View.neighbours(wide, s, 0).find((n) => n.span === ab).open, false)
  // Island 1 now has its 2, so nothing more can reach it from island 2.
  assert.deepEqual(View.neighbours(wide, s, 2), [{ span: bc, island: 1, open: false }])
  assert.equal(View.neighbours(wide, s, 0).length, 2)
})
