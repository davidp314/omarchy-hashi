// engine/SPEC.md §4 (the solver and its four tiers) and §8 (monotone, sound) are the
// contract for engine/solver.mjs.
//
// The heart of this file is the cross-check against tests/engine/helpers.mjs's
// `enumerateSolutions`, which finds every solution by brute force and shares
// no code with the solver (not even the span geometry). Uniqueness is what
// makes a Hashi a puzzle rather than a mush, `grade` claims it from tiers 1–3
// without a search, and a propagator has plenty of room for an unsound rule
// that only bites on one board in a thousand — so on hundreds of small boards,
// most with several solutions, every tier's bounds must contain *every*
// solution. A tier that is sound on uniquely solvable boards only is not sound.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeBoard } from '../../engine/board.mjs';
import {
  solve, grade, gradeDetailed, countSolutions, searchSolutions, boundsOf, TIERS,
} from '../../engine/solver.mjs';
import { newState, setBridge, setBlock, isSolved } from '../../engine/engine.mjs';
import {
  enumerateSolutions, randomPuzzle, testRng, islandsFromPicture, spanBetween,
  fixtureRing, fixtureRingAmbiguous,
} from './helpers.mjs';

function boardOf(picture) {
  const { spec, islands } = islandsFromPicture(picture);
  return { board: makeBoard(spec, islands), islands };
}

/** Does every solution lie inside the bounds? */
function containsAll(lo, hi, sols) {
  for (const sol of sols) {
    for (let s = 0; s < sol.length; s++) if (sol[s] < lo[s] || sol[s] > hi[s]) return false;
  }
  return true;
}

describe('the tier names (SPEC §4)', () => {
  test('counting, isolation, trial, search', () => {
    assert.deepEqual(TIERS, ['counting', 'isolation', 'trial', 'search']);
    assert.ok(Object.isFrozen(TIERS));
  });
});

// ---------------------------------------------------------------------------
// Tier 1 — counting
// ---------------------------------------------------------------------------

