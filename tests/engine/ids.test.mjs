// engine/SPEC.md §6 (ids and seeds) is the contract for engine/ids.mjs.
//
// The id is the only text anybody types into this app, and it is how a puzzle
// is replayed or shared. So it round-trips, it forgives capitals, stray spaces
// and the en-dash a phone keyboard likes to substitute, and it says what is
// wrong when it is wrong.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseId, formatId, tryParseId, isId,
  DIFFICULTIES, TIER_OF, tierOf, difficultyOfTier, PLAYABLE, checkPlayable, offeredDifficulties,
} from '../../engine/ids.mjs';

describe('the difficulty table (SPEC §4, §6)', () => {
  test('four difficulties in order', () => {
    assert.deepEqual(DIFFICULTIES, ['easy', 'medium', 'hard', 'expert']);
    assert.ok(Object.isFrozen(DIFFICULTIES));
  });

  test('Easy 1, Medium 2, Hard 3, Expert 4 (SPEC §4)', () => {
    assert.deepEqual(TIER_OF, { easy: 1, medium: 2, hard: 3, expert: 4 });
    assert.ok(Object.isFrozen(TIER_OF));
    assert.equal(tierOf('easy'), 1);
    assert.equal(tierOf('expert'), 4);
    assert.equal(difficultyOfTier(3), 'hard');
    assert.equal(difficultyOfTier(1), 'easy');
  });

  test('the mapping is a bijection', () => {
    for (const d of DIFFICULTIES) assert.equal(difficultyOfTier(tierOf(d)), d);
    for (const t of [1, 2, 3, 4]) assert.equal(tierOf(difficultyOfTier(t)), t);
  });

  test('nonsense is rejected, not guessed at', () => {
    assert.throws(() => tierOf('tricky'), /difficulty/i);
    assert.throws(() => tierOf('constructor'), /difficulty/i);
    assert.throws(() => difficultyOfTier(0), /tier/i);
    assert.throws(() => difficultyOfTier(5), /tier/i);
  });
});

describe('parseId (SPEC §6)', () => {
  test('the example from the spec', () => {
    assert.deepEqual(parseId('h9x9-hard-12'), { grid: { rows: 9, cols: 9 }, difficulty: 'hard', seed: 12 });
  });

  test('rows come before cols', () => {
    assert.deepEqual(parseId('h7x13-easy-1').grid, { rows: 7, cols: 13 });
  });

  test('capitals, spaces and a stray unicode dash are forgiven', () => {
    const want = parseId('h9x9-hard-12');
    assert.deepEqual(parseId('  H9X9-HARD-12 '), want);
    assert.deepEqual(parseId('h9x9–Hard–12'), want);
    assert.deepEqual(parseId('h9x9—hard−12'), want);
  });

  test('a seed of 0 is a seed', () => {
    assert.equal(parseId('h7x7-expert-0').seed, 0);
  });

  test('parses 3…99 each way, wider than playable, for the debug page', () => {
    assert.deepEqual(parseId('h3x3-easy-1').grid, { rows: 3, cols: 3 });
    assert.deepEqual(parseId('h99x99-easy-1').grid, { rows: 99, cols: 99 });
    for (const bad of ['h2x5-easy-1', 'h5x2-easy-1', 'h100x5-easy-1', 'h5x100-easy-1']) {
      assert.throws(() => parseId(bad), /3…99/, bad);
    }
  });

  test('what it refuses', () => {
    for (const bad of [
      '', 'h9x9-hard', 'h9x9-12', 'h9x9-hard-12-extra', 'h-hard-12', 'h9x-hard-12', 'hx9-hard-12',
      'sq9x9-hard-12', '9x9-hard-12', 'h9x9-tricky-12', 'h9x9-hard-x', 'h9x9-hard--1',
      'h9x9-hard-4.5', 'h9x9x9-hard-1', 'h9-hard-1', 'h9x9-constructor-1',
    ]) {
      assert.throws(() => parseId(bad), Error, `parseId accepted ${JSON.stringify(bad)}`);
      assert.equal(tryParseId(bad), null, `tryParseId accepted ${JSON.stringify(bad)}`);
      assert.equal(isId(bad), false);
    }
    assert.throws(() => parseId(null), /id/i);
    assert.throws(() => parseId(7), /id/i);
    assert.throws(() => parseId('h9x9-hard-99999999999999999999'), /too big/);
  });

  test('the error says what it wanted', () => {
    assert.throws(() => parseId('h9x9-tricky-1'), /difficulty/i);
    assert.throws(() => parseId('nonsense'), /h<rows>x<cols>/);
    assert.throws(() => parseId('zz5x5-easy-1'), /h<rows>x<cols>/);
  });

  test('isId and tryParseId are the soft versions', () => {
    assert.equal(isId('h9x9-hard-12'), true);
    assert.deepEqual(tryParseId('h5x5-easy-9'), parseId('h5x5-easy-9'));
  });
});

