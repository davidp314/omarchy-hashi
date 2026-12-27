// engine/SPEC.md §5 (generator) is the contract for engine/generator.mjs.
//
// A generated puzzle is not done until it is proved to have exactly one
// answer and graded by the solver; these tests check every puzzle they make
// against both, with the exhaustive `countSolutions` (no node ceiling), and
// against the rules of §1 directly. The difficulty-band expectations at the
// bottom are measured numbers (SPEC §5.1), not hopes.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { generate, MAX_ATTEMPTS } from '../../engine/generator.mjs';
import { makeBoard } from '../../engine/board.mjs';
import { isSolved, errors } from '../../engine/engine.mjs';
import { grade, countSolutions, solve } from '../../engine/solver.mjs';
import {
  DIFFICULTIES, tierOf, difficultyOfTier, parseId, formatId, offeredDifficulties,
} from '../../engine/ids.mjs';

const puzzles = new Map();
/** generate, memoised: several tests look at the same puzzle. */
function gen(rows, difficulty, seed, cols = rows) {
  const key = `${rows}x${cols}-${difficulty}-${seed}`;
  if (!puzzles.has(key)) puzzles.set(key, generate({ grid: { rows, cols }, difficulty, seed }));
  return puzzles.get(key);
}

function stateOf(solution) {
  return { bridges: Uint8Array.from(solution), blocks: new Uint8Array(solution.length) };
}

describe('generate: the puzzle it returns (SPEC §3, §5)', () => {
  const p = gen(7, 'medium', 3);

  test('has every field, of the right shape', () => {
    for (const key of ['grid', 'islands', 'solution', 'id', 'seed', 'difficulty', 'gradedAs', 'attempts', 'metrics']) {
      assert.ok(key in p, key);
    }
    assert.deepEqual(p.grid, { rows: 7, cols: 7 });
    assert.ok(p.solution instanceof Uint8Array);
    assert.equal(p.seed, 3);
    assert.equal(p.difficulty, 'medium');
    assert.equal(p.id, 'h7x7-medium-3');
    assert.deepEqual(parseId(p.id), { grid: p.grid, difficulty: p.difficulty, seed: p.seed });
    assert.equal(p.id, formatId(p));
    assert.ok(Number.isInteger(p.attempts) && p.attempts >= 1 && p.attempts <= MAX_ATTEMPTS);
  });

  test('islands are row-major, inside the grid, numbered 1–8, and the solution fits the board', () => {
    const board = makeBoard(p.grid, p.islands);
    assert.deepEqual(p.islands, board.islands.map(({ r, c, n }) => ({ r, c, n })));
    for (const i of p.islands) {
      assert.ok(i.n >= 1 && i.n <= 8);
      assert.ok(i.r >= 0 && i.r < 7 && i.c >= 0 && i.c < 7);
    }
    assert.equal(p.solution.length, board.spans.length);
  });

  test('the puzzle is JSON-friendly apart from the solution array', () => {
    const copy = JSON.parse(JSON.stringify({ ...p, solution: [...p.solution] }));
    assert.deepEqual(copy.islands, p.islands);
    assert.deepEqual(copy.metrics, JSON.parse(JSON.stringify(p.metrics)));
  });
});

describe('generate: determinism (SPEC §5)', () => {
  test('same arguments → the identical puzzle', () => {
    for (const [rows, d, seed] of [[7, 'easy', 1], [9, 'hard', 5], [11, 'expert', 2]]) {
      const a = generate({ grid: { rows, cols: rows }, difficulty: d, seed });
      const b = generate({ grid: { rows, cols: rows }, difficulty: d, seed });
      assert.deepEqual({ ...a, solution: [...a.solution] }, { ...b, solution: [...b.solution] });
    }
  });

  test('different seeds → different puzzles', () => {
    const seen = new Set();
    for (let seed = 1; seed <= 12; seed++) seen.add(JSON.stringify(gen(7, 'easy', seed).islands));
    assert.ok(seen.size >= 11, `only ${seen.size} distinct puzzles in 12 seeds`);
  });

  test('a seed of 0 works', () => {
    assert.equal(gen(7, 'easy', 0).seed, 0);
  });

  test('each difficulty has its own stream: h9x9-hard-5 and h9x9-expert-5 are different puzzles', () => {
    // Expert grows Hard's way (SPEC §5.1); without its own sub-seeds a typed
    // expert id would hand back the very same puzzle as the hard one.
    for (let seed = 1; seed <= 4; seed++) {
      assert.notDeepEqual(gen(9, 'hard', seed).islands, gen(9, 'expert', seed).islands);
    }
  });
});

describe('generate: refuses what it cannot make (SPEC §5)', () => {
  test('bad arguments throw', () => {
    assert.throws(() => generate({ grid: { rows: 7, cols: 7 }, difficulty: 'tricky', seed: 1 }), /difficulty/);
    assert.throws(() => generate({ grid: { rows: 7, cols: 7 }, difficulty: 'easy', seed: -1 }), /seed/);
    assert.throws(() => generate({ grid: { rows: 7, cols: 7 }, difficulty: 'easy', seed: 1.5 }), /seed/);
    assert.throws(() => generate({ grid: { rows: 7 }, difficulty: 'easy', seed: 1 }), /cols/);
  });
});

