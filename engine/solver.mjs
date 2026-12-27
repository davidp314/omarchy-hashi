// Hashi: the tiered solver. SPEC.md §4 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. The solver takes
// no randomness at all: spans and islands are visited in id order, so two runs
// on the same board do the same work in the same order.
//
// Everything works on **bounds**: per span, `lo[s] ≤ bridges ≤ hi[s]`. A rule
// is a function that raises a `lo` or lowers a `hi`, and it may only do so
// when the new bound holds in *every* solution consistent with the current
// bounds. That one discipline is what lets `grade` say "solved at tier 3,
// therefore unique" without a search: if sound rules squeeze every span to a
// single value, and that assignment is a solution, nothing else can be.
// tests/engine/solver.test.mjs holds every tier to it against a brute-force
// enumeration that shares none of this code.
//
// The shape to hold in mind:
//
//   compile(board)  → flat typed arrays, cached per board object
//   workspace(c)    → lo/hi and scratch, pooled per board and reused
//   setLo / setHi   → the only writes to the bounds; they queue the islands
//                     whose rules might now fire
//   fixpoint        → tier 1, worklist driven
//   tier2           → tier 1 + seal + cut, to a fixed point
//   tier3           → tier 2 + one-level trials, to a fixed point
//   search          → tier 4, backtracking with tier 2 at every node
//
// Boards are small (a 20×20 has a few hundred spans), so a trial saves and
// restores the bounds by copying two short byte arrays rather than keeping an
// undo trail. Simple, and nowhere near the cost of the propagation it guards.

/** The tier names of SPEC §4, in order; tier n is TIERS[n−1]. */
export const TIERS = Object.freeze(['counting', 'isolation', 'trial', 'search']);

/**
 * Tier 4's default node ceiling for `solve` and `grade`. A capped search
 * never claims uniqueness (SPEC §4): `grade` returns null.
 */
export const DEFAULT_MAX_NODES = 200000;

// ---------------------------------------------------------------------------
// The compiled board
// ---------------------------------------------------------------------------

let compiledBoard = null;
let compiledOut = null;

function csr(lists) {
  const off = new Int32Array(lists.length + 1);
  for (let i = 0; i < lists.length; i++) off[i + 1] = off[i] + lists[i].length;
  const adj = new Int32Array(off[lists.length]);
  for (let i = 0; i < lists.length; i++) {
    let k = off[i];
    for (const x of lists[i]) adj[k++] = x;
  }
  return { off, adj };
}

function compile(board) {
  const hit = compiledBoard === board ? compiledOut : null;
  if (hit) return hit;
  const I = board.islands.length;
  const S = board.spans.length;
  const num = Int32Array.from(board.islands, (i) => i.n);
  const spanA = Int32Array.from(board.spans, (s) => s.a);
  const spanB = Int32Array.from(board.spans, (s) => s.b);
  // A span can never carry more than 2, nor more than either end's number.
  const top = Uint8Array.from(board.spans, (s) => Math.min(2, num[s.a], num[s.b]));
  const isl = csr(board.islandSpans);
  const cross = csr(board.crossings);
  const out = {
    I, S, num, spanA, spanB, top,
    iOff: isl.off, iAdj: isl.adj, xOff: cross.off, xAdj: cross.adj,
    pool: [],
  };
  compiledBoard = board;
  compiledOut = out;
  return out;
}

// ---------------------------------------------------------------------------
// The workspace
// ---------------------------------------------------------------------------

