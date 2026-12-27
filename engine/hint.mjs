// Hashi: the hint. SPEC.md §7 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Imports the
// engine and the solver, and nothing else.
//
// The thing to hold on to: **a hint is an argument, not an answer.** Every
// sentence claims something about the board in front of the player, and the
// module earns it before it says it: the counting rules by the same per-
// island arithmetic the solver's tier 1 does, seal and cut by asking the
// solver's own tier-2 code what fires (`isolationFirings`), the trial by
// actually running the refuting tier-2 trial rather than trusting the tier
// that found it. The one place it does not argue is the reveal, and there the
// sentence says so.
//
// Mistakes come first and everything else waits, because a deduction from a
// board with a wrong mark on it is a lie told confidently: the rules are all
// still valid, they are just reasoning from a premise that is not in the
// answer. `errors` cannot see a rule-abiding wrong guess; only
// `puzzle.solution` can, which is why this module is the only one that
// reads it.
//
// A branch (SPEC §3.1, §7.2a) adds one question to that and no new
// machinery: the hint still finds the oldest wrong mark, and then asks whether
// the branch caused it — wrong now, but not wrong in the snapshot. If so the
// hypothesis is at fault rather than the mark, because everything drawn since
// rests on it; if the mark is wrong in the snapshot too, it is an ordinary
// mistake that abandoning would not cure. That lives in `findMistake`.

import { isSolved, branchMarks } from './engine.mjs';
import { solve, boundsOf, isolationFirings } from './solver.mjs';

/** Which way a span leaves an island, as words: north, east, south, west. */
const DIR_WORDS = Object.freeze(['above', 'to the right', 'below', 'to the left']);

// ---------------------------------------------------------------------------
// The entry points
// ---------------------------------------------------------------------------

function checkPuzzle(board, puzzle, who) {
  const sol = puzzle && puzzle.solution;
  if (!sol) throw new Error(`${who}: the puzzle has no solution — a hint needs the answer (SPEC §7.1)`);
  if (sol.length !== board.spans.length) {
    throw new Error(`${who}: the solution has ${sol.length} spans, the board ${board.spans.length}`);
  }
}

/**
 * The next thing worth saying about this board (SPEC §7).
 *
 * Mistakes first, then the cheapest deduction with something to place, then
 * one verified trial, then — only when no short rule reaches it — one span of
 * the answer. Null when the board is solved. Never mutates anything.
 *
 * @param {object} board
 * @param {{solution: Uint8Array}} puzzle
 * @param {{bridges: Uint8Array, blocks: Uint8Array}} state
 * @param {{bridges: Uint8Array, blocks: Uint8Array}[]} [history] the undo
 *        stack's states, oldest first, so a wrong mark can be dated
 * @param {{branch?: object|null}} [opts] `branch` is the branch snapshot
 *        (SPEC §3.1, §7.2a), the board as it was when the branch was opened,
 *        or null for no branch
 * @returns {object|null} a Hint (SPEC §7)
 */
export function hint(board, puzzle, state, history = [], opts = {}) {
  checkPuzzle(board, puzzle, 'hint');
  if (isSolved(board, state)) return null;
  const past = history || [];
  const wrong = findMistake(board, puzzle, state, past, branchOf(opts));
  if (wrong) return wrong;
  const centre = lastMoveCentre(board, state, past);
  const drawn = drawnBounds(board, state);
  return countingHint(board, state, drawn, centre)
    ?? isolationHint(board, state, drawn, centre)
    ?? trialHint(board, state, drawn, centre)
    ?? revealHint(board, puzzle, state, centre);
}

/**
 * The mistake half of `hint` alone, for *Check* (SPEC §7): the oldest mark
 * that is not in the answer, as the same hint `hint` gives — branch mistake
 * included (§7.2a) — or null. Same arguments as `hint`.
 *
 * @returns {object|null}
 */
export function mistake(board, puzzle, state, history = [], opts = {}) {
  checkPuzzle(board, puzzle, 'mistake');
  return findMistake(board, puzzle, state, history || [], branchOf(opts));
}

/** The branch snapshot in `opts`, or null; `opts` itself may be null. */
function branchOf(opts) {
  return (opts && opts.branch) || null;
}

