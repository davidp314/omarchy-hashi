// engine/SPEC.md §7 (hints) is the contract for engine/hint.mjs.
//
// A hint is an argument, not an answer, and an argument from a wrong premise
// is worse than none. So the tests hold three things above all: a mistake is
// always reported before any deduction; every mark a deduction places agrees
// with the answer; and pressing Hint over and over from a blank board solves
// every generated puzzle without ever placing a wrong mark. Then the shape:
// every field present on every hint, whatever its kind.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeBoard } from '../../engine/board.mjs';
import { newState, setBridge, setBlock, isSolved, canPlace, branchMarks } from '../../engine/engine.mjs';
import { solve, boundsOf } from '../../engine/solver.mjs';
import { generate } from '../../engine/generator.mjs';
import { hint, mistake, hintText, branchFirst } from '../../engine/hint.mjs';
import {
  fixtureRing, fixtureRingAmbiguous, enumerateSolutions, islandsFromPicture, spanBetween, islandAt, testRng,
} from './helpers.mjs';

const KINDS = ['mistake', 'rule', 'trial', 'reveal'];
const RULES = ['all', 'at-least', 'only-way', 'seal', 'cut'];

/** A puzzle object from a picture whose answer brute force has proved unique. */
function puzzleOf(picture) {
  const { spec, islands } = islandsFromPicture(picture);
  const sols = enumerateSolutions(islands);
  if (sols.length !== 1) throw new Error(`test puzzle has ${sols.length} solutions`);
  const board = makeBoard(spec, islands);
  return { board, puzzle: { grid: spec, islands, solution: sols[0], difficulty: 'easy', gradedAs: 'easy' } };
}

function ring() {
  const f = fixtureRing();
  const board = makeBoard(f.spec, f.islands);
  return { board, puzzle: { grid: f.spec, islands: f.islands, solution: f.solution, gradedAs: 'medium' } };
}

/** Every field of a hint, always present (SPEC §7, §7.2a). */
const FIELDS = ['abandon', 'anchor', 'kind', 'marks', 'movesAgo', 'rule', 'scope', 'text', 'tier'];

/** The shape every hint has, whatever its kind (SPEC §7, §7.2a). */
function checkShape(h, board) {
  assert.deepEqual(Object.keys(h).sort(), FIELDS, `hint fields: ${JSON.stringify(h)}`);
  assert.ok(KINDS.includes(h.kind), h.kind);
  // Only the branch mistake is about the branch, and only it asks to abandon.
  assert.ok(h.scope === 'board' || h.scope === 'branch', h.scope);
  assert.equal(h.abandon, h.scope === 'branch');
  if (h.scope === 'branch') {
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.marks, [], 'a branch mistake offers no per-span fix');
  }
  if (h.kind === 'rule') assert.ok(RULES.includes(h.rule), h.rule);
  else assert.equal(h.rule, null);
  assert.equal(h.tier, { mistake: 0, trial: 3, reveal: 4 }[h.kind] ?? h.tier);
  if (h.kind === 'rule') assert.ok(h.tier === 1 || h.tier === 2);
  if (h.kind === 'mistake') assert.ok(Number.isInteger(h.movesAgo) && h.movesAgo >= 0);
  else assert.equal(h.movesAgo, null);
  const keys = Object.keys(h.anchor);
  assert.equal(keys.length, 1);
  if (keys[0] === 'island') assert.ok(h.anchor.island >= 0 && h.anchor.island < board.islands.length);
  else {
    assert.equal(keys[0], 'span');
    assert.ok(h.anchor.span >= 0 && h.anchor.span < board.spans.length);
  }
  assert.ok(Array.isArray(h.marks) && (h.marks.length >= 1 || h.scope === 'branch'));
  for (const m of h.marks) {
    assert.deepEqual(Object.keys(m).sort(), ['block', 'bridges', 's']);
    assert.ok(Number.isInteger(m.bridges) && m.bridges >= 0 && m.bridges <= 2);
    assert.equal(typeof m.block, 'boolean');
    assert.ok(!(m.block && m.bridges > 0));
  }
  assert.equal(typeof h.text, 'string');
  assert.ok(h.text.length > 10);
  assert.equal(h.text, hintText(h, board));
}

/** Put a hint's marks on the board, as stage 3 does. */
function apply(board, state, h) {
  let st = state;
  for (const m of h.marks) {
    st = m.block ? setBlock(board, st, m.s, true) : setBridge(board, st, m.s, m.bridges);
  }
  return st;
}

/** Each mark agrees with the answer and is news on this board (SPEC §7.3). */
function checkMarks(board, puzzle, state, h) {
  let news = 0;
  for (const m of h.marks) {
    const sol = puzzle.solution[m.s];
    if (m.block) {
      assert.equal(sol, 0, `${h.kind}/${h.rule} blocked a span the answer bridges`);
      if (!state.blocks[m.s]) news++;
    } else {
      assert.ok(m.bridges <= sol, `${h.kind}/${h.rule} put ${m.bridges} on a span the answer gives ${sol}`);
      assert.ok(m.bridges >= state.bridges[m.s], 'a hint never takes a bridge away');
      if (m.bridges > state.bridges[m.s]) news++;
      assert.ok(canPlace(board, state, m.s), 'a hint never places a crossing bridge');
    }
  }
  assert.ok(news > 0, `${h.kind}/${h.rule} placed nothing new`);
}

/**
 * Does a rule hint's claim hold on the board it was given for? Checked from
 * the board as drawn, which is what the sentence talks about.
 */
