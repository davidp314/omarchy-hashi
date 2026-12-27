// Hashi: the generator. SPEC.md §5 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Every random
// choice comes from mulberry32 seeded off `seed`, so `generate` is a function
// of its arguments: an id names a puzzle for ever, on any device.
//
// The pipeline, once per attempt:
//
//   grow islands and bridges together → add cycle bridges → number each
//   island by its bridge count → grade (which proves uniqueness) → keep, or
//   try the next sub-seed
//
// Growing the answer and the islands together is what makes the answer legal
// by construction: a bridge is laid only along water no other bridge uses, an
// island is placed only where no bridge runs and no island is next door, so
// the grown layout always satisfies §1's rules 1–5. What it does not promise
// is uniqueness — an even cycle of bridges can often be re-weighted (+1, −1,
// +1, −1 …) without changing a single number — so every attempt is graded,
// and an attempt the solver cannot prove unique is thrown away. Nothing is
// shipped on the strength of how it was built.

import { makeBoard, mulberry32, subSeed, randInt } from './board.mjs';
import { gradeDetailed, searchSolutions } from './solver.mjs';
import { formatId, tierOf, difficultyOfTier, DIFFICULTIES } from './ids.mjs';

/**
 * Attempts before settling for the closest grade (SPEC §5). An attempt costs
 * 0.04–0.6 ms (5×5 to 20×20, measured), so this is cheap; it is sized for the
 * thinnest band, Hard on a 5×5, which hits on 1.0 % of attempts: 1000 miss
 * for 4 seeds in 100 000 (400 missed 2 %). Every other offered band hits
 * within a few dozen attempts. Only an Expert request — hidden by the UI,
 * never hit (SPEC §5.1) — always spends the whole budget: 0.6 s on a 20×20.
 */
export const MAX_ATTEMPTS = 1000;

/** The tier-4 search's node ceiling while grading an attempt. */
const GRADE_MAX_NODES = 50000;

/**
 * How each difficulty grows its answer. Chosen by measurement (SPEC §5:
 * 270 profiles × 150 seeds × 7 sizes, then the finalists at 1000 seeds).
 *
 *   density     islands per lattice point, the target to grow to (growth
 *               usually stalls first, at 0.18–0.26: bridges fence it in)
 *   doubles     the chance a new bridge is a double
 *   join        the chance a walk that runs into an island in line bridges
 *               to it — each such bridge closes a cycle in the answer
 *   cycles      the chance an unbridged, uncrossed span gets a bridge after
 *               growing — more cycles
 *   reach       the longest step to a new island, as a fraction of the
 *               board's side (at least 2 lattice steps)
 *
 * What the numbers do: doubles are counting's raw material (a 3 in a corner,
 * a 6 on an edge), so many doubles make Easy and few make the solver reach
 * for isolation. Cycles are what make an answer ambiguous — an even cycle
 * can be re-weighted without changing any number — so the harder profiles
 * grow trees, which come out unique three times as often, and get their
 * difficulty from the long unbridged spans a tree leaves behind.
 */
const PROFILES = Object.freeze({
  easy: Object.freeze({ density: 0.3, doubles: 0.6, join: 0.1, cycles: 0.15, reach: 0.8 }),
  medium: Object.freeze({ density: 0.35, doubles: 0.1, join: 0, cycles: 0, reach: 0.5 }),
  hard: Object.freeze({ density: 0.3, doubles: 0.15, join: 0, cycles: 0.1, reach: 0.4 }),
  // Tier 4 was never seen (SPEC §5.1), so Expert grows Hard's way and ships
  // the Hard it finds, labelled honestly.
  expert: Object.freeze({ density: 0.3, doubles: 0.15, join: 0, cycles: 0.1, reach: 0.4 }),
});

const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
const H = 1;
const V = 2;

// ---------------------------------------------------------------------------
// Growing — SPEC §5 step 1
// ---------------------------------------------------------------------------