function workspace(c) {
  const spare = c.pool.pop();
  if (spare) return spare;
  return {
    c,
    lo: new Uint8Array(c.S),
    hi: new Uint8Array(c.S),
    // the worklist of islands whose rule might fire
    queue: new Int32Array(c.I + 1),
    inQueue: new Uint8Array(c.I),
    qHead: 0,
    qTail: 0,
    // saved bounds, one pair per trial / search depth, grown on demand
    snapLo: [],
    snapHi: [],
    snapCount: [],
    depth: 0,
    // graph scratch for tier 2
    label: new Int32Array(c.I),
    islandDef: new Int32Array(c.I),
    compDef: new Int32Array(c.I),
    compSize: new Int32Array(c.I),
    stack: new Int32Array(c.I + 1),
    disc: new Int32Array(c.I),
    low: new Int32Array(c.I),
    viaSpan: new Int32Array(c.I),
    iter: new Int32Array(c.I),
    isBridge: new Uint8Array(c.S),
    fire: new Int32Array(c.S),
    // what the main line of the solve did, for metrics (SPEC §5)
    steps: 0,
    seals: 0,
    cuts: 0,
    trials: 0,
    // tier 4
    nodes: 0,
    capped: false,
    count: 0,
    first: null,
    found: null,
  };
}

function release(w) {
  w.found = null;
  w.first = null;
  w.c.pool.push(w);
}

// ---------------------------------------------------------------------------
// Worklist
// ---------------------------------------------------------------------------

function push(w, i) {
  if (w.inQueue[i]) return;
  w.inQueue[i] = 1;
  w.queue[w.qTail] = i;
  w.qTail = w.qTail + 1 === w.queue.length ? 0 : w.qTail + 1;
}

function clearQueue(w) {
  while (w.qHead !== w.qTail) {
    w.inQueue[w.queue[w.qHead]] = 0;
    w.qHead = w.qHead + 1 === w.queue.length ? 0 : w.qHead + 1;
  }
}

// ---------------------------------------------------------------------------
// The two writes. False on a contradiction (lo would pass hi).
// ---------------------------------------------------------------------------

function setLo(w, s, v) {
  if (v <= w.lo[s]) return true;
  if (v > w.hi[s]) return false;
  const was = w.lo[s];
  w.lo[s] = v;
  w.steps++;
  push(w, w.c.spanA[s]);
  push(w, w.c.spanB[s]);
  // A bridge here means no bridge on anything that crosses it (SPEC §4,
  // tier 1's third rule). Only the first bridge changes anything.
  if (was === 0) {
    const c = w.c;
    for (let k = c.xOff[s]; k < c.xOff[s + 1]; k++) {
      if (!setHi(w, c.xAdj[k], 0)) return false;
    }
  }
  return true;
}

function setHi(w, s, v) {
  if (v >= w.hi[s]) return true;
  if (v < w.lo[s]) return false;
  w.hi[s] = v;
  w.steps++;
  push(w, w.c.spanA[s]);
  push(w, w.c.spanB[s]);
  return true;
}

// ---------------------------------------------------------------------------
// Tier 1 — counting, to a fixed point
// ---------------------------------------------------------------------------

/**
 * One island's counting rule (SPEC §4): each span must make up whatever the
 * others cannot carry, and may not carry more than the others leave room for.
 * The sums are taken once; a bound changed part-way through the loop leaves
 * the later spans with slightly stale (looser, so still true) sums, and the
 * island is back on the worklist to be looked at again anyway.
 */
function islandRule(w, i) {
  const c = w.c;
  const n = c.num[i];
  let sumLo = 0;
  let sumHi = 0;
  for (let k = c.iOff[i]; k < c.iOff[i + 1]; k++) {
    const s = c.iAdj[k];
    sumLo += w.lo[s];
    sumHi += w.hi[s];
  }
  if (sumLo > n || sumHi < n) return false;
  if (sumLo === sumHi) return true;
  for (let k = c.iOff[i]; k < c.iOff[i + 1]; k++) {
    const s = c.iAdj[k];
    const need = n - (sumHi - w.hi[s]);
    const room = n - (sumLo - w.lo[s]);
    if (need > w.lo[s] && !setLo(w, s, need)) return false;
    if (room < w.hi[s] && !setHi(w, s, room)) return false;
  }
  return true;
}