function checkClaim(board, state, h) {
  if (h.kind !== 'rule') return;
  const I = board.islands.length;
  if ('island' in h.anchor) {
    const i = h.anchor.island;
    const own = new Set(board.islandSpans[i]);
    for (const m of h.marks) assert.ok(own.has(m.s), `${h.rule} marked a span that is not its island's`);
    // A full island is never a hint: the player can see it (SPEC §7.2).
    assert.ok(h.marks.some((m) => !m.block && m.bridges > state.bridges[m.s]), `${h.rule} places a bridge`);
    return;
  }
  const a = h.anchor.span;
  const full = (i) => {
    let sum = 0;
    for (const s of board.islandSpans[i]) sum += state.bridges[s];
    return sum === board.islands[i].n;
  };
  // Open as the player sees it: not blocked, not crossed, and — unless it
  // already carries a bridge — not leading to an island that has its number.
  const open = (s) => !state.blocks[s] && canPlace(board, state, s)
    && (state.bridges[s] > 0 || (!full(board.spans[s].a) && !full(board.spans[s].b)));
  const reach = (use) => {
    const seen = new Set([0]);
    const stack = [0];
    while (stack.length) {
      const x = stack.pop();
      for (const s of board.islandSpans[x]) {
        if (!use(s)) continue;
        const y = board.spans[s].a === x ? board.spans[s].b : board.spans[s].a;
        if (!seen.has(y)) {
          seen.add(y);
          stack.push(y);
        }
      }
    }
    return seen;
  };
  if (h.rule === 'cut') {
    assert.deepEqual(h.marks, [{ s: a, bridges: 1, block: false }]);
    assert.ok(open(a));
    assert.ok(reach((s) => open(s) && s !== a).size < I, 'cut: without the span the islands still hang together');
    return;
  }
  assert.equal(h.rule, 'seal');
  const v = h.marks.some((m) => m.s === a && m.block) ? 1 : 2;
  const val = Uint8Array.from(state.bridges);
  val[a] = v;
  const { a: x } = board.spans[a];
  // the group the span would join, through bridges (with the span at v)
  const group = new Set([x]);
  const stack = [x];
  while (stack.length) {
    const y = stack.pop();
    for (const s of board.islandSpans[y]) {
      if (!val[s]) continue;
      const z = board.spans[s].a === y ? board.spans[s].b : board.spans[s].a;
      if (!group.has(z)) {
        group.add(z);
        stack.push(z);
      }
    }
  }
  assert.ok(group.size < I, 'seal: the group would be the whole board');
  for (const i of group) {
    let sum = 0;
    for (const s of board.islandSpans[i]) sum += val[s];
    assert.equal(sum, board.islands[i].n, 'seal: every island in the group would be full');
  }
}

/**
 * Press Hint until solved, applying every non-mistake hint's marks, checking
 * every hint on the way. Returns the kinds and rules seen.
 */
function hintSolve(board, puzzle, start, seen, onHint) {
  let state = start;
  const history = [];
  for (let presses = 0; presses < 4 * board.spans.length + 10; presses++) {
    const h = hint(board, puzzle, state, history);
    if (h === null) {
      assert.equal(isSolved(board, state), true, 'hint returned null on an unsolved board');
      return;
    }
    checkShape(h, board);
    assert.notEqual(h.kind, 'mistake', `a mistake on a board built only from hints: ${h.text}`);
    assert.equal(mistake(board, puzzle, state, history), null);
    checkMarks(board, puzzle, state, h);
    checkClaim(board, state, h);
    if (onHint) onHint(h, state);
    const key = h.kind === 'rule' ? h.rule : h.kind;
    seen[key] = (seen[key] ?? 0) + 1;
    history.push(state);
    state = apply(board, state, h);
  }
  assert.fail('hint-driven solve did not finish');
}

describe('a solved board (SPEC §7.3)', () => {
  test('hint and mistake are null', () => {
    const { board, puzzle } = ring();
    const st = { bridges: Uint8Array.from(puzzle.solution), blocks: new Uint8Array(puzzle.solution.length) };
    assert.equal(hint(board, puzzle, st, []), null);
    assert.equal(mistake(board, puzzle, st, []), null);
  });
});

describe('the hint needs the answer (SPEC §7)', () => {
  test('a puzzle without a solution throws, rather than hint from an unchecked board', () => {
    const { board, puzzle } = ring();
    assert.throws(() => hint(board, { ...puzzle, solution: undefined }, newState(board), []), /solution/);
    assert.throws(() => mistake(board, { ...puzzle, solution: null }, newState(board), []), /solution/);
  });
});

describe('mistakes come first (SPEC §7.1)', () => {
  test('a blank board is never a mistake', () => {
    const { board, puzzle } = ring();
    const h = hint(board, puzzle, newState(board), []);
    checkShape(h, board);
    assert.notEqual(h.kind, 'mistake');
    assert.equal(mistake(board, puzzle, newState(board), []), null);
  });

  test('fewer bridges than the answer is not a mistake', () => {
    const { board, puzzle } = ring();
    const st = setBridge(board, newState(board), 1, 1); // answer: 2
    assert.equal(mistake(board, puzzle, st, []), null);
  });

  test('too many bridges is one, and so is a block where the answer has a bridge', () => {
    const { board, puzzle } = ring();
    // span 0 (answer 1) gets 2
    const a = setBridge(board, newState(board), 0, 2);
    const ha = hint(board, puzzle, a, [newState(board)]);
    checkShape(ha, board);
    assert.equal(ha.kind, 'mistake');
    assert.deepEqual(ha.anchor, { span: 0 });
    assert.deepEqual(ha.marks, [{ s: 0, bridges: 1, block: false }]);
    assert.equal(ha.movesAgo, 0);
    assert.deepEqual(mistake(board, puzzle, a, [newState(board)]), ha);
    // span 2 (answer 1) blocked
    const b = setBlock(board, newState(board), 2, true);
    const hb = hint(board, puzzle, b, [newState(board)]);
    assert.equal(hb.kind, 'mistake');
    assert.deepEqual(hb.anchor, { span: 2 });
    assert.deepEqual(hb.marks, [{ s: 2, bridges: 1, block: false }]);
    // a bridge where the answer has none: span 5
    const c = setBridge(board, newState(board), 5, 1);
    const hc = hint(board, puzzle, c, []);
    assert.equal(hc.kind, 'mistake');
    assert.deepEqual(hc.marks, [{ s: 5, bridges: 0, block: true }]);
  });

  test('the oldest wrong mark is the one, dated from history', () => {
    const { board, puzzle } = ring();
    const s0 = newState(board);
    const s1 = setBridge(board, s0, 5, 1); // wrong (answer 0)   — move 1
    const s2 = setBridge(board, s1, 1, 2); // right               — move 2
    const s3 = setBlock(board, s2, 0, true); // wrong (answer 1)  — move 3
    const s4 = setBridge(board, s3, 6, 1); // right               — move 4
    const history = [s0, s1, s2, s3];
    const h = hint(board, puzzle, s4, history);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { span: 5 });
    assert.equal(h.movesAgo, 3, 'set by the move that made s1; three moves since');
    assert.deepEqual(mistake(board, puzzle, s4, history), h);
    // fix the old one and the newer one comes up
    const s5 = setBridge(board, s4, 5, 0);
    const h2 = hint(board, puzzle, s5, [...history, s4]);
    assert.deepEqual(h2.anchor, { span: 0 });
    assert.equal(h2.movesAgo, 2);
  });

  test('marks already down when the history began tie, and go to the lower span', () => {
    const { board, puzzle } = ring();
    let st = setBridge(board, newState(board), 9, 1); // wrong
    st = setBridge(board, st, 5, 1); // wrong
    const h = hint(board, puzzle, st, [st, st]);
    assert.deepEqual(h.anchor, { span: 5 });
    assert.equal(h.movesAgo, 2);
  });

  test('a mark that changed value is dated from its last change', () => {
    const { board, puzzle } = ring();
    const s0 = newState(board);
    const s1 = setBridge(board, s0, 0, 1); // right
    const s2 = setBridge(board, s1, 0, 2); // now wrong
    const h = hint(board, puzzle, s2, [s0, s1]);
    assert.equal(h.movesAgo, 0);
    assert.match(h.text, /your last move/);
  });

  test('a mistake hides every deduction, and is worded as one', () => {
    const { board, puzzle } = ring();
    const st = setBridge(board, newState(board), 5, 1);
    // the wrong bridge went down on the first move, three moves ago
    const h = hint(board, puzzle, st, [newState(board), st, st, st]);
    assert.equal(h.kind, 'mistake');
    assert.equal(h.tier, 0);
    assert.equal(h.rule, null);
    assert.equal(h.text, 'The mark on this span is the oldest one that is not in the answer. It went down 3 moves ago.');
  });
});