// ---------------------------------------------------------------------------
// Geometry: where the player's attention is
// ---------------------------------------------------------------------------

function spanCentre(board, s) {
  const { a, b } = board.spans[s];
  return {
    x: (board.islands[a].x + board.islands[b].x) / 2,
    y: (board.islands[a].y + board.islands[b].y) / 2,
  };
}

function anchorCentre(board, anchor) {
  if (anchor.island !== undefined) return board.islands[anchor.island];
  return spanCentre(board, anchor.span);
}

function dist2(p, q) {
  const dx = p.x - q.x;
  const dy = p.y - q.y;
  return dx * dx + dy * dy;
}

/**
 * Where the last move was: the centroid of the spans that differ between the
 * top of the undo stack and now. One move is usually one span, but a reset or
 * a hint's stage 3 is several, and the centroid is honest for both. With no
 * history, the middle of the board.
 */
function lastMoveCentre(board, state, history) {
  const prev = history.length ? history[history.length - 1] : null;
  let sx = 0;
  let sy = 0;
  let n = 0;
  if (prev && prev.bridges && prev.blocks) {
    for (let s = 0; s < board.spans.length; s++) {
      if (prev.bridges[s] === state.bridges[s] && prev.blocks[s] === state.blocks[s]) continue;
      const c = spanCentre(board, s);
      sx += c.x;
      sy += c.y;
      n++;
    }
  }
  if (n === 0) return { x: board.bounds.w / 2, y: board.bounds.h / 2 };
  return { x: sx / n, y: sy / n };
}

// ---------------------------------------------------------------------------
// Mistakes — SPEC §7.1
// ---------------------------------------------------------------------------

/**
 * When a span's current mark was set: the last index in `history` where it
 * differed, plus one (0 if it never differed). 
 */
function setAtOf(history, state, s) {
  let at = 0;
  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    if (h.bridges[s] !== state.bridges[s] || h.blocks[s] !== state.blocks[s]) at = i + 1;
  }
  return at;
}

/**
 * Is span `s` wrong in this state (SPEC §7.1)? More bridges than the answer,
 * or a block where the answer has a bridge; fewer bridges is only unfinished.
 */
function wrongIn(sol, st, s) {
  return st.bridges[s] > sol[s] || (st.blocks[s] && sol[s] > 0);
}

/**
 * The oldest wrong mark, or null. Oldest wins because a mark deduced from a
 * wrong one is always younger than it, so the oldest is the one actually got
 * wrong; ties (marks already down when the history began) go to the lower
 * span id.
 *
 * With a branch open the oldest wrong mark is the same span, but it need not
 * be the same *unit* (SPEC §7.2a). If it is not wrong in the snapshot, the
 * branch made it wrong: what has failed is the hypothesis, not one stroke of
 * it, so the hint blames the whole branch and is anchored on its first span.
 * If it is wrong in the snapshot too — a mark from before the branch, or one
 * the branch changed from one wrong value to another — it is an ordinary §7.1
 * mistake, and abandoning would not cure it.
 */
function findMistake(board, puzzle, state, history, branch) {
  const sol = puzzle.solution;
  let pick = -1;
  let pickAt = Infinity;
  for (let s = 0; s < board.spans.length; s++) {
    if (!wrongIn(sol, state, s)) continue;
    const at = setAtOf(history, state, s);
    if (at < pickAt) {
      pick = s;
      pickAt = at;
    }
  }
  if (pick < 0) return null;

  if (branch && !wrongIn(sol, branch, pick)) {
    // Wrong now and not in the snapshot, so `pick` differs from the snapshot
    // and is itself a branch span: the first move is never empty here.
    const first = firstMove(board, branch, state, history);
    if (first.spans.length) {
      return finish({
        kind: 'mistake',
        rule: null,
        tier: 0,
        scope: 'branch',
        abandon: true,
        anchor: { span: first.spans[0] },
        marks: [], // the cure is to abandon the branch, not to change a span
        movesAgo: history.length - first.at,
      }, board);
    }
  }
  return finish({
    kind: 'mistake',
    rule: null,
    tier: 0,
    scope: 'board',
    abandon: false,
    anchor: { span: pick },
    // the answer's mark, for the UI to know; a mistake hint never places it
    marks: [{ s: pick, bridges: sol[pick], block: sol[pick] === 0 }],
    movesAgo: history.length - pickAt,
  }, board);
}

