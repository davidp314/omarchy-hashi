// engine/SPEC.md §2 (topology) is the contract for engine/board.mjs.
//
// The board is pure geometry, and segment geometry has four classic ways to
// go wrong: two segments that share an endpoint, two collinear segments that
// touch or overlap, a T-junction, and a near miss one step away. Each gets an
// explicit case below, and then a few hundred random layouts are checked
// against tests/engine/helpers.mjs, which finds spans and crossings by a different
// method (pairwise comparison and interval arithmetic rather than lattice
// walks and shared points).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeBoard, CELL, MARGIN, mulberry32, subSeed } from '../../engine/board.mjs';
import {
  naiveSpans, naiveCross, randomLayout, testRng, islandsFromPicture, spanBetween, islandAt,
} from './helpers.mjs';

/**
 * The 3×3 ring of islands with an empty middle, on a 5×5 lattice:
 *
 *     0 . 1 . 2
 *     . . | . .
 *     3 --+-- 4        the long spans 1–6 (v) and 3–4 (h) cross at (2,2)
 *     . . | . .
 *     5 . 6 . 7
 */
function ring() {
  const { spec, islands } = islandsFromPicture([
    '2.3.2',
    '.....',
    '3...3',
    '.....',
    '2.3.2',
  ]);
  return makeBoard(spec, islands);
}

describe('makeBoard: islands (SPEC §2)', () => {
  test('islands are sorted row-major whatever order they come in, with world x, y', () => {
    const board = makeBoard({ rows: 5, cols: 5 }, [
      { r: 4, c: 4, n: 1 }, { r: 0, c: 2, n: 2 }, { r: 0, c: 0, n: 1 }, { r: 2, c: 0, n: 3 },
    ]);
    assert.deepEqual(board.islands.map((i) => [i.r, i.c, i.n]), [[0, 0, 1], [0, 2, 2], [2, 0, 3], [4, 4, 1]]);
    assert.equal(CELL, 100);
    assert.equal(MARGIN, 60);
    assert.equal(board.cell, 100);
    for (const i of board.islands) {
      assert.equal(i.x, MARGIN + i.c * CELL);
      assert.equal(i.y, MARGIN + i.r * CELL);
    }
  });

  test('bounds are the lattice plus a 60-unit margin all round', () => {
    const board = makeBoard({ rows: 5, cols: 7 }, [{ r: 0, c: 0, n: 1 }, { r: 0, c: 2, n: 1 }]);
    assert.deepEqual(board.bounds, { w: 6 * CELL + 2 * MARGIN, h: 4 * CELL + 2 * MARGIN });
  });

  test('the spec is kept, and the input is not mutated', () => {
    const islands = [{ r: 2, c: 2, n: 1 }, { r: 0, c: 2, n: 1 }];
    const copy = JSON.parse(JSON.stringify(islands));
    const board = makeBoard({ rows: 3, cols: 3 }, islands);
    assert.deepEqual(islands, copy);
    assert.deepEqual(board.spec, { rows: 3, cols: 3 });
  });

  test('what it refuses', () => {
    const spec = { rows: 5, cols: 5 };
    assert.throws(() => makeBoard(spec, [{ r: 0, c: 0, n: 0 }]), /1.8|number/);
    assert.throws(() => makeBoard(spec, [{ r: 0, c: 0, n: 9 }]), /1.8|number/);
    assert.throws(() => makeBoard(spec, [{ r: 0, c: 0, n: 2.5 }]), /1.8|number/);
    assert.throws(() => makeBoard(spec, [{ r: 1, c: 1, n: 2 }, { r: 1, c: 1, n: 3 }]), /same point|two islands/i);
    assert.throws(() => makeBoard(spec, [{ r: 5, c: 0, n: 2 }]), /off the board/i);
    assert.throws(() => makeBoard(spec, [{ r: 0, c: -1, n: 2 }]), /off the board/i);
    assert.throws(() => makeBoard(spec, [{ r: 1, c: 1, n: 2 }, { r: 1, c: 2, n: 2 }]), /adjacent/i);
    assert.throws(() => makeBoard(spec, [{ r: 1, c: 1, n: 2 }, { r: 2, c: 1, n: 2 }]), /adjacent/i);
    assert.throws(() => makeBoard({ rows: 0, cols: 5 }, []), /rows/);
    assert.throws(() => makeBoard({ rows: 5 }, []), /cols/);
    // Diagonal neighbours are fine: there is room to draw past them.
    assert.doesNotThrow(() => makeBoard(spec, [{ r: 1, c: 1, n: 1 }, { r: 2, c: 2, n: 1 }]));
  });

  test('the board is deep-frozen', () => {
    const board = ring();
    assert.ok(Object.isFrozen(board));
    assert.ok(Object.isFrozen(board.spec));
    assert.ok(Object.isFrozen(board.islands) && Object.isFrozen(board.islands[0]));
    assert.ok(Object.isFrozen(board.spans) && Object.isFrozen(board.spans[0]));
    assert.ok(Object.isFrozen(board.spans[0].cells) && Object.isFrozen(board.spans[0].cells[0]));
    assert.ok(Object.isFrozen(board.islandSpans) && Object.isFrozen(board.islandSpans[0]));
    assert.ok(Object.isFrozen(board.islandDirs) && Object.isFrozen(board.islandDirs[0]));
    assert.ok(Object.isFrozen(board.crossings) && Object.isFrozen(board.crossings[0]));
    assert.ok(Object.isFrozen(board.bounds));
  });

  test('re-exports the rng', () => {
    assert.equal(typeof mulberry32, 'function');
    assert.equal(typeof subSeed, 'function');
    assert.equal(mulberry32(7)(), mulberry32(7)());
  });
});