describe('tier 1 rules (SPEC §7.2)', () => {
  test('an 8 takes all four doubles in one hint', () => {
    const { board, puzzle } = puzzleOf(['..2..', '.....', '2.8.2', '.....', '..2..']);
    const h = hint(board, puzzle, newState(board), []);
    checkShape(h, board);
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'all');
    assert.equal(h.tier, 1);
    assert.deepEqual(h.anchor, { island: islandAt(board, 2, 2) });
    assert.deepEqual(h.marks.map((m) => [m.bridges, m.block]), [[2, false], [2, false], [2, false], [2, false]]);
    assert.equal(h.text, 'This 8 has room for exactly 8 bridges, so they all go in.');
  });

  test('at-least: a 3 in a corner needs a bridge each way', () => {
    // 3 . 4        the corner 3 has two spans, each able to take two: whatever
    // . . .        happens, at least one bridge each way. Every corner is as
    // 2 . 3        near the middle as the others, so the lowest id — the 3 —
    //              is the hint. (Brute force: one answer.)
    const { board, puzzle } = puzzleOf(['3.4', '...', '2.3']);
    const h = hint(board, puzzle, newState(board), []);
    checkShape(h, board);
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'at-least');
    assert.deepEqual(h.anchor, { island: 0 });
    assert.deepEqual(h.marks, [
      { s: spanBetween(board, [0, 0], [0, 2]), bridges: 1, block: false },
      { s: spanBetween(board, [0, 0], [2, 0]), bridges: 1, block: false },
    ]);
    assert.equal(h.text, 'Even with every other way full, this 3 still needs a bridge to the right and below.');
  });

  test('only-way: one open way left takes the rest', () => {
    const { board, puzzle } = ring();
    // island 0 (the 3 top-left): bridge 0–1 is 1 in the answer. Block nothing,
    // give it the double down (span 1 = 2): its last bridge must go right.
    const st = setBridge(board, newState(board), 1, 2);
    let found = null;
    hintSolve(board, puzzle, st, {}, (h) => {
      if (!found && h.kind === 'rule' && h.rule === 'only-way') found = h;
    });
    assert.ok(found, 'no only-way hint on the ring');
    assert.match(found.text, /^This \d has only one way left, so the span (to the left|to the right|above|below) takes (one bridge|two bridges)\.$/);
  });
});

describe('tier 2 rules (SPEC §7.2)', () => {
  test('seal: 1–1 gets a block, anchored on the span', () => {
    // Found by search: a board where the 1–1 seal is a hint that is needed
    // (on '1.1 / 2.2' a 2=2 seal that places bridges outranks it).
    const { board, puzzle } = puzzleOf(['1.3.2', '.....', '1.3.2', '.....']);
    const top = spanBetween(board, [0, 0], [2, 0]);
    let found = null;
    hintSolve(board, puzzle, newState(board), {}, (h) => {
      if (!found && h.rule === 'seal' && h.marks.some((m) => m.block)) found = h;
    });
    assert.ok(found, 'the 1–1 seal never came up');
    assert.equal(found.tier, 2);
    assert.deepEqual(found.anchor, { span: top });
    assert.deepEqual(found.marks, [{ s: top, bridges: 0, block: true }]);
    assert.equal(found.text, 'A bridge here would close these islands off from the rest, so there is none.');
  });

  test('seal: 2=2 cannot be blocked, so it places the bridges it forces elsewhere', () => {
    const { board, puzzle } = puzzleOf(['2.2', '...', '2.2']);
    const h = hint(board, puzzle, newState(board), []);
    checkShape(h, board);
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'seal');
    const s = h.anchor.span;
    assert.ok(h.marks.every((m) => !m.block && m.bridges === 1));
    assert.ok(h.marks.length >= 1);
    assert.ok(h.marks.every((m) => m.s !== s || puzzle.solution[s] === 1));
    assert.equal(h.text, 'Two bridges here would close these islands off from the rest, so the bridges they still need go elsewhere.');
  });

  test('cut: the one span holding the board together gets a bridge', () => {
    const { board, puzzle } = puzzleOf([
      '2.2..',
      '.....',
      '2.3..',
      '.....',
      '..3.2',
      '.....',
      '..2.2',
    ]);
    const de = spanBetween(board, [2, 2], [4, 2]);
    let found = null;
    hintSolve(board, puzzle, newState(board), {}, (h) => {
      if (!found && h.rule === 'cut') found = h;
    });
    assert.ok(found, 'the cut never came up');
    assert.deepEqual(found.anchor, { span: de });
    assert.deepEqual(found.marks, [{ s: de, bridges: 1, block: false }]);
    assert.equal(found.text, 'Without a bridge here the islands fall into two groups, so one goes in.');
  });
});