/**
 * The branch's first move: every branch span (`branchMarks`) tied at the
 * oldest date, dated as §7.1 dates a mistake, in ascending id, with that date.
 * A span whose bridge was rubbed out inside the branch counts — the absence
 * is the mark (SPEC §3.1), and a span always has a place to be banded.
 *
 * @returns {{spans: number[], at: number}} `at` is Infinity when there are none
 */
function firstMove(board, branch, state, history) {
  const flags = branchMarks(board, branch, state).spans;
  let spans = [];
  let at = Infinity;
  for (let s = 0; s < flags.length; s++) {
    if (!flags[s]) continue;
    const when = setAtOf(history, state, s);
    if (when < at) {
      at = when;
      spans = [s];
    } else if (when === at) {
      spans.push(s);
    }
  }
  return { spans, at };
}

/**
 * The branch's first move, for the board to band (SPEC §3.1): every branch
 * span that went down at the oldest date, ascending, so a hint's stage 3 that
 * laid several spans at once is one move here as it is on the undo stack. It
 * is the hypothesis — the mark to come back to when the branch runs into a
 * contradiction — and §7.2a's anchor is always the first of these.
 *
 * Derived, never stored, like the branch flags themselves: put the first span
 * back as the snapshot had it and the next-oldest becomes the first.
 *
 * @param {object} board
 * @param {object|null} branch the snapshot, or null
 * @param {{bridges: Uint8Array, blocks: Uint8Array}} state
 * @param {object[]} [history] the undo stack's states, oldest first
 * @returns {{spans: number[]}} empty with no branch, or with nothing in it yet
 */
export function branchFirst(board, branch, state, history = []) {
  if (!branch) return { spans: [] };
  return { spans: firstMove(board, branch, state, history || []).spans };
}

// ---------------------------------------------------------------------------
// Bounds as drawn
// ---------------------------------------------------------------------------

/**
 * The solver's bounds for the board as drawn (SPEC §4: lo = bridges, hi = 0
 * on a block), plus the two things the player can see without being told:
 * hi = 0 on every span a drawn bridge crosses (`crossed`), and no more
 * bridges on any span at an island that already has its number.
 */
function drawnBounds(board, state) {
  const { lo, hi } = boundsOf(board, state);
  const crossed = new Uint8Array(board.spans.length);
  for (let s = 0; s < board.spans.length; s++) {
    if (!state.bridges[s]) continue;
    for (const t of board.crossings[s]) {
      hi[t] = 0;
      crossed[t] = 1;
    }
  }
  for (let i = 0; i < board.islands.length; i++) {
    let sum = 0;
    for (const s of board.islandSpans[i]) sum += state.bridges[s];
    if (sum !== board.islands[i].n) continue;
    for (const s of board.islandSpans[i]) hi[s] = Math.min(hi[s], state.bridges[s]);
  }
  return { lo, hi, crossed };
}

/** A deduction or a reveal: about the board, never asking to abandon (§7.2a). */
function makeHint(kind, rule, tier, anchor, marks) {
  return { kind, rule, tier, scope: 'board', abandon: false, anchor, marks, movesAgo: null, text: '' };
}

function finish(h, board) {
  h.text = hintText(h, board);
  return h;
}

/** Does this list of marks put a bridge down anywhere? */
function placesBridge(marks, state) {
  return marks.some((m) => !m.block && m.bridges > state.bridges[m.s]);
}

/**
 * Order candidates (SPEC §7.2): a bridge before a block, then nearest the
 * last move, then lowest id; the rule's own order only breaks what is left.
 */
function byPriority(a, b) {
  return (b.bridge - a.bridge) || (a.d - b.d) || (a.id - b.id) || (a.order - b.order);
}

// ---------------------------------------------------------------------------
// Stage 1 — counting, one island (SPEC §7.2.1)
// ---------------------------------------------------------------------------

