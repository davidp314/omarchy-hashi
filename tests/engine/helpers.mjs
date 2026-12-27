// Shared test helpers. Not a test file — `npm test` globs test/*.test.js.
//
// Everything here is written from the island list alone, independently of
// engine/board.mjs, engine/engine.mjs and engine/solver.mjs, so that a test can check one
// of those against something that does not share its bugs. The star is
// `enumerateSolutions`: a dumb exhaustive walk over every assignment of 0, 1
// or 2 bridges to every span, which is the uniqueness oracle for the oracle.
//
// The geometry here is deliberately done a *different* way from board.js:
// board.js finds spans by walking the lattice and crossings by shared lattice
// points; this file finds spans by comparing every pair of islands and
// crossings by interval arithmetic. Two methods agreeing is worth more than
// one method checked against itself.

/** Islands sorted row-major, the order board.js promises (SPEC §2). */
export function sortIslands(islands) {
  return islands.map((i) => ({ r: i.r, c: i.c, n: i.n }))
    .sort((p, q) => (p.r - q.r) || (p.c - q.c));
}

/**
 * Every span, by brute force over pairs: two islands in one row (or column)
 * with no island strictly between them. `a` is the left / top island.
 * Sorted by (a, b), with ids as row-major island indices.
 *
 * @returns {{a:number, b:number, dir:'h'|'v'}[]}
 */
export function naiveSpans(islands) {
  const isl = sortIslands(islands);
  const out = [];
  for (let a = 0; a < isl.length; a++) {
    for (let b = a + 1; b < isl.length; b++) {
      const p = isl[a];
      const q = isl[b];
      let dir = null;
      if (p.r === q.r) dir = 'h';
      else if (p.c === q.c) dir = 'v';
      else continue;
      let blocked = false;
      for (let k = 0; k < isl.length && !blocked; k++) {
        if (k === a || k === b) continue;
        const m = isl[k];
        if (dir === 'h' && m.r === p.r && m.c > Math.min(p.c, q.c) && m.c < Math.max(p.c, q.c)) blocked = true;
        if (dir === 'v' && m.c === p.c && m.r > Math.min(p.r, q.r) && m.r < Math.max(p.r, q.r)) blocked = true;
      }
      if (!blocked) out.push({ a, b, dir });
    }
  }
  out.sort((x, y) => (x.a - y.a) || (x.b - y.b));
  return out;
}

/**
 * Do two spans cross? Interval arithmetic: an h span and a v span cross when
 * the v span's column lies strictly inside the h span's columns and the h
 * span's row strictly inside the v span's rows. Strictly, because touching at
 * an island is a shared endpoint, not a crossing.
 */
export function naiveCross(islands, s, t) {
  const isl = sortIslands(islands);
  if (s.dir === t.dir) return false;
  const h = s.dir === 'h' ? s : t;
  const v = s.dir === 'h' ? t : s;
  const row = isl[h.a].r;
  const c0 = Math.min(isl[h.a].c, isl[h.b].c);
  const c1 = Math.max(isl[h.a].c, isl[h.b].c);
  const col = isl[v.a].c;
  const r0 = Math.min(isl[v.a].r, isl[v.b].r);
  const r1 = Math.max(isl[v.a].r, isl[v.b].r);
  return col > c0 && col < c1 && row > r0 && row < r1;
}

/**
 * Every solution of a puzzle by exhaustive search — the uniqueness oracle,
 * sharing no code with engine/. Each solution is a Uint8Array over
 * `naiveSpans(islands)`'s order (which the board tests prove is board.js's
 * order too).
 *
 * It assigns spans in order and prunes only on the two things that are
 * obviously safe: an island over its number, and an island whose spans are
 * all assigned but which is under its number. Crossings and connectivity are
 * checked directly. Fine for a dozen-odd spans; hopeless for a real board,
 * which is all it is ever asked for.
 *
 * @param {{r:number, c:number, n:number}[]} islands
 * @param {object} [opts]
 * @param {number} [opts.limit] stop after this many
 * @param {(Uint8Array|null)} [opts.lo] per-span lower bounds to respect
 * @param {(Uint8Array|null)} [opts.hi] per-span upper bounds to respect
 * @returns {Uint8Array[]}
 */
