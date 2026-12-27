// A game in progress and everything that can happen to it, with no QML in
// sight: Node runs this file in tests/ exactly as the shell does.
//
// A session is one plain object,
//
//   { puzzle, state, branch, undo, redo, solved, last }
//
// where `state` is the engine's state (two Uint8Arrays, one entry per span),
// `branch` is null or the state the board was in when a what-if was opened,
// `undo` / `redo` are stacks of { state, branch }, and `last` is the span the
// newest move touched (-1 for none), which is where the win spreads from.
// Nothing here mutates a session: every function returns a new one, or null
// when there is nothing to do, so the caller can tell a move from a refusal.
//
// Written for Qt's JavaScript engine as much as for Node: no object spread
// (a syntax error there) and no weak collections (a crash there).

import { makeBoard } from "../engine/board.mjs"
import { newState, setBridge, setBlock, isSolved } from "../engine/engine.mjs"
import { tryParseId, PLAYABLE } from "../engine/ids.mjs"

// A long game's undo stack is written to disk on every move; past this the
// oldest steps are let go.
export const UNDO_MAX = 2000

function withChanges(session, changes) {
  return Object.assign({}, session, changes)
}

function entry(state, branch) {
  return { state: state, branch: branch || null }
}

function pushed(stack, state, branch) {
  const out = stack.length >= UNDO_MAX ? stack.slice(stack.length - UNDO_MAX + 1) : stack.slice()
  out.push(entry(state, branch))
  return out
}

export function boardOf(puzzle) {
  return makeBoard(puzzle.grid, puzzle.islands)
}

export function newSession(puzzle, board) {
  return { puzzle: puzzle, state: newState(board), branch: null, undo: [], redo: [], solved: false, last: -1 }
}

export function isBlank(state) {
  for (let s = 0; s < state.bridges.length; s++) {
    if (state.bridges[s] !== 0 || state.blocks[s] !== 0) return false
  }
  return true
}

// The states of the undo stack, oldest first: what hint.mjs dates a mark by.
export function historyOf(session) {
  return session.undo.map((e) => e.state)
}

// ------------------------------------------------------------------- moves

// The board after a move that produced `next`, touching span `s`. A win
// inside a branch keeps the branch: the answer is the answer.
export function moved(session, board, next, s) {
  if (next === session.state) return null
  const solved = isSolved(board, next)
  return withChanges(session, {
    state: next,
    branch: solved ? null : session.branch,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    solved: solved,
    last: s === undefined ? -1 : s,
  })
}

export function undo(session) {
  if (!session.undo.length) return null
  const stack = session.undo.slice()
  const top = stack.pop()
  return withChanges(session, {
    state: top.state,
    branch: top.branch,
    undo: stack,
    redo: session.redo.concat([entry(session.state, session.branch)]),
    solved: false,
    last: -1,
  })
}

export function redo(session, board) {
  if (!session.redo.length) return null
  const stack = session.redo.slice()
  const top = stack.pop()
  return withChanges(session, {
    state: top.state,
    branch: top.branch,
    undo: session.undo.concat([entry(session.state, session.branch)]),
    redo: stack,
    solved: isSolved(board, top.state),
    last: -1,
  })
}

// A blank board with the whole current one as a single undo step, which is
// why starting over asks no confirmation.
export function startOver(session, board) {
  if (isBlank(session.state)) return null
  return withChanges(session, {
    state: newState(board),
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    solved: false,
    last: -1,
  })
}

// ------------------------------------------------------------- the branch
//
// One snapshot and no second kind of mark. Opening, keeping and abandoning
// are one undo step each, and the snapshot rides on the undo entries, so
// Undo after Abandon brings the branch back open.

export function openBranch(session) {
  if (session.branch || session.solved) return null
  return withChanges(session, {
    branch: session.state,
    undo: pushed(session.undo, session.state, null),
    redo: [],
  })
}

export function keepBranch(session) {
  if (!session.branch) return null
  return withChanges(session, {
    branch: null,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
  })
}

export function abandonBranch(session) {
  if (!session.branch) return null
  return withChanges(session, {
    state: session.branch,
    branch: null,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    last: -1,
  })
}

// ------------------------------------------------------------------ hints