/**
 * What island i's counting rule gives on these bounds, as a hint candidate,
 * or null when it has nothing the player could draw.
 *
 * The new bounds are the solver's tier-1 rule exactly: each span gets at least
 * what the others cannot carry and at most what they leave room for. A mark
 * is something drawable that is not on the board yet: a raised `lo` (bridges)
 * or a `hi` of 0 on an unblocked span (a block). Blocks on spans that a drawn
 * bridge crosses, or that lead to an island already full, come along with
 * any real firing at the island (neither is ever a hint on its own, SPEC
 * §7.2); a firing with nothing *but* those is no firing.
 *
 * @returns {{rule:string, marks:object[], next:{s:number, lo:number, hi:number}[]}|null}
 *          `next` lists every bound the rule tightened, drawable or not
 */
function islandFiring(board, i, lo, hi, state) {
  const n = board.islands[i].n;
  const spans = board.islandSpans[i];
  let sumLo = 0;
  let sumHi = 0;
  for (const s of spans) {
    sumLo += lo[s];
    sumHi += hi[s];
  }
  if (sumLo === sumHi || sumLo > n || sumHi < n) return null;
  const marks = [];
  const next = [];
  let own = false;
  let open = 0;
  for (const s of spans) {
    if (lo[s] < hi[s]) open++;
    const nl = Math.max(lo[s], n - (sumHi - hi[s]));
    const nh = Math.min(hi[s], n - (sumLo - lo[s]));
    if (nl !== lo[s] || nh !== hi[s]) next.push({ s, lo: nl, hi: nh });
    if (nl > state.bridges[s]) {
      marks.push({ s, bridges: nl, block: false });
      own = true;
    } else if (nh === 0 && !state.blocks[s] && state.bridges[s] === 0) {
      marks.push({ s, bridges: 0, block: true });
      if (hi[s] > 0) own = true;
    }
  }
  let rule;
  if (open === 1 && spans.length > 1) rule = 'only-way';
  else if (sumHi === n) rule = 'all';
  else rule = 'at-least';
  return { rule, marks: own ? marks : [], next };
}

const RULE_ORDER = Object.freeze({ all: 0, 'at-least': 1, 'only-way': 2, seal: 3, cut: 4 });