export function enumerateSolutions(islands, opts = {}) {
  const limit = opts.limit ?? Infinity;
  const isl = sortIslands(islands);
  const spans = naiveSpans(islands);
  const S = spans.length;
  const I = isl.length;
  const sum = new Int32Array(I);
  const lastSpan = new Int32Array(I).fill(-1);
  for (let s = 0; s < S; s++) {
    lastSpan[spans[s].a] = s;
    lastSpan[spans[s].b] = s;
  }
  const cross = [];
  for (let s = 0; s < S; s++) {
    cross.push([]);
    for (let t = 0; t < s; t++) if (naiveCross(islands, spans[s], spans[t])) cross[s].push(t);
  }
  // An island with no span at all can never be satisfied.
  for (let i = 0; i < I; i++) if (lastSpan[i] < 0 && isl[i].n > 0) return [];

  const val = new Uint8Array(S);
  const found = [];

  const connected = () => {
    if (I <= 1) return true;
    const parent = Array.from({ length: I }, (_, k) => k);
    const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    for (let s = 0; s < S; s++) {
      if (val[s] > 0) parent[find(spans[s].a)] = find(spans[s].b);
    }
    const root = find(0);
    for (let i = 1; i < I; i++) if (find(i) !== root) return false;
    return true;
  };

  const walk = (s) => {
    if (found.length >= limit) return;
    if (s === S) {
      if (connected()) found.push(Uint8Array.from(val));
      return;
    }
    const { a, b } = spans[s];
    const top = Math.min(2, isl[a].n, isl[b].n);
    for (let v = 0; v <= top; v++) {
      if (opts.lo && v < opts.lo[s]) continue;
      if (opts.hi && v > opts.hi[s]) continue;
      if (v > 0 && cross[s].some((t) => val[t] > 0)) continue;
      sum[a] += v;
      sum[b] += v;
      val[s] = v;
      let ok = sum[a] <= isl[a].n && sum[b] <= isl[b].n;
      if (ok && lastSpan[a] === s && sum[a] !== isl[a].n) ok = false;
      if (ok && lastSpan[b] === s && sum[b] !== isl[b].n) ok = false;
      if (ok) walk(s + 1);
      sum[a] -= v;
      sum[b] -= v;
      val[s] = 0;
      if (found.length >= limit) return;
    }
  };
  walk(0);
  return found;
}

/**
 * Is this assignment a solution? Written from the island list alone, the way
 * enumerateSolutions judges one, so engine tests can check isSolved against it.
 */
export function isSolutionNaive(islands, values) {
  const isl = sortIslands(islands);
  const spans = naiveSpans(islands);
  const sum = new Int32Array(isl.length);
  for (let s = 0; s < spans.length; s++) {
    if (values[s] > 2) return false;
    sum[spans[s].a] += values[s];
    sum[spans[s].b] += values[s];
    for (let t = 0; t < s; t++) {
      if (values[s] > 0 && values[t] > 0 && naiveCross(islands, spans[s], spans[t])) return false;
    }
  }
  for (let i = 0; i < isl.length; i++) if (sum[i] !== isl[i].n) return false;
  return enumerateSolutions(islands, { lo: values, hi: values, limit: 1 }).length === 1;
}

// ---------------------------------------------------------------------------
// Random small puzzles, made without engine/generator.mjs
// ---------------------------------------------------------------------------

/** mulberry32, restated so the helpers do not even share the rng. */
export function testRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A random island layout on a rows × cols lattice: `count` islands, never two
 * orthogonally adjacent, numbers left at 0 for the caller to fill.
 */
export function randomLayout(rng, rows, cols, count) {
  const taken = new Set();
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < 2000) {
    const r = Math.floor(rng() * rows);
    const c = Math.floor(rng() * cols);
    const key = (rr, cc) => `${rr},${cc}`;
    if (taken.has(key(r, c))) continue;
    if (taken.has(key(r - 1, c)) || taken.has(key(r + 1, c))
      || taken.has(key(r, c - 1)) || taken.has(key(r, c + 1))) continue;
    taken.add(key(r, c));
    out.push({ r, c, n: 0 });
  }
  return sortIslands(out);
}

/**
 * A random layout whose islands line up: each new island is placed two or
 * more steps from an existing one, due north, east, south or west of it. A
 * uniform layout almost never connects (5 in 150 on a 5×5, measured), which
 * would leave the soundness tests with nothing to test.
 */
export function alignedLayout(rng, rows, cols, count) {
  const taken = new Set();
  const key = (r, c) => `${r},${c}`;
  const free = (r, c) => r >= 0 && c >= 0 && r < rows && c < cols && !taken.has(key(r, c))
    && !taken.has(key(r - 1, c)) && !taken.has(key(r + 1, c))
    && !taken.has(key(r, c - 1)) && !taken.has(key(r, c + 1));
  const out = [{ r: Math.floor(rng() * rows), c: Math.floor(rng() * cols), n: 0 }];
  taken.add(key(out[0].r, out[0].c));
  let guard = 0;
  while (out.length < count && guard++ < 4000) {
    const from = out[Math.floor(rng() * out.length)];
    const [dr, dc] = [[-1, 0], [0, 1], [1, 0], [0, -1]][Math.floor(rng() * 4)];
    const dist = 2 + Math.floor(rng() * 3);
    const r = from.r + dr * dist;
    const c = from.c + dc * dist;
    if (!free(r, c)) continue;
    taken.add(key(r, c));
    out.push({ r, c, n: 0 });
  }
  return sortIslands(out);
}