describe('reveal (SPEC §7.2)', () => {
  test('when no rule or trial settles anything, one span of the answer, honestly worded', () => {
    // The ambiguous ring has three answers. Its sound deductions hold in all
    // three, so hints first place those; then nothing can be deduced and the
    // stored answer is what the reveal shows.
    const { spec, islands } = fixtureRingAmbiguous();
    const board = makeBoard(spec, islands);
    const sols = enumerateSolutions(islands);
    const puzzle = { grid: spec, islands, solution: sols[0], gradedAs: 'expert' };
    let st = newState(board);
    const history = [];
    let h = null;
    for (let k = 0; k < 20; k++) {
      h = hint(board, puzzle, st, history);
      checkShape(h, board);
      for (const sol of sols) {
        // until the reveal, every mark holds in every answer
        if (h.kind === 'reveal') break;
        for (const m of h.marks) assert.ok(m.block ? sol[m.s] === 0 : m.bridges <= sol[m.s]);
      }
      if (h.kind === 'reveal') break;
      history.push(st);
      st = apply(board, st, h);
    }
    assert.equal(h.kind, 'reveal');
    assert.equal(h.tier, 4);
    assert.equal(h.marks.length, 1);
    const m = h.marks[0];
    assert.deepEqual(h.anchor, { span: m.s });
    assert.equal(m.bridges, puzzle.solution[m.s]);
    assert.ok(m.bridges > st.bridges[m.s]);
    assert.match(h.text, /^No short rule reaches this\. In the answer this span has (one bridge|two bridges)\.$/);
  });
});

describe('hint-driven solving (SPEC §7.3)', () => {
  test('the hand puzzles solve from blank on hints alone', () => {
    const seen = {};
    for (const pic of [
      ['3.4.2', '.....', '3...2', '.....', '2.3.1'],
      ['1.1', '...', '2.2'],
      ['2.2', '...', '2.2'],
      ['4.3', '...', '3.2'],
    ]) {
      const { spec, islands } = islandsFromPicture(pic);
      const sols = enumerateSolutions(islands);
      const board = makeBoard(spec, islands);
      hintSolve(board, { grid: spec, islands, solution: sols[0] }, newState(board), seen);
    }
    assert.ok(Object.keys(seen).length >= 2);
  });

  test('every generated puzzle on 7×7 and 9×9 solves from blank, no wrong mark, every trial verified', () => {
    const seen = {};
    for (const size of [7, 9]) {
      for (const d of ['easy', 'medium', 'hard']) {
        for (let seed = 1; seed <= 6; seed++) {
          const p = generate({ grid: { rows: size, cols: size }, difficulty: d, seed });
          const board = makeBoard(p.grid, p.islands);
          hintSolve(board, p, newState(board), seen, (h, state) => {
            if (h.kind !== 'trial') return;
            // The trial's claim: assume the opposite of its mark, propagate at
            // tier 2 from this very board, and it contradicts.
            const m = h.marks[0];
            const { lo, hi } = boundsOf(board, state);
            if (m.block) lo[m.s] = Math.max(lo[m.s], 1);
            else hi[m.s] = Math.min(hi[m.s], m.bridges - 1);
            assert.equal(solve(board, { maxTier: 2, lo, hi }).status, 'contradiction', h.text);
          });
        }
      }
    }
    for (const key of ['all', 'at-least', 'only-way', 'seal', 'cut', 'trial']) {
      assert.ok(seen[key] > 0, `no ${key} hint in the whole run: ${JSON.stringify(seen)}`);
    }
  });

  test('bigger boards solve from blank too', () => {
    for (const [size, d, seed] of [[13, 'hard', 1], [16, 'medium', 2], [20, 'hard', 3]]) {
      const p = generate({ grid: { rows: size, cols: size }, difficulty: d, seed });
      const board = makeBoard(p.grid, p.islands);
      hintSolve(board, p, newState(board), {});
    }
  });

  test('from a random correct part-way board, hints still finish the job', () => {
    const rng = testRng(31);
    for (let seed = 1; seed <= 8; seed++) {
      const p = generate({ grid: { rows: 9, cols: 9 }, difficulty: 'hard', seed });
      const board = makeBoard(p.grid, p.islands);
      let st = newState(board);
      for (let s = 0; s < board.spans.length; s++) {
        if (rng() < 0.3) {
          const v = p.solution[s];
          st = v === 0 ? setBlock(board, st, s, true) : setBridge(board, st, s, Math.ceil(rng() * v));
        }
      }
      hintSolve(board, p, st, {});
    }
  });

  test('a wrong mark anywhere on a part-way board is reported, never reasoned from', () => {
    const rng = testRng(32);
    for (let seed = 1; seed <= 6; seed++) {
      const p = generate({ grid: { rows: 9, cols: 9 }, difficulty: 'medium', seed });
      const board = makeBoard(p.grid, p.islands);
      const S = board.spans.length;
      let st = newState(board);
      for (let s = 0; s < S; s++) if (rng() < 0.3 && p.solution[s] > 0) st = setBridge(board, st, s, p.solution[s]);
      // one wrong mark
      let wrong = -1;
      for (let k = 0; k < 50 && wrong < 0; k++) {
        const s = Math.floor(rng() * S);
        if (p.solution[s] > 0 && !st.bridges[s]) {
          st = setBlock(board, st, s, true);
          wrong = s;
        } else if (p.solution[s] === 0 && canPlace(board, st, s)) {
          st = setBridge(board, st, s, 1);
          wrong = s;
        }
      }
      assert.ok(wrong >= 0);
      const h = hint(board, p, st, []);
      assert.equal(h.kind, 'mistake');
      assert.deepEqual(h.anchor, { span: wrong });
      assert.deepEqual(mistake(board, p, st, []), h);
    }
  });
});

describe('the hint is a pure function (SPEC §7)', () => {
  test('never mutates its inputs, and the same question gets the same answer', () => {
    const { board, puzzle } = ring();
    const st = setBridge(board, newState(board), 1, 2);
    const history = [newState(board)];
    const before = JSON.stringify([[...st.bridges], [...st.blocks], [...puzzle.solution]]);
    const a = hint(board, puzzle, st, history);
    const b = hint(board, puzzle, st, history);
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify([[...st.bridges], [...st.blocks], [...puzzle.solution]]), before);
    assert.equal(history.length, 1);
  });

  test('history may be left out', () => {
    const { board, puzzle } = ring();
    assert.deepEqual(hint(board, puzzle, newState(board)), hint(board, puzzle, newState(board), []));
  });

  test('the nearest firing to the last move wins among equals', () => {
    // Two 8s far apart: after a move just below one of them, its hint comes
    // first (the 2 under it is as near, and loses on id).
    const { board, puzzle } = puzzleOf([
      '..2.....2..',
      '...........',
      '2.8.3.3.8.2',
      '...........',
      '..2.....2..',
    ]);
    const left8 = islandAt(board, 2, 2);
    const right8 = islandAt(board, 2, 8);
    const before = newState(board);
    const right = setBridge(board, before, spanBetween(board, [2, 8], [4, 8]), 1);
    assert.deepEqual(hint(board, puzzle, right, [before]).anchor, { island: right8 });
    const left = setBridge(board, before, spanBetween(board, [2, 2], [4, 2]), 1);
    assert.deepEqual(hint(board, puzzle, left, [before]).anchor, { island: left8 });
  });
});