function fixpoint(w) {
  while (w.qHead !== w.qTail) {
    const i = w.queue[w.qHead];
    w.qHead = w.qHead + 1 === w.queue.length ? 0 : w.qHead + 1;
    w.inQueue[i] = 0;
    if (!islandRule(w, i)) {
      clearQueue(w);
      return false;
    }
  }
  return true;
}

function allDecided(w) {
  const { lo, hi } = w;
  for (let s = 0; s < lo.length; s++) if (lo[s] !== hi[s]) return false;
  return true;
}

/** Are the islands one group through spans with lo > 0? */
function loConnected(w) {
  const c = w.c;
  if (c.I <= 1) return true;
  const seen = w.label;
  seen.fill(0);
  let top = 0;
  let reached = 1;
  seen[0] = 1;
  w.stack[top++] = 0;
  while (top > 0) {
    const x = w.stack[--top];
    for (let k = c.iOff[x]; k < c.iOff[x + 1]; k++) {
      const s = c.iAdj[k];
      if (w.lo[s] === 0) continue;
      const y = c.spanA[s] === x ? c.spanB[s] : c.spanA[s];
      if (seen[y]) continue;
      seen[y] = 1;
      reached++;
      w.stack[top++] = y;
    }
  }
  return reached === c.I;
}

// ---------------------------------------------------------------------------
// Tier 2 — isolation: seal and cut
// ---------------------------------------------------------------------------

/**
 * Seal (SPEC §4). Label the groups joined through spans with lo > 0 and add
 * up each group's deficit — Σ (n − Σlo) over its islands. Then:
 *
 * - a group with deficit 0 that is not the whole board is already closed off
 *   from the rest: a contradiction;
 * - for an undecided span, raising it to its `hi` lowers the deficit at both
 *   ends by the same amount and merges their groups. If that leaves a merged
 *   deficit of 0 short of the whole board, `hi` is excluded.
 *
 * Why a total of 0 means "every island exactly full": after the tier-1
 * fixpoint no island has a negative deficit, and raising span s to hi[s]
 * cannot overdraw either end (the counting rule already capped hi[s] at what
 * each end has room for — checked again below rather than assumed).
 *
 * Only `hi` is ever tested. Raising lo would need v = lo, which changes
 * nothing; a middle value (0 < v < 2 = hi) cannot be cut out of an interval.
 *
 * `findSeals` only looks, filling `w.fire` with the spans whose `hi` is
 * excluded; `sealPass` applies them. Applying as we go would be the same:
 * lowering a `hi` changes no `lo`, so no label or deficit goes stale.
 *
 * @returns {number} −1 contradiction, else how many spans are sealed
 */
function findSeals(w) {
  const c = w.c;
  const { label, islandDef, compDef, compSize, stack } = w;
  label.fill(-1);
  for (let i = 0; i < c.I; i++) {
    let sumLo = 0;
    for (let k = c.iOff[i]; k < c.iOff[i + 1]; k++) sumLo += w.lo[c.iAdj[k]];
    islandDef[i] = c.num[i] - sumLo;
  }
  let comps = 0;
  for (let i = 0; i < c.I; i++) {
    if (label[i] >= 0) continue;
    const id = comps++;
    let def = 0;
    let size = 0;
    let top = 0;
    label[i] = id;
    stack[top++] = i;
    while (top > 0) {
      const x = stack[--top];
      def += islandDef[x];
      size++;
      for (let k = c.iOff[x]; k < c.iOff[x + 1]; k++) {
        const s = c.iAdj[k];
        if (w.lo[s] === 0) continue;
        const y = c.spanA[s] === x ? c.spanB[s] : c.spanA[s];
        if (label[y] >= 0) continue;
        label[y] = id;
        stack[top++] = y;
      }
    }
    compDef[id] = def;
    compSize[id] = size;
  }
  for (let k = 0; k < comps; k++) {
    if (compDef[k] === 0 && compSize[k] < c.I) return -1;
  }

  let found = 0;
  for (let s = 0; s < c.S; s++) {
    if (w.lo[s] === w.hi[s]) continue;
    const v = w.hi[s];
    const delta = v - w.lo[s];
    const a = c.spanA[s];
    const b = c.spanB[s];
    if (islandDef[a] < delta || islandDef[b] < delta) continue; // tier 1's business
    const la = label[a];
    const lb = label[b];
    const def = la === lb ? compDef[la] - 2 * delta : compDef[la] + compDef[lb] - 2 * delta;
    const size = la === lb ? compSize[la] : compSize[la] + compSize[lb];
    if (def === 0 && size < c.I) w.fire[found++] = s;
  }
  return found;
}