describe('every generated puzzle is a proved, graded, legal Hashi (SPEC §1, §5, §8)', () => {
  // Every difficulty on the small presets, a few seeds each, plus rectangles.
  const cases = [];
  for (const size of [5, 7, 9]) {
    for (const d of DIFFICULTIES) for (let seed = 1; seed <= 4; seed++) cases.push([size, d, seed, size]);
  }
  cases.push([5, 'medium', 7, 9], [9, 'hard', 3, 6], [7, 'easy', 2, 13]);

  for (const [rows, d, seed, cols] of cases) {
    test(`h${rows}x${cols}-${d}-${seed}`, () => {
      const p = gen(rows, d, seed, cols);
      const board = makeBoard(p.grid, p.islands);

      // the stored answer obeys the rules — every one of them, independently
      assert.equal(isSolved(board, stateOf(p.solution)), true);
      assert.deepEqual(errors(board, stateOf(p.solution)), { over: [], starved: [], sealed: [] });

      // exactly one answer, by the exhaustive oracle
      assert.equal(countSolutions(board, 2), 1);

      // and that answer is the stored one
      const r = solve(board);
      assert.deepEqual([...r.lo], [...p.solution]);

      // no orthogonally adjacent islands (makeBoard would throw, but say so)
      const at = new Set(p.islands.map((i) => `${i.r},${i.c}`));
      for (const i of p.islands) {
        assert.ok(!at.has(`${i.r},${i.c + 1}`) && !at.has(`${i.r + 1},${i.c}`));
      }

      // gradedAs is the solver's verdict, not the request
      const g = grade(board);
      assert.ok(g !== null);
      assert.equal(p.gradedAs, difficultyOfTier(g));
      assert.equal(p.metrics.tier, g);
    });
  }
});

describe('metrics are measured from the puzzle (SPEC §5)', () => {
  test('counts agree with the islands and the solution', () => {
    for (const [rows, d, seed] of [[7, 'easy', 1], [9, 'hard', 2], [9, 'expert', 1]]) {
      const p = gen(rows, d, seed);
      const m = p.metrics;
      const board = makeBoard(p.grid, p.islands);
      assert.equal(m.islands, p.islands.length);
      assert.equal(m.density, p.islands.length / (rows * rows));
      assert.equal(m.histogram.length, 9);
      assert.equal(m.histogram[0], 0);
      for (let n = 1; n <= 8; n++) assert.equal(m.histogram[n], p.islands.filter((i) => i.n === n).length);
      let bridges = 0;
      let spans = 0;
      let doubles = 0;
      for (const v of p.solution) {
        bridges += v;
        if (v > 0) spans++;
        if (v === 2) doubles++;
      }
      assert.equal(m.bridges, bridges);
      assert.equal(bridges * 2, p.islands.reduce((a, i) => a + i.n, 0));
      assert.equal(m.bridgedSpans, spans);
      assert.equal(m.doubleShare, doubles / spans);
      assert.equal(m.cycles, spans - p.islands.length + 1);
      assert.equal(m.spans, board.spans.length);
      for (const key of ['steps', 'seals', 'cuts', 'trials', 'nodes', 'attempts', 'proofNodes']) {
        assert.ok(Number.isInteger(m[key]) && m[key] >= 0, key);
      }
      assert.equal(m.attempts, p.attempts);
    }
  });

  test('the tier-2 counters say what the tier implies', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const easy = gen(7, 'easy', seed);
      if (easy.gradedAs === 'easy') assert.equal(easy.metrics.seals + easy.metrics.cuts + easy.metrics.trials, 0);
      const medium = gen(7, 'medium', seed);
      if (medium.gradedAs === 'medium') {
        assert.ok(medium.metrics.seals + medium.metrics.cuts > 0);
        assert.equal(medium.metrics.trials, 0);
      }
      const hard = gen(7, 'hard', seed);
      if (hard.gradedAs === 'hard') assert.ok(hard.metrics.trials > 0);
      const expert = gen(7, 'expert', seed);
      if (expert.gradedAs === 'expert') assert.ok(expert.metrics.nodes > 0);
    }
  });
});

describe('difficulty bands (SPEC §5.1 — measured)', () => {
  test('offeredDifficulties says which bands each size can fill', () => {
    for (const n of [5, 7, 9, 11, 13, 16, 20]) {
      const offered = offeredDifficulties({ rows: n, cols: n });
      assert.ok(offered.length >= 1);
      for (const d of offered) assert.ok(DIFFICULTIES.includes(d));
      assert.deepEqual(offered, DIFFICULTIES.filter((d) => offered.includes(d)), 'in order');
    }
  });

  // SPEC §5: "on the 7 and 9 presets the requested tier is reached for most
  // seeds at every difficulty the UI offers there".
  for (const size of [7, 9]) {
    for (const d of offeredDifficulties({ rows: size, cols: size })) {
      test(`h${size}x${size} ${d}: the requested tier for most seeds`, () => {
        let hit = 0;
        const N = 10;
        for (let seed = 1; seed <= N; seed++) if (gen(size, d, seed).gradedAs === d) hit++;
        assert.ok(hit >= 8, `${d} on ${size}×${size}: ${hit}/${N}`);
      });
    }
  }

  test('a miss is reported honestly: gradedAs is the tier it actually needs', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const p = gen(5, 'expert', seed);
      assert.equal(tierOf(p.gradedAs), grade(makeBoard(p.grid, p.islands)));
    }
  });
});