// ---------------------------------------------------------------------------
// SPEC §3.1 — the branch's first move, which the board bands
// ---------------------------------------------------------------------------

describe('SPEC §3.1: branchFirst finds the hypothesis', () => {
  // The ring's spans and answer (helpers.js):
  //   0:0–1 (1)  1:0–3 (2)  2:1–2 (1)  3:1–6 (2)  4:2–4 (1)
  //   5:3–4 (0)  6:3–5 (1)  7:4–7 (1)  8:5–6 (1)  9:6–7 (0)
  const { board } = ring();
  const blank = newState(board);

  test('no branch, or a branch with nothing in it, has no first move', () => {
    const s = setBridge(board, blank, 0, 1);
    assert.deepEqual(branchFirst(board, null, s, [blank]), { spans: [] });
    assert.deepEqual(branchFirst(board, undefined, s, [blank]), { spans: [] });
    assert.deepEqual(branchFirst(board, s, s, [blank]), { spans: [] });
  });

  test('the oldest span since the snapshot, dated from history, not the marks before it', () => {
    const s1 = setBridge(board, blank, 1, 2);   // before the branch
    const s2 = setBridge(board, s1, 0, 1);      // the hypothesis
    const s3 = setBlock(board, s2, 5, true);    // followed up
    assert.deepEqual(branchFirst(board, s1, s3, [blank, s1, s2]), { spans: [0] });
  });

  test('one move that drew several spans is one first move, in id order', () => {
    // a hint's stage 3 lays several spans in one undo entry
    const s1 = setBridge(board, setBridge(board, blank, 6, 1), 1, 2);
    const s2 = setBridge(board, s1, 0, 1);
    assert.deepEqual(branchFirst(board, blank, s2, [blank, s1]), { spans: [1, 6] });
  });

  test('putting the first span back as it was passes the title to the next-oldest', () => {
    const s1 = setBridge(board, blank, 0, 1);   // first
    const s2 = setBlock(board, s1, 5, true);    // second
    const s3 = setBridge(board, s2, 6, 1);      // third
    assert.deepEqual(branchFirst(board, blank, s3, [blank, s1, s2]), { spans: [0] });
    const s4 = setBridge(board, s3, 0, 0);      // the first is undone by hand
    assert.deepEqual(branchFirst(board, blank, s4, [blank, s1, s2, s3]), { spans: [5] });
    const s5 = setBlock(board, s4, 5, false);   // and the second
    assert.deepEqual(branchFirst(board, blank, s5, [blank, s1, s2, s3, s4]), { spans: [6] });
    // Undo is a step back along the stack: the first comes back as it was
    assert.deepEqual(branchFirst(board, blank, s3, [blank, s1, s2]), { spans: [0] });
  });

  test('a span changed again inside the branch is dated from its last change', () => {
    const s1 = setBridge(board, blank, 0, 1);
    const s2 = setBlock(board, s1, 5, true);
    const s3 = setBridge(board, s2, 0, 2);      // span 0 again: now younger than span 5
    assert.deepEqual(branchFirst(board, blank, s3, [blank, s1, s2]), { spans: [5] });
  });

  test('a bridge rubbed out inside the branch is a branch span, and can be the first', () => {
    const s1 = setBridge(board, blank, 1, 2);   // before the branch
    const s2 = setBridge(board, s1, 1, 0);      // the hypothesis: no bridge there after all
    const s3 = setBridge(board, s2, 0, 1);
    assert.deepEqual(branchFirst(board, s1, s3, [blank, s1, s2]), { spans: [1] });
  });

  test('marks already down when the history began tie at the oldest date', () => {
    const st = setBlock(board, setBridge(board, blank, 6, 1), 2, true);
    assert.deepEqual(branchFirst(board, blank, st, []), { spans: [2, 6] });
    assert.deepEqual(branchFirst(board, blank, st), { spans: [2, 6] });
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.2a — hints inside a branch
// ---------------------------------------------------------------------------

/** A span's date as §7.1 dates a mark, restated: last index where it differed, plus one. */
function dateOf(history, state, s) {
  let at = 0;
  history.forEach((h, i) => {
    if (h.bridges[s] !== state.bridges[s] || h.blocks[s] !== state.blocks[s]) at = i + 1;
  });
  return at;
}

/**
 * Press Hint until solved with a branch opened at press `openAt` (0: on the
 * starting board) and never closed, checking at every press that the branch
 * changed nothing: the same hint as without it, never a mistake, never about
 * the branch. Returns the presses it took and the board at the end.
 */
function branchSolve(board, puzzle, start, openAt) {
  let state = start;
  let branch = null;
  const history = [];
  for (let presses = 0; presses < 4 * board.spans.length + 10; presses++) {
    if (presses === openAt) branch = state;
    const opts = { branch };
    const h = hint(board, puzzle, state, history, opts);
    if (h === null) {
      assert.equal(isSolved(board, state), true, 'hint returned null on an unsolved board');
      return { presses, state, branch };
    }
    checkShape(h, board);
    assert.notEqual(h.kind, 'mistake', `a mistake on a board built only from hints: ${h.text}`);
    assert.equal(h.scope, 'board');
    assert.equal(h.abandon, false);
    assert.deepEqual(h, hint(board, puzzle, state, history), 'an open branch changed a deduction');
    assert.equal(mistake(board, puzzle, state, history, opts), null);
    checkMarks(board, puzzle, state, h);
    history.push(state);
    state = apply(board, state, h);
  }
  return assert.fail('hint-driven solve inside a branch did not finish');
}

describe('SPEC §7.2a: hints inside a branch', () => {
  // Every board is built the way main.js builds one: some moves, then the
  // branch opens and the snapshot *is* the state at that moment, so every
  // later change differs from it (§3.1). The question each test asks is which
  // unit the hint blames — one mark, or the whole hypothesis. Spans and answer
  // of the ring are listed above branchFirst's tests.

  test('a branch whose first mark is off the answer is condemned whole, with no fix', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 1, 2);   // right, before the branch
    const branch = s1;                          // …here the branch opens
    const s2 = setBridge(board, s1, 9, 1);      // the hypothesis — wrong (answer 0)
    const s3 = setBridge(board, s2, 0, 1);      // right
    const s4 = setBridge(board, s3, 6, 1);      // right
    const history = [blank, s1, s2, s3];

    const h = hint(board, puzzle, s4, history, { branch });
    checkShape(h, board);
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'branch');
    assert.equal(h.abandon, true);
    assert.equal(h.tier, 0);
    assert.equal(h.rule, null);
    assert.deepEqual(h.anchor, { span: 9 });
    assert.deepEqual(h.marks, [], 'a branch hint must not offer a per-span fix');
    assert.equal(h.movesAgo, 2);
    assert.equal(h.text, 'This branch cannot be the answer. Its first mark went down 2 moves ago.');
    assert.deepEqual(mistake(board, puzzle, s4, history, { branch }), h);

    // The same board with no branch open is the ordinary §7.1 mistake.
    const plain = hint(board, puzzle, s4, history);
    assert.equal(plain.scope, 'board');
    assert.equal(plain.abandon, false);
    assert.deepEqual(plain.anchor, { span: 9 });
    assert.deepEqual(plain.marks, [{ s: 9, bridges: 0, block: true }]);
    assert.equal(plain.movesAgo, 2);
  });

  test('a wrong first mark that was the last move, as a bridge or as a block', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    for (const [state, s] of [
      [setBridge(board, blank, 5, 1), 5],      // a bridge where the answer has none
      [setBlock(board, blank, 2, true), 2],    // a block where the answer has one
    ]) {
      const h = hint(board, puzzle, state, [blank], { branch: blank });
      checkShape(h, board);
      assert.equal(h.scope, 'branch');
      assert.deepEqual(h.anchor, { span: s });
      assert.deepEqual(h.marks, []);
      assert.equal(h.movesAgo, 0);
      assert.equal(h.text, 'This branch cannot be the answer. It was your last move.');
      assert.deepEqual(mistake(board, puzzle, state, [blank], { branch: blank }), h);
    }
  });

  test('the anchor is the branch’s first span, even when a later one is the wrong one', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 1, 2);   // right, before the branch
    const branch = s1;
    const s2 = setBridge(board, s1, 0, 1);      // the hypothesis — right
    const s3 = setBridge(board, s2, 5, 1);      // wrong (answer 0)
    const history = [blank, s1, s2];

    const h = hint(board, puzzle, s3, history, { branch });
    checkShape(h, board);
    assert.equal(h.scope, 'branch');
    assert.equal(h.abandon, true);
    assert.deepEqual(h.anchor, { span: 0 }, 'anchored on the wrong mark rather than the hypothesis');
    assert.deepEqual(h.anchor.span, branchFirst(board, branch, s3, history).spans[0]);
    assert.deepEqual(h.marks, []);
    assert.equal(h.movesAgo, 1, 'the first branch mark went down one move before the last');
    assert.equal(h.text, 'This branch cannot be the answer. Its first mark went down 1 move ago.');
    assert.deepEqual(mistake(board, puzzle, s3, history, { branch }), h);
  });

  test('of a first move that laid several spans, the anchor is the lowest id', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, setBridge(board, blank, 6, 1), 1, 2);   // one move, two spans
    const s2 = setBridge(board, s1, 9, 1);                              // wrong
    const h = hint(board, puzzle, s2, [blank, s1], { branch: blank });
    assert.equal(h.scope, 'branch');
    assert.deepEqual(h.anchor, { span: 1 });
    assert.equal(h.movesAgo, 1);
  });

  test('a bridge rubbed out inside the branch can be the hypothesis it is blamed on', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 0, 1);   // right, before the branch
    const branch = s1;
    const s2 = setBridge(board, s1, 0, 0);      // suppose there is no bridge there after all
    const s3 = setBridge(board, s2, 5, 1);      // wrong (answer 0)
    const h = hint(board, puzzle, s3, [blank, s1, s2], { branch });
    checkShape(h, board);
    assert.equal(h.scope, 'branch');
    assert.deepEqual(h.anchor, { span: 0 }, 'the absence is the mark (SPEC §3.1)');
    assert.equal(h.movesAgo, 1);
  });

  test('a wrong mark older than the branch is an ordinary §7.1 mistake with its fix', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 5, 1);   // the mistake, before the branch
    const branch = s1;
    const s2 = setBridge(board, s1, 0, 1);      // a right branch mark on top of it
    const s3 = setBridge(board, s2, 9, 1);      // and a younger wrong one
    const history = [blank, s1, s2];

    const h = hint(board, puzzle, s3, history, { branch });
    checkShape(h, board);
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'board', 'a mark that is wrong in the snapshot too is not the branch’s fault');
    assert.equal(h.abandon, false);
    assert.deepEqual(h.anchor, { span: 5 });
    assert.deepEqual(h.marks, [{ s: 5, bridges: 0, block: true }]);
    assert.equal(h.movesAgo, 2);
    assert.equal(h.text, 'The mark on this span is the oldest one that is not in the answer. It went down 2 moves ago.');
    assert.deepEqual(h, hint(board, puzzle, s3, history), 'the branch changed an ordinary mistake');
    assert.deepEqual(mistake(board, puzzle, s3, history, { branch }), h);
  });

  test('a span the branch changed that was already wrong in the snapshot is the board’s mistake', () => {
    // Flagged as a branch span — but abandoning would bring back the double,
    // which is just as wrong, so the branch is not the unit at fault.
    const { board, puzzle } = ring();
    const blank = newState(board);
    for (const [before, after] of [
      // span 0's answer is 1: a double is wrong, and so is a block
      [setBridge(board, blank, 0, 2), (st) => setBlock(board, st, 0, true)],
      [setBlock(board, blank, 0, true), (st) => setBridge(board, st, 0, 2)],
    ]) {
      const branch = before;
      const s2 = after(before);
      assert.equal(branchMarks(board, branch, s2).spans[0], 1);
      const h = hint(board, puzzle, s2, [blank, before], { branch });
      checkShape(h, board);
      assert.equal(h.scope, 'board');
      assert.equal(h.abandon, false);
      assert.deepEqual(h.anchor, { span: 0 });
      assert.deepEqual(h.marks, [{ s: 0, bridges: 1, block: false }]);
      assert.equal(h.movesAgo, 0);
      assert.deepEqual(h, hint(board, puzzle, s2, [blank, before]));
      assert.deepEqual(mistake(board, puzzle, s2, [blank, before], { branch }), h);
    }
  });

  test('a wrong block from before the branch is the board’s mistake too', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBlock(board, blank, 2, true); // wrong: the answer is 1
    const branch = s1;
    const s2 = setBridge(board, s1, 0, 1);      // a right branch mark
    const h = hint(board, puzzle, s2, [blank, s1], { branch });
    assert.equal(h.scope, 'board');
    assert.deepEqual(h.anchor, { span: 2 });
    assert.deepEqual(h.marks, [{ s: 2, bridges: 1, block: false }]);
    assert.equal(h.movesAgo, 1);
  });

  test('a branch with nothing in it yet blames the board', () => {
    // The player opens a branch and presses Hint before drawing anything: the snapshot
    // equals the state, so no span is a branch span.
    const { board, puzzle } = ring();
    const blank = newState(board);
    const state = setBridge(board, blank, 5, 1);
    const h = hint(board, puzzle, state, [blank], { branch: state });
    assert.equal(h.scope, 'board');
    assert.equal(h.abandon, false);
    assert.deepEqual(h.marks, [{ s: 5, bridges: 0, block: true }]);
    assert.deepEqual(h, hint(board, puzzle, state, [blank]));
  });

  test('a clean board in a branch gets the deduction it would get anyway', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 1, 2);
    const s2 = setBridge(board, s1, 0, 1);
    for (const [state, history, branch] of [
      [blank, [], blank],
      [s1, [blank], blank],
      [s2, [blank, s1], s1],
      [s2, [blank, s1], blank],
    ]) {
      const withBranch = hint(board, puzzle, state, history, { branch });
      assert.notEqual(withBranch.kind, 'mistake');
      assert.equal(withBranch.scope, 'board');
      assert.equal(withBranch.abandon, false);
      assert.deepEqual(withBranch, hint(board, puzzle, state, history), 'an open branch changed a deduction');
      assert.equal(mistake(board, puzzle, state, history, { branch }), null);
    }
    // and a board solved inside a branch is solved
    const solved = { bridges: Uint8Array.from(puzzle.solution), blocks: new Uint8Array(puzzle.solution.length) };
    assert.equal(hint(board, puzzle, solved, [blank], { branch: blank }), null);
    assert.equal(mistake(board, puzzle, solved, [blank], { branch: blank }), null);
  });

  test('without opts, or with no branch in them, nothing changes', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const boards = [
      { state: blank, history: [] },
      { state: setBridge(board, blank, 1, 2), history: [blank] },
      { state: setBridge(board, blank, 5, 1), history: [blank] },
      { state: setBlock(board, blank, 2, true), history: [blank, blank] },
    ];
    for (const { state, history } of boards) {
      const plain = hint(board, puzzle, state, history);
      checkShape(plain, board);
      assert.equal(plain.scope, 'board');
      assert.equal(plain.abandon, false);
      for (const opts of [{}, { branch: null }, { branch: undefined }, null, undefined]) {
        assert.deepEqual(hint(board, puzzle, state, history, opts), plain);
        assert.deepEqual(mistake(board, puzzle, state, history, opts), plain.kind === 'mistake' ? plain : null);
      }
    }
    for (const [size, d, seed] of [[7, 'easy', 1], [9, 'hard', 2]]) {
      const p = generate({ grid: { rows: size, cols: size }, difficulty: d, seed });
      const b = makeBoard(p.grid, p.islands);
      assert.deepEqual(hint(b, p, newState(b), [], { branch: null }), hint(b, p, newState(b), []));
    }
  });

  test('a hint-driven solve inside an open correct branch still solves', () => {
    for (const size of [7, 9]) {
      for (const d of ['easy', 'medium', 'hard']) {
        for (let seed = 1; seed <= 3; seed++) {
          const p = generate({ grid: { rows: size, cols: size }, difficulty: d, seed });
          const board = makeBoard(p.grid, p.islands);
          // opened on the blank board and left open to the end…
          const whole = branchSolve(board, p, newState(board), 0);
          assert.ok(whole.presses > 0);
          // …and opened half-way, on a board that already has marks
          const half = Math.floor(whole.presses / 2);
          const late = branchSolve(board, p, newState(board), half);
          assert.ok(late.branch, 'the branch never opened');
          assert.ok(branchMarks(board, late.branch, late.state).spans.some((v) => v), 'nothing went into the branch');
        }
      }
    }
  });

  test('a wrong mark planted in a branch on a real puzzle condemns the branch at its first move', () => {
    const rng = testRng(57);
    let condemned = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const p = generate({ grid: { rows: 9, cols: 9 }, difficulty: seed % 2 ? 'medium' : 'hard', seed });
      const board = makeBoard(p.grid, p.islands);
      const S = board.spans.length;
      let state = newState(board);
      const history = [];
      const step = () => {
        const h = hint(board, p, state, history);
        if (!h) return false;
        history.push(state);
        state = apply(board, state, h);
        return true;
      };
      // some right moves, then the branch, then some right branch moves (maybe none)
      for (let k = Math.floor(rng() * 6); k > 0 && step(); k--);
      const branch = state;
      const inBranch = Math.floor(rng() * 4);
      for (let k = inBranch; k > 0 && step(); k--);
      // one wrong mark, on a span nothing has touched
      let wrong = -1;
      for (let k = 0; k < 200 && wrong < 0; k++) {
        const s = Math.floor(rng() * S);
        if (state.bridges[s] || state.blocks[s]) continue;
        if (p.solution[s] > 0) {
          history.push(state);
          state = setBlock(board, state, s, true);
          wrong = s;
        } else if (canPlace(board, state, s)) {
          history.push(state);
          state = setBridge(board, state, s, 1);
          wrong = s;
        }
      }
      assert.ok(wrong >= 0, 'found no span to get wrong');
      const h = hint(board, p, state, history, { branch });
      checkShape(h, board);
      assert.equal(h.kind, 'mistake');
      assert.equal(h.scope, 'branch', `seed ${seed}: the planted mark is the branch's doing`);
      assert.equal(h.abandon, true);
      const first = branchFirst(board, branch, state, history).spans;
      assert.ok(first.length > 0);
      assert.deepEqual(h.anchor, { span: first[0] });
      const flagged = [...branchMarks(board, branch, state).spans].map((v, s) => (v ? s : -1)).filter((s) => s >= 0);
      const oldest = Math.min(...flagged.map((s) => dateOf(history, state, s)));
      assert.deepEqual(first, flagged.filter((s) => dateOf(history, state, s) === oldest));
      assert.equal(h.movesAgo, history.length - oldest);
      assert.ok(h.movesAgo <= inBranch, 'the first branch move is no older than the branch');
      assert.deepEqual(mistake(board, p, state, history, { branch }), h);
      // without the branch, the planted mark itself is the mistake, with its fix
      const plain = hint(board, p, state, history);
      assert.equal(plain.scope, 'board');
      assert.deepEqual(plain.anchor, { span: wrong });
      condemned++;
    }
    assert.equal(condemned, 8);
  });

  test('the branch, the state and the history are never mutated', () => {
    const { board, puzzle } = ring();
    const blank = newState(board);
    const s1 = setBridge(board, blank, 1, 2);
    const freeze = (...sts) => JSON.stringify(sts.map((st) => [[...st.bridges], [...st.blocks]]));
    for (const [state, history, branch] of [
      [setBridge(board, s1, 5, 1), [blank, s1], s1],
      [setBridge(board, s1, 0, 1), [blank, s1], s1],
      [setBridge(board, s1, 0, 1), [blank, s1], blank],
    ]) {
      const before = freeze(state, branch, ...history);
      const len = history.length;
      hint(board, puzzle, state, history, { branch });
      mistake(board, puzzle, state, history, { branch });
      branchFirst(board, branch, state, history);
      assert.equal(freeze(state, branch, ...history), before);
      assert.equal(history.length, len);
    }
  });
});