describe('makeBoard: spans on the ring (SPEC §2)', () => {
  const board = ring();

  test('ten spans, sorted by (a, b), a the left / top island', () => {
    assert.deepEqual(board.spans.map((s) => [s.a, s.b, s.dir]), [
      [0, 1, 'h'], [0, 3, 'v'], [1, 2, 'h'], [1, 6, 'v'], [2, 4, 'v'],
      [3, 4, 'h'], [3, 5, 'v'], [4, 7, 'v'], [5, 6, 'h'], [6, 7, 'h'],
    ]);
  });

  test('cells are the lattice points strictly between, in order', () => {
    assert.deepEqual(board.spans[0].cells, [[0, 1]]);
    assert.deepEqual(board.spans[3].cells, [[1, 2], [2, 2], [3, 2]]);
    assert.deepEqual(board.spans[5].cells, [[2, 1], [2, 2], [2, 3]]);
  });

  test('islandSpans and islandDirs agree', () => {
    // island 1 (0,2): east 2, south 6 (via span 3), west 0 (span 0), no north
    assert.deepEqual(board.islandDirs[1], [-1, 2, 3, 0]);
    assert.deepEqual(board.islandSpans[1], [0, 2, 3]);
    // island 3 (2,0): north span 1, east span 5, south span 6
    assert.deepEqual(board.islandDirs[3], [1, 5, 6, -1]);
    for (let i = 0; i < board.islands.length; i++) {
      const fromDirs = board.islandDirs[i].filter((s) => s >= 0).sort((x, y) => x - y);
      assert.deepEqual([...board.islandSpans[i]], fromDirs, `island ${i}`);
      for (const s of board.islandSpans[i]) {
        assert.ok(board.spans[s].a === i || board.spans[s].b === i);
      }
    }
  });

  test('the two long spans cross each other and nothing else', () => {
    assert.deepEqual(board.crossings[3], [5]);
    assert.deepEqual(board.crossings[5], [3]);
    for (const s of [0, 1, 2, 4, 6, 7, 8, 9]) assert.deepEqual(board.crossings[s], [], `span ${s}`);
  });
});