/**
 * Grow islands and the bridges between them (SPEC §5 step 1). Returns the islands
 * in placement order and the bridges as {a, b, k} over those indices.
 */
function grow(spec, rng, profile) {
  const { rows, cols } = spec;
  const P = rows * cols;
  const at = new Int32Array(P).fill(-1); // island index at a point
  const occ = new Uint8Array(P); // H or V where a bridge runs
  const isl = [];
  const bridges = [];
  const maxStep = Math.max(2, Math.round(profile.reach * Math.max(rows, cols)));
  const target = Math.max(2, Math.round(profile.density * P));

  const free = (r, c) => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) return false;
    const p = r * cols + c;
    if (at[p] >= 0 || occ[p]) return false;
    // never next to another island: there must be water to draw on
    if (r > 0 && at[p - cols] >= 0) return false;
    if (r < rows - 1 && at[p + cols] >= 0) return false;
    if (c > 0 && at[p - 1] >= 0) return false;
    if (c < cols - 1 && at[p + 1] >= 0) return false;
    return true;
  };
  const place = (r, c) => {
    at[r * cols + c] = isl.length;
    isl.push({ r, c });
    return isl.length - 1;
  };
  const lay = (a, b, path, dir) => {
    const k = rng() < profile.doubles ? 2 : 1;
    for (const p of path) occ[p] = dir;
    bridges.push({ a, b, k });
  };
  // A pair already joined has its path occupied, so a walk can never reach
  // it twice; this is the belt to that pair of braces.
  const joinedPair = (a, b) => bridges.some((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));

  place(randInt(rng, rows), randInt(rng, cols));
  const budget = 30 * target;
  for (let tries = 0; tries < budget && isl.length < target; tries++) {
    const from = randInt(rng, isl.length);
    const d = randInt(rng, 4);
    const [dr, dc] = DIRS[d];
    const len = 2 + randInt(rng, maxStep - 1);
    const { r, c } = isl[from];
    const path = [];
    let ok = true;
    let hit = -1;
    for (let step = 1; step <= len; step++) {
      const rr = r + dr * step;
      const cc = c + dc * step;
      if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) {
        ok = false;
        break;
      }
      const p = rr * cols + cc;
      if (at[p] >= 0) {
        hit = at[p]; // an island in line: join it instead
        break;
      }
      if (occ[p]) {
        ok = false; // a bridge in the way: crossing it is not allowed
        break;
      }
      if (step < len) path.push(p);
    }
    if (!ok) continue;
    const dir = dr === 0 ? H : V;
    if (hit >= 0) {
      // Joining an island the walk ran into closes a cycle in the answer.
      // Always joining makes nearly every span a bridge (85 % on a 9×9,
      // measured), so it is a dial, not a rule.
      if (path.length === 0 || rng() >= profile.join) continue;
      if (joinedPair(from, hit)) continue;
      lay(from, hit, path, dir);
      continue;
    }
    const rr = r + dr * len;
    const cc = c + dc * len;
    if (!free(rr, cc)) continue;
    const to = place(rr, cc);
    lay(from, to, path, dir);
  }

  // Cycle bridges (SPEC §5 step 1): every pair of islands that face each other
  // across open water, in a seeded order, may get a bridge too.
  const joined = new Set(bridges.map((b) => (b.a < b.b ? `${b.a}:${b.b}` : `${b.b}:${b.a}`)));
  const extra = [];
  for (let a = 0; a < isl.length; a++) {
    for (const [dr, dc] of [[0, 1], [1, 0]]) {
      const path = [];
      let rr = isl[a].r + dr;
      let cc = isl[a].c + dc;
      let b = -1;
      while (rr < rows && cc < cols) {
        const p = rr * cols + cc;
        if (at[p] >= 0) {
          b = at[p];
          break;
        }
        path.push(p);
        rr += dr;
        cc += dc;
      }
      if (b < 0) continue;
      extra.push({ a, b, path, dir: dr === 0 ? H : V });
    }
  }
  // shuffle so the cycle bridges are not all at the top of the board
  for (let i = extra.length - 1; i > 0; i--) {
    const j = randInt(rng, i + 1);
    const t = extra[i];
    extra[i] = extra[j];
    extra[j] = t;
  }
  for (const e of extra) {
    const key = e.a < e.b ? `${e.a}:${e.b}` : `${e.b}:${e.a}`;
    if (joined.has(key)) continue;
    if (rng() >= profile.cycles) continue;
    if (e.path.some((p) => occ[p])) continue;
    joined.add(key);
    lay(e.a, e.b, e.path, e.dir);
  }
  return { isl, bridges };
}