describe('formatId (SPEC §6)', () => {
  test('is the inverse of parseId', () => {
    for (const id of ['h9x9-hard-12', 'h7x13-easy-0', 'h20x20-expert-999999', 'h3x3-medium-1', 'h16x16-easy-4']) {
      assert.equal(formatId(parseId(id)), id);
      assert.deepEqual(parseId(formatId(parseId(id))), parseId(id));
    }
  });

  test('takes a puzzle, or the same three fields loose', () => {
    const puzzle = { grid: { rows: 7, cols: 7 }, difficulty: 'hard', seed: 4821, islands: [], solution: null };
    assert.equal(formatId(puzzle), 'h7x7-hard-4821');
    assert.equal(formatId({ grid: { cols: 15, rows: 10 }, difficulty: 'easy', seed: 12 }), 'h10x15-easy-12');
  });

  test('what it refuses', () => {
    assert.throws(() => formatId({ grid: { rows: 7 }, difficulty: 'hard', seed: 1 }), /cols/i);
    assert.throws(() => formatId({ grid: { rows: 0, cols: 7 }, difficulty: 'hard', seed: 1 }), /rows/i);
    assert.throws(() => formatId({ grid: { rows: 7, cols: 2.5 }, difficulty: 'hard', seed: 1 }), /cols/i);
    assert.throws(() => formatId({ difficulty: 'hard', seed: 1 }), /grid/i);
    assert.throws(() => formatId({ grid: { rows: 7, cols: 7 }, difficulty: 'tricky', seed: 1 }), /difficulty/i);
    assert.throws(() => formatId({ grid: { rows: 7, cols: 7 }, difficulty: 'easy', seed: -1 }), /seed/i);
    assert.throws(() => formatId({ grid: { rows: 7, cols: 7 }, difficulty: 'easy', seed: 1.5 }), /seed/i);
    assert.throws(() => formatId({ grid: { rows: 7, cols: 7 }, difficulty: 'easy' }), /seed/i);
    assert.throws(() => formatId(null), /puzzle/i);
  });
});

describe('playable sizes (SPEC §1, §6)', () => {
  test('5…20 rows and cols', () => {
    assert.deepEqual(PLAYABLE, { min: 5, max: 20 });
    assert.ok(Object.isFrozen(PLAYABLE));
  });

  test('checkPlayable passes the presets and names what is out of range', () => {
    for (const n of [5, 7, 9, 11, 13, 16, 20]) assert.equal(checkPlayable({ rows: n, cols: n }), null);
    assert.equal(checkPlayable({ rows: 5, cols: 20 }), null);
    assert.equal(checkPlayable({ rows: 4, cols: 9 }), 'rows must be between 5 and 20');
    assert.equal(checkPlayable({ rows: 9, cols: 21 }), 'cols must be between 5 and 20');
    assert.equal(checkPlayable({ rows: 9 }), 'cols must be between 5 and 20');
    assert.equal(checkPlayable({ rows: 9.5, cols: 9 }), 'rows must be between 5 and 20');
    assert.equal(checkPlayable(null), 'no grid');
  });

  test('offeredDifficulties: Easy, Medium and Hard at every size — Expert is never reached (SPEC §5.1)', () => {
    for (let n = 5; n <= 20; n++) {
      assert.deepEqual(offeredDifficulties({ rows: n, cols: n }), ['easy', 'medium', 'hard']);
    }
    assert.deepEqual(offeredDifficulties({ rows: 5, cols: 20 }), ['easy', 'medium', 'hard']);
    // a fresh array: the caller may do what it likes with it
    const a = offeredDifficulties({ rows: 9, cols: 9 });
    a.push('expert');
    assert.deepEqual(offeredDifficulties({ rows: 9, cols: 9 }), ['easy', 'medium', 'hard']);
    assert.throws(() => offeredDifficulties(null), /grid/);
  });

  test('parseId is looser than checkPlayable on purpose — the UI decides', () => {
    assert.deepEqual(parseId('h3x3-easy-1').grid, { rows: 3, cols: 3 });
    assert.notEqual(checkPlayable(parseId('h3x3-easy-1').grid), null);
    assert.notEqual(checkPlayable(parseId('h21x21-easy-1').grid), null);
  });
});