describe('tier 1: counting (SPEC §4)', () => {
  const t1 = (board, opts = {}) => solve(board, { maxTier: 1, ...opts });

  test('starting bounds: lo 0, hi min(2, n_a, n_b)', () => {
    const { board } = boardOf(['1.3', '...', '2.4']);
    const r = solve(board, { maxTier: 1, lo: new Uint8Array(4), hi: Uint8Array.from([2, 2, 2, 2]) });
    // spans: 0:1–3 (top), 1:1–2 (left), 2:3–4 (right), 3:2–4 (bottom)
    assert.ok(r.hi[0] <= 1 && r.hi[1] <= 1, 'a span to a 1 carries at most one bridge');
  });

  test('3 in a corner: at least one bridge each way', () => {
    // 3 — 3       has two solutions (1/2 or 2/1 round the corners), so tier 1
    // |   |       can only say "at least one" on each of the 3's spans
    // 2 — 2
    const { board, islands } = boardOf(['3.3', '...', '2.2']);
    assert.ok(enumerateSolutions(islands).length >= 2);
    const r = t1(board);
    assert.equal(r.status, 'unsolved');
    const top = spanBetween(board, [0, 0], [0, 2]);
    const left = spanBetween(board, [0, 0], [2, 0]);
    assert.equal(r.lo[top], 1);
    assert.equal(r.lo[left], 1);
  });

  test('4 in a corner: two doubles, and the rest follows', () => {
    const { board, islands } = boardOf(['4.3', '...', '3.2']);
    assert.equal(enumerateSolutions(islands).length, 1);
    const r = t1(board);
    assert.equal(r.status, 'solved');
    assert.equal(r.tier, 1);
    assert.equal(r.lo[spanBetween(board, [0, 0], [0, 2])], 2);
    assert.equal(r.lo[spanBetween(board, [0, 0], [2, 0])], 2);
    assert.deepEqual([...r.lo], [...r.hi]);
  });

  test('an 8 takes four doubles', () => {
    const { board } = boardOf(['..2..', '.....', '2.8.2', '.....', '..2..']);
    const r = t1(board);
    assert.equal(r.status, 'solved');
    assert.deepEqual([...r.lo], [2, 2, 2, 2]);
  });

  test('a full island gets hi 0 on its other spans', () => {
    // On the ambiguous ring, give the top 3 a double west and a single east by
    // hand (opts.lo) — which one of its three solutions does — and its south
    // span must go to 0. The board stays consistent, so the test cannot pass
    // by way of a contradiction.
    const { spec, islands } = fixtureRingAmbiguous();
    const board = makeBoard(spec, islands);
    const west = spanBetween(board, [0, 0], [0, 2]);
    const east = spanBetween(board, [0, 2], [0, 4]);
    const south = spanBetween(board, [0, 2], [4, 2]);
    const lo = new Uint8Array(board.spans.length);
    lo[west] = 2;
    lo[east] = 1;
    const r = t1(board, { lo });
    assert.notEqual(r.status, 'contradiction');
    assert.equal(r.hi[south], 0);
  });

  test('a bridge on a span sets hi 0 on every span crossing it', () => {
    const { board } = boardOf(['3.4.2', '.....', '3...2', '.....', '2.3.1']);
    const v = spanBetween(board, [0, 2], [4, 2]);
    const h = spanBetween(board, [2, 0], [2, 4]);
    const lo = new Uint8Array(board.spans.length);
    lo[v] = 1;
    const r = t1(board, { lo });
    assert.equal(r.hi[h], 0);
  });

  test('lo > hi is a contradiction: over-full, and out of reach', () => {
    // The ambiguous ring has three solutions, so blank it is no contradiction.
    const { spec, islands } = fixtureRingAmbiguous();
    const board = makeBoard(spec, islands);
    assert.notEqual(t1(board).status, 'contradiction');
    const west = spanBetween(board, [0, 0], [0, 2]);
    const east = spanBetween(board, [0, 2], [0, 4]);
    const down = spanBetween(board, [0, 0], [2, 0]);
    const lo = new Uint8Array(board.spans.length);
    lo[west] = 2;
    lo[east] = 2; // the top 3 now has 4
    assert.equal(t1(board, { lo }).status, 'contradiction');
    const hi = Uint8Array.from(board.spans.map(() => 2));
    hi[west] = 0;
    hi[down] = 1; // the corner 2 can now take at most 1
    assert.equal(t1(board, { hi }).status, 'contradiction');
  });

  test('everything decided but in two pieces is a contradiction, not a solution', () => {
    // Two 1–1 pairs that cannot see each other: counting forces both bridges.
    const { board } = boardOf(['1.1...', '......', '...1.1']);
    assert.equal(board.spans.length, 2);
    const r = t1(board);
    assert.equal(r.status, 'contradiction');
  });

  test('a player state enters as lo = bridges, hi = 0 on a block (boundsOf)', () => {
    const { board } = boardOf(['3.4.2', '.....', '3...2', '.....', '2.3.1']);
    let st = newState(board);
    st = setBridge(board, st, 0, 1);
    st = setBlock(board, st, 9, true);
    const { lo, hi } = boundsOf(board, st);
    assert.equal(lo[0], 1);
    assert.equal(hi[9], 0);
    assert.equal(hi[0], 2);
    // and a span to the 1 at (4,4) never starts above 1
    assert.equal(hi[7], 1);
  });
});

// ---------------------------------------------------------------------------
// Tier 2 — isolation
// ---------------------------------------------------------------------------