/**
 * Number the islands and index the answer by the board's span ids (SPEC §5
 * step 2). Islands are re-sorted row-major, as `makeBoard` does.
 */
function numberAndBoard(spec, grown) {
  const n = new Array(grown.isl.length).fill(0);
  for (const b of grown.bridges) {
    n[b.a] += b.k;
    n[b.b] += b.k;
  }
  const islands = grown.isl.map((p, i) => ({ r: p.r, c: p.c, n: n[i] }));
  const board = makeBoard(spec, islands);
  const idAt = new Map();
  board.islands.forEach((p, i) => idAt.set(p.r * spec.cols + p.c, i));
  const toId = (k) => idAt.get(grown.isl[k].r * spec.cols + grown.isl[k].c);
  const spanOf = new Map();
  board.spans.forEach((s, i) => spanOf.set(`${s.a}:${s.b}`, i));
  const solution = new Uint8Array(board.spans.length);
  for (const b of grown.bridges) {
    const x = toId(b.a);
    const y = toId(b.b);
    const s = spanOf.get(x < y ? `${x}:${y}` : `${y}:${x}`);
    if (s === undefined) throw new Error('generate: a grown bridge is not a span — the grower is broken');
    solution[s] = b.k;
  }
  return { board, solution };
}

// ---------------------------------------------------------------------------
// generate — SPEC §5
// ---------------------------------------------------------------------------

function metricsOf(board, solution, graded, attempts) {
  const { rows, cols } = board.spec;
  const histogram = new Array(9).fill(0);
  for (const i of board.islands) histogram[i.n]++;
  let bridges = 0;
  let bridgedSpans = 0;
  let doubles = 0;
  for (const v of solution) {
    bridges += v;
    if (v > 0) bridgedSpans++;
    if (v === 2) doubles++;
  }
  return {
    tier: graded.tier,
    steps: graded.steps,
    seals: graded.seals,
    cuts: graded.cuts,
    trials: graded.trials,
    nodes: graded.nodes,
    islands: board.islands.length,
    spans: board.spans.length,
    density: board.islands.length / (rows * cols),
    histogram,
    bridges,
    bridgedSpans,
    doubleShare: bridgedSpans ? doubles / bridgedSpans : 0,
    cycles: bridgedSpans - board.islands.length + 1,
    attempts,
  };
}

/**
 * One attempt's grown board and planted answer, ungraded and unproved — for
 * the tests, which measure what the grower produces before
 * the grader throws anything away. Never ship one of these.
 *
 * @param {{rows:number, cols:number}} grid
 * @param {number} seed
 * @param {object} [profile] overrides, as `generate`'s `opts.profile`
 * @param {string} [difficulty] whose profile to start from, default 'easy'
 * @param {number} [attempt] which sub-seed, default 1
 * @returns {{board:object, solution:Uint8Array}|null}
 */
export function growOnce(grid, seed, profile = {}, difficulty = 'easy', attempt = 1) {
  const rng = mulberry32(subSeed(seed, `attempt:${difficulty}`, attempt));
  const grown = grow(grid, rng, Object.assign({}, PROFILES[difficulty], profile));
  if (grown.isl.length < 2) return null;
  return numberAndBoard(grid, grown);
}