// A hint is three presses: where to look, why, and then the move itself.
// A mistake stops at the second, because Hint never fixes one.
export function nextHintStage(stage, hint) {
  if (stage === 1) return 2
  if (stage === 2) return hint && hint.kind === "mistake" ? 2 : 3
  return 1
}

// The state with a hint's marks placed as one move. A bridge the engine
// refuses is left out, never forced. Returns the same state when nothing
// changed.
export function applyHint(board, state, hint) {
  let next = state
  let last = -1
  for (const mark of hint.marks) {
    const s = mark.s
    if (next.bridges[s] !== mark.bridges || (next.blocks[s] && !mark.block)) {
      const after = setBridge(board, next, s, mark.bridges)
      if (after === next && mark.bridges > 0) continue
      next = after
      last = s
    }
    if (mark.block && !next.blocks[s]) {
      next = setBlock(board, next, s, true)
      if (last < 0) last = s
    }
  }
  return { state: next, last: last }
}

// How many undos take the board back to just before a mistake went down, or
// 0 when no rewind is offered: not for the last move (Undo is right there),
// not for a branch (Abandon is), and not for a mark older than the stack.
export function rewindSteps(hint, undoLength) {
  if (!hint || hint.kind !== "mistake" || hint.scope === "branch") return 0
  if (!(hint.movesAgo >= 1)) return 0
  const k = hint.movesAgo + 1
  return k <= undoLength ? k : 0
}

export function rewind(session, k) {
  if (!(k >= 1) || k > session.undo.length) return null
  let out = session
  for (let i = 0; i < k; i++) out = undo(out)
  return out
}

// -------------------------------------------------------- to disk and back
//
// A state is two digits per span, written as digit strings so a long undo
// stack stays small. What comes back from disk is checked before it is
// believed: the file is the user's, but anything could have written it.

function digits(array) {
  let out = ""
  for (let i = 0; i < array.length; i++) out += array[i]
  return out
}

function fromDigits(text, length, max) {
  if (typeof text !== "string" || text.length !== length) return null
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const v = text.charCodeAt(i) - 48
    if (!(v >= 0 && v <= max)) return null
    out[i] = v
  }
  return out
}

function packState(state) {
  return { bridges: digits(state.bridges), blocks: digits(state.blocks) }
}

function unpackState(saved, spans) {
  if (!saved) return null
  const bridges = fromDigits(saved.bridges, spans, 2)
  const blocks = fromDigits(saved.blocks, spans, 1)
  if (!bridges || !blocks) return null
  for (let s = 0; s < spans; s++) if (blocks[s] && bridges[s]) return null
  return { bridges: bridges, blocks: blocks }
}

function packEntry(e) {
  return { state: packState(e.state), branch: e.branch ? packState(e.branch) : null }
}

function unpackStack(saved, spans) {
  if (!Array.isArray(saved)) return []
  const out = []
  for (const item of saved.slice(-UNDO_MAX)) {
    const state = unpackState(item && item.state, spans)
    if (!state) return []
    const branch = item.branch ? unpackState(item.branch, spans) : null
    if (item.branch && !branch) return []
    out.push(entry(state, branch))
  }
  return out
}

// A puzzle as plain JSON: what a worker sends back and what goes to disk.
export function packPuzzle(puzzle) {
  return {
    grid: { rows: puzzle.grid.rows, cols: puzzle.grid.cols },
    islands: puzzle.islands.map((p) => ({ r: p.r, c: p.c, n: p.n })),
    solution: digits(puzzle.solution),
    id: puzzle.id,
    seed: puzzle.seed,
    difficulty: puzzle.difficulty,
    gradedAs: puzzle.gradedAs,
  }
}

