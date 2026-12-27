// engine/SPEC.md §3 (state) and §8 (invariants) are the contract for engine/engine.mjs.
//
// The engine is the rules, stated once. Its two promises the UI leans on
// hardest are that a refused move hands back the *identical* state object
// (the UI tests identity to decide whether to push an undo entry and shake
// the crossing bridge) and that nothing is ever mutated in place (the undo
// stack holds whole states).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeBoard } from '../../engine/board.mjs';
import {
  newState, setBridge, setBlock, cycleBridge, toggleBlock, canPlace,
  islandSum, isSolved, errors, progress, branchMarks,
} from '../../engine/engine.mjs';
import {
  fixtureRing, fixtureRingAmbiguous, enumerateSolutions, isSolutionNaive, islandsFromPicture,
  spanBetween, randomPuzzle, testRng,
} from './helpers.mjs';

function ringBoard() {
  const f = fixtureRing();
  return { board: makeBoard(f.spec, f.islands), ...f };
}

/** A state carrying exactly these bridge counts, built by hand. */
function stateOf(values, blocks = null) {
  return {
    bridges: Uint8Array.from(values),
    blocks: blocks ? Uint8Array.from(blocks) : new Uint8Array(values.length),
  };
}

describe('the fixture is what it claims (helpers)', () => {
  test('the ring has exactly one solution, found by brute force', () => {
    const { islands, solution } = fixtureRing();
    const all = enumerateSolutions(islands);
    assert.equal(all.length, 1);
    assert.deepEqual([...all[0]], [...solution]);
  });

  test('the ambiguous ring has three', () => {
    assert.equal(enumerateSolutions(fixtureRingAmbiguous().islands).length, 3);
  });
});