/** Seal, applied. −1 contradiction, 0 nothing new, 1 something tightened. */
function sealPass(w) {
  const found = findSeals(w);
  if (found < 0) return -1;
  for (let k = 0; k < found; k++) {
    const s = w.fire[k];
    if (!setHi(w, s, w.hi[s] - 1)) return -1;
    w.seals++;
  }
  return found > 0 ? 1 : 0;
}

/**
 * Cut (SPEC §4). In the graph of spans that could still carry a bridge
 * (hi > 0), a span whose removal splits the islands — a bridge in the graph
 * theory sense, found by Tarjan's lowlink — must carry one. And if that graph
 * is already in pieces, the board is a contradiction.
 *
 * Iterative depth-first search, because a 20×20 can have a few hundred
 * islands in a long chain and recursion depth is not something to gamble on
 * in a Web Worker.
 *
 * `findCuts` only looks, marking `w.isBridge`; `cutPass` applies.
 *
 * @returns {number} −1 contradiction (the islands are already apart), else 0
 */
function findCuts(w) {
  const c = w.c;
  w.isBridge.fill(0);
  if (c.I <= 1) return 0;
  const { disc, low, viaSpan, iter, stack, isBridge } = w;
  disc.fill(-1);
  let time = 0;
  let top = 0;
  disc[0] = low[0] = time++;
  viaSpan[0] = -1;
  iter[0] = c.iOff[0];
  stack[top++] = 0;
  let reached = 1;
  while (top > 0) {
    const x = stack[top - 1];
    if (iter[x] < c.iOff[x + 1]) {
      const s = c.iAdj[iter[x]++];
      if (w.hi[s] === 0 || s === viaSpan[x]) continue;
      const y = c.spanA[s] === x ? c.spanB[s] : c.spanA[s];
      if (disc[y] < 0) {
        disc[y] = low[y] = time++;
        viaSpan[y] = s;
        iter[y] = c.iOff[y];
        stack[top++] = y;
        reached++;
      } else if (disc[y] < low[x]) {
        low[x] = disc[y];
      }
    } else {
      top--;
      const s = viaSpan[x];
      if (s >= 0) {
        const p = c.spanA[s] === x ? c.spanB[s] : c.spanA[s];
        if (low[x] < low[p]) low[p] = low[x];
        if (low[x] > disc[p]) isBridge[s] = 1;
      }
    }
  }
  return reached < c.I ? -1 : 0;
}

/** Cut, applied. −1 contradiction, 0 nothing new, 1 something tightened. */
function cutPass(w) {
  if (findCuts(w) < 0) return -1;
  let changed = 0;
  for (let s = 0; s < w.c.S; s++) {
    if (!w.isBridge[s] || w.lo[s] > 0) continue;
    if (!setLo(w, s, 1)) return -1;
    w.cuts++;
    changed = 1;
  }
  return changed;
}

/**
 * Tier 2 to a fixed point. True when nothing is wrong (which includes "all
 * decided and connected" — a solution); false on a contradiction.
 */
function tier2(w) {
  for (;;) {
    if (!fixpoint(w)) return false;
    if (allDecided(w)) return loConnected(w);
    const sealed = sealPass(w);
    if (sealed < 0) {
      clearQueue(w);
      return false;
    }
    if (sealed > 0) continue;
    const cut = cutPass(w);
    if (cut < 0) {
      clearQueue(w);
      return false;
    }
    if (cut > 0) continue;
    return true;
  }
}