describe('tier 2: isolation (SPEC §4)', () => {
  test('seal, 1–1: two 1s may not join each other', () => {
    const { board, islands } = boardOf(['1.1', '...', '2.2']);
    assert.equal(enumerateSolutions(islands).length, 1);
    const top = spanBetween(board, [0, 0], [0, 2]);
    assert.equal(solve(board, { maxTier: 1 }).hi[top], 1);
    const r = solve(board, { maxTier: 2 });
    assert.equal(r.status, 'solved');
    assert.equal(r.tier, 2);
    assert.equal(r.hi[top], 0);
    assert.equal(grade(board), 2);
  });

  test('seal, 2=2: two 2s may not double each other', () => {
    const { board, islands } = boardOf(['2.2', '...', '2.2']);
    assert.equal(enumerateSolutions(islands).length, 1);
    assert.equal(solve(board, { maxTier: 1 }).status, 'unsolved');
    const r = solve(board, { maxTier: 2 });
    assert.equal(r.status, 'solved');
    assert.deepEqual([...r.lo], [1, 1, 1, 1]);
  });

  test('a seal does not fire when the group would be the whole board', () => {
    const { board } = boardOf(['1.1']);
    const r = solve(board, { maxTier: 2 });
    assert.equal(r.status, 'solved');
    assert.deepEqual([...r.lo], [1]);
  });

  test('cut: the one span joining two halves must carry a bridge', () => {
    //  A . B          two rings of 2s and a 3, joined only by D–E
    //  . . .
    //  C . D
    //  . . |
    //  . . E . F
    //  . . . . .
    //  . . G . H
    const { board, islands } = boardOf([
      '2.2..',
      '.....',
      '2.3..',
      '.....',
      '..3.2',
      '.....',
      '..2.2',
    ]);
    const sols = enumerateSolutions(islands);
    assert.ok(sols.length >= 1);
    const de = spanBetween(board, [2, 2], [4, 2]);
    assert.equal(solve(board, { maxTier: 1 }).lo[de], 0, 'counting alone cannot see it');
    const r = solve(board, { maxTier: 2 });
    assert.ok(r.lo[de] >= 1);
    assert.ok(containsAll(r.lo, r.hi, sols));
  });

  test('a sealed group already on the board is a contradiction', () => {
    // The ambiguous ring, with a 1–1 pair hung below it. Bridge the pair by
    // hand: counting closes the pair's other spans and then stalls on the
    // ring (three solutions, so it cannot finish), and only isolation sees
    // that the pair is cut off.
    const { board } = boardOf([
      '2.3.2',
      '.....',
      '2...2',
      '.....',
      '2.3.2',
      '.....',
      '1.1..',
    ]);
    const lo = new Uint8Array(board.spans.length);
    lo[spanBetween(board, [6, 0], [6, 2])] = 1;
    assert.equal(solve(board, { maxTier: 1, lo }).status, 'unsolved');
    assert.equal(solve(board, { maxTier: 2, lo }).status, 'contradiction');
  });

  test('islands that can no longer reach each other are a contradiction', () => {
    const { board } = boardOf(['2.2', '...', '2.2']);
    const hi = Uint8Array.from([2, 2, 2, 2]);
    hi[spanBetween(board, [0, 0], [0, 2])] = 0;
    hi[spanBetween(board, [2, 0], [2, 2])] = 0;
    // left pair and right pair, nothing between them
    assert.equal(solve(board, { maxTier: 2, hi }).status, 'contradiction');
  });
});

// ---------------------------------------------------------------------------
// The brute-force cross-check — soundness of every tier (SPEC §4, §8)
// ---------------------------------------------------------------------------

/**
 * Random small puzzles, with their complete solution lists. The pruned
 * enumeration is cheap — measured at 2 ms worst for 36 spans — so the big
 * class goes well past where a hand-checked example could.
 */
const SMALL = { lattice: 4, minIslands: 4, moreIslands: 8, maxSpans: 17 };
const BIG = { lattice: 6, minIslands: 10, moreIslands: 14, maxSpans: 36 };

function corpus(seed, count, opts = {}) {
  const size = opts.size ?? SMALL;
  const rng = testRng(seed);
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 20) {
    const rows = size.lattice + Math.floor(rng() * 4);
    const cols = size.lattice + Math.floor(rng() * 4);
    const islands = size.minIslands + Math.floor(rng() * (opts.maxIslands ?? size.moreIslands));
    const p = randomPuzzle(rng, rows, cols, islands, rng() * 0.6);
    if (!p) continue;
    const board = makeBoard(p.spec, p.islands);
    if (board.spans.length > size.maxSpans) continue;
    if (opts.perturb) {
      // Nudge one number: usually leaves no solution at all, sometimes several.
      const k = Math.floor(rng() * p.islands.length);
      const n = p.islands[k].n + (rng() < 0.5 ? -1 : 1);
      if (n < 1 || n > 8) continue;
      p.islands[k].n = n;
    }
    const b = makeBoard(p.spec, p.islands);
    out.push({ board: b, islands: p.islands, sols: enumerateSolutions(p.islands) });
  }
  return out;
}

