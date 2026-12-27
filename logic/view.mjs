// What the board draws and where a pointer lands, worked out from the engine's
// board and a session. Pure: Board.qml only places what this hands it, and
// Node runs the same file in tests/.
//
// Everything is in the board's world units: one lattice step is 100, with a
// margin of 60 all round (board.bounds). Board.qml scales that to the window.

import { islandSum, errors } from "../engine/engine.mjs"
import { branchFirst } from "../engine/hint.mjs"
import { mulberry32, hashSeed } from "../engine/rng.mjs"
import { historyOf } from "./session.mjs"

export const CELL = 100
export const MARGIN = 60
export const ISLAND_R = 30 // an island's ring
export const DOUBLE_GAP = 14 // between the two strokes of a double bridge
export const BLOCK_SHIFT = 50 // how far a block's X steps aside from a crossing
export const BLOCK_CLEAR = 30 // ...and how near a crossing line counts

// --------------------------------------------------------------- geometry

// The two ends of a span, stopping `inset` short of each island's centre so a
// bridge runs from ring to ring and never under a number.
export function spanEnds(board, s, inset) {
  const span = board.spans[s]
  const a = board.islands[span.a]
  const b = board.islands[span.b]
  const d = inset === undefined ? ISLAND_R : inset
  return span.dir === "h"
    ? { x1: a.x + d, y1: a.y, x2: b.x - d, y2: b.y }
    : { x1: a.x, y1: a.y + d, x2: b.x, y2: b.y - d }
}

export function spanMid(board, s) {
  const span = board.spans[s]
  const a = board.islands[span.a]
  const b = board.islands[span.b]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

// Where a block's X sits: the middle of its span, unless a crossing span's
// line runs through there, where a bridge would be drawn straight over it.
// Then it steps half a lattice step back along its own span.
export function blockPoint(board, s) {
  const span = board.spans[s]
  const mid = spanMid(board, s)
  for (const t of board.crossings[s]) {
    const other = board.islands[board.spans[t].a]
    const off = span.dir === "h" ? Math.abs(other.x - mid.x) : Math.abs(other.y - mid.y)
    if (off < BLOCK_CLEAR) {
      return span.dir === "h" ? { x: mid.x - BLOCK_SHIFT, y: mid.y } : { x: mid.x, y: mid.y - BLOCK_SHIFT }
    }
  }
  return mid
}

export function otherEnd(board, s, i) {
  const span = board.spans[s]
  return span.a === i ? span.b : span.a
}

// ------------------------------------------------------------ hit-testing

// Which span owns a point of open water, or -1. Every span owns the corridor
// between its islands, one lattice step wide. Where a horizontal and a
// vertical corridor overlap, a span carrying a bridge takes the point from an
// empty span crossing it (which could not take a bridge anyway); otherwise
// the span whose centre line is nearer wins, the lower id on a tie.
export function spanAt(board, state, x, y) {
  const half = CELL / 2
  const hits = []
  for (let s = 0; s < board.spans.length; s++) {
    const span = board.spans[s]
    const a = board.islands[span.a]
    const b = board.islands[span.b]
    let d
    if (span.dir === "h") {
      if (x < a.x || x > b.x) continue
      d = Math.abs(y - a.y)
    } else {
      if (y < a.y || y > b.y) continue
      d = Math.abs(x - a.x)
    }
    if (d > half) continue
    hits.push({ s: s, d: d })
  }
  let best = -1
  let bestD = Infinity
  for (const hit of hits) {
    const s = hit.s
    const empty = !state || (state.bridges[s] === 0 && state.blocks[s] === 0)
    if (empty && state) {
      let crossed = false
      for (const other of hits) {
        if (state.bridges[other.s] > 0 && board.crossings[s].indexOf(other.s) !== -1) crossed = true
      }
      if (crossed) continue
    }
    if (hit.d < bestD - 1e-9) {
      bestD = hit.d
      best = s
    }
  }
  return best
}

// The island whose disc of `radius` holds the point, nearest first, or -1.
export function islandAt(board, x, y, radius) {
  let best = -1
  let bestD = radius * radius
  for (let i = 0; i < board.islands.length; i++) {
    const p = board.islands[i]
    const d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y)
    if (d <= bestD) {
      bestD = d
      best = i
    }
  }
  return best
}

// A drag's direction, locked to the nearer axis, as an index into
// board.islandDirs[i]: 0 north, 1 east, 2 south, 3 west.
export function dragDir(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 1 : 3
  return dy >= 0 ? 2 : 0
}