// ---------------------------------------------------------------------------
// Saving and restoring bounds, for trials and the search
// ---------------------------------------------------------------------------

function pushSnap(w) {
  const d = w.depth++;
  if (d === w.snapLo.length) {
    w.snapLo.push(new Uint8Array(w.c.S));
    w.snapHi.push(new Uint8Array(w.c.S));
    w.snapCount.push(new Int32Array(4));
  }
  w.snapLo[d].set(w.lo);
  w.snapHi[d].set(w.hi);
  const k = w.snapCount[d];
  k[0] = w.steps;
  k[1] = w.seals;
  k[2] = w.cuts;
  k[3] = w.trials;
}

/** Back to the last saved bounds; the metrics too, so a trial costs no steps. */
function popSnap(w) {
  const d = --w.depth;
  w.lo.set(w.snapLo[d]);
  w.hi.set(w.snapHi[d]);
  const k = w.snapCount[d];
  w.steps = k[0];
  w.seals = k[1];
  w.cuts = k[2];
  w.trials = k[3];
}

// ---------------------------------------------------------------------------
// Tier 3 — trial
// ---------------------------------------------------------------------------

/** Would span s in [l, h] survive tier 2? Leaves the bounds as it found them. */
function probe(w, s, l, h) {
  pushSnap(w);
  const ok = setLo(w, s, l) && setHi(w, s, h) && tier2(w);
  if (!ok) clearQueue(w);
  popSnap(w);
  return ok;
}

/** Commit a tightening found by a trial and propagate it at tier 2. */
function commitLo(w, s, v) {
  if (!setLo(w, s, v)) {
    clearQueue(w);
    return false;
  }
  return tier2(w);
}

function commitHi(w, s, v) {
  if (!setHi(w, s, v)) {
    clearQueue(w);
    return false;
  }
  return tier2(w);
}

/**
 * Tier 3 (SPEC §4): for each undecided span and each end of its range,
 * assume it and propagate at tier 2; a contradiction excludes that value.
 * Repeat until a whole pass changes nothing.
 */
function tier3(w) {
  if (!tier2(w)) return false;
  const S = w.c.S;
  for (;;) {
    if (allDecided(w)) return true;
    let changed = false;
    for (let s = 0; s < S; s++) {
      if (w.lo[s] === w.hi[s]) continue;
      if (!probe(w, s, w.lo[s], w.lo[s])) {
        w.trials++;
        if (!commitLo(w, s, w.lo[s] + 1)) return false;
        changed = true;
        if (allDecided(w)) return true;
        if (w.lo[s] === w.hi[s]) continue;
      }
      if (!probe(w, s, w.hi[s], w.hi[s])) {
        w.trials++;
        if (!commitHi(w, s, w.hi[s] - 1)) return false;
        changed = true;
        if (allDecided(w)) return true;
      }
    }
    if (!changed) return true;
  }
}

// ---------------------------------------------------------------------------
// Tier 4 — search
// ---------------------------------------------------------------------------

/**
 * The span to branch on: the undecided span at the island with the least
 * freedom left (Σhi − n, the bridges it could still refuse), then the span
 * with the narrowest range, then the lowest id. Deterministic, and a tight
 * island propagates hardest.
 */
function pickSpan(w) {
  const c = w.c;
  let best = -1;
  let bestSlack = Infinity;
  let bestRange = 3;
  for (let i = 0; i < c.I; i++) {
    let sumHi = 0;
    let open = 0;
    for (let k = c.iOff[i]; k < c.iOff[i + 1]; k++) {
      const s = c.iAdj[k];
      sumHi += w.hi[s];
      if (w.lo[s] !== w.hi[s]) open++;
    }
    if (open === 0) continue;
    const slack = sumHi - c.num[i];
    if (slack > bestSlack) continue;
    for (let k = c.iOff[i]; k < c.iOff[i + 1]; k++) {
      const s = c.iAdj[k];
      const range = w.hi[s] - w.lo[s];
      if (range === 0) continue;
      if (slack < bestSlack || range < bestRange || (range === bestRange && s < best)) {
        best = s;
        bestSlack = slack;
        bestRange = range;
      }
    }
  }
  return best;
}