describe('hintText (SPEC §7.2)', () => {
  test('the branch row, at 0, 1 and several moves back (SPEC §7.2a)', () => {
    const { board } = ring();
    const row = (movesAgo) => hintText({
      kind: 'mistake', rule: null, tier: 0, scope: 'branch', abandon: true,
      anchor: { span: 9 }, marks: [], movesAgo,
    }, board);
    assert.equal(row(0), 'This branch cannot be the answer. It was your last move.');
    assert.equal(row(1), 'This branch cannot be the answer. Its first mark went down 1 move ago.');
    assert.equal(row(6), 'This branch cannot be the answer. Its first mark went down 6 moves ago.');
  });

  test('is a function of the hint and the board alone', () => {
    const { board, puzzle } = ring();
    const h = hint(board, puzzle, newState(board), []);
    assert.equal(hintText({ ...h, text: '' }, board), h.text);
    assert.equal(hintText(null, board), '');
  });

  test('a mistake: moves are counted, and the last move is said plainly', () => {
    const { board } = ring();
    const base = { kind: 'mistake', rule: null, tier: 0, anchor: { span: 0 }, marks: [{ s: 0, bridges: 1, block: false }] };
    assert.equal(hintText({ ...base, movesAgo: 0 }, board), 'The mark on this span is the oldest one that is not in the answer. It was your last move.');
    assert.equal(hintText({ ...base, movesAgo: 1 }, board), 'The mark on this span is the oldest one that is not in the answer. It went down 1 move ago.');
    assert.equal(hintText({ ...base, movesAgo: 4 }, board), 'The mark on this span is the oldest one that is not in the answer. It went down 4 moves ago.');
  });

  test('the trial names the assumption it refutes, not the mark it places', () => {
    const { board } = ring();
    const t = (marks) => hintText({ kind: 'trial', rule: null, tier: 3, anchor: { span: marks[0].s }, marks, movesAgo: null }, board);
    assert.equal(t([{ s: 0, bridges: 1, block: false }]), 'No single rule settles this. Suppose this span has no bridge and follow it: it runs into a contradiction.');
    assert.equal(t([{ s: 0, bridges: 2, block: false }]), 'No single rule settles this. Suppose this span has at most one bridge and follow it: it runs into a contradiction.');
    assert.equal(t([{ s: 0, bridges: 0, block: true }]), 'No single rule settles this. Suppose a bridge goes here and follow it: it runs into a contradiction.');
  });

  test('every rule has its sentence', () => {
    const { board } = ring();
    // island 0 is a 3 with spans right (0) and down (1)
    const r = (rule, marks, anchor = { island: 0 }) => hintText({
      kind: 'rule', rule, tier: rule === 'seal' || rule === 'cut' ? 2 : 1, anchor, marks, movesAgo: null,
    }, board);
    assert.equal(r('all', [{ s: 0, bridges: 2, block: false }, { s: 1, bridges: 1, block: false }]),
      'This 3 has room for exactly 3 bridges, so they all go in.');
    assert.equal(r('at-least', [{ s: 1, bridges: 1, block: false }]),
      'Even with every other way full, this 3 still needs a bridge below.');
    assert.equal(r('at-least', [{ s: 1, bridges: 2, block: false }]),
      'Even with every other way full, this 3 still needs two bridges below.');
    assert.equal(r('at-least', [{ s: 0, bridges: 1, block: false }, { s: 1, bridges: 2, block: false }]),
      'Even with every other way full, this 3 still needs at least one bridge to the right and below.');
    assert.equal(r('only-way', [{ s: 0, bridges: 1, block: false }]),
      'This 3 has only one way left, so the span to the right takes one bridge.');
    assert.equal(r('only-way', [{ s: 0, bridges: 2, block: false }]),
      'This 3 has only one way left, so the span to the right takes two bridges.');
    assert.equal(r('seal', [{ s: 5, bridges: 0, block: true }], { span: 5 }),
      'A bridge here would close these islands off from the rest, so there is none.');
    assert.equal(r('seal', [{ s: 6, bridges: 1, block: false }], { span: 5 }),
      'Two bridges here would close these islands off from the rest, so the bridges they still need go elsewhere.');
    assert.equal(r('cut', [{ s: 5, bridges: 1, block: false }], { span: 5 }),
      'Without a bridge here the islands fall into two groups, so one goes in.');
    const one = makeBoard({ rows: 1, cols: 3 }, [{ r: 0, c: 0, n: 1 }, { r: 0, c: 2, n: 1 }]);
    assert.equal(hintText({ kind: 'rule', rule: 'all', tier: 1, anchor: { island: 0 }, marks: [{ s: 0, bridges: 1, block: false }], movesAgo: null }, one),
      'This 1 has room for exactly one bridge, so it goes in.');
  });

  test('reveal says how many', () => {
    const { board } = ring();
    const v = (k) => hintText({ kind: 'reveal', rule: null, tier: 4, anchor: { span: 1 }, marks: [{ s: 1, bridges: k, block: false }], movesAgo: null }, board);
    assert.equal(v(1), 'No short rule reaches this. In the answer this span has one bridge.');
    assert.equal(v(2), 'No short rule reaches this. In the answer this span has two bridges.');
  });
});