/**
 * Make a puzzle (SPEC §5). Deterministic in its arguments.
 *
 * @param {object} args
 * @param {{rows:number, cols:number}} args.grid
 * @param {string} args.difficulty easy, medium, hard or expert
 * @param {number} args.seed a non-negative integer
 * @param {object} [args.opts] escape hatches for the bench: `maxAttempts`,
 *        `profile` (overrides PROFILES[difficulty] field by field)
 * @returns {{grid:{rows:number, cols:number}, islands:{r:number, c:number, n:number}[],
 *            solution:Uint8Array, id:string, seed:number, difficulty:string,
 *            gradedAs:string, attempts:number, metrics:object}}
 */
export function generate({ grid: spec, difficulty, seed, opts = {} }) {
  if (!DIFFICULTIES.includes(difficulty)) {
    throw new Error(`generate: unknown difficulty ${JSON.stringify(difficulty)}`);
  }
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error(`generate: seed must be a non-negative integer, got ${seed}`);
  }
  if (!spec || !Number.isInteger(spec.rows) || spec.rows < 1) throw new Error('generate: grid.rows must be a positive integer');
  if (!Number.isInteger(spec.cols) || spec.cols < 1) throw new Error('generate: grid.cols must be a positive integer');
  const grid = { rows: spec.rows, cols: spec.cols };
  const target = tierOf(difficulty);
  const profile = Object.assign({}, PROFILES[difficulty], opts.profile || {});
  const maxAttempts = opts.maxAttempts ?? MAX_ATTEMPTS;

  let best = null;
  let attempts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    const rng = mulberry32(subSeed(seed, `attempt:${difficulty}`, attempt));
    const grown = grow(grid, rng, profile);
    if (grown.isl.length < 2) continue;
    const { board, solution } = numberAndBoard(grid, grown);
    const graded = gradeDetailed(board, { maxNodes: GRADE_MAX_NODES });
    if (graded.tier === null) continue; // not proved unique: never shipped
    const candidate = { board, solution, graded, attempt };
    if (graded.tier === target) {
      best = candidate;
      break;
    }
    // Closest to the request; a tie goes to the harder one.
    if (!best) best = candidate;
    else {
      const d = Math.abs(graded.tier - target);
      const bd = Math.abs(best.graded.tier - target);
      if (d < bd || (d === bd && graded.tier > best.graded.tier)) best = candidate;
    }
  }

  if (!best) {
    throw new Error(`generate: no attempt on ${grid.rows}×${grid.cols} ${difficulty} seed ${seed} was provably unique in ${attempts} attempts`);
  }

  // The proof, made twice. `grade` already proved this board unique — tiers
  // 1–3 only tighten bounds that hold in every solution — but that proof is
  // only as good as tier 3's soundness. The exhaustive search below shares no
  // tier-3 code and has no node ceiling, and costs well under a millisecond
  // on a board tier 3 has already solved (measured), so
  // every puzzle that leaves this function has also been counted.
  const proof = searchSolutions(best.board, { maxSolutions: 2 });
  if (proof.count !== 1 || proof.capped) {
    throw new Error(`generate: ${formatId({ grid, difficulty, seed })} graded ${best.graded.tier} but the search counted ${proof.count} solutions — a solver bug, not shipped`);
  }
  if (!proof.solution.every((v, s) => v === best.solution[s])) {
    throw new Error(`generate: ${formatId({ grid, difficulty, seed })}: the search's one solution is not the grown one — a generator bug, not shipped`);
  }
  const metrics = metricsOf(best.board, best.solution, best.graded, attempts);
  metrics.proofNodes = proof.nodes;
  return {
    grid,
    islands: best.board.islands.map(({ r, c, n }) => ({ r, c, n })),
    solution: best.solution,
    id: formatId({ grid, difficulty, seed }),
    seed,
    difficulty,
    gradedAs: difficultyOfTier(best.graded.tier),
    attempts,
    metrics,
  };
}