function searchNode(w, limit, maxNodes, collect) {
  if (w.nodes >= maxNodes) {
    w.capped = true;
    return;
  }
  w.nodes++;
  const s = pickSpan(w);
  if (s < 0) return;
  for (let v = w.lo[s]; v <= w.hi[s]; v++) {
    pushSnap(w);
    const ok = setLo(w, s, v) && setHi(w, s, v) && tier2(w);
    if (!ok) clearQueue(w);
    else if (allDecided(w)) record(w, collect);
    else searchNode(w, limit, maxNodes, collect);
    popSnap(w);
    if (w.count >= limit || w.capped) return;
  }
}

function record(w, collect) {
  w.count++;
  if (!w.first) w.first = Uint8Array.from(w.lo);
  if (collect) w.found.push(Uint8Array.from(w.lo));
}

/** Count solutions from the current (propagated, consistent) bounds. */
function runSearch(w, limit, maxNodes, collect) {
  w.count = 0;
  w.first = null;
  w.found = [];
  w.nodes = 0;
  w.capped = false;
  if (allDecided(w)) {
    // tier2 only returns true on a decided board when it is connected
    record(w, collect);
  } else if (limit > 0) {
    searchNode(w, limit, maxNodes, collect);
  }
}

// ---------------------------------------------------------------------------
// Setting up
// ---------------------------------------------------------------------------

function checkBounds(c, arr, name) {
  if (arr === undefined || arr === null) return;
  if (arr.length !== c.S) throw new Error(`solve: opts.${name} needs one entry per span (${c.S}), got ${arr.length}`);
}

/**
 * Fresh bounds: lo 0, hi min(2, n_a, n_b), narrowed by opts.lo / opts.hi.
 * Returns false when the given bounds are already contradictory.
 */
function reset(w, opts) {
  const c = w.c;
  w.depth = 0;
  w.steps = 0;
  w.seals = 0;
  w.cuts = 0;
  w.trials = 0;
  w.nodes = 0;
  w.capped = false;
  w.qHead = 0;
  w.qTail = 0;
  w.inQueue.fill(0);
  w.lo.fill(0);
  for (let s = 0; s < c.S; s++) {
    w.hi[s] = opts.hi ? Math.min(c.top[s], opts.hi[s]) : c.top[s];
  }
  for (let i = 0; i < c.I; i++) push(w, i);
  let ok = true;
  if (opts.lo) {
    for (let s = 0; s < c.S && ok; s++) {
      if (opts.lo[s] > 0) ok = setLo(w, s, opts.lo[s]);
    }
  }
  if (!ok) clearQueue(w);
  return ok;
}

function result(w, status, tier) {
  return {
    status,
    lo: Uint8Array.from(w.lo),
    hi: Uint8Array.from(w.hi),
    tier,
    steps: w.steps,
    seals: w.seals,
    cuts: w.cuts,
    trials: w.trials,
    nodes: w.nodes,
  };
}

// ---------------------------------------------------------------------------
// The public API — SPEC §4
// ---------------------------------------------------------------------------

/**
 * Bounds from a player's board (SPEC §4): lo = the bridges drawn, hi = 0 on a
 * block, otherwise the span's own ceiling min(2, n_a, n_b).
 *
 * @param {object} board
 * @param {{bridges: Uint8Array, blocks: Uint8Array}} state
 * @returns {{lo: Uint8Array, hi: Uint8Array}}
 */