describe('newState and the moves (SPEC §3)', () => {
  const { board } = ringBoard();
  const S = board.spans.length;

  test('newState is all zero, one entry per span', () => {
    const st = newState(board);
    assert.ok(st.bridges instanceof Uint8Array && st.blocks instanceof Uint8Array);
    assert.equal(st.bridges.length, S);
    assert.equal(st.blocks.length, S);
    assert.ok(st.bridges.every((v) => v === 0) && st.blocks.every((v) => v === 0));
  });

  test('setBridge returns a new state and leaves the old one alone', () => {
    const a = newState(board);
    const b = setBridge(board, a, 0, 2);
    assert.notEqual(a, b);
    assert.equal(a.bridges[0], 0);
    assert.equal(b.bridges[0], 2);
    assert.notEqual(a.bridges, b.bridges);
    assert.notEqual(a.blocks, b.blocks);
  });

  test('setBridge clears the block on that span', () => {
    const a = setBlock(board, newState(board), 0, true);
    assert.equal(a.blocks[0], 1);
    const b = setBridge(board, a, 0, 1);
    assert.equal(b.blocks[0], 0);
    assert.equal(b.bridges[0], 1);
    assert.equal(a.blocks[0], 1, 'the old state keeps its block');
  });

  test('setBridge throws on a bad span or count', () => {
    const st = newState(board);
    assert.throws(() => setBridge(board, st, -1, 1), /span/);
    assert.throws(() => setBridge(board, st, S, 1), /span/);
    assert.throws(() => setBridge(board, st, 1.5, 1), /span/);
    assert.throws(() => setBridge(board, st, 0, 3), /0.2|count/);
    assert.throws(() => setBridge(board, st, 0, -1), /0.2|count/);
  });

  test('setBridge refuses a crossing and returns the identical state (SPEC §8)', () => {
    // spans 3 (1–6, vertical) and 5 (3–4, horizontal) cross
    assert.deepEqual(board.crossings[3], [5]);
    const a = setBridge(board, newState(board), 3, 1);
    assert.equal(canPlace(board, a, 5), false);
    assert.equal(setBridge(board, a, 5, 1), a);
    assert.equal(setBridge(board, a, 5, 2), a);
    assert.equal(cycleBridge(board, a, 5), a);
    // setting it to 0 is not a crossing and is allowed
    const z = setBridge(board, a, 5, 0);
    assert.notEqual(z, a);
    assert.equal(z.bridges[5], 0);
    // and once the crossing bridge is gone, the move goes through
    const c = setBridge(board, a, 3, 0);
    assert.equal(canPlace(board, c, 5), true);
    assert.equal(setBridge(board, c, 5, 1).bridges[5], 1);
  });

  test('a block on a crossing span does not stop a bridge', () => {
    const a = setBlock(board, newState(board), 5, true);
    assert.equal(canPlace(board, a, 3), true);
    assert.equal(setBridge(board, a, 3, 2).bridges[3], 2);
  });

  test('setBlock on clears the bridges, off leaves them at 0', () => {
    const a = setBridge(board, newState(board), 0, 2);
    const b = setBlock(board, a, 0, true);
    assert.equal(b.blocks[0], 1);
    assert.equal(b.bridges[0], 0);
    const c = setBlock(board, b, 0, false);
    assert.equal(c.blocks[0], 0);
    assert.equal(c.bridges[0], 0);
    assert.equal(a.bridges[0], 2);
  });

  test('cycleBridge goes 0 → 1 → 2 → 0', () => {
    let st = newState(board);
    const seen = [];
    for (let k = 0; k < 4; k++) {
      st = cycleBridge(board, st, 0);
      seen.push(st.bridges[0]);
    }
    assert.deepEqual(seen, [1, 2, 0, 1]);
  });

  test('cycleBridge clears a block', () => {
    const st = cycleBridge(board, setBlock(board, newState(board), 0, true), 0);
    assert.equal(st.bridges[0], 1);
    assert.equal(st.blocks[0], 0);
  });

  test('toggleBlock flips it', () => {
    const a = toggleBlock(board, newState(board), 2);
    assert.equal(a.blocks[2], 1);
    const b = toggleBlock(board, a, 2);
    assert.equal(b.blocks[2], 0);
  });

  test('a block always implies no bridge', () => {
    const rng = testRng(5);
    let st = newState(board);
    for (let k = 0; k < 500; k++) {
      const s = Math.floor(rng() * S);
      const move = Math.floor(rng() * 4);
      if (move === 0) st = cycleBridge(board, st, s);
      else if (move === 1) st = toggleBlock(board, st, s);
      else if (move === 2) st = setBridge(board, st, s, Math.floor(rng() * 3));
      else st = setBlock(board, st, s, rng() < 0.5);
      for (let t = 0; t < S; t++) {
        if (st.blocks[t]) assert.equal(st.bridges[t], 0);
      }
      // and no two bridged spans ever cross through the moves
      for (let t = 0; t < S; t++) {
        if (!st.bridges[t]) continue;
        for (const u of board.crossings[t]) assert.equal(st.bridges[u], 0);
      }
    }
  });

  test('islandSum counts both ends of every span', () => {
    const st = stateOf([1, 2, 1, 2, 1, 0, 1, 1, 1, 0]);
    assert.deepEqual(board.islands.map((_, i) => islandSum(board, st, i)), [3, 4, 2, 3, 2, 2, 3, 1]);
  });
});