describe('the four ways segment geometry goes wrong (SPEC §2)', () => {
  test('shared endpoint: two spans meeting at an island do not cross', () => {
    // 1 . 2      span 0–1 (h) and span 0–2 (v) share island 0 and nothing else
    // . . .
    // 1 . .
    const { spec, islands } = islandsFromPicture(['1.2', '...', '1..']);
    const board = makeBoard(spec, islands);
    const h = spanBetween(board, [0, 0], [0, 2]);
    const v = spanBetween(board, [0, 0], [2, 0]);
    assert.ok(h >= 0 && v >= 0);
    assert.deepEqual(board.crossings[h], []);
    assert.deepEqual(board.crossings[v], []);
  });

  test('collinear: three islands in a row make two spans that touch, never one long one', () => {
    const { spec, islands } = islandsFromPicture(['1.2.1']);
    const board = makeBoard(spec, islands);
    assert.deepEqual(board.spans.map((s) => [s.a, s.b]), [[0, 1], [1, 2]]);
    assert.deepEqual(board.spans[0].cells, [[0, 1]]);
    assert.deepEqual(board.spans[1].cells, [[0, 3]]);
    assert.deepEqual(board.crossings, [[], []]);
    // and in a column
    const col = islandsFromPicture(['1', '.', '2', '.', '.', '1']);
    const b2 = makeBoard(col.spec, col.islands);
    assert.deepEqual(b2.spans.map((s) => [s.a, s.b, s.dir]), [[0, 1, 'v'], [1, 2, 'v']]);
    assert.deepEqual(b2.spans[1].cells, [[3, 0], [4, 0]]);
  });

  test('T-junction: a span ending at an island beside a perpendicular span does not cross it', () => {
    //  . . . . 1
    //  1 . . 1 .      span (1,0)–(1,3) ends at island (1,3); the v span
    //  . . . . .      (0,4)–(4,4) passes the point (1,4) right beside it.
    //  . . . . .
    //  . . . . 1
    const { spec, islands } = islandsFromPicture(['....1', '1..1.', '.....', '.....', '....1']);
    const board = makeBoard(spec, islands);
    const h = spanBetween(board, [1, 0], [1, 3]);
    const v = spanBetween(board, [0, 4], [4, 4]);
    assert.ok(h >= 0 && v >= 0);
    assert.deepEqual(board.crossings[h], []);
    assert.deepEqual(board.crossings[v], []);
    // and the island at (1,3) has no span east: (1,4) is water, not an island
    assert.equal(board.islandDirs[islandAt(board, 1, 3)][1], -1);
  });

  test('near miss: a v span passing one point beyond the end of an h span does not cross it', () => {
    //  . . . 1 .
    //  1 . 1 . .      h span (1,0)–(1,2); v span (0,3)–(3,3) passes (1,3),
    //  . . . . .      one lattice step past the h span's end island
    //  . . . 1 .
    const { spec, islands } = islandsFromPicture(['...1.', '1.1..', '.....', '...1.']);
    const board = makeBoard(spec, islands);
    const h = spanBetween(board, [1, 0], [1, 2]);
    const v = spanBetween(board, [0, 3], [3, 3]);
    assert.ok(h >= 0 && v >= 0);
    assert.deepEqual(board.crossings[h], []);
    assert.deepEqual(board.crossings[v], []);
  });

  test('near miss: parallel spans one step apart do not cross', () => {
    const { spec, islands } = islandsFromPicture(['1..1', '....', '1..1']);
    const board = makeBoard(spec, islands);
    for (const list of board.crossings) assert.deepEqual(list, []);
  });

  test('a true crossing in the smallest space it fits', () => {
    //  . 1 .
    //  1 . 1      h (1,0)–(1,2) and v (0,1)–(2,1) share the point (1,1)
    //  . 1 .
    const { spec, islands } = islandsFromPicture(['.1.', '1.1', '.1.']);
    const board = makeBoard(spec, islands);
    const h = spanBetween(board, [1, 0], [1, 2]);
    const v = spanBetween(board, [0, 1], [2, 1]);
    assert.deepEqual(board.crossings[h], [v]);
    assert.deepEqual(board.crossings[v], [h]);
  });

  test('an island with no neighbour in line has no spans', () => {
    const board = makeBoard({ rows: 3, cols: 3 }, [{ r: 0, c: 0, n: 1 }, { r: 2, c: 2, n: 1 }]);
    assert.deepEqual(board.spans, []);
    assert.deepEqual(board.islandSpans, [[], []]);
    assert.deepEqual(board.islandDirs, [[-1, -1, -1, -1], [-1, -1, -1, -1]]);
  });
});

describe('makeBoard agrees with a brute-force geometry on random layouts (SPEC §2)', () => {
  test('300 random layouts: same spans, same cells, same crossings', () => {
    const rng = testRng(2026);
    let crossingsSeen = 0;
    for (let trial = 0; trial < 300; trial++) {
      const rows = 3 + Math.floor(rng() * 8);
      const cols = 3 + Math.floor(rng() * 8);
      const count = 2 + Math.floor(rng() * (rows * cols) / 4);
      const islands = randomLayout(rng, rows, cols, count).map((i) => ({ ...i, n: 1 + Math.floor(rng() * 8) }));
      const board = makeBoard({ rows, cols }, islands);
      const want = naiveSpans(islands);
      assert.deepEqual(board.spans.map((s) => [s.a, s.b, s.dir]), want.map((s) => [s.a, s.b, s.dir]));
      for (let s = 0; s < want.length; s++) {
        const { a, b, dir } = board.spans[s];
        const A = board.islands[a];
        const B = board.islands[b];
        const len = dir === 'h' ? B.c - A.c : B.r - A.r;
        assert.ok(len >= 2, 'a span always has room for a bridge');
        assert.equal(board.spans[s].cells.length, len - 1);
        const expected = [];
        for (let t = 0; t < want.length; t++) if (t !== s && naiveCross(islands, want[s], want[t])) expected.push(t);
        assert.deepEqual([...board.crossings[s]], expected);
        crossingsSeen += expected.length;
      }
    }
    assert.ok(crossingsSeen > 50, `the random layouts barely crossed (${crossingsSeen}); the test is not testing`);
  });
});