export function boundsOf(board, state) {
  const c = compile(board);
  const lo = Uint8Array.from(state.bridges);
  const hi = new Uint8Array(c.S);
  for (let s = 0; s < c.S; s++) hi[s] = state.blocks[s] ? 0 : c.top[s];
  return { lo, hi };
}

/**
 * What tier 2 would fire on these bounds, without firing it — for the hint
 * (SPEC §7.2), so that what the hint says and what the solver does are one
 * piece of code. The bounds should be a tier-1 fixpoint, as the solver's
 * always are when it gets here.
 *
 * @param {object} board
 * @param {ArrayLike<number>} lo
 * @param {ArrayLike<number>} hi
 * @returns {{ok:boolean, seals:{s:number, v:number}[], cuts:number[]}}
 *          `ok` false: a sealed group or a split board — a contradiction;
 *          each seal excludes `v` (the span's hi) from span `s`; each cut
 *          span must carry a bridge
 */
export function isolationFirings(board, lo, hi) {
  const c = compile(board);
  checkBounds(c, lo, 'lo');
  checkBounds(c, hi, 'hi');
  const w = workspace(c);
  try {
    w.lo.set(lo);
    w.hi.set(hi);
    const seals = [];
    const cuts = [];
    const found = findSeals(w);
    if (found < 0) return { ok: false, seals, cuts };
    for (let k = 0; k < found; k++) seals.push({ s: w.fire[k], v: w.hi[w.fire[k]] });
    if (findCuts(w) < 0) return { ok: false, seals, cuts };
    for (let s = 0; s < c.S; s++) if (w.isBridge[s] && w.lo[s] === 0) cuts.push(s);
    return { ok: true, seals, cuts };
  } finally {
    release(w);
  }
}

/**
 * Solve as far as the given tiers reach (SPEC §4).
 *
 * @param {object} board
 * @param {object} [opts]
 * @param {number} [opts.maxTier] 1…4, default 4
 * @param {ArrayLike<number>} [opts.lo] partial lower bounds to start from
 * @param {ArrayLike<number>} [opts.hi] partial upper bounds to start from
 * @param {number} [opts.maxSolutions] tier 4 stops counting here, default 2
 * @param {number} [opts.maxNodes] tier 4's node ceiling
 * @returns {{status:'solved'|'unsolved'|'contradiction', lo:Uint8Array,
 *            hi:Uint8Array, tier:number, steps:number, seals:number,
 *            cuts:number, trials:number, nodes:number,
 *            solutions?:number, capped?:boolean}}
 *          On a tier-4 'solved', lo = hi = the first solution found and
 *          `solutions` says how many there were (up to maxSolutions).
 */
export function solve(board, opts = {}) {
  const maxTier = opts.maxTier ?? 4;
  if (!Number.isInteger(maxTier) || maxTier < 1 || maxTier > 4) {
    throw new Error(`solve: maxTier must be 1…4, got ${maxTier}`);
  }
  const c = compile(board);
  checkBounds(c, opts.lo, 'lo');
  checkBounds(c, opts.hi, 'hi');
  const w = workspace(c);
  try {
    if (!reset(w, opts) || !fixpoint(w)) return result(w, 'contradiction', 1);
    if (allDecided(w)) return result(w, loConnected(w) ? 'solved' : 'contradiction', 1);
    if (maxTier >= 2) {
      if (!tier2(w)) return result(w, 'contradiction', 2);
      if (allDecided(w)) return result(w, 'solved', 2);
    }
    if (maxTier >= 3) {
      if (!tier3(w)) return result(w, 'contradiction', 3);
      if (allDecided(w)) return result(w, 'solved', 3);
    }
    if (maxTier >= 4) {
      const kept = result(w, 'unsolved', 4);
      runSearch(w, opts.maxSolutions ?? 2, opts.maxNodes ?? DEFAULT_MAX_NODES, false);
      kept.nodes = w.nodes;
      kept.capped = w.capped;
      kept.solutions = w.count;
      if (w.first) {
        kept.status = 'solved';
        kept.lo = Uint8Array.from(w.first);
        kept.hi = Uint8Array.from(w.first);
      } else if (!w.capped) {
        kept.status = 'contradiction';
      }
      return kept;
    }
    return result(w, 'unsolved', maxTier);
  } finally {
    release(w);
  }
}