describe('isSolved (SPEC §3, §8)', () => {
  const { board, solution } = ringBoard();

  test('true for the solution', () => {
    assert.equal(isSolved(board, stateOf(solution)), true);
  });

  test('false with any one bridge removed or added', () => {
    for (let s = 0; s < solution.length; s++) {
      for (const d of [-1, 1]) {
        const v = solution[s] + d;
        if (v < 0 || v > 2) continue;
        const vals = Uint8Array.from(solution);
        vals[s] = v;
        assert.equal(isSolved(board, stateOf(vals)), false, `span ${s} → ${v}`);
      }
    }
  });

  test('blocks are ignored', () => {
    const blocks = Array.from(solution, (v) => (v === 0 ? 1 : 0));
    assert.equal(isSolved(board, stateOf(solution, blocks)), true);
  });

  test('the win is the rules, not the stored answer: every solution of the ambiguous ring wins', () => {
    const { spec, islands } = fixtureRingAmbiguous();
    const b = makeBoard(spec, islands);
    const sols = enumerateSolutions(islands);
    assert.equal(sols.length, 3);
    for (const sol of sols) assert.equal(isSolved(b, stateOf(sol)), true);
  });

  test('right numbers but two groups is not solved', () => {
    // 1–1 and 1–1, side by side: every number met, two islands of land.
    const { spec, islands } = islandsFromPicture(['1.1', '...', '...', '1.1']);
    const b = makeBoard(spec, islands);
    const vals = new Uint8Array(b.spans.length);
    vals[spanBetween(b, [0, 0], [0, 2])] = 1;
    vals[spanBetween(b, [3, 0], [3, 2])] = 1;
    assert.equal(isSolved(b, stateOf(vals)), false);
  });

  test('crossing bridges are not solved even when the numbers add up and it is all one piece', () => {
    //  2 — 2 . .
    //  |   |          every number met, every island joined — but the two
    //  2 --+-- 1      long bridges cross at (2,2), so it is not a solution
    //  .   |   .
    //  . . 1 . .
    const { spec, islands } = islandsFromPicture(['2.2..', '.....', '2...1', '.....', '..1..']);
    const b = makeBoard(spec, islands);
    assert.equal(b.spans.length, 4);
    assert.equal(b.crossings[2].length, 1);
    assert.equal(isSolved(b, stateOf([1, 1, 1, 1])), false);
    assert.equal(isSolutionNaive(islands, [1, 1, 1, 1]), false);
  });

  test('agrees with a brute-force judge on random states', () => {
    const rng = testRng(77);
    let wins = 0;
    for (let trial = 0; trial < 150; trial++) {
      const p = randomPuzzle(rng, 5, 5, 6 + Math.floor(rng() * 4));
      if (!p) continue;
      const b = makeBoard(p.spec, p.islands);
      for (let k = 0; k < 6; k++) {
        const vals = Uint8Array.from(p.planted);
        if (k > 0) vals[Math.floor(rng() * vals.length)] = Math.floor(rng() * 3);
        const want = isSolutionNaive(p.islands, vals);
        assert.equal(isSolved(b, stateOf(vals)), want);
        if (want) wins++;
      }
    }
    assert.ok(wins > 100, 'the planted answers should mostly be wins');
  });
});

describe('errors (SPEC §3, §8)', () => {
  const { board, solution } = ringBoard();

  test('nothing on the solution, nothing on a blank board', () => {
    assert.deepEqual(errors(board, stateOf(solution)), { over: [], starved: [], sealed: [] });
    assert.deepEqual(errors(board, newState(board)), { over: [], starved: [], sealed: [] });
  });

  test('an over-full island is reported', () => {
    // island 7 is a 1; give it a double
    const vals = new Uint8Array(solution.length);
    vals[7] = 2; // span 4–7
    const e = errors(board, stateOf(vals));
    assert.deepEqual(e.over, [7]);
  });

  test('a sealed 1–1 pair is reported, and both ends are over-not', () => {
    const { spec, islands } = islandsFromPicture(['1.1', '...', '2.2']);
    const b = makeBoard(spec, islands);
    const vals = new Uint8Array(b.spans.length);
    vals[spanBetween(b, [0, 0], [0, 2])] = 1;
    const e = errors(b, stateOf(vals));
    assert.deepEqual(e.sealed, [[0, 1]]);
    assert.deepEqual(e.over, []);
  });

  test('a sealed group of three is one entry, sorted', () => {
    //  1 . 2 . 1     1–2–1 all full, and the 2 . 2 below is left out
    //  . . . . .
    //  2 . . . 2
    const { spec, islands } = islandsFromPicture(['1.2.1', '.....', '2...2']);
    const b = makeBoard(spec, islands);
    const vals = new Uint8Array(b.spans.length);
    vals[spanBetween(b, [0, 0], [0, 2])] = 1;
    vals[spanBetween(b, [0, 2], [0, 4])] = 1;
    assert.deepEqual(errors(b, stateOf(vals)).sealed, [[0, 1, 2]]);
  });

  test('the whole board joined and full is not sealed', () => {
    const { spec, islands } = islandsFromPicture(['1.1']);
    const b = makeBoard(spec, islands);
    assert.deepEqual(errors(b, stateOf([1])).sealed, []);
  });

  test('starved: blocked in', () => {
    //  1 . 1      the 2 at bottom left: north span to a 1, east span to a 2.
    //  . . .      Block east and it can take at most 1 from the north.
    //  2 . 2
    const { spec, islands } = islandsFromPicture(['1.1', '...', '2.2']);
    const b = makeBoard(spec, islands);
    const blocks = new Uint8Array(b.spans.length);
    blocks[spanBetween(b, [2, 0], [2, 2])] = 1;
    const e = errors(b, stateOf(new Uint8Array(b.spans.length), blocks));
    assert.ok(e.starved.includes(2), JSON.stringify(e));
  });

  test('starved: the far island has no room left', () => {
    // Same board. Bridge the top 1–1: both 1s are now full, so the 2s can only
    // reach each other, which gives each of them 2 — fine. Now also block the
    // bottom span: each 2 has nowhere to go at all.
    const { spec, islands } = islandsFromPicture(['1.1', '...', '2.2']);
    const b = makeBoard(spec, islands);
    const vals = new Uint8Array(b.spans.length);
    vals[spanBetween(b, [0, 0], [0, 2])] = 1;
    assert.deepEqual(errors(b, stateOf(vals)).starved, []);
    const blocks = new Uint8Array(b.spans.length);
    blocks[spanBetween(b, [2, 0], [2, 2])] = 1;
    assert.deepEqual(errors(b, stateOf(vals, blocks)).starved, [2, 3]);
  });

  test('starved: a crossing bridge takes the span away', () => {
    // On the ring, island 3 (a 3 at (2,0)) has north (to a 3), east (crossed
    // by the vertical span 1–6) and south (to a 2). Bridge the vertical span
    // and block the south: north alone can give at most 2.
    const vals = new Uint8Array(solution.length);
    vals[3] = 1;
    const blocks = new Uint8Array(solution.length);
    blocks[6] = 1;
    const e = errors(board, stateOf(vals, blocks));
    assert.ok(e.starved.includes(3), JSON.stringify(e));
  });

  test('an island that has its number is never starved', () => {
    const e = errors(board, stateOf(solution, Array.from(solution, (v) => (v ? 0 : 1))));
    assert.deepEqual(e.starved, []);
  });
});