describe('every tier is sound against brute force (SPEC §4, §8)', () => {
  const planted = corpus(11, 260).concat(corpus(14, 300, { size: BIG }));
  const nudged = corpus(12, 120, { perturb: true }).concat(corpus(15, 200, { perturb: true, size: BIG }));
  const all = planted.concat(nudged);

  test('the corpus has range: unique, ambiguous and impossible boards', () => {
    const unique = all.filter((c) => c.sols.length === 1).length;
    const many = all.filter((c) => c.sols.length > 1).length;
    const none = all.filter((c) => c.sols.length === 0).length;
    assert.ok(unique >= 60, `unique ${unique}`);
    assert.ok(many >= 60, `ambiguous ${many}`);
    assert.ok(none >= 30, `impossible ${none}`);
  });

  for (const maxTier of [1, 2, 3]) {
    test(`tier ${maxTier}: bounds contain every solution; solved means one; contradiction means none`, () => {
      for (const { board, islands, sols } of all) {
        const r = solve(board, { maxTier });
        const where = JSON.stringify(islands);
        if (r.status === 'contradiction') {
          assert.equal(sols.length, 0, `tier ${maxTier} refuted a solvable board ${where}`);
          continue;
        }
        assert.ok(containsAll(r.lo, r.hi, sols), `tier ${maxTier} cut off a solution ${where}`);
        if (r.status === 'solved') {
          assert.equal(sols.length, 1, `tier ${maxTier} called a board with ${sols.length} solutions solved ${where}`);
          assert.deepEqual([...r.lo], [...sols[0]]);
          assert.deepEqual([...r.hi], [...sols[0]]);
        }
      }
    });
  }

  test('sound from partial bounds too: a random player board, right or wrong', () => {
    const rng = testRng(99);
    let checked = 0;
    for (const { board, islands, sols } of planted) {
      for (let k = 0; k < 3; k++) {
        // Some marks, drawn from a real solution half the time and at random
        // otherwise, so both consistent and inconsistent boards are tested.
        const S = board.spans.length;
        const base = sols.length && rng() < 0.5 ? sols[Math.floor(rng() * sols.length)] : null;
        const lo = new Uint8Array(S);
        const hi = Uint8Array.from(board.spans, () => 2);
        for (let s = 0; s < S; s++) {
          if (rng() < 0.3) {
            const v = base ? base[s] : Math.floor(rng() * 3);
            if (v === 0) hi[s] = 0;
            else lo[s] = Math.min(v, Math.floor(rng() * 2) + 1);
          }
        }
        const inside = enumerateSolutions(islands, { lo, hi });
        for (const maxTier of [1, 2, 3, 4]) {
          const r = solve(board, { maxTier, lo, hi });
          if (r.status === 'contradiction') {
            assert.equal(inside.length, 0, `tier ${maxTier} refuted ${JSON.stringify(islands)}`);
          } else if (maxTier < 4) {
            assert.ok(containsAll(r.lo, r.hi, inside), `tier ${maxTier} lost a solution from partial bounds`);
            if (r.status === 'solved') assert.equal(inside.length, 1);
          }
        }
        checked++;
      }
    }
    assert.ok(checked > 500);
  });

  test('tier 4 counts exactly what brute force counts (up to the limit)', () => {
    for (const { board, islands, sols } of all) {
      assert.equal(countSolutions(board, 50), Math.min(sols.length, 50), JSON.stringify(islands));
    }
  });

  test('searchSolutions collects the same solutions brute force finds', () => {
    for (const { board, sols } of planted.slice(0, 80)) {
      const found = searchSolutions(board, { maxSolutions: 100, collect: true });
      const key = (v) => [...v].join('');
      assert.deepEqual(found.solutions.map(key).sort(), sols.map(key).sort());
      for (const sol of found.solutions) {
        assert.equal(isSolved(board, { bridges: sol, blocks: new Uint8Array(sol.length) }), true);
      }
    }
  });

  test('grade is the lowest tier that solves, or null when not exactly one solution', () => {
    for (const { board, sols } of all) {
      const g = grade(board);
      if (sols.length !== 1) {
        assert.equal(g, null);
        continue;
      }
      assert.ok([1, 2, 3, 4].includes(g));
      for (let t = 1; t < g; t++) assert.notEqual(solve(board, { maxTier: t }).status, 'solved');
      if (g <= 3) assert.equal(solve(board, { maxTier: g }).status, 'solved');
    }
  });

  test('monotone: tier n+1 bounds are inside tier n bounds, and what n solves n+1 solves', () => {
    for (const { board } of all) {
      let prev = null;
      for (const maxTier of [1, 2, 3]) {
        const r = solve(board, { maxTier });
        if (prev && prev.status === 'contradiction') assert.equal(r.status, 'contradiction');
        if (prev && prev.status === 'solved') assert.equal(r.status, 'solved');
        if (prev && prev.status !== 'contradiction' && r.status !== 'contradiction') {
          for (let s = 0; s < r.lo.length; s++) {
            assert.ok(r.lo[s] >= prev.lo[s] && r.hi[s] <= prev.hi[s]);
          }
        }
        prev = r;
      }
    }
  });

  test('every tier is reached by some unique board: none of them is vacuous', () => {
    const seen = new Set();
    for (const { board, sols } of corpus(13, 400, { size: BIG })) {
      if (sols.length === 1) seen.add(grade(board));
    }
    for (const t of [1, 2, 3]) assert.ok(seen.has(t), `no small unique board needed tier ${t}: ${[...seen]}`);
  });
});