// The islands that face island `i`, for "show neighbours": one entry a span,
// { span, island, open }. `open` is whether another bridge could still go
// there: not when the span is blocked or already double, when a bridge cuts
// the line of sight, or when the island at either end has its number.
export function neighbours(board, state, i) {
  const out = []
  const full = (k) => islandSum(board, state, k) >= board.islands[k].n
  for (const s of board.islandSpans[i]) {
    const other = otherEnd(board, s, i)
    let open = state.blocks[s] === 0 && state.bridges[s] < 2
    if (open) for (const t of board.crossings[s]) if (state.bridges[t] > 0) open = false
    if (open && (full(i) || full(other))) open = false
    out.push({ span: s, island: other, open: open })
  }
  return out
}

// The island the keyboard cursor starts on: the one nearest the middle.
export function centreIsland(board) {
  return islandAt(board, board.bounds.w / 2, board.bounds.h / 2, board.bounds.w + board.bounds.h)
}

// --------------------------------------------------------- what is drawn

// Everything about the current position the board draws, as plain arrays the
// delegates index by island or span id:
//
//   islands[i]  { sum, met, over, error, pencil }
//     met     the island has exactly its number
//     over    it has more: always wrong, always shown
//     error   it can no longer be finished, or it is in a group that is full
//             and closed off from the rest
//     pencil  it is met only because of bridges laid inside the branch
//   spans[s]    { ink, pencil, block, first }
//     ink     bridges in ordinary ink (0-2)
//     pencil  bridges laid inside the branch (0-2), drawn dashed
//     block   0 none, 1 a block, 2 a block made inside the branch
//     first   the branch's oldest move, which gets the bookmark band
//   covered[r * cols + c]  1 where a bridge runs over a lattice point, whose
//             dot is put away so a double has no speck between its strokes
//   met, total  islands that have their number, and how many there are
export function derive(board, session) {
  const state = session.state
  const branch = session.branch
  const S = board.spans.length
  const I = board.islands.length
  const spans = []
  const settled = new Uint8Array(S)
  const covered = new Uint8Array(board.spec.rows * board.spec.cols)
  for (let s = 0; s < S; s++) {
    const now = state.bridges[s]
    if (now > 0) for (const cell of board.spans[s].cells) covered[cell[0] * board.spec.cols + cell[1]] = 1
    const before = branch ? branch.bridges[s] : now
    settled[s] = Math.min(before, now)
    let block = 0
    if (state.blocks[s] === 1 && now === 0) block = branch && branch.blocks[s] !== 1 ? 2 : 1
    spans.push({ ink: settled[s], pencil: Math.max(0, now - before), block: block, first: false })
  }
  if (branch) {
    const first = branchFirst(board, branch, state, historyOf(session)).spans
    for (const s of first) spans[s].first = true
  }

  const found = errors(board, state)
  const wrong = new Uint8Array(I)
  for (const i of found.starved) wrong[i] = 1
  for (const group of found.sealed) for (const i of group) wrong[i] = 1

  const settledState = { bridges: settled, blocks: state.blocks }
  const islands = []
  let met = 0
  for (let i = 0; i < I; i++) {
    const n = board.islands[i].n
    const sum = islandSum(board, state, i)
    const isMet = sum === n
    if (isMet) met++
    islands.push({
      sum: sum,
      met: isMet,
      over: sum > n,
      error: wrong[i] === 1,
      pencil: isMet && branch !== null && islandSum(board, settledState, i) < n,
    })
  }
  return { islands: islands, spans: spans, covered: covered, met: met, total: I }
}

// The sea that washes in on a win: one soft patch round every lattice point
// and a smaller one between every four, each nudged off the lattice by a
// seeded amount so it does not read as a waffle. `delay` (0-1) is how far the
// patch is from where the last bridge went down, so the water spreads from
// there. Seeded by the puzzle's id: a page is painted the same way each time.
export function seaPatches(board, id, origin) {
  const rows = board.spec.rows
  const cols = board.spec.cols
  const rnd = mulberry32(hashSeed("sea:" + id))
  const big = CELL * 0.8
  const small = CELL * 0.52
  const drift = CELL * 0.12
  const out = []
  let far = 1
  function add(x, y, r, tone) {
    const d = Math.sqrt((x - origin.x) * (x - origin.x) + (y - origin.y) * (y - origin.y))
    if (d > far) far = d
    out.push({ x: x, y: y, r: r, tone: tone, delay: d })
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const jx = (rnd() * 2 - 1) * drift
      const jy = (rnd() * 2 - 1) * drift
      add(MARGIN + j * CELL + jx, MARGIN + i * CELL + jy, big * (0.9 + rnd() * 0.2), (i * 3 + j * 5) % 3)
    }
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      add(MARGIN + (j + 0.5) * CELL, MARGIN + (i + 0.5) * CELL, small * (0.9 + rnd() * 0.2), (i + j * 2 + 1) % 3)
    }
  }
  for (const patch of out) patch.delay = patch.delay / far
  return out
}