/**
 * Tier 4 on its own — the search, with tier 2 at every node (SPEC §4).
 *
 * @param {object} board
 * @param {object} [opts]
 * @param {number} [opts.maxSolutions] stop counting here, default 2
 * @param {number} [opts.maxNodes] give up after this many nodes, default none
 * @param {number} [opts.prepare] 2 (default) or 3: propagate to this tier
 *        before branching. Sound either way; 2 keeps the oracle independent
 *        of tier 3
 * @param {boolean} [opts.collect] keep every solution found
 * @param {ArrayLike<number>} [opts.lo] partial bounds
 * @param {ArrayLike<number>} [opts.hi]
 * @returns {{count:number, capped:boolean, nodes:number,
 *            solution:Uint8Array|null, solutions:Uint8Array[]}}
 */
export function searchSolutions(board, opts = {}) {
  const c = compile(board);
  checkBounds(c, opts.lo, 'lo');
  checkBounds(c, opts.hi, 'hi');
  const limit = opts.maxSolutions ?? 2;
  const maxNodes = opts.maxNodes ?? Infinity;
  const w = workspace(c);
  try {
    let ok = reset(w, opts);
    if (ok) ok = (opts.prepare ?? 2) >= 3 ? tier3(w) : tier2(w);
    if (!ok) return { count: 0, capped: false, nodes: 0, solution: null, solutions: [] };
    runSearch(w, limit, maxNodes, opts.collect === true);
    return {
      count: w.count, capped: w.capped, nodes: w.nodes, solution: w.first, solutions: w.found,
    };
  } finally {
    release(w);
  }
}

/**
 * How many solutions, up to `limit` (SPEC §4) — the uniqueness oracle. The
 * generator's definition of "unique" is `countSolutions(board, 2) === 1`.
 * Exhaustive: no node ceiling, so the answer is never a guess.
 *
 * @param {object} board
 * @param {number} [limit]
 * @returns {number}
 */
export function countSolutions(board, limit = 2) {
  return searchSolutions(board, { maxSolutions: limit }).count;
}

/**
 * `grade`, plus what the solve cost — the generator's difficulty metrics,
 * measured from the solve rather than guessed (SPEC §5).
 *
 * @param {object} board
 * @param {object} [opts] `maxNodes` for the tier-4 search
 * @returns {{tier:1|2|3|4|null, steps:number, seals:number, cuts:number,
 *            trials:number, nodes:number, solutions:number, capped:boolean}}
 */
export function gradeDetailed(board, opts = {}) {
  const r = solve(board, { maxTier: 4, maxSolutions: 2, maxNodes: opts.maxNodes ?? DEFAULT_MAX_NODES });
  const out = {
    tier: null,
    steps: r.steps,
    seals: r.seals,
    cuts: r.cuts,
    trials: r.trials,
    nodes: r.nodes,
    solutions: 0,
    capped: r.capped === true,
  };
  if (r.status === 'solved' && r.tier <= 3) {
    // Tiers 1–3 only tighten bounds that hold in every solution, so a board
    // they squeeze to one valid assignment has exactly one answer.
    out.tier = r.tier;
    out.solutions = 1;
  } else if (r.tier === 4) {
    out.solutions = r.solutions ?? 0;
    if (!out.capped && out.solutions === 1) out.tier = 4;
  }
  return out;
}

/**
 * The lowest tier that solves this board, or null if it does not have exactly
 * one solution, or the search ran out of nodes before it could tell (SPEC §4).
 *
 * @param {object} board
 * @param {object} [opts]
 * @returns {1|2|3|4|null}
 */
export function grade(board, opts = {}) {
  return gradeDetailed(board, opts).tier;
}