// ---------------------------------------------------------------------------
// The API around the tiers
// ---------------------------------------------------------------------------

describe('solve, grade, countSolutions: the API (SPEC §4)', () => {
  test('the ring fixture is unique and graded', () => {
    const f = fixtureRing();
    const board = makeBoard(f.spec, f.islands);
    assert.equal(countSolutions(board), 1);
    const g = grade(board);
    assert.ok(g >= 1 && g <= 4);
    const r = solve(board);
    assert.equal(r.status, 'solved');
    assert.deepEqual([...r.lo], [...f.solution]);
  });

  test('the ambiguous ring: three solutions, grade null', () => {
    const { spec, islands } = fixtureRingAmbiguous();
    const board = makeBoard(spec, islands);
    assert.equal(countSolutions(board, 10), 3);
    assert.equal(countSolutions(board), 2, 'stops at the default limit of 2');
    assert.equal(grade(board), null);
    const d = gradeDetailed(board);
    assert.equal(d.tier, null);
    assert.equal(d.solutions, 2);
    assert.equal(d.capped, false);
  });

  test('a capped search says null, never unique', () => {
    const { spec, islands } = fixtureRingAmbiguous();
    const board = makeBoard(spec, islands);
    const d = gradeDetailed(board, { maxNodes: 1 });
    assert.equal(d.tier, null);
  });

  test('gradeDetailed reports what the solve cost', () => {
    const f = fixtureRing();
    const d = gradeDetailed(makeBoard(f.spec, f.islands));
    for (const key of ['tier', 'steps', 'nodes', 'solutions', 'capped', 'seals', 'cuts', 'trials']) {
      assert.ok(key in d, key);
    }
    assert.equal(d.solutions, 1);
  });

  test('opts are checked and never mutated', () => {
    const f = fixtureRing();
    const board = makeBoard(f.spec, f.islands);
    assert.throws(() => solve(board, { maxTier: 0 }), /maxTier/);
    assert.throws(() => solve(board, { maxTier: 5 }), /maxTier/);
    assert.throws(() => solve(board, { lo: new Uint8Array(3) }), /lo/);
    const lo = new Uint8Array(board.spans.length);
    lo[0] = 1;
    const hi = Uint8Array.from(board.spans, () => 2);
    const before = [...lo, ...hi].join();
    solve(board, { lo, hi });
    assert.equal([...lo, ...hi].join(), before);
  });

  test('deterministic: the same board gives the same result, field for field', () => {
    for (const { board } of corpus(21, 30)) {
      const a = solve(board);
      const b = solve(board);
      assert.deepEqual({ ...a, lo: [...a.lo], hi: [...a.hi] }, { ...b, lo: [...b.lo], hi: [...b.hi] });
    }
  });
});
