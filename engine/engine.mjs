// Hashi: the rules and the player's state. SPEC.md §3 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock.
//
// A state is two typed arrays indexed by span id: how many bridges the player
// has drawn there (0, 1, 2), and whether they have blocked it ("no bridge
// here"). Every move returns a *new* state — the undo
// stack holds whole states, and a future branch is a snapshot — except a
// refused move, which returns the very same object so the UI can tell by
// identity that nothing happened.
//
// The win is the rules (`isSolved`), never "equals the stored solution": the
// generator proves the answer unique, but a player who finds a valid answer
// has won whether or not anybody proved anything.

/** Throw unless `s` is a span id on this board. */
function checkSpan(board, s) {
  if (!Number.isInteger(s) || s < 0 || s >= board.spans.length) {
    throw new Error(`no span ${s} on this board (0…${board.spans.length - 1})`);
  }
}

function copy(state) {
  return { bridges: Uint8Array.from(state.bridges), blocks: Uint8Array.from(state.blocks) };
}

/**
 * The empty board (SPEC §3).
 *
 * @param {object} board
 * @returns {{bridges: Uint8Array, blocks: Uint8Array}}
 */
export function newState(board) {
  const S = board.spans.length;
  return { bridges: new Uint8Array(S), blocks: new Uint8Array(S) };
}

/**
 * May a bridge go on span `s`? False when a span crossing it carries one.
 * A block on a crossing span is no obstacle: it is a note, not a bridge.
 */
export function canPlace(board, state, s) {
  checkSpan(board, s);
  for (const t of board.crossings[s]) if (state.bridges[t] > 0) return false;
  return true;
}

/**
 * Set span `s` to `k` bridges, clearing any block on it (SPEC §3). A bridge
 * that would cross another is refused: the same state object comes back.
 *
 * @returns {{bridges: Uint8Array, blocks: Uint8Array}}
 */
export function setBridge(board, state, s, k) {
  checkSpan(board, s);
  if (!Number.isInteger(k) || k < 0 || k > 2) throw new Error(`a bridge count is 0–2, got ${k}`);
  if (k > 0 && !canPlace(board, state, s)) return state;
  const next = copy(state);
  next.bridges[s] = k;
  next.blocks[s] = 0;
  return next;
}

/**
 * Turn the block on span `s` on or off (SPEC §3). On clears its bridges.
 *
 * @returns {{bridges: Uint8Array, blocks: Uint8Array}}
 */
export function setBlock(board, state, s, on) {
  checkSpan(board, s);
  const next = copy(state);
  next.blocks[s] = on ? 1 : 0;
  if (on) next.bridges[s] = 0;
  return next;
}

/** 0 → 1 → 2 → 0 on span `s`, refused like `setBridge` (SPEC §3). */
export function cycleBridge(board, state, s) {
  checkSpan(board, s);
  return setBridge(board, state, s, (state.bridges[s] + 1) % 3);
}

/** Flip the block on span `s` (SPEC §3). */
export function toggleBlock(board, state, s) {
  checkSpan(board, s);
  return setBlock(board, state, s, !state.blocks[s]);
}

/** Bridges touching island `i` (SPEC §3). */
export function islandSum(board, state, i) {
  let sum = 0;
  for (const s of board.islandSpans[i]) sum += state.bridges[s];
  return sum;
}

function sums(board, state) {
  const out = new Int32Array(board.islands.length);
  for (let s = 0; s < board.spans.length; s++) {
    const k = state.bridges[s];
    if (k === 0) continue;
    out[board.spans[s].a] += k;
    out[board.spans[s].b] += k;
  }
  return out;
}

/**
 * Islands joined by bridges, as a component label per island and the list of
 * components (each sorted ascending, components in order of their first id).
 */
function groups(board, state) {
  const I = board.islands.length;
  const label = new Int32Array(I).fill(-1);
  const out = [];
  const stack = [];
  for (let i = 0; i < I; i++) {
    if (label[i] >= 0) continue;
    const id = out.length;
    const members = [];
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const x = stack.pop();
      members.push(x);
      for (const s of board.islandSpans[x]) {
        if (state.bridges[s] === 0) continue;
        const sp = board.spans[s];
        const y = sp.a === x ? sp.b : sp.a;
        if (label[y] >= 0) continue;
        label[y] = id;
        stack.push(y);
      }
    }
    members.sort((p, q) => p - q);
    out.push(members);
  }
  return { label, list: out };
}