function countingHint(board, state, drawn, centre) {
  // 1a. One rule firing on the board as drawn, by priority.
  const cands = [];
  for (let i = 0; i < board.islands.length; i++) {
    const f = islandFiring(board, i, drawn.lo, drawn.hi, state);
    if (!f || f.marks.length === 0) continue;
    cands.push({
      f, id: i, order: RULE_ORDER[f.rule],
      bridge: placesBridge(f.marks, state) ? 1 : 0,
      d: dist2(board.islands[i], centre),
    });
  }
  if (cands.length) {
    cands.sort(byPriority);
    const { f, id } = cands[0];
    return finish(makeHint('rule', f.rule, 1, { island: id }, f.marks), board);
  }

  // 1b. Nothing drawable fires on the board as drawn, but tier 1 may still
  // know things the board cannot show — a span that can take one bridge but
  // not two. Carry those silently along the fixpoint and take the first
  // drawable firing, worded from the island where it lands. Every silent
  // step only ever lowers a hi from 2 to 1: anything else would be drawable
  // and would have stopped the walk.
  const lo = Uint8Array.from(drawn.lo);
  const hi = Uint8Array.from(drawn.hi);
  const queue = [];
  const queued = new Uint8Array(board.islands.length);
  for (let i = 0; i < board.islands.length; i++) {
    queue.push(i);
    queued[i] = 1;
  }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    queued[i] = 0;
    const f = islandFiring(board, i, lo, hi, state);
    if (!f) continue;
    if (f.marks.length) return finish(makeHint('rule', f.rule, 1, { island: i }, f.marks), board);
    for (const { s, lo: l, hi: h } of f.next) {
      lo[s] = l;
      hi[s] = h;
      for (const j of [board.spans[s].a, board.spans[s].b]) {
        if (!queued[j]) {
          queued[j] = 1;
          queue.push(j);
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Stage 2 — isolation (SPEC §7.2.2)
// ---------------------------------------------------------------------------

/** The drawable difference between two bound sets, on the given spans. */
function drawable(state, lo, hi, spans) {
  const marks = [];
  for (const s of spans) {
    if (lo[s] > state.bridges[s]) marks.push({ s, bridges: lo[s], block: false });
    else if (hi[s] === 0 && !state.blocks[s] && state.bridges[s] === 0) marks.push({ s, bridges: 0, block: true });
  }
  return marks;
}

function isolationHint(board, state, drawn, centre) {
  // Tier 1 to its fixpoint first: stage 1 found nothing drawable along it,
  // so these bounds differ from the board only by silent hi = 1s and the
  // crossed spans — and the groups the seal talks about are exactly the
  // bridges on the board.
  const t1 = solve(board, { maxTier: 1, lo: drawn.lo, hi: drawn.hi });
  if (t1.status === 'contradiction') return null; // cannot happen with no mistakes; be quiet
  const fire = isolationFirings(board, t1.lo, t1.hi);
  if (!fire.ok) return null;
  const cands = [];

  for (const { s, v } of fire.seals) {
    let marks;
    if (v === 1) {
      // The span can carry nothing: block it.
      marks = [{ s, bridges: 0, block: true }];
    } else {
      // Two would seal, one is still possible, so the span cannot be blocked
      // — but the islands at its ends now need their bridges elsewhere.
      // Place what counting then forces at those two islands.
      const hi = Uint8Array.from(t1.hi);
      hi[s] = v - 1;
      const after = solve(board, { maxTier: 1, lo: t1.lo, hi });
      if (after.status === 'contradiction') continue;
      const { a, b } = board.spans[s];
      const near = [...new Set(board.islandSpans[a].concat(board.islandSpans[b]))].sort((x, y) => x - y);
      marks = drawable(state, after.lo, after.hi, near);
      if (marks.length === 0) continue;
    }
    cands.push({
      rule: 'seal', s, marks, order: RULE_ORDER.seal, id: s,
      bridge: placesBridge(marks, state) ? 1 : 0,
      d: dist2(spanCentre(board, s), centre),
    });
  }
  for (const s of fire.cuts) {
    const marks = [{ s, bridges: 1, block: false }];
    cands.push({
      rule: 'cut', s, marks, order: RULE_ORDER.cut, id: s, bridge: 1,
      d: dist2(spanCentre(board, s), centre),
    });
  }
  if (cands.length === 0) return null;
  cands.sort(byPriority);
  const c = cands[0];
  return finish(makeHint('rule', c.rule, 2, { span: c.s }, c.marks), board);
}

// ---------------------------------------------------------------------------
// Stage 3 — one verified trial (SPEC §7.2.3)
// ---------------------------------------------------------------------------

/**
 * Tier 3 from the board as drawn says what can be settled; each drawable
 * thing it settled is a candidate, nearest the last move first, and the first
 * one that a *single* tier-2 trial from the current board refutes is the
 * hint. The split matters: tier 3 settles its later spans from a board that
 * already carries its earlier deductions, so "tier 3 settled it" is not the
 * claim the sentence makes — "assume the opposite here and it contradicts" is,
 * and that is what gets checked.
 */
function trialHint(board, state, drawn, centre) {
  const t3 = solve(board, { maxTier: 3, lo: drawn.lo, hi: drawn.hi });
  if (t3.status === 'contradiction') return null;
  const all = [];
  for (let s = 0; s < board.spans.length; s++) all.push(s);
  const cands = drawable(state, t3.lo, t3.hi, all).map((m) => ({
    m, d: dist2(spanCentre(board, m.s), centre),
  }));
  cands.sort((x, y) => (x.d - y.d) || (x.m.s - y.m.s));
  for (const { m } of cands) {
    const lo = Uint8Array.from(drawn.lo);
    const hi = Uint8Array.from(drawn.hi);
    // assume the opposite of the mark
    if (m.block) lo[m.s] = 1;
    else hi[m.s] = m.bridges - 1;
    if (lo[m.s] > hi[m.s]) continue; // the opposite is already impossible on the board: tier 1 news
    if (solve(board, { maxTier: 2, lo, hi }).status === 'contradiction') {
      return finish(makeHint('trial', null, 3, { span: m.s }, [m]), board);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Stage 4 — reveal (SPEC §7.2.4)
// ---------------------------------------------------------------------------

/**
 * One span of the answer, nearest the last move. With no mistakes and the
 * board unsolved, some span has fewer bridges than the answer (if none did,
 * every bridge would be in place and the board would be solved), so there is
 * always one to show.
 */
function revealHint(board, puzzle, state, centre) {
  const sol = puzzle.solution;
  let best = -1;
  let bestD = Infinity;
  for (let s = 0; s < board.spans.length; s++) {
    if (state.bridges[s] >= sol[s]) continue;
    const d = dist2(spanCentre(board, s), centre);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  if (best < 0) return null;
  return finish(makeHint('reveal', null, 4, { span: best }, [{ s: best, bridges: sol[best], block: false }]), board);
}

// ---------------------------------------------------------------------------
// The sentence (SPEC §7.2)
// ---------------------------------------------------------------------------

function bridgesWord(k) {
  return k === 1 ? 'one bridge' : 'two bridges';
}

/**
 * "It went down 3 moves ago", or "It was your last move." The subject is
 * named because the branch row talks about its first mark, not the mark the
 * sentence began with; at 0 moves every row says the same short thing.
 */
function moves(movesAgo, subject = 'It') {
  if (!movesAgo) return 'It was your last move.';
  return `${subject} went down ${movesAgo} ${movesAgo === 1 ? 'move' : 'moves'} ago.`;
}

/** "to the right", "to the right and below", "to the left, above and below". */
function listWords(words) {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function dirWord(board, i, s) {
  const d = board.islandDirs[i].indexOf(s);
  return d >= 0 ? DIR_WORDS[d] : 'here';
}

/**
 * The one sentence a hint shows (SPEC §7.2). A function of the hint and the
 * board alone, so the UI can redraw a sentence without recomputing the hint.
 *
 * @param {object} h a Hint
 * @param {object} board
 * @returns {string}
 */
export function hintText(h, board) {
  if (!h) return '';
  const marks = h.marks || [];
  if (h.kind === 'mistake') {
    if (h.scope === 'branch') {
      // §7.2a: names no mark to change — the unit at fault is the hypothesis,
      // and the date is its first mark's, not the wrong mark's.
      return `This branch cannot be the answer. ${moves(h.movesAgo, 'Its first mark')}`;
    }
    return `The mark on this span is the oldest one that is not in the answer. ${moves(h.movesAgo)}`;
  }
  if (h.kind === 'trial') {
    const m = marks[0];
    let supposed;
    if (m.block) supposed = 'a bridge goes here';
    else if (m.bridges === 1) supposed = 'this span has no bridge';
    else supposed = 'this span has at most one bridge';
    return `No single rule settles this. Suppose ${supposed} and follow it: it runs into a contradiction.`;
  }
  if (h.kind === 'reveal') {
    return `No short rule reaches this. In the answer this span has ${bridgesWord(marks[0].bridges)}.`;
  }

  // kind 'rule'
  if (h.rule === 'seal') {
    const blocked = marks.some((m) => m.s === h.anchor.span && m.block);
    return blocked
      ? 'A bridge here would close these islands off from the rest, so there is none.'
      : 'Two bridges here would close these islands off from the rest, so the bridges they still need go elsewhere.';
  }
  if (h.rule === 'cut') return 'Without a bridge here the islands fall into two groups, so one goes in.';

  const i = h.anchor.island;
  const n = board.islands[i].n;
  const placed = marks.filter((m) => !m.block);
  switch (h.rule) {
    case 'all':
      return n === 1
        ? 'This 1 has room for exactly one bridge, so it goes in.'
        : `This ${n} has room for exactly ${n} bridges, so they all go in.`;
    case 'only-way': {
      const m = placed[0];
      return `This ${n} has only one way left, so the span ${dirWord(board, i, m.s)} takes ${bridgesWord(m.bridges)}.`;
    }
    case 'at-least': {
      const dirs = listWords(placed.map((m) => dirWord(board, i, m.s)));
      if (placed.length === 1) {
        const what = placed[0].bridges === 1 ? 'a bridge' : 'two bridges';
        return `Even with every other way full, this ${n} still needs ${what} ${dirs}.`;
      }
      const k = placed[0].bridges;
      const same = placed.every((m) => m.bridges === k);
      const what = !same ? 'at least one bridge' : k === 1 ? 'a bridge' : 'two bridges';
      return `Even with every other way full, this ${n} still needs ${what} ${dirs}.`;
    }
    default:
      return '';
  }
}