/**
 * A random small puzzle that has at least one solution: an aligned layout, a
 * random non-crossing connected bridge set on it (a spanning tree grown in
 * random order plus a few extra spans), numbers read off. Usually it has
 * several solutions, which is exactly what a soundness test wants: bounds
 * must contain *every* one of them, not just the one we drew.
 *
 * @returns {{spec:{rows:number, cols:number}, islands:object[], planted:Uint8Array}|null}
 */
export function randomPuzzle(rng, rows, cols, count, extra = 0.3) {
  const isl = alignedLayout(rng, rows, cols, count);
  if (isl.length < 2) return null;
  const spans = naiveSpans(isl);
  const S = spans.length;
  const order = Array.from({ length: S }, (_, k) => k);
  for (let k = S - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [order[k], order[j]] = [order[j], order[k]];
  }
  const val = new Uint8Array(S);
  const parent = Array.from({ length: isl.length }, (_, k) => k);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const crossesChosen = (s) => {
    for (let t = 0; t < S; t++) if (val[t] > 0 && naiveCross(isl, spans[s], spans[t])) return true;
    return false;
  };
  for (const s of order) {
    const ra = find(spans[s].a);
    const rb = find(spans[s].b);
    if (ra === rb || crossesChosen(s)) continue;
    parent[ra] = rb;
    val[s] = rng() < 0.4 ? 2 : 1;
  }
  for (const s of order) {
    if (val[s] > 0 || rng() >= extra || crossesChosen(s)) continue;
    val[s] = rng() < 0.4 ? 2 : 1;
  }
  const root = find(0);
  for (let i = 1; i < isl.length; i++) if (find(i) !== root) return null;
  const islands = isl.map((p) => ({ r: p.r, c: p.c, n: 0 }));
  for (let s = 0; s < S; s++) {
    islands[spans[s].a].n += val[s];
    islands[spans[s].b].n += val[s];
  }
  return { spec: { rows, cols }, islands, planted: val };
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

/**
 * Read a picture into islands: one character per lattice point, a digit 1–8
 * for an island, anything else for water.
 *
 *   islandsFromPicture(['2.3',
 *                       '...',
 *                       '1.2'])
 */
export function islandsFromPicture(rows) {
  const cols = rows[0].length;
  const islands = [];
  for (let r = 0; r < rows.length; r++) {
    if (rows[r].length !== cols) throw new Error('ragged picture');
    for (let c = 0; c < cols; c++) {
      const ch = rows[r][c];
      if (ch >= '1' && ch <= '8') islands.push({ r, c, n: Number(ch) });
    }
  }
  return { spec: { rows: rows.length, cols }, islands };
}

// ---------------------------------------------------------------------------
// Hand fixtures, checked by enumerateSolutions in the tests rather than taken
// on faith.
// ---------------------------------------------------------------------------

/**
 * A 5×5 ring of eight islands round an empty middle, where the long vertical
 * span (1–6) and the long horizontal one (3–4) cross. Exactly one solution,
 * and it uses the vertical one:
 *
 *     3 — 4 — 2          spans in id order:
 *     ‖   ‖   |          0:0–1  1:0–3  2:1–2  3:1–6  4:2–4
 *     3 --+-- 2          5:3–4  6:3–5  7:4–7  8:5–6  9:6–7
 *     |   ‖   |
 *     2 — 3   1          solution 1 2 1 2 1 0 1 1 1 0
 */
export function fixtureRing() {
  const { spec, islands } = islandsFromPicture([
    '3.4.2',
    '.....',
    '3...2',
    '.....',
    '2.3.1',
  ]);
  return { spec, islands, solution: Uint8Array.from([1, 2, 1, 2, 1, 0, 1, 1, 1, 0]) };
}

/** The same ring with every number 2 or 3: three solutions. */
export function fixtureRingAmbiguous() {
  return islandsFromPicture([
    '2.3.2',
    '.....',
    '2...2',
    '.....',
    '2.3.2',
  ]);
}

/** The span id joining two islands given by position, or −1. For tests. */
export function spanBetween(board, p, q) {
  const id = (pt) => board.islands.findIndex((i) => i.r === pt[0] && i.c === pt[1]);
  const a = id(p);
  const b = id(q);
  return board.spans.findIndex((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
}

/** The island id at a lattice point, or −1. */
export function islandAt(board, r, c) {
  return board.islands.findIndex((i) => i.r === r && i.c === c);
}