/**
 * Is this a solution (SPEC §1, §3)? Every island's sum equals its number, no
 * two bridged spans cross, and the islands are one connected group. Blocks
 * are ignored.
 */
export function isSolved(board, state) {
  const I = board.islands.length;
  if (I === 0) return false;
  const sum = sums(board, state);
  for (let i = 0; i < I; i++) if (sum[i] !== board.islands[i].n) return false;
  for (let s = 0; s < board.spans.length; s++) {
    if (state.bridges[s] > 2) return false;
    if (state.bridges[s] === 0) continue;
    for (const t of board.crossings[s]) if (state.bridges[t] > 0) return false;
  }
  return groups(board, state).list.length === 1;
}

/**
 * What to mark live (SPEC §3):
 *
 * - `over`: islands with more bridges than their number;
 * - `starved`: islands that can no longer reach their number — the sum so far
 *   plus everything their unblocked, uncrossed spans could still take, each
 *   capped at 2 bridges and at what the far island still needs, falls short;
 * - `sealed`: groups of islands joined by bridges, every one of them exactly
 *   full, that are not the whole board — they can never join the rest.
 *
 * @returns {{over:number[], starved:number[], sealed:number[][]}}
 */
export function errors(board, state) {
  const I = board.islands.length;
  const sum = sums(board, state);
  const over = [];
  const starved = [];
  for (let i = 0; i < I; i++) {
    const n = board.islands[i].n;
    if (sum[i] > n) {
      over.push(i);
      continue;
    }
    if (sum[i] === n) continue;
    let room = 0;
    for (const s of board.islandSpans[i]) {
      if (state.blocks[s] || !canPlace(board, state, s)) continue;
      const sp = board.spans[s];
      const j = sp.a === i ? sp.b : sp.a;
      const farNeeds = Math.max(0, board.islands[j].n - sum[j]);
      room += Math.min(2 - state.bridges[s], farNeeds);
    }
    if (sum[i] + room < n) starved.push(i);
  }

  const sealed = [];
  const { list } = groups(board, state);
  if (list.length > 1) {
    for (const members of list) {
      if (members.length < 2) continue; // a lone island has no bridges, so is not full
      if (members.every((i) => sum[i] === board.islands[i].n)) sealed.push(members);
    }
  }
  return { over, starved, sealed };
}

// ---------------------------------------------------------------------------
// Branches — SPEC §3.1. A branch is a snapshot of the state taken when it was
// opened; a span is a *branch span* when its bridge count or its block differs
// from the snapshot's. Nothing is stored per span: the flags are read off the
// two states on every redraw, so undo, redo, keep and abandon need no
// bookkeeping of their own.
// ---------------------------------------------------------------------------

/**
 * Which spans belong to the open branch (SPEC §3.1).
 *
 * `spans[s]` is 1 where the bridge count or the block on `s` differs from the
 * snapshot's — up or down, on or off. A bridge rubbed out inside the branch is
 * flagged although nothing is drawn there: the absence is the mark. A span
 * that has wandered and come back to the snapshot's value is not. A null (or
 * missing) branch flags nothing. Reads its inputs and writes nothing; the
 * snapshot is compared by value, so an equal copy is as good as the object.
 *
 * @param {object} board
 * @param {{bridges: ArrayLike<number>, blocks: ArrayLike<number>}|null} branch the snapshot
 * @param {{bridges: Uint8Array, blocks: Uint8Array}} state the board now
 * @returns {{spans: Uint8Array}} one flag per span
 */
export function branchMarks(board, branch, state) {
  const S = board.spans.length;
  const spans = new Uint8Array(S);
  if (!branch) return { spans };
  for (let s = 0; s < S; s++) {
    if (state.bridges[s] !== branch.bridges[s] || state.blocks[s] !== branch.blocks[s]) spans[s] = 1;
  }
  return { spans };
}

/** How far along (SPEC §3): islands whose number is met exactly. */
export function progress(board, state) {
  const sum = sums(board, state);
  let met = 0;
  for (let i = 0; i < board.islands.length; i++) if (sum[i] === board.islands[i].n) met++;
  return { islandsMet: met, islandsTotal: board.islands.length };
}
