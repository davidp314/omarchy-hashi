// Hashi: puzzle ids. SPEC.md §6 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock.
//
// An id names a puzzle completely: the size, the difficulty and the seed are
// all `generate` needs, and it is deterministic, so `h9x9-hard-12` is the same
// puzzle on any device, for ever. That makes the id the share format, the
// replay format and the gallery's key, and it is the one thing anybody ever
// types — so parsing forgives capitals, stray spaces and the en-dash a phone
// keyboard likes to substitute, and refuses everything else loudly.
//
// Hashi has one board shape, so the grid is just {rows, cols}.

/** The four difficulty labels, in order (SPEC §4). */
export const DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard', 'expert']);

/** Difficulty → solver tier (SPEC §4: Easy 1, Medium 2, Hard 3, Expert 4). */
export const TIER_OF = Object.freeze({ easy: 1, medium: 2, hard: 3, expert: 4 });

/** The sizes the New Puzzle sheet offers (SPEC §1): rows and cols each 5…20. */
export const PLAYABLE = Object.freeze({ min: 5, max: 20 });

/**
 * The difficulties the New Puzzle sheet offers (SPEC §5.1). Measured, not
 * chosen: no grown board in ~283 000 graded attempts at 5×5 … 20×20 needed
 * tier 4 — every board tier 3 could not finish had two or more answers — so
 * Expert is hidden at every size. Easy, Medium and Hard each come out as
 * asked for ≥ 98 % of seeds at every playable size.
 */
const OFFERED = Object.freeze(['easy', 'medium', 'hard']);

/** Sizes `parseId` will read — wider than PLAYABLE, for debug.html and tests. */
const PARSE = Object.freeze({ min: 3, max: 99 });

/** Own-property lookup, so 'constructor' is not a difficulty. */
function isDifficulty(d) {
  return typeof d === 'string' && Object.prototype.hasOwnProperty.call(TIER_OF, d);
}

/**
 * The solver tier a difficulty asks for.
 *
 * @param {string} difficulty
 * @returns {1|2|3|4}
 */
export function tierOf(difficulty) {
  if (!isDifficulty(difficulty)) throw new Error(`unknown difficulty ${JSON.stringify(difficulty)}`);
  return TIER_OF[difficulty];
}

/**
 * The difficulty a tier corresponds to.
 *
 * @param {number} tier 1…4
 * @returns {string}
 */
export function difficultyOfTier(tier) {
  const name = Number.isInteger(tier) ? DIFFICULTIES[tier - 1] : undefined;
  if (!name) throw new Error(`no difficulty for tier ${tier}`);
  return name;
}

/**
 * The id of a puzzle (SPEC §6) — `h9x9-hard-12`.
 *
 * @param {{grid: {rows:number, cols:number}, difficulty: string, seed: number}} puzzle
 * @returns {string}
 */
export function formatId(puzzle) {
  if (!puzzle || typeof puzzle !== 'object') throw new Error('formatId: needs a puzzle');
  const grid = puzzle.grid;
  if (!grid || typeof grid !== 'object') throw new Error('formatId: the puzzle has no grid');
  for (const name of ['rows', 'cols']) {
    const n = grid[name];
    if (!Number.isInteger(n) || n < 1) throw new Error(`formatId: ${name} must be a positive integer, got ${n}`);
  }
  if (!isDifficulty(puzzle.difficulty)) {
    throw new Error(`formatId: unknown difficulty ${JSON.stringify(puzzle.difficulty)}`);
  }
  const { seed } = puzzle;
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error(`formatId: seed must be a non-negative integer, got ${seed}`);
  }
  return `h${grid.rows}x${grid.cols}-${puzzle.difficulty}-${seed}`;
}

/**
 * Read an id (SPEC §6). Throws with a readable reason; `tryParseId` is the
 * quiet version.
 *
 * @param {string} id
 * @returns {{grid: {rows:number, cols:number}, difficulty: string, seed: number}}
 */
export function parseId(id) {
  if (typeof id !== 'string') throw new Error('parseId: an id is a string');
  const clean = id.trim().toLowerCase().replace(/[‒–—―−]/g, '-');
  const parts = clean.split('-');
  if (parts.length !== 3) {
    throw new Error(`parseId: ${JSON.stringify(id)} is not h<rows>x<cols>-difficulty-seed, e.g. h9x9-hard-12`);
  }
  const [board, difficulty, seedText] = parts;

  const m = /^h(\d+)x(\d+)$/.exec(board);
  if (!m) throw new Error(`parseId: ${JSON.stringify(board)} is not a board — h<rows>x<cols>, e.g. h9x9`);
  const rows = Number(m[1]);
  const cols = Number(m[2]);
  if (rows < PARSE.min || rows > PARSE.max || cols < PARSE.min || cols > PARSE.max) {
    throw new Error(`parseId: a board is ${PARSE.min}…${PARSE.max} rows and cols, got ${rows}×${cols}`);
  }

  if (!isDifficulty(difficulty)) {
    throw new Error(`parseId: ${JSON.stringify(difficulty)} is not a difficulty (${DIFFICULTIES.join(', ')})`);
  }
  if (!/^\d+$/.test(seedText)) {
    throw new Error(`parseId: ${JSON.stringify(seedText)} is not a seed — a non-negative whole number`);
  }
  const seed = Number(seedText);
  if (!Number.isSafeInteger(seed)) throw new Error(`parseId: seed ${seedText} is too big`);

  return { grid: { rows, cols }, difficulty, seed };
}

/**
 * `parseId` without the throw.
 *
 * @param {string} id
 * @returns {{grid: object, difficulty: string, seed: number}|null}
 */
export function tryParseId(id) {
  try {
    return parseId(id);
  } catch (err) {
    return null;
  }
}

/**
 * Would `parseId` read this?
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isId(id) {
  return tryParseId(id) !== null;
}

/**
 * Which difficulties to offer for a size (SPEC §5.1), in order. A typed id
 * may still ask for any of the four; `generate` then ships the closest tier
 * it can prove, and `gradedAs` says which.
 *
 * @param {{rows:number, cols:number}} grid
 * @returns {string[]}
 */
export function offeredDifficulties(grid) {
  if (!grid || typeof grid !== 'object') throw new Error('offeredDifficulties: needs a grid');
  return OFFERED.slice();
}

/**
 * Is this a size the app offers (SPEC §1)? Returns null when it is, or a
 * sentence naming the limit when it is not — the New Puzzle sheet shows it.
 *
 * @param {{rows:number, cols:number}} grid
 * @returns {string|null}
 */
export function checkPlayable(grid) {
  if (!grid || typeof grid !== 'object') return 'no grid';
  const { min, max } = PLAYABLE;
  for (const name of ['rows', 'cols']) {
    const n = grid[name];
    if (!Number.isInteger(n) || n < min || n > max) return `${name} must be between ${min} and ${max}`;
  }
  return null;
}