// The puzzle and its board, or null if the data is not a puzzle whose stored
// answer solves it. makeBoard throws on anything that is not a legal layout.
export function unpackPuzzle(saved) {
  try {
    if (!saved || !saved.grid || !Array.isArray(saved.islands)) return null
    const rows = saved.grid.rows
    const cols = saved.grid.cols
    if (!(Number.isInteger(rows) && Number.isInteger(cols))) return null
    if (rows < 3 || rows > 99 || cols < 3 || cols > 99) return null
    if (saved.islands.length < 2 || saved.islands.length > rows * cols) return null
    const islands = saved.islands.map((p) => ({ r: p.r, c: p.c, n: p.n }))
    const board = makeBoard({ rows: rows, cols: cols }, islands)
    const solution = fromDigits(saved.solution, board.spans.length, 2)
    if (!solution) return null
    if (!isSolved(board, { bridges: solution, blocks: new Uint8Array(board.spans.length) })) return null
    const parsed = tryParseId(String(saved.id || ""))
    if (!parsed) return null
    const puzzle = {
      grid: { rows: rows, cols: cols },
      islands: islands,
      solution: solution,
      id: String(saved.id),
      seed: parsed.seed,
      difficulty: parsed.difficulty,
      gradedAs: typeof saved.gradedAs === "string" ? saved.gradedAs : parsed.difficulty,
    }
    return { puzzle: puzzle, board: board }
  } catch (e) {
    return null
  }
}

export function packSession(session) {
  return {
    puzzle: packPuzzle(session.puzzle),
    state: packState(session.state),
    branch: session.branch ? packState(session.branch) : null,
    undo: session.undo.map(packEntry),
    redo: session.redo.map(packEntry),
  }
}

// { session, board }, or null. A damaged undo stack costs only the stack; a
// damaged board costs the progress but keeps the puzzle.
export function unpackSession(saved) {
  const got = unpackPuzzle(saved && saved.puzzle)
  if (!got) return null
  const spans = got.board.spans.length
  const session = newSession(got.puzzle, got.board)
  const state = unpackState(saved.state, spans)
  if (!state) return { session: session, board: got.board }
  session.state = state
  session.branch = saved.branch ? unpackState(saved.branch, spans) : null
  session.undo = unpackStack(saved.undo, spans)
  session.redo = unpackStack(saved.redo, spans)
  session.solved = isSolved(got.board, state)
  if (session.solved) session.branch = null
  return { session: session, board: got.board }
}

// ---------------------------------------------------------- saved puzzles
//
// Kept only when the player asks, as dealt (no bridges), newest first, until
// removed. An entry is { puzzle, savedAt }, the puzzle as packPuzzle() wrote
// it, so dealing one again needs no generating.

export const SAVED_MAX = 60

export function savedEntry(puzzle, now) {
  return { puzzle: packPuzzle(puzzle), savedAt: now }
}

export function isSaved(saved, id) {
  return saved.some((e) => e.puzzle.id === id)
}

export function withSaved(saved, item) {
  return [item].concat(withoutSaved(saved, item.puzzle.id)).slice(0, SAVED_MAX)
}

export function withoutSaved(saved, id) {
  return saved.filter((e) => e.puzzle.id !== id)
}

// The entries of a list read from disk that really are puzzles, each once.
export function unpackSaved(list) {
  const out = []
  if (!Array.isArray(list)) return out
  for (const item of list.slice(0, SAVED_MAX * 2)) {
    const got = unpackPuzzle(item && item.puzzle)
    if (!got || isSaved(out, got.puzzle.id)) continue
    const at = item.savedAt
    out.push({ puzzle: packPuzzle(got.puzzle), savedAt: Number.isFinite(at) && at > 0 ? at : 0 })
    if (out.length === SAVED_MAX) break
  }
  return out
}

// --------------------------------------------------------------- typed ids

// What a typed puzzle id asks for: { grid, difficulty, seed }, or { error }
// naming why not: "id.bad" for something that is not an id, "id.size" for a
// board this game does not play.
export function requestFromId(text) {
  const parsed = tryParseId(String(text || "").slice(0, 64))
  if (!parsed) return { error: "id.bad" }
  const rows = parsed.grid.rows
  const cols = parsed.grid.cols
  if (rows < PLAYABLE.min || rows > PLAYABLE.max || cols < PLAYABLE.min || cols > PLAYABLE.max) return { error: "id.size" }
  return { grid: { rows: rows, cols: cols }, difficulty: parsed.difficulty, seed: parsed.seed }
}

// --------------------------------------------------------------- the timer

// "0:07", "12:30", "1:02:03".
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const two = (n) => (n < 10 ? "0" : "") + n
  return h > 0 ? h + ":" + two(m) + ":" + two(s) : m + ":" + two(s)
}
