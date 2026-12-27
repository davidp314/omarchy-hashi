// Hashi: the board's topology. SPEC.md §2 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock.
//
// A board is islands on lattice points and the *spans* between them: the
// places a bridge could go. Everything downstream (engine, solver, hint, the
// UI's hit-testing) works in span ids, so this file is the only one that ever
// thinks about rows and columns. It is built once per puzzle and deep-frozen,
// which is what lets the solver cache its compiled form on the object.
//
// Geometry on a lattice is pleasantly discrete: two spans cross exactly when
// an h span and a v span pass through the same lattice point. A span's points
// are strictly between its islands, and an island never sits on another
// span's path (a span stops at the first island it meets), so "share a point"
// can never mean "touch at an end" — the shared-endpoint and T-junction cases
// fall out of the representation rather than needing a special case.

export * from './rng.mjs';

/** World units per lattice step (SPEC §2). */
export const CELL = 100;

/** World units of margin round the lattice, for the viewBox (SPEC §2). */
export const MARGIN = 60;

/** Direction indices into `islandDirs`: north, east, south, west. */
const N = 0;
const E = 1;
const S = 2;
const W = 3;

/** Freeze an object and everything reachable from it. */
function deepFreeze(x) {
  if (x === null || typeof x !== 'object' || Object.isFrozen(x)) return x;
  Object.freeze(x);
  for (const key of Object.keys(x)) deepFreeze(x[key]);
  return x;
}

function checkSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('makeBoard: needs a spec {rows, cols}');
  for (const name of ['rows', 'cols']) {
    const v = spec[name];
    if (!Number.isInteger(v) || v < 1) throw new Error(`makeBoard: ${name} must be a positive integer, got ${v}`);
  }
}

/**
 * Build a board (SPEC §2).
 *
 * @param {{rows:number, cols:number}} spec
 * @param {{r:number, c:number, n:number}[]} islands in any order
 * @returns {object} the deep-frozen board
 */
export function makeBoard(spec, islands) {
  checkSpec(spec);
  const { rows, cols } = spec;
  if (!Array.isArray(islands)) throw new Error('makeBoard: islands must be an array');

  // Islands, validated and sorted row-major. `at` maps a lattice point to its
  // island id, −1 for water.
  const list = islands.map((i) => ({ r: i.r, c: i.c, n: i.n }));
  for (const i of list) {
    if (!Number.isInteger(i.r) || !Number.isInteger(i.c) || i.r < 0 || i.c < 0 || i.r >= rows || i.c >= cols) {
      throw new Error(`makeBoard: island at (${i.r}, ${i.c}) is off the board`);
    }
    if (!Number.isInteger(i.n) || i.n < 1 || i.n > 8) {
      throw new Error(`makeBoard: the number on (${i.r}, ${i.c}) must be 1–8, got ${i.n}`);
    }
  }
  list.sort((p, q) => (p.r - q.r) || (p.c - q.c));
  const at = new Int32Array(rows * cols).fill(-1);
  for (let k = 0; k < list.length; k++) {
    const { r, c } = list[k];
    if (at[r * cols + c] >= 0) throw new Error(`makeBoard: two islands on the same point (${r}, ${c})`);
    at[r * cols + c] = k;
  }
  // Orthogonal neighbours leave no water to draw a bridge on. Checking east and
  // south of every island covers every adjacent pair once.
  for (const { r, c } of list) {
    if ((c + 1 < cols && at[r * cols + c + 1] >= 0) || (r + 1 < rows && at[(r + 1) * cols + c] >= 0)) {
      throw new Error(`makeBoard: islands adjacent at (${r}, ${c}) — there must be water between them`);
    }
  }

  const outIslands = list.map((i) => ({
    r: i.r, c: i.c, n: i.n, x: MARGIN + i.c * CELL, y: MARGIN + i.r * CELL,
  }));

  // Spans: from each island, walk east and then south to the first island.
  // Islands are visited row-major and east comes before south, and the east
  // neighbour always has a lower id than the south one (same row versus a
  // later row), so spans come out already sorted by (a, b).
  const spans = [];
  const islandDirs = list.map(() => [-1, -1, -1, -1]);
  for (let a = 0; a < list.length; a++) {
    const { r, c } = list[a];
    for (const [dir, dr, dc] of [['h', 0, 1], ['v', 1, 0]]) {
      const cells = [];
      let rr = r + dr;
      let cc = c + dc;
      let b = -1;
      while (rr < rows && cc < cols) {
        const k = at[rr * cols + cc];
        if (k >= 0) {
          b = k;
          break;
        }
        cells.push([rr, cc]);
        rr += dr;
        cc += dc;
      }
      if (b < 0) continue;
      const s = spans.length;
      spans.push({ a, b, dir, cells });
      if (dir === 'h') {
        islandDirs[a][E] = s;
        islandDirs[b][W] = s;
      } else {
        islandDirs[a][S] = s;
        islandDirs[b][N] = s;
      }
    }
  }

  const islandSpans = islandDirs.map((d) => d.filter((s) => s >= 0).sort((x, y) => x - y));

  // Crossings: each lattice point carries at most one h span (h spans in a
  // row are separated by islands) and at most one v span, so one pass that
  // records both is enough.
  const hAt = new Int32Array(rows * cols).fill(-1);
  const vAt = new Int32Array(rows * cols).fill(-1);
  for (let s = 0; s < spans.length; s++) {
    const grid = spans[s].dir === 'h' ? hAt : vAt;
    for (const [r, c] of spans[s].cells) grid[r * cols + c] = s;
  }
  const crossings = spans.map(() => []);
  for (let p = 0; p < rows * cols; p++) {
    if (hAt[p] >= 0 && vAt[p] >= 0) {
      crossings[hAt[p]].push(vAt[p]);
      crossings[vAt[p]].push(hAt[p]);
    }
  }
  for (const list2 of crossings) list2.sort((x, y) => x - y);

  return deepFreeze({
    spec: { rows, cols },
    cell: CELL,
    islands: outIslands,
    spans,
    islandSpans,
    islandDirs,
    crossings,
    bounds: { w: (cols - 1) * CELL + 2 * MARGIN, h: (rows - 1) * CELL + 2 * MARGIN },
  });
}