describe('progress (SPEC §3)', () => {
  const { board, solution } = ringBoard();
  test('counts islands whose number is met exactly', () => {
    assert.deepEqual(progress(board, newState(board)), { islandsMet: 0, islandsTotal: 8 });
    assert.deepEqual(progress(board, stateOf(solution)), { islandsMet: 8, islandsTotal: 8 });
    const vals = new Uint8Array(solution.length);
    vals[7] = 1; // 4–7: island 7 (a 1) met, island 4 (a 2) not
    assert.deepEqual(progress(board, stateOf(vals)), { islandsMet: 1, islandsTotal: 8 });
  });
});

describe('branchMarks (SPEC §3.1)', () => {
  // A branch is a snapshot of the state taken when it opened. A span belongs to
  // the branch when its bridge count or its block differs from the snapshot's —
  // nothing else, and nothing stored: the flags are read off the two states.
  const { board } = ringBoard();
  const S = board.spans.length;
  const flagged = (bm) => [...bm.spans].map((v, s) => (v ? s : -1)).filter((s) => s >= 0);

  test('a null branch flags nothing, one flag per span', () => {
    const st = setBlock(board, setBridge(board, newState(board), 1, 2), 5, true);
    for (const branch of [null, undefined]) {
      const bm = branchMarks(board, branch, st);
      assert.deepEqual(Object.keys(bm), ['spans']);
      assert.ok(bm.spans instanceof Uint8Array);
      assert.equal(bm.spans.length, S);
      assert.ok(bm.spans.every((v) => v === 0));
    }
  });

  test('a snapshot equal to the state flags nothing', () => {
    const st = setBlock(board, setBridge(board, newState(board), 1, 2), 5, true);
    assert.deepEqual(flagged(branchMarks(board, st, st)), []);
    // an equal copy, not the same object
    const copy = { bridges: Uint8Array.from(st.bridges), blocks: Uint8Array.from(st.blocks) };
    assert.deepEqual(flagged(branchMarks(board, copy, st)), []);
  });

  test('a span equal to the snapshot is never flagged, however it got there', () => {
    const snap = setBlock(board, setBridge(board, newState(board), 1, 2), 5, true);
    // span 1 goes 2 → 1 → 2 and span 5 loses its block and gets it back,
    // while span 0 really does change
    let st = setBridge(board, snap, 1, 1);
    st = setBridge(board, st, 1, 2);
    st = setBlock(board, st, 5, false);
    st = setBlock(board, st, 5, true);
    st = setBridge(board, st, 0, 1);
    assert.deepEqual(flagged(branchMarks(board, snap, st)), [0]);
  });

  test('a bridge count or a block that differs is flagged — up, down, on or off', () => {
    let snap = newState(board);
    snap = setBridge(board, snap, 0, 1);   // will go up to 2
    snap = setBridge(board, snap, 1, 2);   // will come down to 1
    snap = setBridge(board, snap, 3, 2);   // will be rubbed out to 0
    snap = setBlock(board, snap, 6, true); // will lose its block
    snap = setBridge(board, snap, 8, 1);   // will be blocked instead
    let st = setBridge(board, snap, 0, 2);
    st = setBridge(board, st, 1, 1);
    st = setBridge(board, st, 3, 0);
    st = setBlock(board, st, 6, false);
    st = setBlock(board, st, 8, true);
    st = setBridge(board, st, 2, 1);       // new: a bridge where there was nothing
    st = setBlock(board, st, 9, true);     // new: a block where there was nothing
    assert.deepEqual(flagged(branchMarks(board, snap, st)), [0, 1, 2, 3, 6, 8, 9]);
  });

  test('a bridge rubbed out inside the branch is flagged though nothing is drawn there', () => {
    const snap = setBridge(board, newState(board), 1, 2);
    const st = setBridge(board, snap, 1, 0);
    assert.equal(st.bridges[1], 0);
    assert.equal(st.blocks[1], 0);
    assert.deepEqual(flagged(branchMarks(board, snap, st)), [1]);
  });

  test('agrees with the definition on random pairs of states', () => {
    const rng = testRng(41);
    const randomState = () => {
      let st = newState(board);
      for (let k = 0; k < 8; k++) {
        const s = Math.floor(rng() * S);
        st = rng() < 0.3 ? setBlock(board, st, s, true) : setBridge(board, st, s, Math.floor(rng() * 3));
      }
      return st;
    };
    for (let trial = 0; trial < 300; trial++) {
      const snap = randomState();
      const st = rng() < 0.2 ? snap : randomState();
      const bm = branchMarks(board, snap, st);
      for (let s = 0; s < S; s++) {
        const differs = snap.bridges[s] !== st.bridges[s] || snap.blocks[s] !== st.blocks[s];
        assert.equal(bm.spans[s], differs ? 1 : 0, `span ${s}`);
      }
    }
  });

  test('reads and never writes its inputs, and hands back a fresh array', () => {
    const snap = setBridge(board, newState(board), 1, 2);
    const st = setBlock(board, setBridge(board, snap, 0, 1), 5, true);
    const before = JSON.stringify([[...snap.bridges], [...snap.blocks], [...st.bridges], [...st.blocks]]);
    const a = branchMarks(board, snap, st);
    const b = branchMarks(board, snap, st);
    assert.notEqual(a.spans, b.spans);
    assert.equal(JSON.stringify([[...snap.bridges], [...snap.blocks], [...st.bridges], [...st.blocks]]), before);
  });
});

describe('purity of the moves (SPEC §3)', () => {
  test('no engine function mutates its inputs', () => {
    const { board, solution } = ringBoard();
    const st = stateOf(solution, [0, 0, 0, 0, 0, 1, 0, 0, 0, 1]);
    const before = JSON.stringify([[...st.bridges], [...st.blocks]]);
    setBridge(board, st, 0, 0);
    setBlock(board, st, 0, true);
    cycleBridge(board, st, 1);
    toggleBlock(board, st, 2);
    canPlace(board, st, 3);
    islandSum(board, st, 0);
    isSolved(board, st);
    errors(board, st);
    progress(board, st);
    assert.equal(JSON.stringify([[...st.bridges], [...st.blocks]]), before);
  });
});
